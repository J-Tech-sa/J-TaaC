// SPDX-License-Identifier: Apache-2.0
/**
 * J-TaaC Multi-Tool Turn Saga & Composite TransactionScope Engine
 *
 * Provides deterministic, reversible multi-step turn transactions:
 * - `runtime.createTransaction(ctx, options)` -> interactive `TransactionScope<TTools>`
 * - `runtime.withTransaction(ctx, async (tx) => { ... }, options)` -> automatic commit or LIFO rollback
 * - Emits a single cryptographic `groupUndoToken` (`grp_undo_...`) recorded in `UndoLedger` with `0.0 B` raw PII
 * - Reverses committed steps in strict `LIFO` order (`N -> ... -> 1`) on mid-chain failure or 1-click `undo(groupUndoToken)`
 * - Blocks irreversible mutating steps inside transactions by default (`400 ERR_IRREVERSIBLE_IN_TRANSACTION`)
 *
 * 100% browser-bundler-safe. Zero node:* imports.
 */

import type {
  AnyToolMap,
  DryRunReceipt,
  ExecutionEventHandler,
  ExecutionReceipt,
  RecipientSurface,
  TelemetryPort,
  ToolDefinition,
  ToolIds,
  ToolInputById,
  ToolOutputById,
  UndoRecord,
} from '../types.ts';
import { TaacError, TAAC_ERROR_CODES } from '../errors.ts';
import { canonicalizeJson } from '../jcs.ts';
import { generateCsprngHex } from '../crypto/web.ts';
import {
  collectPiiHandlesFromValue,
  scrubErrorForVault,
  scrubFreeTextPii,
  type PiiSessionVault,
} from '../policy/pdpl.ts';
import {
  isCallerCredentialsPort,
  scrubCredentialsFromError,
  scrubCredentialsFromString,
  stripCallerCredentialsDeep,
  type CallerCredentialsPort,
} from '../policy/credentials.ts';
import {
  startPhaseObservation,
  type ActiveObservation,
} from './telemetry.ts';
import type {
  DryRunOptions,
  ExecutionOptions,
  ExtendedToolContext,
  Runtime,
} from './execution.ts';

/** Reserved synthetic tool ID used when recording composite `TransactionScope` undo records. */
export const TRANSACTION_GROUP_TOOL_ID = '__taac.transaction__';
/** Prefix applied to composite group undo tokens emitted upon transaction commit. */
export const GROUP_UNDO_TOKEN_PREFIX = 'grp_undo_';

const inFlightTransactionsByScope = new WeakMap<object, Map<string, Promise<unknown>>>();

function getInFlightTransactionMap(scope: object): Map<string, Promise<unknown>> {
  let map = inFlightTransactionsByScope.get(scope);
  if (!map) {
    map = new Map<string, Promise<unknown>>();
    inFlightTransactionsByScope.set(scope, map);
  }
  return map;
}

/** Lifecycle state of a multi-tool `TransactionScope`. */
export type TransactionStatus = 'OPEN' | 'COMMITTED' | 'ROLLED_BACK' | 'COMPENSATION_FAILED';

/** Recorded execution step metadata stored inside a `TransactionGroupUndoPayload`. */
export interface TransactionStepRecord {
  readonly stepIndex: number;
  readonly toolId: string;
  readonly undoToken?: string | undefined;
  readonly mutates: boolean;
  readonly plane: 'plane-2' | 'plane-3';
  readonly replay?: boolean | undefined;
}

/** Composite undo payload persisting ordered child steps for LIFO rollback. */
export interface TransactionGroupUndoPayload {
  readonly __taacTransactionGroup: true;
  readonly transactionId: string;
  readonly steps: readonly TransactionStepRecord[];
}

/** Type guard verifying whether an undo payload is a `TransactionGroupUndoPayload`. */
export function isTransactionGroupUndoPayload(
  value: unknown
): value is TransactionGroupUndoPayload {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as Record<string, unknown>).__taacTransactionGroup === true &&
    Array.isArray((value as Record<string, unknown>).steps)
  );
}

/** Configuration options for `Runtime.createTransaction` and `executeWithTransaction`. */
export interface TransactionOptions {
  /** Allow mutating tools without an undo() handler inside this transaction (default: false) */
  allowIrreversibleSteps?: boolean | undefined;
  /** Automatically run dryRun before execute when a tool requires dryRunApprovalToken (default: false) */
  autoDryRun?: boolean | undefined;
  /** Group UndoRecord TTL in milliseconds (default: 86_400_000 = 24h) */
  ttlMs?: number | undefined;
  /** Distributed idempotency lock TTL in milliseconds when ledger provides acquireIdempotencyLock */
  idempotencyLockTtlMs?: number | undefined;
  /** Outbound privacy projection surface */
  recipient?: RecipientSurface | undefined;
  /** Optional session PII vault overriding runtime default */
  piiVault?: PiiSessionVault | undefined;
  /** Optional PDPL-safe telemetry sink */
  telemetry?: TelemetryPort | undefined;
  /** Optional fail-safe structured execution event observer */
  onExecutionEvent?: ExecutionEventHandler | undefined;
  /** Optional W3C Trace Context `traceparent` header overriding context */
  traceparent?: string | undefined;
  /** Optional explicit 32-hex lowercase W3C `traceId` overriding context */
  traceId?: string | undefined;
  /** Internal flag indicating caller already owns transaction span lifecycle */
  _managedSpan?: boolean | undefined;
}

