// SPDX-License-Identifier: Apache-2.0
/**
 * @j-tech-sa/taac-http — Streaming Execution (SSE / NDJSON), Ranked Catalog & Batch Transactions
 *
 * 100% Web-Standard isomorphic (`ReadableStream`, `Response`, `AbortController`).
 * Zero `node:*` imports.
 */

import type { Context } from 'hono';
import {
  TaacError,
  isRoleAuthorized,
  toCompactCatalog,
  toFilteredCompactCatalog,
  rankCatalogTools,
  scrubErrorForVault,
  scrubCredentialsFromError,
  isCallerCredentialsPort,
  observeBlockedExecution,
  TRANSACTION_GROUP_TOOL_ID,
  type Runtime,
  type ExtendedToolContext,
  type ToolProgressEvent,
  type TransactionBatchStep,
} from '@j-tech-sa/taac';
import type { HttpAdapterOptions, HttpRecipient } from './types.ts';
import { extractToolContext } from './context.ts';

/** Supported HTTP execution progress streaming wire formats (`'sse'` or `'ndjson'`). */
export type HttpStreamMode = 'sse' | 'ndjson';

export function resolveHttpStreamMode(c: Context): HttpStreamMode | null {
  const queryStream = c.req.query('stream')?.toLowerCase();
  if (queryStream === 'sse') return 'sse';
  if (queryStream === 'ndjson' || queryStream === '1' || queryStream === 'true') return 'ndjson';

  const accept = (c.req.header('accept') ?? '').toLowerCase();
  if (accept.includes('text/event-stream')) return 'sse';
  if (accept.includes('application/x-ndjson')) return 'ndjson';
  return null;
}

export function createStreamingExecuteResponse(params: {
  runtime: Runtime<any>;
  toolId: string;
  context: ExtendedToolContext;
  input: unknown;
  recipient: HttpRecipient;
  approvalToken?: string | undefined;
  mode: HttpStreamMode;
}): Response {
  const { runtime, toolId, context, input, recipient, approvalToken, mode } = params;
  const encoder = new TextEncoder();
  const streamAbort = new AbortController();
  let onContextAbort: (() => void) | undefined;

  if (context.signal) {
    if (context.signal.aborted) {
      streamAbort.abort(context.signal.reason);
    } else {
      onContextAbort = () => streamAbort.abort(context.signal?.reason);
      context.signal.addEventListener('abort', onContextAbort, { once: true });
    }
  }

  const detachAbortListener = (): void => {
    if (onContextAbort && context.signal) {
      context.signal.removeEventListener('abort', onContextAbort);
      onContextAbort = undefined;
    }
  };

  const formatFrame = (type: 'progress' | 'result' | 'error', payload: Record<string, unknown>): Uint8Array => {
    if (mode === 'sse') {
      return encoder.encode(`event: ${type}\ndata: ${JSON.stringify(payload)}\n\n`);
    }
    return encoder.encode(`${JSON.stringify({ type, ...payload })}\n`);
  };

  const readable = new ReadableStream<Uint8Array>({
    async start(controller) {
      let closed = false;
      const enqueueSafe = (bytes: Uint8Array): void => {
        if (closed) return;
        try {
          controller.enqueue(bytes);
        } catch {
          closed = true;
        }
      };

      const { callerCredentials: _stripCreds, ...cleanCtx } = context;
      const streamContext: ExtendedToolContext = {
        ...cleanCtx,
        signal: streamAbort.signal,
        reportProgress: (progress: ToolProgressEvent) => {
          enqueueSafe(formatFrame('progress', { progress }));
        },
      };
      if (isCallerCredentialsPort(context.callerCredentials)) {
        Object.defineProperty(streamContext, 'callerCredentials', {
          value: context.callerCredentials,
          writable: false,
          enumerable: false,
          configurable: true,
        });
      }

      try {
        const receipt = await runtime.execute(toolId, streamContext, input, {
          recipient,
          dryRunApprovalToken: approvalToken,
        });
        enqueueSafe(formatFrame('result', { receipt }));
      } catch (err: unknown) {
        const safeErr = scrubCredentialsFromError(
          scrubErrorForVault(err, runtime.piiVault, recipient, context.tenantId),
          context.callerCredentials
        );
        const code = safeErr instanceof TaacError ? safeErr.code : 'ERR_EXECUTION_FAILED';
        const statusCode = safeErr instanceof TaacError ? safeErr.statusCode : 500;
        const message = safeErr instanceof Error ? safeErr.message : String(safeErr);
        const details = safeErr instanceof TaacError ? safeErr.details : undefined;
        enqueueSafe(
          formatFrame('error', {
            error: {
              code,
              message,
              statusCode,
              ...(details !== undefined ? { details } : {}),
            },
          })
        );
      } finally {
        detachAbortListener();
        if (!closed) {
          closed = true;
          try {
            controller.close();
          } catch {
            // Stream already closed by reader disconnect
          }
        }
      }
    },
    cancel(reason) {
      detachAbortListener();
      streamAbort.abort(reason ?? 'HTTP stream closed by client');
    },
  });

  return new Response(readable, {
    status: 200,
    headers: {
      'content-type':
        mode === 'sse'
          ? 'text/event-stream; charset=utf-8'
          : 'application/x-ndjson; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      'x-accel-buffering': 'no',
    },
  });
}

