# AGENTS.md — Engineering Standards & AI Agent Guide for `J-TaaC`

> **Maintainer:** `J-Tech` Systems Architecture Board (Saudi Arabia)  
> **Project:** **`J-TaaC`** (*`J-Tech` Tools-as-a-Core — AI-Ready Application SDK & Reversible Tool Runtime*)  
> **Primary Documentation:** [`README.md`](./README.md) · [`README.ar.md`](./README.ar.md) · [`docs/ARCHITECTURE.md`](./docs/ARCHITECTURE.md) · [`docs/DEPLOYMENT.md`](./docs/DEPLOYMENT.md) · [`docs/TROUBLESHOOTING.md`](./docs/TROUBLESHOOTING.md) · [`docs/BENCHMARKS.md`](./docs/BENCHMARKS.md) · [`CONTRIBUTING.md`](./CONTRIBUTING.md) · [`CODE_OF_CONDUCT.md`](./CODE_OF_CONDUCT.md) · [`TRADEMARKS.md`](./TRADEMARKS.md) · [`SECURITY.md`](./SECURITY.md) · [`CHANGELOG.md`](./CHANGELOG.md)

Every AI coding agent (including **`J-Agent`**, Claude Code, Cursor, Antigravity, Windsurf, Codex, Copilot, or automated reviewers) operating in this repository MUST read [`README.md`](./README.md) and [`CONTRIBUTING.md`](./CONTRIBUTING.md) before proposing architectural changes or writing code, and MUST obey the **AI Agent Quick Reference** and **8 Engineering Standards** below without exception.

---

## AI Agent Quick Reference

### Packages & Export Subpaths (`5` Packages · `12` Export Subpaths)

| Package | Directory | Export Subpaths | Purpose & Runtime Boundary |
| :--- | :--- | :--- | :--- |
| **`@j-tech-sa/taac`** | [`packages/core`](./packages/core) | `@j-tech-sa/taac`, `@j-tech-sa/taac/node` | Root is browser/edge/Node isomorphic (`0` `node:*` imports): `defineTool`, `definePort`, `InferToolMap`, `createRegistry`, `createRuntime` (with `RuntimeOptions.onExecutionEvent` callback), `TransactionScope`, `PiiSessionVault`, `ExecutionEvent`, `parseTraceparent`, `isValidTraceId`, `generateTraceId`, `resolveTraceContext`, `observeBlockedExecution`, `createSafeTelemetryRecorder`, `rankCatalogTools`, `toCompactCatalog`, `toZoneBHydrationSchema`, `toStrictOpenAiToolSchema`, canonical hashing. `@j-tech-sa/taac/node` is Node `>= 22` only (`NodeCryptoProvider`, lazy `SqliteWalUndoLedger`). |
| **`@j-tech-sa/taac-http`** | [`packages/adapter-http`](./packages/adapter-http) | `@j-tech-sa/taac-http`, `@j-tech-sa/taac-http/client` | Hono REST + offline OpenAPI 3.1.0 adapter (`createHttpAdapter`), `parseOpenApiToToolDrafts`, SSRF-guarded `createRestProxyPort` / `defineHttpProxyTool`, SSE/NDJSON streaming. `@j-tech-sa/taac-http/client` provides a minimal browser-safe `createTaacClient<TTools>()`. |
| **`@j-tech-sa/taac-mcp`** | [`packages/adapter-mcp`](./packages/adapter-mcp) | `@j-tech-sa/taac-mcp` | Official MCP SDK adapter (`createMcpAdapter` for `stdio`, `createMcpStreamableHttpGateway` with default `Host`/`Origin` DNS-rebinding `403` protection, `progressive`/`direct`/`both`, `taac://` resources, `registerMcpResources`). |
| **`@j-tech-sa/taac-ui`** | [`packages/adapter-ui`](./packages/adapter-ui) | `@j-tech-sa/taac-ui`, `@j-tech-sa/taac-ui/headless`, `@j-tech-sa/taac-ui/react`, `@j-tech-sa/taac-ui/solid`, `@j-tech-sa/taac-ui/solid/jsx-runtime`, `@j-tech-sa/taac-ui/solid/jsx-dev-runtime` | Root `@j-tech-sa/taac-ui` is strictly framework-neutral (`types`, `theme`, `mask`, `headless`; `0` `react`/`solid-js` imports). React components live strictly under `/react` (`'use client';` preserved); SolidJS components & Node SSR runtime (`"jsxImportSource": "@j-tech-sa/taac-ui/solid"`) live strictly under `/solid`. |
| **`@j-tech-sa/taac-j-agent`** | [`packages/adapter-j-agent`](./packages/adapter-j-agent) | `@j-tech-sa/taac-j-agent` | Node `>= 22` Mode `0660` UDS `ResidentServer<TTools>` / `ResidentClient<TTools>` (`RFC 8785` JCS + `HMAC-SHA256`), `previousSecrets` key rotation, `ToolRouterPort` (`128D` Float64 MRL probe + BM25), `exportGoldenTestFixtures`, Clean Eject. |

