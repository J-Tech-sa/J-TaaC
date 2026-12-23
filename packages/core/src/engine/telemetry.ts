// SPDX-License-Identifier: Apache-2.0
/**
 * J-TaaC Isomorphic Observability & W3C Trace Context Utilities
 *
 * Zero node:* imports, zero OpenTelemetry SDK dependencies, zero external deps.
 * Built directly on top of `TelemetryPort` with Saudi PDPL Article 29 scrubbing
 * and strict O(1) ReDoS-safe W3C `traceparent` parsing.
 */

import { generateCsprngHex } from '../crypto/web.ts';
import {
  isCallerCredentialsPort,
  scrubCredentialsFromString,
  type CallerCredentialsPort,
} from '../policy/credentials.ts';
import { PiiSessionVault, scrubFreeTextPii } from '../policy/pdpl.ts';
import {
  ROLE_RANKS,
  type ExecutionEvent,
  type ExecutionEventHandler,
  type ExecutionEventPhase,
  type ParsedTraceparent,
  type Role,
  type TelemetryPort,
  type ToolContext,
  type UndoRecordStatus,
} from '../types.ts';

const ZERO_TRACE_ID = '0'.repeat(32);
const ZERO_PARENT_ID = '0'.repeat(16);
const MAX_TRACEPARENT_LENGTH = 256;
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;

let telemetryFallbackVault: PiiSessionVault | undefined;

function getTelemetryFallbackVault(): PiiSessionVault {
  if (telemetryFallbackVault === undefined) {
    telemetryFallbackVault = new PiiSessionVault();
  }
  return telemetryFallbackVault;
}

function isLowerHex(value: string): boolean {
  if (value.length === 0) {
    return false;
  }
  for (let i = 0; i < value.length; i++) {
    const c = value.charCodeAt(i);
    if (!((c >= 0x30 && c <= 0x39) || (c >= 0x61 && c <= 0x66))) {
      return false;
    }
  }
  return true;
}

/** Input carrier providing optional W3C `traceparent` and/or explicit `traceId`. */
export interface TraceContextSource {
  readonly traceparent?: string | undefined;
  readonly traceId?: string | undefined;
}

/** Validated trace correlation fields resolved from inbound sources or CSPRNG. */
export interface ResolvedTraceContext {
  readonly traceId: string;
  readonly parentSpanId?: string | undefined;
  readonly traceparent?: string | undefined;
}

/** Validates that a value is a non-zero 32-character lowercase hexadecimal W3C trace ID. */
export function isValidTraceId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length === 32 &&
    value !== ZERO_TRACE_ID &&
    isLowerHex(value)
  );
}

/** Generates a non-zero 32-character lowercase hexadecimal trace ID backed by Web Crypto CSPRNG. */
export function generateTraceId(): string {
  for (let attempt = 0; attempt < 8; attempt++) {
    const candidate = generateCsprngHex(16);
    if (candidate !== ZERO_TRACE_ID) {
      return candidate;
    }
  }
  throw new Error('CSPRNG produced all-zero trace identifier');
}

/**
 * Strictly parses a W3C Trace Context `traceparent` header in O(1) time without backtracking regexes.
 * Returns a frozen `ParsedTraceparent` when valid, or `undefined` silently on malformed inputs.
 */
export function parseTraceparent(raw: unknown): ParsedTraceparent | undefined {
  if (typeof raw !== 'string') {
    return undefined;
  }
  if (raw.length === 0 || raw.length > MAX_TRACEPARENT_LENGTH) {
    return undefined;
  }
  if (CONTROL_CHAR_RE.test(raw)) {
    return undefined;
  }
  const trimmed = raw.trim();
  if (trimmed.length < 55) {
    return undefined;
  }
  if (
    trimmed.charCodeAt(2) !== 0x2d ||
    trimmed.charCodeAt(35) !== 0x2d ||
    trimmed.charCodeAt(52) !== 0x2d
  ) {
    return undefined;
  }

  const version = trimmed.slice(0, 2);
  const traceId = trimmed.slice(3, 35);
  const parentId = trimmed.slice(36, 52);
  const traceFlags = trimmed.slice(53, 55);

  if (!isLowerHex(version) || version === 'ff') {
    return undefined;
  }
  if (!isLowerHex(traceId) || traceId === ZERO_TRACE_ID) {
    return undefined;
  }
  if (!isLowerHex(parentId) || parentId === ZERO_PARENT_ID) {
    return undefined;
  }
  if (!isLowerHex(traceFlags)) {
    return undefined;
  }

  if (version === '00') {
    if (trimmed.length !== 55) {
      return undefined;
    }
  } else if (trimmed.length > 55) {
    if (trimmed.charCodeAt(55) !== 0x2d || trimmed.length <= 56) {
      return undefined;
    }
  }

  return Object.freeze({
    version,
    traceId,
    parentId,
    traceFlags,
    sampled: (Number.parseInt(traceFlags, 16) & 1) === 1,
  });
}

