// SPDX-License-Identifier: Apache-2.0
/**
 * J-TaaC Core Contracts and Types
 *
 * Domain-neutral reversible tool interfaces, RBAC role ranks,
 * execution receipts, and undo lifecycle states.
 * Zero LLM loops, zero vertical business schemas.
 */

import type { StandardTypedV1 } from '@standard-schema/spec';
import { WebCryptoProvider } from './crypto/web.ts';
import type { CryptoProvider } from './crypto/types.ts';
import type { DryRunFieldChange } from './engine/review.ts';
import type { CallerCredentialsPort } from './policy/credentials.ts';
import type { UndoRecordStatus } from './ledger/types.ts';

/** Canonical 4-tier RBAC role identifiers (`admin` > `team` > `user` > `auditor`). */
export type Role = 'admin' | 'team' | 'user' | 'auditor';

/** Null-prototype frozen lookup table mapping each RBAC `Role` to its numeric privilege rank. */
export const ROLE_RANKS: Readonly<Record<Role, number>> = Object.freeze(
  Object.assign(Object.create(null) as Record<Role, number>, {
    admin: 40,
    team: 30,
    user: 20,
    auditor: 15,
  })
);

export type { UndoRecord, UndoRecordStatus, UndoStatus, UndoLedger } from './ledger/types.ts';

/** Allowed execution planes for J-TaaC tools (`plane-2` admin/team, `plane-3` end-user; `plane-1` is reserved and rejected). */
export type ExecutionPlane = 'plane-2' | 'plane-3';

/** Outbound privacy projection surface controlling PII redaction or tokenization (`ai`, `human`, `mcp`, `uds`). */
export type RecipientSurface = 'ai' | 'human' | 'mcp' | 'uds';

/** Explicit mutating reversibility classification enforced at registration and execution time. */
export type ToolReversibility = 'reversible' | 'irreversible' | 'needs_undo_handler';

/** Security, approval, reversibility, and UI risk policy attached to a `ToolDefinition`. */
export interface ToolPolicy {
  /** Minimum role required to invoke this tool */
  minRole: Role;
  /** Whether dry-run preview is required before execution */
  requireDryRunBeforeExecute?: boolean | undefined;
  /** Audit logging classification tag */
  auditClassification?: string | undefined;
  /** Execution plane mapping ('plane-2': host admin/team, 'plane-3': host end-user; plane-1 is strictly forbidden) */
  plane?: ExecutionPlane | undefined;
  /** Explicit mutating reversibility contract ('reversible' | 'irreversible' | 'needs_undo_handler') */
  reversibility?: ToolReversibility | undefined;
  /** Marks a tool as scaffolded / awaiting full compensation implementation */
  scaffolded?: boolean | undefined;
  /** Explicit justification when a mutating tool cannot implement programmatic undo */
  irreversibleReason?: string | undefined;
  /** Whether high-stakes execution requires step-up verification (e.g. TOTP / supervisor attestation), even when reversible */
  requiresStepUp?:
    | boolean
    | ((input: any, ctx: ToolContext<any>) => boolean | Promise<boolean>)
    | undefined;
  /** Human-readable justification for step-up requirement */
  stepUpReason?: string | undefined;
  /** Optional default risk level hint for UI preview badges */
  riskLevel?: ('low' | 'medium' | 'high' | 'critical') | undefined;
}

/** Declared dependency port contract identifier and phantom port type marker. */
export interface PortContract<TPort = Record<string, any>> {
  readonly id: string;
  readonly summary?: string | undefined;
  readonly __portType?: TPort | undefined;
}

/**
 * Zero-cost isomorphic port contract declaration helper.
 */
export function definePort<TPort extends Record<string, any> = Record<string, any>>(
  descriptor: { id: string; summary?: string | undefined }
): PortContract<TPort> {
  return Object.freeze({
    id: descriptor.id,
    ...(descriptor.summary !== undefined ? { summary: descriptor.summary } : {}),
  });
}

/** Boot-time deterministic verification test case required on every `ToolDefinition`. */
export interface GoldenTest<TInput = any, TOutput = any, TPorts = any> {
  name: string;
  mockPorts?:
    | (() => TPorts & { computeStateHash?: ((input: any) => string | Promise<string>) | undefined })
    | undefined;
  input: TInput;
  expectOutput: (output: TOutput) => boolean | void;
  verifyUndo?: boolean | undefined;
}

