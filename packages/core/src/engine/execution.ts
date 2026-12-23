// SPDX-License-Identifier: Apache-2.0
/**
 * J-TaaC Deterministic Execution Pipeline & Compensation Engine
 *
 * Orchestrates:
 * 1. Sovereign 4-Tier RBAC check (admin > team > user > auditor)
 * 2. Inbound Saudi PDPL RAM detokenization (pii_ref handles -> raw in RAM before validation)
 * 3. Zod input schema validation & inbound PII vault registration
 * 4. Idempotency deduplication via UndoLedger replay cache (with inputHash integrity & recipient-aware outbound projection)
 * 5. Cryptographic dry-run diff, irreversibleReason escalation & TOCTOU state-drift / parameter-swap defense
 * 6. Transactional execution & Zod output schema validation
 * 7. Zero-raw-PII canonical scrubbing BEFORE atomic UndoRecord persistence (0.0 B raw PII in SQLite / memory)
 * 8. Recipient-aware outbound Saudi PDPL privacy projection (pii_ref handles for AI/MCP/UDS, masked strings for Human UI)
 * 9. Atomic CAS undo rollback & compensation failure dead-letter handling (500 ERR_COMPENSATION_FAILED)
 *
 * 100% browser-bundler-safe. Zero node:* imports.
 */

import type {
  AnyToolMap,
  InferToolMap,
  ToolDefinition,
  ToolContext,
  ToolIds,
  ToolInputById,
  ToolOutputById,
  ToolProgressEvent,
  ToolReversibility,
  TelemetryPort,
  ExecutionEventHandler,
  ExecutionEventPhase,
  ExecutionReceipt,
  DryRunReceipt,
  UndoRecord,
  UndoRecordStatus,
  RecipientSurface,
  Role,
} from '../types.ts';
import type { UndoLedger } from '../ledger/types.ts';
import type { CryptoProvider, DryRunApprovalPayload } from '../crypto/types.ts';
import { validateStandardOrZodSchema, type ToolRegistry } from './registry.ts';
import {
  TransactionScope,
  executeWithTransaction,
  isTransactionGroupUndoPayload,
  TRANSACTION_GROUP_TOOL_ID,
  type TransactionBatchStep,
  type TypedTransactionBatchStep,
  type TransactionCommitReceipt,
  type TransactionOptions,
} from './transaction.ts';

import { TaacError, TAAC_ERROR_CODES } from '../errors.ts';
import { canonicalizeJson } from '../jcs.ts';
import { WebCryptoProvider, generateCsprngHex } from '../crypto/web.ts';
import {
  computeInputHash,
  createDryRunApprovalToken,
  verifyDryRunApprovalToken,
} from '../crypto/token.ts';
import {
  captureMonotonicStart,
  createSafeTelemetryRecorder,
  observeBlockedExecution,
  startPhaseObservation,
  type SafeTelemetryRecorder,
  type SafeTelemetrySpan,
} from './telemetry.ts';
export { createSafeTelemetryRecorder, type SafeTelemetrySpan, type SafeTelemetryRecorder };
import { checkRbac } from '../policy/rbac.ts';
import { ROLE_RANKS } from '../types.ts';
import {
  PiiSessionVault,
  collectPiiHandlesFromValue,
  detokenizeInbound,
  registerInboundPii,
  scrubForLedger,
  scrubErrorForVault,
  scrubFreeTextPii,
  projectOutboundForRecipient,
  restoreTokensInRam,
} from '../policy/pdpl.ts';
import {
  isCallerCredentialsPort,
  scrubCredentialsFromError,
  scrubCredentialsFromString,
  stripCallerCredentialsDeep,
  type CallerCredentialsPort,
} from '../policy/credentials.ts';

const DEFAULT_WEB_CRYPTO = new WebCryptoProvider();
const DEFAULT_IN_FLIGHT_SCOPE = {};
const DEFAULT_CONSUMED_JTI_SCOPE = {};
const MAX_CONSUMED_JTIS = 10_000;
let moduleEphemeralSecret: string | undefined;
let moduleEphemeralPiiVault: PiiSessionVault | undefined;

/** Non-enumerable Symbol marking contexts whose `computeStateHash` was supplied authoritatively by the server/runtime. */
export const AUTHORITATIVE_COMPUTE_STATE_HASH_SYMBOL = Symbol.for(
  '@j-tech-sa/taac.authoritativeComputeStateHash'
);

/**
 * Marks a `ToolContext` as carrying an authoritative server-verified `computeStateHash` handler.
 */
export function markAuthoritativeComputeStateHash<T extends object>(context: T): T {
  Object.defineProperty(context, AUTHORITATIVE_COMPUTE_STATE_HASH_SYMBOL, {
    value: true,
    writable: false,
    enumerable: false,
    configurable: true,
  });
  return context;
}

/**
 * Returns true if the context carries the internal authoritative `computeStateHash` Symbol marker.
 */
export function hasAuthoritativeComputeStateHash(context: unknown): boolean {
  if (!context || typeof context !== 'object') {
    return false;
  }
  return (context as Record<PropertyKey, unknown>)[AUTHORITATIVE_COMPUTE_STATE_HASH_SYMBOL] === true;
}

interface InFlightExecutionEntry {
  readonly inputHash: string;
  readonly ledgerPromise: Promise<ExecutionReceipt<any>>;
}

const inFlightExecutionsByScope = new WeakMap<object, Map<string, InFlightExecutionEntry>>();
const consumedJtisByScope = new WeakMap<object, Map<string, number>>();

function getInFlightExecutionMap(scope?: object | undefined): Map<string, InFlightExecutionEntry> {
  const key = scope ?? DEFAULT_IN_FLIGHT_SCOPE;
  let map = inFlightExecutionsByScope.get(key);
  if (!map) {
    map = new Map<string, InFlightExecutionEntry>();
    inFlightExecutionsByScope.set(key, map);
  }
  return map;
}

function getConsumedJtiMap(scope?: object | undefined): Map<string, number> {
  const key = scope ?? DEFAULT_CONSUMED_JTI_SCOPE;
  let map = consumedJtisByScope.get(key);
  if (!map) {
    map = new Map<string, number>();
    consumedJtisByScope.set(key, map);
  }
  return map;
}

function isJtiConsumed(scope: object | undefined, jti: string, nowMs: number): boolean {
  const map = getConsumedJtiMap(scope);
  const expiresAt = map.get(jti);
  if (expiresAt === undefined) {
    return false;
  }
  if (nowMs > expiresAt) {
    map.delete(jti);
    return false;
  }
  return true;
}

function markJtiConsumed(
  scope: object | undefined,
  jti: string,
  expiresAtUnixMs: number,
  nowMs: number
): void {
  const map = getConsumedJtiMap(scope);
  if (map.size >= MAX_CONSUMED_JTIS) {
    for (const [k, exp] of map.entries()) {
      if (nowMs > exp) {
        map.delete(k);
      }
      if (map.size < MAX_CONSUMED_JTIS) {
        break;
      }
    }
    while (map.size >= MAX_CONSUMED_JTIS) {
      const oldest = map.keys().next().value;
      if (oldest === undefined) break;
      map.delete(oldest);
    }
  }
  map.set(jti, expiresAtUnixMs);
}

function scrubUnannotatedValueFreeText(
  value: unknown,
  vault: PiiSessionVault,
  recipient: RecipientSurface,
  tenantId?: string,
  activeVisited: WeakSet<object> = new WeakSet<object>()
): unknown {
  if (typeof value === 'string') {
    return scrubFreeTextPii(value, vault, recipient, tenantId);
  }
  if (!value || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    if (activeVisited.has(value)) return '[Circular]';
    activeVisited.add(value);
    try {
      return value.map((item) =>
        scrubUnannotatedValueFreeText(item, vault, recipient, tenantId, activeVisited)
      );
    } finally {
      activeVisited.delete(value);
    }
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) {
    return value;
  }
  if (activeVisited.has(value)) return '[Circular]';
  activeVisited.add(value);
  try {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
      out[k] = scrubUnannotatedValueFreeText(v, vault, recipient, tenantId, activeVisited);
    }
    return out;
  } finally {
    activeVisited.delete(value);
  }
}

function assertToolReversibilityValid(tool: ToolDefinition): void {
  const policyRev = tool.policy?.reversibility;
  const topRev = tool.reversibility;
  if (policyRev !== undefined && topRev !== undefined && policyRev !== topRev) {
    throw TaacError.reversibilityUndeclared(
      tool.id,
      `Conflicting reversibility declarations: policy.reversibility='${policyRev}' vs tool.reversibility='${topRev}'`
    );
  }
  const reversibility = resolveReversibility(tool);
  const irreversibleReason = resolveIrreversibleReason(tool);
  if (
    reversibility !== undefined &&
    reversibility !== 'reversible' &&
    reversibility !== 'irreversible' &&
    reversibility !== 'needs_undo_handler'
  ) {
    throw TaacError.reversibilityUndeclared(
      tool.id,
      `Invalid reversibility classification '${String(reversibility)}'`
    );
  }
  if (tool.mutates) {
    if (reversibility === 'reversible' && typeof tool.undo !== 'function') {
      throw TaacError.reversibilityUndeclared(
        tool.id,
        "Tool declares reversibility 'reversible' without an undo() handler"
      );
    }
    if (reversibility === 'irreversible' && !irreversibleReason) {
      throw TaacError.reversibilityUndeclared(
        tool.id,
        "Tool declares reversibility 'irreversible' without a non-empty irreversibleReason"
      );
    }
    if (reversibility === 'irreversible' && typeof tool.undo === 'function') {
      throw TaacError.reversibilityUndeclared(
        tool.id,
        "Tool declares reversibility 'irreversible' alongside an undo() handler"
      );
    }
    if (reversibility === 'needs_undo_handler' && typeof tool.undo === 'function') {
      throw TaacError.reversibilityUndeclared(
        tool.id,
        "Tool declares reversibility 'needs_undo_handler' alongside an undo() handler (fake/stub undo handlers are forbidden)"
      );
    }
    if (
      reversibility !== 'needs_undo_handler' &&
      typeof tool.undo !== 'function' &&
      !irreversibleReason
    ) {
      throw TaacError.reversibilityUndeclared(
        tool.id,
        "Mutating tool must implement an undo() handler or declare a non-empty irreversibleReason (or reversibility: 'needs_undo_handler')"
      );
    }
  } else if (reversibility === 'irreversible' || reversibility === 'needs_undo_handler') {
    throw TaacError.reversibilityUndeclared(
      tool.id,
      `Read-only (mutates: false) tool cannot declare reversibility '${reversibility}'`
    );
  }
}

function getModuleEphemeralSecret(): string {
  if (moduleEphemeralSecret === undefined) {
    moduleEphemeralSecret = generateCsprngHex(32);
  }
  return moduleEphemeralSecret;
}

function getModuleEphemeralPiiVault(): PiiSessionVault {
  if (moduleEphemeralPiiVault === undefined) {
    moduleEphemeralPiiVault = new PiiSessionVault();
  }
  return moduleEphemeralPiiVault;
}

function validateExplicitSecret(secret: string | Uint8Array): string | Uint8Array {
  if (
    (typeof secret === 'string' && secret.length === 0) ||
    (secret instanceof Uint8Array && secret.byteLength === 0)
  ) {
    throw TaacError.cryptoInvalidKey('systemSecret must not be empty');
  }
  return secret;
}

function resolveSystemSecret(
  optionsSecret?: string | Uint8Array,
  contextSecret?: string | Uint8Array
): string | Uint8Array {
  if (optionsSecret !== undefined) {
    return validateExplicitSecret(optionsSecret);
  }
  if (contextSecret !== undefined) {
    return validateExplicitSecret(contextSecret);
  }
  return getModuleEphemeralSecret();
}

function resolveIrreversibleReason(tool: ToolDefinition): string | undefined {
  const raw = tool.policy?.irreversibleReason ?? tool.irreversibleReason;
  if (typeof raw === 'string' && raw.trim().length > 0) {
    return raw.trim();
  }
  return undefined;
}

function resolveReversibility(tool: ToolDefinition): ToolReversibility | undefined {
  return tool.policy?.reversibility ?? tool.reversibility;
}

function resolveScaffolded(tool: ToolDefinition): boolean | undefined {
  const raw = tool.policy?.scaffolded ?? tool.scaffolded;
  return typeof raw === 'boolean' ? raw : undefined;
}