### Verification Commands (Run Sequentially)

| Command | Scope | Verified Baseline (`v0.7.0`) |
| :--- | :--- | :--- |
| `pnpm verify:gates` | Permissive licensing, supply-chain lockfile integrity, non-PRC origin, brand & hygiene checks | `PASS` (`0` violations) |
| `pnpm build` | Build all `5` packages (`dist/`, `0` `.map` files) and reference example | `exit 0` |
| `pnpm typecheck` | Strict TypeScript typecheck across all workspaces | `exit 0` |
| `pnpm pack:release` | Emit & audit clean `dist/`-only `.tgz` archives into `.tarballs/` | `5 / 5` tarballs (`390,558 B`, `0` `.map`) |
| `pnpm --workspace-concurrency=1 -r test` | Unit & integration tests across all `5` packages and `examples/zatca-invoice-slice` | `951 / 951` passing (`308` suites) |
| `node --test --test-concurrency=1 'benchmarks/test/**/*.test.ts'` | CPU release-gate, supply-chain, shootout & artifact integrity test suites | `25` passing (`26` total, `1` optional sibling skip, `0` fail, `9` suites; `976 / 977` combined across `317` suites) |
| `node benchmarks/run-cpu-gates.ts && node benchmarks/world-sdk-shootout/index.ts` | Deterministic CPU release-gate verification & 50-tool SDK comparison (`TAU-01..05`) | `12 / 12` gates `PASS`; `allInvariantsPassed: true` |

### Hard Guardrails

- **Zero Secrets or Real Citizen Data:** `0` `.env` files, private keys, or live credentials committed; use `100%` synthetic test fixtures aligned with **Saudi PDPL Article 29**.
- **Zero Build or Runtime Artifacts Committed:** `0` `.tarballs/`, `dist/`, `dist/*.map`, `*.sqlite*`, or `*.sock` files committed to Git.
- **Zero Machine-Local or Internal Leakage:** `0` absolute workstation or home-directory paths and `0` internal planning directories or private blueprint references anywhere in tracked source or documentation.
- **Fail-Closed Auth & Packaging Discipline:** Never enable `allowUnverifiedClaimsForDev: true` in production (always bind server-verified caller claims in `contextFactory`), never alter `"files"` allowlists (`["dist", "README.md", "LICENSE", "NOTICE"]`) or introduce runtime coupling to `J-Agent` or external design-system packages, keep `0` external CDN requests, and keep `0` keyboard-shortcut HTML tags or global key listeners.

---

## Standard 1 — Real In-Memory Verification & Zero-Stub Mandate

