// SPDX-License-Identifier: Apache-2.0
/**
 * J-Tech Tools-as-a-Core (J-TaaC) — Resident Dispatch & Tri-Plane RBAC Engine
 *
 * Normalizes both J-TaaC flat `ResidentIpcMessage` frames and J-Agent nested
 * `{ id?, type?, payload: { actionId, args, session, plane } }` wire frames.
 * Enforces Tri-Plane security (plane-2 and plane-3 allowed; plane-1 strictly rejected),
 * Sovereign 4-Tier RBAC (auditor mutation block), executes operations via J-TaaC Runtime,
 * and formats structured ResidentIpcResponse with sub-millisecond measured latency.
 */

import { randomUUID } from 'node:crypto';
import {
  TaacError,
  TAAC_ERROR_CODES,
  ROLE_RANKS,
  checkRbac,
  isRoleAuthorized,
  toCompactCatalog,
  toZoneBHydrationSchema,
  registerInboundPii,
  restoreTokensInRam,
  scrubForLedger,
  scrubDryRunReceipt,
  scrubErrorForVault,
  markAuthoritativeComputeStateHash,
  mergePortObjects,
  DEFAULT_ALLOWED_CREDENTIAL_HEADERS,
  createCallerCredentialsPort,
  isCallerCredentialsPort,
  scrubCredentialsFromError,
  scrubCredentialsFromString,
  stripCallerCredentialsDeep,
  TRANSACTION_GROUP_TOOL_ID,
  isTransactionGroupUndoPayload,
  observeBlockedExecution,
  parseTraceparent,
  type CallerCredentialsPort,
  type CallerCredentialsSnapshot,
  type PiiSessionVault,
  type Role,
  type Runtime,
  type ToolRegistry,
  type ExtendedToolContext,
  type ToolProgressEvent,
  type TransactionBatchStep,
} from '@j-tech-sa/taac';
import type {
  CompatibleResidentIpcMessage,
  CompatibleSessionEnvelope,
  NormalizedResidentMessage,
  ResidentIpcResponse,
  ToolRouterPort,
} from './types.ts';
import { getFilteredZoneACatalog } from './router.ts';
import {
  getExplicitEnvelopePlane,
  isJAgentSessionEnvelope,
  verifySignedSessionEnvelope,
  type NonceReplayCache,
} from './session.ts';

/**
 * Execution context passed to `dispatchResidentMessage` for UDS verification, RBAC, PII scrubbing, and runtime dispatch.
 */
export interface DispatchContext {
  readonly runtime: Runtime<any>;
  readonly secret: string | Uint8Array;
  readonly previousSecrets?: readonly (string | Uint8Array)[] | undefined;
  readonly toolRouter?: ToolRouterPort | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly onProgress?: ((event: ToolProgressEvent) => void | Promise<void>) | undefined;
  readonly nonceCache?: NonceReplayCache | undefined;
  readonly clockSkewToleranceMs?: number | undefined;
  readonly maxTtlMs?: number | undefined;
  readonly piiVault?: PiiSessionVault | undefined;
  readonly contextOverrides?: Partial<ExtendedToolContext> | undefined;
  readonly allowedCredentialHeaders?: readonly string[] | undefined;
  readonly allowFrameCallerCredentials?: boolean | undefined;
  readonly allowCookieForwarding?: boolean | undefined;
}

/**
 * Alias for `DispatchContext` representing options accepted by `dispatchResidentMessage`.
 */
export type UdsDispatchOptions = DispatchContext;

function isPlainRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null && !Array.isArray(val);
}

function stripReservedToolArgs(
  argsObj: Record<string, unknown>,
  inputShape: Record<string, unknown> | undefined
): Record<string, unknown> {
  const stripToken =
    'dryRunApprovalToken' in argsObj && !(inputShape && 'dryRunApprovalToken' in inputShape);
  const stripCreds =
    'callerCredentials' in argsObj && !(inputShape && 'callerCredentials' in inputShape);
  if (!stripToken && !stripCreds) {
    return argsObj;
  }
  const copy: Record<string, unknown> = { ...argsObj };
  if (stripToken) delete copy.dryRunApprovalToken;
  if (stripCreds) delete copy.callerCredentials;
  return copy;
}

function nonEmptyString(val: unknown): string | undefined {
  return typeof val === 'string' && val.length > 0 ? val : undefined;
}

function canonicalizeAction(rawAction: unknown): string | undefined {
  if (typeof rawAction !== 'string') {
    return undefined;
  }
  switch (rawAction) {
    case 'dryRun':
    case 'dry_run':
    case 'dry-run':
    case 'preview':
      return 'dryRun';
    case 'execute':
      return 'execute';
    case 'undo':
      return 'undo';
    case 'describe':
    case 'inspect':
    case 'hydrate':
      return 'describe';
    case 'list':
    case 'catalog':
    case 'catalog.route':
    case 'taac.list':
    case 'taac.catalog':
    case 'taac.catalog.route':
    case 'taac_list_tools':
      return 'list';
    case 'transaction':
    case 'transaction.execute':
    case 'taac.transaction':
    case 'taac.transaction.execute':
    case 'taac_transaction':
    case 'taac_transaction_execute':
    case 'batch':
    case 'saga':
      return 'transaction';
    default:
      return rawAction;
  }
}

function extractCorrelationId(raw: unknown): string {
  if (!isPlainRecord(raw)) {
    return 'unknown';
  }
  if (typeof raw.id === 'string' && raw.id.length > 0) {
    return raw.id;
  }
  if (isPlainRecord(raw.payload)) {
    if (typeof raw.payload.id === 'string' && raw.payload.id.length > 0) {
      return raw.payload.id;
    }
    if (typeof raw.payload.requestId === 'string' && raw.payload.requestId.length > 0) {
      return raw.payload.requestId;
    }
  }
  return 'unknown';
}

