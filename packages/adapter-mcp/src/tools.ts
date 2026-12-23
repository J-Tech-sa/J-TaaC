// SPDX-License-Identifier: Apache-2.0
/**
 * @j-tech-sa/taac-mcp — Meta-Tool Definitions, Schema Converters, Claim Guard & HTTP Helpers
 */

import { createHash } from 'node:crypto';
import type { Tool, ToolAnnotations, CallToolResult, ServerNotification } from '@modelcontextprotocol/sdk/types.js';
import {
  toToolJsonSchema,
  scrubForLedger,
  scrubErrorForVault,
  mergePortObjects,
  VALID_ROLES,
  VALID_RECIPIENTS,
  CLAIM_KEYS,
  ATTESTATION_KEYS,
  generateCsprngId,
  getDeclaredInputKeys,
  stripUnverifiedClaimKeys,
  parseSingleClaim,
  enforceClaim,
  parseBooleanClaim,
  enforceBooleanClaim,
  scrubDryRunReceipt,
  authorizeAdapterUndo,
  parseTraceparent,
  markAuthoritativeComputeStateHash,
  createCallerCredentialsPort,
  extractCallerCredentialsFromHeaders,
  isCallerCredentialsPort,
  scrubCredentialsFromError,
  canonicalizeJson,
  TaacError,
  TAAC_ERROR_CODES,
  type CallerCredentialsPort,
  type CallerCredentialsSnapshot,
  type ClaimKey,
  type AttestationKey,
  type DryRunReceipt,
  type PiiSessionVault,
  type ToolDefinition,
  type ToolProgressEvent,
  type ToolRegistry,
  type Role,
  type Runtime,
} from '@j-tech-sa/taac';
import type {
  McpAdapterOptions,
  McpContextOverrides,
  McpElicitationChallenge,
  McpRecipient,
  McpResolvedContext,
  McpStreamableHttpOptions,
} from './types.ts';

export { VALID_ROLES, generateCsprngId, scrubDryRunReceipt };
export const authorizeMcpUndo = authorizeAdapterUndo;
export const sanitizeMcpInput = stripUnverifiedClaimKeys;
/** Default maximum HTTP request body size in bytes (`1_048_576` = 1 MiB) before returning `413 Payload Too Large`. */
export const DEFAULT_MAX_MCP_HTTP_BODY_BYTES = 1_048_576; // 1 MB default payload cap

const warnedMcpDevOptions = new WeakSet<object>();
const GATEWAY_MANAGED_DEV_WARN_SYMBOL = Symbol.for('@j-tech-sa/taac-mcp.gatewayManagedDevWarn');

function isMcpProductionNodeEnv(): boolean {
  const proc = (
    globalThis as unknown as {
      process?: { env?: Record<string, string | undefined> | undefined } | undefined;
    }
  ).process;
  return proc?.env?.NODE_ENV === 'production';
}