/**
 * Resolves trace correlation fields from prioritized sources:
 * valid `src.traceparent` -> valid `src.traceId` -> valid `fallbackTraceId` -> fresh `generateTraceId()`.
 */
export function resolveTraceContext(
  sources: readonly (TraceContextSource | undefined)[],
  fallbackTraceId?: string | undefined
): ResolvedTraceContext {
  for (const src of sources) {
    if (!src) continue;
    const parsed = parseTraceparent(src.traceparent);
    if (parsed) {
      return {
        traceId: parsed.traceId,
        parentSpanId: parsed.parentId,
        traceparent: (src.traceparent as string).trim(),
      };
    }
    if (isValidTraceId(src.traceId)) {
      return { traceId: src.traceId };
    }
  }
  if (isValidTraceId(fallbackTraceId)) {
    return { traceId: fallbackTraceId };
  }
  return { traceId: generateTraceId() };
}

/** Fail-safe wrapped `TelemetrySpan` whose methods swallow telemetry sink errors and async rejections. */
export interface SafeTelemetrySpan {
  setAttribute(key: string, value: string | number | boolean): void;
  setAttributes(attributes: Record<string, string | number | boolean>): void;
  setStatus(status: { code: number; message?: string | undefined }): void;
  recordException(exception: Error | string): void;
  end(): void;
}

/** Fail-safe wrapper around `TelemetryPort` isolating tool execution from telemetry sink failures. */
export interface SafeTelemetryRecorder {
  startSpan(
    name: string,
    options?: { readonly attributes?: Record<string, string | number | boolean> | undefined }
  ): SafeTelemetrySpan | undefined;
  recordCounter(
    name: string,
    value: number,
    attributes?: Record<string, string | number | boolean>
  ): void;
  recordHistogram(
    name: string,
    value: number,
    attributes?: Record<string, string | number | boolean>
  ): void;
}

/** Attaches a no-op rejection handler when a telemetry hook returns a Promise/thenable. */
export function swallowAsyncTelemetry(result: unknown): void {
  if (result !== null && (typeof result === 'object' || typeof result === 'function')) {
    const maybeThen = (result as { then?: unknown }).then;
    if (typeof maybeThen === 'function') {
      try {
        (maybeThen as Function).call(result, undefined, () => undefined);
      } catch {
        // Ignore synchronous error attaching promise rejection handler
      }
    }
  }
}

/** Wraps an optional `TelemetryPort` so sink crashes and rejected promises never break execution. */
export function createSafeTelemetryRecorder(
  telemetry?: TelemetryPort | undefined
): SafeTelemetryRecorder | undefined {
  if (!telemetry) {
    return undefined;
  }
  return {
    startSpan(name, options): SafeTelemetrySpan | undefined {
      let rawSpan: any;
      try {
        rawSpan = telemetry.startSpan(name, options);
        swallowAsyncTelemetry(rawSpan);
      } catch {
        return undefined;
      }
      if (!rawSpan || typeof rawSpan !== 'object') {
        return undefined;
      }
      let ended = false;
      return {
        setAttribute(key, value) {
          try {
            swallowAsyncTelemetry(rawSpan.setAttribute?.(key, value));
          } catch {
            // Isolate telemetry failure
          }
        },
        setAttributes(attributes) {
          try {
            swallowAsyncTelemetry(rawSpan.setAttributes?.(attributes));
          } catch {
            // Isolate telemetry failure
          }
        },
        setStatus(status) {
          try {
            swallowAsyncTelemetry(rawSpan.setStatus?.(status));
          } catch {
            // Isolate telemetry failure
          }
        },
        recordException(exception) {
          try {
            swallowAsyncTelemetry(rawSpan.recordException?.(exception));
          } catch {
            // Isolate telemetry failure
          }
        },
        end() {
          if (ended) return;
          ended = true;
          try {
            swallowAsyncTelemetry(rawSpan.end?.());
          } catch {
            // Isolate telemetry failure
          }
        },
      };
    },
    recordCounter(name, value, attributes) {
      try {
        swallowAsyncTelemetry(telemetry.recordCounter?.(name, value, attributes));
      } catch {
        // Isolate telemetry failure
      }
    },
    recordHistogram(name, value, attributes) {
      try {
        swallowAsyncTelemetry(telemetry.recordHistogram?.(name, value, attributes));
      } catch {
        // Isolate telemetry failure
      }
    },
  };
}