/**
 * Deterministically normalizes either a J-TaaC flat `ResidentIpcMessage` or a J-Agent nested
 * `{ id?, type?, payload: { actionId, args, session, plane, ... } }` IPC request frame.
 */
export function normalizeResidentMessage<TArgs = Record<string, unknown>>(
  rawMessage: CompatibleResidentIpcMessage<TArgs>,
  registry?: ToolRegistry
): NormalizedResidentMessage<TArgs> {
  if (!isPlainRecord(rawMessage)) {
    throw new TaacError(
      'ERR_MALFORMED_MESSAGE',
      'Malformed IPC message: expected JSON object',
      400
    );
  }

  const hasNestedPayloadKey = 'payload' in rawMessage && rawMessage.envelope === undefined;

  if (!hasNestedPayloadKey) {
    // Flat J-TaaC Wire Frame
    const raw = rawMessage as unknown as Record<string, unknown>;
    const id = nonEmptyString(raw.id);
    if (!id) {
      throw new TaacError('ERR_MALFORMED_MESSAGE', 'Missing required message id', 400);
    }

    if (raw.type === 'ping') {
      return {
        id,
        type: 'ping',
        idempotencyKey: id,
        wireFormat: 'flat',
      };
    }

    if (raw.type === 'abort' || raw.type === 'tool.cancel') {
      return {
        id,
        type: 'abort',
        targetId: nonEmptyString(raw.targetId) ?? id,
        idempotencyKey: id,
        wireFormat: 'flat',
      };
    }

    if (raw.type !== 'dispatch' && raw.type !== 'introspect') {
      throw TaacError.inputValidationFailed(
        `Unsupported resident request type: '${String(raw.type)}'`
      );
    }

    const envelope = (raw.envelope ?? raw.session) as CompatibleSessionEnvelope | undefined;
    const rawFlatArgsObj = isPlainRecord(raw.args) ? raw.args : undefined;
    const flatSteps = Array.isArray(raw.steps)
      ? (raw.steps as readonly TransactionBatchStep[])
      : rawFlatArgsObj && Array.isArray(rawFlatArgsObj.steps) && !raw.toolId
        ? (rawFlatArgsObj.steps as readonly TransactionBatchStep[])
        : undefined;
    const resolvedFlatAction =
      raw.type === 'introspect'
        ? canonicalizeAction(raw.action) ?? 'list'
        : canonicalizeAction(raw.action) ?? (flatSteps ? 'transaction' : undefined);
    const resolvedFlatToolId =
      resolvedFlatAction === 'transaction' || resolvedFlatAction === 'list'
        ? undefined
        : nonEmptyString(raw.toolId);
    const flatTargetTool = resolvedFlatToolId ? registry?.getTool(resolvedFlatToolId) : undefined;
    const flatInputShape = (flatTargetTool?.input as any)?.shape;
    const cleanedFlatArgs: unknown = rawFlatArgsObj
      ? stripReservedToolArgs(rawFlatArgsObj, flatInputShape)
      : raw.args;

    let flatCallerCredentials: CallerCredentialsSnapshot | undefined;
    if ('callerCredentials' in raw && raw.callerCredentials !== undefined) {
      if (!isPlainRecord(raw.callerCredentials)) {
        throw TaacError.inputValidationFailed('Invalid callerCredentials: expected object');
      }
      flatCallerCredentials = raw.callerCredentials as CallerCredentialsSnapshot;
    }

    return {
      id,
      type: 'dispatch',
      action: resolvedFlatAction,
      toolId: resolvedFlatToolId,
      ...(flatSteps ? { steps: flatSteps } : {}),
      ...(raw.streamProgress === true ? { streamProgress: true } : {}),
      undoToken:
        nonEmptyString(raw.undoToken) ??
        nonEmptyString(raw.groupUndoToken) ??
        (rawFlatArgsObj
          ? nonEmptyString(rawFlatArgsObj.undoToken) ?? nonEmptyString(rawFlatArgsObj.groupUndoToken)
          : undefined),
      dryRunApprovalToken:
        nonEmptyString(raw.dryRunApprovalToken) ??
        (rawFlatArgsObj ? nonEmptyString(rawFlatArgsObj.dryRunApprovalToken) : undefined),
      idempotencyKey:
        nonEmptyString(raw.idempotencyKey) ??
        (rawFlatArgsObj ? nonEmptyString(rawFlatArgsObj.idempotencyKey) : undefined) ??
        id,
      args: cleanedFlatArgs as TArgs | undefined,
      plane: typeof raw.plane === 'string' ? raw.plane : undefined,
      ...(flatCallerCredentials !== undefined ? { callerCredentials: flatCallerCredentials } : {}),
      ...(typeof raw.traceparent === 'string' ? { traceparent: raw.traceparent } : {}),
      envelope,
      wireFormat: 'flat',
    };
  }

  // Nested J-Agent Wire Frame
  const raw = rawMessage as unknown as Record<string, unknown>;
  if (!isPlainRecord(raw.payload)) {
    throw new TaacError(
      'ERR_MALFORMED_MESSAGE',
      'Malformed nested IPC message: expected payload object',
      400
    );
  }

  const p = raw.payload;
  const id =
    nonEmptyString(raw.id) ??
    nonEmptyString(p.id) ??
    nonEmptyString(p.requestId) ??
    randomUUID();

  if (
    raw.type === 'ping' ||
    p.type === 'ping' ||
    (raw.type === undefined && p.actionId === 'ping' && p.session === undefined && p.envelope === undefined)
  ) {
    return {
      id,
      type: 'ping',
      idempotencyKey: id,
      wireFormat: 'j-agent',
    };
  }

  if (
    raw.type === 'abort' ||
    raw.type === 'tool.cancel' ||
    p.type === 'abort' ||
    p.type === 'tool.cancel' ||
    p.actionId === 'tool.cancel' ||
    p.actionId === 'abort'
  ) {
    return {
      id,
      type: 'abort',
      targetId: nonEmptyString(p.targetId) ?? nonEmptyString(raw.targetId) ?? id,
      idempotencyKey: id,
      wireFormat: 'j-agent',
    };
  }

  if (raw.type !== undefined && raw.type !== 'dispatch' && raw.type !== 'introspect') {
    throw TaacError.inputValidationFailed(
      `Unsupported resident request type: '${String(raw.type)}'`
    );
  }

  const rawArgsObj = isPlainRecord(p.args) ? p.args : undefined;
  const rawAction = p.action ?? p.phase ?? raw.action;
  const rawActionId = nonEmptyString(p.actionId) ?? nonEmptyString(p.toolId) ?? nonEmptyString(raw.toolId);

  let action: string | undefined;
  let toolId: string | undefined;
  let usedMetaWrapper = false;

  if (rawAction !== undefined) {
    action = canonicalizeAction(rawAction);
    const explicitToolId = nonEmptyString(p.toolId) ?? nonEmptyString(rawArgsObj?.toolId);
    const canonActionId = rawActionId ? canonicalizeAction(rawActionId) : undefined;
    if (action === 'transaction' || action === 'list') {
      toolId = undefined;
    } else if (explicitToolId) {
      toolId = explicitToolId;
    } else if (
      rawActionId &&
      canonActionId !== 'list' &&
      canonActionId !== 'transaction' &&
      rawActionId !== 'undo' &&
      rawActionId !== 'taac.undo' &&
      rawActionId !== 'taac_undo'
    ) {
      toolId = rawActionId;
    }
  } else if (raw.type === 'introspect' || p.type === 'introspect') {
    action = 'list';
  } else if (rawActionId !== undefined) {
    const canonActionId = canonicalizeAction(rawActionId);
    if (canonActionId === 'list') {
      action = 'list';
    } else if (canonActionId === 'transaction') {
      action = 'transaction';
      toolId = undefined;
    } else if (
      rawActionId === 'describe' ||
      rawActionId === 'inspect' ||
      rawActionId === 'taac.describe' ||
      rawActionId === 'taac.inspect' ||
      rawActionId === 'taac_inspect_tool'
    ) {
      action = 'describe';
      toolId = nonEmptyString(p.toolId) ?? nonEmptyString(rawArgsObj?.toolId);
    } else if (
      rawActionId === 'undo' ||
      rawActionId === 'taac.undo' ||
      rawActionId === 'taac_undo'
    ) {
      action = 'undo';
      toolId = nonEmptyString(p.toolId) ?? nonEmptyString(rawArgsObj?.toolId);
    } else if (
      rawActionId === 'dryRun' ||
      rawActionId === 'dry_run' ||
      rawActionId === 'dry-run' ||
      rawActionId === 'taac.dryRun' ||
      rawActionId === 'taac.dry_run' ||
      rawActionId === 'taac_dry_run'
    ) {
      action = 'dryRun';
      toolId = nonEmptyString(p.toolId) ?? nonEmptyString(rawArgsObj?.toolId);
      usedMetaWrapper = true;
    } else if (
      rawActionId === 'execute' ||
      rawActionId === 'taac.execute' ||
      rawActionId === 'taac_execute'
    ) {
      action = 'execute';
      toolId = nonEmptyString(p.toolId) ?? nonEmptyString(rawArgsObj?.toolId);
      usedMetaWrapper = true;
    } else if (!registry?.getTool(rawActionId)) {
      const suffixMatch = /^(.+)[:#](dryRun|dry_run|dry-run|execute|undo|describe|inspect|hydrate)$/.exec(rawActionId);
      const prefixMatch = /^(?:taac\.)?(dryRun|dry_run|dry-run|execute|undo|describe|inspect|hydrate)[:/](.+)$/.exec(rawActionId);
      if (suffixMatch) {
        toolId = suffixMatch[1];
        action = canonicalizeAction(suffixMatch[2]);
      } else if (prefixMatch) {
        action = canonicalizeAction(prefixMatch[1]);
        toolId = prefixMatch[2];
      } else {
        toolId = rawActionId;
        action = p.dryRun === true ? 'dryRun' : 'execute';
      }
    } else {
      toolId = rawActionId;
      action = p.dryRun === true ? 'dryRun' : 'execute';
    }
  } else if (
    nonEmptyString(p.undoToken) !== undefined ||
    nonEmptyString(p.groupUndoToken) !== undefined ||
    (rawArgsObj &&
      (nonEmptyString(rawArgsObj.undoToken) !== undefined ||
        nonEmptyString(rawArgsObj.groupUndoToken) !== undefined) &&
      Object.keys(rawArgsObj).length === 1)
  ) {
    action = 'undo';
  } else {
    action = 'execute';
  }

  const innerInputObj =
    usedMetaWrapper && rawArgsObj && isPlainRecord(rawArgsObj.input) ? rawArgsObj.input : undefined;

  const undoToken =
    nonEmptyString(p.undoToken) ??
    nonEmptyString(p.groupUndoToken) ??
    nonEmptyString(raw.undoToken) ??
    nonEmptyString(raw.groupUndoToken) ??
    (rawArgsObj
      ? nonEmptyString(rawArgsObj.undoToken) ?? nonEmptyString(rawArgsObj.groupUndoToken)
      : undefined) ??
    (innerInputObj
      ? nonEmptyString(innerInputObj.undoToken) ?? nonEmptyString(innerInputObj.groupUndoToken)
      : undefined);

  const dryRunApprovalToken =
    nonEmptyString(p.dryRunApprovalToken) ??
    nonEmptyString(raw.dryRunApprovalToken) ??
    (rawArgsObj ? nonEmptyString(rawArgsObj.dryRunApprovalToken) : undefined) ??
    (innerInputObj ? nonEmptyString(innerInputObj.dryRunApprovalToken) : undefined);

  const idempotencyKey =
    nonEmptyString(p.idempotencyKey) ??
    (rawArgsObj ? nonEmptyString(rawArgsObj.idempotencyKey) : undefined) ??
    id;

  const targetTool = toolId ? registry?.getTool(toolId) : undefined;
  const targetInputShape = (targetTool?.input as any)?.shape;

  let cleanedArgs: unknown = p.args;
  if (innerInputObj) {
    cleanedArgs = stripReservedToolArgs(innerInputObj, targetInputShape);
  } else if (rawArgsObj) {
    cleanedArgs = stripReservedToolArgs(rawArgsObj, targetInputShape);
  }

  let nestedCallerCredentials: CallerCredentialsSnapshot | undefined;
  const rawNestedCreds = p.callerCredentials !== undefined ? p.callerCredentials : raw.callerCredentials;
  if (rawNestedCreds !== undefined) {
    if (!isPlainRecord(rawNestedCreds)) {
      throw TaacError.inputValidationFailed('Invalid callerCredentials: expected object');
    }
    nestedCallerCredentials = rawNestedCreds as CallerCredentialsSnapshot;
  }

  const envelope = (p.session ?? p.envelope ?? raw.envelope ?? raw.session) as
    | CompatibleSessionEnvelope
    | undefined;

  const explicitFramePlane =
    typeof p.plane === 'string'
      ? p.plane
      : typeof raw.plane === 'string'
        ? raw.plane
        : rawArgsObj && typeof rawArgsObj.plane === 'string'
          ? rawArgsObj.plane
          : undefined;

  const explicitEnvPlane = envelope ? getExplicitEnvelopePlane(envelope) : undefined;

  let plane: string;
  if (explicitFramePlane !== undefined) {
    plane = explicitFramePlane;
  } else if (explicitEnvPlane !== undefined) {
    plane = explicitEnvPlane;
  } else if (targetTool) {
    plane = targetTool.policy?.plane ?? (targetTool.policy?.minRole === 'user' ? 'plane-3' : 'plane-2');
  } else {
    const roleHint =
      envelope && isJAgentSessionEnvelope(envelope)
        ? (isPlainRecord(envelope.payload) ? (envelope.payload.userRole ?? envelope.payload.callerRole) : undefined)
        : isPlainRecord(envelope)
          ? envelope.callerRole
          : undefined;
    plane = roleHint === 'admin' || roleHint === 'team' ? 'plane-2' : 'plane-3';
  }

  const nestedSteps = Array.isArray(p.steps)
    ? (p.steps as readonly TransactionBatchStep[])
    : rawArgsObj && Array.isArray(rawArgsObj.steps) && !toolId
      ? (rawArgsObj.steps as readonly TransactionBatchStep[])
      : undefined;
  if (
    nestedSteps &&
    (action === undefined ||
      (action === 'execute' && !toolId) ||
      action === 'transaction')
  ) {
    action = 'transaction';
    toolId = undefined;
  }

  return {
    id,
    type: 'dispatch',
    action,
    toolId,
    ...(nestedSteps ? { steps: nestedSteps } : {}),
    ...(p.streamProgress === true || raw.streamProgress === true ? { streamProgress: true } : {}),
    undoToken,
    dryRunApprovalToken,
    idempotencyKey,
    args: cleanedArgs as TArgs | undefined,
    plane,
    ...(nestedCallerCredentials !== undefined ? { callerCredentials: nestedCallerCredentials } : {}),
    ...(typeof (p.traceparent ?? raw.traceparent) === 'string'
      ? { traceparent: (p.traceparent ?? raw.traceparent) as string }
      : {}),
    envelope,
    wireFormat: 'j-agent',
  };
}

/**
 * Dispatches an inbound flat or J-Agent nested IPC message against the governed J-TaaC tool runtime.
 */
export async function dispatchResidentMessage(
  rawMessage: CompatibleResidentIpcMessage,
  context: DispatchContext
): Promise<ResidentIpcResponse> {
  const t0 = process.hrtime.bigint();

  const getLatencyMs = (): number => {
    return Number(process.hrtime.bigint() - t0) / 1_000_000;
  };

  let resolvedId = extractCorrelationId(rawMessage);
  let verifiedTenantId: string | undefined;
  let activeCreds: CallerCredentialsPort | undefined;
  let fallbackCredSnapshot: CallerCredentialsSnapshot | undefined;

  try {
    const message = normalizeResidentMessage(rawMessage, context.runtime.registry);
    resolvedId = message.id;

    // Fast-path: ping / pong & cooperative abort
    if (message.type === 'ping') {
      return {
        id: message.id,
        ok: true,
        type: 'pong',
        status: 'ok',
        result: { pong: true, timestamp: Date.now() },
        latencyMs: getLatencyMs(),
      };
    }

    if (message.type === 'abort') {
      return {
        id: message.id,
        ok: true,
        type: 'aborted',
        status: 'ok',
        result: { aborted: true, targetId: message.targetId ?? message.id },
        latencyMs: getLatencyMs(),
      };
    }

    // Record snapshot for error scrubbing only; never trust outer callerCredentials before verification
    if (isPlainRecord(message.callerCredentials)) {
      fallbackCredSnapshot = message.callerCredentials;
    }

    // 1. Tri-Plane Gate: Plane 1 is strictly isolated for J-Agent host surgery
    if (message.plane === 'plane-1' || (message.plane !== 'plane-2' && message.plane !== 'plane-3')) {
      throw TaacError.planeIsolationViolation(message.toolId ?? 'dispatch', String(message.plane));
    }

    // 2. Cryptographic Envelope Verification (supports both flat J-TaaC and nested J-Agent v: 1)
    if (!message.envelope) {
      throw new TaacError(
        'ERR_SESSION_INVALID',
        'Missing signed session envelope in dispatch message',
        401
      );
    }

    const explicitEnvelopePlane = getExplicitEnvelopePlane(message.envelope);
    if (explicitEnvelopePlane === 'plane-1') {
      throw TaacError.planeIsolationViolation(message.toolId ?? 'dispatch', 'plane-1');
    }

    const verified = verifySignedSessionEnvelope(message.envelope, context.secret, {
      nonceCache: context.nonceCache,
      clockSkewToleranceMs: context.clockSkewToleranceMs,
      maxTtlMs: context.maxTtlMs,
      defaultPlane: message.plane,
      previousSecrets: context.previousSecrets,
    });
    verifiedTenantId = verified.tenantId;

    if (explicitEnvelopePlane !== undefined && verified.plane !== message.plane) {
      throw new TaacError(
        TAAC_ERROR_CODES.ERR_PLANE_ISOLATION_VIOLATION,
        `Envelope plane '${verified.plane}' does not match message plane '${message.plane}'`,
        403
      );
    }

    // Ephemeral per-request CallerCredentialsPort extraction (strict opt-in; never overrides server contextOverrides)
    const allowedCredHeaders = context.allowedCredentialHeaders ?? DEFAULT_ALLOWED_CREDENTIAL_HEADERS;
    if (message.callerCredentials !== undefined) {
      if (context.contextOverrides?.callerCredentials !== undefined) {
        throw TaacError.rbacDenied(
          'Outer UDS frame callerCredentials cannot override authoritative server contextOverrides.callerCredentials'
        );
      }
      if (context.allowFrameCallerCredentials !== true) {
        throw TaacError.rbacDenied(
          'Unverified outer UDS frame callerCredentials are rejected unless allowFrameCallerCredentials is explicitly enabled'
        );
      }
      if (!isPlainRecord(message.callerCredentials)) {
        throw TaacError.inputValidationFailed('callerCredentials must be a plain object');
      }
      const { cookie: frameCookie, ...restFrameCreds } =
        message.callerCredentials as CallerCredentialsSnapshot;
      const port = createCallerCredentialsPort({
        ...restFrameCreds,
        ...(context.allowCookieForwarding === true && frameCookie !== undefined
          ? { cookie: frameCookie }
          : {}),
        allowedHeaders: allowedCredHeaders,
      });
      if (port.hasCredentials()) {
        activeCreds = port;
      }
    } else if (context.contextOverrides?.callerCredentials !== undefined) {
      const overrideCreds = context.contextOverrides.callerCredentials;
      if (isCallerCredentialsPort(overrideCreds)) {
        activeCreds = overrideCreds;
      } else if (isPlainRecord(overrideCreds)) {
        fallbackCredSnapshot = overrideCreds as CallerCredentialsSnapshot;
        const port = createCallerCredentialsPort({
          ...(overrideCreds as CallerCredentialsSnapshot),
          allowedHeaders: allowedCredHeaders,
        });
        if (port.hasCredentials()) {
          activeCreds = port;
        }
      }
    }

    const action = message.action ?? 'execute';

    // 3. Catalog Listing Action (supports bilingual query & semantic router filtering < 250 tok)
    if (action === 'list') {
      const argsObj = isPlainRecord(message.args) ? message.args : undefined;
      const queryStr = argsObj && typeof argsObj.query === 'string' ? argsObj.query.trim() : '';
      let catalog = '';
      if (context.runtime.registry) {
        const visibleTools = context.runtime.registry.listTools().filter((t) => {
          if (t.policy?.plane === ('plane-1' as any)) return false;
          const minRole = t.policy?.minRole ?? 'user';
          const tPlane =
            t.policy?.plane ?? (minRole === 'user' || minRole === 'auditor' ? 'plane-3' : 'plane-2');
          if (tPlane === 'plane-2' && (ROLE_RANKS[verified.callerRole] ?? 0) < ROLE_RANKS['team']) {
            return false;
          }
          return isRoleAuthorized(verified.callerRole, minRole, t.mutates);
        });
        if (queryStr.length > 0) {
          catalog = await getFilteredZoneACatalog(visibleTools, queryStr, {
            router: context.toolRouter,
            maxTokens: typeof argsObj?.maxTokens === 'number' ? argsObj.maxTokens : undefined,
            limit: typeof argsObj?.limit === 'number' ? argsObj.limit : undefined,
          });
        } else {
          catalog = toCompactCatalog(visibleTools);
        }
      }
      return {
        id: message.id,
        ok: true,
        type: 'dispatch_result',
        status: 'ok',
        data: catalog,
        result: catalog,
        latencyMs: getLatencyMs(),
      };
    }

    const tool = message.toolId ? context.runtime.registry?.getTool(message.toolId) : undefined;
    // Place ONLY explicit contextOverrides.ports on toolContext.ports so Core's
    // mergePortObjects(runtime.ports, tool.ports, context.ports) isolates per-tool ports cleanly
    const rawMergedPorts = mergePortObjects(context.contextOverrides?.ports);
    const resolvedPorts =
      rawMergedPorts && 'callerCredentials' in rawMergedPorts
        ? Object.fromEntries(
            Object.entries(rawMergedPorts).filter(
              ([k, v]) => k !== 'callerCredentials' && !isCallerCredentialsPort(v)
            )
          )
        : rawMergedPorts;

    let toolContext!: ExtendedToolContext;
    const computeStateHash =
      typeof context.contextOverrides?.computeStateHash === 'function'
        ? context.contextOverrides.computeStateHash
        : async () => '';

    const {
      ports: _ignoredPorts,
      callerCredentials: _ignoredCreds,
      traceparent: overrideTraceparent,
      ...restOverrides
    } = context.contextOverrides ?? {};
    const resolvedTraceparent =
      (typeof overrideTraceparent === 'string' && parseTraceparent(overrideTraceparent)
        ? overrideTraceparent.trim()
        : undefined) ??
      (typeof message.traceparent === 'string' && parseTraceparent(message.traceparent)
        ? message.traceparent.trim()
        : undefined) ??
      (typeof verified.metadata?.traceparent === 'string' &&
      parseTraceparent(verified.metadata.traceparent)
        ? verified.metadata.traceparent.trim()
        : undefined);
    const stepUpConfirmed =
      restOverrides.stepUpConfirmed ??
      (verified.metadata?.stepUpConfirmed === true ? true : undefined);
    const irreversibleConfirmed =
      restOverrides.irreversibleConfirmed ??
      (verified.metadata?.irreversibleConfirmed === true ? true : undefined);
    const attestedIrreversible =
      restOverrides.attestedIrreversible ??
      (verified.metadata?.attestedIrreversible === true ? true : undefined);

    const effectivePiiVault = context.runtime.piiVault ?? context.piiVault;
    const effectiveSignal = context.signal ?? restOverrides.signal;
    const shouldStreamProgress = Boolean(message.streamProgress && context.onProgress);
    const effectiveReportProgress =
      shouldStreamProgress || restOverrides.reportProgress
        ? async (event: ToolProgressEvent) => {
            const piiEvent: ToolProgressEvent = effectivePiiVault
              ? (scrubForLedger(event, effectivePiiVault, undefined, verified.tenantId) as ToolProgressEvent)
              : event;
            const safeEvent = stripCallerCredentialsDeep(piiEvent, activeCreds);
            if (shouldStreamProgress && context.onProgress) {
              await context.onProgress(safeEvent);
            }
            if (restOverrides.reportProgress) {
              await restOverrides.reportProgress(safeEvent);
            }
          }
        : undefined;

    toolContext = {
      ...restOverrides,
      callerId: verified.callerId,
      callerRole: verified.callerRole,
      tenantId: verified.tenantId,
      idempotencyKey: message.idempotencyKey,
      sessionId: verified.sessionId,
      recipient: 'uds',
      ports: resolvedPorts,
      computeStateHash,
      nowIso: restOverrides.nowIso ?? (() => new Date().toISOString()),
      nowMs: restOverrides.nowMs ?? (() => Date.now()),
      ...(effectiveSignal ? { signal: effectiveSignal } : {}),
      ...(resolvedTraceparent !== undefined ? { traceparent: resolvedTraceparent } : {}),
      ...(effectiveReportProgress ? { reportProgress: effectiveReportProgress } : {}),
      ...(message.dryRunApprovalToken ? { dryRunApprovalToken: message.dryRunApprovalToken } : {}),
      ...(stepUpConfirmed !== undefined ? { stepUpConfirmed } : {}),
      ...(irreversibleConfirmed !== undefined ? { irreversibleConfirmed } : {}),
      ...(attestedIrreversible !== undefined ? { attestedIrreversible } : {}),
    };
    if (Boolean(context.contextOverrides?.computeStateHash)) {
      markAuthoritativeComputeStateHash(toolContext);
    }
    if (activeCreds) {
      Object.defineProperty(toolContext, 'callerCredentials', {
        value: activeCreds,
        writable: false,
        enumerable: false,
        configurable: true,
      });
    }

    const assertToolPlaneAndRole = (
      targetTool: NonNullable<typeof tool>,
      opVerb: string,
      inspectOnly = false
    ) => {
      if (targetTool.policy?.plane === ('plane-1' as any)) {
        throw TaacError.planeIsolationViolation(targetTool.id, 'plane-1');
      }
      const minRole =
        targetTool.policy?.minRole ??
        (targetTool as { requiredRole?: Role | undefined }).requiredRole ??
        (targetTool.mutates ? 'team' : 'user');
      const targetPlane =
        targetTool.policy?.plane ??
        (minRole === 'user' || minRole === 'auditor' ? 'plane-3' : 'plane-2');
      if (targetPlane === 'plane-2') {
        const rank = ROLE_RANKS[verified.callerRole] ?? 0;
        if (rank < ROLE_RANKS['team']) {
          throw new TaacError(
            TAAC_ERROR_CODES.ERR_RBAC_DENIED,
            `Caller role '${verified.callerRole}' is not authorized to ${opVerb} plane-2 tool '${targetTool.id}' (requires admin or team)`,
            403
          );
        }
      }
      if (inspectOnly) {
        if (!isRoleAuthorized(verified.callerRole, minRole, false)) {
          throw new TaacError(
            TAAC_ERROR_CODES.ERR_RBAC_DENIED,
            `Caller role '${verified.callerRole}' is not authorized to ${opVerb} tool '${targetTool.id}' (requires ${minRole})`,
            403
          );
        }
      } else {
        checkRbac(verified.callerRole, targetTool);
      }
    };

    // 4. Undo Action (supports single undoToken & composite groupUndoToken)
    if (action === 'undo') {
      if (!message.undoToken) {
        throw new TaacError(
          TAAC_ERROR_CODES.ERR_UNDO_TOKEN_NOT_FOUND,
          'undoToken is required for undo action',
          400
        );
      }

      // Lookup undo record before pre-CAS guards so same-tenant blocked events capture exact phase, toolId, and undoStatus.
      const record = await context.runtime.undoLedger?.getUndoRecord(message.undoToken);
      const sameTenantRecord =
        record && record.tenantId === verified.tenantId ? record : undefined;
      const isGroup = Boolean(
        sameTenantRecord &&
          (sameTenantRecord.toolId === TRANSACTION_GROUP_TOOL_ID ||
            isTransactionGroupUndoPayload(sameTenantRecord.undoData))
      );

      // Auditor Invariant: Auditors are strictly read-only and cannot invoke undo
      if (verified.callerRole === 'auditor') {
        const err = new TaacError(
          TAAC_ERROR_CODES.ERR_FORBIDDEN,
          'Auditors are strictly read-only and cannot invoke undo operations',
          403
        );
        observeBlockedExecution(context.runtime, {
          phase: isGroup ? 'undo.group' : 'undo',
          toolId: isGroup ? TRANSACTION_GROUP_TOOL_ID : (sameTenantRecord?.toolId ?? 'unknown'),
          context: toolContext,
          error: err,
          undoStatus: sameTenantRecord?.status ?? null,
          traceSources: [toolContext],
        });
        throw err;
      }

      // Enforce target tool Tri-Plane & Sovereign RBAC before mutating UndoLedger status
      if (sameTenantRecord) {
        if (
          sameTenantRecord.toolId === TRANSACTION_GROUP_TOOL_ID &&
          isTransactionGroupUndoPayload(sameTenantRecord.undoData)
        ) {
          for (const stepRec of sameTenantRecord.undoData.steps) {
            const childTool = context.runtime.registry?.getTool(stepRec.toolId);
            if (childTool) {
              try {
                assertToolPlaneAndRole(childTool, 'undo');
              } catch (err) {
                observeBlockedExecution(context.runtime, {
                  phase: 'undo.group',
                  toolId: TRANSACTION_GROUP_TOOL_ID,
                  context: toolContext,
                  error: err,
                  undoStatus: sameTenantRecord.status ?? null,
                  traceSources: [toolContext],
                });
                throw err;
              }
            }
          }
        } else {
          const targetTool = context.runtime.registry?.getTool(sameTenantRecord.toolId);
          if (targetTool) {
            try {
              assertToolPlaneAndRole(targetTool, 'undo');
            } catch (err) {
              observeBlockedExecution(context.runtime, {
                phase: 'undo',
                toolId: sameTenantRecord.toolId,
                context: toolContext,
                error: err,
                undoStatus: sameTenantRecord.status ?? null,
                traceSources: [toolContext],
              });
              throw err;
            }
          }
        }
      }

      const undoResult = await context.runtime.undo(message.undoToken, {
        context: toolContext,
        ...(effectivePiiVault ? { piiVault: effectivePiiVault } : {}),
      });
      const undoData = {
        undone: true,
        undoToken: message.undoToken,
        ...(typeof undoResult === 'object' && undoResult !== null ? undoResult : {}),
      };
      return {
        id: message.id,
        ok: true,
        type: 'dispatch_result',
        status: 'ok',
        data: undoData,
        result: undoData,
        latencyMs: getLatencyMs(),
      };
    }

    // 4b. Composite Multi-Tool Transaction Action
    if (action === 'transaction' || (action === 'execute' && !message.toolId && message.steps)) {
      if (verified.callerRole === 'auditor') {
        const err = new TaacError(
          TAAC_ERROR_CODES.ERR_FORBIDDEN,
          'Auditors are strictly read-only and cannot invoke transactions',
          403
        );
        observeBlockedExecution(context.runtime, {
          phase: 'transaction',
          toolId: TRANSACTION_GROUP_TOOL_ID,
          context: toolContext,
          error: err,
          undoStatus: null,
          traceSources: [toolContext],
        });
        throw err;
      }
      if (!Array.isArray(message.steps) || message.steps.length === 0) {
        throw TaacError.inputValidationFailed(
          'steps must be a non-empty array for transaction action'
        );
      }

      for (const step of message.steps) {
        if (!step || typeof step.toolId !== 'string' || step.toolId.length === 0) {
          throw TaacError.inputValidationFailed('Each transaction step requires a valid toolId');
        }
        const stepTool = context.runtime.registry?.getTool(step.toolId);
        if (!stepTool) {
          throw TaacError.toolNotFound(step.toolId);
        }
        try {
          assertToolPlaneAndRole(stepTool, 'execute');
        } catch (err) {
          observeBlockedExecution(context.runtime, {
            phase: 'transaction',
            toolId: TRANSACTION_GROUP_TOOL_ID,
            context: toolContext,
            error: err,
            undoStatus: null,
            traceSources: [toolContext],
          });
          throw err;
        }
      }

      const txArgsObj = isPlainRecord(message.args) ? message.args : undefined;
      const rawMsgObj = isPlainRecord(rawMessage) ? rawMessage : undefined;
      const rawPayloadObj =
        rawMsgObj && isPlainRecord(rawMsgObj.payload) ? rawMsgObj.payload : undefined;
      const autoDryRun =
        txArgsObj?.autoDryRun === true ||
        rawMsgObj?.autoDryRun === true ||
        rawPayloadObj?.autoDryRun === true;
      const allowIrreversibleSteps =
        txArgsObj?.allowIrreversibleSteps === true ||
        rawMsgObj?.allowIrreversibleSteps === true ||
        rawPayloadObj?.allowIrreversibleSteps === true;
      const txReceipt = await context.runtime.executeTransaction(toolContext, message.steps, {
        recipient: 'uds',
        autoDryRun,
        allowIrreversibleSteps,
        ...(effectivePiiVault ? { piiVault: effectivePiiVault } : {}),
      });

      return {
        id: message.id,
        ok: true,
        type: 'dispatch_result',
        status: 'ok',
        transactionReceipt: txReceipt,
        groupUndoToken: txReceipt.groupUndoToken,
        data: txReceipt,
        result: txReceipt,
        latencyMs: getLatencyMs(),
      };
    }

    // 5. Tool Lookup for describe, dryRun, execute
    if (!message.toolId) {
      throw TaacError.inputValidationFailed(`toolId is required for action '${action}'`);
    }

    if (!tool) {
      throw TaacError.toolNotFound(message.toolId);
    }

    const singlePhase = action === 'dryRun' ? 'dryRun' : action === 'execute' ? 'execute' : undefined;

    if (tool.policy?.plane === ('plane-1' as any)) {
      const err = TaacError.planeIsolationViolation(tool.id, 'plane-1');
      if (singlePhase) {
        observeBlockedExecution(context.runtime, {
          phase: singlePhase,
          toolId: tool.id,
          context: toolContext,
          error: err,
          undoStatus: null,
          traceSources: [toolContext],
        });
      }
      throw err;
    }

    // 6. Tri-Plane & Role Compatibility
    const minRole = tool.policy?.minRole ?? 'user';
    const toolPlane =
      tool.policy?.plane ?? (minRole === 'user' || minRole === 'auditor' ? 'plane-3' : 'plane-2');
    if (toolPlane === 'plane-2') {
      const rank = ROLE_RANKS[verified.callerRole] ?? 0;
      if (rank < ROLE_RANKS['team']) {
        const err = new TaacError(
          TAAC_ERROR_CODES.ERR_RBAC_DENIED,
          `Caller role '${verified.callerRole}' is not authorized for plane-2 tool '${tool.id}' (requires admin or team)`,
          403
        );
        if (singlePhase) {
          observeBlockedExecution(context.runtime, {
            phase: singlePhase,
            toolId: tool.id,
            context: toolContext,
            error: err,
            undoStatus: null,
            traceSources: [toolContext],
          });
        }
        throw err;
      }
    }

    // 7. Auditor Mutation Invariant
    if (verified.callerRole === 'auditor') {
      if (action === 'execute' && tool.mutates) {
        const err = new TaacError(
          TAAC_ERROR_CODES.ERR_FORBIDDEN,
          'Auditors are strictly read-only and cannot invoke mutating tools',
          403
        );
        observeBlockedExecution(context.runtime, {
          phase: 'execute',
          toolId: tool.id,
          context: toolContext,
          error: err,
          undoStatus: null,
          traceSources: [toolContext],
        });
        throw err;
      }
      // Note: action === 'dryRun' is permitted for auditors only when policy.minRole === 'auditor'
    }

    // 8. Action Execution
    if (action === 'describe') {
      assertToolPlaneAndRole(tool, 'describe', true);
      const schema = toZoneBHydrationSchema(tool);
      return {
        id: message.id,
        ok: true,
        type: 'dispatch_result',
        status: 'ok',
        data: schema,
        result: schema,
        latencyMs: getLatencyMs(),
      };
    }

    if (action === 'dryRun') {
      try {
        assertToolPlaneAndRole(tool, 'dryRun', true);
      } catch (err) {
        observeBlockedExecution(context.runtime, {
          phase: 'dryRun',
          toolId: tool.id,
          context: toolContext,
          error: err,
          undoStatus: null,
          traceSources: [toolContext],
        });
        throw err;
      }

      let dryRunArgs: unknown = message.args ?? {};
      if (effectivePiiVault) {
        if (effectivePiiVault.hasStore) {
          await effectivePiiVault.hydrateTokensFromValue(dryRunArgs, verified.tenantId);
        }
        dryRunArgs = restoreTokensInRam(dryRunArgs, effectivePiiVault, verified.tenantId, {
          strict: true,
        });
        const inputSchema = (tool as { inputSchema?: unknown }).inputSchema ?? tool.input;
        registerInboundPii(dryRunArgs, effectivePiiVault, inputSchema, verified.tenantId);
      }

      let receipt = await context.runtime.dryRun(
        tool,
        toolContext,
        dryRunArgs,
        effectivePiiVault ? { piiVault: effectivePiiVault } : undefined
      );

      if (effectivePiiVault) {
        receipt = scrubDryRunReceipt(
          receipt,
          effectivePiiVault,
          'uds',
          tool,
          verified.tenantId
        );
      }

      return {
        id: message.id,
        ok: true,
        type: 'dispatch_result',
        status: 'ok',
        diff: receipt.diff,
        dryRunApprovalToken: receipt.dryRunApprovalToken,
        data: receipt,
        result: receipt,
        latencyMs: getLatencyMs(),
      };
    }

    if (action === 'execute') {
      const receipt = await context.runtime.execute(
        tool,
        toolContext,
        message.args ?? {},
        {
          ...(message.dryRunApprovalToken ? { dryRunApprovalToken: message.dryRunApprovalToken } : {}),
          ...(effectivePiiVault ? { piiVault: effectivePiiVault } : {}),
          recipient: 'uds',
        }
      );
      return {
        id: message.id,
        ok: true,
        type: 'dispatch_result',
        status: 'ok',
        receipt,
        data: receipt.data,
        result: { data: receipt.data, receipt, undoToken: receipt.undoToken },
        latencyMs: getLatencyMs(),
      };
    }

    throw TaacError.inputValidationFailed(`Unknown action: '${action}'`);
  } catch (error: unknown) {
    const errVault = context.runtime?.piiVault ?? context.piiVault;
    const piiSafeError = errVault
      ? scrubErrorForVault(error, errVault, 'uds', verifiedTenantId)
      : error;
    const credSource =
      activeCreds ?? fallbackCredSnapshot ?? context.contextOverrides?.callerCredentials;
    const safeError = scrubCredentialsFromError(piiSafeError, credSource);
    const statusCode =
      safeError instanceof TaacError ? safeError.statusCode : (safeError as any)?.statusCode ?? 500;
    const code = safeError instanceof TaacError ? safeError.code : (safeError as any)?.code ?? 'ERR_INTERNAL';
    let msg = safeError instanceof Error ? safeError.message : String(safeError);
    const secretStrings: string[] = [];
    const addSecret = (s: string | Uint8Array | undefined) => {
      if (typeof s === 'string' && s.length > 0) secretStrings.push(s);
      else if (s instanceof Uint8Array && s.byteLength > 0) {
        secretStrings.push(Buffer.from(s).toString('utf8'));
      }
    };
    addSecret(context.secret);
    if (Array.isArray(context.previousSecrets)) {
      for (const ps of context.previousSecrets) addSecret(ps);
    }
    if (secretStrings.length > 0) {
      msg = scrubCredentialsFromString(msg, secretStrings);
    }
    msg = msg.replace(/\b(Bearer\s+|Basic\s+)[A-Za-z0-9._~+/=-]{4,}/gi, '$1[REDACTED]');

    return {
      id: resolvedId,
      ok: false,
      type: 'error',
      status: 'error',
      error: {
        code,
        message: msg,
        status: statusCode,
        details: safeError instanceof TaacError ? safeError.details : undefined,
      },
      latencyMs: getLatencyMs(),
    };
  }
}