/** Receipt returned when a composite `TransactionScope` commits successfully. */
export interface TransactionCommitReceipt<TResult = undefined> {
  readonly transactionId: string;
  readonly tenantId: string;
  readonly callerId: string;
  readonly status: 'COMMITTED';
  readonly groupUndoToken?: string | undefined;
  readonly receipts: readonly ExecutionReceipt<any>[];
  readonly steps: readonly TransactionStepRecord[];
  readonly committedAtUnixMs: number;
  readonly replay?: boolean | undefined;
  readonly piiScrubbed: true;
  readonly result: TResult;
}

/** Untyped batch step descriptor passed to `Runtime.executeTransaction`. */
export interface TransactionBatchStep {
  readonly toolId: string;
  readonly input: unknown;
  readonly dryRunApprovalToken?: string | undefined;
}

/** Strongly-typed discriminated batch step union derived from a runtime's tool map. */
export type TypedTransactionBatchStep<TTools = AnyToolMap> = string extends ToolIds<TTools>
  ? TransactionBatchStep
  : {
      [K in ToolIds<TTools>]: {
        readonly toolId: K;
        readonly input: ToolInputById<TTools, K>;
        readonly dryRunApprovalToken?: string | undefined;
      };
    }[ToolIds<TTools>];

function resolveTxCredentials(ctx?: Partial<ExtendedToolContext>): CallerCredentialsPort | undefined {
  if (isCallerCredentialsPort(ctx?.callerCredentials)) {
    return ctx.callerCredentials;
  }
  if (ctx?.ports && typeof ctx.ports === 'object') {
    const direct = (ctx.ports as Record<string, unknown>).callerCredentials;
    if (isCallerCredentialsPort(direct)) {
      return direct;
    }
    for (const v of Object.values(ctx.ports as Record<string, unknown>)) {
      if (isCallerCredentialsPort(v)) {
        return v;
      }
    }
  }
  return undefined;
}

