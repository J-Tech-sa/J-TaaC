// SPDX-License-Identifier: Apache-2.0
/**
 * @j-tech-sa/taac-http — Types and Contract Definitions
 *
 * Wire adapter contracts for HTTP / REST & OpenAPI 3.1 gateway.
 */

import type {
  AnyToolMap,
  InferToolMap,
  Role,
  ToolIds,
  ToolInputById,
  ToolOutputById,
  ToolPolicy,
  ToolProgressEvent,
  TypedTransactionBatchStep,
  TransactionCommitReceipt,
  DryRunReceipt,
  ExecutionReceipt,
  ExtendedToolContext,
} from '@j-tech-sa/taac';
import type { Context } from 'hono';

/** Supported HTTP response recipient surface modes controlling Saudi PDPL PII scrubbing vs masking. */
export type HttpRecipient = 'ai' | 'human' | 'mcp' | 'uds';

/** Authoritative context overrides returned by {@link HttpAdapterOptions.contextFactory}. */
export type HttpContextOverrides = Partial<ExtendedToolContext> & {
  /** Authoritative recipient surface mode overriding header/body claims. */
  recipient?: HttpRecipient | undefined;
};

/** Options controlling which ephemeral caller credential headers are forwarded into `ctx.callerCredentials`. */
export interface ForwardCallerCredentialsOptions {
  /** Allowlisted request header names forwarded as ephemeral credentials. */
  readonly allowedHeaders?: readonly string[] | undefined;
  /** Whether to forward the inbound `cookie` header (default: `false`). */
  readonly includeCookie?: boolean | undefined;
  /** Whether to forward CSRF token headers (`x-csrf-token`, `x-xsrf-token`) (default: `false`). */
  readonly includeCsrf?: boolean | undefined;
}

/** Configuration options for {@link createHttpAdapter} and {@link generateOpenApiSpec}. */
export interface HttpAdapterOptions {
  /** Base path for mounted routes (default: '/taac') */
  basePath?: string | undefined;
  /** Title for OpenAPI 3.1 specification (default: 'J-TaaC HTTP API') */
  openApiTitle?: string | undefined;
  /** Version for OpenAPI 3.1 specification (default: '0.1.0') */
  openApiVersion?: string | undefined;
  /** Default tenant ID if omitted from contextFactory / verified claims (default: 'default') */
  defaultTenantId?: string | undefined;
  /** Default caller role if omitted from contextFactory / verified claims (default: 'user') */
  defaultCallerRole?: Role | undefined;
  /** Default caller ID if omitted from contextFactory / verified claims (default: 'anonymous') */
  defaultCallerId?: string | undefined;
  /** Default recipient mode if omitted from contextFactory / verified claims (default: 'ai') */
  defaultRecipient?: HttpRecipient | undefined;
  /**
   * Explicitly opt in to trusting unverified HTTP claim headers/body fields
   * (`x-caller-role`, `x-tenant-id`, `x-recipient`, `x-caller-id`) for local development/testing.
   * Defaults to `false` (fail-closed `403 ERR_RBAC_DENIED` on any unverified claim).
   */
  allowUnverifiedClaimsForDev?: boolean | undefined;
  /** Optional custom precondition state hash resolver */
  computeStateHash?: ((input: unknown, c: Context) => Promise<string> | string) | undefined;
  /** Optional context factory supplying authoritative identity, role, tenant, recipient, ports, etc. */
  contextFactory?: ((c: Context) => HttpContextOverrides | Promise<HttpContextOverrides>) | undefined;
  /**
   * Opt-in forwarding of ephemeral caller credentials (`authorization`, and optionally allowlisted extra headers,
   * `cookie`, and CSRF headers) into `ctx.callerCredentials` (default: `false`).
   * Pass `true` or `{ allowedHeaders, includeCookie, includeCsrf }` to opt in.
   */
  forwardCallerCredentials?: boolean | ForwardCallerCredentialsOptions | undefined;
  /** Maximum request body size in bytes before rejecting with 413 Payload Too Large (default: 1_048_576 = 1 MB) */
  maxBodyBytes?: number | undefined;
  /** Allowed browser Origin values for cross-origin POST requests (e.g., ['https://app.example.com']) */
  allowedOrigins?: readonly string[] | undefined;
  /** Enable Origin / Sec-Fetch-Site CSRF protection on POST routes (default: true) */
  csrfProtection?: boolean | undefined;
  /** Redact raw messages and details on HTTP 5xx responses to 'Internal server error' (default: false) */
  redactInternalErrors?: boolean | undefined;
}