export function warnIfMcpDevClaimsInProduction(
  options?: McpAdapterOptions,
  forcePerAdapter = false
): void {
  if (options?.allowUnverifiedClaimsForDev !== true || !isMcpProductionNodeEnv()) {
    return;
  }
  const optRecord = options as unknown as Record<PropertyKey, unknown>;
  if (optRecord[GATEWAY_MANAGED_DEV_WARN_SYMBOL] === true) {
    return;
  }
  if (!forcePerAdapter && warnedMcpDevOptions.has(options)) {
    return;
  }
  warnedMcpDevOptions.add(options);
  console.warn(
    '[J-TaaC MCP] WARNING: allowUnverifiedClaimsForDev=true is enabled while NODE_ENV=production. Unverified MCP tool arguments can spoof callerRole, tenantId, and callerId.'
  );
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/**
 * Derives MCP `ToolAnnotations` (`readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`)
 * from a J-TaaC `ToolDefinition`'s mutability, step-up, and irreversibility policy.
 */
export function toToolAnnotations(tool: ToolDefinition): ToolAnnotations {
  const irrev = tool.irreversibleReason ?? tool.policy?.irreversibleReason;
  const stepUp = tool.policy?.requiresStepUp ?? (tool as { requiresStepUp?: unknown }).requiresStepUp;
  return {
    title: tool.id,
    readOnlyHint: !tool.mutates,
    destructiveHint: Boolean(tool.mutates && (irrev || stepUp)),
    idempotentHint: !tool.mutates,
    openWorldHint: false,
  };
}

/**
 * The 5 Zone A progressive-disclosure MCP meta-tools (`taac_list_tools`, `taac_inspect_tool`,
 * `taac_dry_run`, `taac_execute`, and `taac_undo`).
 */
export const PROGRESSIVE_TOOLS: Tool[] = [
  {
    name: 'taac_list_tools',
    description: 'List available J-TaaC tools with compact Zone A catalog index (<= 15 tok/tool) or bilingual BM25 query ranking (< 250 tok).',
    annotations: {
      title: 'taac_list_tools',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: 'object',
      properties: {
        filter: { type: 'string', description: 'Optional substring filter matching ID or summary' },
        query: { type: 'string', description: 'Optional Arabic/English semantic BM25 query' },
        maxTokens: { type: 'number', description: 'Optional Zone A token budget cap (default 240 when query is supplied)' },
        minRole: { type: 'string', enum: ['admin', 'team', 'user', 'auditor'], description: 'Filter by minimum required role' },
      },
    },
  },
  {
    name: 'taac_inspect_tool',
    description: 'Hydrate full Zone B draft-2020-12 input/output schema and mutability contract for an active tool (<= 850 tok).',
    annotations: {
      title: 'taac_inspect_tool',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: 'object',
      properties: { toolId: { type: 'string', description: 'The unique tool ID to inspect' } },
      required: ['toolId'],
    },
  },
  {
    name: 'taac_dry_run',
    description: 'Execute side-effect-free dry-run preview, computing state diff and issuing cryptographically signed dryRunApprovalToken.',
    annotations: {
      title: 'taac_dry_run',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: 'object',
      properties: {
        toolId: { type: 'string', description: 'The unique tool ID' },
        input: { type: 'object', description: 'Tool input payload' },
        idempotencyKey: { type: 'string', description: 'Optional idempotency key' },
      },
      required: ['toolId', 'input'],
    },
  },
  {
    name: 'taac_execute',
    description: 'Transactionally execute a single tool mutation or multi-step composite transaction saga (emitting undoToken or groupUndoToken, 0.0 B raw PII).',
    annotations: {
      title: 'taac_execute',
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: false,
    },
    inputSchema: {
      type: 'object',
      properties: {
        toolId: { type: 'string', description: 'The unique tool ID for single-tool execution' },
        input: { type: 'object', description: 'Tool input payload for single-tool execution' },
        dryRunApprovalToken: { type: 'string', description: 'Cryptographic approval token from dryRun' },
        idempotencyKey: { type: 'string', description: 'Optional idempotency key' },
        steps: {
          type: 'array',
          description: 'Optional multi-step composite transaction saga (rolls back LIFO N..1 on mid-chain failure)',
          items: {
            type: 'object',
            properties: {
              toolId: { type: 'string' },
              input: { type: 'object' },
              dryRunApprovalToken: { type: 'string' },
            },
            required: ['toolId', 'input'],
          },
        },
        allowIrreversibleSteps: { type: 'boolean', description: 'Explicitly allow irreversible steps inside composite transaction' },
        autoDryRun: { type: 'boolean', description: 'Automatically compute dryRun preconditions per step (default: false)' },
      },
    },
  },
  {
    name: 'taac_undo',
    description: 'Deterministically reverse committed single mutation or composite groupUndoToken transaction.',
    annotations: {
      title: 'taac_undo',
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
    inputSchema: {
      type: 'object',
      properties: { undoToken: { type: 'string', description: 'Cryptographic undoToken or groupUndoToken emitted by execute' } },
      required: ['undoToken'],
    },
  },
];

/**
 * Projects a J-TaaC `ToolDefinition` into an MCP `Tool` descriptor with JSON Schema `inputSchema`
 * and derived `ToolAnnotations`.
 */
export function toMcpTool(tool: ToolDefinition): Tool {
  const parameters = (toToolJsonSchema(tool).function?.parameters ?? { type: 'object', properties: {} }) as Record<string, unknown>;
  return {
    name: tool.id,
    description: tool.summaryAr ? `${tool.summary} (${tool.summaryAr})` : tool.summary,
    annotations: toToolAnnotations(tool),
    inputSchema: parameters as Tool['inputSchema'],
  };
}

export function findDomainTool(registry: ToolRegistry | undefined, name: string): ToolDefinition | undefined {
  if (!registry) return undefined;
  const exact = registry.getTool(name);
  if (exact) return exact;
  for (const t of registry.listTools()) {
    if (t.id === name || t.id.replace(/\./g, '_') === name || t.id.replace(/\./g, '__') === name) return t;
  }
  return undefined;
}

export function attachMcpCallerCredentials<T extends object>(
  target: T,
  creds: CallerCredentialsPort | undefined
): T {
  if (creds) {
    Object.defineProperty(target, 'callerCredentials', {
      value: creds,
      writable: false,
      enumerable: false,
      configurable: true,
    });
  }
  return target;
}

const SCOPED_MCP_CREDS_GETTER = Symbol.for('@j-tech-sa/taac-mcp.scopedCredsGetter');
const SCOPED_MCP_TRACEPARENT_GETTER = Symbol.for('@j-tech-sa/taac-mcp.scopedTraceparentGetter');

export function getScopedMcpCredentials(
  options?: McpAdapterOptions
): CallerCredentialsPort | undefined {
  const getter = (
    options as unknown as Record<PropertyKey, (() => CallerCredentialsPort | undefined) | undefined>
  )?.[SCOPED_MCP_CREDS_GETTER];
  return typeof getter === 'function' ? getter() : undefined;
}

export function getScopedMcpTraceparent(options?: McpAdapterOptions): string | undefined {
  const getter = (
    options as unknown as Record<PropertyKey, (() => string | undefined) | undefined>
  )?.[SCOPED_MCP_TRACEPARENT_GETTER];
  return typeof getter === 'function' ? getter() : undefined;
}

export function formatMcpError(
  err: unknown,
  piiVault?: PiiSessionVault,
  tenantId?: string,
  callerCredentials?: CallerCredentialsPort
): CallToolResult {
  const piiSafeErr = piiVault ? scrubErrorForVault(err, piiVault, 'mcp', tenantId) : err;
  const safeErr = callerCredentials
    ? scrubCredentialsFromError(piiSafeErr, callerCredentials)
    : piiSafeErr;
  const isTaac = safeErr instanceof TaacError;
  const rawErr = safeErr as unknown as Record<string, unknown>;
  const isZod = safeErr instanceof Error && (safeErr.name === 'ZodError' || (rawErr && 'issues' in rawErr));
  const code = isTaac ? safeErr.code : isZod ? TAAC_ERROR_CODES.ERR_INPUT_VALIDATION_FAILED : 'ERR_EXECUTION_FAILED';
  const statusCode = isTaac ? safeErr.statusCode : isZod ? 400 : 500;
  const details = isTaac ? safeErr.details : isZod ? rawErr?.issues : undefined;
  const message = safeErr instanceof Error ? safeErr.message : String(safeErr);
  const inner = { code, message, statusCode, ...(details !== undefined ? { details } : {}) };
  return { isError: true, content: [{ type: 'text', text: JSON.stringify({ ...inner, error: inner }, null, 2) }] };
}

export async function buildToolContext(
  runtime: Runtime<any>,
  options: McpAdapterOptions | undefined,
  args: Record<string, unknown>,
  tool?: ToolDefinition,
  isDirectCall = false,
  onEarlyResolved?: (tenantId: string | undefined, creds: CallerCredentialsPort | undefined) => void
): Promise<McpResolvedContext> {
  warnIfMcpDevClaimsInProduction(options);
  const allowDev = options?.allowUnverifiedClaimsForDev === true;
  const custom = options?.contextFactory ? await options.contextFactory() : undefined;
  const earlyCreds =
    custom?.callerCredentials !== undefined
      ? isCallerCredentialsPort(custom.callerCredentials)
        ? custom.callerCredentials
        : createCallerCredentialsPort(custom.callerCredentials as CallerCredentialsSnapshot)
      : getScopedMcpCredentials(options);
  onEarlyResolved?.(custom?.tenantId ?? options?.defaultTenantId, earlyCreds);
  const declared = getDeclaredInputKeys(tool);
  const claims: Record<ClaimKey, unknown[]> = { callerRole: [], tenantId: [], callerId: [], recipient: [] };
  const attestations: Record<AttestationKey, unknown[]> = {
    stepUpConfirmed: [],
    irreversibleConfirmed: [],
    attestedIrreversible: [],
  };

  if (
    ((!isDirectCall || !declared.has('callerCredentials')) &&
      'callerCredentials' in args &&
      args.callerCredentials !== undefined) ||
    (!isDirectCall &&
      isPlainObject(args.input) &&
      !declared.has('callerCredentials') &&
      'callerCredentials' in args.input &&
      args.input.callerCredentials !== undefined)
  ) {
    throw TaacError.rbacDenied('callerCredentials cannot be supplied or spoofed via MCP tool arguments');
  }

  for (const k of CLAIM_KEYS) {
    if ((!isDirectCall || !declared.has(k)) && k in args && args[k] !== undefined) claims[k].push(args[k]);
    if (!isDirectCall && isPlainObject(args.input) && !declared.has(k) && k in args.input && args.input[k] !== undefined) {
      claims[k].push(args.input[k]);
    }
  }

  for (const k of ATTESTATION_KEYS) {
    if ((!isDirectCall || !declared.has(k)) && k in args && args[k] !== undefined) attestations[k].push(args[k]);
    if (!isDirectCall && isPlainObject(args.input) && !declared.has(k) && k in args.input && args.input[k] !== undefined) {
      attestations[k].push(args.input[k]);
    }
  }

  const claimedRole = parseSingleClaim(claims.callerRole, 'callerRole', true, 'arguments');
  if (claimedRole !== undefined && !VALID_ROLES.has(claimedRole as Role)) {
    throw TaacError.rbacDenied(`Invalid caller role: '${claimedRole}'. Allowed roles: admin, team, user, auditor`);
  }
  enforceClaim(claimedRole, custom?.callerRole, allowDev, 'callerRole');

  const claimedTenant = parseSingleClaim(claims.tenantId, 'tenantId', false, 'arguments');
  enforceClaim(claimedTenant, custom?.tenantId, allowDev, 'tenantId');

  const claimedCaller = parseSingleClaim(claims.callerId, 'callerId', false, 'arguments');
  enforceClaim(claimedCaller, custom?.callerId, allowDev, 'callerId');

  const claimedRecipient = parseSingleClaim(claims.recipient, 'recipient', true, 'arguments');
  if (claimedRecipient !== undefined) {
    if (!VALID_RECIPIENTS.has(claimedRecipient as McpRecipient)) {
      throw TaacError.rbacDenied(`Invalid MCP recipient claim: '${claimedRecipient}'`);
    }
    if (claimedRecipient === 'human' && custom?.recipient !== 'human') {
      throw TaacError.rbacDenied("MCP recipient cannot be escalated to 'human' via tool arguments");
    }
  }
  enforceClaim(claimedRecipient, custom?.recipient, allowDev, 'recipient');

  const claimedStepUp = parseBooleanClaim(attestations.stepUpConfirmed, 'stepUpConfirmed', 'arguments');
  enforceBooleanClaim(claimedStepUp, custom?.stepUpConfirmed, allowDev, 'stepUpConfirmed');

  const claimedIrreversible = parseBooleanClaim(
    attestations.irreversibleConfirmed,
    'irreversibleConfirmed',
    'arguments'
  );
  enforceBooleanClaim(claimedIrreversible, custom?.irreversibleConfirmed, allowDev, 'irreversibleConfirmed');

  const claimedAttestedIrreversible = parseBooleanClaim(
    attestations.attestedIrreversible,
    'attestedIrreversible',
    'arguments'
  );
  enforceBooleanClaim(
    claimedAttestedIrreversible,
    custom?.attestedIrreversible,
    allowDev,
    'attestedIrreversible'
  );

  const callerRole: Role = custom?.callerRole ?? (claimedRole as Role | undefined) ?? options?.defaultCallerRole ?? 'user';
  const tenantId = custom?.tenantId ?? claimedTenant ?? options?.defaultTenantId ?? 'default';
  const callerId = custom?.callerId ?? claimedCaller ?? options?.defaultCallerId ?? 'mcp-client';
  const recipient: McpRecipient = custom?.recipient ?? (claimedRecipient as McpRecipient | undefined) ?? 'mcp';
  const idempotencyKey =
    custom?.idempotencyKey ?? ((typeof args?.idempotencyKey === 'string' && args.idempotencyKey) || generateCsprngId('idemp'));
  const dryRunApprovalToken =
    (typeof args?.dryRunApprovalToken === 'string' && args.dryRunApprovalToken) || custom?.dryRunApprovalToken;
  const sessionId = custom?.sessionId ?? ((typeof args?.sessionId === 'string' && args.sessionId) || options?.sessionId);
  const nowMsFn = custom?.nowMs ?? options?.nowMs ?? (runtime as unknown as { nowMs?: () => number }).nowMs ?? (() => Date.now());
  const stepUpConfirmed = custom?.stepUpConfirmed ?? (allowDev ? claimedStepUp : undefined);
  const irreversibleConfirmed = custom?.irreversibleConfirmed ?? (allowDev ? claimedIrreversible : undefined);
  const attestedIrreversible =
    custom?.attestedIrreversible ?? (allowDev ? claimedAttestedIrreversible : undefined);

  // Place ONLY explicit caller/override ports into context.ports so execution.ts
  // mergePortObjects(runtime.ports, tool.ports, context.ports) lets stepTool.ports override runtime.ports
  const resolvedPorts = mergePortObjects(custom?.ports);
  const devStateHash = allowDev && typeof args?.stateHash === 'string' ? args.stateHash : undefined;

  const resolvedCreds: CallerCredentialsPort | undefined =
    custom?.callerCredentials !== undefined ? earlyCreds : undefined;

  const {
    recipient: _ignoredRecipient,
    ports: _ignoredPorts,
    callerCredentials: _ignoredCreds,
    traceparent: _ignoredTraceparent,
    ...customContext
  } = custom ?? {};
  const customTraceparent =
    typeof custom?.traceparent === 'string' && parseTraceparent(custom.traceparent)
      ? custom.traceparent.trim()
      : undefined;
  const rawHttpTraceparent = getScopedMcpTraceparent(options);
  const httpTraceparent =
    customTraceparent === undefined &&
    typeof rawHttpTraceparent === 'string' &&
    parseTraceparent(rawHttpTraceparent)
      ? rawHttpTraceparent.trim()
      : undefined;
  const resolvedTraceparent = customTraceparent ?? httpTraceparent;
  const context: McpResolvedContext = attachMcpCallerCredentials(
    {
      ...customContext,
      ports: resolvedPorts,
      tenantId,
      callerId,
      callerRole,
      recipient,
      idempotencyKey,
      computeStateHash:
        custom?.computeStateHash ??
        (devStateHash !== undefined ? async () => devStateHash : async () => ''),
      nowIso: () => new Date(nowMsFn()).toISOString(),
      nowMs: nowMsFn,
      ...(sessionId ? { sessionId } : {}),
      ...(resolvedTraceparent !== undefined ? { traceparent: resolvedTraceparent } : {}),
      ...(dryRunApprovalToken ? { dryRunApprovalToken } : {}),
      ...(stepUpConfirmed !== undefined ? { stepUpConfirmed } : {}),
      ...(irreversibleConfirmed !== undefined ? { irreversibleConfirmed } : {}),
      ...(attestedIrreversible !== undefined ? { attestedIrreversible } : {}),
    },
    resolvedCreds
  );
  if (Boolean(custom?.computeStateHash || devStateHash !== undefined)) {
    markAuthoritativeComputeStateHash(context);
  }
  return context;
}

export interface McpHandlerExtraLike {
  requestId?: string | number | undefined;
  signal?: AbortSignal;
  _meta?: { progressToken?: string | number | undefined; traceparent?: unknown };
  sendNotification?: (notification: ServerNotification) => Promise<void>;
}

export function attachMcpRequestTelemetry(
  context: McpResolvedContext,
  requestMeta: { progressToken?: string | number | undefined; traceparent?: unknown } | undefined,
  extra: McpHandlerExtraLike | undefined,
  piiVault: PiiSessionVault
): McpResolvedContext {
  if (extra?.signal && !context.signal) {
    context.signal = extra.signal;
  }
  if (context.traceparent === undefined) {
    if (typeof requestMeta?.traceparent === 'string' && parseTraceparent(requestMeta.traceparent)) {
      context.traceparent = requestMeta.traceparent.trim();
    } else if (
      typeof extra?._meta?.traceparent === 'string' &&
      parseTraceparent(extra._meta.traceparent)
    ) {
      context.traceparent = extra._meta.traceparent.trim();
    }
  }
  const progressToken = requestMeta?.progressToken ?? extra?._meta?.progressToken;
  if (progressToken !== undefined && typeof extra?.sendNotification === 'function') {
    const prevReport = context.reportProgress;
    context.reportProgress = async (event: ToolProgressEvent): Promise<void> => {
      if (prevReport) await prevReport(event);
      const safeMessage =
        typeof event.message === 'string'
          ? String(scrubForLedger(event.message, piiVault, undefined, context.tenantId))
          : undefined;
      await extra.sendNotification!({
        method: 'notifications/progress',
        params: {
          progressToken,
          progress: event.current ?? event.percent ?? 0,
          ...(event.total !== undefined ? { total: event.total } : {}),
          ...(safeMessage !== undefined ? { message: safeMessage } : {}),
        },
      });
    };
  }
  return context;
}

export async function readBoundedMcpRequestBody(
  req: Request,
  maxBodyBytes: number = DEFAULT_MAX_MCP_HTTP_BODY_BYTES
): Promise<{ ok: true; req: Request } | { ok: false; response: Response }> {
  const limit =
    Number.isFinite(maxBodyBytes) && maxBodyBytes > 0
      ? maxBodyBytes
      : DEFAULT_MAX_MCP_HTTP_BODY_BYTES;
  const payloadTooLargeResponse = (): Response =>
    new Response(
      JSON.stringify({
        jsonrpc: '2.0',
        error: {
          code: -32000,
          message: `ERR_PAYLOAD_TOO_LARGE: Request body exceeds maximum allowed size of ${limit} bytes`,
        },
        id: null,
      }),
      { status: 413, headers: { 'Content-Type': 'application/json' } }
    );

  const rawCl = req.headers.get('content-length');
  if (rawCl !== null && rawCl.trim().length > 0) {
    const declared = Number(rawCl);
    if (!Number.isFinite(declared) || declared < 0) {
      return {
        ok: false,
        response: new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            error: { code: -32700, message: 'Invalid Content-Length header' },
            id: null,
          }),
          { status: 400, headers: { 'Content-Type': 'application/json' } }
        ),
      };
    }
    if (declared > limit) {
      return { ok: false, response: payloadTooLargeResponse() };
    }
  }

  if (!req.body || req.method.toUpperCase() === 'GET' || req.method.toUpperCase() === 'HEAD') {
    return { ok: true, req };
  }

  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value && value.byteLength > 0) {
        totalBytes += value.byteLength;
        if (totalBytes > limit) {
          await reader.cancel().catch(() => {});
          return { ok: false, response: payloadTooLargeResponse() };
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }

  let bodyBytes: Uint8Array;
  if (chunks.length === 0) {
    bodyBytes = new Uint8Array(0);
  } else if (chunks.length === 1) {
    bodyBytes = chunks[0]!;
  } else {
    bodyBytes = new Uint8Array(totalBytes);
    let offset = 0;
    for (const c of chunks) {
      bodyBytes.set(c, offset);
      offset += c.byteLength;
    }
  }

  const boundedReq = new Request(req.url, {
    method: req.method,
    headers: req.headers,
    ...(bodyBytes.byteLength > 0 ? { body: bodyBytes } : {}),
    ...(req.signal ? { signal: req.signal } : {}),
  });
  return { ok: true, req: boundedReq };
}