function resolveContextCredentials(
  context?: Partial<ToolContext>
): CallerCredentialsPort | undefined {
  if (isCallerCredentialsPort(context?.callerCredentials)) {
    return context.callerCredentials;
  }
  if (context?.ports && typeof context.ports === 'object') {
    const direct = (context.ports as Record<string, unknown>).callerCredentials;
    if (isCallerCredentialsPort(direct)) {
      return direct;
    }
    for (const v of Object.values(context.ports as Record<string, unknown>)) {
      if (isCallerCredentialsPort(v)) {
        return v;
      }
    }
  }
  return undefined;
}

function stripCredentialsFromMergedPorts(ports: Record<string, any>): Record<string, any> {
  if (!ports || typeof ports !== 'object') {
    return ports;
  }
  let stripped = false;
  const clean: Record<string, any> = {};
  for (const [k, v] of Object.entries(ports)) {
    if (k === 'callerCredentials' || isCallerCredentialsPort(v)) {
      stripped = true;
      continue;
    }
    clean[k] = v;
  }
  if (!stripped && !('callerCredentials' in ports)) {
    return ports;
  }
  if (typeof ports.computeStateHash === 'function' && typeof clean.computeStateHash !== 'function') {
    clean.computeStateHash = ports.computeStateHash.bind(ports);
  }
  return clean;
}

function attachNonEnumerableCredentials<T extends object>(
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

function resolveStepUpReason(tool: ToolDefinition): string | undefined {
  const raw = tool.policy?.stepUpReason ?? (tool as any).stepUpReason;
  if (typeof raw === 'string' && raw.trim().length > 0) {
    return raw.trim();
  }
  return undefined;
}

async function evaluateRequiresStepUp(
  tool: ToolDefinition,
  input: any,
  context: ExtendedToolContext
): Promise<boolean> {
  const raw = tool.policy?.requiresStepUp ?? (tool as any).requiresStepUp;
  if (typeof raw === 'function') {
    return Boolean(await raw(input, context));
  }
  return Boolean(raw);
}

function hasPortEntries(obj: unknown): obj is Record<string, any> {
  if (!obj || typeof obj !== 'object') return false;
  return Object.keys(obj).length > 0 || typeof (obj as any).computeStateHash === 'function';
}

/** Merges layered dependency port objects while preserving `computeStateHash` bindings. */
export function mergePortObjects(...sources: Array<Record<string, any> | undefined>): Record<string, any> {
  const active = sources.filter(hasPortEntries);
  if (active.length === 0) return {};
  if (active.length === 1) return active[0]!;
  const merged: Record<string, any> = Object.assign({}, ...active);
  for (let i = active.length - 1; i >= 0; i--) {
    const src = active[i]!;
    if (typeof src.computeStateHash === 'function') {
      merged.computeStateHash = src.computeStateHash.bind(src);
      break;
    }
  }
  return merged;
}

function throwIfAborted(signal?: AbortSignal): void {
  if (!signal?.aborted) return;
  const rawReason = signal.reason;
  const msg =
    rawReason instanceof Error
      ? rawReason.message
      : typeof rawReason === 'string' && rawReason.trim().length > 0
        ? rawReason
        : 'Operation aborted by caller signal';
  throw TaacError.aborted(msg);
}

async function raceWithAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (signal) {
    // Attach no-op rejection observer BEFORE throwIfAborted(signal) in case `promise`
    // synchronously triggered `signal.abort()` prior to yielding its first microtask.
    void promise.then(undefined, () => undefined);
  }
  throwIfAborted(signal);
  if (!signal) {
    return promise;
  }
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const onAbort = () => {
      if (settled) return;
      settled = true;
      try {
        throwIfAborted(signal);
      } catch (err) {
        reject(err);
      }
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (val) => {
        signal.removeEventListener('abort', onAbort);
        if (!settled) {
          settled = true;
          resolve(val);
        }
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        if (!settled) {
          settled = true;
          reject(err);
        }
      }
    );
  });
}

function wrapScrubbedProgress(
  reportProgress: ((event: ToolProgressEvent) => void | Promise<void>) | undefined,
  vault: PiiSessionVault,
  recipient: RecipientSurface,
  signal?: AbortSignal,
  tenantId?: string,
  creds?: CallerCredentialsPort
): ((event: ToolProgressEvent) => Promise<void>) | undefined {
  if (typeof reportProgress !== 'function') {
    return undefined;
  }
  return async (event: ToolProgressEvent): Promise<void> => {
    throwIfAborted(signal);
    const safeStep =
      typeof event.step === 'string'
        ? scrubCredentialsFromString(
            scrubFreeTextPii(event.step, vault, recipient, tenantId),
            creds
          )
        : undefined;
    const safeMessage =
      typeof event.message === 'string'
        ? scrubCredentialsFromString(
            scrubFreeTextPii(event.message, vault, recipient, tenantId),
            creds
          )
        : undefined;
    const safeData =
      event.data !== undefined
        ? stripCallerCredentialsDeep(
            projectOutboundForRecipient(
              scrubForLedger(event.data, vault, undefined, tenantId),
              vault,
              recipient,
              undefined,
              tenantId
            ),
            creds
          )
        : undefined;
    const rawScrubbedEvent: ToolProgressEvent = {
      ...event,
      ...(safeStep !== undefined ? { step: safeStep } : {}),
      ...(safeMessage !== undefined ? { message: safeMessage } : {}),
      ...(safeData !== undefined ? { data: safeData } : {}),
    };
    const scrubbedEvent = creds
      ? stripCallerCredentialsDeep(rawScrubbedEvent, creds)
      : stripCallerCredentialsDeep(rawScrubbedEvent);
    await reportProgress(scrubbedEvent);
    throwIfAborted(signal);
  };
}

function lookupToolInCollection(
  toolId: string,
  tools?: ToolRegistry<any> | Map<string, ToolDefinition> | ToolDefinition[]
): ToolDefinition | undefined {
  if (!tools) return undefined;
  if (typeof (tools as any).getTool === 'function') {
    return (tools as any).getTool(toolId);
  }
  if (typeof (tools as any).get === 'function') {
    return (tools as any).get(toolId);
  }
  if (Array.isArray(tools)) {
    return tools.find((t) => t.id === toolId);
  }
  if (tools instanceof Map) {
    return tools.get(toolId);
  }
  return undefined;
}

function buildEffectiveToolContext(
  tool: ToolDefinition,
  context: ExtendedToolContext,
  options?: {
    ports?: Record<string, any> | undefined;
    computeStateHash?: ((input: any) => Promise<string>) | undefined;
    requireComputeStateHash?: boolean | undefined;
    piiVault?: PiiSessionVault | undefined;
    recipient?: RecipientSurface | undefined;
    inDryRun?: boolean | undefined;
    traceId?: string | undefined;
    traceparent?: string | undefined;
    applyResolvedTrace?: boolean | undefined;
  }
): ExtendedToolContext {
  const activeCreds = resolveContextCredentials(context);
  const resolvedPorts = stripCredentialsFromMergedPorts(
    mergePortObjects(options?.ports, tool.ports, context?.ports)
  );
  const activeVault = options?.piiVault ?? getModuleEphemeralPiiVault();
  const effectiveRecipient = options?.recipient ?? context?.recipient ?? 'ai';
  const safeProgress = wrapScrubbedProgress(
    context?.reportProgress,
    activeVault,
    effectiveRecipient,
    context?.signal,
    context?.tenantId,
    activeCreds
  );

  let inHash = false;
  let effectiveContext!: ExtendedToolContext;

  const effectiveComputeStateHash = async (inp: any): Promise<string> => {
    if (inHash) return '';
    inHash = true;
    try {
      const hasAuthoritativeContextHash = hasAuthoritativeComputeStateHash(context);
      if (hasAuthoritativeContextHash && typeof context?.computeStateHash === 'function') {
        const authHash = await context.computeStateHash(inp);
        if (authHash) return authHash;
        if (options?.requireComputeStateHash === true && tool.mutates) {
          throw TaacError.dryRunStateDrift(
            `Tool '${tool.id}' requires computeStateHash when requireComputeStateHash: true is enabled`
          );
        }
        return '';
      }
      if (typeof options?.computeStateHash === 'function') {
        const optHash = await options.computeStateHash(inp);
        if (optHash) return optHash;
        if (options?.requireComputeStateHash === true && tool.mutates) {
          throw TaacError.dryRunStateDrift(
            `Tool '${tool.id}' requires computeStateHash when requireComputeStateHash: true is enabled`
          );
        }
        return '';
      }
      if (typeof context?.computeStateHash === 'function') {
        const ctxHash = await context.computeStateHash(inp);
        if (ctxHash) return ctxHash;
      }
      if (typeof resolvedPorts?.computeStateHash === 'function') {
        const portHash = await resolvedPorts.computeStateHash(inp);
        if (portHash) return portHash;
        if (options?.requireComputeStateHash === true && tool.mutates) {
          throw TaacError.dryRunStateDrift(
            `Tool '${tool.id}' requires computeStateHash when requireComputeStateHash: true is enabled`
          );
        }
        return '';
      }
      if (options?.requireComputeStateHash === true && tool.mutates) {
        throw TaacError.dryRunStateDrift(
          `Tool '${tool.id}' requires computeStateHash when requireComputeStateHash: true is enabled`
        );
      }
      if (!options?.inDryRun && typeof tool?.dryRun === 'function') {
        const preview = await tool.dryRun(inp, effectiveContext);
        return preview?.preconditionStateHash || '';
      }
      return '';
    } finally {
      inHash = false;
    }
  };

  const { callerCredentials: _stripCreds, ...rawCleanContext } =
    context ?? ({} as ExtendedToolContext);
  if (options?.applyResolvedTrace) {
    delete rawCleanContext.traceparent;
    delete rawCleanContext.traceId;
  }
  effectiveContext = {
    ...rawCleanContext,
    ...(options?.applyResolvedTrace && options.traceId !== undefined
      ? { traceId: options.traceId }
      : {}),
    ...(options?.applyResolvedTrace && options.traceparent !== undefined
      ? { traceparent: options.traceparent }
      : {}),
    ports: resolvedPorts,
    computeStateHash: effectiveComputeStateHash,
    ...(safeProgress !== undefined ? { reportProgress: safeProgress } : {}),
  };

  return attachNonEnumerableCredentials(effectiveContext, activeCreds);
}

/** Configuration options controlling `executeTool` ledger, privacy, state-hash, and step-up checks. */
export interface ExecutionOptions {
  undoLedger?: UndoLedger | undefined;
  piiVault?: PiiSessionVault | undefined;
  systemSecret?: string | Uint8Array | undefined;
  previousSystemSecrets?: readonly (string | Uint8Array)[] | undefined;
  crypto?: CryptoProvider | undefined;
  recipient?: RecipientSurface | undefined;
  ttlMs?: number | undefined; // UndoRecord TTL in ms (default: 86_400_000 = 24h)
  dryRunApprovalToken?: string | undefined;
  /** Enforces single-use JTI replay protection on dryRunApprovalToken (default: true) */
  singleUseApprovalTokens?: boolean | undefined;
  /** Scrubs unannotated free-text string outputs through Saudi PDPL Article 29 patterns (default: false) */
  scrubUnannotatedOutputs?: boolean | undefined;
  /** Distributed idempotency lock TTL in milliseconds when ledger provides acquireIdempotencyLock */
  idempotencyLockTtlMs?: number | undefined;
  irreversibleConfirmed?: boolean | undefined;
  attestedIrreversible?: boolean | undefined;
  stepUpConfirmed?: boolean | undefined;
  verifyStepUp?:
    | ((params: {
        tool: ToolDefinition;
        input: any;
        context: ExtendedToolContext;
      }) => void | boolean | Promise<void | boolean>)
    | undefined;
  ports?: Record<string, any> | undefined;
  computeStateHash?: ((input: any) => Promise<string>) | undefined;
  requireComputeStateHash?: boolean | undefined;
  telemetry?: TelemetryPort | undefined;
  onExecutionEvent?: ExecutionEventHandler | undefined;
  traceparent?: string | undefined;
  traceId?: string | undefined;
  /** Internal scope anchor isolating in-flight execution & JTI tracking per Runtime instance */
  flightScope?: object | undefined;
}

