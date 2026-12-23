// SPDX-License-Identifier: Apache-2.0
/**
 * J-Tech Tools-as-a-Core (J-TaaC) — Scale 2 Resident J-Agent UDS Wire Types
 *
 * Defines the wire schemas, session contracts, and server/client options for
 * the Mode 0660 Unix Domain Socket bridge between J-Agent and J-TaaC.
 */

import type {
  Role,
  CallerCredentialsSnapshot,
  ExecutionPlane,
  ExecutionReceipt,
  ExtendedToolContext,
  PiiSessionVault,
  Runtime,
  InferToolMap,
  ToolProgressEvent,
  TransactionBatchStep,
  TransactionCommitReceipt,
  ToolDefinition,
  RankedToolMatch,
} from '@j-tech-sa/taac';

/**
 * Structured state diff returned by dry-run previews (`before` and `after` snapshots, or `null`).
 */
export type DryRunDiff = {
  before: unknown;
  after: unknown;
} | null;

/**
 * Unsigned session envelope payload containing authentication and freshness claims (J-TaaC flat format).
 */
export interface SessionEnvelopePayload {
  readonly sessionId: string;
  readonly tenantId: string;
  readonly callerId: string;
  readonly callerRole: Role;
  readonly plane: ExecutionPlane;
  readonly iat: number; // Unix timestamp in ms
  readonly exp: number; // Unix timestamp in ms (exp - iat <= 60_000 ms)
  readonly nonce: string; // Unique cryptographic nonce
  readonly metadata?: Record<string, unknown> | undefined;
}

/**
 * Signed session envelope carrying the 64-hex HMAC-SHA256 signature over JCS(payload) (J-TaaC flat format).
 */
export interface SignedSessionEnvelope extends SessionEnvelopePayload {
  readonly signature: string; // 64-hex HMAC-SHA256
}

/**
 * Unsigned nested v: 1 session envelope payload as emitted by J-Agent Resident sidecar/bridge.
 */
export interface JAgentSessionEnvelopePayload {
  readonly v: 1;
  readonly sessionId: string;
  readonly userId: string;
  readonly userRole: Role;
  readonly tenantId: string;
  readonly plane?: ExecutionPlane | undefined;
  readonly iat: number; // Unix timestamp in ms
  readonly exp: number; // Unix timestamp in ms (exp - iat <= 60_000 ms)
  readonly nonce: string; // Unique cryptographic nonce
  readonly metadata?: Record<string, unknown> | undefined;
}

/**
 * Input payload accepted when creating a J-Agent nested `v: 1` signed session envelope (`v` defaults to `1`).
 */
export type JAgentSessionEnvelopeInput = Omit<JAgentSessionEnvelopePayload, 'v'> & {
  readonly v?: 1 | undefined;
  readonly [key: string]: unknown;
};

/**
 * J-Agent nested v: 1 signed session envelope carrying signature over RFC 8785 JCS of `payload`.
 */
export interface JAgentSignedSessionEnvelope {
  readonly payload: JAgentSessionEnvelopePayload;
  readonly signature: string; // 64-hex HMAC-SHA256 over canonicalizeJson(payload)
}

/**
 * Dual-compatible session envelope accepted across @j-tech-sa/taac-j-agent (flat J-TaaC or nested J-Agent v: 1).
 */
export type CompatibleSessionEnvelope = SignedSessionEnvelope | JAgentSignedSessionEnvelope;

/**
 * Canonical verified session claims returned after HMAC-SHA256, freshness, role, and plane validation.
 */
export type VerifiedSessionPayload = SessionEnvelopePayload;

/**
 * Supported inbound UDS IPC frame types for flat and nested Resident protocol messages.
 */
export type ResidentIpcMessageType = 'dispatch' | 'ping' | 'introspect' | 'abort' | 'tool.cancel';

/**
 * Supported dispatch actions routed by the Resident UDS server.
 */
export type ResidentIpcAction =
  | 'dryRun'
  | 'execute'
  | 'undo'
  | 'describe'
  | 'list'
  | 'catalog.route'
  | 'transaction'
  | 'transaction.execute';

/**
 * Inbound IPC message over Mode 0660 UDS (NDJSON line — J-TaaC flat format).
 */
export interface ResidentIpcMessage<TArgs = Record<string, unknown>> {
  readonly id: string; // Request correlation ID
  readonly type: ResidentIpcMessageType;
  readonly targetId?: string | undefined; // Used when type === 'abort'
  readonly action?: ResidentIpcAction | undefined;
  readonly toolId?: string | undefined;
  readonly steps?: readonly TransactionBatchStep[] | undefined;
  readonly undoToken?: string | undefined;
  readonly dryRunApprovalToken?: string | undefined;
  readonly idempotencyKey?: string | undefined;
  readonly streamProgress?: boolean | undefined;
  readonly args?: TArgs | undefined;
  readonly plane?: ExecutionPlane | undefined; // strictly 'plane-2' | 'plane-3' for dispatch
  readonly callerCredentials?: CallerCredentialsSnapshot | undefined;
  readonly traceparent?: string | undefined;
  readonly envelope?: CompatibleSessionEnvelope | undefined;
}

