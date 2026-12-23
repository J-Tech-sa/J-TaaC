# Changelog

All notable verified releases and hardening milestones for **`J-TaaC`** (`@j-tech-sa/taac*`) are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

---

## [0.7.0] - 2026-12-23 — Observability, W3C Trace Context, Pre-Span Guards, Transaction Fixes & Security Dependency Patches

### Observability & W3C Trace Context
- **@j-tech-sa/taac (`packages/core`, `215` root / `218` `/node` curated exports):**
  - **Structured `ExecutionEvent` & Fail-Safe `onExecutionEvent` Hook:** Added `ExecutionEvent`, `ExecutionEventPhase` (`'dryRun' | 'execute' | 'undo' | 'undo.group' | 'transaction'`), `ExecutionEventHandler`, and `ParsedTraceparent` types, plus `onExecutionEvent`, `traceparent`, and `traceId` on `RuntimeOptions`, `DryRunOptions`, `ExecutionOptions`, `UndoOptions`, `TransactionOptions`, and `ToolContext.{traceparent,traceId}`. Emits one immutable, frozen, **Saudi PDPL Article 29**- and credential-scrubbed `ExecutionEvent` per stage (`0.0 B` raw PII leaked), isolates sync throws and async rejections inside both `TelemetryPort` and `onExecutionEvent`, and keeps a zero-allocation fast-path when neither sink is configured.
  - **`O(1)` ReDoS-Safe W3C `traceparent` Utilities (`packages/core/src/engine/telemetry.ts`, mirrored identically on `.` and `./node`):** Exported `isValidTraceId`, `generateTraceId`, `parseTraceparent`, `resolveTraceContext`, `createSafeTelemetryRecorder`, `observeBlockedExecution`, `TraceContextSource`, `ResolvedTraceContext`, `SafeTelemetrySpan`, `SafeTelemetryRecorder`, `ObserveBlockedExecutionSource`, and `ObserveBlockedExecutionParams`. Enforces constant-time non-backtracking parsing (`<= 256` bytes, rejects control chars, version `ff`, all-zero IDs, and malformed version `00` lengths), silently returning `undefined` on invalid headers.
  - **Enriched `TelemetrySpan` Attributes & Pre-Span Auditability:** Backward-compatibly enriches spans (`taac.{dryRun|execute|undo|undo.group|transaction}`) with `traceId`, `phase`, allowlisted `role` (`'unknown'` fallback), optional `parentSpanId`, `latencyMs`, `statusCode`, `errorCode`, and `undoStatus` alongside existing attributes. Added `observeBlockedExecution()` coverage for invalid tools, RBAC denials, reversibility errors, `undo` lookups/guards, and `Runtime.*` missing-tool, missing-ledger, and empty-transaction throws.
  - **`TransactionScope` & `executeWithTransaction()` Fixes:** Shared one resolved `traceId` / `traceparent` across `autoDryRun`, `execute`, `rollback`, and `undo`, wrapped `commit()` and rollback error paths so spans and `ExecutionEvent` records close cleanly on `COMPENSATION_FAILED`, commit replay, idempotency conflicts, and `recordUndo` errors, and surfaced rollback failures cleanly as `ERR_COMPENSATION_FAILED`.
- **@j-tech-sa/taac-http (`packages/adapter-http`, `44` root / `16` `/client` curated exports):**
  - Added inbound `traceparent` header extraction (`contextFactory` `custom.traceparent` precedence over HTTP header), `ClientRequestOptions.traceparent`, `RestProxyRequest.traceparent` (forwarded by `defineHttpProxyTool` while keeping `client.ts` free of `node:*` imports), and single-emission pre-runtime `auditor` `403` observation across `execute`, `transaction`, and `undo`.
- **@j-tech-sa/taac-mcp (`packages/adapter-mcp`, `30` curated exports):**
  - Added `traceparent` propagation with strict precedence `contextFactory` > HTTP `traceparent` header > `_meta.traceparent` (silently ignoring malformed inputs), and single-emission `403` observation across RBAC, `auditor`, `undo`, step-up elicitation-declined, and irreversible elicitation-declined rejections.
- **@j-tech-sa/taac-j-agent (`packages/adapter-j-agent`, `75` curated exports):**
  - Added `traceparent` propagation with strict precedence `contextOverrides.traceparent` > flat/nested frame `traceparent` > `verified.metadata.traceparent`, added `ResidentDispatchCallOptions.traceparent` across both `flat` and `j-agent` wire formats without changing HMAC-signed `SessionEnvelopePayload` or `JAgentSessionEnvelopePayload` fields, and added single-emission UDS `plane-1`, `plane-2`, `auditor`, and `dryRun` RBAC `403` observation capturing same-tenant `undoStatus`.

### Dependencies, Security Advisories & Tooling
- **Patched Permissive MIT Dependencies (`0` Overrides, Single Deduplicated `hono@4.13.28`):** Upgraded `hono` to **`^4.13.28`** (resolving published Hono security advisories and deduplicating transitive `hono@4.13.23` under `@hono/node-server@2.1.6`), `@modelcontextprotocol/sdk` to **`1.32.3`**, `@types/react` to **`^19.3.4`**, `solid-js` to **`^1.9.21`** (keeping `@j-tech-sa/taac-ui` `peerDependencies["solid-js"]` at `^1.9.0`), and `@hono/zod-openapi` to **`1.6.5`** across the workspace (`examples/zatca-invoice-slice` remains at `0.1.0`).
- **Dynamic Lockfile-Derived Offline Overrides:** Updated `scripts/pack-release.mjs`, `benchmarks/scale-and-link-bench/index.ts`, and `.github/workflows/ci.yml` to derive `offlineLockfileOverrides` and smoke-test dev pins dynamically from `pnpm-lock.yaml` instead of hardcoded version pins.
- **Documentation & Support Policy:** Updated all `5` package READMEs, `README.md`, `README.ar.md`, `AGENTS.md`, `SECURITY.md` (`0.7.x` supported, `< 0.7.0` unsupported), `.github/ISSUE_TEMPLATE/bug_report.yml`, and `docs/{ARCHITECTURE,DEPLOYMENT,TROUBLESHOOTING,BENCHMARKS}.md` to `v0.7.0`.