/** Configuration options controlling `dryRunTool` preview execution and approval token TTL. */
export interface DryRunOptions {
  piiVault?: PiiSessionVault | undefined;
  systemSecret?: string | Uint8Array | undefined;
  crypto?: CryptoProvider | undefined;
  recipient?: RecipientSurface | undefined;
  tokenTtlMs?: number | undefined; // dryRunApprovalToken TTL in ms (default: 300_000 = 5m)
  ports?: Record<string, any> | undefined;
  computeStateHash?: ((input: any) => Promise<string>) | undefined;
  requireComputeStateHash?: boolean | undefined;
  telemetry?: TelemetryPort | undefined;
  onExecutionEvent?: ExecutionEventHandler | undefined;
  traceparent?: string | undefined;
  traceId?: string | undefined;
}

/** Configuration options passed to `undoTool` for ledger lookup, RBAC validation, and compensation. */
export interface UndoOptions {
  undoLedger: UndoLedger;
  piiVault?: PiiSessionVault | undefined;
  tools?: (ToolRegistry<any> | Map<string, ToolDefinition> | ToolDefinition[]) | undefined;
  context?: Partial<ToolContext> | undefined;
  recipient?: RecipientSurface | undefined;
  nowMs?: number | undefined;
  ports?: Record<string, any> | undefined;
  computeStateHash?: ((input: any) => Promise<string>) | undefined;
  telemetry?: TelemetryPort | undefined;
  onExecutionEvent?: ExecutionEventHandler | undefined;
  traceparent?: string | undefined;
  traceId?: string | undefined;
}

/** `ToolContext` extended with an optional `dryRunApprovalToken` for two-phase commit verification. */
export type ExtendedToolContext = ToolContext & {
  dryRunApprovalToken?: string | undefined;
};

/**
 * Executes a side-effect-free dry-run preview:
 * 1. Checks RBAC (auditors permitted for read-only preview)
 * 2. Inbound detokenization of PII handles
 * 3. Input schema validation
 * 4. Precondition state hash computation & irreversible metadata enrichment
 * 5. Issues cryptographically signed dryRunApprovalToken
 */
export async function dryRunTool(
  tool: ToolDefinition,
  context: ExtendedToolContext,
  input: unknown,
  options?: DryRunOptions
): Promise<DryRunReceipt> {
  const isObserving = Boolean(options?.telemetry || options?.onExecutionEvent);
  const activeVault = options?.piiVault ?? getModuleEphemeralPiiVault();
  const activeCreds = resolveContextCredentials(context);
  const effectiveRecipient: RecipientSurface = options?.recipient ?? context?.recipient ?? 'ai';
  const obs = isObserving
    ? startPhaseObservation({
        phase: 'dryRun',
        toolId:
          tool && typeof tool === 'object' && typeof tool.id === 'string' && tool.id.length > 0
            ? tool.id
            : 'unknown',
        tenantId: context?.tenantId,
        role: context?.callerRole,
        telemetry: options?.telemetry,
        onExecutionEvent: options?.onExecutionEvent,
        traceSources: [options, context],
        vault: activeVault,
        creds: activeCreds,
      })
    : undefined;

  try {
    if (!tool || typeof tool !== 'object' || !tool.id) {
      throw new TaacError(
        TAAC_ERROR_CODES.ERR_TOOL_NOT_FOUND,
        'Invalid tool definition provided for dryRun',
        404
      );
    }

    // 1. RBAC check: In dry-run preview, auditors ARE permitted to preview mutating tools
    const callerRank =
      typeof context.callerRole === 'string' && Object.hasOwn(ROLE_RANKS, context.callerRole)
        ? ROLE_RANKS[context.callerRole]
        : 0;
    const requiredRole: Role = (
      tool.policy?.minRole ??
      (tool as any).requiredRole ??
      (tool.mutates ? 'team' : 'user')
    ) as Role;
    const requiredRank =
      typeof requiredRole === 'string' && Object.hasOwn(ROLE_RANKS, requiredRole)
        ? ROLE_RANKS[requiredRole]
        : 0;

    if (!(callerRank > 0 && requiredRank > 0 && callerRank >= requiredRank)) {
      throw TaacError.rbacDenied('Insufficient role privileges for dry-run preview');
    }

    assertToolReversibilityValid(tool);

    // 2. Inbound detokenization & Privacy-scrubbed dry-run preview
    const inputSchema = (tool as any).inputSchema ?? tool.input;
    const outputSchema = (tool as any).outputSchema ?? tool.output;

    throwIfAborted(context.signal);
    if (activeVault.hasStore) {
      await activeVault.hydrateTokensFromValue(input, context.tenantId);
    }

    const detokenizedInput = detokenizeInbound(input, activeVault, inputSchema, context.tenantId);
    registerInboundPii(detokenizedInput, activeVault, inputSchema, context.tenantId);

    // 3. Schema validation (Zod v4 or Standard Schema v1)
    let validatedInput = detokenizedInput;
    if (inputSchema) {
      try {
        validatedInput = await validateStandardOrZodSchema(inputSchema, detokenizedInput);
      } catch (err: any) {
        throw TaacError.inputValidationFailed(err.message ?? String(err), err);
      }
    }

    registerInboundPii(validatedInput, activeVault, inputSchema, context.tenantId);
    if (activeVault.hasStore) {
      await activeVault.flush();
    }

    // 4. Precondition state hash & tool dry-run execution
    const effectiveContext = buildEffectiveToolContext(tool, context, {
      ...options,
      piiVault: activeVault,
      recipient: effectiveRecipient,
      inDryRun: true,
      ...(obs
        ? {
            applyResolvedTrace: true,
            traceId: obs.traceId,
            traceparent: obs.traceparent,
          }
        : {}),
    });
    const crypto = options?.crypto ?? DEFAULT_WEB_CRYPTO;
    const secret = resolveSystemSecret(options?.systemSecret, effectiveContext.systemSecret);
    const preconditionStateHash = await effectiveContext.computeStateHash(validatedInput);

    let receipt: DryRunReceipt;
    if (typeof tool.dryRun === 'function') {
      receipt = await raceWithAbort(
        Promise.resolve(tool.dryRun(validatedInput, effectiveContext)),
        effectiveContext.signal
      );
    } else {
      receipt = {
        canExecute: true,
        preconditionStateHash,
        diff: null,
        reversible: !tool.mutates || typeof tool.undo === 'function',
      };
    }

    receipt.preconditionStateHash = preconditionStateHash || receipt.preconditionStateHash || '';

    if (
      options?.requireComputeStateHash === true &&
      tool.mutates &&
      (!receipt.preconditionStateHash || receipt.preconditionStateHash.trim().length === 0)
    ) {
      throw TaacError.dryRunStateDrift(
        `Tool '${tool.id}' requires a non-empty preconditionStateHash when requireComputeStateHash: true is enabled`
      );
    }

    const irreversibleReason = resolveIrreversibleReason(tool);
    const reversibility = resolveReversibility(tool);
    const scaffolded = resolveScaffolded(tool);
    const isIrreversibleMutating = Boolean(
      tool.mutates && typeof tool.undo !== 'function' && irreversibleReason
    );
    if (isIrreversibleMutating) {
      receipt.reversible = false;
      receipt.irreversibleReason = irreversibleReason;
      receipt.requiresSupervisorConfirmation = true;
    } else if (receipt.reversible === undefined) {
      receipt.reversible = !tool.mutates || typeof tool.undo === 'function';
    }
    if (reversibility !== undefined) {
      receipt.reversibility = reversibility;
    }
    if (scaffolded !== undefined) {
      receipt.scaffolded = scaffolded;
    }
    if (tool.mutates && reversibility === 'needs_undo_handler') {
      receipt.canExecute = false;
      receipt.reversible = false;
      receipt.reversibility = 'needs_undo_handler';
      receipt.requiresSupervisorConfirmation = true;
      delete receipt.dryRunApprovalToken;
    }

    const hasStepUpConfig =
      (tool.policy?.requiresStepUp ?? (tool as any).requiresStepUp) !== undefined;
    if (hasStepUpConfig) {
      const stepUpRequired = await evaluateRequiresStepUp(tool, validatedInput, effectiveContext);
      receipt.requiresStepUp = stepUpRequired;
      const stepUpReason = resolveStepUpReason(tool);
      if (stepUpReason !== undefined) {
        receipt.stepUpReason = stepUpReason;
      }
      if (stepUpRequired) {
        receipt.requiresSupervisorConfirmation = true;
      }
    }

    // 5. Generate signed dryRunApprovalToken ONLY when canExecute !== false (P2-01)
    if (receipt.canExecute !== false) {
      const inputHash = await computeInputHash(validatedInput, crypto);
      const now =
        typeof effectiveContext.nowMs === 'function' ? effectiveContext.nowMs() : Date.now();
      const expiresAtUnixMs = now + (options?.tokenTtlMs ?? 300_000);

      const payload: DryRunApprovalPayload = {
        tenantId: effectiveContext.tenantId,
        callerId: effectiveContext.callerId,
        toolId: tool.id,
        inputHash,
        preconditionStateHash: receipt.preconditionStateHash,
        expiresAtUnixMs,
        jti: generateCsprngHex(16),
      };

      const token = await createDryRunApprovalToken(payload, secret, crypto);
      receipt.dryRunApprovalToken = token;
    } else {
      delete receipt.dryRunApprovalToken;
    }

    // 6. Saudi PDPL Art. 29 privacy scrubbing across diff & summary for the active recipient surface
    if (activeVault.hasStore && effectiveRecipient === 'human') {
      if (receipt.diff !== undefined && receipt.diff !== null) {
        await activeVault.hydrateTokensFromValue(receipt.diff, effectiveContext.tenantId);
      }
      if (typeof receipt.summary === 'string') {
        await activeVault.hydrateTokensFromValue(receipt.summary, effectiveContext.tenantId);
      }
      if (typeof receipt.blastRadius?.summary === 'string') {
        await activeVault.hydrateTokensFromValue(
          receipt.blastRadius.summary,
          effectiveContext.tenantId
        );
      }
    }
    const scrubDryRunVal = (val: unknown): unknown => {
      const s1 = scrubForLedger(val, activeVault, inputSchema, effectiveContext.tenantId);
      const s2 = scrubForLedger(s1, activeVault, outputSchema, effectiveContext.tenantId);
      return effectiveRecipient === 'human'
        ? projectOutboundForRecipient(s2, activeVault, 'human', undefined, effectiveContext.tenantId)
        : projectOutboundForRecipient(
            s2,
            activeVault,
            effectiveRecipient,
            outputSchema,
            effectiveContext.tenantId
          );
    };

    let nextDiff = receipt.diff;
    if (receipt.diff !== null && typeof receipt.diff === 'object' && !Array.isArray(receipt.diff)) {
      const rawDiff = receipt.diff as Record<string, unknown>;
      const scrubbedBefore = 'before' in rawDiff ? scrubDryRunVal(rawDiff.before) : undefined;
      const scrubbedAfter = 'after' in rawDiff ? scrubDryRunVal(rawDiff.after) : undefined;
      const baseDiff = scrubDryRunVal(rawDiff);
      const cleanedDiff: Record<string, unknown> =
        baseDiff !== null && typeof baseDiff === 'object' && !Array.isArray(baseDiff)
          ? { ...(baseDiff as Record<string, unknown>) }
          : {};
      if ('before' in rawDiff) cleanedDiff.before = scrubbedBefore;
      if ('after' in rawDiff) cleanedDiff.after = scrubbedAfter;
      nextDiff = stripCallerCredentialsDeep(cleanedDiff, activeCreds) as DryRunReceipt['diff'];
    } else if (receipt.diff !== null && receipt.diff !== undefined) {
      nextDiff = stripCallerCredentialsDeep(
        scrubDryRunVal(receipt.diff),
        activeCreds
      ) as DryRunReceipt['diff'];
    }

    const finalSummary =
      typeof receipt.summary === 'string'
        ? scrubCredentialsFromString(
            scrubFreeTextPii(
              scrubDryRunVal(receipt.summary) as string,
              activeVault,
              effectiveRecipient,
              effectiveContext.tenantId
            ),
            activeCreds
          )
        : undefined;

    const finalFieldChanges =
      receipt.fieldChanges !== undefined
        ? stripCallerCredentialsDeep(receipt.fieldChanges, activeCreds)
        : undefined;

    const finalBlastRadius =
      receipt.blastRadius !== undefined
        ? stripCallerCredentialsDeep(
            {
              ...receipt.blastRadius,
              ...(typeof receipt.blastRadius.summary === 'string'
                ? {
                    summary: scrubCredentialsFromString(
                      scrubFreeTextPii(
                        scrubDryRunVal(receipt.blastRadius.summary) as string,
                        activeVault,
                        effectiveRecipient,
                        effectiveContext.tenantId
                      ),
                      activeCreds
                    ),
                  }
                : {}),
            },
            activeCreds
          )
        : undefined;

    const assembledReceipt: DryRunReceipt = {
      ...receipt,
      ...(reversibility !== undefined ? { reversibility } : {}),
      ...(scaffolded !== undefined ? { scaffolded } : {}),
      ...(finalSummary !== undefined ? { summary: finalSummary } : {}),
      ...(finalBlastRadius !== undefined ? { blastRadius: finalBlastRadius } : {}),
      ...(nextDiff !== undefined ? { diff: nextDiff } : {}),
      ...(finalFieldChanges !== undefined ? { fieldChanges: finalFieldChanges } : {}),
    };
    const finalReceipt: DryRunReceipt = activeCreds
      ? stripCallerCredentialsDeep(assembledReceipt, activeCreds)
      : stripCallerCredentialsDeep(assembledReceipt);

    if (activeVault.hasStore) {
      try {
        await activeVault.flush();
      } catch (flushErr: unknown) {
        const flushMsg = flushErr instanceof Error ? flushErr.message : String(flushErr);
        const safeFlushMsg = scrubCredentialsFromString(
          scrubFreeTextPii(flushMsg, activeVault, 'ai', effectiveContext.tenantId),
          activeCreds
        );
        obs?.span?.setAttribute('piiVaultFlushError', safeFlushMsg);
        obs?.recorder?.recordCounter('taac.pii_vault.flush_error', 1, { toolId: tool.id });
      }
    }
    obs?.finishOk({ undoStatus: null });
    return finalReceipt;
  } catch (err: unknown) {
    const safeErr = scrubCredentialsFromError(
      scrubErrorForVault(err, activeVault, effectiveRecipient, context?.tenantId),
      activeCreds
    );
    if (activeVault.hasStore) {
      try {
        await activeVault.flush();
      } catch {
        // Ignore store flush error on error path
      }
    }
    if (obs) {
      const errMsg = safeErr instanceof Error ? safeErr.message : String(safeErr);
      const safeErrMsg = scrubCredentialsFromString(
        scrubFreeTextPii(errMsg, activeVault, 'ai', context?.tenantId),
        activeCreds
      );
      obs.finishError(safeErr, { undoStatus: null, safeErrorMessage: safeErrMsg });
    }
    throw safeErr;
  }
}