export function ensureGlobalWebCrypto(): void {
  const g = globalThis as unknown as {
    crypto?: unknown;
    process?: { getBuiltinModule?: (id: string) => { webcrypto?: unknown } | undefined };
  };
  if (!g.crypto) {
    const wc = g.process?.getBuiltinModule?.('node:crypto')?.webcrypto;
    if (wc) {
      Object.defineProperty(globalThis, 'crypto', {
        value: wc,
        configurable: true,
        writable: true,
      });
    }
  }
}

export function jsonRpcErrorResponse(status: number, code: number, message: string): Response {
  return new Response(
    JSON.stringify({ jsonrpc: '2.0', error: { code, message }, id: null }),
    { status, headers: { 'Content-Type': 'application/json' } }
  );
}

/** Default allowlisted `Host` authorities (`localhost`, `127.0.0.1`, `[::1]`, `::1`) for DNS rebinding protection. */
export const DEFAULT_MCP_ALLOWED_HOSTS: readonly string[] = Object.freeze([
  'localhost',
  '127.0.0.1',
  '[::1]',
  '::1',
]);

interface ParsedHostAuthority {
  hostname: string;
  port?: string | undefined;
}

function parseMcpHostAuthority(raw: string): ParsedHostAuthority | undefined {
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed || trimmed === '*' || /[\s@/?#\\,;]|[\u0000-\u001f\u007f]/.test(trimmed)) {
    return undefined;
  }

  if (trimmed.startsWith('[')) {
    const closeIdx = trimmed.indexOf(']');
    if (closeIdx <= 1) return undefined;
    const ipv6Raw = trimmed.slice(1, closeIdx);
    const rest = trimmed.slice(closeIdx + 1);
    let port: string | undefined;
    if (rest.length > 0) {
      if (!rest.startsWith(':')) return undefined;
      const rawPort = rest.slice(1);
      if (!/^\d+$/.test(rawPort)) return undefined;
      const portNum = Number(rawPort);
      if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) return undefined;
      port = String(portNum);
    }
    try {
      const parsed = new URL(`http://[${ipv6Raw}]`);
      const normHost = parsed.hostname.toLowerCase();
      if (!normHost.startsWith('[') || !normHost.endsWith(']')) return undefined;
      return { hostname: normHost.slice(1, -1), ...(port !== undefined ? { port } : {}) };
    } catch {
      return undefined;
    }
  }

  const firstColon = trimmed.indexOf(':');
  if (firstColon !== -1 && trimmed.indexOf(':', firstColon + 1) !== -1) {
    if (trimmed.includes('[') || trimmed.includes(']')) return undefined;
    try {
      const parsed = new URL(`http://[${trimmed}]`);
      const normHost = parsed.hostname.toLowerCase();
      if (!normHost.startsWith('[') || !normHost.endsWith(']')) return undefined;
      return { hostname: normHost.slice(1, -1) };
    } catch {
      return undefined;
    }
  }

  if (trimmed.includes('[') || trimmed.includes(']')) return undefined;

  let hostPart = trimmed;
  let port: string | undefined;
  if (firstColon !== -1) {
    hostPart = trimmed.slice(0, firstColon);
    const rawPort = trimmed.slice(firstColon + 1);
    if (!/^\d+$/.test(rawPort)) return undefined;
    const portNum = Number(rawPort);
    if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) return undefined;
    port = String(portNum);
  }

  if (!hostPart) return undefined;
  if (hostPart.endsWith('.')) hostPart = hostPart.slice(0, -1);
  if (!hostPart || hostPart.endsWith('.')) return undefined;

  try {
    const parsed = new URL(`http://${hostPart}`);
    if (
      parsed.username !== '' ||
      parsed.password !== '' ||
      parsed.pathname !== '/' ||
      parsed.search !== '' ||
      parsed.hash !== '' ||
      parsed.port !== '' ||
      !parsed.hostname
    ) {
      return undefined;
    }
    return {
      hostname: parsed.hostname.toLowerCase(),
      ...(port !== undefined ? { port } : {}),
    };
  } catch {
    return undefined;
  }
}