### Verified Metrics (`v0.7.0`)
- **Tests:** `976 / 977` (`976` passing, `1` optional sibling skip, `0` failures) across `317` suites (`951 / 951` across `308` workspace suites — `310` / `125` `@j-tech-sa/taac`, `109` / `49` `@j-tech-sa/taac-http`, `98` / `32` `@j-tech-sa/taac-mcp`, `86` / `18` `@j-tech-sa/taac-ui`, `229` / `54` `@j-tech-sa/taac-j-agent`, `119` / `30` ZATCA invoice slice — plus `25 / 26` across `9` benchmark suites), `12 / 12` release gates `PASS`, `allInvariantsPassed: true`, `pnpm verify:gates` clean (`0` violations).
- **Release Tarballs (`Apache-2.0`):** `5 / 5` tarballs totaling `390,558 B` (`0` `.map` files, canonical `11,357 B` Apache-2.0 `LICENSE`), passing clean-room 12-subpath TypeScript checks (`--skipLibCheck false`).

---

## [0.6.0] - 2026-12-18 — UI Foundation Alignment, `--jt-*` CSS Bridge, Optional `@layer` Stylesheets & Strict-CSP Demo

### Summary
- **@j-tech-sa/taac-ui (`packages/adapter-ui`, `90` root/`/headless` & `100` `/react`/`/solid` curated exports):**
  - **First-Class `--jt-* -> --jd-* -> --taac-*` CSS Variable Bridge:** Updated `toTaacThemeCssVars()`, `resolveComponentStyleTokens()`, `TAAC_UI_COMPONENT_CSS`, and `toTaacUiStylesheet()` so host portals and desktop shells defining `--jt-*` CSS custom properties (falling back cleanly to legacy `--jd-*` and `--taac-*` tokens) automatically inherit surfaces, monochrome CTAs (`--jt-cta-bg`, `--jt-cta-ink`), `#FFFFFF` light editable inputs (`--jt-input-bg`), `1px` neutral hairlines, typography (`--jt-font-sans`, `--jt-font-ar`, `--jt-font-mono`), and RTL direction with `0` external design-system dependency while preserving `NEUTRAL_THEME` (`DEFAULT_TAAC_THEME`) out of the box.
  - **Carbon Black & Paper White Opt-In Presets + Component Contract Alignment:** Refined `JTECH_THEME` (*Carbon Black*) and `JTECH_LIGHT_THEME` (*Paper White*) alongside `DEFAULT_TAAC_CSS_VARS` / `JTECH_CSS_VARS` (monochrome primary CTAs, `#FFFFFF` light input surfaces, dual `[data-theme]` / `[data-theme-mode]` / `:host(...)` selectors, `0` purple/blur/glow), and updated all `10` React & Solid components (`DryRunDiffCard`, `ExecutionReceiptBar`, `ToolActionFlow`, `ToolActionForm`) with `6px` semantic dots (`.taac-diff-change-dot`), adaptive `--jt-ctl-h: 30px` / `--jt-input-h: 32px` / `--jt-row-h: 38px` controls expanding to `>= 44x44 px` touch targets under `@media (max-width: 1023px), (pointer: coarse)`, and linear-time `parseBridgeCssVarDeclarations()` / `sanitizeCssTokenValue()` validation.
  - **Optional `@layer` Cascade Wrapping (`TaacUiStylesheetOptions`):** Exported `TaacUiStylesheetOptions` across root, `/headless`, `/react`, and `/solid`, adding `layer?: string | boolean` to `toTaacUiStylesheet(theme, options)` (unlayered by default when omitted/`false`, or wrapping variables in `@layer jt.tokens` and component rules in sanitized `@layer <layer>` when enabled).
- **examples/zatca-invoice-slice & Build / Clean-Room CI Hardening:**
  - Updated the ZATCA Phase-2 Tags `1..9` `/ui` demo (`examples/zatca-invoice-slice/src/server/ui.ts`) to inherit `--jt-* -> --jd-* -> --taac-*` tokens, `hidden` state toggles, semantic dot headers, and strict CSP compatibility (`0` inline `style=` attributes, `0` external CDNs, `0` keyboard shortcuts).
  - Hardened `.github/workflows/ci.yml`, `scripts/pack-release.mjs`, and `benchmarks/scale-and-link-bench/index.ts` clean-room offline tarball checks (`minimumReleaseAge: 0` in temporary smoke config and lockfile-pinned transitive `@types/*` / `react` / `solid-js` versions with `0` `minimumReleaseAge` or peer-dependency warnings) and added `hono` `version-update:semver-major` ignore rules in `.github/dependabot.yml`.

### Verified Metrics (`v0.6.0`)
- **Tests:** `956 / 957` (`956` passing, `1` optional sibling skip, `0` failures) across `308` suites (`931 / 931` across `299` workspace suites — `301` `@j-tech-sa/taac`, `104` `@j-tech-sa/taac-http`, `96` `@j-tech-sa/taac-mcp`, `86` `@j-tech-sa/taac-ui`, `225` `@j-tech-sa/taac-j-agent`, `119` ZATCA invoice slice — plus `25 / 26` across `9` benchmark suites), `12 / 12` release gates `PASS`, `allInvariantsPassed: true`, `pnpm verify:gates` clean (`0` violations).
- **Release Tarballs (`Apache-2.0`):** `5 / 5` tarballs totaling `379,490 B` (`0` `.map` files, canonical `11,357 B` Apache-2.0 `LICENSE`), passing clean-room 12-subpath TypeScript checks (`--skipLibCheck false`).

---

## [0.5.0] — 2026-12-12 — PDPL Re-Entrancy Fix, Credential & Network-Indicator PII, Blast-Radius Contracts, Non-Mutating Step-Up & CSP Class-Based UI Mode

