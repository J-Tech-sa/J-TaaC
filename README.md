<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="brand/assets/logo-cyan-rev.png">
    <source media="(prefers-color-scheme: light)" srcset="brand/assets/logo-cyan.png">
    <img alt="J-Tech — J-TaaC" src="brand/assets/logo-cyan.png" width="120">
  </picture>
</p>

<h1 align="center">J-TaaC</h1>

<p align="center">
  <strong>Tools-as-a-Core (<code>@j-tech-sa/taac</code>) — Sovereign AI-Ready Application SDK &amp; Reversible Tool Runtime</strong><br>
  <code>1</code> TypeScript contract -&gt; <code>5</code> synchronized surfaces · <code>0.0 B</code> raw PII &amp; default WAN egress · Apache-2.0
</p>

<p align="center">
  <a href="LICENSE"><img alt="License: Apache-2.0" src="brand/assets/badge-license.svg" height="20"></a>
  <a href="package.json"><img alt="Node.js >= 22" src="brand/assets/badge-node.svg" height="20"></a>
  <a href="tsconfig.base.json"><img alt="TypeScript Strict ESM" src="brand/assets/badge-typescript.svg" height="20"></a>
  <a href="SECURITY.md"><img alt="WAN Egress: 0.0 B" src="brand/assets/badge-wan.svg" height="20"></a>
  <br>
  <strong>English</strong> · <a href="README.ar.md">العربية</a> · <a href="https://github.com/J-Tech-sa/J-TaaC">GitHub</a> · <a href="https://github.com/J-Tech-sa/J-TaaC/discussions">Discussions</a> · <a href="https://starify.thej.sa/">Website</a>
</p>

---

## Contents