export function validateMcpHttpHeaders(
  req: Request,
  options?: McpStreamableHttpOptions
): Response | undefined {
  if (options?.enableDnsRebindingProtection === false) {
    return undefined;
  }

  const invalidHost = (): Response =>
    jsonRpcErrorResponse(403, -32003, 'ERR_RBAC_DENIED: Invalid Host header');
  const invalidOrigin = (): Response =>
    jsonRpcErrorResponse(403, -32003, 'ERR_RBAC_DENIED: Invalid Origin header');

  const rawHostHeader = req.headers.get('host');
  let candidateHostRaw: string;
  if (rawHostHeader !== null) {
    candidateHostRaw = rawHostHeader;
  } else {
    try {
      candidateHostRaw = new URL(req.url).host;
    } catch {
      return invalidHost();
    }
  }

  const candidateHost = parseMcpHostAuthority(candidateHostRaw);
  if (!candidateHost) {
    return invalidHost();
  }

  const rawAllowedHosts = options?.allowedHosts ?? DEFAULT_MCP_ALLOWED_HOSTS;
  const allowedHostEntries: ParsedHostAuthority[] = [];
  for (const entry of rawAllowedHosts) {
    const trimmed = typeof entry === 'string' ? entry.trim() : '';
    if (!trimmed || trimmed === '*') continue;
    const parsed = parseMcpHostAuthority(trimmed);
    if (parsed) allowedHostEntries.push(parsed);
  }

  const hostAllowed = allowedHostEntries.some((allowed) =>
    allowed.port !== undefined
      ? candidateHost.hostname === allowed.hostname && candidateHost.port === allowed.port
      : candidateHost.hostname === allowed.hostname
  );
  if (!hostAllowed) {
    return invalidHost();
  }

  const rawOrigin = req.headers.get('origin');
  if (rawOrigin !== null) {
    const trimmedOrigin = rawOrigin.trim();
    if (!trimmedOrigin || trimmedOrigin.toLowerCase() === 'null') {
      return invalidOrigin();
    }
    let parsedOrigin: URL;
    try {
      parsedOrigin = new URL(trimmedOrigin);
    } catch {
      return invalidOrigin();
    }
    if (
      parsedOrigin.origin === 'null' ||
      parsedOrigin.username !== '' ||
      parsedOrigin.password !== '' ||
      parsedOrigin.search !== '' ||
      parsedOrigin.hash !== '' ||
      parsedOrigin.pathname !== '/'
    ) {
      return invalidOrigin();
    }
    const normalizedOrigin = parsedOrigin.origin.toLowerCase();

    if (options?.allowedOrigins !== undefined) {
      const allowedOriginsSet = new Set<string>();
      for (const entry of options.allowedOrigins) {
        const trimmedEntry = typeof entry === 'string' ? entry.trim() : '';
        if (!trimmedEntry || trimmedEntry === '*' || trimmedEntry.toLowerCase() === 'null') {
          continue;
        }
        try {
          const parsedEntry = new URL(trimmedEntry);
          if (parsedEntry.origin !== 'null') {
            allowedOriginsSet.add(parsedEntry.origin.toLowerCase());
          }
        } catch {
          // Ignore invalid allowedOrigins entries (fail closed)
        }
      }
      if (!allowedOriginsSet.has(normalizedOrigin)) {
        return invalidOrigin();
      }
    } else {
      if (parsedOrigin.protocol !== 'http:' && parsedOrigin.protocol !== 'https:') {
        return invalidOrigin();
      }
      const originHost = parseMcpHostAuthority(parsedOrigin.host);
      if (!originHost || originHost.hostname !== candidateHost.hostname) {
        return invalidOrigin();
      }
      if (candidateHost.port !== undefined) {
        const effectiveOriginPort =
          originHost.port ?? (parsedOrigin.protocol === 'https:' ? '443' : '80');
        if (effectiveOriginPort !== candidateHost.port) {
          return invalidOrigin();
        }
      }
    }
  }

  return undefined;
}

