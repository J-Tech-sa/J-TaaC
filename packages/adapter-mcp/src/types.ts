// SPDX-License-Identifier: Apache-2.0
/**
 * @j-tech-sa/taac-mcp — Types and Contract Definitions
 *
 * Wire adapter contracts for Model Context Protocol (MCP) gateway.
 */

import type {
  Role,
  ExtendedToolContext,
  PiiSessionVault,
  DryRunBlastRadius,
} from '@j-tech-sa/taac';
import type { Server } from '@modelcontextprotocol/sdk/server/index.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';

/** Outbound response recipient surface controlling Saudi PDPL PII tokenization (`'mcp'` defaults to tokenized handles). */
export type McpRecipient = 'mcp' | 'ai' | 'uds' | 'human';

/** Authoritative per-request context overrides supplied by `contextFactory`. */
export type McpContextOverrides = Partial<ExtendedToolContext> & {
  /** Authoritative outbound recipient surface overriding the default `'mcp'` target. */
  recipient?: McpRecipient | undefined;
};

/** Fully resolved execution context passed to J-TaaC runtime operations over MCP. */
export type McpResolvedContext = ExtendedToolContext & {
  /** Resolved outbound recipient surface used for PII tokenization and receipt scrubbing. */
  recipient: McpRecipient;
};

/** Confirmation challenge descriptor passed to `onElicitConfirmation` or MCP `elicitation/create`. */
export interface McpElicitationChallenge {
  /** Challenge category (`'step_up'` supervisor authorization or `'irreversible'` action confirmation). */
  kind: 'step_up' | 'irreversible';
  /** Target J-TaaC tool identifier requiring confirmation. */
  toolId: string;
  /** Human-readable tool summary displayed in the confirmation prompt. */
  summary: string;
  /** Optional policy rationale for step-up supervisor approval. */
  stepUpReason?: string | undefined;
  /** Optional policy rationale explaining why the action cannot be undone. */
  irreversibleReason?: string | undefined;
  /** Optional risk level resolved from dry-run receipt or tool policy. */
  riskLevel?: ('low' | 'medium' | 'high' | 'critical') | undefined;
  /** Optional count of records affected by this action. */
  affectedRecords?: number | undefined;
  /** Optional structured blast-radius scope descriptor from the dry-run receipt. */
  blastRadius?: DryRunBlastRadius | undefined;
}

/** Configuration options for creating a `@j-tech-sa/taac-mcp` wire adapter. */
export interface McpAdapterOptions {
  /** Name of the MCP server advertised to clients (default: 'j-taac-mcp') */
  serverName?: string | undefined;
  /** Version of the MCP server advertised to clients (default: '0.4.0') */
  serverVersion?: string | undefined;
  /**
   * Tool exposure mode:
   * - 'progressive' (default): Exposes 5 meta-tools (taac_list_tools, taac_inspect_tool, taac_dry_run, taac_execute, taac_undo)
   * - 'direct': Projects all registered tools directly into tools/list
   * - 'both': Exposes both meta-tools and direct domain tools
   */
  mode?: 'progressive' | 'direct' | 'both' | undefined;
  /** Default tenant ID if omitted from contextFactory / verified claims (default: 'default') */
  defaultTenantId?: string | undefined;
  /** Default caller role if omitted from contextFactory / verified claims (default: 'user') */
  defaultCallerRole?: Role | undefined;
  /** Default caller ID if omitted from contextFactory / verified claims (default: 'mcp-client') */
  defaultCallerId?: string | undefined;
  /**
   * Explicitly opt in to trusting unverified MCP tool identity arguments
   * (`callerRole`, `tenantId`, `callerId`) for local development/testing.
   * Defaults to `false` (fail-closed `403 ERR_RBAC_DENIED` on any unverified claim;
   * `recipient: "human"` is ALWAYS rejected via unverified LLM args).
   */
  allowUnverifiedClaimsForDev?: boolean | undefined;
  /** Session ID for PII session vault binding */
  sessionId?: string | undefined;
  /** Custom PII session vault instance */
  piiVault?: PiiSessionVault | undefined;
  /** Optional custom clock resolver */
  nowMs?: (() => number) | undefined;
  /** Optional context factory supplying authoritative identity, role, tenant, recipient, ports, etc. */
  contextFactory?: ((req?: Request) => McpContextOverrides | Promise<McpContextOverrides>) | undefined;
  /** Expose `taac://catalog`, `taac://policies`, and `taac://tools/{toolId}` MCP Resources (default: true) */
  enableResources?: boolean | undefined;
  /** Enable MCP form elicitation challenges for step-up and irreversible confirmations (default: true) */
  enableElicitation?: boolean | undefined;
  /** Optional custom confirmation handler overriding wire `elicitation/create` when supplied */
  onElicitConfirmation?: ((challenge: McpElicitationChallenge) => boolean | Promise<boolean>) | undefined;
  /**
   * Opt-in forwarding of ephemeral caller credentials (`authorization`, and optionally allowlisted extra headers,
   * `cookie`, and CSRF headers) into `ctx.callerCredentials` (default: `false`).
   */
  forwardCallerCredentials?:
    | boolean
    | {
        readonly allowedHeaders?: readonly string[] | undefined;
        readonly includeCookie?: boolean | undefined;
        readonly includeCsrf?: boolean | undefined;
      }
    | undefined;
}