- [When to Use J-TaaC](#when-to-use-j-taac)
- [Why Developers Adopt @j-tech-sa/taac](#why-developers-adopt-j-tech-sataac)
- [Set Up J-TaaC With Your AI Agent](#set-up-j-taac-with-your-ai-agent)
- [Quickstart: Write 1 Tool, Ship All 5 Surfaces](#quickstart-write-1-tool-ship-all-5-surfaces)
- [Packages & Documentation](#packages--documentation)
- [Benchmarks at a Glance](#benchmarks-at-a-glance)
- [The J-Tech Ecosystem](#the-j-tech-ecosystem)
- [Security, Governance & License](#security-governance--license)

---

**Write `1` TypeScript tool -> get a typed REST API, OpenAPI 3.1 spec, ~90%-smaller MCP server (Claude / Cursor / OpenAI / Gemini), React & SolidJS UI forms, automatic PII masking/tokenization, and `dryRun -> execute -> undo` for ANY model.**

```bash
# Core contract & runtime (Required · Node.js >= 22 for @j-tech-sa/taac/node)
pnpm add @j-tech-sa/taac
# or with npm:
npm install @j-tech-sa/taac

# Add only the optional surface adapters your application uses:
#   @j-tech-sa/taac-http     — REST API + OpenAPI 3.1 + streaming + browser /client
#   @j-tech-sa/taac-mcp      — Low-token MCP server (stdio & Streamable HTTP)
#   @j-tech-sa/taac-ui       — Bilingual EN/AR review forms (/react, /solid, /headless)
#   @j-tech-sa/taac-j-agent  — Private local UDS bridge for on-premises J-Agent
```

> **Release Baseline:** **`v0.7.0`** · **`976` Passing Tests (`317` Suites · `951/951` workspace + `25/26` benchmark, `1` optional sibling skip, `0` failures)** · **`12 / 12` Release Gates `PASS`** (`0` pending) · **Zero Runtime Dependency on `J-Agent`** · **`0.0 B` Default WAN Egress** · **`5 / 5` Tarballs (`390,558 B`)** · **`https://github.com/J-Tech-sa/J-TaaC`**

---

## When to Use J-TaaC

- **Cut AI tool-schema prompt bloat by ~90%:** Publish a compact `<= 15`-token-per-tool index upfront (`607` `~chars/4 est.` tokens across `50` tools; `-87.18%` vs MCP, `-93.29%` vs OpenAPI over `10` turns) and hydrate full schemas only for the tool selected on the active turn.
- **Make AI actions safe, reversible, and compliant out of the box:** Enforce `dryRun -> execute -> undo` with optimistic TOCTOU state locks (`409 ERR_DRYRUN_STATE_DRIFT`), structured `DryRunReceipt.blastRadius` previews, multi-tool `LIFO` turn rollbacks (`groupUndoToken`), 4-tier RBAC (`admin > team > user > auditor`), `requiresStepUp` on both mutating and sensitive read-only (`mutates: false`) tools, and Saudi PDPL Article 29 `pii_ref:<16hex>` redaction (`0.0 B` raw PII leaked, including always-on AWS/JWT & opt-in network-indicator scrubbers).
- **Built-in zero-PII observability & W3C Trace Context (`v0.7.0`):** Configure `onExecutionEvent` alongside `TelemetryPort` to emit frozen, Saudi PDPL Article 29-scrubbed `ExecutionEvent` records across `dryRun`, `execute`, `undo`, `undo.group`, and `transaction` stages (including pre-span `403` RBAC/`auditor`/plane/elicitation denials), propagate `O(1)` ReDoS-safe W3C `traceparent` headers across REST, proxy, MCP, and Mode `0660` UDS with zero-allocation fast-path when unconfigured, and run on patched MIT dependencies (`hono ^4.13.28`, `@modelcontextprotocol/sdk 1.32.3`).
- **Define one contract that ships across 5 synchronized surfaces:** Project a single `defineTool()` definition to REST + OpenAPI 3.1, progressive/Streamable HTTP MCP, strict OpenAI function schemas, React 19 / SolidJS 1.9 / Headless Auto-UI, and 1-click on-premises `J-Agent` Mode `0660` UDS (`$0.00` token COGS).

### 30-Second Local Demo (examples/zatca-invoice-slice)

```bash
pnpm install --frozen-lockfile --ignore-scripts && pnpm build && PORT=4090 pnpm --filter @j-tech-sa/example-zatca-invoice-slice start
```

Starts an ephemeral local ZATCA Phase-2 Tags `1..9` invoice server exposing `/ui` (interactive `70/20/10` dashboard), `/taac` (REST), `/taac/openapi.json` (OpenAPI 3.1.0), and `/taac/catalog` (2-tier progressive catalog).

---

## Why Developers Adopt @j-tech-sa/taac

| What breaks without `J-TaaC` | What `1` `defineTool()` contract gives you | Verified Metric (`v0.7.0`) |
| :--- | :--- | :--- |
| **Bloated MCP & OpenAPI prompts** burn tokens on every turn | **~90% Smaller AI Tool Payloads (`2-Tier Progressive Catalog` + `500+` AR/EN Ranker):** Send a `<= 15`-token index upfront (`< 250` tokens filtered at `500+` tools) and hydrate full schemas only when invoked | **`607` tokens** (`~chars/4 est.`) for `50` tools; **`-87.18%`** vs MCP, **`-93.29%`** vs OpenAPI over `10` turns |
| **Multi-file glue & schema drift** across API, UI, and AI | **1 Source -> 5 Synchronized Surfaces + End-to-End Inference:** Zero-byte `InferToolMap<TTools>` generics across REST + OpenAPI 3.1.0 + Streamable HTTP/stdio MCP + React/Solid/Headless UI + `Mode 0660` UDS | **`-68.71%` fewer lines of code** (`83.3` vs `266.1` LoC); **`7/7 (100%)`** 5-surface `Pass@1` vs `0/7` DIY |
| **AI hallucinates destructive writes** with no rollback | **Single & Multi-Tool `dryRun -> execute -> undo` + TOCTOU Lock:** Diff & `blastRadius` previews, optimistic state-hash lock (`409`), single-use SQLite WAL `UndoToken`, `withTransaction()` `LIFO` `groupUndoToken`, & mutating/non-mutating `requiresStepUp` | **`100%`** TOCTOU lock & `LIFO` undo; **`5/5`** `τ-Bench` scenarios (`TAU-01..05`) vs **`0/5`** defaults |
| **Citizen/customer PII leaks** into LLM prompts & logs | **Bidirectional `pii_ref` Vault (`0.0 B` Raw PII):** Re-entrancy-safe `pii()` fields and `scrubFreeTextPii()` (including AWS/JWT by default & opt-in network indicators) emit opaque `pii_ref:<16hex>` tokens across AI, MCP, UDS, and SQLite WAL while detokenizing strictly in RAM | **`0.0 B`** raw PII leaked (vs `40–513 B`); **`100%`** multi-step chain completion |
| **Broken stubs & spoofed headers** slip past CI | **Boot-Time `goldenTests` + Fail-Closed Security:** In-memory `goldenTests` + `verifyUndo` execute at boot (`400 ERR_TOOL_UNVERIFIED`) and spoofed caller headers fail closed (`403 ERR_RBAC_DENIED`) | **`100%`** boot stub-catch rate (vs **`0%`** standard SDKs); **`0` header spoofs** accepted |

```mermaid
flowchart LR
    Contract["1 defineTool() Contract"] --> REST["REST + OpenAPI 3.1"]
    Contract --> MCP["Progressive / Streamable HTTP MCP"]
    Contract --> Schemas["Strict Function Schemas"]
    Contract --> UI["React 19 / SolidJS 1.9 / Headless Auto-UI"]
    Contract --> UDS["Mode 0660 UDS J-Agent Bridge"]

    REST --> Guards["PiiSessionVault · UndoLedger · goldenTests"]
    MCP --> Guards
    Schemas --> Guards
    UI --> Guards
    UDS --> Guards
```

---

## Set Up J-TaaC With Your AI Agent

Paste any prompt below into **Claude Code, Cursor, Antigravity, Windsurf, Codex, Copilot, or `J-Agent`** (governed by [`AGENTS.md`](AGENTS.md)):

- **Prompt 1 — Wrap an Existing App / OpenAPI Backend:**
  > Integrate `@j-tech-sa/taac`, `@j-tech-sa/taac/node` (`SqliteWalUndoLedger`), and `@j-tech-sa/taac-http` into this repo following `AGENTS.md`: wrap handlers with `defineTool()` + `definePort()` (or `parseOpenApiToToolDrafts()` + SSRF-guarded `createRestProxyPort()`), implement `dryRun -> execute -> undo` with ID-scoped `computeStateHash`, tag sensitive fields with `pii()` (Saudi PDPL Article 29), attach deterministic `goldenTests` (`verifyUndo: true`), mount `createHttpAdapter(runtime, { contextFactory })` with server-verified session claims (`allowUnverifiedClaimsForDev: false`), and verify tests pass.
- **Prompt 2 — Add a Low-Token, PII-Safe MCP Server:**
  > Add `@j-tech-sa/taac-mcp` wired to our shared `ToolRegistry`, `PiiSessionVault`, and `SqliteWalUndoLedger`: expose `stdio` (`createMcpAdapter(runtime, { mode: 'progressive' })`) and/or `createMcpStreamableHttpGateway(runtime, { stateful: true, contextFactory })` preserving `Host`/`Origin` DNS-rebinding `403` guards, register `taac://` resources with `registerMcpResources()`, and verify `0.0 B` raw PII leaks, `auditor` `403` blocks, and full `dryRun -> execute -> undo` round-trips.
- **Prompt 3 — Ship a Full-Stack Reversible Feature (API + MCP + Auto-UI):**
  > Build a reversible full-stack slice from one browser-safe `@j-tech-sa/taac` contract (`0` `node:*` imports, `InferToolMap`), serve it over `@j-tech-sa/taac-http` (`recipient: 'human'` for verified UI sessions) + `@j-tech-sa/taac-mcp` (`progressive`), and connect `createTaacClient()` (`@j-tech-sa/taac-http/client`) with `ToolActionFlow` (`@j-tech-sa/taac-ui/react` with `'use client';` or `@j-tech-sa/taac-ui/solid` with `jsxImportSource`), keeping `NEUTRAL_THEME` default and `0` keyboard-shortcut tags/listeners.

---

## Quickstart: Write 1 Tool, Ship All 5 Surfaces

### 1. Define Your Reversible Tool Once (`@j-tech-sa/taac`)

```ts
import {
  z,
  definePort,
  defineTool,
  pii,
  createRegistry,
  createRuntime,
  type ToolContext,
  type DryRunReceipt,
  type InferToolMap,
} from '@j-tech-sa/taac';
import { SqliteWalUndoLedger } from '@j-tech-sa/taac/node';

export interface BillingPorts {
  payouts: {
    getIban(accountId: string): Promise<string | null>;
    setIban(accountId: string, iban: string): Promise<void>;
  };
}

export const billingPorts = definePort<BillingPorts>({
  id: 'billing.ports',
  summary: 'Database/API port for customer payout destinations',
});

const PayoutIbanInputSchema = z.object({
  accountId: z.string().min(1).describe('Account ID'),
  iban: pii(
    z.string().regex(/^SA\d{2}[0-9A-Z]{20}$/i).describe('24-character Saudi IBAN'),
    { category: 'saudi_iban', redaction: 'tokenize' }
  ),
});

export const updatePayoutIbanTool = defineTool({
  id: 'billing.update_payout_iban',
  version: '1.0.0',
  summary: 'Update payout IBAN',
  mutates: true,
  policy: {
    minRole: 'team', // Enforces 4-tier RBAC: admin > team > user > auditor
    requireDryRunBeforeExecute: true,
    auditClassification: 'PAYOUT_DESTINATION_CHANGE',
    plane: 'plane-2',
  },
  input: PayoutIbanInputSchema,
  output: z.object({
    accountId: z.string(),
    iban: pii(z.string(), { category: 'saudi_iban', redaction: 'tokenize' }),
    updated: z.boolean(),
  }),
  dryRun: async (input, ctx: ToolContext<BillingPorts>): Promise<DryRunReceipt> => {
    const previousIban = await ctx.ports.payouts.getIban(input.accountId);
    return {
      canExecute: previousIban !== null,
      preconditionStateHash: await ctx.computeStateHash({ accountId: input.accountId, previousIban }),
      riskLevel: 'high',
      affectedRecords: 1,
      reversible: true,
      summary: `Update payout IBAN for account ${input.accountId}`,
      diff: { before: { iban: previousIban }, after: { iban: input.iban } },
    };
  },
  execute: async (input, ctx: ToolContext<BillingPorts>) => {
    const previousIban = await ctx.ports.payouts.getIban(input.accountId);
    await ctx.ports.payouts.setIban(input.accountId, input.iban);
    return {
      data: { accountId: input.accountId, iban: input.iban, updated: true },
      undoPayload: { accountId: input.accountId, previousIban },
    };
  },
  undo: async (
    undoPayload: { accountId: string; previousIban: string | null },
    ctx: ToolContext<BillingPorts>
  ) => {
    if (undoPayload.previousIban !== null) {
      await ctx.ports.payouts.setIban(undoPayload.accountId, undoPayload.previousIban);
    }
  },
  goldenTests: [
    {
      name: 'updates-and-rolls-back-iban-in-memory',
      mockPorts: () => {
        const db = new Map([['acct-101', 'SA0380000000608010167519']]);
        return {
          payouts: {
            getIban: async (id: string) => db.get(id) ?? null,
            setIban: async (id: string, iban: string) => { db.set(id, iban); },
          },
          computeStateHash: async (inp: { accountId: string }) =>
            `${inp.accountId}:${db.get(inp.accountId) ?? 'null'}`,
        };
      },
      input: { accountId: 'acct-101', iban: 'SA4420000001234567891234' },
      expectOutput: (out) => out.updated === true,
      verifyUndo: true,
    },
  ],
});

const ibans = new Map<string, string>([['acct-101', 'SA0380000000608010167519']]);
export const registry = await createRegistry({ tools: [updatePayoutIbanTool] });
export type BillingToolMap = InferToolMap<typeof registry>;
export const runtime = createRuntime({
  registry,
  undoLedger: new SqliteWalUndoLedger('./taac-undo.sqlite'),
  ports: {
    payouts: {
      getIban: async (accountId: string) => ibans.get(accountId) ?? null,
      setIban: async (accountId: string, iban: string) => { ibans.set(accountId, iban); },
    },
  },
});
```

### 2. Project to All 5 Surfaces

- **REST + OpenAPI 3.1 & Typed Browser Client ([`@j-tech-sa/taac-http`](packages/adapter-http/README.md)):** Mount `createHttpAdapter(runtime, { basePath: '/api/taac', contextFactory })` on Hono, Next.js App Router, or Node, and call `createTaacClient<BillingToolMap>('/api/taac')` from `@j-tech-sa/taac-http/client` (`0` Hono/`node:*` imports) with `dryRun -> execute -> undo`, `?stream=sse|ndjson`, and `executeTransaction()`.

```ts
import { createHttpAdapter } from '@j-tech-sa/taac-http';
import { createTaacClient } from '@j-tech-sa/taac-http/client';
import { runtime, type BillingToolMap } from './tools.js';

export const httpApp = createHttpAdapter(runtime, {
  basePath: '/api/taac',
  // Replace verifySession() with your server-verified JWT/session resolver returning { tenantId, callerId, callerRole, recipient }
  contextFactory: async (c) => verifySession(c.req.raw), // Server-verified caller claims + recipient: 'human'
});
// Defaults to basePath '/taac' (matches the '/api/taac' suffix; pass { basePath: '' } if baseUrl uses a different prefix)
const client = createTaacClient<BillingToolMap>('/api/taac');
```

- **Progressive / Streamable HTTP MCP ([`@j-tech-sa/taac-mcp`](packages/adapter-mcp/README.md)):** Run `createMcpAdapter(runtime, { mode: 'progressive' }).startStdio()` for local IDE agents or `createMcpStreamableHttpGateway(runtime, { stateful: true, contextFactory })` with `5` meta-tools (`taac_list_tools`, `taac_inspect_tool`, `taac_dry_run`, `taac_execute`, `taac_undo`), `taac://` resources, DNS-rebinding `403` protection, and rich `elicitation/create` confirmation prompts (including sensitive `mutates: false` `requiresStepUp` tools and scrubbed `blastRadius` metadata).
- **Function Calling Schemas ([`@j-tech-sa/taac`](packages/core/README.md)):** Emit `<= 15`-token catalog entries via `toCompactCatalog(registry.listTools())` (or `< 250`-token AR/EN BM25 slices via `toFilteredCompactCatalog()`), then hydrate `toStrictOpenAiToolSchema(tool)` on demand.
- **React 19 / SolidJS 1.9 / Headless Auto-UI ([`@j-tech-sa/taac-ui`](packages/adapter-ui/README.md)):** Render `<ToolActionFlow />`, `<DryRunDiffCard />`, `<ToolOutputView />`, and `10/10` `components` slot overrides via `@j-tech-sa/taac-ui/react`, `@j-tech-sa/taac-ui/solid`, or `@j-tech-sa/taac-ui/headless`. Ships brand-neutral `NEUTRAL_THEME` by default (`0` CDN fetches, `0` keyboard shortcuts) alongside opt-in Carbon Black / Paper White presets, supports strict-CSP class-based styling (`stylingMode: 'classes'` + `toTaacUiStylesheet(theme, { includeVars, layer })` with unlayered default and optional `@layer` support, zero inline `style=` attributes for `style-src 'self'; style-src-attr 'none'`), and bridges `--jt-* -> --jd-* -> --taac-*` via `toTaacThemeCssVars()` so host applications defining `--jt-*` or legacy `--jd-*` CSS custom properties inherit surfaces, monochrome CTAs, adaptive sizing, typography, and RTL seamlessly with `0` external design-system dependency.

```tsx
import { toUiFormDescriptor, createToolFormController, ToolActionFlow, PRESET_THEMES } from '@j-tech-sa/taac-ui/react';
import { createTaacClient } from '@j-tech-sa/taac-http/client';
import { updatePayoutIbanTool, type BillingToolMap } from './tools.js';

const controller = createToolFormController({ tool: updatePayoutIbanTool, runtime: createTaacClient<BillingToolMap>('/api/taac') });
export const PayoutEditor = () => (
  <ToolActionFlow controller={controller} descriptor={toUiFormDescriptor(updatePayoutIbanTool)} theme={PRESET_THEMES.neutral} locale="en" />
);
```

- **1-Click On-Premises `J-Agent` UDS Bridge ([`@j-tech-sa/taac-j-agent`](packages/adapter-j-agent/README.md)):** Start `new ResidentServer({ runtime, appId: 'billing-app', secret }).start()` over Mode `0660` Unix Domain Sockets (`RFC 8785` JCS + `HMAC-SHA256`, `previousSecrets` rotation, `128D` MRL + BM25 routing) for `$0.00` token COGS and `0.0 B` WAN egress without editing tool contracts.

```ts
import { ResidentServer } from '@j-tech-sa/taac-j-agent';
import { runtime } from './tools.js';

const resident = new ResidentServer({ runtime, appId: 'billing-app', secret: process.env.TAAC_UDS_SECRET! });
await resident.start();
```

---

## Packages & Documentation

| Package / Directory | Role & Runtime Boundary | Tests | Documentation |
| :--- | :--- | :---: | :--- |
| **`@j-tech-sa/taac`** | Isomorphic core (`defineTool`, `definePort`, `InferToolMap`, `withTransaction`, `onExecutionEvent`, `parseTraceparent`, `PiiSessionVault`, bilingual BM25, compact/strict schemas) + `/node` (`SqliteWalUndoLedger`) | `310 / 310` (`125` suites) | [`packages/core/README.md`](packages/core/README.md) |
| **`@j-tech-sa/taac-http`** | Hono (`^4.13.28`) REST + offline OpenAPI 3.1.0 + `?stream=sse\|ndjson` + `traceparent` + SSRF-guarded `RestProxyPort` + browser `/client` | `109 / 109` (`49` suites) | [`packages/adapter-http/README.md`](packages/adapter-http/README.md) |
| **`@j-tech-sa/taac-mcp`** | `@modelcontextprotocol/sdk` (`1.32.3`) `stdio` + Streamable HTTP gateway (`progressive` / `direct` / `both`, `traceparent`, `taac://` resources, elicitation) | `98 / 98` (`32` suites) | [`packages/adapter-mcp/README.md`](packages/adapter-mcp/README.md) |
| **`@j-tech-sa/taac-ui`** | Framework-neutral root (`types`, `theme`, `mask`, `headless`, strict-CSP `stylingMode: 'classes'`) + isolated `/react`, `/solid` (SSR), and `/headless` | `86 / 86` (`18` suites) | [`packages/adapter-ui/README.md`](packages/adapter-ui/README.md) |
| **`@j-tech-sa/taac-j-agent`** | Mode `0660` UDS `ResidentServer` / `ResidentClient`, `RFC 8785` JCS + `HMAC-SHA256`, `traceparent`, `ToolRouterPort`, Clean Eject | `229 / 229` (`54` suites) | [`packages/adapter-j-agent/README.md`](packages/adapter-j-agent/README.md) |
| **`examples/zatca-invoice-slice`** | Complete Saudi ZATCA Phase-2 Tags `1..9` TLV + PDPL Article 29 reference app (`v0.1.0`) across REST, MCP, `/ui`, & UDS | `119 / 119` (`30` suites) | [`examples/zatca-invoice-slice/README.md`](examples/zatca-invoice-slice/README.md) |

**Operational, Architecture & Verification Guides:** [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) (5-surface compiler pipeline, browser/Node boundary, `PiiSessionVault`, `SqliteWalUndoLedger` CAS, Mode `0660` UDS & trust boundaries) · [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md) (Hono CORS/rate limits, Redis cluster `PiiVaultStorePort` & `UndoLedger`, offline `.tarballs/`, SemVer) · [`docs/TROUBLESHOOTING.md`](docs/TROUBLESHOOTING.md) (all `23` core `TAAC_ERROR_CODES`, transport/proxy/MCP/UDS diagnostics, strict-CSP UI, `--jt-*` / `--jd-*` CSS & RTL, `pnpm` overrides) · [`docs/BENCHMARKS.md`](docs/BENCHMARKS.md) · [`benchmarks/README.md`](benchmarks/README.md) · [`AGENTS.md`](AGENTS.md)

---

## Benchmarks at a Glance

Reproduced from [`benchmarks/world-sdk-shootout/index.ts`](benchmarks/world-sdk-shootout/index.ts) and recorded GPU evaluations under `benchmarks/results/` (`0.0 B` WAN, `$0.00` cloud API spend on local `12B`). See [`docs/BENCHMARKS.md`](docs/BENCHMARKS.md) for complete tables, paired `N = 4` full-stack runs, and methodology disclosures:

- **50-Tool World SDK Shootout (`~chars/4 est.`):** `607` upfront tokens (vs `6,062–11,575`), **`-87.18%`** vs MCP and **`-93.29%`** vs OpenAPI over `10` uncached turns, **`100%`** boot-time stub catch (`51` live `goldenTests` in `38.52 ms`), and **`5 / 5 PASS`** on adversarial `τ-Bench` (`TAU-01..05`) vs **`0 / 5`** out-of-the-box defaults on Hono/OpenAPI, MCP SDK, manual Zod, and DIY glue.
- **Live `B1: J-Star 12B` (`google/gemma-4-12b-it` over Mode `0660` UDS):** **`7 / 7 (100%)`** 5-surface `Pass@1` (`-68.71%` fewer LoC vs `0 / 7` DIY), **`-75.10%`** tokens & `5 / 5` `τ-Bench` on 20 unseen NL prompts (`0.0 B` PII vs `513 B`), and **`-85.29%` uncached / `-95.67%` new prefill** (`10.69x` speedup) on `50`-tool `10`-turn workflows.

---

## The J-Tech Ecosystem

Built and maintained in Riyadh, Saudi Arabia under **`J-Tech`** ([starify.thej.sa](https://starify.thej.sa/)) — **`4` `Apache-2.0` open-source foundations** plus **`2` private sovereign commercial flagships** (`$0.00` recurring vendor rent, `0.0 B` default WAN egress, **Saudi PDPL Article 29**). `J-TaaC` is **100% standalone** with zero runtime coupling to sibling or commercial projects; **`J-Airlock`** optionally composes **`J-TaaC`** (**Act**) + **`J-Decision`** (**Decide**) + **`J-Sigma`** (**Sense**). Protected marks per [`TRADEMARKS.md`](TRADEMARKS.md): **`J-Tech`**, **`J-TaaC`**, **`J-Decision`**, **`J-Sigma`**, **`J-Airlock`**, **`J-Agent`**, **`J-Star`**, and **`J-Cyber`**.

| Project | Role & License | Repository |
| :--- | :--- | :--- |
| **`J-TaaC`** (`@j-tech-sa/taac*`) | Sovereign AI-ready application SDK & reversible 5-surface tool runtime (`Apache-2.0`) | [`https://github.com/J-Tech-sa/J-TaaC`](https://github.com/J-Tech-sa/J-TaaC) |
| **`J-Decision`** (`@j-tech-sa/decision*`, `j-decision`) | Calibrated bilingual EN/AR decision control plane & conformal/OOD abstention; pairs optionally with `J-TaaC` via `@j-tech-sa/decision-taac` (`Apache-2.0`) | [`https://github.com/J-Tech-sa/J-Decision`](https://github.com/J-Tech-sa/J-Decision) |
| **`J-Sigma`** (`@j-tech-sa/sigma`) | `6`-dialect Sigma-to-OCSF compiler and local SQLite/DuckDB/OpenSearch evaluators (`Apache-2.0`) | [`https://github.com/J-Tech-sa/J-Sigma`](https://github.com/J-Tech-sa/J-Sigma) |
| **`J-Airlock`** (`@j-tech-sa/airlock*`) | Two-door AI operations airlock optionally composing `J-TaaC` + `J-Decision` + `J-Sigma` with `.jflight` PQ custody (`Apache-2.0`) | [`https://github.com/J-Tech-sa/J-Airlock`](https://github.com/J-Tech-sa/J-Airlock) |
| **`J-Agent`** *(Commercial / Private)* | Private sovereign engineering organism (`الكائن التقني`, powered by `J-Star`), connecting optionally to `J-TaaC` over Mode `0660` UDS | [`J-Tech` (Saudi Arabia) — starify.thej.sa](https://starify.thej.sa/) |
| **`J-Cyber`** *(Commercial / Private)* | Private standalone Blue/Purple/RoE-Red SecOps control plane | [`J-Tech` (Saudi Arabia) — starify.thej.sa](https://starify.thej.sa/) |

---

## Security, Governance & License

- **Security & Compliance:** Enforces fail-closed `contextFactory` identity binding, Saudi PDPL Article 29 PII masking/tokenization (`0.0 B` raw PII leaked), NCA ECC-2:2024 4-tier RBAC, optimistic TOCTOU locks, and permissive non-PRC supply-chain hygiene (`0.0 B` unintended WAN egress). Report vulnerabilities privately via [`SECURITY.md`](SECURITY.md) or [GitHub Security Advisories](https://github.com/J-Tech-sa/J-TaaC/security/advisories/new).
- **Community & Governance:** Ask questions and share builds in [GitHub Discussions](https://github.com/J-Tech-sa/J-TaaC/discussions). Governed by [`CONTRIBUTING.md`](CONTRIBUTING.md), [`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md), [`TRADEMARKS.md`](TRADEMARKS.md), and [`CHANGELOG.md`](CHANGELOG.md). Licensed under **`Apache-2.0`** ([`LICENSE`](LICENSE) · [`NOTICE`](NOTICE)).
- **Origin & Website:** Built by [**`J-Tech`**](https://starify.thej.sa/) in Riyadh, Saudi Arabia — [`https://starify.thej.sa/`](https://starify.thej.sa/).
