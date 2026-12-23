// SPDX-License-Identifier: Apache-2.0
/**
 * @j-tech-sa/taac-mcp — Thin Wire Adapter Seam (< 200 LOC)
 *
 * Wraps @modelcontextprotocol/sdk Server to expose J-TaaC tools over MCP wire protocol:
 * - Progressive Disclosure (Zone A <= 15 tok/tool compact index + bilingual < 250 tok ranker + Zone B <= 850 tok)
 * - Tri-Phase & multi-tool TransactionScope lifecycle (taac_dry_run -> taac_execute -> taac_undo)
 * - ToolAnnotations, `taac://` Resources, Streamable HTTP, progress notifications & confirmation elicitation
 */

import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { ListToolsRequestSchema, CallToolRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import {
  TaacError,
  TAAC_ERROR_CODES,
  toCompactCatalog,
  toFilteredCompactCatalog,
  toZoneBHydrationSchema,
  isRoleAuthorized,
  observeBlockedExecution,
  PiiSessionVault,
  type Runtime,
  type Role,
} from '@j-tech-sa/taac';
import type { McpAdapter, McpAdapterOptions } from './types.ts';
import {
  PROGRESSIVE_TOOLS,
  toMcpTool,
  findDomainTool,
  formatMcpError,
  buildToolContext,
  attachMcpRequestTelemetry,
  createMcpDryRunReceiptCache,
  sanitizeMcpInput,
  scrubDryRunReceipt,
  authorizeMcpUndo,
  getScopedMcpCredentials,
  generateCsprngId,
  VALID_ROLES,
  warnIfMcpDevClaimsInProduction,
} from './tools.ts';
import { registerMcpResources } from './resources.ts';
import { executeMcpTransaction, maybeElicitLaw4Confirmation } from './elicitation.ts';

/**
 * Creates a `@j-tech-sa/taac-mcp` wire adapter wrapping `@modelcontextprotocol/sdk` `Server`
 * to expose a J-TaaC runtime over `stdio` or custom MCP transports.
 */
export function createMcpAdapter(runtime: Runtime<any>, options?: McpAdapterOptions): McpAdapter {
  warnIfMcpDevClaimsInProduction(options, true);
  const mode = options?.mode ?? 'progressive';
  const enableResources = options?.enableResources !== false;
  const server = new Server(
    { name: options?.serverName ?? 'j-taac-mcp', version: options?.serverVersion ?? '0.4.0' },
    { capabilities: enableResources ? { tools: {}, resources: {} } : { tools: {} } }
  );
  const piiVault =
    options?.piiVault ??
    runtime.piiVault ??
    new PiiSessionVault(runtime.systemSecret ?? generateCsprngId('mcp-vault'));
  const cacheNow =
    options?.nowMs ?? (runtime as unknown as { nowMs?: () => number }).nowMs ?? Date.now;
  const dryRunCache = createMcpDryRunReceiptCache(512, 300_000, cacheNow);
  if (enableResources) {
    registerMcpResources(server, runtime, options, piiVault);
  }
  server.setRequestHandler(ListToolsRequestSchema, async () => {
    const domainTools = runtime.registry?.listTools() ?? [];
    if (mode === 'direct') return { tools: domainTools.map(toMcpTool) };
    if (mode === 'both') return { tools: [...PROGRESSIVE_TOOLS, ...domainTools.map(toMcpTool)] };
    return { tools: PROGRESSIVE_TOOLS };
  });
  server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
    const name = request.params.name;
    const rawArgs = (request.params.arguments ?? {}) as Record<string, unknown>;
    const reqMeta = request.params._meta as
      | { progressToken?: string | number | undefined; traceparent?: unknown }
      | undefined;
    let resolvedTenantId = options?.defaultTenantId;
    let resolvedCreds = getScopedMcpCredentials(options);
    const onEarly = (tid?: string, creds?: typeof resolvedCreds): void => {
      resolvedTenantId = tid ?? resolvedTenantId;
      resolvedCreds = creds ?? resolvedCreds;
    };
    try {
      if (name === 'taac_list_tools' || name === 'taac_catalog') {
        const context = await buildToolContext(runtime, options, rawArgs, undefined, false, onEarly);
        resolvedTenantId = context.tenantId;
        resolvedCreds = context.callerCredentials ?? resolvedCreds;
        if (rawArgs.minRole !== undefined && !VALID_ROLES.has(String(rawArgs.minRole).toLowerCase() as Role)) {
          throw TaacError.rbacDenied(`Invalid minRole filter: '${rawArgs.minRole}'`);
        }
        const tools = (runtime.registry?.listTools() ?? []).filter((t) =>
          isRoleAuthorized(context.callerRole, t.policy?.minRole ?? 'user', t.mutates)
        );
        const filter = typeof rawArgs.filter === 'string' ? rawArgs.filter.toLowerCase() : undefined;
        const filtered = filter
          ? tools.filter(
              (t) =>
                t.id.toLowerCase().includes(filter) ||
                t.summary.toLowerCase().includes(filter) ||
                (t.summaryAr ?? '').toLowerCase().includes(filter)
            )
          : tools;
        const minRole = typeof rawArgs.minRole === 'string' ? (rawArgs.minRole.toLowerCase() as Role) : undefined;
        const finalTools = minRole
          ? filtered.filter((t) => isRoleAuthorized(t.policy?.minRole ?? 'user', minRole, t.mutates))
          : filtered;
        const query = typeof rawArgs.query === 'string' ? rawArgs.query.trim() : '';
        const maxTokens = typeof rawArgs.maxTokens === 'number' ? rawArgs.maxTokens : undefined;
        const text =
          query.length > 0 || maxTokens !== undefined
            ? toFilteredCompactCatalog(finalTools, query, maxTokens !== undefined ? { maxTokens } : undefined).catalog
            : toCompactCatalog(finalTools);
        return { content: [{ type: 'text', text }], isError: false };
      }

      if (name === 'taac_inspect_tool' || name === 'taac_inspect') {
        const context = await buildToolContext(runtime, options, rawArgs, undefined, false, onEarly);
        resolvedTenantId = context.tenantId;
        resolvedCreds = context.callerCredentials ?? resolvedCreds;
        const toolId = typeof rawArgs.toolId === 'string' ? rawArgs.toolId : '';
        if (!toolId) throw TaacError.toolNotFound('toolId parameter is required');
        const tool = runtime.registry?.getTool(toolId);
        if (!tool) throw TaacError.toolNotFound(toolId);
        if (!isRoleAuthorized(context.callerRole, tool.policy?.minRole ?? 'user', false)) {
          throw TaacError.rbacDenied(`Role '${context.callerRole}' is not authorized to inspect '${tool.id}'`);
        }
        return {
          content: [{ type: 'text', text: JSON.stringify(toZoneBHydrationSchema(tool), null, 2) }],
          isError: false,
        };
      }

      if (name === 'taac_dry_run') {
        const toolId = typeof rawArgs.toolId === 'string' ? rawArgs.toolId : '';
        const tool = toolId ? runtime.registry?.getTool(toolId) : undefined;
        const context = attachMcpRequestTelemetry(await buildToolContext(runtime, options, rawArgs, tool, false, onEarly), reqMeta, extra, piiVault);
        resolvedTenantId = context.tenantId;
        resolvedCreds = context.callerCredentials ?? resolvedCreds;
        if (!toolId) throw TaacError.toolNotFound('toolId parameter is required');
        if (!tool) throw TaacError.toolNotFound(toolId);
        const rawInput = rawArgs.input && typeof rawArgs.input === 'object' ? rawArgs.input : {};
        const cleanDryInput = sanitizeMcpInput(rawInput, tool, false);
        const receipt = await runtime.dryRun(toolId, context, cleanDryInput, { piiVault });
        const safeReceipt = scrubDryRunReceipt(receipt, piiVault, context.recipient, tool, context.tenantId);
        dryRunCache.set({
          tenantId: context.tenantId,
          callerId: context.callerId,
          toolId: tool.id,
          input: cleanDryInput,
          receipt: safeReceipt,
        });
        return { content: [{ type: 'text', text: JSON.stringify(safeReceipt, null, 2) }], isError: false };
      }

      if (name === 'taac_transaction' || name === 'taac_transaction_execute' || (name === 'taac_execute' && rawArgs.steps !== undefined)) {
        return await executeMcpTransaction(server, runtime, options, rawArgs, piiVault, reqMeta, extra, (ctx) => {
          resolvedTenantId = ctx.tenantId;
          resolvedCreds = ctx.callerCredentials ?? resolvedCreds;
        }, onEarly, (p) => dryRunCache.get(p));
      }

      if (name === 'taac_execute') {
        const toolId = typeof rawArgs.toolId === 'string' ? rawArgs.toolId : '';
        const tool = toolId ? runtime.registry?.getTool(toolId) : undefined;
        const context = attachMcpRequestTelemetry(await buildToolContext(runtime, options, rawArgs, tool, false, onEarly), reqMeta, extra, piiVault);
        resolvedTenantId = context.tenantId;
        resolvedCreds = context.callerCredentials ?? resolvedCreds;
        if (!toolId) throw TaacError.toolNotFound('toolId parameter is required');
        if (!tool) throw TaacError.toolNotFound(toolId);
        const cleanInput = sanitizeMcpInput(rawArgs.input && typeof rawArgs.input === 'object' ? rawArgs.input : {}, tool, false);
        const dryRunApprovalToken = typeof rawArgs.dryRunApprovalToken === 'string' ? rawArgs.dryRunApprovalToken : context.dryRunApprovalToken;
        const cachedDryRun = dryRunCache.get({
          tenantId: context.tenantId,
          callerId: context.callerId,
          toolId: tool.id,
          dryRunApprovalToken,
          input: cleanInput,
        });
        await maybeElicitLaw4Confirmation(server, options, tool, context, cleanInput, extra?.signal, piiVault, runtime, extra?.requestId, cachedDryRun);
        const receipt = await runtime.execute(toolId, context, cleanInput, { recipient: context.recipient, dryRunApprovalToken, piiVault });
        dryRunCache.consume({
          tenantId: context.tenantId,
          callerId: context.callerId,
          toolId: tool.id,
          dryRunApprovalToken,
          input: cleanInput,
        });
        return { content: [{ type: 'text', text: JSON.stringify(receipt, null, 2) }], isError: false };
      }

      if (name === 'taac_undo') {
        const context = attachMcpRequestTelemetry(await buildToolContext(runtime, options, rawArgs, undefined, false, onEarly), reqMeta, extra, piiVault);
        resolvedTenantId = context.tenantId;
        resolvedCreds = context.callerCredentials ?? resolvedCreds;
        const undoToken = typeof rawArgs.undoToken === 'string' && rawArgs.undoToken ? rawArgs.undoToken : typeof rawArgs.groupUndoToken === 'string' ? rawArgs.groupUndoToken : '';
        if (!undoToken && context.callerRole !== 'auditor') throw new TaacError(TAAC_ERROR_CODES.ERR_UNDO_TOKEN_NOT_FOUND, 'undoToken parameter is required', 400);
        await authorizeMcpUndo(runtime, undoToken, context);
        await runtime.undo(undoToken, { context, piiVault });
        return { content: [{ type: 'text', text: JSON.stringify({ success: true, undoToken, status: 'UNDONE' }, null, 2) }], isError: false };
      }

      const tool = findDomainTool(runtime.registry, name);
      const context = attachMcpRequestTelemetry(await buildToolContext(runtime, options, rawArgs, tool, true, onEarly), reqMeta, extra, piiVault);
      resolvedTenantId = context.tenantId;
      resolvedCreds = context.callerCredentials ?? resolvedCreds;
      if (!tool) throw TaacError.toolNotFound(`Tool "${name}" not found`);
      if (tool.mutates && context.callerRole === 'auditor') {
        const err = TaacError.forbidden('Auditors are strictly read-only and cannot invoke mutating tools');
        observeBlockedExecution(runtime, {
          phase: 'execute',
          toolId: tool.id,
          context,
          error: err,
          undoStatus: null,
        });
        throw err;
      }
      const cleanInput = sanitizeMcpInput(rawArgs, tool, true);
      const cachedDryRun = dryRunCache.get({
        tenantId: context.tenantId,
        callerId: context.callerId,
        toolId: tool.id,
        dryRunApprovalToken: context.dryRunApprovalToken,
        input: cleanInput,
      });
      await maybeElicitLaw4Confirmation(server, options, tool, context, cleanInput, extra?.signal, piiVault, runtime, extra?.requestId, cachedDryRun);
      const receipt = await runtime.execute(tool.id, context, cleanInput, { recipient: context.recipient, dryRunApprovalToken: context.dryRunApprovalToken, piiVault });
      dryRunCache.consume({
        tenantId: context.tenantId,
        callerId: context.callerId,
        toolId: tool.id,
        dryRunApprovalToken: context.dryRunApprovalToken,
        input: cleanInput,
      });
      return { content: [{ type: 'text', text: JSON.stringify(receipt, null, 2) }], isError: false };
    } catch (err: unknown) {
      return formatMcpError(err, piiVault, resolvedTenantId, resolvedCreds);
    }
  });
  return {
    get server() { return server; },
    async connect(transport: Transport): Promise<void> { await server.connect(transport); },
    async startStdio(): Promise<void> { await server.connect(new StdioServerTransport()); },
    async close(): Promise<void> { await server.close(); },
  };
}
