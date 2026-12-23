// SPDX-License-Identifier: Apache-2.0
/**
 * J-Tech Tools-as-a-Core (J-TaaC) — Scale 2 Resident UDS Client
 *
 * Provides a high-performance Unix Domain Socket client with chunk-list NDJSON streaming framing,
 * maxMessageBytes protection, request/response correlation by message ID, configurable timeouts,
 * and typed convenience helpers.
 */

import net from 'node:net';
import { randomUUID } from 'node:crypto';
import {
  TaacError,
  type CallerCredentialsSnapshot,
  type ExecutionPlane,
  type InferToolMap,
  type Role,
  type ToolIds,
  type ToolInputById,
  type ToolOutputById,
  type ToolProgressEvent,
  type TransactionCommitReceipt,
  type TransactionBatchStep,
  type TypedTransactionBatchStep,
} from '@j-tech-sa/taac';
import type {
  CompatibleResidentIpcMessage,
  CompatibleSessionEnvelope,
  JAgentSignedSessionEnvelope,
  ResidentClientOptions,
  ResidentIpcMessage,
  ResidentIpcResponse,
  SignedSessionEnvelope,
} from './types.ts';
import {
  createJAgentSessionEnvelopeSync,
  createSignedSessionEnvelopeSync,
} from './session.ts';
import {
  DEFAULT_CLIENT_TIMEOUT_MS,
  resolveJAgentResidentSocketPath,
  validateMaxMessageBytes,
  validateSocketPathForPlatform,
  validateTimeoutMs,
} from './server.ts';

/**
 * Low-level transport options accepted by `ResidentClient.send`.
 */
export interface ResidentSendOptions {
  readonly timeoutMs?: number | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly onProgress?: ((event: ToolProgressEvent) => void) | undefined;
}

/**
 * Per-call envelope, RBAC, approval, idempotency, and credential options for typed `ResidentClient` calls.
 */
export interface ResidentDispatchCallOptions extends ResidentSendOptions {
  readonly envelope?: CompatibleSessionEnvelope | undefined;
  readonly plane?: ExecutionPlane | undefined;
  readonly dryRunApprovalToken?: string | undefined;
  readonly idempotencyKey?: string | undefined;
  readonly autoDryRun?: boolean | undefined;
  readonly allowIrreversibleSteps?: boolean | undefined;
  readonly callerRole?: Role | undefined;
  readonly callerId?: string | undefined;
  readonly tenantId?: string | undefined;
  readonly callerCredentials?: CallerCredentialsSnapshot | undefined;
  readonly traceparent?: string | undefined;
}

interface PendingRequest {
  readonly resolve: (res: ResidentIpcResponse) => void;
  readonly reject: (err: Error) => void;
  readonly timer: NodeJS.Timeout;
  readonly onProgress?: ((event: ToolProgressEvent) => void) | undefined;
  readonly cleanupSignal?: (() => void) | undefined;
}

/**
 * Normalizes inbound UDS JSON responses from either J-TaaC `ResidentServer`
 * or J-Agent `ResidentAgenticBridge` (`{ id, ok, result, error }`).
 */