1. **Zero Stub Tools:** Never generate no-op functions, fake `{ ok: true }` placeholders, hardcoded mock outputs masquerading as business logic, or empty `catch {}` blocks.
2. **Mandatory Boot-Time `goldenTests`:** Every `defineTool()` contract in `@j-tech-sa/taac` MUST include deterministic `goldenTests` executed against injected mock/in-memory ports before `createRegistry()` marks the tool active. A tool with `0` golden tests or failing `goldenTests` (including `verifyUndo` + `mockPorts.computeStateHash`) MUST fail closed at boot (`400 ERR_TOOL_UNVERIFIED`).
3. **Permanent Ban on Stub & Code-Dump Anti-Patterns:**
   - **NEVER** store raw `.tsx`, `.ts`, or SQL source-code strings inside `.form.json` template dumps to be written via `fs.writeFileSync`.
   - **NEVER** mass-generate hollow `.atom.ts` stub files to inflate catalog counts. Depth of real, reversible, policy-governed tools beats thousands of stubs.
   - **NEVER** invent synthetic non-engineering jargon in SDK APIs. Use crisp, standard systems-engineering names: **`Tool`**, **`Port`**, **`Policy`**, **`Registry`**, **`DryRunDiff`**, **`UndoToken`**, **`ExecutionReceipt`**, **`SurfaceAdapter`**.

---

## Standard 2 — Owned Public Facade + Thin `MIT` Engine Seams

1. **100% Owned Public Contract:** Downstream applications import **only** `@j-tech-sa/taac` and its surface adapters (`@j-tech-sa/taac-http`, `@j-tech-sa/taac-mcp`, `@j-tech-sa/taac-ui`, `@j-tech-sa/taac-j-agent`).
2. **Delegate Commodity Plumbing, Never Hard-Fork:** Do **not** reinvent HTTP routing, OpenAPI 3.1 serialization, JSON Schema parsing, MCP JSON-RPC framing, or form state management from scratch—and do **not** clone or hard-fork upstream SDK repositories into this tree.
3. **Thin Internal Adapter Seams (`< 200` Lines per Wire Seam):** Wrap pinned, stable upstream `MIT` packages (`zod` v4, `@standard-schema/spec`, `hono`, `@modelcontextprotocol/sdk`, `@tanstack/form-core`) behind clean internal interfaces so any upstream engine can be upgraded or replaced without modifying a single application tool definition.

---

## Standard 3 — Permissive Licensing & Non-PRC Supply-Chain Hygiene

1. **Permissive Licenses Only:** Every third-party runtime and build dependency in `package.json` across the entire workspace MUST carry an OSI-approved permissive or public-domain-equivalent license matching `ALLOWED_THIRD_PARTY_LICENSES`: **`MIT`**, **`Apache-2.0`**, **`BSD-2-Clause`**, **`BSD-3-Clause`**, **`ISC`**, **`0BSD`**, **`BlueOak-1.0.0`**, **`CC0-1.0`**, or **`Unlicense`**. Copyleft or source-available licenses (`GPL`, `AGPL`, `LGPL`, `SSPL`, `BSL`, `Commons Clause`) are strictly forbidden. All publishable `@j-tech-sa/*` packages MUST declare `"license": "Apache-2.0"`.
2. **Non-PRC Provenance & Registry Integrity:** Zero PRC-origin packages, SDKs, model connectors, or network endpoints are permitted anywhere in the dependency graph (`ERR_PRC_ORIGIN_DENIED`). All lockfile tarballs MUST resolve from `https://registry.npmjs.org/` with `sha512-` integrity digests.
3. **Workspace Isolation:** Maintain `nodeLinker: isolated` and `blockExoticSubdeps: true` in [`pnpm-workspace.yaml`](./pnpm-workspace.yaml). Run `pnpm verify:gates` before every commit.

---

## Standard 4 — Reversibility & Regulatory Safety First (`dryRun` → `execute` → `undo`)