/**
 * Executes a tool through the complete transactional pipeline:
 * 1. NCA ECC RBAC check (auditor mutation invariant enforced)
 * 2. Inbound Saudi PDPL RAM detokenization
 * 3. Input schema validation & inbound PII registration
 * 4. Idempotency deduplication check (with inputHash integrity & recipient-aware outbound projection)
 * 5. dryRunApprovalToken verification, irreversibleReason escalation & TOCTOU state drift check
 * 6. Business execution
 * 7. Output schema validation
 * 8. Zero-raw-PII canonical scrubbing BEFORE UndoRecord persistence
 * 9. Recipient-aware outbound Saudi PDPL privacy projection
 */
export async function executeTool<TOutput = unknown>(
  tool: ToolDefinition,
  context: ExtendedToolContext,
  input: unknown,
  options?: ExecutionOptions
): Promise<ExecutionReceipt<TOutput>> {
  const isObserving = Boolean(options?.telemetry || options?.onExecutionEvent);
  const activeVault = options?.piiVault ?? getModuleEphemeralPiiVault();
  const activeCreds = resolveContextCredentials(context);
  const effectiveRecipient: RecipientSurface = options?.recipient ?? context?.recipient ?? 'ai';
  const obs = isObserving
    ? startPhaseObservation({
        phase: 'execute',
        toolId:
          tool && typeof tool === 'object' && typeof tool.id === 'string' && tool.id.length > 0
            ? tool.id
            : 'unknown',
        tenantId: context?.tenantId,
        role: context?.callerRole,
        mutates: Boolean(tool && typeof tool === 'object' && tool.mutates),
        telemetry: options?.telemetry,
        onExecutionEvent: options?.onExecutionEvent,
        traceSources: [options, context],
        vault: activeVault,
        creds: activeCreds,
      })
    : undefined;

  const finishReplayReceipt = async (
    baseReceipt: ExecutionReceipt<any>,
    outputSchema: unknown,
    resolvedPlane: 'plane-2' | 'plane-3'
  ): Promise<ExecutionReceipt<TOutput>> => {
    if (activeVault.hasStore) {
      await activeVault.hydrateTokensFromValue(baseReceipt.data, context.tenantId);
    }

    const projectedReplayData = stripCallerCredentialsDeep(
      projectOutboundForRecipient(
        baseReceipt.data,
        activeVault,
        effectiveRecipient,
        outputSchema,
        context.tenantId
      ),
      activeCreds
    ) as TOutput;

    if (activeVault.hasStore) {
      try {
        await activeVault.flush();
      } catch {
        // Non-fatal store flush on replay
      }
    }

    if (obs) {
      const replayUndoStatus: UndoRecordStatus | null =
        tool.mutates && options?.undoLedger
          ? typeof baseReceipt.undoToken === 'string' && baseReceipt.undoToken.length > 0
            ? 'ACTIVE'
            : baseReceipt.idempotencyKey || context.idempotencyKey
              ? 'EXPIRED'
              : null
          : null;
      obs.finishOk({ replay: true, undoStatus: replayUndoStatus });
    }

    const rawReplayReceipt = {
      ...baseReceipt,
      data: projectedReplayData,
      replay: true,
      piiScrubbed: true,
      plane: (baseReceipt as any).plane ?? resolvedPlane,
    } as ExecutionReceipt<TOutput>;
    return stripCallerCredentialsDeep(rawReplayReceipt, activeCreds);
  };

  let ownedFlightKey: string | undefined;
  const flightScope = options?.flightScope ?? options?.undoLedger ?? tool;
  const flightMap = flightScope && typeof flightScope === 'object' ? getInFlightExecutionMap(flightScope) : undefined;
  const jtiScope = options?.flightScope ?? options?.undoLedger ?? DEFAULT_CONSUMED_JTI_SCOPE;
  let distributedLockKey: string | undefined;
  let distributedLockToken: string | null = null;

  try {
    if (!tool || typeof tool !== 'object' || !tool.id) {
      throw new TaacError(
        TAAC_ERROR_CODES.ERR_TOOL_NOT_FOUND,
        'Invalid tool definition provided for execute',
        404
      );
    }

    // 1. RBAC check (auditors strictly forbidden from invoking mutating tools)
    checkRbac(context.callerRole, tool);
    assertToolReversibilityValid(tool);

    // 2. Inbound detokenization (resolves pii_ref handles in RAM before Zod validation)
    const inputSchema = (tool as any).inputSchema ?? tool.input;
    throwIfAborted(context.signal);
    if (activeVault.hasStore) {
      await activeVault.hydrateTokensFromValue(input, context.tenantId);
    }

    const detokenizedInput = detokenizeInbound(input, activeVault, inputSchema, context.tenantId);
    registerInboundPii(detokenizedInput, activeVault, inputSchema, context.tenantId);

    // 3. Input schema validation (Zod v4 or Standard Schema v1)
    let validatedInput = detokenizedInput;
    if (inputSchema) {
      try {
        validatedInput = await validateStandardOrZodSchema(inputSchema, detokenizedInput);
      } catch (err: any) {
        throw TaacError.inputValidationFailed(err.message ?? String(err), err);
      }
    }

    registerInboundPii(validatedInput, activeVault, inputSchema, context.tenantId);
    if (activeVault.hasStore) {
      await activeVault.flush();
    }

    const effectiveContext = buildEffectiveToolContext(tool, context, {
      ...options,
      piiVault: activeVault,
      recipient: effectiveRecipient,
      ...(obs
        ? {
            applyResolvedTrace: true,
            traceId: obs.traceId,
            traceparent: obs.traceparent,
          }
        : {}),
    });
    if (tool.mutates && resolveReversibility(tool) === 'needs_undo_handler') {
      throw TaacError.needsUndoHandler(tool.id);
    }
    const crypto = options?.crypto ?? DEFAULT_WEB_CRYPTO;
    const secret = resolveSystemSecret(options?.systemSecret, effectiveContext.systemSecret);
    const now = typeof effectiveContext.nowMs === 'function' ? effectiveContext.nowMs() : Date.now();
    const outputSchema = (tool as any).outputSchema ?? tool.output;

    // Resolve execution plane (Tri-Plane isolation)
    const resolvedPlane: 'plane-2' | 'plane-3' =
      tool.policy?.plane ?? (tool.policy?.minRole === 'user' ? 'plane-3' : 'plane-2');

    const inputHash = await computeInputHash(validatedInput, crypto);
    const flightKey = effectiveContext.idempotencyKey
      ? JSON.stringify([effectiveContext.tenantId, tool.id, effectiveContext.idempotencyKey])
      : undefined;

    // 4a. Check in-flight single-flight execution map BEFORE async ledger read
    if (flightKey !== undefined && flightMap) {
      const existingFlight = flightMap.get(flightKey);
      if (existingFlight) {
        if (existingFlight.inputHash !== inputHash) {
          throw new TaacError(
            TAAC_ERROR_CODES.ERR_IDEMPOTENCY_CONFLICT,
            `Idempotency key '${effectiveContext.idempotencyKey}' is currently in flight with a different input payload`,
            409
          );
        }
        const coalescedReceipt = await raceWithAbort(
          existingFlight.ledgerPromise,
          effectiveContext.signal
        );
        return await finishReplayReceipt(coalescedReceipt, outputSchema, resolvedPlane);
      }
    }

    // 4b. Idempotency deduplication check against persistent UndoLedger
    if (effectiveContext.idempotencyKey && options?.undoLedger) {
      const cachedReceipt = await options.undoLedger.findByIdempotencyKey(
        effectiveContext.tenantId,
        tool.id,
        effectiveContext.idempotencyKey
      );
      if (cachedReceipt) {
        if (cachedReceipt.inputHash && cachedReceipt.inputHash !== inputHash) {
          throw new TaacError(
            TAAC_ERROR_CODES.ERR_IDEMPOTENCY_CONFLICT,
            `Idempotency key '${effectiveContext.idempotencyKey}' was already committed with a different input payload`,
            409
          );
        }
        return await finishReplayReceipt(cachedReceipt, outputSchema, resolvedPlane);
      }
    }

    // 4c. Re-check in-flight map after async ledger query and register active single-flight entry
    if (flightKey !== undefined && flightMap) {
      const existingFlightAfter = flightMap.get(flightKey);
      if (existingFlightAfter) {
        if (existingFlightAfter.inputHash !== inputHash) {
          throw new TaacError(
            TAAC_ERROR_CODES.ERR_IDEMPOTENCY_CONFLICT,
            `Idempotency key '${effectiveContext.idempotencyKey}' is currently in flight with a different input payload`,
            409
          );
        }
        const coalescedReceipt = await raceWithAbort(
          existingFlightAfter.ledgerPromise,
          effectiveContext.signal
        );
        return await finishReplayReceipt(coalescedReceipt, outputSchema, resolvedPlane);
      }
    }

    let resolveFlight!: (receipt: ExecutionReceipt<TOutput>) => void;
    let rejectFlight!: (err: unknown) => void;
    if (flightKey !== undefined && flightMap) {
      const ledgerPromise = new Promise<ExecutionReceipt<TOutput>>((res, rej) => {
        resolveFlight = res;
        rejectFlight = rej;
      });
      void ledgerPromise.then(undefined, () => undefined);
      flightMap.set(flightKey, { inputHash, ledgerPromise });
      ownedFlightKey = flightKey;
    }

    try {
      // Optional distributed idempotency lock acquisition (when UndoLedger provides hooks)
      if (
        flightKey !== undefined &&
        typeof options?.undoLedger?.acquireIdempotencyLock === 'function'
      ) {
        distributedLockKey = flightKey;
        distributedLockToken = await options.undoLedger.acquireIdempotencyLock(
          distributedLockKey,
          options.idempotencyLockTtlMs ?? 30_000
        );
        if (distributedLockToken === null) {
          const raceReceipt = await options.undoLedger.findByIdempotencyKey(
            effectiveContext.tenantId,
            tool.id,
            effectiveContext.idempotencyKey
          );
          if (raceReceipt) {
            if (raceReceipt.inputHash && raceReceipt.inputHash !== inputHash) {
              throw new TaacError(
                TAAC_ERROR_CODES.ERR_IDEMPOTENCY_CONFLICT,
                `Idempotency key '${effectiveContext.idempotencyKey}' was already committed with a different input payload`,
                409
              );
            }
            const replayResult = await finishReplayReceipt(
              raceReceipt,
              outputSchema,
              resolvedPlane
            );
            resolveFlight?.(replayResult);
            return replayResult;
          }
          throw new TaacError(
            TAAC_ERROR_CODES.ERR_IDEMPOTENCY_CONFLICT,
            `Idempotency key '${effectiveContext.idempotencyKey}' is currently locked by another worker`,
            409
          );
        }
        const lockedCached = await options.undoLedger.findByIdempotencyKey(
          effectiveContext.tenantId,
          tool.id,
          effectiveContext.idempotencyKey
        );
        if (lockedCached) {
          if (lockedCached.inputHash && lockedCached.inputHash !== inputHash) {
            throw new TaacError(
              TAAC_ERROR_CODES.ERR_IDEMPOTENCY_CONFLICT,
              `Idempotency key '${effectiveContext.idempotencyKey}' was already committed with a different input payload`,
              409
            );
          }
          const replayResult = await finishReplayReceipt(
            lockedCached,
            outputSchema,
            resolvedPlane
          );
          resolveFlight?.(replayResult);
          return replayResult;
        }
      }

      // 5. dryRunApprovalToken verification, irreversibleReason escalation & step-up gate
      let verifiedJtiToConsume: { jti: string; expiresAtUnixMs: number } | undefined;
      let isIrreversibleEscalated = false;
      let irreversibleReason: string | undefined;
      let supervisorAttested = false;
      if (tool.mutates) {
        const explicitRequireDryRun = Boolean(
          (tool as any).requireDryRunBeforeExecute ??
            tool.policy?.requireDryRunBeforeExecute ??
            false
        );
        irreversibleReason = resolveIrreversibleReason(tool);
        isIrreversibleEscalated = Boolean(
          typeof tool.undo !== 'function' && irreversibleReason
        );
        const token = effectiveContext.dryRunApprovalToken ?? options?.dryRunApprovalToken;
        supervisorAttested = Boolean(
          effectiveContext.irreversibleConfirmed === true ||
            effectiveContext.attestedIrreversible === true ||
            options?.irreversibleConfirmed === true ||
            options?.attestedIrreversible === true
        );

        if (token !== undefined) {
          const currentStateHash = await effectiveContext.computeStateHash(validatedInput);
          if (
            options?.requireComputeStateHash === true &&
            (!currentStateHash || currentStateHash.trim().length === 0)
          ) {
            throw TaacError.dryRunStateDrift(
              `Tool '${tool.id}' requires a non-empty computeStateHash when requireComputeStateHash: true is enabled`
            );
          }
          const verifiedPayload = await verifyDryRunApprovalToken(
            token,
            {
              tenantId: effectiveContext.tenantId,
              callerId: effectiveContext.callerId,
              toolId: tool.id,
              inputHash,
              preconditionStateHash: currentStateHash,
              nowUnixMs: now,
            },
            secret,
            crypto,
            options?.previousSystemSecrets
          );
          if (
            options?.singleUseApprovalTokens !== false &&
            verifiedPayload.jti !== undefined
          ) {
            if (isJtiConsumed(jtiScope, verifiedPayload.jti, now)) {
              throw TaacError.tokenInvalid(
                'Dry-run approval token has already been used (replay rejected)'
              );
            }
            verifiedJtiToConsume = {
              jti: verifiedPayload.jti,
              expiresAtUnixMs: verifiedPayload.expiresAtUnixMs,
            };
          }
        } else if (explicitRequireDryRun) {
          throw new TaacError(
            TAAC_ERROR_CODES.ERR_DRYRUN_TOKEN_INVALID,
            `Tool '${tool.id}' requires dryRunApprovalToken before execution`,
            403
          );
        } else if (isIrreversibleEscalated && !supervisorAttested) {
          throw new TaacError(
            TAAC_ERROR_CODES.ERR_DRYRUN_TOKEN_INVALID,
            `Irreversible mutating tool '${tool.id}' (${irreversibleReason}) requires a valid dryRunApprovalToken or explicit supervisor attestation`,
            403
          );
        } else if (options?.requireComputeStateHash === true) {
          const currentStateHash = await effectiveContext.computeStateHash(validatedInput);
          if (!currentStateHash || currentStateHash.trim().length === 0) {
            throw TaacError.dryRunStateDrift(
              `Tool '${tool.id}' requires a non-empty computeStateHash when requireComputeStateHash: true is enabled`
            );
          }
        }
      }

      // Independent step-up verification check (enforced EVEN when dryRunApprovalToken is present, tool.undo is defined, or !tool.mutates)
      const stepUpRequired = await evaluateRequiresStepUp(tool, validatedInput, effectiveContext);
      if (stepUpRequired) {
        const stepUpReason = resolveStepUpReason(tool);
        const toolMinRole = tool.policy?.minRole ?? (tool as { requiredRole?: Role }).requiredRole;
        const stepUpFloor: Role = !tool.mutates
          ? toolMinRole === 'auditor'
            ? 'auditor'
            : toolMinRole === 'user'
              ? 'user'
              : 'team'
          : toolMinRole === 'user'
            ? 'user'
            : 'team';
        const callerRank =
          typeof effectiveContext.callerRole === 'string' &&
          Object.hasOwn(ROLE_RANKS, effectiveContext.callerRole)
            ? ROLE_RANKS[effectiveContext.callerRole]
            : 0;
        if (!(callerRank > 0 && callerRank >= ROLE_RANKS[stepUpFloor])) {
          throw TaacError.rbacDenied(
            stepUpFloor === 'auditor'
              ? `Step-up protected tool '${tool.id}' requires a valid role (callerRole: '${effectiveContext.callerRole}')`
              : stepUpFloor === 'user'
                ? `Step-up protected tool '${tool.id}' requires at least 'user' role (callerRole: '${effectiveContext.callerRole}')`
                : `Step-up protected tool '${tool.id}' requires at least 'team' or 'admin' role (callerRole: '${effectiveContext.callerRole}')`
          );
        }

        if (typeof options?.verifyStepUp === 'function') {
          try {
            const verified = await options.verifyStepUp({
              tool,
              input: validatedInput,
              context: effectiveContext,
            });
            if (verified === false) {
              throw TaacError.rbacDenied(
                `Step-up verification failed for tool '${tool.id}'${stepUpReason ? ` (${stepUpReason})` : ''}`
              );
            }
          } catch (err: unknown) {
            if (err instanceof TaacError) {
              throw err;
            }
            const msg = err instanceof Error ? err.message : String(err);
            throw TaacError.rbacDenied(
              `Step-up verification rejected for tool '${tool.id}': ${msg}`
            );
          }
        } else {
          const allowSupervisorFallback = tool.mutates && callerRank >= ROLE_RANKS.team;
          const stepUpAttested = Boolean(
            effectiveContext.stepUpConfirmed === true ||
              options?.stepUpConfirmed === true ||
              (allowSupervisorFallback && supervisorAttested)
          );
          if (!stepUpAttested) {
            throw TaacError.rbacDenied(
              `Tool '${tool.id}' requires step-up confirmation${stepUpReason ? ` (${stepUpReason})` : ''} before execution`
            );
          }
        }
      }

      if (tool.mutates) {
        const explicitIrreversibleDenied =
          effectiveContext.irreversibleConfirmed === false ||
          effectiveContext.attestedIrreversible === false ||
          options?.irreversibleConfirmed === false ||
          options?.attestedIrreversible === false;
        if (isIrreversibleEscalated && explicitIrreversibleDenied) {
          throw TaacError.forbidden(
            `Irreversible mutating tool '${tool.id}' (${irreversibleReason}) rejected because supervisor confirmation was explicitly denied`
          );
        }

        // Consume single-use approval JTI ONLY after verification, drift, RBAC, and step-up checks pass
        if (verifiedJtiToConsume !== undefined) {
          markJtiConsumed(
            jtiScope,
            verifiedJtiToConsume.jti,
            verifiedJtiToConsume.expiresAtUnixMs,
            now
          );
        }
      }

      // 6. Execute tool logic (cancellable via AbortSignal)
      const toolResult = await raceWithAbort(
        Promise.resolve(tool.execute(validatedInput, effectiveContext)),
        effectiveContext.signal
      );
      const rawOutput =
        toolResult && typeof toolResult === 'object' && 'data' in toolResult
          ? toolResult.data
          : toolResult;
      const undoPayload =
        toolResult && typeof toolResult === 'object' && 'undoPayload' in toolResult
          ? toolResult.undoPayload
          : undefined;

      // 7. Output schema validation BEFORE ledger persistence & outbound scrubbing
      let validatedOutput = rawOutput;
      if (outputSchema) {
        try {
          validatedOutput = await validateStandardOrZodSchema(outputSchema, rawOutput);
        } catch (err: any) {
          throw TaacError.inputValidationFailed(err.message ?? String(err), err);
        }
      }

      // 8. Compute output hash & scrub to zero-raw-PII canonical vault handles BEFORE recordUndo()
      const canonicalOutput = canonicalizeJson(validatedOutput) ?? 'null';
      const outputHash = await crypto.sha256(canonicalOutput);

      const rawLedgerScrubbedData = stripCallerCredentialsDeep(
        scrubForLedger(validatedOutput, activeVault, outputSchema, context.tenantId),
        activeCreds
      );
      const ledgerSafeData =
        options?.scrubUnannotatedOutputs === true
          ? scrubUnannotatedValueFreeText(
              rawLedgerScrubbedData,
              activeVault,
              'ai',
              context.tenantId
            )
          : rawLedgerScrubbedData;
      const rawLedgerScrubbedUndo =
        undoPayload !== undefined
          ? stripCallerCredentialsDeep(
              scrubForLedger(undoPayload, activeVault, undefined, context.tenantId),
              activeCreds
            )
          : undefined;
      const ledgerSafeUndoPayload =
        rawLedgerScrubbedUndo !== undefined && options?.scrubUnannotatedOutputs === true
          ? scrubUnannotatedValueFreeText(
              rawLedgerScrubbedUndo,
              activeVault,
              'ai',
              context.tenantId
            )
          : rawLedgerScrubbedUndo;

      const isUndoable = Boolean(
        tool.mutates && (undoPayload !== undefined || typeof tool.undo === 'function')
      );
      const safeTokenTenant = activeCreds
        ? scrubCredentialsFromString(context.tenantId, activeCreds)
        : context.tenantId;
      const undoToken = isUndoable
        ? `undo_${safeTokenTenant}_${tool.id}_${now.toString(36)}_${generateCsprngHex(12)}`
        : undefined;

      const rawLedgerSafeReceipt: ExecutionReceipt<TOutput> = {
        tenantId: context.tenantId,
        callerId: context.callerId,
        toolId: tool.id,
        idempotencyKey: context.idempotencyKey,
        inputHash,
        outputHash,
        data: ledgerSafeData as TOutput,
        executedAtUnixMs: now,
        ...(undoToken !== undefined ? { undoToken } : {}),
        piiScrubbed: true,
        plane: resolvedPlane,
      };
      const ledgerSafeReceipt: ExecutionReceipt<TOutput> = stripCallerCredentialsDeep(
        rawLedgerSafeReceipt,
        activeCreds
      );

      if (tool.mutates && options?.undoLedger && (isUndoable || Boolean(context.idempotencyKey))) {
        const recordKey =
          undoToken ??
          `idem_${safeTokenTenant}_${tool.id}_${now.toString(36)}_${generateCsprngHex(12)}`;
        const undoRecord: UndoRecord = {
          undoToken: recordKey,
          tenantId: context.tenantId,
          callerId: activeCreds
            ? scrubCredentialsFromString(context.callerId, activeCreds)
            : context.callerId,
          toolId: tool.id,
          executionId: recordKey,
          idempotencyKey: context.idempotencyKey,
          createdAtMs: now,
          expiresAtMs: now + (options?.ttlMs ?? 86_400_000),
          status: isUndoable ? 'ACTIVE' : 'EXPIRED',
          undoData: ledgerSafeUndoPayload,
          receiptData: ledgerSafeReceipt,
        };
        await options.undoLedger.recordUndo(undoRecord);
      }

      // 9. Project outbound representation for the active caller's recipient surface
      if (activeVault.hasStore && effectiveRecipient === 'human') {
        await activeVault.hydrateTokensFromValue(ledgerSafeData, context.tenantId);
      }
      const projectedCallerData =
        effectiveRecipient === 'human'
          ? projectOutboundForRecipient(
              ledgerSafeData,
              activeVault,
              'human',
              outputSchema,
              context.tenantId
            )
          : ledgerSafeData;
      const callerData = stripCallerCredentialsDeep(
        (options?.scrubUnannotatedOutputs === true
          ? scrubUnannotatedValueFreeText(
              projectedCallerData,
              activeVault,
              effectiveRecipient,
              context.tenantId
            )
          : projectedCallerData) as TOutput,
        activeCreds
      );

      if (activeVault.hasStore) {
        try {
          await activeVault.flush();
        } catch (flushErr: unknown) {
          const flushMsg = flushErr instanceof Error ? flushErr.message : String(flushErr);
          const safeFlushMsg = scrubCredentialsFromString(
            scrubFreeTextPii(flushMsg, activeVault, 'ai', context.tenantId),
            activeCreds
          );
          obs?.span?.setAttribute('piiVaultFlushError', safeFlushMsg);
          obs?.recorder?.recordCounter('taac.pii_vault.flush_error', 1, { toolId: tool.id });
        }
      }
      if (obs) {
        const recordedInLedger = Boolean(
          tool.mutates && options?.undoLedger && (isUndoable || Boolean(context.idempotencyKey))
        );
        const execUndoStatus: UndoRecordStatus | null = recordedInLedger
          ? isUndoable
            ? 'ACTIVE'
            : 'EXPIRED'
          : null;
        obs.finishOk({ undoStatus: execUndoStatus });
      }

      if (ownedFlightKey !== undefined) {
        resolveFlight(ledgerSafeReceipt);
      }

      return stripCallerCredentialsDeep(
        {
          ...ledgerSafeReceipt,
          data: callerData,
        },
        activeCreds
      );
    } catch (innerErr: unknown) {
      if (ownedFlightKey !== undefined) {
        rejectFlight(innerErr);
      }
      throw innerErr;
    }
  } catch (err: unknown) {
    const safeErr = scrubCredentialsFromError(
      scrubErrorForVault(err, activeVault, effectiveRecipient, context?.tenantId),
      activeCreds
    );
    if (activeVault.hasStore) {
      try {
        await activeVault.flush();
      } catch {
        // Ignore store flush error on error path
      }
    }
    if (obs) {
      const errMsg = safeErr instanceof Error ? safeErr.message : String(safeErr);
      const safeErrMsg = scrubCredentialsFromString(
        scrubFreeTextPii(errMsg, activeVault, 'ai', context?.tenantId),
        activeCreds
      );
      obs.finishError(safeErr, { undoStatus: null, safeErrorMessage: safeErrMsg });
    }
    throw safeErr;
  } finally {
    if (distributedLockToken !== null && distributedLockKey !== undefined) {
      await options?.undoLedger
        ?.releaseIdempotencyLock?.(distributedLockKey, distributedLockToken)
        .catch(() => undefined);
    }
    if (ownedFlightKey !== undefined && flightMap) {
      flightMap.delete(ownedFlightKey);
    }
  }
}