/** Cooperative progress update emitted by a running tool via `ctx.reportProgress`. */
export interface ToolProgressEvent {
  readonly step?: string | undefined;
  readonly message?: string | undefined;
  readonly current?: number | undefined;
  readonly total?: number | undefined;
  readonly percent?: number | undefined;
  readonly timestampMs?: number | undefined;
  readonly data?: unknown;
}

/** Optional metadata provided alongside a binary blob upload. */
export interface BlobUploadMetadata {
  readonly filename?: string | undefined;
  readonly mimeType?: string | undefined;
  readonly fieldName?: string | undefined;
}

/** Content-addressed upload result returning a canonical `blob:sha256:<64hex>` handle. */
export interface BlobUploadResult {
  readonly handle: string;
  readonly sizeBytes: number;
  readonly mimeType?: string | undefined;
  readonly filename?: string | undefined;
}

/** Binary upload port contract for streaming or storing attachments without Base64 payloads. */
export interface BlobUploadPort {
  upload(bytes: Uint8Array, metadata?: BlobUploadMetadata | undefined): Promise<BlobUploadResult>;
}

/** Supported Auto-UI structured result presentation modes (`table`, `kv`, `cards`). */
export type UiOutputKind = 'table' | 'kv' | 'cards';

/** Column or field display definition within a `UiOutputDescriptor`. */
export interface UiOutputColumn {
  readonly key: string;
  readonly label: string;
  readonly labelAr?: string | undefined;
  readonly isPii?: boolean | undefined;
  readonly piiCategory?: string | undefined;
  readonly mono?: boolean | undefined;
}

/** Bilingual Auto-UI presentation descriptor for non-mutating queries and tool outputs. */
export interface UiOutputDescriptor {
  readonly kind: UiOutputKind;
  readonly title?: string | undefined;
  readonly titleAr?: string | undefined;
  readonly itemsPath?: string | undefined;
  readonly emptyMessage?: string | undefined;
  readonly emptyMessageAr?: string | undefined;
  readonly columns?: readonly UiOutputColumn[] | undefined;
}

/** Minimal OpenTelemetry-compatible span interface emitted by `TelemetryPort`. */
export interface TelemetrySpan {
  setAttribute(key: string, value: string | number | boolean): unknown;
  setAttributes?(attributes: Record<string, string | number | boolean>): unknown;
  setStatus?(status: { code: number; message?: string | undefined }): unknown;
  recordException?(exception: Error | string): unknown;
  end(): void;
}

/** Pluggable PDPL-safe observability port for spans, counters, and histograms. */
export interface TelemetryPort {
  startSpan(
    name: string,
    options?: { readonly attributes?: Record<string, string | number | boolean> | undefined }
  ): TelemetrySpan;
  recordCounter?(
    name: string,
    value: number,
    attributes?: Record<string, string | number | boolean>
  ): void;
  recordHistogram?(
    name: string,
    value: number,
    attributes?: Record<string, string | number | boolean>
  ): void;
}

/** Validated W3C Trace Context `traceparent` header components. */
export interface ParsedTraceparent {
  readonly version: string;
  readonly traceId: string;
  readonly parentId: string;
  readonly traceFlags: string;
  readonly sampled: boolean;
}

/** Execution lifecycle stage reported on structured `ExecutionEvent` records. */
export type ExecutionEventPhase = 'dryRun' | 'execute' | 'undo' | 'undo.group' | 'transaction';

/** Immutable, PDPL-safe structured observability event emitted once per execution stage. */
export interface ExecutionEvent {
  readonly traceId: string;
  readonly parentSpanId?: string | undefined;
  readonly toolId: string;
  readonly phase: ExecutionEventPhase;
  readonly role: Role | 'unknown';
  readonly tenantId: string;
  readonly latencyMs: number;
  readonly statusCode: number;
  readonly errorCode: string | null;
  readonly undoStatus: UndoRecordStatus | null;
  readonly replay?: boolean | undefined;
  readonly timestampMs: number;
}