export function normalizeResidentResponse(raw: unknown): ResidentIpcResponse {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Malformed UDS response');
  }
  const obj = raw as Record<string, unknown>;
  const id = typeof obj.id === 'string' ? obj.id : 'unknown';
  const latencyMs = typeof obj.latencyMs === 'number' ? obj.latencyMs : 0;

  if (obj.status === 'ok' || obj.status === 'error') {
    const isOk = obj.status === 'ok';
    return {
      ...(obj as unknown as ResidentIpcResponse),
      id,
      ok: typeof obj.ok === 'boolean' ? obj.ok : isOk,
      latencyMs,
    };
  }

  // J-Agent ResidentAgenticBridge wire shape: `{ id, ok: boolean, result?, error?: string, latencyMs }`
  const ok = Boolean(obj.ok);
  if (ok) {
    const resObj = obj.result;
    const isPong =
      typeof resObj === 'object' &&
      resObj !== null &&
      !Array.isArray(resObj) &&
      (resObj as Record<string, unknown>).pong === true;
    const extractedData =
      typeof resObj === 'object' &&
      resObj !== null &&
      !Array.isArray(resObj) &&
      'data' in resObj
        ? (resObj as Record<string, unknown>).data
        : resObj;

    return {
      id,
      ok: true,
      type: isPong ? 'pong' : 'dispatch_result',
      status: 'ok',
      data: extractedData,
      result: resObj,
      latencyMs,
    };
  }

  const rawErr = obj.error;
  const normalizedError =
    typeof rawErr === 'object' && rawErr !== null && !Array.isArray(rawErr)
      ? {
          code: typeof (rawErr as any).code === 'string' ? (rawErr as any).code : 'ERR_J_AGENT_BRIDGE',
          message: typeof (rawErr as any).message === 'string' ? (rawErr as any).message : 'Bridge error',
          status: typeof (rawErr as any).status === 'number' ? (rawErr as any).status : 500,
          details: (rawErr as any).details,
        }
      : {
          code: 'ERR_J_AGENT_BRIDGE',
          message: typeof rawErr === 'string' ? rawErr : 'Unknown J-Agent bridge error',
          status: 500,
        };

  return {
    id,
    ok: false,
    type: 'error',
    status: 'error',
    error: normalizedError,
    latencyMs,
  };
}

/**
 * Typed Unix Domain Socket IPC client for communicating with a `ResidentServer` or J-Agent Resident bridge using NDJSON framing.
 */
export class ResidentClient<TTools = any> {
  /** Phantom type carrier enabling `InferToolMap<typeof client>`. */
  declare readonly __toolMap?: InferToolMap<TTools> | undefined;
  private socket: net.Socket | null = null;
  private readonly socketPath: string;
  private readonly secret?: string | Uint8Array | undefined;
  private readonly defaultTimeoutMs: number;
  private readonly maxMessageBytes: number;
  /** Default tenant identifier embedded in generated session envelopes. */
  readonly defaultTenantId?: string | undefined;
  /** Default caller identifier embedded in generated session envelopes. */
  readonly defaultCallerId?: string | undefined;
  /** Default caller role embedded in generated session envelopes. */
  readonly defaultCallerRole?: Role | undefined;
  /** Default execution plane embedded in generated session envelopes and dispatches. */
  readonly defaultPlane?: ExecutionPlane | undefined;
  /** Outbound IPC wire framing format (`'flat'` J-TaaC or `'j-agent'` nested). */
  readonly wireFormat: 'flat' | 'j-agent';
  private readonly pendingRequests = new Map<string, PendingRequest>();
  private pendingChunks: Buffer[] = [];
  private pendingBytes = 0;
  private isConnected = false;
  private isConnecting = false;
  private connectPromise: Promise<void> | null = null;
  private connectReject: ((err: Error) => void) | null = null;

  /**
   * Configures a `ResidentClient` targeting `options.socketPath` (defaulting to `resolveJAgentResidentSocketPath`).
   */
  constructor(options: ResidentClientOptions = {}) {
    this.socketPath = options.socketPath ?? resolveJAgentResidentSocketPath(options.runtimeDir);
    this.secret = options.secret;
    this.defaultTimeoutMs = validateTimeoutMs(
      options.timeoutMs,
      'timeoutMs',
      DEFAULT_CLIENT_TIMEOUT_MS
    );
    this.maxMessageBytes = validateMaxMessageBytes(options.maxMessageBytes);
    this.defaultTenantId = options.tenantId;
    this.defaultCallerId = options.callerId;
    this.defaultCallerRole = options.callerRole;
    this.defaultPlane = options.plane;
    this.wireFormat = options.wireFormat ?? 'flat';
  }

  /**
   * Configured UDS socket path or Windows named pipe path targeted by this client.
   */
  get path(): string {
    return this.socketPath;
  }

  /**
   * Indicates whether the client currently holds an active connected socket.
   */
  get connected(): boolean {
    return this.isConnected;
  }