/**
 * Reverses a state mutation using the registered tool's undo handler:
 * 1. Retrieves UndoRecord from UndoLedger
 * 2. Atomic CAS transition to UNDONE (guards against double-undo 409 ERR_ALREADY_UNDONE)
 * 3. Invokes tool.undo(undoData, context)
 * 4. On compensation failure, transitions record to COMPENSATION_FAILED and throws 500
 */
export async function undoTool(undoToken: string, options: UndoOptions): Promise<void> {
  return undoToolInternal(undoToken, options, false);
}

async function undoToolInternal(
  undoToken: string,
  options: UndoOptions,
  allowGroupChildRetry: boolean
): Promise<void> {
  const isObserving = Boolean(options?.telemetry || options?.onExecutionEvent);
  const startMonotonicMs = isObserving ? captureMonotonicStart() : 0;

  if (!undoToken || typeof undoToken !== 'string') {
    const err = new TaacError(
      TAAC_ERROR_CODES.ERR_UNDO_TOKEN_NOT_FOUND,
      'Undo token must be a non-empty string',
      400
    );
    if (isObserving) {
      observeBlockedExecution(options, {
        phase: 'undo',
        toolId: 'unknown',
        context: options?.context,
        traceSources: [options, options?.context],
        error: err,
        undoStatus: null,
        startMonotonicMs,
      });
    }
    throw err;
  }

  if (!options?.undoLedger) {
    const err = new TaacError(
      TAAC_ERROR_CODES.ERR_UNDO_TOKEN_NOT_FOUND,
      'UndoLedger is required for undo operations',
      500
    );
    if (isObserving) {
      observeBlockedExecution(options, {
        phase: 'undo',
        toolId: 'unknown',
        context: options?.context,
        traceSources: [options, options?.context],
        error: err,
        undoStatus: null,
        startMonotonicMs,
      });
    }
    throw err;
  }

  // 1. Retrieve UndoRecord
  let record: UndoRecord | null | undefined;
  try {
    record = await options.undoLedger.getUndoRecord(undoToken);
  } catch (lookupErr: unknown) {
    const activeVault = options.piiVault ?? getModuleEphemeralPiiVault();
    const activeUndoCreds = resolveContextCredentials(options.context);
    const effectiveRecipient: RecipientSurface =
      options.recipient ?? options.context?.recipient ?? 'ai';
    const safeErr = scrubCredentialsFromError(
      scrubErrorForVault(lookupErr, activeVault, effectiveRecipient, options.context?.tenantId),
      activeUndoCreds
    );
    if (isObserving) {
      observeBlockedExecution(options, {
        phase: 'undo',
        toolId: 'unknown',
        context: options.context,
        traceSources: [options, options.context],
        error: safeErr,
        defaultStatusCode: 500,
        undoStatus: null,
        startMonotonicMs,
      });
    }
    throw safeErr;
  }

  const isGroupRecord = Boolean(
    record &&
      (record.toolId === TRANSACTION_GROUP_TOOL_ID || isTransactionGroupUndoPayload(record.undoData))
  );
  const phase: ExecutionEventPhase = isGroupRecord ? 'undo.group' : 'undo';
  const activeUndoCreds = resolveContextCredentials(options.context);
  const obs = isObserving
    ? startPhaseObservation({
        phase,
        toolId: isGroupRecord ? TRANSACTION_GROUP_TOOL_ID : (record?.toolId ?? 'unknown'),
        tenantId: options.context?.tenantId ?? record?.tenantId ?? '',
        role: options.context?.callerRole,
        telemetry: options.telemetry,
        onExecutionEvent: options.onExecutionEvent,
        traceSources: [options, options.context],
        vault: options.piiVault ?? getModuleEphemeralPiiVault(),
        creds: activeUndoCreds,
        startMonotonicMs,
        ...(isGroupRecord && record && isTransactionGroupUndoPayload(record.undoData)
          ? {
              transactionId: record.undoData.transactionId,
              stepCount: record.undoData.steps.length,
            }
          : {}),
      })
    : undefined;

  let currentUndoStatus: UndoRecordStatus | null = null;

  try {
    if (!record) {
      currentUndoStatus = null;
      throw new TaacError(
        TAAC_ERROR_CODES.ERR_UNDO_TOKEN_NOT_FOUND,
        `UndoRecord '${undoToken}' not found in ledger`,
        404
      );
    }

    // Cross-tenant & RBAC undo guards: fail closed BEFORE CAS so unauthorized callers never burn undoTokens
    if (options.context?.callerRole === 'auditor') {
      currentUndoStatus = record.status ?? null;
      throw TaacError.forbidden('Auditors are strictly read-only and cannot invoke undo mutations');
    }
    if (options.context !== undefined && 'tenantId' in options.context) {
      const ctxTenant = options.context.tenantId;
      if (typeof ctxTenant !== 'string' || ctxTenant.length === 0 || ctxTenant !== record.tenantId) {
        currentUndoStatus = record.status ?? null;
        throw TaacError.forbidden(
          `Cross-tenant undo forbidden: context tenant '${String(ctxTenant ?? '')}' does not match record tenant '${record.tenantId}'`
        );
      }
    }

    const now =
      typeof options.nowMs === 'number'
        ? options.nowMs
        : typeof (options.nowMs as unknown) === 'function'
          ? (options.nowMs as unknown as () => number)()
          : typeof options.context?.nowMs === 'function'
            ? options.context.nowMs()
            : Date.now();

    // Status checks before CAS
    if (record.status === 'UNDONE') {
      currentUndoStatus = 'UNDONE';
      throw TaacError.alreadyUndone(undoToken);
    }
    if (
      record.status === 'EXPIRED' ||
      (record.expiresAtMs !== undefined && now > record.expiresAtMs)
    ) {
      currentUndoStatus = 'EXPIRED';
      throw new TaacError(
        TAAC_ERROR_CODES.ERR_UNDO_EXPIRED,
        `UndoRecord '${undoToken}' has expired`,
        410
      );
    }

    if (record.status === 'COMPENSATION_FAILED' && !isGroupRecord && !allowGroupChildRetry) {
      const activeVault = options.piiVault ?? getModuleEphemeralPiiVault();
      const effectiveRecipient: RecipientSurface =
        options.recipient ?? options.context?.recipient ?? 'ai';
      currentUndoStatus = 'COMPENSATION_FAILED';
      throw scrubCredentialsFromError(
        scrubErrorForVault(
          new TaacError(
            TAAC_ERROR_CODES.ERR_COMPENSATION_FAILED,
            `Previous compensation attempt failed for undo record '${undoToken}': ${record.compensationFailureReason ?? 'Unknown error'}`,
            500
          ),
          activeVault,
          effectiveRecipient,
          record.tenantId
        ),
        activeUndoCreds
      );
    }

    // 1b. Composite Multi-Tool Transaction Group Undo (`grp_undo_...` -> LIFO N -> ... -> 1)
    if (isGroupRecord) {
      if (!isTransactionGroupUndoPayload(record.undoData)) {
        currentUndoStatus = record.status ?? null;
        throw TaacError.compensationFailed(
          undoToken,
          `Malformed transaction group payload on undo record '${undoToken}'`
        );
      }

      const groupSteps = record.undoData.steps;
      // Enforce tool existence & caller RBAC across ALL child step tools BEFORE CAS transition
      for (const step of groupSteps) {
        const childTool = lookupToolInCollection(step.toolId, options.tools);
        if (!childTool) {
          currentUndoStatus = record.status ?? null;
          throw TaacError.toolNotFound(step.toolId);
        }
        if (options.context?.callerRole !== undefined) {
          currentUndoStatus = record.status ?? null;
          checkRbac(options.context.callerRole, childTool);
        }
      }

      const useTwoPhaseUndo =
        typeof options.undoLedger.markUndoPending === 'function' &&
        typeof options.undoLedger.finalizeUndone === 'function';

      const transitionedGroup = useTwoPhaseUndo
        ? await options.undoLedger.markUndoPending!(undoToken, { allowCompensationRetry: true })
        : record.status === 'COMPENSATION_FAILED'
          ? true
          : await options.undoLedger.markUndone(undoToken, now);

      if (!transitionedGroup) {
        const current = await options.undoLedger.getUndoRecord(undoToken);
        if (current?.status === 'UNDONE') {
          currentUndoStatus = 'UNDONE';
          throw TaacError.alreadyUndone(undoToken);
        }
        if (
          current?.status === 'EXPIRED' ||
          (current?.expiresAtMs !== undefined && now > current.expiresAtMs)
        ) {
          currentUndoStatus = 'EXPIRED';
          throw new TaacError(
            TAAC_ERROR_CODES.ERR_UNDO_EXPIRED,
            `UndoRecord '${undoToken}' has expired`,
            410
          );
        }
        currentUndoStatus = current?.status ?? null;
        throw new TaacError(
          TAAC_ERROR_CODES.ERR_ALREADY_UNDONE,
          `Cannot transition group undo record '${undoToken}' from status '${current?.status}'`,
          409
        );
      }

      const activeVault = options.piiVault ?? getModuleEphemeralPiiVault();
      const effectiveRecipient: RecipientSurface =
        options.recipient ?? options.context?.recipient ?? 'ai';
      const childUndoOptions: UndoOptions = obs
        ? {
            ...options,
            traceId: obs.traceId,
            ...(obs.traceparent !== undefined ? { traceparent: obs.traceparent } : {}),
          }
        : options;

      const compensatedUndoTokens: string[] = [];
      let currentStepIndex = groupSteps.length - 1;
      let failedStepToolId: string | undefined;

      try {
        // Reverse LIFO compensation: step N -> ... -> step 1 (skipping already-UNDONE steps for recovery)
        for (let i = groupSteps.length - 1; i >= 0; i--) {
          currentStepIndex = i;
          const step = groupSteps[i]!;
          if (!step.undoToken) continue;
          const childRecord = await options.undoLedger.getUndoRecord(step.undoToken);
          if (!childRecord) {
            failedStepToolId = step.toolId;
            throw new Error(`Child undo record '${step.undoToken}' not found for step '${step.toolId}'`);
          }
          if (childRecord.status === 'UNDONE') {
            compensatedUndoTokens.push(step.undoToken);
            continue;
          }
          failedStepToolId = step.toolId;
          await undoToolInternal(step.undoToken, childUndoOptions, true);
          compensatedUndoTokens.push(step.undoToken);
        }
        if (useTwoPhaseUndo) {
          await options.undoLedger.finalizeUndone!(undoToken, now);
        } else if (record.status === 'COMPENSATION_FAILED') {
          await options.undoLedger.markUndone(undoToken, now);
        }
        obs?.finishOk({ undoStatus: 'UNDONE' });
        return;
      } catch (err: unknown) {
        const uncompensatedUndoTokens: string[] = [];
        for (let j = currentStepIndex; j >= 0; j--) {
          const remStep = groupSteps[j]!;
          if (!remStep.undoToken) continue;
          const remRec = await options.undoLedger.getUndoRecord(remStep.undoToken).catch(() => null);
          if (!remRec || remRec.status !== 'UNDONE') {
            uncompensatedUndoTokens.push(remStep.undoToken);
          }
        }
        const ledgerErr = scrubCredentialsFromError(
          scrubErrorForVault(err, activeVault, 'ai', record.tenantId),
          activeUndoCreds
        );
        const ledgerReason = ledgerErr instanceof Error ? ledgerErr.message : String(ledgerErr);
        await options.undoLedger.markCompensationFailed(undoToken, ledgerReason);

        const callerErr =
          effectiveRecipient === 'ai'
            ? ledgerErr
            : scrubCredentialsFromError(
                scrubErrorForVault(err, activeVault, effectiveRecipient, record.tenantId),
                activeUndoCreds
              );
        if (activeVault.hasStore) {
          try {
            await activeVault.flush();
          } catch {
            // Ignore store flush error on error path
          }
        }
        const callerReason = callerErr instanceof Error ? callerErr.message : String(callerErr);
        const compErr = TaacError.compensationFailed(undoToken, callerReason, {
          transactionId: record.undoData.transactionId,
          ...(failedStepToolId !== undefined ? { failedToolId: failedStepToolId } : {}),
          compensatedUndoTokens,
          uncompensatedUndoTokens,
          cause: callerErr,
        });
        currentUndoStatus = 'COMPENSATION_FAILED';
        if (obs) {
          const safeReason = scrubCredentialsFromString(
            scrubFreeTextPii(callerReason, activeVault, 'ai', record.tenantId),
            activeUndoCreds
          );
          obs.finishError(compErr, {
            undoStatus: 'COMPENSATION_FAILED',
            safeErrorMessage: safeReason,
          });
        }
        throw compErr;
      }
    }

    // 2. Locate tool definition & enforce caller RBAC BEFORE CAS transition or hydration
    const tool = lookupToolInCollection(record.toolId, options.tools);
    if (!tool) {
      currentUndoStatus = record.status ?? null;
      throw TaacError.toolNotFound(record.toolId);
    }

    if (options.context?.callerRole !== undefined) {
      currentUndoStatus = record.status ?? null;
      checkRbac(options.context.callerRole, tool);
    }

    // 3. Hydrate and restore undo payload tokens BEFORE mutating ledger state
    const activeVault = options.piiVault ?? getModuleEphemeralPiiVault();
    let restoredUndoData: unknown = record.undoData;
    if (typeof tool.undo === 'function') {
      currentUndoStatus = record.status ?? null;
      if (activeVault.hasStore) {
        await activeVault.hydrateTokensFromValue(record.undoData, record.tenantId);
      }
      restoredUndoData = restoreTokensInRam(record.undoData, activeVault, record.tenantId, {
        strict: true,
      });
    }

    // 4. Atomic CAS transition (`ACTIVE` -> `UNDO_PENDING` when supported, else `UNDONE`)
    const useTwoPhaseSingleUndo =
      typeof tool.undo === 'function' &&
      typeof options.undoLedger.markUndoPending === 'function' &&
      typeof options.undoLedger.finalizeUndone === 'function';

    const transitioned = useTwoPhaseSingleUndo
      ? await options.undoLedger.markUndoPending!(undoToken, {
          allowCompensationRetry: allowGroupChildRetry,
        })
      : await options.undoLedger.markUndone(undoToken, now);

    if (!transitioned) {
      const current = await options.undoLedger.getUndoRecord(undoToken);
      if (current?.status === 'UNDONE') {
        currentUndoStatus = 'UNDONE';
        throw TaacError.alreadyUndone(undoToken);
      }
      if (
        current?.status === 'EXPIRED' ||
        (current?.expiresAtMs !== undefined && now > current.expiresAtMs)
      ) {
        currentUndoStatus = 'EXPIRED';
        throw new TaacError(
          TAAC_ERROR_CODES.ERR_UNDO_EXPIRED,
          `UndoRecord '${undoToken}' has expired`,
          410
        );
      }
      currentUndoStatus = current?.status ?? null;
      throw new TaacError(
        TAAC_ERROR_CODES.ERR_ALREADY_UNDONE,
        `Cannot transition undo record '${undoToken}' from status '${current?.status}'`,
        409
      );
    }

    if (typeof tool.undo !== 'function') {
      obs?.finishOk({ undoStatus: 'UNDONE' });
      return;
    }

    const mergedUndoPorts = stripCredentialsFromMergedPorts(
      mergePortObjects(options.ports, tool.ports, options.context?.ports)
    );
    const effectiveRecipient: RecipientSurface =
      options.recipient ?? options.context?.recipient ?? 'ai';

    const context: ToolContext = attachNonEnumerableCredentials(
      {
        tenantId: record.tenantId,
        callerId: record.callerId,
        callerRole: options.context?.callerRole ?? 'admin',
        recipient: effectiveRecipient,
        idempotencyKey: record.idempotencyKey ?? '',
        ...(obs ? { traceId: obs.traceId } : {}),
        ...(obs?.traceparent !== undefined ? { traceparent: obs.traceparent } : {}),
        ports: mergedUndoPorts,
        computeStateHash:
          options.context?.computeStateHash ??
          options.computeStateHash ??
          (typeof mergedUndoPorts.computeStateHash === 'function'
            ? mergedUndoPorts.computeStateHash
            : async () => ''),
        nowIso: options.context?.nowIso ?? (() => new Date().toISOString()),
        nowMs: options.context?.nowMs ?? (() => Date.now()),
      },
      activeUndoCreds
    );

    try {
      await tool.undo(restoredUndoData, context);
      if (useTwoPhaseSingleUndo) {
        await options.undoLedger.finalizeUndone!(undoToken, now);
      }
      obs?.finishOk({ undoStatus: 'UNDONE' });
    } catch (err: any) {
      const ledgerErr = scrubCredentialsFromError(
        scrubErrorForVault(err, activeVault, 'ai', record.tenantId),
        activeUndoCreds
      );
      const ledgerReason = ledgerErr instanceof Error ? ledgerErr.message : String(ledgerErr);
      await options.undoLedger.markCompensationFailed(undoToken, ledgerReason);

      const callerErr =
        effectiveRecipient === 'ai'
          ? ledgerErr
          : scrubCredentialsFromError(
              scrubErrorForVault(err, activeVault, effectiveRecipient, record.tenantId),
              activeUndoCreds
            );
      if (activeVault.hasStore) {
        try {
          await activeVault.flush();
        } catch {
          // Ignore store flush error on error path
        }
      }
      const callerReason = callerErr instanceof Error ? callerErr.message : String(callerErr);
      const compErr = TaacError.compensationFailed(undoToken, callerReason, callerErr);
      currentUndoStatus = 'COMPENSATION_FAILED';
      if (obs) {
        const safeReason = scrubCredentialsFromString(
          scrubFreeTextPii(callerReason, activeVault, 'ai', record.tenantId),
          activeUndoCreds
        );
        obs.finishError(compErr, {
          undoStatus: 'COMPENSATION_FAILED',
          safeErrorMessage: safeReason,
        });
      }
      throw compErr;
    }
  } catch (err: unknown) {
    obs?.finishError(err, { undoStatus: currentUndoStatus });
    throw err;
  }
}

