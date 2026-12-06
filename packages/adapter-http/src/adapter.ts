// SPDX-License-Identifier: Apache-2.0
/**
 * @j-tech-sa/taac-http — Thin Wire Adapter Seam (< 200 LOC)
 *
 * Wraps Hono to expose deterministic J-TaaC HTTP routes:
 * 1. GET /taac/catalog (full JSON, compact Zone A, & bilingual ?q=<query>&maxTokens=<n> filtering)
 * 2. GET /taac/openapi.json
 * 3. POST /taac/tools/:toolId/dry-run
 * 4. POST /taac/tools/:toolId/execute (JSON + SSE + NDJSON progress streaming & AbortSignal)
 * 5. POST /taac/transactions (multi-tool turn saga emitting groupUndoToken with LIFO rollback)
 * 6. POST /taac/tools/:toolId/undo & POST /taac/undo (single undoToken & composite groupUndoToken)
 */

import { Hono } from 'hono';
import type { Context } from 'hono';
import { TaacError, TAAC_ERROR_CODES, scrubDryRunReceipt, type Runtime } from '@j-tech-sa/taac';
import type { HttpAdapterOptions } from './types.ts';
import {
  extractToolContext,
  parseBoundedJsonBody,
  authorizeHttpUndo,
  normalizeBasePath,
  normalizeAllowedOriginSet,
  enforcePostCsrfGuard,
  warnIfHttpDevClaimsInProduction,
} from './context.ts';
import { generateOpenApiSpec } from './openapi.ts';
import { createErrorHandler } from './errors.ts';
import {
  resolveHttpStreamMode,
  createStreamingExecuteResponse,
  handleHttpCatalogRequest,
  handleHttpTransactionRequest,
} from './streaming.ts';

/**
 * Mounts J-TaaC HTTP catalog, OpenAPI 3.1.0, dry-run, execute (JSON, SSE, and NDJSON),
 * multi-tool transaction, and undo endpoints onto a Hono application.
 */