export async function handleHttpCatalogRequest(
  c: Context,
  runtime: Runtime<any>,
  options?: HttpAdapterOptions
): Promise<Response> {
  const { context } = await extractToolContext(c, options, undefined, undefined, runtime);
  const tools = runtime.registry?.listTools() ?? [];
  const authorized = tools.filter((t) =>
    isRoleAuthorized(context.callerRole, t.policy?.minRole ?? 'user', t.mutates)
  );

  const searchQuery = c.req.query('q')?.trim();
  const rawMaxTokens = c.req.query('maxTokens');
  const rawLimit = c.req.query('limit');
  const maxTokens = rawMaxTokens ? Number(rawMaxTokens) : undefined;
  const topK = rawLimit ? Number(rawLimit) : undefined;

  const mode = c.req.query('mode')?.toLowerCase();
  const isCompact =
    mode === 'compact' || (c.req.header('accept')?.includes('text/plain') ?? false);

  if (isCompact) {
    if (searchQuery || maxTokens !== undefined || topK !== undefined) {
      const filtered = toFilteredCompactCatalog(authorized, searchQuery ?? '', {
        ...(maxTokens !== undefined && Number.isFinite(maxTokens) ? { maxTokens } : {}),
        ...(topK !== undefined && Number.isFinite(topK) ? { topK } : {}),
      });
      return c.text(filtered.catalog, 200, {
        'content-type': 'text/plain; charset=utf-8',
        'x-tool-count': String(filtered.matches.length),
        'x-total-tokens': String(filtered.totalTokens),
      });
    }

    return c.text(toCompactCatalog(authorized), 200, {
      'content-type': 'text/plain; charset=utf-8',
      'x-tool-count': String(authorized.length),
    });
  }

  const selectedTools = searchQuery
    ? rankCatalogTools(authorized, searchQuery, {
        ...(topK !== undefined && Number.isFinite(topK) ? { topK } : {}),
        includeUnmatchedFallback: false,
      }).map((m) => m.tool)
    : topK !== undefined && Number.isFinite(topK)
      ? authorized.slice(0, Math.max(1, topK))
      : authorized;

  return c.json(
    {
      tools: selectedTools.map((t) => ({
        id: t.id,
        version: t.version,
        summary: t.summary,
        ...(t.summaryAr !== undefined ? { summaryAr: t.summaryAr } : {}),
        ...(t.tags !== undefined ? { tags: t.tags } : {}),
        mutates: t.mutates,
        policy: t.policy,
      })),
      total: selectedTools.length,
      role: context.callerRole,
    },
    200
  );
}

export async function handleHttpTransactionRequest(
  c: Context,
  runtime: Runtime<any>,
  options: HttpAdapterOptions | undefined,
  rawBody: unknown
): Promise<Response> {
  const { context, recipient, sanitizedBody } = await extractToolContext(
    c,
    options,
    rawBody,
    undefined,
    runtime
  );
  (c as unknown as { set?: (key: string, val: unknown) => void }).set?.(
    'taacRecipient',
    recipient
  );

  if (context.callerRole === 'auditor') {
    const err = TaacError.forbidden('Auditors are strictly read-only and cannot invoke transactions');
    observeBlockedExecution(runtime, {
      phase: 'transaction',
      toolId: TRANSACTION_GROUP_TOOL_ID,
      context,
      error: err,
      undoStatus: null,
    });
    throw err;
  }

  const bodyObj =
    sanitizedBody && typeof sanitizedBody === 'object' && !Array.isArray(sanitizedBody)
      ? (sanitizedBody as Record<string, unknown>)
      : {};
  const steps = bodyObj.steps as TransactionBatchStep[] | undefined;
  const allowIrreversibleSteps = bodyObj.allowIrreversibleSteps === true;
  const autoDryRun = bodyObj.autoDryRun === true;

  const commitReceipt = await runtime.executeTransaction(
    context,
    Array.isArray(steps) ? steps : [],
    {
      recipient,
      allowIrreversibleSteps,
      autoDryRun,
    }
  );
  return c.json(commitReceipt, 200);
}