/**
 * Runtime coordinator providing a unified, zero-runtime-byte typed facade over registry,
 * execution pipeline, and multi-tool TransactionScope sagas.
 */
export interface RuntimeOptions<TTools = any> {
  registry?: ToolRegistry<TTools> | undefined;
  undoLedger?: UndoLedger | undefined;
  piiVault?: PiiSessionVault | undefined;
  systemSecret?: string | Uint8Array | undefined;
  previousSystemSecrets?: readonly (string | Uint8Array)[] | undefined;
  crypto?: CryptoProvider | undefined;
  recipient?: RecipientSurface | undefined;
  ports?: Record<string, any> | undefined;
  computeStateHash?: ((input: any) => Promise<string>) | undefined;
  requireComputeStateHash?: boolean | undefined;
  /** Enforces single-use JTI replay protection on dryRunApprovalToken (default: true) */
  singleUseApprovalTokens?: boolean | undefined;
  /** Scrubs unannotated free-text string outputs through Saudi PDPL Article 29 patterns (default: false) */
  scrubUnannotatedOutputs?: boolean | undefined;
  telemetry?: TelemetryPort | undefined;
  onExecutionEvent?: ExecutionEventHandler | undefined;
  verifyStepUp?:
    | ((params: {
        tool: ToolDefinition;
        input: any;
        context: ExtendedToolContext;
      }) => void | boolean | Promise<void | boolean>)
    | undefined;
}