export function createHttpAdapter(runtime: Runtime<any>, options?: HttpAdapterOptions): Hono {
  warnIfHttpDevClaimsInProduction(options, true);
  const app = new Hono();
  const basePath = normalizeBasePath(options?.basePath);
  const allowedOriginSet = normalizeAllowedOriginSet(options?.allowedOrigins);

  // 1. Global Error Handler (including non-Error primitive throws) & 404 Route
  const errorHandler = createErrorHandler(runtime.piiVault, {
    redactInternalErrors: options?.redactInternalErrors,
  });
  app.onError(errorHandler);
  app.use('*', async (c, next) => {
    try {
      await next();
    } catch (err: unknown) {
      return errorHandler(err as Error, c);
    }
  });
  app.notFound((c) => {
    return c.json(
      {
        error: {
          code: TAAC_ERROR_CODES.ERR_TOOL_NOT_FOUND,
          message: `Endpoint not found: ${c.req.method} ${c.req.path}`,
        },
      },
      404
    );
  });

  if (options?.csrfProtection !== false) {
    app.use(`${basePath}/*`, async (c, next) => {
      if (c.req.method.toUpperCase() === 'POST') {
        enforcePostCsrfGuard(c, allowedOriginSet);
      }
      await next();
    });
  }

  // 2. GET /taac/catalog
  app.get(`${basePath}/catalog`, (c) => handleHttpCatalogRequest(c, runtime, options));

  // 3. GET /taac/openapi.json (Offline OpenAPI 3.1)
  app.get(`${basePath}/openapi.json`, (c) => {
    const spec = generateOpenApiSpec(runtime, options);
    return c.json(spec, 200, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-cache, no-store, must-revalidate',
    });
  });

  // 4. POST /taac/tools/:toolId/dry-run
  app.post(`${basePath}/tools/:toolId/dry-run`, async (c) => {
    const toolId = c.req.param('toolId');
    const rawBody = await parseBoundedJsonBody(c, options?.maxBodyBytes);
    const tool = toolId ? runtime.registry?.getTool(toolId) : undefined;
    const { context, recipient, sanitizedBody } = await extractToolContext(c, options, rawBody, tool, runtime);
    (c as unknown as { set?: (key: string, val: unknown) => void }).set?.('taacRecipient', recipient);
    if (!toolId) throw TaacError.toolNotFound('toolId parameter is required');
    const receipt = await runtime.dryRun(toolId, context, sanitizedBody, { recipient });
    return c.json(scrubDryRunReceipt(receipt, runtime.piiVault, recipient, tool, context.tenantId), 200);
  });

  // 5. POST /taac/tools/:toolId/execute (JSON + SSE / NDJSON streaming)
  app.post(`${basePath}/tools/:toolId/execute`, async (c) => {
    const toolId = c.req.param('toolId');
    const rawBody = await parseBoundedJsonBody(c, options?.maxBodyBytes);
    const tool = toolId ? runtime.registry?.getTool(toolId) : undefined;
    const { context, recipient, tokenFromBody, sanitizedBody } = await extractToolContext(c, options, rawBody, tool, runtime);
    (c as unknown as { set?: (key: string, val: unknown) => void }).set?.('taacRecipient', recipient);
    if (!toolId) throw TaacError.toolNotFound('toolId parameter is required');
    const approvalToken = context.dryRunApprovalToken ?? tokenFromBody;

    const isEnvelope =
      sanitizedBody !== null &&
      typeof sanitizedBody === 'object' &&
      typeof (sanitizedBody as Record<string, unknown>).dryRunApprovalToken === 'string' &&
      'input' in sanitizedBody;

    const input = isEnvelope
      ? (sanitizedBody as Record<string, unknown>).input
      : sanitizedBody;

    const streamMode = resolveHttpStreamMode(c);
    if (streamMode) {
      return createStreamingExecuteResponse({
        runtime,
        toolId,
        context,
        input,
        recipient,
        approvalToken,
        mode: streamMode,
      });
    }

    const receipt = await runtime.execute(toolId, context, input, {
      recipient,
      dryRunApprovalToken: approvalToken,
    });
    return c.json(receipt, 200);
  });

  // 6. POST /taac/transactions & POST /taac/transactions/execute (Composite Multi-Tool Turn Saga)
  const handleTransaction = async (c: Context) => {
    const rawBody = await parseBoundedJsonBody(c, options?.maxBodyBytes);
    return handleHttpTransactionRequest(c, runtime, options, rawBody);
  };
  app.post(`${basePath}/transactions`, handleTransaction);
  app.post(`${basePath}/transactions/execute`, handleTransaction);

  // 7. POST /taac/tools/:toolId/undo & POST /taac/undo
  const handleUndo = async (c: Context) => {
    const body = (await parseBoundedJsonBody(c, options?.maxBodyBytes)) as Record<string, unknown>;
    const { context, recipient } = await extractToolContext(c, options, body, undefined, runtime);
    (c as unknown as { set?: (key: string, val: unknown) => void }).set?.('taacRecipient', recipient);

    if (context.callerRole === 'auditor') {
      throw TaacError.forbidden('Auditors are strictly read-only and cannot invoke undo mutations');
    }

    const undoToken =
      (typeof body?.undoToken === 'string' && body.undoToken) ||
      (typeof body?.groupUndoToken === 'string' && body.groupUndoToken) ||
      (typeof body?.token === 'string' && body.token) ||
      c.req.header('x-undo-token');

    if (!undoToken) {
      throw new TaacError(
        TAAC_ERROR_CODES.ERR_UNDO_TOKEN_NOT_FOUND,
        'Missing undoToken in request body or header',
        400
      );
    }

    const pathToolId = c.req.param('toolId');
    await authorizeHttpUndo(runtime, undoToken, context);
    if (pathToolId !== undefined) {
      const record = await runtime.undoLedger?.getUndoRecord(undoToken);
      if (record && record.tenantId === context.tenantId && record.toolId !== pathToolId) {
        throw TaacError.inputValidationFailed(
          `Undo token does not belong to tool '${pathToolId}'`
        );
      }
    }
    await runtime.undo(undoToken, { context });
    return c.json({ success: true, undoToken, status: 'UNDONE' }, 200);
  };

  app.post(`${basePath}/tools/:toolId/undo`, handleUndo);
  app.post(`${basePath}/undo`, handleUndo);

  return app;
}