/** Fail-safe observer callback invoked once upon stage completion (sync errors and rejections ignored). */
export type ExecutionEventHandler = (event: ExecutionEvent) => void | Promise<void>;

/** Authoritative execution context passed to `dryRun`, `execute`, and `undo` handlers. */
export interface ToolContext<TPorts = Record<string, any>> {
  tenantId: string;
  callerId: string;
  callerRole: Role;
  idempotencyKey: string;
  sessionId?: string | undefined;
  recipient?: RecipientSurface | undefined;
  dryRunApprovalToken?: string | undefined;
  /** Explicit step-up confirmation (e.g. RFC 6238 TOTP or supervisor attestation) for tools declaring requiresStepUp */
  stepUpConfirmed?: boolean | undefined;
  /** Explicit supervisor/human confirmation for irreversible mutating tools declaring irreversibleReason */
  irreversibleConfirmed?: boolean | undefined;
  /** Alias for explicit supervisor attestation on irreversible mutating tools */
  attestedIrreversible?: boolean | undefined;
  /** Cooperative cancellation signal propagated from HTTP, MCP, or Mode 0660 UDS */
  signal?: AbortSignal | undefined;
  /** Streaming progress emitter routed to SSE/NDJSON, MCP notifications/progress, or UDS frames */
  reportProgress?: ((event: ToolProgressEvent) => void | Promise<void>) | undefined;
  /** Validated W3C Trace Context `traceparent` header propagated across execution boundaries */
  traceparent?: string | undefined;
  /** Resolved 32-hex lowercase W3C trace identifier for cross-phase correlation */
  traceId?: string | undefined;
  /** Ephemeral non-serializable caller credentials for outbound REST proxy forwarding */
  callerCredentials?: CallerCredentialsPort | undefined;
  systemSecret?: string | Uint8Array | undefined;
  ports: TPorts;
  computeStateHash: (input: any) => Promise<string>;
  nowIso: () => string;
  nowMs: () => number;
}

/** Result returned by a tool's `execute` handler, including optional compensation payload. */
export interface ToolResult<TOutput = unknown> {
  data: TOutput;
  undoPayload?: unknown;
}

/** Structured blast-radius scope descriptor attached to a `DryRunReceipt` or confirmation challenge. */
export interface DryRunBlastRadius {
  scope: 'single_record' | 'host' | 'principal' | 'subnet' | 'tenant' | 'organization' | (string & {});
  estimatedImpactCount?: number | undefined;
  criticality?: 'low' | 'standard' | 'high' | 'tier0' | 'critical' | undefined;
  summary?: string | undefined;
}

/** Side-effect-free preview receipt emitted by `dryRunTool` with optional approval token and field diffs. */
export interface DryRunReceipt {
  canExecute: boolean;
  preconditionStateHash: string;
  dryRunApprovalToken?: string | undefined;
  summary?: string | undefined;
  riskLevel?: ('low' | 'medium' | 'high' | 'critical') | undefined;
  reversible?: boolean | undefined;
  reversibility?: ToolReversibility | undefined;
  scaffolded?: boolean | undefined;
  irreversibleReason?: string | undefined;
  requiresSupervisorConfirmation?: boolean | undefined;
  requiresStepUp?: boolean | undefined;
  stepUpReason?: string | undefined;
  affectedRecords?: number | undefined;
  blastRadius?: DryRunBlastRadius | undefined;
  diff?: {
    before: unknown;
    after: unknown;
  } | null | undefined;
  fieldChanges?: readonly DryRunFieldChange[] | undefined;
}

/** PDPL-scrubbed receipt emitted by `executeTool` containing hashes, output data, and optional `undoToken`. */
export interface ExecutionReceipt<TOutput = unknown> {
  tenantId: string;
  callerId: string;
  toolId: string;
  idempotencyKey: string;
  inputHash: string;
  outputHash: string;
  data: TOutput;
  undoToken?: string | undefined;
  executedAtUnixMs: number;
  replay?: boolean | undefined;
  readonly piiScrubbed: true;
  readonly plane: ExecutionPlane;
}

/** Complete contract describing a domain tool's schemas, policy, handlers, and boot-time goldenTests. */
export interface ToolDefinition<
  TInput = any,
  TOutput = any,
  TPorts = any,
  TId extends string = string,
