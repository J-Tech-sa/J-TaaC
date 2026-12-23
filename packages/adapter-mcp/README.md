# `@j-tech-sa/taac-mcp`

> **Cut MCP schema token usage by ~87% and eliminate raw PII leakage across Claude Desktop, Cursor, Windsurf, OpenAI, and Gemini over `stdio` and Streamable HTTP.**

`@j-tech-sa/taac-mcp` wraps the official `@modelcontextprotocol/sdk` behind a thin seam to expose any `@j-tech-sa/taac` runtime with progressive disclosure, automatic `ToolAnnotations`, `taac://` `Resources`, `notifications/progress`, and step-up / irreversible confirmation elicitation.

---

## Key Capabilities & Outcomes

- **~87% Smaller MCP Tool Payloads (`'progressive'` Mode Default):** Instead of dumping dozens of full JSON Schemas into every turn, `'progressive'` mode registers **`5` meta-tools** (`taac_list_tools`, `taac_inspect_tool`, `taac_dry_run`, `taac_execute` [single tool or multi-step `steps`], and `taac_undo`, plus `taac_transaction` / `taac_transaction_execute` call aliases). Use `'direct'` or `'both'` when direct `tools/list` projection is needed.
- **Automatic MCP `ToolAnnotations` & `taac://` `Resources`:** Every projected tool emits accurate `readOnlyHint`, `destructiveHint`, `idempotentHint`, and `openWorldHint: false` (`toToolAnnotations()`). `registerMcpResources()` exposes RBAC-filtered `taac://catalog` (`taac://catalog/zone-a` alias), `taac://policies`, and `taac://tools/{toolId}`.
- **W3C `traceparent` Precedence & Single-Emission `403` Observation (`v0.7.0`):** Resolves valid `traceparent` values strictly in order `contextFactory` > HTTP `traceparent` header > `_meta.traceparent` (silently ignoring malformed inputs). Pre-runtime RBAC, `auditor`, `undo`, step-up elicitation-declined, and irreversible elicitation-declined `403` rejections each emit exactly one PDPL-scrubbed `ExecutionEvent` / error span. Targets **`@modelcontextprotocol/sdk 1.32.3`**.
- **Streamable HTTP, DNS-Rebinding Guard, Progress Streaming & Cooperative Abort:** `createMcpStreamableHttpGateway()`, `createMcpStreamableHttpHandler()`, and `mountMcpStreamableHttp()` enable DNS-rebinding `Host`/`Origin` validation (`403` fail-closed default), bind stateful sessions (`mcp-session-id`) to canonical `JSON.stringify([tenantId, callerId])` owner keys, support concurrent SSE `notifications/cancelled` & `elicitation/create` POST replies, expose clean `close()` / `stop()` lifecycle shutdown with `unref()`ed idle `sessionTtlMs` reaping, enforce `413` `maxBodyBytes` caps, forward `notifications/progress`, and propagate `499 ERR_ABORTED` cooperative mid-progress cancellation. Exports `30` curated symbols with `100%` JSDoc (`0` `export *`).
- **Step-Up & Irreversible Confirmation Elicitation, `0.0 B` Raw PII & Paired Full-Stack Verification:** Mutating tools with `requiresStepUp` or `irreversibleReason`—as well as sensitive non-mutating (`mutates: false`) tools declaring `requiresStepUp`—trigger per-step `elicitation/create` confirmation prompts (or custom `onElicitConfirmation`), carrying scrubbed `riskLevel`, `affectedRecords`, and `blastRadius` metadata in `McpElicitationChallenge` (backed by a bounded TTL, SHA-256-keyed dry-run receipt cache that evicts on execution). Outbound responses default to `recipient: 'mcp'` (`pii_ref:<16hex>` tokens; unverified LLM args are blocked from requesting `recipient: 'human'`). Across `N = 4` paired full-stack scenarios (`16` runs), `Pass (<= 1 repair)` rose `1/4 -> 3/4` on `gemini-3-flash-preview` (recorded as `gemini-3.8-flash` / fallback `gemini-3-flash-preview`) and `0/4 -> 3/4` on offline `J-Agent B1: 12B` (`Turn-1 Pass@1`: `1/4` vs `0/4` Control); upfront guide tokens dropped `-43.30%`, while session `meanPromptTokens` grew `+188.8%` / `+237.4%` (`12B` wall time `+23.66%`, `FS-01` `65.22% -> 0%`).