/** Stateful J-TaaC execution runtime coordinating registry lookup, PII vault, undo ledger, and sagas. */
export class Runtime<TTools = any> {
  declare readonly __toolMap?: InferToolMap<TTools>;
  readonly registry: ToolRegistry<TTools> | undefined;
  readonly undoLedger: UndoLedger | undefined;
  readonly piiVault: PiiSessionVault;
  readonly systemSecret: string | Uint8Array;
  readonly previousSystemSecrets: readonly (string | Uint8Array)[] | undefined;
  readonly crypto: CryptoProvider;
  readonly recipient: RecipientSurface;
  readonly ports: Record<string, any> | undefined;
  readonly computeStateHash: ((input: any) => Promise<string>) | undefined;
  readonly requireComputeStateHash: boolean | undefined;
  readonly singleUseApprovalTokens: boolean | undefined;
  readonly scrubUnannotatedOutputs: boolean | undefined;
  readonly telemetry: TelemetryPort | undefined;
  readonly onExecutionEvent: ExecutionEventHandler | undefined;
  readonly verifyStepUp:
    | ((params: {
        tool: ToolDefinition;
        input: any;
        context: ExtendedToolContext;
      }) => void | boolean | Promise<void | boolean>)
    | undefined;
  private readonly explicitRecipient: RecipientSurface | undefined;