1. **Tri-Phase Mutation Safety:** Every state-mutating tool (`mutates: true`) MUST implement:
   - `dryRun(input, ctx)`: Computes and returns a structured, side-effect-free `DryRunReceipt` (`canExecute`, `preconditionStateHash`, `diff`, `affectedRecords`, `riskLevel`, `reversible`, optional `blastRadius`) without committing permanent state.
   - `execute(input, ctx)`: Verifies single-use `dryRunApprovalToken` and state hash (aborting with `409 ERR_DRYRUN_STATE_DRIFT` on concurrent drift), enforces `requiresStepUp` on both mutating and sensitive non-mutating (`mutates: false`) tools, commits transactionally, and emits a cryptographic `UndoToken` + `ExecutionReceipt` (mutating tools only).
   - `undo(undoPayload, ctx)`: Deterministically reverses the mutation (or executes the compensating transaction, e.g., credit note / reversal entry), UNLESS the tool explicitly declares `irreversibleReason` (which escalates policy to explicit confirmation). Multi-tool turns (`runtime.createTransaction()` / `runtime.withTransaction()`) emit a composite `groupUndoToken` (`grp_undo_...`) that rolls back committed steps in strict `LIFO` order (`N -> ... -> 1`) on mid-chain failure or 1-click turn undo with `0.0 B` raw PII persisted in the ledger.
2. **Built-In Regulatory Primitives:**
   - **NCA ECC-2:2024 4-Tier RBAC:** Enforce `admin > team > user > auditor` (`auditor` is strictly read/dry-run only; mutating calls from `auditor` fail closed with `403 ERR_RBAC_DENIED`).
   - **Saudi PDPL Article 29 Field-Level Privacy:** Schema fields wrapped with `pii()` (`national_id`, `iqama`, `saudi_iban`, `phone`, `email`, `secret`, `zatca_tin`, `credit_card`, `aws_access_key`, `jwt_bearer`, `ipv4_public`, `mac_address`) and free text scrubbed via re-entrancy-safe `scrubFreeTextPii()` (with always-on AWS/JWT and opt-in `includeCyberIndicators` network-indicator recognizers) MUST be masked (`human` surfaces) or tokenized into `pii_ref:<16hex>` (`ai`/`mcp`/`uds` surfaces) *before* payloads reach any LLM context, MCP client, error response, or SQLite WAL log.

---

## Standard 5 — Model-Agnostic Progressive Disclosure (`12B` Floor → Frontier & Cloud)

1. **Write Once, Run With Any Model:** Tool definitions MUST remain `100%` model-agnostic. Switching between local models (`12B`, `32B`, `375B MoE`, `1T+`) and cloud models (`Claude`, `Gemini`, `GPT`, `Grok`) MUST require **zero** edits to any `J-TaaC` tool.
2. **Two-Tier Context Compilation:**
   - **Tier 1 (Compact Index & `500+` Bilingual Routing):** Compile every tool into a `<= 15`-token micro-descriptor (`toCompactCatalog()` -> `id`, `mutates`, 1-line intent) so a 50-tool enterprise app fits in `< 750` tokens (`607` `~chars/4 est.` tokens measured), and at `500+` tools filter catalog slices to `< 250` tokens via the built-in zero-dependency Arabic/English BM25 ranker (`rankCatalogTools` / `toFilteredCompactCatalog` / `summaryAr` / `tags`) or `@j-tech-sa/taac-j-agent` `ToolRouterPort` (`128D` MRL `~0.05 ms` probe).
   - **Tier 2 (On-Demand Schema Hydration):** Hydrate the full JSON Schema, policy constraints, and `dryRun`/`undo` contract (`toZoneBHydrationSchema` / `toStrictOpenAiToolSchema`) strictly for the active tool(s) selected this turn.

---

## Standard 6 — Strict `Port` Dependency Injection (`0` Global Singletons)

1. Tools MUST NOT import global database instances, `fs` paths, raw `fetch` clients, or `process.env` secrets directly inside tool handlers.
2. All side effects and infrastructure dependencies MUST be declared via typed `ports` (`definePort()`) and injected into `createRuntime({ ports })` (including SSRF-guarded `createRestProxyPort()` for outbound HTTP calls). This guarantees every `J-TaaC` tool runs deterministically in memory during `goldenTests`, across HTTP/MCP adapters, and inside local `J-Agent` sandboxes without rewriting business logic.

---

