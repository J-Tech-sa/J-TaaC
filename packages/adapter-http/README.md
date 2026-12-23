# `@j-tech-sa/taac-http`

> **Expose any `@j-tech-sa/taac` runtime as a typed Hono REST API, 100% offline OpenAPI 3.1.0 spec, SSE/NDJSON progress stream, and end-to-end typed browser client — with zero duplicate route handlers.**

`@j-tech-sa/taac-http` wraps `hono` behind a thin `< 200`-line seam and pairs it with a zero-`node:*`, browser-safe typed client (`createTaacClient<TTools>()`) powered by zero-byte `InferToolMap<TTools>` generics.

---

## Key Capabilities & Outcomes

- **Instant REST + Offline OpenAPI 3.1.0:** `createHttpAdapter(runtime, options)` mounts catalog discovery, OpenAPI 3.1.0 generation (`$0.00` external CDN calls), `dryRun`, `execute`, multi-tool `transactions`, and `undo` endpoints from your existing `Runtime`.
- **SSE & NDJSON Progress Streaming:** `POST /tools/:toolId/execute?stream=sse|ndjson` (or `Accept: text/event-stream` / `application/x-ndjson`) streams Saudi PDPL-scrubbed `ToolContext.reportProgress()` events and propagates client disconnect aborts into core `wrapScrubbedProgress` (`throwIfAborted(signal)`), halting mutating executions immediately with `499 ERR_ABORTED` and `0.0 B` raw PII leaked.
- **End-to-End TypeScript Client Inference & Minimal Browser Entrypoint:** `createTaacClient<BillingToolMap>(baseUrl)` (exported from both `@j-tech-sa/taac-http/client` for minimal browser client bundles without Hono server code and `@j-tech-sa/taac-http`) infers every `toolId`, input payload, and output receipt type at compile time with zero runtime overhead. Across `N = 4` paired full-stack scenarios (`16` runs, frozen `v0.3.0` receipt alongside archived `v0.2.0` UI styling tokens), `Pass (<= 1 repair)` rose `1/4 -> 3/4` on `gemini-3-flash-preview` (recorded as `gemini-3.8-flash` / fallback `gemini-3-flash-preview`) and `0/4 -> 3/4` on offline `J-Agent B1: 12B` (`0.0 B` WAN / `$0.00` COGS), with `Turn-1 Pass@1` at `1/4 (25.00%)` (`FS-03`, Control `0/4`); upfront guide tokens dropped `-43.30%`, while session `meanPromptTokens` grew `+188.8%` (`9,654.75 -> 27,885.50`) on Gemini and `+237.4%` (`8,249.00 -> 27,834.25`) on `12B`, and `12B` wall time rose `+23.66%` (`267.13 s -> 330.32 s`, `FS-01` `65.22% -> 0%`).
- **Distributed W3C `traceparent` & Single-Emission `403` Observation (`v0.7.0`):** Extracts validated inbound `traceparent` headers into `ToolContext`, giving `contextFactory` (`custom.traceparent`) precedence over the HTTP `traceparent` header and silently ignoring malformed values. `ClientRequestOptions.traceparent` and `RestProxyRequest.traceparent` (plus `defineHttpProxyTool`) propagate valid `traceparent` headers across REST and upstream proxy hops (`packages/adapter-http/src/client.ts` remains zero-`node:*`). Pre-runtime `auditor` `403` denials on `execute`, `transaction`, and `undo` emit exactly one scrubbed `ExecutionEvent` / error span. Targets **`hono ^4.13.28`**.
- **Fail-Closed Header, CSRF, SSRF & OpenAPI Security:** Rejects spoofed `x-caller-role`, `x-tenant-id`, `x-caller-id`, `x-recipient`, and `stepUpConfirmed` headers (`403 ERR_RBAC_DENIED`) unless authoritative claims are supplied via `contextFactory`, defaults `forwardCallerCredentials` to `false` (requiring explicit opt-in plus `allowedCredentialOrigins` and stripping `Cookie` / CSRF headers unless enabled), enforces `csrfProtection` + `application/json` on `POST` routes and `413` via `maxBodyBytes` (`1,048,576 B` default), protects outbound `defineHttpProxyTool` / `RestProxyPort` calls against IPv4/IPv6 CIDR SSRF, DNS rebinding, and oversized responses (`maxResponseBytes`), and enforces strict budgets (`maxSpecBytes`, `maxDepth`, `maxExpandedNodes`, `trustVendorExtensions: false`, Swagger 2.0 rejection) in `parseOpenApiToToolDrafts()`. Exports `44` curated symbols (`16` on `@j-tech-sa/taac-http/client`) with `100%` JSDoc (`0` `export *`).

---

## Installation

```bash
pnpm add @j-tech-sa/taac-http @j-tech-sa/taac hono
```

---