  /**
   * Connects to the Resident UDS server if not already connected.
   */
  async connect(): Promise<void> {
    if (this.isConnected && this.socket && !this.socket.destroyed) {
      return;
    }

    if (this.isConnecting && this.connectPromise) {
      return this.connectPromise;
    }

    validateSocketPathForPlatform(this.socketPath);

    this.isConnecting = true;
    this.pendingChunks = [];
    this.pendingBytes = 0;
    this.connectPromise = new Promise<void>((resolve, reject) => {
      let settled = false;
      const settleResolve = () => {
        if (settled) return;
        settled = true;
        this.connectReject = null;
        resolve();
      };
      const settleReject = (err: Error) => {
        if (settled) return;
        settled = true;
        this.connectReject = null;
        reject(err);
      };
      this.connectReject = settleReject;

      const socket = net.connect(this.socketPath);
      this.socket = socket;

      socket.on('connect', () => {
        if (this.socket !== socket || socket.destroyed) {
          socket.destroy();
          this.isConnecting = false;
          this.connectPromise = null;
          settleReject(new TaacError('ERR_UDS_DISCONNECTED', 'UDS client closed during connect', 503));
          return;
        }
        this.isConnected = true;
        this.isConnecting = false;
        settleResolve();
      });

      socket.on('data', (chunk) => {
        this.handleData(chunk);
      });

      socket.on('error', (err) => {
        if (this.isConnecting) {
          this.isConnecting = false;
          this.connectPromise = null;
          if (this.socket === socket) {
            this.socket = null;
          }
          settleReject(err);
        }
      });

      socket.on('close', () => {
        if (this.isConnecting) {
          this.isConnecting = false;
          this.connectPromise = null;
          settleReject(new TaacError('ERR_UDS_DISCONNECTED', 'UDS socket closed while connecting', 503));
        }
        this.handleClose();
      });
    });

    return this.connectPromise;
  }

  private handleClientFrameOverflow(): void {
    this.pendingChunks = [];
    this.pendingBytes = 0;
    const overflowErr = new TaacError(
      'ERR_FRAME_OVERFLOW',
      `Inbound UDS response exceeds maximum allowed frame size of ${this.maxMessageBytes} bytes`,
      400
    );
    for (const [, pending] of this.pendingRequests.entries()) {
      pending.cleanupSignal?.();
      clearTimeout(pending.timer);
      pending.reject(overflowErr);
    }
    this.pendingRequests.clear();
    if (this.socket && !this.socket.destroyed) {
      this.socket.destroy();
    }
    this.isConnected = false;
    this.socket = null;
  }

  private processInboundLine(lineBuffer: Buffer): void {
    const line = lineBuffer.toString('utf8').trim();
    if (line.length === 0) return;

    try {
      const response = normalizeResidentResponse(JSON.parse(line));
      const pending = this.pendingRequests.get(response.id);
      if (pending) {
        if (response.type === 'progress' && response.progress) {
          pending.onProgress?.(response.progress);
          return;
        }
        pending.cleanupSignal?.();
        clearTimeout(pending.timer);
        this.pendingRequests.delete(response.id);
        pending.resolve(response);
      }
    } catch {
      // Discard unparseable line
    }
  }

  /**
   * Parses incoming NDJSON chunks using chunk-list framing, enforces maxMessageBytes,
   * and fulfills correlated request promises.
   */
  private handleData(chunk: Buffer): void {
    let offset = 0;
    let newlineIdx: number;

    while ((newlineIdx = chunk.indexOf(0x0a, offset)) !== -1) {
      const head = chunk.subarray(offset, newlineIdx);
      const lineLength = this.pendingBytes + head.length;
      if (lineLength > this.maxMessageBytes) {
        this.handleClientFrameOverflow();
        return;
      }

      let lineBuffer: Buffer;
      if (this.pendingChunks.length === 0) {
        lineBuffer = head;
      } else {
        if (head.length > 0) this.pendingChunks.push(head);
        lineBuffer = Buffer.concat(this.pendingChunks, lineLength);
        this.pendingChunks = [];
        this.pendingBytes = 0;
      }

      offset = newlineIdx + 1;
      this.processInboundLine(lineBuffer);
      if (!this.socket || this.socket.destroyed) return;
    }

    if (offset < chunk.length) {
      const tail = chunk.subarray(offset);
      if (this.pendingBytes + tail.length > this.maxMessageBytes) {
        this.handleClientFrameOverflow();
        return;
      }
      this.pendingChunks.push(tail);
      this.pendingBytes += tail.length;
    }
  }