export interface ActiveMcpHttpRequestState {
  readonly req?: Request | undefined;
  readonly cached?: McpContextOverrides | undefined;
  readonly creds?: CallerCredentialsPort | undefined;
}

export function buildScopedMcpAdapterOptions(
  options: McpStreamableHttpOptions | undefined,
  getActiveReq: () => ActiveMcpHttpRequestState
): McpAdapterOptions {
  const baseOpts = options?.adapterOptions;
  const fwd = options?.forwardCallerCredentials ?? baseOpts?.forwardCallerCredentials;
  const fwdEnabled = fwd === true || (typeof fwd === 'object' && fwd !== null);
  const scopedOpts: McpAdapterOptions = {
    ...baseOpts,
    ...(fwd !== undefined ? { forwardCallerCredentials: fwd } : {}),
    contextFactory: async () => {
      const current = getActiveReq();
      const baseCtx =
        current.cached !== undefined
          ? current.cached
          : options?.contextFactory && current.req
            ? await options.contextFactory(current.req)
            : baseOpts?.contextFactory && current.req
              ? await baseOpts.contextFactory(current.req)
              : {};
      const activeCreds =
        baseCtx?.callerCredentials ?? (fwdEnabled ? current.creds : undefined);
      if (activeCreds === undefined) {
        return baseCtx;
      }
      const outCtx: McpContextOverrides = { ...baseCtx };
      return attachMcpCallerCredentials(outCtx, isCallerCredentialsPort(activeCreds)
        ? activeCreds
        : createCallerCredentialsPort(activeCreds as CallerCredentialsSnapshot));
    },
  };
  Object.defineProperty(scopedOpts, SCOPED_MCP_CREDS_GETTER, {
    value: () => {
      const current = getActiveReq();
      const raw = current.cached?.callerCredentials ?? (fwdEnabled ? current.creds : undefined);
      return isCallerCredentialsPort(raw) ? raw : undefined;
    },
    writable: false,
    enumerable: false,
    configurable: true,
  });
  Object.defineProperty(scopedOpts, SCOPED_MCP_TRACEPARENT_GETTER, {
    value: () => getActiveReq().req?.headers?.get('traceparent') ?? undefined,
    writable: false,
    enumerable: false,
    configurable: true,
  });
  Object.defineProperty(scopedOpts, GATEWAY_MANAGED_DEV_WARN_SYMBOL, {
    value: true,
    writable: false,
    enumerable: false,
    configurable: true,
  });
  warnedMcpDevOptions.add(scopedOpts);
  return scopedOpts;
}