/** Per-request headers, identity claims, cancellation, and size options for {@link TaacHttpClient}. */
export interface ClientRequestOptions {
  /** Tenant identifier sent in `x-tenant-id`. */
  tenantId?: string | undefined;
  /** Caller identifier sent in `x-caller-id`. */
  callerId?: string | undefined;
  /** Caller RBAC role sent in `x-caller-role`. */
  callerRole?: Role | undefined;
  /** Idempotency key sent in `idempotency-key`. */
  idempotencyKey?: string | undefined;
  /** Cryptographic dry-run approval token sent in `x-dryrun-approval-token`. */
  dryRunApprovalToken?: string | undefined;
  /** Target recipient surface sent in `x-recipient`. */
  recipient?: 'ai' | 'human' | 'mcp' | 'uds' | undefined;
  /** Optional session identifier sent in `x-session-id`. */
  sessionId?: string | undefined;
  /** Optional W3C `traceparent` header sent for distributed trace correlation. */
  traceparent?: string | undefined;
  /** Additional custom request headers merged into the HTTP call. */
  headers?: Record<string, string> | undefined;
  /** Optional `AbortSignal` to cancel the HTTP request or active stream. */
  signal?: AbortSignal | undefined;
  /** Request timeout in milliseconds before aborting with `504 ERR_TIMEOUT`. */
  timeoutMs?: number | undefined;
  /** Maximum response size in bytes before aborting with 502 ERR_PAYLOAD_TOO_LARGE (default: 10_485_760 = 10 MB) */
  maxResponseBytes?: number | undefined;
}

/** Options for {@link TaacHttpClientCommon} / `execute()` requests. */
export interface ExecuteOptions extends ClientRequestOptions {
  /** Cryptographic dry-run approval token authorizing a mutating tool execution. */
  dryRunApprovalToken?: string | undefined;
  /** Caller-supplied idempotency key for replay deduplication. */
  idempotencyKey?: string | undefined;
}

/** Options for streaming tool execution via `executeStream()` over NDJSON or SSE. */
export interface ExecuteStreamOptions extends ExecuteOptions {
  /** Streaming wire format (`'ndjson'` default or `'sse'`). */
  format?: 'ndjson' | 'sse' | undefined;
  /** Callback invoked for each PDPL-scrubbed progress frame emitted by the tool. */
  onProgress?: ((event: ToolProgressEvent) => void) | undefined;
}

/** Options for multi-tool composite turn execution via `executeTransaction()`. */
export interface TransactionClientOptions extends ClientRequestOptions {
  /** Explicitly authorize irreversible steps within the multi-tool transaction. */
  allowIrreversibleSteps?: boolean | undefined;
  /** Automatically execute dry-run previews for steps requiring dry-run approval. */
  autoDryRun?: boolean | undefined;
}

/** Client initialization options for {@link createTaacClient}. */
export interface TaacClientOptions extends ClientRequestOptions {
  /** Base path for mounted routes (default: '/taac') */
  basePath?: string | undefined;
  /** Custom Fetch API implementation (for Hono `app.request()` testing or custom transports). */
  fetch?: ((input: string | URL | Request, init?: RequestInit) => Promise<Response>) | undefined;
}

/** Metadata summary of an authorized tool returned in {@link CatalogResponse}. */
export interface CatalogToolSummary {
  /** Unique tool identifier. */
  id: string;
  /** Semantic tool version string. */
  version: string;
  /** Concise English tool summary. */
  summary: string;
  /** Optional Arabic tool summary. */
  summaryAr?: string | undefined;
  /** Optional discovery tags. */
  tags?: readonly string[] | undefined;
  /** Whether executing this tool mutates external or persistent state. */
  mutates: boolean;
  /** Governance policy metadata (RBAC `minRole`, reversibility, risk level, plane). */
  policy: ToolPolicy;
}

/** Query parameters accepted by `GET /catalog` via {@link TaacHttpClientCommon.getCatalog}. */
export interface CatalogQueryOptions {
  /** Catalog serialization mode (`'compact'` Zone A text or `'full'` JSON metadata). */
  mode?: 'compact' | 'full' | undefined;
  /** Optional bilingual Arabic/English BM25 filter query. */
  q?: string | undefined;
  /** Optional Zone A token budget cap when filtering compact catalogs. */
  maxTokens?: number | undefined;
  /** Optional maximum number of matching tools to return. */
  limit?: number | undefined;
}

/** JSON payload returned by `GET /catalog` when `mode` is `'full'` or omitted. */
export interface CatalogResponse {
  /** List of tools authorized for the caller's RBAC role. */
  tools: CatalogToolSummary[];
  /** Total count of returned tools. */
  total: number;
  /** Caller RBAC role used to filter the catalog. */
  role?: Role | undefined;
}

/** JSON payload returned by `POST /undo` and `POST /tools/:toolId/undo`. */
export interface UndoResponse {
  /** Indicates the rollback completed successfully. */
  success: boolean;
  /** Single or composite group undo token that was reversed. */
  undoToken: string;
  /** Rollback status marker (`'UNDONE'`). */
  status: 'UNDONE';
}