/**
 * Nested payload inside a J-Agent ResidentAgenticBridge IPC dispatch frame.
 */
export interface JAgentIpcDispatchPayload<TArgs = Record<string, unknown>> {
  readonly actionId?: string | undefined;
  readonly toolId?: string | undefined;
  readonly action?: ResidentIpcAction | string | undefined;
  readonly phase?: ResidentIpcAction | string | undefined;
  readonly dryRun?: boolean | undefined;
  readonly steps?: readonly TransactionBatchStep[] | undefined;
  readonly streamProgress?: boolean | undefined;
  readonly targetId?: string | undefined;
  readonly args?: TArgs | undefined;
  readonly callerCredentials?: CallerCredentialsSnapshot | undefined;
  readonly session?: CompatibleSessionEnvelope | undefined;
  readonly envelope?: CompatibleSessionEnvelope | undefined;
  readonly plane?: ExecutionPlane | undefined;
  readonly undoToken?: string | undefined;
  readonly dryRunApprovalToken?: string | undefined;
  readonly idempotencyKey?: string | undefined;
  readonly traceparent?: string | undefined;
  readonly id?: string | undefined;
  readonly requestId?: string | undefined;
}

/**
 * Inbound IPC message over Mode 0660 UDS matching J-Agent nested wire framing.
 */
export interface JAgentResidentIpcMessage<TArgs = Record<string, unknown>> {
  readonly id?: string | undefined;
  readonly type?: ResidentIpcMessageType | undefined;
  readonly payload: JAgentIpcDispatchPayload<TArgs>;
}

/**
 * Dual-compatible inbound IPC frame accepted by ResidentServer and dispatchResidentMessage.
 */
export type CompatibleResidentIpcMessage<TArgs = Record<string, unknown>> =
  | ResidentIpcMessage<TArgs>
  | JAgentResidentIpcMessage<TArgs>;

/**
 * Canonical normalized IPC request produced by normalizeResidentMessage.
 */
export interface NormalizedResidentMessage<TArgs = Record<string, unknown>> {
  readonly id: string;
  readonly type: 'dispatch' | 'ping' | 'abort';
  readonly targetId?: string | undefined;
  readonly action?: ResidentIpcAction | string | undefined;
  readonly toolId?: string | undefined;
  readonly steps?: readonly TransactionBatchStep[] | undefined;
  readonly streamProgress?: boolean | undefined;
  readonly undoToken?: string | undefined;
  readonly dryRunApprovalToken?: string | undefined;
  readonly idempotencyKey: string;
  readonly args?: TArgs | undefined;
  readonly plane?: ExecutionPlane | string | undefined;
  readonly callerCredentials?: CallerCredentialsSnapshot | undefined;
  readonly traceparent?: string | undefined;
  readonly envelope?: CompatibleSessionEnvelope | undefined;
  readonly wireFormat: 'flat' | 'j-agent';
}

/**
 * Structured error payload in ResidentIpcResponse.
 */
export interface ResidentIpcResponseError {
  readonly code: string;
  readonly message: string;
  readonly status: number;
  readonly details?: unknown | undefined;
}

/**
 * Outbound IPC response over Mode 0660 UDS (NDJSON line).
 * Carries both J-TaaC structured fields (`status`, `data`, `receipt`, `error`)
 * and J-Agent ResidentAgenticBridge fields (`ok`, `result`).
 */
export interface ResidentIpcResponse<TData = unknown> {
  readonly id: string; // Matching request ID
  readonly ok?: boolean | undefined; // J-Agent ResidentAgenticBridge boolean status (`status === 'ok'`)
  readonly type: 'dispatch_result' | 'pong' | 'error' | 'progress' | 'aborted';
  readonly status: 'ok' | 'error';
  readonly data?: TData | undefined;
  readonly result?: unknown; // J-Agent ResidentAgenticBridge result alias
  readonly receipt?: ExecutionReceipt | undefined;
  readonly transactionReceipt?: TransactionCommitReceipt<any> | undefined;
  readonly groupUndoToken?: string | undefined;
  readonly progress?: ToolProgressEvent | undefined;
  readonly diff?: DryRunDiff | undefined;
  readonly dryRunApprovalToken?: string | undefined;
  readonly error?: ResidentIpcResponseError | undefined;
  readonly latencyMs: number; // Measured server-side dispatch duration
}