export interface McpSessionTurnControl {
  inFlight: Promise<void>;
  setActiveRequest: (state: ActiveMcpHttpRequestState) => void;
  clearActiveRequest: (req: Request) => void;
}

export async function runSerializedMcpSessionRequest(
  session: McpSessionTurnControl,
  req: Request,
  state: ActiveMcpHttpRequestState,
  fn: () => Promise<Response>
): Promise<Response> {
  if (req.method.toUpperCase() === 'GET') {
    return await fn();
  }
  session.setActiveRequest(state);
  let deferredToSse = false;
  try {
    const response = await fn();
    if (response.headers.get('content-type')?.includes('text/event-stream') && response.body) {
      deferredToSse = true;
      return wrapMcpSseCleanup(response, () => session.clearActiveRequest(req));
    }
    return response;
  } finally {
    if (!deferredToSse) {
      session.clearActiveRequest(req);
    }
  }
}

export function wrapMcpSseCleanup(
  res: Response,
  cleanup: () => Promise<void> | void
): Response {
  const isSse = Boolean(res.headers.get('content-type')?.includes('text/event-stream'));
  if (!isSse || !res.body) {
    void cleanup();
    return res;
  }
  const reader = res.body.getReader();
  const body = new ReadableStream<Uint8Array>({
    async pull(ctrl) {
      try {
        const { done, value } = await reader.read();
        if (done) {
          ctrl.close();
          await cleanup();
        } else {
          ctrl.enqueue(value);
        }
      } catch (err) {
        await cleanup();
        ctrl.error(err);
      }
    },
    async cancel(reason) {
      await Promise.allSettled([reader.cancel(reason), cleanup()]);
    },
  });
  return new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers });
}