function attachTxCredentials<T extends object>(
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

function attachResolvedTraceToContext(
  context: ExtendedToolContext,
  traceId: string,
  traceparent: string | undefined,
  creds: CallerCredentialsPort | undefined
): ExtendedToolContext {
  const {
    callerCredentials: _stripCreds,
    traceparent: _stripTp,
    traceId: _stripTid,
    ...cleanCtx
  } = context;
  return attachTxCredentials(
    {
      ...cleanCtx,
      traceId,
      ...(traceparent !== undefined ? { traceparent } : {}),
    },
    creds
  );
}

function throwIfTransactionAborted(signal?: AbortSignal, creds?: CallerCredentialsPort): void {
  if (!signal?.aborted) return;
  const rawReason = signal.reason;
  const msg =
    rawReason instanceof Error
      ? rawReason.message
      : typeof rawReason === 'string' && rawReason.trim().length > 0
        ? rawReason
        : 'Transaction aborted by caller signal';
  throw TaacError.aborted(creds ? scrubCredentialsFromString(msg, creds) : msg);
}

/** Managed multi-tool saga scope supporting sequential `dryRun`/`execute`, `commit`, and `LIFO` rollback. */
export class TransactionScope<TTools = any> {
  readonly transactionId: string;
  private _status: TransactionStatus = 'OPEN';
  private _groupUndoToken: string | undefined;
  private _committedReceipt: TransactionCommitReceipt<any> | undefined;
  private _rolledBackTokens: string[] = [];
  private readonly _receipts: ExecutionReceipt<any>[] = [];
  private readonly _steps: TransactionStepRecord[] = [];
  private readonly _dryRunTokenStack = new Map<string, string[]>();
  private _stepCounter = 0;

  private readonly runtime: Runtime<any>;
  private readonly baseContext: ExtendedToolContext;
  private readonly _txContext: ExtendedToolContext;
  private readonly options: TransactionOptions;
  private readonly _existingGroupReceipt: Record<string, any> | null;
  private readonly _activeVault: PiiSessionVault;
  private readonly _pinId: string;
  private readonly _obs: ActiveObservation | undefined;
  private readonly _ownsSpan: boolean;

  constructor(
    runtime: Runtime<any>,
    context: ExtendedToolContext,
    options?: TransactionOptions,
    existingGroupReceipt?: Record<string, any> | null
  ) {
    if (!runtime.undoLedger) {
      throw new TaacError(
        TAAC_ERROR_CODES.ERR_UNDO_TOKEN_NOT_FOUND,
        'UndoLedger is required on Runtime to open a TransactionScope',
        500
      );
    }
    const now = typeof context.nowMs === 'function' ? context.nowMs() : Date.now();
    this.transactionId =
      typeof existingGroupReceipt?.transactionId === 'string'
        ? existingGroupReceipt.transactionId
        : `tx_${now.toString(36)}_${generateCsprngHex(8)}`;
    this.runtime = runtime;
    this.baseContext = context;
    this.options = options ?? {};
    this._existingGroupReceipt = existingGroupReceipt ?? null;
    this._activeVault = this.options.piiVault ?? runtime.piiVault;
    this._pinId = `tx_pin_${this.transactionId}`;
    this._ownsSpan = this.options._managedSpan !== true;
    const activeCreds = resolveTxCredentials(context);
    if (this._ownsSpan) {
      this._obs = startPhaseObservation({
        phase: 'transaction',
        toolId: TRANSACTION_GROUP_TOOL_ID,
        tenantId: context.tenantId,
        role: context.callerRole,
        telemetry: this.options.telemetry ?? runtime.telemetry,
        onExecutionEvent: this.options.onExecutionEvent ?? runtime.onExecutionEvent,
        traceSources: [this.options, context],
        vault: this._activeVault,
        creds: activeCreds,
        transactionId: this.transactionId,
      });
    }
    this._txContext = this._obs
      ? attachResolvedTraceToContext(context, this._obs.traceId, this._obs.traceparent, activeCreds)
      : context;
  }

  get status(): TransactionStatus {
    return this._status;
  }

  get groupUndoToken(): string | undefined {
    return this._groupUndoToken;
  }

  get receipts(): readonly ExecutionReceipt<any>[] {
    return this._receipts;
  }

  get steps(): readonly TransactionStepRecord[] {
    return this._steps;
  }

  private assertOpen(): void {
    if (this._status !== 'OPEN') {
      throw TaacError.transactionClosed(this.transactionId, this._status);
    }
  }

  private resolveTool(toolOrId: string | ToolDefinition): ToolDefinition {
    const tool =
      typeof toolOrId === 'string' ? this.runtime.registry?.getTool(toolOrId) : toolOrId;
    if (!tool) {
      throw TaacError.toolNotFound(typeof toolOrId === 'string' ? toolOrId : 'unknown');
    }
    return tool;
  }

  dryRun<K extends ToolIds<TTools>>(
    toolId: K,
    input: ToolInputById<TTools, K>,
    overrideOptions?: DryRunOptions
  ): Promise<DryRunReceipt>;
  dryRun(
    toolOrId: string extends ToolIds<TTools> ? string | ToolDefinition : ToolDefinition,
    input: unknown,
    overrideOptions?: DryRunOptions
  ): Promise<DryRunReceipt>;
  async dryRun(
    toolOrId: string | ToolDefinition,
    input: unknown,
    overrideOptions?: DryRunOptions
  ): Promise<DryRunReceipt> {
    this.assertOpen();
    throwIfTransactionAborted(this.baseContext.signal, resolveTxCredentials(this.baseContext));

    const tool = this.resolveTool(toolOrId);
    const receipt = await this.runtime.dryRun(tool, this._txContext, input, {
      ...(this.options.recipient !== undefined ? { recipient: this.options.recipient } : {}),
      ...(this.options.piiVault !== undefined ? { piiVault: this.options.piiVault } : {}),
      ...(this.options.telemetry !== undefined ? { telemetry: this.options.telemetry } : {}),
      ...(this.options.onExecutionEvent !== undefined
        ? { onExecutionEvent: this.options.onExecutionEvent }
        : {}),
      ...(this._txContext.traceId !== undefined ? { traceId: this._txContext.traceId } : {}),
      ...(this._txContext.traceparent !== undefined
        ? { traceparent: this._txContext.traceparent }
        : {}),
      ...overrideOptions,
    });

    if (receipt.dryRunApprovalToken) {
      const stack = this._dryRunTokenStack.get(tool.id) ?? [];
      stack.push(receipt.dryRunApprovalToken);
      this._dryRunTokenStack.set(tool.id, stack);
    }

    return receipt;
  }

  execute<K extends ToolIds<TTools>>(
    toolId: K,
    input: ToolInputById<TTools, K>,
    overrideOptions?: ExecutionOptions
  ): Promise<ExecutionReceipt<ToolOutputById<TTools, K>>>;
  execute<TOutput, K extends ToolIds<TTools> = ToolIds<TTools>>(
    toolId: K,
    input: ToolInputById<TTools, K>,
    overrideOptions?: ExecutionOptions
  ): Promise<ExecutionReceipt<TOutput>>;
  execute<TOutput = unknown>(
    toolOrId: string extends ToolIds<TTools> ? string | ToolDefinition : ToolDefinition,
    input: unknown,
    overrideOptions?: ExecutionOptions
  ): Promise<ExecutionReceipt<TOutput>>;
  async execute<TOutput = unknown>(
    toolOrId: string | ToolDefinition,
    input: unknown,
    overrideOptions?: ExecutionOptions
  ): Promise<ExecutionReceipt<TOutput>> {
    this.assertOpen();
    const activeCreds = resolveTxCredentials(this.baseContext);
    throwIfTransactionAborted(this.baseContext.signal, activeCreds);

    const tool = this.resolveTool(toolOrId);
    const reversibility = tool.policy?.reversibility ?? tool.reversibility;
    if (tool.mutates && reversibility === 'needs_undo_handler') {
      throw TaacError.needsUndoHandler(tool.id);
    }

    // Block irreversible mutating steps inside transactions unless explicitly permitted
    if (
      tool.mutates &&
      typeof tool.undo !== 'function' &&
      this.options.allowIrreversibleSteps !== true
    ) {
      throw new TaacError(
        TAAC_ERROR_CODES.ERR_IRREVERSIBLE_IN_TRANSACTION,
        `Irreversible mutating tool '${tool.id}' cannot execute inside TransactionScope '${this.transactionId}' unless allowIrreversibleSteps: true is specified`,
        400,
        { transactionId: this.transactionId, toolId: tool.id }
      );
    }

    const stepIndex = this._stepCounter++;
    const baseIdemKey = this.baseContext.idempotencyKey || this.transactionId;

    if (this._existingGroupReceipt) {
      const priorAllSteps = Array.isArray(this._existingGroupReceipt.allSteps)
        ? this._existingGroupReceipt.allSteps
        : Array.isArray(this._existingGroupReceipt.steps)
          ? this._existingGroupReceipt.steps
          : undefined;
      if (
        Array.isArray(priorAllSteps) &&
        (stepIndex >= priorAllSteps.length || priorAllSteps[stepIndex]?.toolId !== tool.id)
      ) {
        throw scrubCredentialsFromError(
          new TaacError(
            TAAC_ERROR_CODES.ERR_IDEMPOTENCY_CONFLICT,
            `Transaction idempotency key '${baseIdemKey}' was already committed with a different step at index ${stepIndex}`,
            409,
            { transactionId: this.transactionId, stepIndex, toolId: tool.id }
          ),
          activeCreds
        );
      }
    }

    const { callerCredentials: _stripCreds, ...cleanBaseCtx } = this._txContext;
    const stepContext: ExtendedToolContext = attachTxCredentials(
      {
        ...cleanBaseCtx,
        idempotencyKey: `${baseIdemKey}:step:${stepIndex}`,
      },
      activeCreds
    );

    let approvalToken =
      overrideOptions?.dryRunApprovalToken ?? stepContext.dryRunApprovalToken;
    if (!approvalToken && !this._existingGroupReceipt) {
      const cachedStack = this._dryRunTokenStack.get(tool.id);
      if (cachedStack && cachedStack.length > 0) {
        approvalToken = cachedStack.shift();
      } else if (
        this.options.autoDryRun === true &&
        tool.mutates &&
        Boolean(
          (tool as any).requireDryRunBeforeExecute ?? tool.policy?.requireDryRunBeforeExecute
        )
      ) {
        const preview = await this.runtime.dryRun(tool, stepContext, input, {
          ...(this.options.recipient !== undefined ? { recipient: this.options.recipient } : {}),
          ...(this.options.piiVault !== undefined ? { piiVault: this.options.piiVault } : {}),
          ...(this.options.telemetry !== undefined ? { telemetry: this.options.telemetry } : {}),
          ...(this.options.onExecutionEvent !== undefined
            ? { onExecutionEvent: this.options.onExecutionEvent }
            : {}),
          ...(stepContext.traceId !== undefined ? { traceId: stepContext.traceId } : {}),
          ...(stepContext.traceparent !== undefined
            ? { traceparent: stepContext.traceparent }
            : {}),
          ...(overrideOptions?.telemetry !== undefined
            ? { telemetry: overrideOptions.telemetry }
            : {}),
          ...(overrideOptions?.onExecutionEvent !== undefined
            ? { onExecutionEvent: overrideOptions.onExecutionEvent }
            : {}),
        });
        approvalToken = preview.dryRunApprovalToken;
      }
    }

    const inboundHandles = collectPiiHandlesFromValue(input);
    if (inboundHandles.size > 0) {
      this._activeVault.pinHandles(inboundHandles, this._pinId);
    }

    const receipt = await this.runtime.execute<TOutput>(tool, stepContext, input, {
      ...(this.options.recipient !== undefined ? { recipient: this.options.recipient } : {}),
      ...(this.options.piiVault !== undefined ? { piiVault: this.options.piiVault } : {}),
      ...(this.options.telemetry !== undefined ? { telemetry: this.options.telemetry } : {}),
      ...(this.options.onExecutionEvent !== undefined
        ? { onExecutionEvent: this.options.onExecutionEvent }
        : {}),
      ...(stepContext.traceId !== undefined ? { traceId: stepContext.traceId } : {}),
      ...(stepContext.traceparent !== undefined
        ? { traceparent: stepContext.traceparent }
        : {}),
      ...overrideOptions,
      ...(approvalToken !== undefined ? { dryRunApprovalToken: approvalToken } : {}),
    });

    const handlesToPin = collectPiiHandlesFromValue(receipt.data);
    if (receipt.undoToken && this.runtime.undoLedger) {
      const rec = await this.runtime.undoLedger.getUndoRecord(receipt.undoToken).catch(() => null);
      if (rec?.undoData !== undefined) {
        collectPiiHandlesFromValue(rec.undoData, handlesToPin);
      }
    }
    if (handlesToPin.size > 0) {
      this._activeVault.pinHandles(handlesToPin, this._pinId);
    }

    this._receipts.push(receipt);
    this._steps.push({
      stepIndex,
      toolId: tool.id,
      undoToken: receipt.undoToken,
      mutates: Boolean(tool.mutates),
      plane: receipt.plane,
      ...(receipt.replay === true ? { replay: true } : {}),
    });

    return receipt;
  }

  /**
   * Compensates all committed mutating steps in strict LIFO reverse order (`N -> ... -> 1`).
   * Never rolls back steps marked `replay: true` from an earlier already-committed transaction.
   */
  async rollback(reason?: string): Promise<string[]> {
    if (this._status === 'ROLLED_BACK') {
      return [...this._rolledBackTokens];
    }
    this.assertOpen();

    const rolledBack: string[] = [];
    const recipient = this.options.recipient ?? this.baseContext.recipient ?? this.runtime.recipient;
    const activeVault = this.options.piiVault ?? this.runtime.piiVault;
    const activeCreds = resolveTxCredentials(this.baseContext);

    // Reverse LIFO compensation: step N -> ... -> step 1
    try {
      for (let i = this._steps.length - 1; i >= 0; i--) {
        const step = this._steps[i]!;
        if (!step.mutates || !step.undoToken || step.replay === true) continue;

        try {
          // Strip aborted signal on rollback context so LIFO compensation runs cleanly after abort
          const {
            signal: _abortedSignal,
            dryRunApprovalToken: _tok,
            callerCredentials: _stripCreds,
            ...rawRollbackCtx
          } = this._txContext;
          const rollbackCtx = attachTxCredentials(rawRollbackCtx, activeCreds);
          await this.runtime.undo(step.undoToken, {
            context: rollbackCtx,
            recipient,
            ...(this.options.piiVault !== undefined ? { piiVault: this.options.piiVault } : {}),
            ...(this.options.telemetry !== undefined ? { telemetry: this.options.telemetry } : {}),
            ...(this.options.onExecutionEvent !== undefined
              ? { onExecutionEvent: this.options.onExecutionEvent }
              : {}),
            ...(rollbackCtx.traceId !== undefined ? { traceId: rollbackCtx.traceId } : {}),
            ...(rollbackCtx.traceparent !== undefined
              ? { traceparent: rollbackCtx.traceparent }
              : {}),
          });
          rolledBack.push(step.undoToken);
        } catch (compErr: unknown) {
          const uncompensatedUndoTokens: string[] = [];
          for (let j = i; j >= 0; j--) {
            const rem = this._steps[j]!;
            if (!rem.mutates || !rem.undoToken || rem.replay === true) continue;
            uncompensatedUndoTokens.push(rem.undoToken);
          }
          this._rolledBackTokens = rolledBack;
          this._status = 'COMPENSATION_FAILED';
          const safeErr = scrubCredentialsFromError(
            scrubErrorForVault(compErr, activeVault, recipient, this.baseContext.tenantId),
            activeCreds
          );
          const errMsg = safeErr instanceof Error ? safeErr.message : String(safeErr);
          const safeReason = reason
            ? scrubCredentialsFromString(
                scrubFreeTextPii(reason, activeVault, recipient, this.baseContext.tenantId),
                activeCreds
              )
            : undefined;
          const thrownErr = scrubCredentialsFromError(
            TaacError.compensationFailed(
              step.undoToken,
              `Transaction '${this.transactionId}' LIFO rollback failed at step ${step.stepIndex} ('${step.toolId}'): ${errMsg}`,
              stripCallerCredentialsDeep(
                {
                  transactionId: this.transactionId,
                  failedStepIndex: step.stepIndex,
                  failedToolId: step.toolId,
                  rolledBackUndoTokens: rolledBack,
                  uncompensatedUndoTokens,
                  ...(safeReason ? { rollbackReason: safeReason } : {}),
                },
                activeCreds
              )
            ),
            activeCreds
          );
          if (this._obs) {
            const safeSpanMsg = scrubCredentialsFromString(
              scrubFreeTextPii(errMsg, activeVault, 'ai', this.baseContext.tenantId),
              activeCreds
            );
            this._obs.finishError(thrownErr, {
              stepCount: this._steps.length,
              statusCode: 500,
              errorCode: TAAC_ERROR_CODES.ERR_COMPENSATION_FAILED,
              undoStatus: 'COMPENSATION_FAILED',
              metricStatus: 'COMPENSATION_FAILED',
              safeErrorMessage: safeSpanMsg,
            });
          }
          throw thrownErr;
        }
      }

      this._rolledBackTokens = rolledBack;
      this._status = 'ROLLED_BACK';
      this._obs?.finishOk({
        stepCount: this._steps.length,
        metricStatus: 'ROLLED_BACK',
        undoStatus: rolledBack.length > 0 ? 'UNDONE' : null,
      });
      return [...rolledBack];
    } finally {
      this._activeVault.unpin(this._pinId);
    }
  }

  /**
   * Seals the transaction and records a composite `groupUndoToken` (`0.0 B` raw PII) in `UndoLedger`.
   */
  async commit<TResult = undefined>(result?: TResult): Promise<TransactionCommitReceipt<TResult>> {
    const activeCreds = resolveTxCredentials(this.baseContext);
    if (this._status === 'COMMITTED' && this._committedReceipt) {
      return stripCallerCredentialsDeep(
        { ...this._committedReceipt, result: result as TResult },
        activeCreds
      );
    }
    this.assertOpen();

    try {
      if (this.baseContext.signal?.aborted) {
        const rolledBack = await this.rollback('Signal aborted prior to transaction commit');
        const rawReason = this.baseContext.signal.reason;
        const msg =
          rawReason instanceof Error
            ? rawReason.message
            : typeof rawReason === 'string' && rawReason.trim().length > 0
              ? rawReason
              : 'Transaction aborted before commit';
        const safeMsg = activeCreds ? scrubCredentialsFromString(msg, activeCreds) : msg;
        throw scrubCredentialsFromError(
          TaacError.aborted(
            safeMsg,
            stripCallerCredentialsDeep(
              {
                transactionId: this.transactionId,
                rolledBackUndoTokens: rolledBack,
              },
              activeCreds
            )
          ),
          activeCreds
        );
      }

      const now =
        typeof this.baseContext.nowMs === 'function' ? this.baseContext.nowMs() : Date.now();
      const stepsSignature =
        canonicalizeJson(
          this._receipts.map((r) => ({
            toolId: r.toolId,
            inputHash: r.inputHash,
          }))
        ) ?? '[]';
      const stepsHash = await this.runtime.crypto.sha256(stepsSignature);

      const existingGroup =
        this._existingGroupReceipt ??
        (this.baseContext.idempotencyKey && this.runtime.undoLedger
          ? ((await this.runtime.undoLedger.findByIdempotencyKey(
              this.baseContext.tenantId,
              TRANSACTION_GROUP_TOOL_ID,
              this.baseContext.idempotencyKey
            )) as Record<string, any> | null)
          : null);

      if (existingGroup) {
        if (
          (typeof existingGroup.stepCount === 'number' &&
            existingGroup.stepCount !== this._steps.length) ||
          (typeof existingGroup.stepsHash === 'string' && existingGroup.stepsHash !== stepsHash)
        ) {
          throw scrubCredentialsFromError(
            new TaacError(
              TAAC_ERROR_CODES.ERR_IDEMPOTENCY_CONFLICT,
              `Transaction idempotency key '${this.baseContext.idempotencyKey}' was already committed with different step inputs`,
              409,
              stripCallerCredentialsDeep(
                { transactionId: existingGroup.transactionId ?? this.transactionId },
                activeCreds
              )
            ),
            activeCreds
          );
        }

        this._groupUndoToken =
          typeof existingGroup.groupUndoToken === 'string' ? existingGroup.groupUndoToken : undefined;
        this._status = 'COMMITTED';
        this._activeVault.unpin(this._pinId);

        const replayReceipt: TransactionCommitReceipt<TResult> = stripCallerCredentialsDeep(
          {
            transactionId: String(existingGroup.transactionId ?? this.transactionId),
            tenantId: this.baseContext.tenantId,
            callerId: this.baseContext.callerId,
            status: 'COMMITTED',
            ...(this._groupUndoToken !== undefined ? { groupUndoToken: this._groupUndoToken } : {}),
            receipts: [...this._receipts],
            steps: [...this._steps],
            committedAtUnixMs:
              typeof existingGroup.committedAtUnixMs === 'number'
                ? existingGroup.committedAtUnixMs
                : now,
            replay: true,
            piiScrubbed: true,
            result: result as TResult,
          },
          activeCreds
        );
        this._committedReceipt = replayReceipt;
        this._obs?.finishOk({
          stepCount: this._steps.length,
          replay: true,
          metricStatus: 'COMMITTED',
          undoStatus: this._groupUndoToken ? 'ACTIVE' : null,
        });
        return replayReceipt;
      }

      const undoableSteps = this._steps
        .filter((s) => s.mutates && typeof s.undoToken === 'string' && s.undoToken.length > 0)
        .map(({ replay: _r, ...cleanStep }) => cleanStep);

      const safeTokenTenant = activeCreds
        ? scrubCredentialsFromString(this.baseContext.tenantId, activeCreds)
        : this.baseContext.tenantId;
      let groupUndoToken: string | undefined;
      if (
        this.runtime.undoLedger &&
        (undoableSteps.length > 0 || Boolean(this.baseContext.idempotencyKey))
      ) {
        if (undoableSteps.length > 0) {
          groupUndoToken = `${GROUP_UNDO_TOKEN_PREFIX}${safeTokenTenant}_${now.toString(36)}_${generateCsprngHex(12)}`;
        }
        const recordKey =
          groupUndoToken ??
          `idem_tx_${safeTokenTenant}_${now.toString(36)}_${generateCsprngHex(12)}`;

        const groupPayload: TransactionGroupUndoPayload = stripCallerCredentialsDeep(
          {
            __taacTransactionGroup: true,
            transactionId: this.transactionId,
            steps: undoableSteps,
          },
          activeCreds
        );

        // Receipt metadata stored in ledger contains ONLY scrubbed child metadata & hashes (`0.0 B` raw PII)
        const ledgerSafeReceipt = stripCallerCredentialsDeep(
          {
            transactionId: this.transactionId,
            tenantId: this.baseContext.tenantId,
            callerId: this.baseContext.callerId,
            status: 'COMMITTED' as const,
            ...(groupUndoToken !== undefined ? { groupUndoToken } : {}),
            steps: undoableSteps,
            allSteps: this._steps.map(({ replay: _r, ...s }) => s),
            stepsHash,
            stepCount: this._steps.length,
            committedAtUnixMs: now,
            piiScrubbed: true as const,
          },
          activeCreds
        );

        const groupExpiresAtMs = now + (this.options.ttlMs ?? 86_400_000);
        const groupRecord: UndoRecord = {
          undoToken: recordKey,
          tenantId: this.baseContext.tenantId,
          callerId: activeCreds
            ? scrubCredentialsFromString(this.baseContext.callerId, activeCreds)
            : this.baseContext.callerId,
          toolId: TRANSACTION_GROUP_TOOL_ID,
          executionId: recordKey,
          idempotencyKey: this.baseContext.idempotencyKey || this.transactionId,
          createdAtMs: now,
          expiresAtMs: groupExpiresAtMs,
          status: undoableSteps.length > 0 ? 'ACTIVE' : 'EXPIRED',
          undoData: groupPayload,
          receiptData: ledgerSafeReceipt,
        };

        await this.runtime.undoLedger.recordUndo(groupRecord);
        const childUndoTokens = undoableSteps
          .map((s) => s.undoToken)
          .filter((tok): tok is string => typeof tok === 'string' && tok.length > 0);
        if (childUndoTokens.length > 0) {
          await this.runtime.undoLedger.extendExpiry?.(childUndoTokens, groupExpiresAtMs);
        }
      }

      this._groupUndoToken = groupUndoToken;
      this._status = 'COMMITTED';
      this._activeVault.unpin(this._pinId);

      const commitReceipt: TransactionCommitReceipt<TResult> = stripCallerCredentialsDeep(
        {
          transactionId: this.transactionId,
          tenantId: this.baseContext.tenantId,
          callerId: this.baseContext.callerId,
          status: 'COMMITTED',
          ...(groupUndoToken !== undefined ? { groupUndoToken } : {}),
          receipts: [...this._receipts],
          steps: [...this._steps],
          committedAtUnixMs: now,
          piiScrubbed: true,
          result: result as TResult,
        },
        activeCreds
      );
      this._committedReceipt = commitReceipt;
      this._obs?.finishOk({
        stepCount: this._steps.length,
        metricStatus: 'COMMITTED',
        undoStatus: groupUndoToken ? 'ACTIVE' : null,
      });
      return commitReceipt;
    } catch (err: unknown) {
      if (this._status === 'OPEN') {
        this._activeVault.unpin(this._pinId);
      }
      if (this._obs && !this._obs.isFinished()) {
        const recipient =
          this.options.recipient ?? this.baseContext.recipient ?? this.runtime.recipient;
        const safeErr = scrubCredentialsFromError(
          scrubErrorForVault(err, this._activeVault, recipient, this.baseContext.tenantId),
          activeCreds
        );
        const errMsg = safeErr instanceof Error ? safeErr.message : String(safeErr);
        const safeErrMsg = scrubCredentialsFromString(
          scrubFreeTextPii(errMsg, this._activeVault, 'ai', this.baseContext.tenantId),
          activeCreds
        );
        this._obs.finishError(safeErr, {
          stepCount: this._steps.length,
          undoStatus: null,
          metricStatus: 'FAILED',
          safeErrorMessage: safeErrMsg,
        });
        throw safeErr;
      }
      throw err;
    }
  }
}

/**
 * Executes a multi-tool callback inside a `TransactionScope`, automatically committing on
 * completion or compensating all committed steps in `LIFO` reverse order on failure.
 */
export async function executeWithTransaction<TTools = AnyToolMap, TResult = unknown>(
  runtime: Runtime<TTools>,
  context: ExtendedToolContext,
  fn: (tx: TransactionScope<TTools>) => Promise<TResult>,
  options?: TransactionOptions
): Promise<TransactionCommitReceipt<TResult>> {
  const activeVault = options?.piiVault ?? runtime.piiVault;
  const activeCreds = resolveTxCredentials(context);
  const obs = startPhaseObservation({
    phase: 'transaction',
    toolId: TRANSACTION_GROUP_TOOL_ID,
    tenantId: context.tenantId,
    role: context.callerRole,
    telemetry: options?.telemetry ?? runtime.telemetry,
    onExecutionEvent: options?.onExecutionEvent ?? runtime.onExecutionEvent,
    traceSources: [options, context],
    vault: activeVault,
    creds: activeCreds,
  });
  const txContext = obs
    ? attachResolvedTraceToContext(context, obs.traceId, obs.traceparent, activeCreds)
    : context;

  const recipient = options?.recipient ?? context.recipient ?? runtime.recipient;
  const flightKey = context.idempotencyKey
    ? JSON.stringify([context.tenantId, TRANSACTION_GROUP_TOOL_ID, context.idempotencyKey])
    : undefined;
  const txFlightMap = getInFlightTransactionMap(runtime.undoLedger ?? runtime);

  while (flightKey !== undefined && txFlightMap.has(flightKey)) {
    try {
      await txFlightMap.get(flightKey);
    } catch {
      // Previous in-flight attempt failed/rolled back; proceed to inspect ledger or execute
    }
  }

  let releaseFlight!: () => void;
  if (flightKey !== undefined) {
    const gatePromise = new Promise<void>((resolve) => {
      releaseFlight = resolve;
    });
    txFlightMap.set(flightKey, gatePromise);
  }

  let distributedLockToken: string | null = null;
  let tx: TransactionScope<TTools> | undefined;

  try {
    throwIfTransactionAborted(txContext.signal, activeCreds);

    if (
      flightKey !== undefined &&
      typeof runtime.undoLedger?.acquireIdempotencyLock === 'function'
    ) {
      distributedLockToken = await runtime.undoLedger.acquireIdempotencyLock(
        flightKey,
        options?.idempotencyLockTtlMs ?? 30_000
      );
      if (distributedLockToken === null) {
        const postLockExisting = await runtime.undoLedger.findByIdempotencyKey(
          context.tenantId,
          TRANSACTION_GROUP_TOOL_ID,
          context.idempotencyKey
        );
        if (!postLockExisting) {
          throw new TaacError(
            TAAC_ERROR_CODES.ERR_IDEMPOTENCY_CONFLICT,
            `Transaction idempotency key '${context.idempotencyKey}' is currently locked by another worker`,
            409
          );
        }
      }
    }

    const existingGroup =
      context.idempotencyKey && runtime.undoLedger
        ? ((await runtime.undoLedger.findByIdempotencyKey(
            context.tenantId,
            TRANSACTION_GROUP_TOOL_ID,
            context.idempotencyKey
          )) as Record<string, any> | null)
        : null;

    tx = new TransactionScope<TTools>(
      runtime,
      txContext,
      { ...options, _managedSpan: true },
      existingGroup
    );
    const result = await fn(tx);
    if (tx.status !== 'OPEN' && tx.status !== 'COMMITTED') {
      throw TaacError.transactionClosed(tx.transactionId, tx.status);
    }
    const committed =
      tx.status === 'OPEN'
        ? await tx.commit(result)
        : (stripCallerCredentialsDeep(
            {
              transactionId: tx.transactionId,
              tenantId: context.tenantId,
              callerId: context.callerId,
              status: 'COMMITTED' as const,
              ...(tx.groupUndoToken !== undefined ? { groupUndoToken: tx.groupUndoToken } : {}),
              receipts: [...tx.receipts],
              steps: [...tx.steps],
              committedAtUnixMs: Date.now(),
              ...(existingGroup ? { replay: true as const } : {}),
              piiScrubbed: true as const,
              result,
            },
            activeCreds
          ) satisfies TransactionCommitReceipt<TResult>);

    obs?.finishOk({
      stepCount: tx.steps.length,
      replay: committed.replay === true,
      metricStatus: 'COMMITTED',
      undoStatus: committed.groupUndoToken ? 'ACTIVE' : null,
    });
    return committed;
  } catch (err: unknown) {
    let rolledBackTokens: string[] = [];
    let activeErr: unknown = err;
    let rollbackFailed = false;
    if (tx && (tx.status === 'OPEN' || tx.status === 'ROLLED_BACK')) {
      try {
        rolledBackTokens = await tx.rollback('Mid-chain transaction failure');
      } catch (rollbackErr: unknown) {
        activeErr = rollbackErr;
        rollbackFailed = true;
      }
    }

    const isCompFailed = rollbackFailed || tx?.status === 'COMPENSATION_FAILED';
    const safeErr = scrubCredentialsFromError(
      scrubErrorForVault(activeErr, activeVault, recipient, context.tenantId),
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
        scrubFreeTextPii(errMsg, activeVault, 'ai', context.tenantId),
        activeCreds
      );
      obs.finishError(safeErr, {
        stepCount: tx?.steps.length ?? 0,
        ...(isCompFailed
          ? {
              statusCode: 500,
              errorCode: TAAC_ERROR_CODES.ERR_COMPENSATION_FAILED,
            }
          : {}),
        undoStatus: isCompFailed
          ? 'COMPENSATION_FAILED'
          : rolledBackTokens.length > 0
            ? 'UNDONE'
            : null,
        metricStatus: isCompFailed ? 'COMPENSATION_FAILED' : (tx?.status ?? 'ROLLED_BACK'),
        safeErrorMessage: safeErrMsg,
      });
    }

    if (safeErr instanceof TaacError) {
      const existingDetails =
        safeErr.details && typeof safeErr.details === 'object' && !Array.isArray(safeErr.details)
          ? (safeErr.details as Record<string, unknown>)
          : safeErr.details !== undefined
            ? { causeDetails: safeErr.details }
            : {};
      const finalRolledBack =
        rolledBackTokens.length > 0
          ? rolledBackTokens
          : Array.isArray(existingDetails.rolledBackUndoTokens)
            ? existingDetails.rolledBackUndoTokens
            : [];
      const scrubbedDetails = stripCallerCredentialsDeep(
        {
          ...existingDetails,
          transactionId: tx?.transactionId ?? 'tx_uninitialized',
          rolledBackUndoTokens: finalRolledBack,
        },
        activeCreds
      );
      throw scrubCredentialsFromError(
        new TaacError(safeErr.code, safeErr.message, safeErr.statusCode, scrubbedDetails),
        activeCreds
      );
    }
    throw safeErr;
  } finally {
    if (distributedLockToken !== null && flightKey !== undefined) {
      await runtime.undoLedger
        ?.releaseIdempotencyLock?.(flightKey, distributedLockToken)
        .catch(() => undefined);
    }
    if (flightKey !== undefined) {
      txFlightMap.delete(flightKey);
      releaseFlight();
    }
  }
}