/**
 * Options controlling tool router match limits and Zone A token budget caps.
 */
export interface ToolRouterOptions {
  readonly limit?: number | undefined;
  readonly maxTokens?: number | undefined;
}

/**
 * Semantic / MRL probe tool router port for 500+ enterprise tool catalogs.
 * Compatible with 128D Matryoshka linear probes (`~0.05 ms`) and bilingual BM25 ranking.
 */
export interface ToolRouterPort {
  readonly dimensions?: number | undefined;
  embed?(text: string): Promise<Float32Array | readonly number[]> | Float32Array | readonly number[];
  route(
    query: string,
    tools: readonly ToolDefinition<any, any, any, any>[],
    options?: ToolRouterOptions | undefined
  ): Promise<RankedToolMatch[]>;
}

/**
 * Options for configuring the Resident UDS Server (forward J-Agent -> J-TaaC app bridge).
 */
export interface ResidentServerOptions<TTools = any> {
  readonly runtime: Runtime<any>;
  readonly __toolMap?: InferToolMap<TTools> | undefined;
  readonly toolRouter?: ToolRouterPort | undefined;
  readonly appId?: string | undefined; // Used with resolveTaacAppSocketPath(appId ?? 'default') when socketPath omitted
  readonly runtimeDir?: string | undefined; // Optional runtime dir override for default socket path
  readonly socketPath?: string | undefined;
  readonly secret: string | Uint8Array;
  readonly previousSecrets?: readonly (string | Uint8Array)[] | undefined;
  readonly maxMessageBytes?: number | undefined; // default: 4 * 1024 * 1024 (4 MB), min: 1024
  readonly maxConnections?: number | undefined; // default: 128
  readonly socketIdleTimeoutMs?: number | undefined; // default: 60_000 ms
  readonly stopDrainTimeoutMs?: number | undefined; // default: 5_000 ms
  readonly clockSkewToleranceMs?: number | undefined; // default: 5_000 ms
  readonly maxTtlMs?: number | undefined; // default: 60_000 ms
  readonly nonceCacheCapacity?: number | undefined; // default: 10_000
  readonly piiVault?: PiiSessionVault | undefined;
  readonly contextOverrides?: Partial<ExtendedToolContext> | undefined;
  readonly allowedCredentialHeaders?: readonly string[] | undefined;
  readonly allowFrameCallerCredentials?: boolean | undefined; // default: false
  readonly allowCookieForwarding?: boolean | undefined; // default: false
}

/**
 * Options for configuring the Resident UDS Client (reverse J-TaaC -> J-Agent or test client).
 */
export interface ResidentClientOptions {
  readonly socketPath?: string | undefined; // Defaults to resolveJAgentResidentSocketPath(runtimeDir)
  readonly runtimeDir?: string | undefined;
  readonly secret?: string | Uint8Array | undefined;
  readonly tenantId?: string | undefined;
  readonly callerId?: string | undefined;
  readonly callerRole?: Role | undefined;
  readonly plane?: ExecutionPlane | undefined;
  readonly wireFormat?: 'flat' | 'j-agent' | undefined;
  readonly timeoutMs?: number | undefined; // default: 5_000 ms
  readonly maxMessageBytes?: number | undefined; // default: 4 * 1024 * 1024 (4 MB)
}

/**
 * Export descriptor for a tool's golden test fixture for deterministic workflow export.
 */
export interface GoldenTestFixtureDescriptor {
  readonly toolId: string;
  readonly version: string;
  readonly testName: string;
  readonly summary?: string | undefined;
  readonly input: unknown;
  readonly output?: unknown | undefined;
  readonly verifyUndo: boolean;
  readonly mutates: boolean;
  readonly plane: ExecutionPlane;
}

/**
 * Options for 0-residue clean eject of Resident bridge.
 */
export interface EjectOptions {
  readonly hostId: string;
  readonly socketPath?: string | undefined;
  readonly shmDir?: string | undefined; // default: /dev/shm
  /**
   * Substring or `*`-wildcard glob patterns identifying shared workstation segments
   * or sockets that must be preserved untouched during clean eject.
   * Defaults to `DEFAULT_PRESERVE_PATTERNS`.
   */
  readonly preservePatterns?: readonly string[] | undefined;
}

/**
 * Result of clean eject operation.
 */
export interface EjectResult {
  readonly success: boolean;
  readonly unlinkedPaths: string[];
  readonly preservedPaths: string[];
}

/**
 * Trajectory eligibility determination for verified execution trace export.
 */
export interface TrajectoryEligibilityResult {
  readonly eligible: boolean;
  readonly reason?: string | undefined;
}