  private handleClose(): void {
    const pendingConnectReject = this.connectReject;
    this.connectReject = null;
    this.isConnected = false;
    this.isConnecting = false;
    this.connectPromise = null;
    this.socket = null;
    this.pendingChunks = [];
    this.pendingBytes = 0;

    if (pendingConnectReject) {
      pendingConnectReject(
        new TaacError('ERR_UDS_DISCONNECTED', 'UDS socket closed while connecting', 503)
      );
    }

    const error = new TaacError(
      'ERR_UDS_DISCONNECTED',
      'UDS socket connection was closed',
      503
    );

    for (const [, pending] of this.pendingRequests.entries()) {
      pending.cleanupSignal?.();
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pendingRequests.clear();
  }

  /**
   * Sends an IPC message (flat J-TaaC or nested J-Agent wire frame) and awaits its correlated response.
   */
  async send<TData = unknown>(
    message: CompatibleResidentIpcMessage,
    timeoutOrOptions: number | ResidentSendOptions = this.defaultTimeoutMs
  ): Promise<ResidentIpcResponse<TData>> {
    const sendOpts: ResidentSendOptions =
      typeof timeoutOrOptions === 'number'
        ? { timeoutMs: timeoutOrOptions }
        : timeoutOrOptions;
    const timeoutMs = validateTimeoutMs(sendOpts.timeoutMs, 'timeoutMs', this.defaultTimeoutMs);

    if (sendOpts.signal?.aborted) {
      throw TaacError.aborted('UDS request aborted before send');
    }

    await this.connect();

    const sock = this.socket;
    if (!sock || sock.destroyed) {
      throw new TaacError('ERR_UDS_DISCONNECTED', 'Client is not connected', 503);
    }

    const wantProgress = Boolean(sendOpts.onProgress);

    const isNestedFrame =
      typeof message === 'object' &&
      message !== null &&
      'payload' in message &&
      (message as unknown as Record<string, unknown>).envelope === undefined;

    let correlationId: string;
    let wireMessage: unknown;

    if (isNestedFrame) {
      const nested = message;
      correlationId =
        (typeof nested.id === 'string' && nested.id.length > 0 ? nested.id : undefined) ??
        (typeof nested.payload?.id === 'string' && nested.payload.id.length > 0
          ? nested.payload.id
          : undefined) ??
        (typeof nested.payload?.requestId === 'string' && nested.payload.requestId.length > 0
          ? nested.payload.requestId
          : undefined) ??
        randomUUID();
      const nextPayload =
        wantProgress && !nested.payload?.streamProgress
          ? { ...nested.payload, streamProgress: true }
          : nested.payload;
      wireMessage = { id: correlationId, ...nested, payload: nextPayload };
    } else {
      const flat = message as ResidentIpcMessage;
      correlationId = flat.id;
      const streamProgress = Boolean(flat.streamProgress || wantProgress);
      if (this.wireFormat === 'j-agent') {
        wireMessage =
          flat.type === 'ping'
            ? { id: correlationId, type: 'ping', payload: {} }
            : flat.type === 'abort'
              ? {
                  id: correlationId,
                  type: 'abort',
                  payload: { targetId: flat.targetId ?? correlationId },
                }
              : {
                  id: correlationId,
                  type: flat.type,
                  payload: {
                    actionId: flat.toolId ?? flat.action ?? 'dispatch',
                    ...(flat.action !== undefined ? { action: flat.action } : {}),
                    ...(flat.toolId !== undefined ? { toolId: flat.toolId } : {}),
                    ...(flat.steps !== undefined ? { steps: flat.steps } : {}),
                    ...(streamProgress ? { streamProgress: true } : {}),
                    ...(flat.args !== undefined ? { args: flat.args } : {}),
                    ...(flat.undoToken !== undefined ? { undoToken: flat.undoToken } : {}),
                    ...(flat.dryRunApprovalToken !== undefined
                      ? { dryRunApprovalToken: flat.dryRunApprovalToken }
                      : {}),
                    ...(flat.idempotencyKey !== undefined
                      ? { idempotencyKey: flat.idempotencyKey }
                      : {}),
                    ...(flat.callerCredentials !== undefined
                      ? { callerCredentials: flat.callerCredentials }
                      : {}),
                    ...(flat.traceparent !== undefined ? { traceparent: flat.traceparent } : {}),
                    session: flat.envelope,
                    plane: flat.plane,
                  },
                };
      } else {
        wireMessage = streamProgress && !flat.streamProgress ? { ...flat, streamProgress: true } : flat;
      }
    }

    return new Promise<ResidentIpcResponse<TData>>((resolve, reject) => {
      let cleanupSignal: (() => void) | undefined;
      if (sendOpts.signal) {
        const onAbort = () => {
          if (sock && !sock.destroyed) {
            const abortFrame = JSON.stringify({
              id: randomUUID(),
              type: 'abort',
              targetId: correlationId,
            });
            sock.write(abortFrame + '\n');
          }
        };
        sendOpts.signal.addEventListener('abort', onAbort, { once: true });
        cleanupSignal = () => sendOpts.signal?.removeEventListener('abort', onAbort);
      }

      const timer = setTimeout(() => {
        cleanupSignal?.();
        this.pendingRequests.delete(correlationId);
        reject(
          new TaacError(
            'ERR_TIMEOUT',
            `IPC request '${correlationId}' timed out after ${timeoutMs} ms`,
            504
          )
        );
      }, timeoutMs);

      this.pendingRequests.set(correlationId, {
        resolve: resolve as (res: ResidentIpcResponse) => void,
        reject,
        timer,
        onProgress: sendOpts.onProgress,
        cleanupSignal,
      });

      const payload = JSON.stringify(wireMessage) + '\n';
      sock.write(payload, (err) => {
        if (err) {
          cleanupSignal?.();
          clearTimeout(timer);
          this.pendingRequests.delete(correlationId);
          reject(err);
        }
      });
    });
  }

  private resolveCallEnvelope(
    opts?: ResidentDispatchCallOptions,
    fallbackPlane: ExecutionPlane = 'plane-3'
  ): { envelope: CompatibleSessionEnvelope; plane: ExecutionPlane } {
    const plane = opts?.plane ?? this.defaultPlane ?? fallbackPlane;
    if (opts?.envelope) {
      return { envelope: opts.envelope, plane };
    }
    const envelope =
      this.wireFormat === 'j-agent'
        ? this.createJAgentEnvelope({
            ...(opts?.tenantId ? { tenantId: opts.tenantId } : {}),
            ...(opts?.callerId ? { userId: opts.callerId } : {}),
            ...(opts?.callerRole ? { userRole: opts.callerRole } : {}),
            plane,
          })
        : this.createEnvelope({
            ...(opts?.tenantId ? { tenantId: opts.tenantId } : {}),
            ...(opts?.callerId ? { callerId: opts.callerId } : {}),
            ...(opts?.callerRole ? { callerRole: opts.callerRole } : {}),
            plane,
          });
    return { envelope, plane };
  }

  /**
   * Typed zero-runtime-byte `dryRun` invocation using `InferToolMap<TTools>`.
   */
  async dryRunTool<K extends ToolIds<TTools>>(
    toolId: K,
    args: ToolInputById<TTools, K>,
    options?: ResidentDispatchCallOptions
  ): Promise<ResidentIpcResponse> {
    const { envelope, plane } = this.resolveCallEnvelope(options, 'plane-2');
    return this.send(
      {
        id: randomUUID(),
        type: 'dispatch',
        action: 'dryRun',
        toolId,
        args: args as Record<string, unknown>,
        ...(options?.idempotencyKey ? { idempotencyKey: options.idempotencyKey } : {}),
        ...(options?.callerCredentials !== undefined
          ? { callerCredentials: options.callerCredentials }
          : {}),
        ...(options?.traceparent !== undefined ? { traceparent: options.traceparent } : {}),
        plane,
        envelope,
      },
      options
    );
  }

  /**
   * Typed zero-runtime-byte `execute` invocation using `InferToolMap<TTools>`.
   */
  async executeTool<K extends ToolIds<TTools>>(
    toolId: K,
    args: ToolInputById<TTools, K>,
    options?: ResidentDispatchCallOptions
  ): Promise<ResidentIpcResponse<ToolOutputById<TTools, K>>> {
    const { envelope, plane } = this.resolveCallEnvelope(options, 'plane-2');
    return this.send<ToolOutputById<TTools, K>>(
      {
        id: randomUUID(),
        type: 'dispatch',
        action: 'execute',
        toolId,
        args: args as Record<string, unknown>,
        ...(options?.dryRunApprovalToken
          ? { dryRunApprovalToken: options.dryRunApprovalToken }
          : {}),
        ...(options?.idempotencyKey ? { idempotencyKey: options.idempotencyKey } : {}),
        ...(options?.callerCredentials !== undefined
          ? { callerCredentials: options.callerCredentials }
          : {}),
        ...(options?.traceparent !== undefined ? { traceparent: options.traceparent } : {}),
        plane,
        envelope,
      },
      options
    );
  }

  /**
   * Executes a multi-tool composite transaction over Mode 0660 UDS (`groupUndoToken` + `LIFO` rollback).
   */
  async executeTransaction(
    steps: readonly TypedTransactionBatchStep<TTools>[],
    options?: ResidentDispatchCallOptions
  ): Promise<ResidentIpcResponse<TransactionCommitReceipt<any>>> {
    const { envelope, plane } = this.resolveCallEnvelope(options, 'plane-2');
    const txArgs: Record<string, unknown> = {};
    if (options?.autoDryRun !== undefined) txArgs.autoDryRun = options.autoDryRun;
    if (options?.allowIrreversibleSteps !== undefined) {
      txArgs.allowIrreversibleSteps = options.allowIrreversibleSteps;
    }
    if (options?.idempotencyKey !== undefined) {
      txArgs.idempotencyKey = options.idempotencyKey;
    }
    return this.send<TransactionCommitReceipt<any>>(
      {
        id: randomUUID(),
        type: 'dispatch',
        action: 'transaction',
        steps: steps as readonly TransactionBatchStep[],
        ...(options?.idempotencyKey ? { idempotencyKey: options.idempotencyKey } : {}),
        ...(Object.keys(txArgs).length > 0 ? { args: txArgs } : {}),
        ...(options?.callerCredentials !== undefined
          ? { callerCredentials: options.callerCredentials }
          : {}),
        ...(options?.traceparent !== undefined ? { traceparent: options.traceparent } : {}),
        plane,
        envelope,
      },
      options
    );
  }

  /**
   * Reverses a single `undoToken` or composite `groupUndoToken` over Mode 0660 UDS.
   */
  async undoToken(
    undoToken: string,
    options?: ResidentDispatchCallOptions
  ): Promise<ResidentIpcResponse> {
    const { envelope, plane } = this.resolveCallEnvelope(options, 'plane-2');
    return this.send(
      {
        id: randomUUID(),
        type: 'dispatch',
        action: 'undo',
        undoToken,
        ...(options?.callerCredentials !== undefined
          ? { callerCredentials: options.callerCredentials }
          : {}),
        ...(options?.traceparent !== undefined ? { traceparent: options.traceparent } : {}),
        plane,
        envelope,
      },
      options
    );
  }

  /**
   * Queries the Zone A compact catalog (with optional bilingual / semantic query filtering < 250 tok).
   */
  async listCatalog(
    options?: ResidentDispatchCallOptions & {
      readonly query?: string | undefined;
      readonly maxTokens?: number | undefined;
      readonly limit?: number | undefined;
    }
  ): Promise<ResidentIpcResponse<string>> {
    const { envelope, plane } = this.resolveCallEnvelope(options, 'plane-3');
    const args: Record<string, unknown> = {};
    if (options?.query) args.query = options.query;
    if (options?.maxTokens !== undefined) args.maxTokens = options.maxTokens;
    if (options?.limit !== undefined) args.limit = options.limit;
    return this.send<string>(
      {
        id: randomUUID(),
        type: 'dispatch',
        action: 'list',
        ...(Object.keys(args).length > 0 ? { args } : {}),
        ...(options?.callerCredentials !== undefined
          ? { callerCredentials: options.callerCredentials }
          : {}),
        ...(options?.traceparent !== undefined ? { traceparent: options.traceparent } : {}),
        plane,
        envelope,
      },
      options
    );
  }

  /**
   * Sends a ping to verify socket responsiveness.
   */
  async ping(timeoutMs = this.defaultTimeoutMs): Promise<ResidentIpcResponse> {
    const validTimeoutMs = validateTimeoutMs(timeoutMs, 'timeoutMs', this.defaultTimeoutMs);
    const id = randomUUID();
    return this.send(
      {
        id,
        type: 'ping',
        plane: 'plane-3',
        envelope: {
          sessionId: 'ping',
          tenantId: 'ping',
          callerId: 'ping',
          callerRole: 'user',
          plane: 'plane-3',
          iat: Date.now(),
          exp: Date.now() + 60_000,
          nonce: randomUUID(),
          signature: '0'.repeat(64),
        },
      },
      validTimeoutMs
    );
  }

  /**
   * Convenience helper to create a flat J-TaaC signed session envelope using client secret.
   */
  createEnvelope(
    params: {
      sessionId?: string;
      tenantId?: string;
      callerId?: string;
      callerRole?: Role;
      plane?: ExecutionPlane;
      ttlMs?: number;
      metadata?: Record<string, unknown>;
    } = {}
  ): SignedSessionEnvelope {
    if (!this.secret) {
      throw new Error('Client secret is required to create a signed envelope');
    }
    const now = Date.now();
    const ttl = params.ttlMs ?? 60_000;
    return createSignedSessionEnvelopeSync(
      {
        sessionId: params.sessionId ?? randomUUID(),
        tenantId: params.tenantId ?? this.defaultTenantId ?? 'default-tenant',
        callerId: params.callerId ?? this.defaultCallerId ?? 'default-caller',
        callerRole: params.callerRole ?? this.defaultCallerRole ?? 'user',
        plane: params.plane ?? this.defaultPlane ?? 'plane-3',
        iat: now,
        exp: now + ttl,
        nonce: randomUUID(),
        ...(params.metadata !== undefined ? { metadata: params.metadata } : {}),
      },
      this.secret
    );
  }

  /**
   * Convenience helper to create a J-Agent nested `v: 1` signed session envelope using client secret.
   */
  createJAgentEnvelope(
    params: {
      sessionId?: string;
      tenantId?: string;
      userId?: string;
      callerId?: string;
      userRole?: Role;
      callerRole?: Role;
      plane?: ExecutionPlane;
      ttlMs?: number;
      metadata?: Record<string, unknown>;
    } = {}
  ): JAgentSignedSessionEnvelope {
    if (!this.secret) {
      throw new Error('Client secret is required to create a signed envelope');
    }
    const now = Date.now();
    const ttl = params.ttlMs ?? 60_000;
    const explicitPlane = params.plane ?? this.defaultPlane;
    return createJAgentSessionEnvelopeSync(
      {
        sessionId: params.sessionId ?? randomUUID(),
        tenantId: params.tenantId ?? this.defaultTenantId ?? 'default-tenant',
        userId: params.userId ?? params.callerId ?? this.defaultCallerId ?? 'default-caller',
        userRole: params.userRole ?? params.callerRole ?? this.defaultCallerRole ?? 'user',
        ...(explicitPlane !== undefined ? { plane: explicitPlane } : {}),
        iat: now,
        exp: now + ttl,
        nonce: randomUUID(),
        ...(params.metadata !== undefined ? { metadata: params.metadata } : {}),
      },
      this.secret
    );
  }

  /**
   * Closes the client connection (including any in-progress connecting socket) and rejects any pending promises.
   */
  async close(): Promise<void> {
    const sock = this.socket;
    if (sock && !sock.destroyed) {
      if (this.isConnecting || !this.isConnected) {
        sock.destroy();
      } else {
        await new Promise<void>((resolve) => {
          sock.end(() => {
            sock.destroy();
            resolve();
          });
        });
      }
    }
    this.handleClose();
  }
}

/**
 * Factory helper to create and connect a ResidentClient.
 */
export async function createResidentClient<TTools = any>(
  options: ResidentClientOptions = {}
): Promise<ResidentClient<TTools>> {
  const client = new ResidentClient<TTools>(options);
  await client.connect();
  return client;
}