### Summary
- **@j-tech-sa/taac (`packages/core`, `201` root / `204` `/node` exports):**
  - **PDPL RegExp Re-Entrancy Fix (Saudi PDPL Article 29):** Replaced shared stateful `/g` `pii_ref:<16hex>` `RegExp` instances across `collectPiiHandlesFromValue`, `applyPatternScan`, `scrubFreeTextPii`, `hydrateTokensFromValue`, `detokenizeInbound`, `restoreTokensInRam`, and `projectOutboundForRecipient` with per-loop fresh `RegExp` helpers (`createPiiHandleGlobalRegex`), eliminating nested `.exec()` `lastIndex` corruption and infinite loops on mixed vault-registered and free-text PII strings.
  - **Credential & Network-Indicator PII Recognizers:** Added `'ipv4_public' | 'mac_address' | 'aws_access_key' | 'jwt_bearer'` to `PiiCategory` alongside deterministic masking in `PiiSessionVault.mask()` and `generateMaskedPlaceholder()`. Enabled linear-time `aws_access_key` and `jwt_bearer` recognizers by default in `FREE_TEXT_PII_PATTERNS`, and exported opt-in `CYBER_INDICATOR_PII_PATTERNS` (`ipv4_public` rejecting RFC 1918, loopback, link-local, CGNAT, unspecified, and multicast ranges while scrubbing sentence-final IPv4 tokens cleanly without matching OIDs or dotted labels, plus `mac_address`) gated behind `includeCyberIndicators` (default `false`) in `PiiSessionVaultOptions` and `ScrubFreeTextPiiOptions`.
  - **Step-Up Enforcement on Non-Mutating Tools:** Updated `executeTool` in `execution.ts` so `evaluateRequiresStepUp` and `verifyStepUp` / `stepUpConfirmed` checks enforce step-up authorization even when `tool.mutates === false` without requiring a `dryRunApprovalToken` or creating an `UndoLedger` entry.
  - **Structured Blast-Radius Receipts:** Exported `DryRunBlastRadius` and optional `DryRunReceipt.blastRadius` (`types.ts`, `index.ts`, `node/index.ts`), with PDPL/credential scrubbing across `dryRunTool` and `scrubDryRunReceipt` (`claims.ts`).
- **@j-tech-sa/taac-mcp (`packages/adapter-mcp`, `30` public exports):**
  - **Non-Mutating Step-Up Elicitation & Rich Confirmation Metadata:** Added optional `riskLevel`, `affectedRecords`, and `blastRadius` fields to `McpElicitationChallenge`, added internal `./tools.ts` helpers `formatMcpElicitationPrompt` and `createMcpDryRunReceiptCache` (wired into `./elicitation.ts` and `./adapter.ts`; `@j-tech-sa/taac-mcp` retains its `30` public barrel exports), and updated `maybeElicitLaw4Confirmation` / `executeMcpTransaction` / `adapter.ts` to elicit `step_up` confirmation for `requiresStepUp` read tools (skipping irreversible confirmation when `!tool.mutates`) and surface scrubbed blast-radius context in confirmation prompts.
  - **Hardened MCP Dry-Run Receipt Cache:** Enforced bounded TTL expiry (`300_000 ms` default, evicting expired entries on read/capacity), SHA-256 hashing over canonical inputs for `byInput` lookup keys (`0` raw PII bytes retained in map keys), fail-closed `dryRunApprovalToken` lookup (no fallback to `byInput` when a supplied token misses), and immediate post-execute consumption (`consume()`) after both `taac_execute` and direct domain tool invocations.