export async function resolveMcpHttpSessionOwner(
  req: Request,
  options?: McpStreamableHttpOptions
): Promise<{
  ownerKey: string;
  reqContext: McpContextOverrides | undefined;
  reqCredentials?: CallerCredentialsPort | undefined;
}> {
  const adapterOpts = options?.adapterOptions;
  const reqContext = options?.contextFactory
    ? await options.contextFactory(req)
    : adapterOpts?.contextFactory
      ? await adapterOpts.contextFactory(req)
      : undefined;

  const fwd = options?.forwardCallerCredentials ?? adapterOpts?.forwardCallerCredentials;
  const fwdEnabled = fwd === true || (typeof fwd === 'object' && fwd !== null);
  let reqCredentials: CallerCredentialsPort | undefined;
  if (reqContext?.callerCredentials !== undefined) {
    reqCredentials = isCallerCredentialsPort(reqContext.callerCredentials)
      ? reqContext.callerCredentials
      : createCallerCredentialsPort(reqContext.callerCredentials as CallerCredentialsSnapshot);
  } else if (fwdEnabled) {
    const fwdObj = typeof fwd === 'object' && fwd !== null ? fwd : undefined;
    reqCredentials = extractCallerCredentialsFromHeaders(req.headers, {
      ...(fwdObj?.allowedHeaders !== undefined ? { allowedHeaders: fwdObj.allowedHeaders } : {}),
      includeCookie: fwdObj?.includeCookie === true,
      includeCsrf: fwdObj?.includeCsrf === true,
    });
  }

  const allowDev = adapterOpts?.allowUnverifiedClaimsForDev === true;
  const hdrTenant = allowDev
    ? (req.headers.get('x-tenant-id') ?? req.headers.get('x-taac-tenant-id') ?? undefined)
    : undefined;
  const hdrCaller = allowDev
    ? (req.headers.get('x-caller-id') ?? req.headers.get('x-user-id') ?? undefined)
    : undefined;

  const tenantId = reqContext?.tenantId ?? hdrTenant ?? adapterOpts?.defaultTenantId ?? 'default';
  const callerId =
    reqContext?.callerId ?? hdrCaller ?? adapterOpts?.defaultCallerId ?? 'mcp-client';

  return {
    ownerKey: JSON.stringify([tenantId, callerId]),
    reqContext,
    ...(reqCredentials !== undefined ? { reqCredentials } : {}),
  };
}