> {
  id: TId;
  version: string;
  summary: string;
  /** Optional Arabic summary for bilingual catalogs and semantic routing */
  summaryAr?: string | undefined;
  /** Optional capability/domain tags for lexical and semantic routing */
  tags?: readonly string[] | undefined;
  /** Optional structured output display descriptor for non-mutating queries & results */
  outputDescriptor?: UiOutputDescriptor | undefined;
  mutates: boolean;
  ports?: Record<string, any> | undefined;
  policy: ToolPolicy;
  /** Optional top-level alias for policy.reversibility */
  reversibility?: ToolReversibility | undefined;
  /** Optional top-level alias for policy.scaffolded */
  scaffolded?: boolean | undefined;
  /** Optional top-level alias for policy.irreversibleReason */
  irreversibleReason?: string | undefined;
  input: any;
  output: any;
  dryRun?: ((input: TInput, ctx: ToolContext<TPorts>) => Promise<DryRunReceipt>) | undefined;
  execute: (input: TInput, ctx: ToolContext<TPorts>) => Promise<ToolResult<TOutput>>;
  undo?: ((undoPayload: any, ctx: ToolContext<TPorts>) => Promise<unknown>) | undefined;
  goldenTests?: GoldenTest<TInput, TOutput, TPorts>[] | undefined;
}

/** Extracts the validated output type from a Zod or Standard Schema v1 schema. */
export type InferSchemaOutput<TSchema> =
  TSchema extends StandardTypedV1<any, infer TOut>
    ? unknown extends TOut
      ? TSchema extends {
          readonly '~standard': { readonly validate: (value: unknown) => infer TRes };
        }
        ? Extract<Awaited<TRes>, { readonly value: any }> extends { readonly value: infer TVal }
          ? TVal
          : TOut
        : TOut
      : TOut
    : any;

/** Extracts the raw input type from a Zod or Standard Schema v1 schema. */
export type InferSchemaInput<TSchema> =
  TSchema extends StandardTypedV1<infer TIn, any>
    ? unknown extends TIn
      ? InferSchemaOutput<TSchema>
      : TIn
    : any;

/** Extracts the input type `TInput` from a `ToolDefinition`. */
export type InferToolInput<TTool> =
  TTool extends ToolDefinition<infer TInput, any, any, any> ? TInput : Record<string, unknown>;

/** Extracts the output type `TOutput` from a `ToolDefinition`. */
export type InferToolOutput<TTool> =
  TTool extends ToolDefinition<any, infer TOutput, any, any> ? TOutput : unknown;

/** Type-level contract entry mapping a tool's input, output, and mutability flag. */
export interface ToolContractEntry<
  TInput = any,
  TOutput = any,
  TMutates extends boolean = boolean,
> {
  readonly input: TInput;
  readonly output: TOutput;
  readonly mutates: TMutates;
}

/** Generic dictionary mapping tool IDs to their `ToolContractEntry` types. */
export type AnyToolMap = Record<string, ToolContractEntry<any, any, boolean>>;

/**
 * Zero-runtime-byte type helper mapping a tuple/array of `ToolDefinition`s, a `ToolRegistry`,
 * a `Runtime`, or a keyed record of `ToolDefinition`s into a typed `{ [toolId]: { input, output, mutates } }` map.
 */
export type InferToolMap<TTools> = 0 extends 1 & TTools
  ? AnyToolMap
  : '__toolMap' extends keyof TTools
    ? NonNullable<TTools['__toolMap']> extends AnyToolMap
      ? NonNullable<TTools['__toolMap']>
      : AnyToolMap
    : TTools extends readonly ToolDefinition<any, any, any, any>[]
      ? {
          readonly [T in TTools[number] as T['id']]: ToolContractEntry<
            InferToolInput<T>,
            InferToolOutput<T>,
            T['mutates']
          >;
        }
      : TTools extends Record<string, ToolDefinition<any, any, any, any>>
        ? {
            readonly [K in keyof TTools as TTools[K]['id'] extends string
              ? string extends TTools[K]['id']
                ? K & string
                : TTools[K]['id']
              : K & string]: ToolContractEntry<
              InferToolInput<TTools[K]>,
              InferToolOutput<TTools[K]>,
              TTools[K]['mutates']
            >;
          }
        : TTools extends AnyToolMap
          ? TTools
          : AnyToolMap;