/** Invokes an `ExecutionEventHandler` safely, isolating sync throws and async rejections. */
export function safeEmitExecutionEvent(
  handler: ExecutionEventHandler | undefined,
  event: ExecutionEvent
): void {
  if (typeof handler !== 'function') {
    return;
  }
  try {
    swallowAsyncTelemetry(handler(event));
  } catch {
    // Isolate observer failure
  }
}

/** Captures the current monotonic timestamp in milliseconds (falling back to `Date.now()`). */
export function captureMonotonicStart(): number {
  const perf = (globalThis as { performance?: { now?: () => number } }).performance;
  return typeof perf?.now === 'function' ? perf.now() : Date.now();
}

/** Allowlists observed caller roles against `ROLE_RANKS`, returning `'unknown'` for untrusted values. */
export function normalizeObservedRole(role: unknown): Role | 'unknown' {
  if (typeof role === 'string' && Object.hasOwn(ROLE_RANKS, role)) {
    return role as Role;
  }
  return 'unknown';
}

/** Scrubs an observability string through Saudi PDPL Article 29 patterns and caller credential redaction. */
export function scrubObservationString(
  value: unknown,
  vault?: PiiSessionVault | undefined,
  tenantId?: string | undefined,
  creds?: CallerCredentialsPort | undefined
): string {
  const raw = typeof value === 'string' ? value : value == null ? '' : String(value);
  if (raw.length === 0) {
    return '';
  }
  const activeVault = vault ?? getTelemetryFallbackVault();
  const piiScrubbed = scrubFreeTextPii(raw, activeVault, 'ai', tenantId);
  return scrubCredentialsFromString(piiScrubbed, creds);
}