## Mounted HTTP Endpoints (Default `basePath: '/taac'`)

| Method & Path | Purpose | Highlights |
| :--- | :--- | :--- |
| `GET /taac/catalog` | Progressive tool directory | Supports `?mode=compact\|full` and `?q=...&limit=...&maxTokens=...` bilingual `AR/EN` BM25 filtering; filtered by caller RBAC role |
| `GET /taac/openapi.json` | Offline OpenAPI 3.1.0 spec | Compiled directly from Zod v4 & Standard JSON Schema v1 (`input` + `output` + security schemes) |
| `POST /taac/tools/:toolId/dry-run` | Side-effect-free preview | Returns `DryRunReceipt` + `dryRunApprovalToken` (with `preconditionStateHash`) |
| `POST /taac/tools/:toolId/execute` | Commit or stream execution | Enforces `dryRunApprovalToken`; supports `?stream=sse\|ndjson` + `AbortSignal` disconnect abort |
| `POST /taac/transactions` & `/transactions/execute` | Multi-tool composite saga | Executes `steps` atomically inside `TransactionScope`, emitting `groupUndoToken` (`LIFO` rollback) |
| `POST /taac/tools/:toolId/undo` & `POST /taac/undo` | Single or group rollback | Reverses single `undoToken` or composite `groupUndoToken` (enforces child-step RBAC) |

---

## Quickstart: Server Route & Browser Typed Client

### 1. Mount on Next.js App Router, Hono, or Node.js

```ts
import { createHttpAdapter } from '@j-tech-sa/taac-http';
import type { Role } from '@j-tech-sa/taac';
import { runtime } from './tools.js';

// Example session stub for local quickstarts — swap with verified JWT/cookie auth in production
async function getVerifiedSession(
  _req: Request
): Promise<{ tenantId: string; userId: string; role: Role }> {
  return { tenantId: 'tenant-demo', userId: 'operator-1', role: 'team' };
}

export const httpApp = createHttpAdapter(runtime, {
  basePath: '/api/taac',
  openApiTitle: 'Billing Tools API',
  openApiVersion: '1.0.0',
  maxBodyBytes: 1_048_576,
  // Authoritative session claims bound server-side (spoofed x-caller-* headers fail with 403)
  contextFactory: async (c) => {
    const session = await getVerifiedSession(c.req.raw);
    return {
      tenantId: session.tenantId,
      callerId: session.userId,
      callerRole: session.role,
      recipient: 'human', // Authoritative surface claim for authenticated UI sessions (use 'ai' for LLM routes)
    };
  },
});

export const GET = httpApp.fetch;
export const POST = httpApp.fetch;
```

### 2. Consume from Browser or Node with Full Type Inference (`@j-tech-sa/taac-http/client`, `0` `node:*` imports)

Import from `@j-tech-sa/taac-http/client` for minimal browser client bundles (zero Hono server code; `@j-tech-sa/taac-http` also re-exports `createTaacClient`):

```ts
import { createTaacClient } from '@j-tech-sa/taac-http/client';
import type { BillingToolMap } from './tools.js';

const client = createTaacClient<BillingToolMap>('/api/taac', {
  timeoutMs: 10_000,
});

const input = { accountId: 'acct-101', iban: 'SA4420000001234567891234' };

// 1. Discover catalog & OpenAPI spec
const compactCatalog = await client.getCatalog({ mode: 'compact', q: 'payout' });
const openApi = await client.getOpenApiSpec();

// 2. Preview -> Commit -> Rollback
const preview = await client.dryRun('billing.update_payout_iban', input);
const receipt = await client.execute('billing.update_payout_iban', input, {
  dryRunApprovalToken: preview.dryRunApprovalToken,
});

// 3. Stream progress events over SSE or NDJSON (single-use approval tokens require a fresh dryRun)
const streamPreview = await client.dryRun('billing.update_payout_iban', input);
const streamed = await client.executeStream('billing.update_payout_iban', input, {
  dryRunApprovalToken: streamPreview.dryRunApprovalToken,
  format: 'sse',
  onProgress: (ev) => console.log(ev.percent, ev.message),
});

if (receipt.undoToken) {
  await client.undo(receipt.undoToken);
}

// 4. Multi-tool turn transaction with automatic LIFO groupUndoToken rollback
const txReceipt = await client.executeTransaction(
  [{ toolId: 'billing.update_payout_iban', input }],
  { autoDryRun: true }
);
if (txReceipt.groupUndoToken) {
  await client.undo(txReceipt.groupUndoToken);
}

void compactCatalog;
void openApi;
void streamed;
```

---

## License & Repository

Licensed under **`Apache-2.0`** ([`./LICENSE`](./LICENSE) · [`./NOTICE`](./NOTICE)). Built in Saudi Arabia by **`J-Tech`** (`https://github.com/J-Tech-sa/J-TaaC`).