## Standard 7 — Standalone First, `J-Agent` Ready by Design

1. **`J-TaaC` Stands On Its Own (`v0.7.0` · `976 / 977` Passing Across `317` Suites):** All `5` packages (`packages/core`, `packages/adapter-http`, `packages/adapter-mcp`, `packages/adapter-ui`, `packages/adapter-j-agent`, emitted across `5 / 5` clean `.tgz` archives totaling `390,558 B`) and `examples/zatca-invoice-slice` (`0.1.0`) MUST build and run full production web/API/MCP/UDS workloads with **zero** runtime or package dependency on `J-Agent` or external design-system packages (`1` optional sibling test cleanly skips in standalone mode).
2. **Native `J-Agent` UDS Bridge (`@j-tech-sa/taac-j-agent`):** Exposes the exact same `runtime` over Mode `0660` Unix Domain Sockets (`RFC 8785` JCS + constant-time `crypto.timingSafeEqual` `HMAC-SHA256`), supporting rolling `previousSecrets` key rotation, multi-tool `TransactionScope` rollbacks, cooperative cancellation, `ToolRouterPort`, and zero-residue Clean Eject.

---

## Standard 8 — Brand Spelling, Brand-Neutral Default Theme & UI Discipline (`70 / 20 / 10`)

1. **English Latin Letters Rule:** **`J-Tech`**, **`J-TaaC`**, **`J-Decision`**, **`J-Sigma`**, **`J-Airlock`**, **`J-Agent`**, **`J-Star`**, and **`J-Cyber`** MUST ALWAYS be written in **English Latin letters** across English, Arabic, documentation, comments, UI labels, receipts, and logs (`0` Arabic phonetic transliterations; see [`TRADEMARKS.md`](./TRADEMARKS.md)).
2. **Brand-Neutral Default Out-of-the-Box Theme (`NEUTRAL_THEME` = `DEFAULT_TAAC_THEME`):** `@j-tech-sa/taac-ui` ships brand-neutral `NEUTRAL_THEME` as `DEFAULT_TAAC_THEME` (clean light `70 / 20 / 10` hierarchy, WCAG AA contrast, offline system fonts) alongside `NEUTRAL_DARK_THEME` (`PRESET_THEMES = { neutral, 'neutral-dark', jtech, 'jtech-light' }`). `JTECH_THEME` (*Carbon Black*), `JTECH_LIGHT_THEME` (*Paper White*), and `JTECH_CSS_VARS` are strictly opt-in presets featuring monochrome primary CTAs, `#FFFFFF` light editable inputs, `1px` neutral hairlines, and `6px` semantic dots, never forced on adopters.
3. **Zero-Coupling `--jt-*` -> `--jd-*` -> `--taac-*` CSS Bridge, Strict-CSP Class Mode, Adaptive Sizing & Accessibility Discipline:** `toTaacThemeCssVars()` (`DEFAULT_TAAC_CSS_VARS`) emits semantic `--taac-*` custom properties reading `var(--jt-*, var(--jd-*, <fallback>))` so host applications defining `--jt-*` or legacy `--jd-*` CSS custom properties automatically inherit surfaces, monochrome CTA tokens, typography, adaptive sizing (`30–32px` desktop controls/inputs expanding to `>= 44x44 px` touch targets under `@media (max-width: 1023px), (pointer: coarse)`), `:focus-visible` outlines, and RTL direction (`dir?: 'ltr' | 'rtl'` with `pre`/`code` LTR isolation) with **`0` external design-system package dependency**, while `stylingMode: 'classes'` + `toTaacUiStylesheet(theme, { includeVars, layer })` (unlayered by default, with optional `@layer` support via `layer`) / `TAAC_UI_COMPONENT_CSS` renders static `.taac-*` classes with `0` inline `style=` attributes for strict CSP (`style-src 'self'; style-src-attr 'none'`). External CDN font/icon requests (`0.0 B` unintended WAN), global key-event listeners, and keyboard-shortcut HTML tags are strictly forbidden.