/** Extracts the union of string tool IDs from a `ToolRegistry`, `Runtime`, or tool collection. */
export type ToolIds<TTools> = keyof InferToolMap<TTools> & string;

/** Resolves the input type for tool ID `K` within a `ToolRegistry`, `Runtime`, or tool map. */
export type ToolInputById<TTools, K extends string> =
  K extends keyof InferToolMap<TTools>
    ? NonNullable<InferToolMap<TTools>[K]> extends { readonly input: infer TIn }
      ? TIn
      : any
    : any;

/** Resolves the output type for tool ID `K` within a `ToolRegistry`, `Runtime`, or tool map. */
export type ToolOutputById<TTools, K extends string> =
  K extends keyof InferToolMap<TTools>
    ? NonNullable<InferToolMap<TTools>[K]> extends { readonly output: infer TOut }
      ? TOut
      : any
    : any;

/**
 * Type-safe contract helper to declare a ToolDefinition.
 * Automatically infers literal `id`, `input`, and `output` types from Zod / Standard Schema v1
 * when called without explicit type arguments, while remaining 100% compatible with explicit `<TInput, TOutput, TPorts>`.
 */
export function defineTool<
  TInputSchema extends StandardTypedV1<any, any>,
  TOutputSchema,
  TPorts = Record<string, any>,
  const TId extends string = string,
>(
  def: Omit<
    ToolDefinition<
      InferSchemaOutput<TInputSchema>,
      InferSchemaOutput<TOutputSchema>,
      TPorts,
      TId
    >,
    'input' | 'output' | 'goldenTests' | 'policy'
  > & {
    id: TId;
    input: TInputSchema;
    output: TOutputSchema;
    policy?: ToolPolicy | undefined;
    goldenTests?:
      | GoldenTest<
          InferSchemaInput<TInputSchema> | InferSchemaOutput<TInputSchema>,
          InferSchemaOutput<TOutputSchema>,
          TPorts
        >[]
      | undefined;
  }
): ToolDefinition<
  InferSchemaInput<TInputSchema>,
  InferSchemaOutput<TOutputSchema>,
  TPorts,
  TId
>;
export function defineTool<
  TInput = any,
  TOutput = any,
  TPorts = Record<string, any>,
  TId extends string = string,
>(
  def: Omit<ToolDefinition<TInput, TOutput, TPorts, TId>, 'policy'> & {
    policy?: ToolPolicy | undefined;
  }
): ToolDefinition<TInput, TOutput, TPorts, TId>;
export function defineTool(
  def: Omit<ToolDefinition<any, any, any, any>, 'policy'> & { policy?: ToolPolicy | undefined }
): ToolDefinition<any, any, any, any> {
  return {
    ...def,
    policy: def.policy ?? { minRole: def.mutates ? 'team' : 'user' },
  };
}

/**
 * Strict regex pattern for content-addressed SHA-256 blob handles.
 */
export const BLOB_HANDLE_REGEX = /^blob:sha256:[a-f0-9]{64}$/;

/**
 * Type guard for content-addressed blob handles.
 */
export function isValidBlobHandle(handle: unknown): handle is string {
  return typeof handle === 'string' && BLOB_HANDLE_REGEX.test(handle);
}

/**
 * Formats a 64-hex SHA-256 digest into a canonical blob handle.
 */
export function formatBlobHandle(sha256Hex: string): string {
  const clean = String(sha256Hex).toLowerCase().trim();
  if (!/^[a-f0-9]{64}$/.test(clean)) {
    throw new Error(`Invalid SHA-256 hex digest: expected 64 hex characters, got "${sha256Hex}"`);
  }
  return `blob:sha256:${clean}`;
}

/** Default maximum per-blob byte limit (`10 MiB`) for `createInMemoryBlobUploadPort`. */
export const DEFAULT_MAX_BLOB_BYTES = 10 * 1024 * 1024;

/** Default maximum cumulative byte limit (`50 MiB`) across stored blobs in `createInMemoryBlobUploadPort`. */
export const DEFAULT_MAX_TOTAL_BLOB_BYTES = 50 * 1024 * 1024;