/** Formats an MCP `elicitation/create` prompt message including risk level, affected records, and blast radius when present. */
export function formatMcpElicitationPrompt(challenge: McpElicitationChallenge): string {
  const base =
    challenge.kind === 'step_up'
      ? `Supervisor confirmation required for '${challenge.toolId}'${challenge.stepUpReason ? ` (${challenge.stepUpReason})` : ''}: ${challenge.summary}`
      : `Irreversible operation confirmation required for '${challenge.toolId}' (${challenge.irreversibleReason ?? 'cannot be undone'}): ${challenge.summary}`;

  const details: string[] = [];
  if (challenge.riskLevel !== undefined) {
    details.push(`risk=${challenge.riskLevel}`);
  }
  if (challenge.affectedRecords !== undefined) {
    details.push(`affectedRecords=${challenge.affectedRecords}`);
  }
  if (challenge.blastRadius !== undefined) {
    const br = challenge.blastRadius;
    const brParts = [`scope=${br.scope}`];
    if (br.criticality !== undefined) {
      brParts.push(`criticality=${br.criticality}`);
    }
    if (br.estimatedImpactCount !== undefined) {
      brParts.push(`estimatedImpactCount=${br.estimatedImpactCount}`);
    }
    if (typeof br.summary === 'string' && br.summary.trim().length > 0) {
      brParts.push(`summary=${br.summary.trim()}`);
    }
    details.push(`blastRadius(${brParts.join(', ')})`);
  }

  return details.length > 0 ? `${base} [${details.join('; ')}]` : base;
}

export interface McpDryRunReceiptCacheLookup {
  tenantId: string;
  callerId: string;
  toolId: string;
  dryRunApprovalToken?: string | undefined;
  input?: unknown;
}

export interface McpDryRunReceiptCache {
  set(params: {
    tenantId: string;
    callerId: string;
    toolId: string;
    input: unknown;
    receipt: DryRunReceipt;
  }): void;
  get(params: McpDryRunReceiptCacheLookup): DryRunReceipt | undefined;
  consume(params: McpDryRunReceiptCacheLookup): void;
  delete(params: McpDryRunReceiptCacheLookup): void;
}

interface CachedDryRunReceiptEntry {
  receipt: DryRunReceipt;
  expiresAt: number;
}

function hashCanonicalDryRunInput(input: unknown): string {
  const canonicalInput = canonicalizeJson(input ?? {}) ?? 'null';
  return createHash('sha256').update(canonicalInput).digest('hex');
}

/** Bounded, TTL-expiring per-adapter LRU cache pairing scrubbed `DryRunReceipt` previews with execution confirmation challenges. */
export function createMcpDryRunReceiptCache(
  maxEntries = 512,
  ttlMs = 300_000,
  now: () => number = Date.now
): McpDryRunReceiptCache {
  const byToken = new Map<string, CachedDryRunReceiptEntry>();
  const byInput = new Map<string, CachedDryRunReceiptEntry>();

  const setBounded = (
    map: Map<string, CachedDryRunReceiptEntry>,
    key: string,
    value: CachedDryRunReceiptEntry,
    nowMs: number
  ): void => {
    if (map.has(key)) {
      map.delete(key);
    } else if (map.size >= maxEntries) {
      for (const [existingKey, existingEntry] of map) {
        if (nowMs > existingEntry.expiresAt) {
          map.delete(existingKey);
        }
        if (map.size < maxEntries) break;
      }
      if (map.size >= maxEntries) {
        const oldest = map.keys().next().value;
        if (oldest !== undefined) map.delete(oldest);
      }
    }
    map.set(key, value);
  };

  const readLive = (
    map: Map<string, CachedDryRunReceiptEntry>,
    key: string
  ): DryRunReceipt | undefined => {
    const entry = map.get(key);
    if (entry === undefined) return undefined;
    if (now() > entry.expiresAt) {
      map.delete(key);
      return undefined;
    }
    return entry.receipt;
  };

  const removeEntry = ({
    tenantId,
    callerId,
    toolId,
    dryRunApprovalToken,
    input,
  }: McpDryRunReceiptCacheLookup): void => {
    if (typeof dryRunApprovalToken === 'string' && dryRunApprovalToken.length > 0) {
      const tokenKey = JSON.stringify([tenantId, callerId, toolId, dryRunApprovalToken]);
      byToken.delete(tokenKey);
    }
    if (input !== undefined) {
      const inputHash = hashCanonicalDryRunInput(input);
      const inputKey = JSON.stringify([tenantId, callerId, toolId, inputHash]);
      byInput.delete(inputKey);
    }
  };

  return {
    set({ tenantId, callerId, toolId, input, receipt }): void {
      const nowMs = now();
      const entry: CachedDryRunReceiptEntry = { receipt, expiresAt: nowMs + ttlMs };
      if (typeof receipt.dryRunApprovalToken === 'string' && receipt.dryRunApprovalToken.length > 0) {
        const tokenKey = JSON.stringify([tenantId, callerId, toolId, receipt.dryRunApprovalToken]);
        setBounded(byToken, tokenKey, entry, nowMs);
      }
      const inputHash = hashCanonicalDryRunInput(input);
      const inputKey = JSON.stringify([tenantId, callerId, toolId, inputHash]);
      setBounded(byInput, inputKey, entry, nowMs);
    },
    get({ tenantId, callerId, toolId, dryRunApprovalToken, input }): DryRunReceipt | undefined {
      if (typeof dryRunApprovalToken === 'string' && dryRunApprovalToken.length > 0) {
        const tokenKey = JSON.stringify([tenantId, callerId, toolId, dryRunApprovalToken]);
        return readLive(byToken, tokenKey);
      }
      if (input !== undefined) {
        const inputHash = hashCanonicalDryRunInput(input);
        const inputKey = JSON.stringify([tenantId, callerId, toolId, inputHash]);
        return readLive(byInput, inputKey);
      }
      return undefined;
    },
    consume: removeEntry,
    delete: removeEntry,
  };
}