/** Running MCP adapter wrapping an `@modelcontextprotocol/sdk` `Server` over a J-TaaC runtime. */
export interface McpAdapter {
  /** Underlying `@modelcontextprotocol/sdk` `Server` instance. */
  readonly server: Server;
  /** Connects the MCP server to an arbitrary SDK `Transport`. */
  connect(transport: Transport): Promise<void>;
  /** Connects the MCP server to `StdioServerTransport` over process stdin/stdout. */
  startStdio(): Promise<void>;
  /** Closes the MCP server and underlying transport cleanly. */
  close(): Promise<void>;
}

/** Configuration options for stateful or stateless Streamable HTTP MCP gateways. */
export interface McpStreamableHttpOptions {
  /** Underlying MCP adapter options applied to sessions */
  adapterOptions?: McpAdapterOptions | undefined;
  /** Stateful session tracking via `mcp-session-id` header (default: true) */
  stateful?: boolean | undefined;
  /** Return `application/json` bodies instead of SSE streams where applicable */
  enableJsonResponse?: boolean | undefined;
  /** SSE keep-alive interval in ms (default: 0 — disabled for clean serverless/test shutdown) */
  keepAliveMs?: number | undefined;
  /** Custom CSPRNG session ID generator for stateful sessions */
  sessionIdGenerator?: (() => string) | undefined;
  /** Maximum concurrent stateful HTTP sessions before LRU eviction (default: 1024) */
  maxSessions?: number | undefined;
  /** Idle session TTL in milliseconds before lazy eviction on access (default: 1_800_000 = 30m) */
  sessionTtlMs?: number | undefined;
  /** Per-request authoritative context factory receiving the Web Standard Request */
  contextFactory?: ((req: Request) => McpContextOverrides | Promise<McpContextOverrides>) | undefined;
  /** Maximum HTTP request body size in bytes before rejecting with 413 Payload Too Large (default: 1_048_576 = 1 MB) */
  maxBodyBytes?: number | undefined;
  /** Interval in ms for background idle session reaping via unref() timer (default: min(sessionTtlMs, 60_000), min 10ms) */
  idleSweepIntervalMs?: number | undefined;
  /** Enforce Host and Origin header validation to block DNS rebinding attacks (default: true) */
  enableDnsRebindingProtection?: boolean | undefined;
  /** Allowlisted Host headers/hostnames when DNS rebinding protection is enabled (default: ['localhost', '127.0.0.1', '[::1]', '::1']) */
  allowedHosts?: readonly string[] | undefined;
  /** Allowlisted Origin headers when DNS rebinding protection is enabled (default: same-host http/https match) */
  allowedOrigins?: readonly string[] | undefined;
  /** Mount path when attaching to Hono-compatible routers (default: '/mcp') */
  path?: string | undefined;
  /**
   * Opt-in forwarding of ephemeral per-request HTTP credentials into `ctx.callerCredentials`
   * (default: `false`; cleared immediately after each request completes).
   */
  forwardCallerCredentials?:
    | boolean
    | {
        readonly allowedHeaders?: readonly string[] | undefined;
        readonly includeCookie?: boolean | undefined;
        readonly includeCsrf?: boolean | undefined;
      }
    | undefined;
}

/** Stateful or stateless Streamable HTTP MCP gateway managing session lifecycle, security guards, and request dispatch. */
export interface McpStreamableHttpGateway {
  /** Number of currently active stateful and stateless MCP sessions. */
  readonly activeSessionCount: number;
  /** Handles an incoming Web Standard `Request` and returns an MCP JSON or SSE `Response`. */
  handleRequest(req: Request): Promise<Response>;
  /** Terminates all active MCP sessions and stops idle sweep timers. */
  closeAll(): Promise<void>;
  /** Alias for `closeAll()`, terminating all active MCP sessions cleanly. */
  close(): Promise<void>;
  /** Alias for `closeAll()`, stopping the gateway cleanly. */
  stop(): Promise<void>;
}