/** Byte-size bounds for `createInMemoryBlobUploadPort`. */
export interface InMemoryBlobUploadPortOptions {
  readonly maxBytes?: number | undefined;
  readonly maxTotalBytes?: number | undefined;
}

function sanitizeInMemoryBlobFilename(filename?: string): string | undefined {
  if (typeof filename !== 'string') return undefined;
  const noCtrl = filename.replace(/[\u0000-\u001F\u007F]/g, '');
  const segments = noCtrl.split(/[\\/]/);
  const base = (segments[segments.length - 1] ?? '').replace(/^[.\s]+/, '').trim();
  if (!base || base === '.' || base === '..') return undefined;
  return base;
}

/**
 * Isomorphic in-memory `BlobUploadPort` computing content-addressed `blob:sha256:<64hex>` handles
 * without Base64 encoding or `node:*` imports.
 */
export function createInMemoryBlobUploadPort(
  crypto?: CryptoProvider,
  options?: InMemoryBlobUploadPortOptions
): BlobUploadPort & {
  getBytes(handle: string): Uint8Array | undefined;
  getMetadata(handle: string): BlobUploadMetadata | undefined;
  size(): number;
  clear(): void;
} {
  const maxBytes = options?.maxBytes ?? DEFAULT_MAX_BLOB_BYTES;
  const maxTotalBytes = options?.maxTotalBytes ?? DEFAULT_MAX_TOTAL_BLOB_BYTES;
  if (!Number.isFinite(maxBytes) || maxBytes <= 0) {
    throw new RangeError(`maxBytes must be a finite positive number, got ${maxBytes}`);
  }
  if (!Number.isFinite(maxTotalBytes) || maxTotalBytes <= 0) {
    throw new RangeError(`maxTotalBytes must be a finite positive number, got ${maxTotalBytes}`);
  }
  const provider = crypto ?? new WebCryptoProvider();
  const blobs = new Map<string, { bytes: Uint8Array; metadata?: BlobUploadMetadata | undefined }>();
  let totalBytes = 0;

  return {
    async upload(bytes: Uint8Array, metadata?: BlobUploadMetadata): Promise<BlobUploadResult> {
      if (bytes.byteLength > maxBytes) {
        throw new RangeError(
          `Blob size (${bytes.byteLength} bytes) exceeds maxBytes limit (${maxBytes} bytes)`
        );
      }
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      const digestHex = await provider.sha256(copy);
      const handle = formatBlobHandle(digestHex);
      const existing = blobs.get(handle);
      const nextTotalBytes = totalBytes - (existing ? existing.bytes.byteLength : 0) + copy.byteLength;
      if (nextTotalBytes > maxTotalBytes) {
        throw new RangeError(
          `Total stored blob bytes (${nextTotalBytes} bytes) exceeds maxTotalBytes limit (${maxTotalBytes} bytes)`
        );
      }
      const safeFilename = sanitizeInMemoryBlobFilename(metadata?.filename);
      const storedMetadata: BlobUploadMetadata | undefined = metadata
        ? {
            ...(metadata.mimeType !== undefined ? { mimeType: metadata.mimeType } : {}),
            ...(metadata.fieldName !== undefined ? { fieldName: metadata.fieldName } : {}),
            ...(safeFilename !== undefined ? { filename: safeFilename } : {}),
          }
        : undefined;
      blobs.set(handle, { bytes: copy, metadata: storedMetadata });
      totalBytes = nextTotalBytes;
      return {
        handle,
        sizeBytes: copy.byteLength,
        ...(storedMetadata?.mimeType !== undefined ? { mimeType: storedMetadata.mimeType } : {}),
        ...(storedMetadata?.filename !== undefined ? { filename: storedMetadata.filename } : {}),
      };
    },
    getBytes(handle: string): Uint8Array | undefined {
      const entry = blobs.get(handle);
      return entry ? new Uint8Array(entry.bytes) : undefined;
    },
    getMetadata(handle: string): BlobUploadMetadata | undefined {
      return blobs.get(handle)?.metadata;
    },
    size(): number {
      return blobs.size;
    },
    clear(): void {
      blobs.clear();
      totalBytes = 0;
    },
  };
}