  constructor(options?: RuntimeOptions<TTools>) {
    this.registry = options?.registry;
    this.undoLedger = options?.undoLedger;
    this.piiVault = options?.piiVault ?? new PiiSessionVault();
    this.systemSecret =
      options?.systemSecret !== undefined
        ? validateExplicitSecret(options.systemSecret)
        : generateCsprngHex(32);
    if (options?.previousSystemSecrets !== undefined) {
      this.previousSystemSecrets = Object.freeze(
        options.previousSystemSecrets.map((s) => validateExplicitSecret(s))
      );
    }
    this.crypto = options?.crypto ?? DEFAULT_WEB_CRYPTO;
    this.explicitRecipient = options?.recipient;
    this.recipient = options?.recipient ?? 'ai';
    this.ports = options?.ports;
    this.computeStateHash = options?.computeStateHash;
    this.requireComputeStateHash = options?.requireComputeStateHash;
    this.singleUseApprovalTokens = options?.singleUseApprovalTokens;
    this.scrubUnannotatedOutputs = options?.scrubUnannotatedOutputs;
    this.telemetry = options?.telemetry;
    this.onExecutionEvent = options?.onExecutionEvent;
    this.verifyStepUp = options?.verifyStepUp;
  }

  execute<K extends ToolIds<TTools>>(
    toolId: K,
    context: ExtendedToolContext,
    input: ToolInputById<TTools, K>,
    overrideOptions?: ExecutionOptions
  ): Promise<ExecutionReceipt<ToolOutputById<TTools, K>>>;
  execute<TOutput, K extends ToolIds<TTools> = ToolIds<TTools>>(
    toolId: K,
    context: ExtendedToolContext,
    input: ToolInputById<TTools, K>,
    overrideOptions?: ExecutionOptions
  ): Promise<ExecutionReceipt<TOutput>>;
  execute<TOutput = unknown>(
    toolOrId: string extends ToolIds<TTools> ? string | ToolDefinition : ToolDefinition,
    context: ExtendedToolContext,
    input: unknown,
    overrideOptions?: ExecutionOptions
  ): Promise<ExecutionReceipt<TOutput>>;
  async execute<TOutput = unknown>(
    toolOrId: string | ToolDefinition,
    context: ExtendedToolContext,
    input: unknown,
    overrideOptions?: ExecutionOptions
  ): Promise<ExecutionReceipt<TOutput>> {
    const tool = typeof toolOrId === 'string' ? this.registry?.getTool(toolOrId) : toolOrId;
    if (!tool) {
      const missingId = typeof toolOrId === 'string' ? toolOrId : 'unknown';
      const err = TaacError.toolNotFound(missingId);
      observeBlockedExecution(
        {
          telemetry: overrideOptions?.telemetry ?? this.telemetry,
          onExecutionEvent: overrideOptions?.onExecutionEvent ?? this.onExecutionEvent,
          piiVault: overrideOptions?.piiVault ?? this.piiVault,
        },
        {
          phase: 'execute',
          toolId: missingId,
          context,
          traceSources: [overrideOptions, context],
          error: err,
          undoStatus: null,
        }
      );
      throw err;
    }
    const resolvedRecipient =
      overrideOptions?.recipient ??
      context.recipient ??
      this.explicitRecipient ??
      'ai';
    return executeTool<TOutput>(tool, context, input, {
      undoLedger: this.undoLedger,
      piiVault: this.piiVault,
      systemSecret: this.systemSecret,
      ...(this.previousSystemSecrets !== undefined
        ? { previousSystemSecrets: this.previousSystemSecrets }
        : {}),
      crypto: this.crypto,
      ports: this.ports,
      computeStateHash: this.computeStateHash,
      ...(this.requireComputeStateHash !== undefined
        ? { requireComputeStateHash: this.requireComputeStateHash }
        : {}),
      ...(this.singleUseApprovalTokens !== undefined
        ? { singleUseApprovalTokens: this.singleUseApprovalTokens }
        : {}),
      ...(this.scrubUnannotatedOutputs !== undefined
        ? { scrubUnannotatedOutputs: this.scrubUnannotatedOutputs }
        : {}),
      verifyStepUp: this.verifyStepUp,
      telemetry: this.telemetry,
      onExecutionEvent: this.onExecutionEvent,
      flightScope: this,
      ...overrideOptions,
      recipient: resolvedRecipient,
    });
  }

  dryRun<K extends ToolIds<TTools>>(
    toolId: K,
    context: ExtendedToolContext,
    input: ToolInputById<TTools, K>,
    overrideOptions?: DryRunOptions
  ): Promise<DryRunReceipt>;
  dryRun(
    toolOrId: string extends ToolIds<TTools> ? string | ToolDefinition : ToolDefinition,
    context: ExtendedToolContext,
    input: unknown,
    overrideOptions?: DryRunOptions
  ): Promise<DryRunReceipt>;
  async dryRun(
    toolOrId: string | ToolDefinition,
    context: ExtendedToolContext,
    input: unknown,
    overrideOptions?: DryRunOptions
  ): Promise<DryRunReceipt> {
    const tool = typeof toolOrId === 'string' ? this.registry?.getTool(toolOrId) : toolOrId;
    if (!tool) {
      const missingId = typeof toolOrId === 'string' ? toolOrId : 'unknown';
      const err = TaacError.toolNotFound(missingId);
      observeBlockedExecution(
        {
          telemetry: overrideOptions?.telemetry ?? this.telemetry,
          onExecutionEvent: overrideOptions?.onExecutionEvent ?? this.onExecutionEvent,
          piiVault: overrideOptions?.piiVault ?? this.piiVault,
        },
        {
          phase: 'dryRun',
          toolId: missingId,
          context,
          traceSources: [overrideOptions, context],
          error: err,
          undoStatus: null,
        }
      );
      throw err;
    }
    const resolvedRecipient =
      overrideOptions?.recipient ??
      context.recipient ??
      this.explicitRecipient ??
      'ai';
    return dryRunTool(tool, context, input, {
      piiVault: this.piiVault,
      systemSecret: this.systemSecret,
      crypto: this.crypto,
      ports: this.ports,
      computeStateHash: this.computeStateHash,
      ...(this.requireComputeStateHash !== undefined
        ? { requireComputeStateHash: this.requireComputeStateHash }
        : {}),
      telemetry: this.telemetry,
      onExecutionEvent: this.onExecutionEvent,
      ...overrideOptions,
      recipient: resolvedRecipient,
    });
  }

  async undo(
    undoToken: string,
    overrideOptions?: Partial<UndoOptions> | Partial<ExtendedToolContext>
  ): Promise<void> {
    const isDirectContext =
      overrideOptions !== undefined &&
      overrideOptions !== null &&
      !('context' in overrideOptions) &&
      !('undoLedger' in overrideOptions) &&
      ('callerRole' in overrideOptions ||
        'tenantId' in overrideOptions ||
        'callerId' in overrideOptions);
    const normalizedOptions: Partial<UndoOptions> | undefined = isDirectContext
      ? { context: overrideOptions as Partial<ExtendedToolContext> }
      : (overrideOptions as Partial<UndoOptions> | undefined);

    if (!this.undoLedger && !normalizedOptions?.undoLedger) {
      const err = new TaacError(
        TAAC_ERROR_CODES.ERR_UNDO_TOKEN_NOT_FOUND,
        'No UndoLedger configured',
        500
      );
      observeBlockedExecution(
        {
          telemetry: normalizedOptions?.telemetry ?? this.telemetry,
          onExecutionEvent: normalizedOptions?.onExecutionEvent ?? this.onExecutionEvent,
          piiVault: normalizedOptions?.piiVault ?? this.piiVault,
        },
        {
          phase: 'undo',
          toolId: 'unknown',
          context: normalizedOptions?.context,
          traceSources: [normalizedOptions, normalizedOptions?.context],
          error: err,
          undoStatus: null,
        }
      );
      throw err;
    }
    const resolvedRecipient =
      normalizedOptions?.recipient ??
      normalizedOptions?.context?.recipient ??
      this.explicitRecipient;
    return undoTool(undoToken, {
      undoLedger: (normalizedOptions?.undoLedger ?? this.undoLedger)!,
      piiVault: this.piiVault,
      tools: this.registry,
      ports: this.ports,
      computeStateHash: this.computeStateHash,
      telemetry: this.telemetry,
      onExecutionEvent: this.onExecutionEvent,
      ...normalizedOptions,
      ...(resolvedRecipient !== undefined ? { recipient: resolvedRecipient } : {}),
    });
  }

  /**
   * Opens an explicit multi-tool `TransactionScope<TTools>` for manual `dryRun`, `execute`,
   * `commit`, or `rollback` lifecycle control.
   */
  createTransaction(
    context: ExtendedToolContext,
    options?: TransactionOptions
  ): TransactionScope<TTools> {
    const resolvedRecipient =
      options?.recipient ?? context.recipient ?? this.explicitRecipient ?? 'ai';
    return new TransactionScope<TTools>(this, context, {
      telemetry: this.telemetry,
      onExecutionEvent: this.onExecutionEvent,
      ...options,
      recipient: resolvedRecipient,
    });
  }

  /**
   * Executes a multi-tool saga inside a managed `TransactionScope<TTools>`:
   * commits and emits `groupUndoToken` on success, or automatically rolls back all
   * committed steps in `LIFO` reverse order (`N -> ... -> 1`) on mid-chain failure.
   */
  async withTransaction<TResult = unknown>(
    context: ExtendedToolContext,
    fn: (tx: TransactionScope<TTools>) => Promise<TResult>,
    options?: TransactionOptions
  ): Promise<TransactionCommitReceipt<TResult>> {
    const resolvedRecipient =
      options?.recipient ?? context.recipient ?? this.explicitRecipient ?? 'ai';
    return executeWithTransaction<TTools, TResult>(this, context, fn, {
      telemetry: this.telemetry,
      onExecutionEvent: this.onExecutionEvent,
      ...options,
      recipient: resolvedRecipient,
    });
  }

  /**
   * Executes an ordered array of batch steps inside a composite `TransactionScope<TTools>`.
   */
  async executeTransaction(
    context: ExtendedToolContext,
    steps: readonly TypedTransactionBatchStep<TTools>[],
    options?: TransactionOptions
  ): Promise<TransactionCommitReceipt<readonly ExecutionReceipt<any>[]>> {
    const rawSteps = steps as readonly TransactionBatchStep[];
    if (!Array.isArray(rawSteps) || rawSteps.length === 0) {
      const err = TaacError.inputValidationFailed(
        'Transaction steps must be a non-empty array of { toolId, input }'
      );
      observeBlockedExecution(
        {
          telemetry: options?.telemetry ?? this.telemetry,
          onExecutionEvent: options?.onExecutionEvent ?? this.onExecutionEvent,
          piiVault: options?.piiVault ?? this.piiVault,
        },
        {
          phase: 'transaction',
          toolId: TRANSACTION_GROUP_TOOL_ID,
          context,
          traceSources: [options, context],
          error: err,
          undoStatus: null,
          stepCount: 0,
        }
      );
      throw err;
    }
    return this.withTransaction(
      context,
      async (tx) => {
        const receipts: ExecutionReceipt<any>[] = [];
        for (const step of rawSteps) {
          if (!step || typeof step.toolId !== 'string' || !step.toolId.trim()) {
            throw TaacError.inputValidationFailed('Each transaction step requires a non-empty toolId');
          }
          const r = await (tx as TransactionScope<any>).execute(step.toolId, step.input ?? {}, {
            ...(step.dryRunApprovalToken !== undefined
              ? { dryRunApprovalToken: step.dryRunApprovalToken }
              : {}),
          });
          receipts.push(r);
        }
        return receipts as readonly ExecutionReceipt<any>[];
      },
      options
    );
  }
}

/** Creates a typed `Runtime<TTools>` instance wired to an optional `ToolRegistry`, `UndoLedger`, and `PiiSessionVault`. */
export function createRuntime<TTools>(
  options: RuntimeOptions<TTools> & { registry: ToolRegistry<TTools> }
): Runtime<TTools>;
export function createRuntime<TTools = any>(
  options?: RuntimeOptions<TTools>
): Runtime<TTools>;
export function createRuntime<TTools = any>(
  options?: RuntimeOptions<TTools>
): Runtime<TTools> {
  return new Runtime<TTools>(options);
}