- **@j-tech-sa/taac-ui (`packages/adapter-ui`, `89` root/`/headless` & `99` `/react`/`/solid` exports):**
  - **CSP-Strict Class-Based Styling (`stylingMode: 'classes'`):** Exported `TaacStylingMode` (`'inline' | 'classes'`), `TAAC_UI_COMPONENT_CSS`, and `toTaacUiStylesheet(theme?, { includeVars? })` from the root, `/headless`, `/react`, and `/solid` entrypoints, generating static `.taac-*` / `[data-taac-*]` rules bound to `var(--jd-*, var(--taac-*, ...))` with `>= 44px` minimum interactive targets, `[dir="rtl"]` logical support, `unicode-bidi: isolate` on monospace code surfaces, zero purple hues, and zero external CDNs.
  - **Hardened CSS Token Sanitization (`sanitizeCssTokenValue()`):** Hardened CSS custom-property/theme token validation to reject backslash escapes (`\`), CSS block-comment tokens, `image-set()`, `src()`, `http:`/`https:` schemes, unclosed quotes, and unbalanced parentheses in linear time while preserving valid `var()`, `rgba()`, `color-mix()`, and quoted font-stack tokens.
  - **React & Solid Component Support:** Added `stylingMode?: TaacStylingMode` (default `'inline'`) to all 10 React and Solid components (`ToolActionFlow`, `ToolActionForm`, `DryRunDiffCard`, `ExecutionReceiptBar`, `ToolOutputView`), threading `stylingMode` through `ToolActionFlow` and emitting zero inline `style=` attributes in `'classes'` mode while adding optional `className` and `dataAttributes` support across all 6 `TaacComponentSlots` contracts.

### Verified Metrics (`v0.5.0`)
- **Tests:** `949 / 950` (`949` passing, `1` optional sibling skip, `0` failures) across `307` suites (`924 / 924` across `298` workspace suites — `301` `@j-tech-sa/taac`, `104` `@j-tech-sa/taac-http`, `96` `@j-tech-sa/taac-mcp`, `80` `@j-tech-sa/taac-ui`, `225` `@j-tech-sa/taac-j-agent`, `118` ZATCA invoice slice — plus `25 / 26` across `9` benchmark suites), `pnpm verify:gates` clean (`0` violations).
- **Release Tarballs (`Apache-2.0`):** `5 / 5` tarballs totaling `375,550 B` (`0` `.map` files, canonical `11,357 B` Apache-2.0 `LICENSE`), passing clean-room 12-subpath TypeScript checks (`--skipLibCheck false`).

---

## [0.4.4] — 2026-12-07 — Canonical Apache-2.0 `LICENSE`, Package README Parity & SolidJS Peer/Offline Alignment

### Licensing, Documentation & Compatibility
- **Canonical Full `Apache-2.0` `LICENSE` (`11,357 B`) Across All `5` npm Tarballs:** Republished `@j-tech-sa/taac`, `@j-tech-sa/taac-http`, `@j-tech-sa/taac-mcp`, `@j-tech-sa/taac-ui`, and `@j-tech-sa/taac-j-agent` carrying the full canonical `11,357 B` Apache License 2.0 text (`sha256: c71d239df91726fc519c6eb72d318ec65820627232b2f796219e87dcf35d0ab4`) across all packed `package/LICENSE` entries.
- **Package README & Bilingual Documentation Parity:** Shipped clean `@j-tech-sa/decision-taac` references inside `@j-tech-sa/taac`'s published `README.md` alongside reconciled English and Arabic npm installation documentation.
- **SolidJS Peer Range & Clean-Room Offline Smoke Alignment:** Restored `@j-tech-sa/taac-ui` `peerDependencies["solid-js"]` to `"^1.9.0"` (preserving `1.9.0..1.9.19` compatibility while keeping `devDependencies["solid-js"]` at `"^1.9.20"`) and aligned clean-room tarball smoke/benchmark dependency pins (`@types/node 22.20.7`, `@types/react 19.3.3`, `@types/react-dom 19.3.0`, `react/react-dom 19.3.1`, `solid-js 1.9.20`) with `pnpm-lock.yaml` so `--offline` verification passes with zero peer warnings.

### Verified Metrics (`v0.4.4`)
- **Tests:** `936 / 937` (`936` passing, `1` optional sibling skip, `0` failures) across `301` suites (`911 / 292` workspace + `25 / 26` across `9` benchmark suites).
- **Release Tarballs (`Apache-2.0`):** `5 / 5` tarballs totaling `355,474 B` (`0` `.map` files).

---

## [0.4.3] — 2026-12-07 — npm Organization Scope Alignment (`@j-tech-sa/taac*`)

### Packaging & Ecosystem Alignment
- **npm Organization Scope Migration (`@j-tech-sa/*`):** Migrated all `5` publishable `Apache-2.0` packages (`@j-tech-sa/taac`, `@j-tech-sa/taac-http`, `@j-tech-sa/taac-mcp`, `@j-tech-sa/taac-ui`, `@j-tech-sa/taac-j-agent`), internal `Symbol.for` runtime keys, clean-room CI consumer smoke checks, tarball filenames (`j-tech-sa-taac*.tgz`), permissive non-PRC supply-chain package audits, `NOTICE` / `TRADEMARKS.md`, and documentation to the `@j-tech-sa` npm scope matching [`https://github.com/J-Tech-sa/J-TaaC`](https://github.com/J-Tech-sa/J-TaaC).

### Verified Metrics (`v0.4.3`)
- **Tests:** `936 / 937` (`936` passing, `1` optional sibling skip, `0` failures) across `301` suites (`911 / 292` workspace + `25 / 26` across `9` benchmark suites).
- **Release Tarballs (`Apache-2.0`):** `5 / 5` tarballs totaling `351,309 B` (`0` `.map` files).

---

## [0.4.2] — 2026-12-06 — Linear-Time ReDoS & CSS Sanitization Hardening, Dependency Security Patches & CI/CodeQL Modernization

### Security & Code Scanning Hardening
- **Linear `O(N)` Parsing & Sanitization Across All Packages (`0` Polynomial ReDoS):** Replaced polynomial-time regular expressions with guaranteed linear-time character and `indexOf` scanners across `@j-tech/taac` (`parseAuthorizationSchemeAndPayload` in `packages/core/src/policy/credentials.ts`), `@j-tech/taac-http` (`sanitizeIdentifier`, `deriveToolId`, and `unwrapBraceParamsLinear` in `openapi-parser.ts`, trailing-dot/slash strippers in `proxy.ts`, `createTaacClient` in `client.ts`, `normalizeBasePath` in `context.ts`), `@j-tech/taac-ui` (`stripInlineStackFrame` in `sanitizeUiErrorMessage` and linear `--taac-*` declaration scanning preserving valid multi-line declarations in `parseBridgeCssVarDeclarations`), `@j-tech/taac-j-agent` (`resolveRuntimeBaseDir` in `server.ts`), and `examples/zatca-invoice-slice` (`http.ts`, `unified.ts`, `ui.ts`).
- **Linear HTML Tag, Deep-Nested Script & CSS Call Stripping:** Replaced HTML tag and CSS call regular expressions in `examples/zatca-invoice-slice/src/server/ui.ts` (`sanitizeEmbeddedCss`) with a single-pass stack-backed `O(N)` `<script...>...</script...>` and `<style...>` span stripper handling `</script\t\n bar>` and arbitrary nesting depths alongside linear `stripCssCallLinear` for `url()`/`expression()`, non-refusing `@import` stripping, and fixed-point `[<>]` stripping; replaced `/<[^>]+>/g` in `scripts/verify-gates.mjs` (`githubHeadingSlug`) with a linear `inTag` character loop.
- **50 KB Adversarial Regression Coverage:** Added deterministic behavioral unit tests across `@j-tech/taac`, `@j-tech/taac-http`, `@j-tech/taac-ui`, `@j-tech/taac-j-agent`, `examples/zatca-invoice-slice`, and `benchmarks/test/verify-gates.test.ts` validating sub-50 ms linear runtimes on 50 KB adversarial inputs (including non-trimmed `U+2028`/`U+2029` authorization headers, unclosed OpenAPI `{` paths, unclosed CSS `url(`/`expression(`, and 50-layer nested CSS script spans) and malformed `</script\t\n bar>` sanitization.

### Dependencies & Supply-Chain Hygiene
- **Dependabot Security & Patch Updates (`0` Overrides):** Updated `hono` to `4.13.23`, `@tanstack/form-core` to `1.33.6`, and `@tanstack/store` to `0.11.3`, removed the stale `minimumReleaseAgeExclude` entry for `hono@4.13.17` from `pnpm-workspace.yaml`, and refreshed `pnpm-lock.yaml` so transitive `cross-spawn` resolves to `7.1.2` and `ws` resolves to `8.23.1` with zero overrides while keeping `react` / `react-dom` pinned at `19.3.0` in lockstep with offline CI clean-room tarball smoke tests.

### CI, CodeQL & Dependabot Governance
- **CodeQL Configuration & Action Updates:** Added `.github/codeql/codeql-config.yml` excluding `benchmarks/**`, `**/test/**`, and `**/*.test.ts` from production code scanning and updated `.github/workflows/codeql.yml` to pin both `github/codeql-action/init` and `github/codeql-action/analyze` to `7bac640ac6f64ac363059485c29a32930e1abf66` (`v4.39.6`).
- **Node 24-Native GitHub Actions & Dependabot Rules:** Updated `.github/workflows/{ci,codeql,release}.yml` to SHA-pinned `actions/checkout` `v7.0.1`, `pnpm/action-setup` `v6.1.1`, and `actions/setup-node` `v7.2.0`; updated `.github/dependabot.yml` to group `github/codeql-action*` updates and ignore semver-major updates for `typescript`, `@types/node`, and `solid-js`.

### Verified Metrics (`v0.4.2`)
- **Tests:** `936 / 937` (`936` passing, `1` optional sibling skip, `0` failures) across `301` suites (`911 / 292` workspace + `25 / 26` across `9` benchmark suites).
- **Release Tarballs (`Apache-2.0`):** `5 / 5` tarballs totaling `351,234 B` (`0` `.map` files).

---

## [0.4.1] — 2026-11-22 — Declaration Packaging, Cold-Worker Multi-Tenant Hydration & IP Hygiene

### Packaging & Verification
- **Post-`tsc` `.d.ts` Extension Rewriter (`scripts/rewrite-dts-extensions.mjs`):** Automatically rewrites emitted relative `.ts`/`.tsx`/`.mts`/`.cts` module specifiers inside `*.d.ts`, `*.d.mts`, and `*.d.cts` declarations across all `5` packages (`@j-tech/taac`, `@j-tech/taac-http`, `@j-tech/taac-mcp`, `@j-tech/taac-ui`, `@j-tech/taac-j-agent`) to `.js`/`.mjs`/`.cjs` while leaving `src/` `.ts`/`.tsx` imports untouched for Node 22+ native type-stripping.
- **Clean-Room 12-Subpath TypeScript Consumer Gate (`scripts/pack-release.mjs` & CI):** Fails closed on any unrewritten `.d.ts` specifier (`[DTS-UNREWRITTEN-EXT]`) or machine-local path leak inside packed tarballs, and compiles an isolated temporary consumer project (`strict: true`, `moduleResolution: "NodeNext"`, `skipLibCheck: false`) exercising value and type imports across all `12` package entrypoints including `@j-tech/taac-ui/solid/jsx-runtime` and `@j-tech/taac-ui/solid/jsx-dev-runtime`.

### Security & Privacy
- **Cold-Worker Multi-Tenant `PiiVaultStorePort` Hydration:** Forwarded `tenantId` in `maybeElicitLaw4Confirmation()` (`@j-tech/taac-mcp`) and `createRestProxyPort()` (`@j-tech/taac-http`), enabled `restoreTokensInRam(..., { strict: true })` fail-closed `400 ERR_UNKNOWN_PII_REF` guards prior to outbound REST proxy calls, and generalized `restoreTokensInRam` error messaging for all in-RAM token restoration paths.
- **`minRole: 'user'` Step-Up Floor, Exports & `zatca_tin` / `credit_card` PDPL Coverage:** Allowed `callerRole: 'user'` to execute `requiresStepUp` tools declared with `policy.minRole === 'user'` via `options.verifyStepUp` or `stepUpConfirmed: true` (while rejecting `irreversibleConfirmed` / `attestedIrreversible` fallbacks for `'user'`), re-exported `collectPiiHandlesFromValue` and `toAsciiDigits` from `@j-tech/taac` and `@j-tech/taac/node`, added `'zatca_tin'` masking/placeholders, and added linear-time `zatca_tin` and `credit_card` free-text scrubbing (`ASCII` and `Arabic-Indic` digits) in `scrubFreeTextPii()`.

### Documentation & Hygiene
- **Accurate Quickstarts & Scope Clarification:** Fixed single-use `dryRunApprovalToken` reuse in `@j-tech/taac-http`'s streaming quickstart (`dryRun` per call) and clarified that `auditor` callers may only `dryRun` tools with `policy.minRole === 'auditor'` in `@j-tech/taac`'s `README.md`.
- **OSS IP Hygiene:** Replaced personal-name strings in test fixtures with neutral synthetic placeholders and removed internal governance codes from package JSDoc, comments, and test descriptions while preserving all public exported symbol names for SemVer patch compatibility.

### Verified Metrics (`v0.4.1`)
- **Tests:** `926 / 927` (`926` passing, `1` optional sibling skip, `0` failures) across `297` suites (`902 / 288` workspace + `24 / 25` across `9` benchmark suites).
- **Release Tarballs (`Apache-2.0`):** `5 / 5` tarballs totaling `348,764 B` (`0` `.map` files).

---

## [0.4.0] — 2026-11-21 — Enterprise Hardening, Curated Surface Barrels & GA Baseline

### Security & Perimeter Hardening
- **Opt-In Credential Forwarding & Origin Allowlisting:** Defaulted `forwardCallerCredentials` to `false` across `@j-tech/taac-http`, `@j-tech/taac-mcp`, and `@j-tech/taac-j-agent`; added mandatory `allowedCredentialOrigins` checks in `createRestProxyPort()`, omitted `Cookie` and CSRF headers unless explicitly opted in, rejected untrusted outer UDS `callerCredentials`, enclosed forwarded secrets in non-enumerable `CallerCredentialsPort` containers, and stripped credentials unconditionally across custom `ctx.ports`, `dryRun` receipts, review logs, and errors.
- **SSRF, DNS-Rebinding & OpenAPI 3.x DoS Defenses:** Hardened `createRestProxyPort()` and `defineHttpProxyTool()` against numeric IPv4/IPv6 CIDR and transition-address SSRF, DNS-rebinding private IP resolution, redirect hops, and unbounded upstream responses (`maxResponseBytes`); enforced strict `parseOpenApiToToolDrafts()` expansion budgets (`maxSpecBytes`, `maxDepth`, `maxExpandedNodes`, `trustVendorExtensions: false`, `__proto__` filtering, and explicit Swagger 2.0 rejection); and protected HTTP `POST` routes with `application/json`, `Origin` / `Sec-Fetch-Site` CSRF validation, and `null`-throw error safety.
- **Streamable HTTP MCP Protections:** Enabled DNS-rebinding `Host` and `Origin` `403` enforcement by default on `createMcpStreamableHttpGateway()`, eliminated SSE-spanning session deadlocks across concurrent `notifications/cancelled` and `elicitation/create` requests, forwarded request correlation IDs and `AbortSignal`s cleanly, and added lifecycle `.close()` / `.stop()`, `.gateway`, `URIError` / `DELETE` hardening, and `unref()`ed idle session reaping.
- **Same-Origin Dev `/ui` Session Auth (`examples/zatca-invoice-slice`):** Bound an `HMAC-SHA256`-signed `HttpOnly; SameSite=Lax` dev `/ui` session cookie (`taac_ui_session`) with `Origin` and `Sec-Fetch-Site` checks in `startZatcaUnifiedServer()` when no custom `httpContextFactory` is supplied (`allowUnverifiedClaimsForDev: false`).

### Reliability, Runtime & IPC
- **Zod v4 Schema Richness & Exact Optional Types:** Added full `.transform()`, `.pipe()`, `z.date()`, `z.coerce.date()`, `z.bigint()`, `z.record()`, `z.tuple()` positional indexing, and `ZodPipe` claim unwrapping across core compilation, strict OpenAI schema generation, and UI form descriptors; added explicit `| undefined` compatibility for `--exactOptionalPropertyTypes` consumers and optional `requireExplicitReversibility` enforcement.
- **Single-Use Approval Locks, Crash-Safe Undo & Lazy `node:sqlite`:** Enforced single-use `dryRunApprovalToken` JTI replay tracking and strict `tenantId !== undefined` binding; added `UNDO_PENDING` pre-compensation locking, active-transaction LRU pinning, composite saga compensation hardening, distributed lock hooks (`acquireIdempotencyLock` / `releaseIdempotencyLock`), safe telemetry isolation, and lazy `node:sqlite` loading inside `@j-tech/taac/node` (`0` bare-import `ExperimentalWarning` on Node 22).
- **Zero-Downtime `J-Agent` UDS Rotation & Float64 Routing (`@j-tech/taac-j-agent`):** Added rolling `previousSecrets` HMAC verification, socket idle timeouts, `maxConnections` and write backpressure guards, bounded `frameQueue` flushing during `stop()`, strict `lstatSync` / `sun_path` validation, and Float64 MRL cosine routing normalization.

### UI, ZATCA Reference & Developer Experience
- **WCAG 2.1 AA Auto-UI & SolidJS Stability (`@j-tech/taac-ui`):** Hardened contrast ratios (`>= 4.5:1` / `3.0:1`) and ARIA state wiring across all `4` presets, eliminated SolidJS step remounting and 12-row array re-indexing glitches, added 0-arg SSR styling callbacks and camelCase CSS normalization, enforced `BlobUploadPort` MIME/SVG/`10 MiB`/`50 MiB` (`DEFAULT_MAX_TOTAL_BLOB_BYTES`) upload caps, and hardened `ToolFormController` promise-identity concurrency tracking.
- **Complete Saudi ZATCA Phase-2 Tags `1..9` & Binary TLV (`examples/zatca-invoice-slice`):** Implemented full binary-safe TLV encoding for ZATCA Phase-2 Tags `1..9`, VAT registration checks, exact decimal halala parsing, `pii()`-masked customer names, and `BlobUploadPort`-backed QR code artifacts.
- **Curated Public Barrels (`100%` JSDoc) & Community Guides:** Replaced wildcard `export *` barrels across all `11` public package entrypoints with curated named exports and `100%` JSDoc coverage (`0` missing docs, `'use client';` preserved on Line 1 of React modules), and added `CODE_OF_CONDUCT.md`, GitHub issue/PR templates, `benchmarks/README.md`, `examples/zatca-invoice-slice/README.md`, `SECURITY.md` threat model, SemVer policy, and production Redis/CORS/rate-limit guides.

### Verified Metrics (`v0.4.0`)
- **Tests:** `913 / 913` passing across `289` suites (`890 / 280` workspace + `23 / 9` benchmark).
- **Release Tarballs (`Apache-2.0`):** `5 / 5` tarballs totaling `346,283 B` (`0` `.map` files).

---

## [0.3.1] — Open-Source Packaging, PDPL Article 29 Alignment, Security & Benchmark Portability

### Added & Packaging
- **Zero-Bloat Tree-Shaking & Explicit Subpaths:** Marked all `5` packages `"sideEffects": false` and lazy-wrapped internal schema definitions (`/*#__PURE__*/`), cutting browser client bundle output for `createTaacClient` (`@j-tech/taac-http`) by `42x`; exposed dedicated `@j-tech/taac-http/client` subpath alongside `hono` `^4.13.17` range support.
- **Framework-Isolated `@j-tech/taac-ui` & React Server Components:** Kept `@j-tech/taac-ui` root strictly framework-neutral (`types`, `theme`, `mask`, `headless`, zero `react`/`solid-js` imports), isolated React and SolidJS components exclusively under `@j-tech/taac-ui/react` and `@j-tech/taac-ui/solid`, and added `'use client';` directives to all React client-hook modules.
- **Node 22+ `require(esm)` & Clean npm Compatibility:** Added `"default"` conditions across all package `"exports"` entries, declared `"engines": { "node": ">=22.0.0" }`, dropped unused non-optional `zod` `peerDependencies` from HTTP, MCP, and `J-Agent` adapters (preventing `npm` `ERESOLVE` conflicts on Zod v3 applications), enforced clean `dist/` builds with `0` `.map` files in `.tarballs/` (`5/5` tarballs totaling `246,266 B`), and guarded `prepublishOnly` with a `pnpm`-only check (`pnpm build && pnpm typecheck`).
- **Apache-2.0 Governance, SPDX & CI Hardening:** Restored the full Apache-2.0 Appendix to `LICENSE`, tailored per-package `NOTICE` attributions (including transitive MIT/ISC/BSD dependencies), added `TRADEMARKS.md` and `SPDX-License-Identifier: Apache-2.0` source headers, SHA-pinned GitHub Actions CI across Node 22 & 24 with clean-room tarball consumer verification, and added tag-driven provenance `release.yml` and Dependabot configuration.

### Security & Compliance
- **Saudi PDPL Article 29 Standardization:** Aligned all residency, cross-border transfer, and PII-masking citations across source code, TypeScript declarations, reference apps, and documentation to **PDPL Article 29**, enforced by automated release gates.
- **Linear-Time PII Email Scrubbing:** Replaced quadratic regular-expression matching in `scrubFreeTextPii()` with linear-time email detection (`< 5 ms` on 40K-character inputs).
- **Canonical MCP Session Owner Keys & Untrusted Tag Neutralization:** Bound stateful Streamable HTTP MCP sessions via canonical `JSON.stringify([tenantId, callerId])` keys (eliminating colon-delimiter collisions) and hardened `wrapUntrustedResult()` against `undefined` inputs and variant closing `</tool_result>` tags.
- **Strict Repository & License Verification:** Updated automated gate checks to reject `UNLICENSED` on publishable packages, enforce license presence fail-closed, scan all tracked files for machine-local paths or internal blueprint references, and expand non-PRC supply-chain checks.

### Benchmarks & Documentation
- **Standalone Clone Portability:** Normalized machine-local filesystem paths in recorded benchmark artifacts to portable repo-relative/logical identifiers, pinned offline tarball transitive resolution (`@hono/node-server`) across `pack:release` and benchmark scaffolds, and allowed standalone offline suites to skip optional sibling packages cleanly when absent.
- **Runnable Quickstarts & Benchmark Transparency:** Fixed SolidJS SSR quickstart configuration (`@j-tech/taac-ui/solid`), updated `README.md` quickstarts to compile and run directly, and documented heuristic token estimation (`~chars/4 est.`), out-of-the-box SDK defaults, intentional cold-boot/dispatch safety overhead, `N = 4` paired sample disclosures, and live `12B` wall-time/prompt-token tradeoffs.

### Verified Metrics (`v0.3.1`)
- **Tests:** `798 / 798` passing across `246` suites (`775 / 237` workspace + `23 / 9` benchmark).
- **Release Tarballs (`Apache-2.0`):** `5 / 5` tarballs totaling `246,266 B` (`0` `.map` files).

---

## [0.3.0] — `Apache-2.0` Release, Paired Benchmarks & Agentic/DX Completeness

### Added
- **Multi-Tool Composite `TransactionScope`:** `runtime.createTransaction()`, `runtime.withTransaction()`, and `runtime.executeTransaction()` issuing cryptographic `groupUndoToken` (`grp_undo_...`) handles with deterministic `LIFO` reverse compensation (`N -> ... -> 1`) on mid-chain failure or 1-click turn rollback (`0.0 B` raw PII persisted in ledger), projected across HTTP (`/transactions`, `/transactions/execute`), MCP (`taac_execute` `steps` + `taac_transaction`), and Mode `0660` UDS.
- **End-to-End Inference, Standard Schema v1 & Enterprise Ports:** Zero-runtime-byte `InferToolMap<TTools>`, `ToolIds<TTools>`, `ToolInputById`, and `ToolOutputById` generics across `createRuntime`, `createTaacClient<TTools>()` (`@j-tech/taac-http/client`), `ResidentClient<TTools>`, `ResidentServer<TTools>`, and `createTypedToolFormController`; full `@standard-schema/spec` v1 JSON Schema (`input` + `output` + `$defs`/`definitions`/`$ref`) support; plus optional `PiiVaultStorePort` (`createInMemoryPiiVaultStore`), PDPL-safe `TelemetryPort`, `previousSystemSecrets` rolling key rotation, and `requireComputeStateHash`.
- **Structured Forms, `BlobUploadPort`, Lookups & Component Slots:** Repeating array rows (`Add` / `Remove`) and nested object field groups in React 19 and SolidJS 1.9 `<ToolActionForm />` (`1:1` parity), declarative `lookupToolId` async select loaders, `BlobUploadPort` (`blob:sha256:<64hex>`, `0` Base64 bloat), `<ToolOutputView />` (`table` / `kv` / `cards`), and `components?: TaacComponentSlots` (`Input`, `Select`, `Checkbox`, `Button`, `Badge`, `Card`) across all `10/10` UI components.
- **Streaming Progress, Cancellation & Complete Modern MCP:** Cooperative `ToolContext.signal?: AbortSignal` and PDPL-scrubbed `ToolContext.reportProgress()` routed to HTTP `?stream=sse|ndjson`, Mode `0660` UDS frames, and MCP `notifications/progress`; `toToolAnnotations()`, `taac://` `Resources` (`taac://catalog`, `taac://policies`, `taac://tools/{toolId}`), Hono-mountable Streamable HTTP gateway (`createMcpStreamableHttpGateway`), and per-step confirmation elicitation.
- **Bilingual (`AR/EN`) Lexical Ranker & `ToolRouterPort`:** Zero-dependency Arabic/English Okapi BM25 + consonantal root-skeleton ranker (`rankCatalogTools` / `toFilteredCompactCatalog`) keeping filtered compact catalog slices `< 250` tokens at `500+` tools, plus `createMrlProbeToolRouter` (`128D` MRL probe with automatic BM25 fallback) in `@j-tech/taac-j-agent`.
- **OSS Package Docs & `Apache-2.0` Cutover:** Self-contained outcome-first `README.md` guides for all 5 packages (`core`, `adapter-http`, `adapter-mcp`, `adapter-j-agent`, `adapter-ui`), root & per-package `LICENSE` (`Apache-2.0`) and `NOTICE` (`J-Tech`, Saudi Arabia), root `CHANGELOG.md`, `SECURITY.md`, and `CONTRIBUTING.md`, `"publishConfig": { "access": "public" }`, `"prepublishOnly": "pnpm build && pnpm typecheck"`, canonical `https://github.com/J-Tech-sa/J-TaaC` alignment, `0` internal docs in repository or tarballs, and strict tarball `files` allowlists (`dist`, `README.md`, `LICENSE`, `NOTICE`) excluding `src/` and `test/`.
- **Paired Full-Stack Ecosystem Benchmarks (`N = 4` Scenarios / `16` Paired Runs):** Evaluated alongside `J-Design v0.2.0` on `gemini-3-flash-preview` (recorded as `gemini-3.8-flash` / fallback `gemini-3-flash-preview`) and offline `J-Agent B1: 12B`. `Pass (<= 1 repair)` improved from `1/4` to `3/4` on Gemini (`100%` DOM, `98.96%` rubric, `-38.24%` wall time) and `0/4` to `3/4` on `12B` (`0.0 B` WAN / `$0.00` COGS), with `Turn-1 Pass@1` at `1/4 (25.00%)` (`FS-03`, Control `0/4`). Upfront guide tokens fell `-43.30%`, while full session `meanPromptTokens` grew `+188.8%` (`9,654.75 -> 27,885.50`) on Gemini and `+237.4%` (`8,249.00 -> 27,834.25`) on `12B`, and `12B` mean wall time rose `+23.66%` (`267.13 s -> 330.32 s`, `FS-01` `65.22% -> 0%`).

### Security & Hardening
- **Core Kernel & Saudi PDPL Vault:** Null-prototype `ROLE_RANKS` (`Object.hasOwn`) defeating prototype-key RBAC bypasses; pre-commit idempotency check in `executeWithTransaction` preventing destructive saga rollbacks on retry; tenant-partitioned `PiiSessionVault` keys + `scrubFreeTextPii()` on `DryRunReceipt.summary` and thrown errors; single-flight `executeTool` coalescing; SQLite WAL `busy_timeout` cold-start ordering + `purgeExpired()`; honest `verifyUndo` gate requiring explicit `computeStateHash` in `mockPorts`; and unified state-hash precedence letting `ports.computeStateHash` supersede empty wire fallback closures across HTTP/MCP/UDS.
- **Enterprise Wire Surfaces:** RBAC + `plane-1` filtering on UDS `list`/`describe` and MCP `taac_inspect_tool`; per-step tool port & state-hash isolation; tenant-scoped `scrubErrorForVault` formatting across HTTP and MCP elicitation; per-request `contextFactory(req)` + `JSON.stringify([tenantId, callerId])` session-owner binding + `sessionTtlMs` lazy eviction (`0` background timers) on MCP Streamable HTTP; `413` `maxBodyBytes` caps across HTTP and MCP; fail-closed `NonceReplayCache` capacity; `0700` per-UID UDS runtime directory + `lstatSync` non-symlink check + `1,000 ms` stale probe timeout; deterministic mid-connect `ResidentClient.close()` rejection; chunk-list NDJSON framing; and `reader.cancel()` + `\r\n` SSE cleanup.
- **UI, ZATCA Slice, Supply Chain & Offline Composition:** Exact `BigInt` half-up 15% VAT math + UTF-8 `<= 255`-byte TLV checks + SQLite `BEGIN IMMEDIATE` `VOIDED` guards + ID-scoped `computeStateHash`; WCAG 2.1 AA contrast on `JTECH_LIGHT_THEME` (`#0284C7` -> `#0F172A`), dark-safe status badges, live `var(--jd-*)` bridge preservation + `:focus-visible` & `[dir="rtl"] pre, code` CSS rules; React 19 & SolidJS 1.9 `10/10` slot parity (no double `Card` borders, deduplicated `data-testid`, focus-preserving Solid slots, unified `solid-js` `JSX.Element` client + Node SSR runtime, single-line PDPL/stack error scrubbing, `compact` collapsible details, `opEpoch` cancellation, `finally` epoch guard, Step 1 `disabled` forwarding); `scripts/verify-gates.mjs` offline `pnpm-lock.yaml`, zero-coupling, keyboard-shortcut, benchmark workspace isolation, & `LICENSE`/zero-leak tarball auditing; plus verified `9`-tarball `pnpm install --offline` composition alongside `J-Design v0.2.0`.

### Verified Metrics (`v0.3.0`)
- **Tests:** `793 / 793` passing across `244` suites (`770 / 235` workspace + `23 / 9` benchmark).
- **Release Gates:** `12 / 12 PASS` (`9` deterministic CPU gates + `3` live `B1: J-Star 12B` GPU gates).

---

## [0.2.0] — Brand-Neutral Auto-UI, Preview Inspection & Live `12B` Verification

### Added
- **Brand-Neutral Auto-UI & `J-Design` CSS Bridge (`@j-tech/taac-ui`):** Switched default UI theme to brand-neutral `NEUTRAL_THEME` (`DEFAULT_TAAC_THEME`), added `NEUTRAL_DARK_THEME` and opt-in `JTECH_THEME` / `JTECH_LIGHT_THEME` presets in `PRESET_THEMES`, and introduced `toTaacThemeCssVars()` emitting `--taac-*` custom properties bound to `var(--jd-*, <fallback>)` with `0` runtime dependency on `@j-tech/design`.
- **Human-in-the-Loop Preview Deltas & Revision Feedback:** Added `computeDryRunFieldChanges()`, `compileDryRunFeedback()`, `ToolFormController.returnToEdit()` (non-destructive return from preview), and `ToolFormController.rejectPreview()` (`0.0 B` raw PII leak, `pii_ref:<16hex>` vault chaining).
- **Standalone 5-Package SDK & Reference Slice:** Completed `@j-tech/taac`, `@j-tech/taac-http`, `@j-tech/taac-mcp`, `@j-tech/taac-ui` (React 19 + SolidJS 1.9), `@j-tech/taac-j-agent`, and the 5-tool Saudi ZATCA Phase-2 reference slice (`examples/zatca-invoice-slice`).
- **Live `12B` Empirical Benchmarks:** Certified `94` logged live `B1: J-Star 12B` runs (`-68.71%` LoC, `7/7` 5-surface `Pass@1`, `100%` unseen NL + `5/5` `TAU-01..05`, `-85.29%` uncached / `-95.67%` cached prefill tokens, `10.69x` prefill speedup, `0.0 B` raw PII leaked).