/** Standard JSON error response payload emitted by the J-TaaC HTTP adapter. */
export interface HttpErrorPayload {
  /** Structured error details. */
  error: {
    /** Machine-readable J-TaaC or HTTP error code. */
    code: string;
    /** Scrubbed human-readable error message. */
    message: string;
    /** Optional structured validation or diagnostic details. */
    details?: unknown;
  };
}

/** Shared discovery, OpenAPI, transaction, and undo methods exposed on {@link TaacHttpClient}. */
export interface TaacHttpClientCommon<TTools = AnyToolMap> {
  /** Compile-time phantom property carrying the inferred tool map for `TTools`. */
  readonly __toolMap?: InferToolMap<TTools> | undefined;
  /** Fetches the RBAC-filtered tool catalog in JSON (`CatalogResponse`) or compact Zone A (`string`) mode. */
  getCatalog(
    query?: CatalogQueryOptions | 'compact' | 'full' | undefined,
    options?: ClientRequestOptions | undefined
  ): Promise<CatalogResponse | string>;
  /** Alias for getCatalog */
  listCatalog(
    query?: CatalogQueryOptions | 'compact' | 'full' | undefined,
    options?: ClientRequestOptions | undefined
  ): Promise<CatalogResponse | string>;
  /** Fetches the offline OpenAPI 3.1.0 specification JSON from `GET /openapi.json`. */
  getOpenApi(options?: ClientRequestOptions | undefined): Promise<Record<string, unknown>>;
  /** Alias for {@link getOpenApi}. */
  getOpenApiSpec(options?: ClientRequestOptions | undefined): Promise<Record<string, unknown>>;
  /** Executes a multi-step tool saga atomically via `POST /transactions`. */
  executeTransaction(
    steps: readonly TypedTransactionBatchStep<TTools>[],
    options?: TransactionClientOptions | undefined
  ): Promise<TransactionCommitReceipt<readonly ExecutionReceipt<any>[]>>;
  /** Reverses a single `undoToken` or composite `groupUndoToken` via `POST /undo` or `POST /tools/:toolId/undo`. */
  undo(
    undoToken: string,
    options?: (ClientRequestOptions & { toolId?: string | undefined }) | undefined
  ): Promise<UndoResponse>;
}

/** Strongly-typed HTTP client interface inferred from a concrete `TTools` map, tuple, or runtime. */
export interface TypedTaacHttpClient<TTools> extends TaacHttpClientCommon<TTools> {
  /** Performs a side-effect-free `dryRun` preview for a typed tool ID via `POST /tools/:toolId/dry-run`. */
  dryRun<K extends ToolIds<TTools>>(
    toolId: K,
    input: ToolInputById<TTools, K>,
    options?: ClientRequestOptions | undefined
  ): Promise<DryRunReceipt>;
  /** Executes a typed tool via `POST /tools/:toolId/execute` and returns its receipt. */
  execute<K extends ToolIds<TTools>>(
    toolId: K,
    input: ToolInputById<TTools, K>,
    options?: ExecuteOptions | undefined
  ): Promise<ExecutionReceipt<ToolOutputById<TTools, K>>>;
  /** Executes a typed tool with SSE or NDJSON progress streaming via `POST /tools/:toolId/execute?stream=...`. */
  executeStream<K extends ToolIds<TTools>>(
    toolId: K,
    input: ToolInputById<TTools, K>,
    options?: ExecuteStreamOptions | undefined
  ): Promise<ExecutionReceipt<ToolOutputById<TTools, K>>>;
}

/** Untyped fallback HTTP client interface used when `TTools` defaults to `AnyToolMap`. */
export interface UntypedTaacHttpClient extends TaacHttpClientCommon<AnyToolMap> {
  /** Performs a side-effect-free `dryRun` preview via `POST /tools/:toolId/dry-run`. */
  dryRun<TInput = unknown>(
    toolId: string,
    input: TInput,
    options?: ClientRequestOptions | undefined
  ): Promise<DryRunReceipt>;
  /** Executes a tool via `POST /tools/:toolId/execute` and returns its receipt. */
  execute<TInput = unknown, TOutput = unknown>(
    toolId: string,
    input: TInput,
    options?: ExecuteOptions | undefined
  ): Promise<ExecutionReceipt<TOutput>>;
  /** Executes a tool with SSE or NDJSON progress streaming via `POST /tools/:toolId/execute?stream=...`. */
  executeStream<TInput = unknown, TOutput = unknown>(
    toolId: string,
    input: TInput,
    options?: ExecuteStreamOptions | undefined
  ): Promise<ExecutionReceipt<TOutput>>;
}

/** Conditional HTTP client type resolving to {@link TypedTaacHttpClient} for known tool maps or {@link UntypedTaacHttpClient} otherwise. */
export type TaacHttpClient<TTools = AnyToolMap> = string extends ToolIds<TTools>
  ? UntypedTaacHttpClient
  : TypedTaacHttpClient<TTools>;