/** Resolves any non-enumerable `CallerCredentialsPort` attached to a context or its ports. */
export function resolveObservationCredentials(
  context?: Partial<Pick<ToolContext, 'callerCredentials' | 'ports'>> | undefined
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

function extractErrorMeta(
  err: unknown,
  defaultStatusCode: number
): { statusCode: number; errorCode: string } {
  const rawStatus =
    err && typeof err === 'object' && 'statusCode' in err
      ? (err as { statusCode?: unknown }).statusCode
      : undefined;
  const statusCode =
    typeof rawStatus === 'number' &&
    Number.isFinite(rawStatus) &&
    rawStatus >= 100 &&
    rawStatus <= 599
      ? Math.trunc(rawStatus)
      : defaultStatusCode;
  const rawCode =
    err && typeof err === 'object' && 'code' in err
      ? (err as { code?: unknown }).code
      : undefined;
  const errorCode =
    typeof rawCode === 'string' && rawCode.trim().length > 0 ? rawCode.trim() : 'ERR_INTERNAL';
  return { statusCode, errorCode };
}

function resolveSpanName(phase: ExecutionEventPhase): string {
  return `taac.${phase}`;
}

export interface StartObservationParams {
  readonly phase: ExecutionEventPhase;
  readonly toolId: unknown;
  readonly tenantId: unknown;
  readonly role: unknown;
  readonly telemetry?: TelemetryPort | undefined;
  readonly onExecutionEvent?: ExecutionEventHandler | undefined;
  readonly traceSources?: readonly (TraceContextSource | undefined)[] | undefined;
  readonly fallbackTraceId?: string | undefined;
  readonly vault?: PiiSessionVault | undefined;
  readonly creds?: CallerCredentialsPort | undefined;
  readonly startMonotonicMs?: number | undefined;
  readonly mutates?: boolean | undefined;
  readonly transactionId?: string | undefined;
  readonly stepCount?: number | undefined;
}

export interface FinishOkOptions {
  readonly statusCode?: number | undefined;
  readonly undoStatus?: UndoRecordStatus | null | undefined;
  readonly replay?: boolean | undefined;
  readonly stepCount?: number | undefined;
  readonly metricStatus?: string | undefined;
}

export interface FinishErrorOptions {
  readonly statusCode?: number | undefined;
  readonly defaultStatusCode?: number | undefined;
  readonly errorCode?: string | undefined;
  readonly undoStatus?: UndoRecordStatus | null | undefined;
  readonly replay?: boolean | undefined;
  readonly stepCount?: number | undefined;
  readonly metricStatus?: string | undefined;
  readonly safeErrorMessage?: string | undefined;
}

export interface ActiveObservation {
  readonly traceId: string;
  readonly parentSpanId?: string | undefined;
  readonly traceparent?: string | undefined;
  readonly span: SafeTelemetrySpan | undefined;
  readonly recorder: SafeTelemetryRecorder | undefined;
  readonly finishOk: (opts?: FinishOkOptions) => void;
  readonly finishError: (err: unknown, opts?: FinishErrorOptions) => void;
  readonly isFinished: () => boolean;
}

/**
 * Starts a unified `TelemetryPort` span + `ExecutionEvent` observation.
 * Zero-allocation fast-path: returns `undefined` immediately when neither sink is configured.
 */
export function startPhaseObservation(
  params: StartObservationParams
): ActiveObservation | undefined {
  if (!params.telemetry && !params.onExecutionEvent) {
    return undefined;
  }

  const startMonotonicMs =
    params.startMonotonicMs !== undefined ? params.startMonotonicMs : captureMonotonicStart();
  const traceCtx = resolveTraceContext(params.traceSources ?? [], params.fallbackTraceId);
  const activeVault = params.vault ?? getTelemetryFallbackVault();
  const rawTenantId = typeof params.tenantId === 'string' ? params.tenantId : undefined;
  const safeToolId = scrubObservationString(params.toolId ?? 'unknown', activeVault, rawTenantId, params.creds) || 'unknown';
  const safeTenantId = scrubObservationString(params.tenantId, activeVault, rawTenantId, params.creds);
  const role = normalizeObservedRole(params.role);
  const recorder = createSafeTelemetryRecorder(params.telemetry);

  const initialAttrs: Record<string, string | number | boolean> = {
    toolId: safeToolId,
    tenantId: safeTenantId,
    callerRole: role,
    traceId: traceCtx.traceId,
    phase: params.phase,
    role,
    ...(traceCtx.parentSpanId !== undefined ? { parentSpanId: traceCtx.parentSpanId } : {}),
    ...(params.mutates !== undefined ? { mutates: Boolean(params.mutates) } : {}),
    ...(params.transactionId !== undefined ? { transactionId: params.transactionId } : {}),
    ...(params.stepCount !== undefined ? { stepCount: params.stepCount } : {}),
  };

  const span = recorder?.startSpan(resolveSpanName(params.phase), {
    attributes: initialAttrs,
  });

  let finished = false;

  const computeLatencyMs = (): number => {
    const rawElapsed = captureMonotonicStart() - startMonotonicMs;
    return Number.isFinite(rawElapsed) && rawElapsed >= 0 ? rawElapsed : 0;
  };

  const recordCompletionMetrics = (
    statusTag: string,
    latencyMs: number,
    replay: boolean | undefined,
    stepCount: number | undefined
  ): void => {
    if (!recorder) {
      return;
    }
    switch (params.phase) {
      case 'dryRun':
        recorder.recordHistogram('taac.dryRun.duration_ms', latencyMs, {
          toolId: safeToolId,
          status: statusTag,
        });
        break;
      case 'execute':
        recorder.recordCounter('taac.execute.count', 1, {
          toolId: safeToolId,
          status: statusTag,
          ...(replay === true ? { replay: true } : {}),
        });
        recorder.recordHistogram('taac.execute.duration_ms', latencyMs, {
          toolId: safeToolId,
          status: statusTag,
          ...(replay === true ? { replay: true } : {}),
        });
        break;
      case 'undo':
        recorder.recordHistogram('taac.undo.duration_ms', latencyMs, {
          toolId: safeToolId,
          status: statusTag,
        });
        break;
      case 'undo.group':
        recorder.recordHistogram('taac.undo.group.duration_ms', latencyMs, {
          status: statusTag,
        });
        break;
      case 'transaction':
        recorder.recordHistogram('taac.transaction.duration_ms', latencyMs, {
          status: statusTag,
          ...(stepCount !== undefined ? { stepCount } : {}),
          ...(replay === true ? { replay: true } : {}),
        });
        break;
    }
  };

  const emitAndClose = (
    statusCode: number,
    errorCode: string | null,
    undoStatus: UndoRecordStatus | null,
    replay: boolean | undefined,
    latencyMs: number
  ): void => {
    span?.end();
    if (params.onExecutionEvent) {
      const event: ExecutionEvent = Object.freeze({
        traceId: traceCtx.traceId,
        ...(traceCtx.parentSpanId !== undefined ? { parentSpanId: traceCtx.parentSpanId } : {}),
        toolId: safeToolId,
        phase: params.phase,
        role,
        tenantId: safeTenantId,
        latencyMs,
        statusCode,
        errorCode,
        undoStatus,
        ...(replay === true ? { replay: true } : {}),
        timestampMs: Date.now(),
      });
      safeEmitExecutionEvent(params.onExecutionEvent, event);
    }
  };

  return {
    traceId: traceCtx.traceId,
    ...(traceCtx.parentSpanId !== undefined ? { parentSpanId: traceCtx.parentSpanId } : {}),
    ...(traceCtx.traceparent !== undefined ? { traceparent: traceCtx.traceparent } : {}),
    span,
    recorder,
    finishOk(opts?: FinishOkOptions): void {
      if (finished) return;
      finished = true;
      const latencyMs = computeLatencyMs();
      const statusCode = opts?.statusCode ?? 200;
      const undoStatus = opts?.undoStatus ?? null;
      const replay = opts?.replay === true ? true : undefined;
      const stepCount = opts?.stepCount ?? params.stepCount;
      if (span) {
        if (stepCount !== undefined) {
          span.setAttribute('stepCount', stepCount);
        }
        if (replay === true) {
          span.setAttribute('replay', true);
        }
        span.setAttribute('durationMs', latencyMs);
        span.setAttribute('latencyMs', latencyMs);
        span.setAttribute('statusCode', statusCode);
        if (undoStatus !== null) {
          span.setAttribute('undoStatus', undoStatus);
        }
        span.setStatus({ code: 1 });
      }
      const metricStatus =
        opts?.metricStatus ?? (params.phase === 'transaction' ? 'COMMITTED' : 'ok');
      recordCompletionMetrics(metricStatus, latencyMs, replay, stepCount);
      emitAndClose(statusCode, null, undoStatus, replay, latencyMs);
    },
    finishError(err: unknown, opts?: FinishErrorOptions): void {
      if (finished) return;
      finished = true;
      const latencyMs = computeLatencyMs();
      const extracted = extractErrorMeta(err, opts?.defaultStatusCode ?? 500);
      const statusCode = opts?.statusCode ?? extracted.statusCode;
      const rawErrorCode =
        opts?.errorCode !== undefined && opts.errorCode.trim().length > 0
          ? opts.errorCode.trim()
          : extracted.errorCode;
      const safeErrorCode =
        scrubObservationString(rawErrorCode, activeVault, rawTenantId, params.creds) ||
        'ERR_INTERNAL';
      const undoStatus = opts?.undoStatus ?? null;
      const replay = opts?.replay === true ? true : undefined;
      const stepCount = opts?.stepCount ?? params.stepCount;
      const rawErrMsg =
        opts?.safeErrorMessage !== undefined
          ? opts.safeErrorMessage
          : err instanceof Error
            ? err.message
            : String(err);
      const safeErrMsg =
        opts?.safeErrorMessage !== undefined
          ? opts.safeErrorMessage
          : scrubObservationString(rawErrMsg, activeVault, rawTenantId, params.creds);
      if (span) {
        if (stepCount !== undefined) {
          span.setAttribute('stepCount', stepCount);
        }
        if (replay === true) {
          span.setAttribute('replay', true);
        }
        span.setAttribute('durationMs', latencyMs);
        span.setAttribute('latencyMs', latencyMs);
        span.setAttribute('statusCode', statusCode);
        span.setAttribute('errorCode', safeErrorCode);
        if (undoStatus !== null) {
          span.setAttribute('undoStatus', undoStatus);
        }
        span.setStatus({ code: 2, message: safeErrMsg });
        span.recordException(safeErrMsg);
      }
      const metricStatus =
        opts?.metricStatus ?? (params.phase === 'transaction' ? 'ROLLED_BACK' : 'error');
      recordCompletionMetrics(metricStatus, latencyMs, replay, stepCount);
      emitAndClose(statusCode, safeErrorCode, undoStatus, replay, latencyMs);
    },
    isFinished(): boolean {
      return finished;
    },
  };
}

/** Observer source carrier accepted by `observeBlockedExecution` (e.g., `Runtime` or options object). */
export interface ObserveBlockedExecutionSource {
  readonly telemetry?: TelemetryPort | undefined;
  readonly onExecutionEvent?: ExecutionEventHandler | undefined;
  readonly piiVault?: PiiSessionVault | undefined;
}

/** Parameters describing a blocked or pre-delegation failed execution attempt. */
export interface ObserveBlockedExecutionParams {
  readonly phase: ExecutionEventPhase;
  readonly toolId: string;
  readonly context?:
    | Partial<
        Pick<
          ToolContext,
          'tenantId' | 'callerRole' | 'traceparent' | 'traceId' | 'callerCredentials' | 'ports'
        >
      >
    | undefined;
  readonly error: unknown;
  readonly undoStatus?: UndoRecordStatus | null | undefined;
  readonly statusCode?: number | undefined;
  readonly defaultStatusCode?: number | undefined;
  readonly errorCode?: string | undefined;
  readonly traceSources?: readonly (TraceContextSource | undefined)[] | undefined;
  readonly startMonotonicMs?: number | undefined;
  readonly stepCount?: number | undefined;
  readonly transactionId?: string | undefined;
  readonly mutates?: boolean | undefined;
}

/**
 * Records a single error span and frozen `ExecutionEvent` for pre-runtime or pre-delegation rejections
 * (e.g., adapter authorization denials, missing tools, missing ledger, or empty transaction batches).
 * Fast-path returns immediately when neither `telemetry` nor `onExecutionEvent` is configured.
 */
export function observeBlockedExecution(
  observerSource: ObserveBlockedExecutionSource | undefined,
  params: ObserveBlockedExecutionParams
): void {
  const telemetry = observerSource?.telemetry;
  const onExecutionEvent = observerSource?.onExecutionEvent;
  if (!telemetry && !onExecutionEvent) {
    return;
  }

  const activeVault = observerSource?.piiVault ?? getTelemetryFallbackVault();
  const activeCreds = resolveObservationCredentials(params.context);
  const obs = startPhaseObservation({
    phase: params.phase,
    toolId: params.toolId,
    tenantId: params.context?.tenantId,
    role: params.context?.callerRole,
    telemetry,
    onExecutionEvent,
    traceSources: params.traceSources ?? [params.context],
    vault: activeVault,
    creds: activeCreds,
    startMonotonicMs: params.startMonotonicMs,
    ...(params.stepCount !== undefined ? { stepCount: params.stepCount } : {}),
    ...(params.transactionId !== undefined ? { transactionId: params.transactionId } : {}),
    ...(params.mutates !== undefined ? { mutates: params.mutates } : {}),
  });
  if (!obs) {
    return;
  }
  const rawErrMsg = params.error instanceof Error ? params.error.message : String(params.error);
  const safeErrMsg = scrubObservationString(
    rawErrMsg,
    activeVault,
    params.context?.tenantId,
    activeCreds
  );
  obs.finishError(params.error, {
    ...(params.statusCode !== undefined ? { statusCode: params.statusCode } : {}),
    defaultStatusCode: params.defaultStatusCode ?? 403,
    ...(params.errorCode !== undefined ? { errorCode: params.errorCode } : {}),
    undoStatus: params.undoStatus ?? null,
    safeErrorMessage: safeErrMsg,
    ...(params.stepCount !== undefined ? { stepCount: params.stepCount } : {}),
    ...(params.phase === 'transaction' ? { metricStatus: 'FAILED' } : {}),
  });
}