/** Callable Web Standard HTTP handler function exposing the underlying `gateway` and close controls. */
export interface McpStreamableHttpHandler {
  /** Dispatches an incoming Web Standard `Request` through the underlying Streamable HTTP gateway. */
  (req: Request): Promise<Response>;
  /** Underlying `McpStreamableHttpGateway` instance. */
  readonly gateway: McpStreamableHttpGateway;
  /** Terminates all active MCP sessions and stops idle sweep timers. */
  closeAll(): Promise<void>;
  /** Alias for `closeAll()`, terminating all active MCP sessions cleanly. */
  close(): Promise<void>;
  /** Alias for `closeAll()`, stopping the gateway cleanly. */
  stop(): Promise<void>;
}

/** Minimal Hono-compatible router interface accepted by `mountMcpStreamableHttp`. */
export interface HonoMountableLike {
  /** Registers a catch-all HTTP route handler at `path` receiving `{ req: { raw } }`. */
  all(path: string, handler: (c: { req: { raw: Request } }) => Response | Promise<Response>): unknown;
}

/** Input arguments accepted by the progressive `taac_list_tools` meta-tool. */
export interface TaacListToolsArgs {
  /** Optional case-insensitive substring filter matched against tool ID and summaries. */
  filter?: string;
  /** Optional Arabic/English bilingual BM25 semantic query. */
  query?: string;
  /** Optional Zone A compact catalog token budget cap. */
  maxTokens?: number;
  /** Optional minimum required role filter. */
  minRole?: Role;
  /** Optional dev-only caller role claim (rejected unless `allowUnverifiedClaimsForDev` is enabled). */
  callerRole?: Role;
}

/** Input arguments accepted by the progressive `taac_inspect_tool` meta-tool. */
export interface TaacInspectToolArgs {
  /** Unique identifier of the tool whose Zone B JSON Schema and policy contract should be hydrated. */
  toolId: string;
}

/** Input arguments accepted by the progressive `taac_dry_run` meta-tool. */
export interface TaacDryRunArgs {
  /** Unique identifier of the tool to preview without side effects. */
  toolId: string;
  /** Structured input payload validated against the tool's input schema. */
  input: Record<string, unknown>;
  /** Optional idempotency key for deduplicated dry-run evaluation. */
  idempotencyKey?: string;
  /** Optional dev-only caller role claim (rejected unless `allowUnverifiedClaimsForDev` is enabled). */
  callerRole?: Role;
  /** Optional dev-only tenant ID claim (rejected unless `allowUnverifiedClaimsForDev` is enabled). */
  tenantId?: string;
  /** Optional dev-only caller ID claim (rejected unless `allowUnverifiedClaimsForDev` is enabled). */
  callerId?: string;
}

/** Single step entry inside a multi-step `taac_execute` composite transaction saga. */
export interface TaacTransactionStepArgs {
  /** Unique identifier of the tool to execute for this transaction step. */
  toolId: string;
  /** Structured input payload for this step. */
  input: Record<string, unknown>;
  /** Optional signed dry-run approval token satisfying precondition checks for this step. */
  dryRunApprovalToken?: string;
}

/** Input arguments accepted by the progressive `taac_execute` meta-tool (single tool or multi-step `steps` saga). */
export interface TaacExecuteArgs {
  /** Unique identifier of the tool for single-tool execution. */
  toolId?: string;
  /** Structured input payload for single-tool execution. */
  input?: Record<string, unknown>;
  /** Ordered steps for a multi-step composite transaction saga with LIFO rollback on failure. */
  steps?: TaacTransactionStepArgs[];
  /** Explicit opt-in permitting irreversible tool steps inside a composite transaction. */
  allowIrreversibleSteps?: boolean;
  /** Automatically compute dry-run precondition approvals per step when `true` (default: `false`). */
  autoDryRun?: boolean;
  /** Signed dry-run approval token emitted by `taac_dry_run`. */
  dryRunApprovalToken?: string;
  /** Optional idempotency key preventing duplicate mutation side effects. */
  idempotencyKey?: string;
  /** Optional dev-only caller role claim (rejected unless `allowUnverifiedClaimsForDev` is enabled). */
  callerRole?: Role;
  /** Optional dev-only tenant ID claim (rejected unless `allowUnverifiedClaimsForDev` is enabled). */
  tenantId?: string;
  /** Optional dev-only caller ID claim (rejected unless `allowUnverifiedClaimsForDev` is enabled). */
  callerId?: string;
}

/** Input arguments accepted by the progressive `taac_undo` meta-tool. */
export interface TaacUndoArgs {
  /** Signed `undoToken` or composite `groupUndoToken` emitted by `taac_execute`. */
  undoToken: string;
  /** Optional dev-only caller role claim (rejected unless `allowUnverifiedClaimsForDev` is enabled). */
  callerRole?: Role;
  /** Optional dev-only tenant ID claim (rejected unless `allowUnverifiedClaimsForDev` is enabled). */
  tenantId?: string;
  /** Optional dev-only caller ID claim (rejected unless `allowUnverifiedClaimsForDev` is enabled). */
  callerId?: string;
}