---

## Installation

```bash
pnpm add @j-tech-sa/taac-mcp @j-tech-sa/taac @modelcontextprotocol/sdk
```

> **Note:** Server-side Node.js `>= 22.0.0` adapter.

---

## Quickstart: Local `stdio` & Hono / Next.js Streamable HTTP

### 1. Local `stdio` MCP Server

```ts
import { createMcpAdapter } from '@j-tech-sa/taac-mcp';
import { runtime } from './tools.js';

export async function startLocalMcpServer() {
  const mcp = createMcpAdapter(runtime, {
    serverName: 'billing-mcp',
    mode: 'progressive', // 'progressive' (default) | 'direct' | 'both'
    defaultCallerRole: 'user',
    enableResources: true,
    enableElicitation: true,
    contextFactory: async () => ({
      tenantId: 'tenant-prod',
      callerId: 'local-operator',
      callerRole: 'team',
    }),
  });

  await mcp.startStdio();
  return mcp;
}
```

### 2. Stateful / Stateless Streamable HTTP Gateway

```ts
import { Hono } from 'hono';
import {
  createMcpStreamableHttpGateway,
  mountMcpStreamableHttp,
  TAAC_CATALOG_RESOURCE_URI,
  TAAC_POLICIES_RESOURCE_URI,
} from '@j-tech-sa/taac-mcp';
import type { Role } from '@j-tech-sa/taac';
import { runtime } from './tools.js';

// Example session stub for local quickstarts — swap with verified JWT/cookie auth in production
async function getVerifiedMcpSession(
  _req: Request
): Promise<{ tenantId: string; userId: string; role: Role }> {
  return { tenantId: 'tenant-demo', userId: 'operator-1', role: 'team' };
}

// Option A: Mount directly onto a Hono application
const app = new Hono();
const mountedGateway = mountMcpStreamableHttp(app, runtime, {
  path: '/mcp',
  stateful: true,
  sessionTtlMs: 1_800_000, // 30m lazy TTL eviction
  maxBodyBytes: 1_048_576, // 413 Payload Too Large protection
  adapterOptions: {
    mode: 'progressive',
    defaultCallerRole: 'user',
  },
  contextFactory: async (req) => {
    const session = await getVerifiedMcpSession(req);
    return {
      tenantId: session.tenantId,
      callerId: session.userId,
      callerRole: session.role,
    };
  },
});

// Option B: Web-standard Request -> Response handler (Next.js App Router, Bun, Node)
export const gateway = createMcpStreamableHttpGateway(runtime, {
  stateful: false,
  enableJsonResponse: true,
  contextFactory: async (req) => {
    const session = await getVerifiedMcpSession(req);
    return { tenantId: session.tenantId, callerId: session.userId, callerRole: session.role };
  },
});

export const POST = (req: Request) => gateway.handleRequest(req);
export { mountedGateway, TAAC_CATALOG_RESOURCE_URI, TAAC_POLICIES_RESOURCE_URI };
```

---

## Security & Role Defaults

- **Fail-Closed Identity & Credential Opt-In:** `allowUnverifiedClaimsForDev` and `forwardCallerCredentials` both default to `false`; any LLM-supplied `callerRole`, `tenantId`, `callerId`, or `callerCredentials` injection is rejected with `403 ERR_RBAC_DENIED` unless verified via `contextFactory`.
- **Safe Default Role:** `defaultCallerRole` defaults strictly to `'user'`; `auditor` mutations fail closed (`403 ERR_FORBIDDEN`) across `taac_execute`, `taac_undo`, direct domain tools, and `taac://` `Resources`.

---

## License & Repository

Licensed under **`Apache-2.0`** ([`./LICENSE`](./LICENSE) · [`./NOTICE`](./NOTICE)). Built in Saudi Arabia by **`J-Tech`** (`https://github.com/J-Tech-sa/J-TaaC`).
