# `J-TaaC` Troubleshooting & Error Diagnostic Reference

> **Release Baseline:** **`v0.7.0`** · Complete diagnostic reference for core `TAAC_ERROR_CODES`, HTTP/Proxy/MCP/UDS wire errors, W3C `traceparent` / `onExecutionEvent` diagnostics, strict-CSP class mode, `--jt-*` / `--jd-*` CSS variable inheritance, RTL styling, `pnpm` isolated overrides, and Node.js `>= 22` `node:sqlite`. See also [`docs/ARCHITECTURE.md`](./ARCHITECTURE.md), [`docs/DEPLOYMENT.md`](./DEPLOYMENT.md), [`docs/BENCHMARKS.md`](./BENCHMARKS.md), [`SECURITY.md`](../SECURITY.md), and [`README.md`](../README.md).

---

## Contents

- [1. Core TAAC_ERROR_CODES Diagnostic Matrix (All 23 Codes)](#1-core-taac_error_codes-diagnostic-matrix-all-23-codes)
- [2. HTTP, Proxy, MCP & UDS Transport Error Matrix](#2-http-proxy-mcp--uds-transport-error-matrix)
- [3. Strict-CSP UI (stylingMode classes)](#3-strict-csp-ui-stylingmode-classes)
- [4. Host --jt-* / --jd-* CSS Inheritance, NEUTRAL_THEME & RTL Isolation](#4-host---jt-----jd--css-inheritance-neutral_theme--rtl-isolation)
- [5. Isolated pnpm v10/v11 Overrides, Offline Tarballs & Node 22 node:sqlite](#5-isolated-pnpm-v10v11-overrides-offline-tarballs--node-22-nodesqlite)
- [6. W3C traceparent, onExecutionEvent & hono ^4.13.28 Deduplication](#6-w3c-traceparent-onexecutionevent--hono-41328-deduplication)

---

## 1. Core `TAAC_ERROR_CODES` Diagnostic Matrix (All `23` Codes)

All `23` canonical constants exported by `TAAC_ERROR_CODES` (`packages/core/src/errors.ts`):

| Constant (`TAAC_ERROR_CODES`) | String Value | HTTP Status | Trigger & Resolution |
| :--- | :--- | :---: | :--- |
| `ERR_TOOL_UNVERIFIED` | `ERR_TOOL_UNVERIFIED` | `400` | Tool has `0` `goldenTests`, fails `expectOutput`, or fails `verifyUndo` symmetry at `createRegistry()`. Add deterministic in-memory `goldenTests` and ensure `undo()` restores `computeStateHash`. |
| `ERR_RBAC_DENIED` | `ERR_RBAC_DENIED` | `403` | Caller role below `policy.minRole`, missing/unverified `contextFactory` claims, unverified `x-caller-*` / `callerCredentials` payload, or declined/missing `requiresStepUp`. Bind claims server-side in `contextFactory` (`allowUnverifiedClaimsForDev: false`). |
| `ERR_FORBIDDEN` | `ERR_FORBIDDEN` | `403` | `auditor` invoking mutating/undo action, cross-tenant `undo`, explicit `irreversibleConfirmed: false`, or HTTP POST failing `Origin` / `Sec-Fetch-Site: cross-site` CSRF guard. |
| `ERR_DRYRUN_INPUT_MISMATCH` | `ERR_DRYRUN_INPUT_MISMATCH` | `403` | `execute()` input hash, `tenantId`, `callerId`, or `toolId` differs from the signed `dryRunApprovalToken`. Re-run `dryRun` for the exact caller and normalized payload. |
| `ERR_DRYRUN_STATE_DRIFT` | `ERR_DRYRUN_STATE_DRIFT` | `409` | Target record changed between `dryRun` and `execute`, or `requireComputeStateHash: true` saw an empty state hash. Re-run `dryRun` and scope `computeStateHash` to `input.<recordId>`. |
| `ERR_ALREADY_UNDONE` | `ERR_ALREADY_UNDONE` | `409` | `undoToken` or `groupUndoToken` is already `UNDONE` or cannot transition from current CAS status. Undo tokens are strictly single-use; read the execution receipt/ledger before retrying. |
| `ERR_COMPENSATION_FAILED` | `ERR_COMPENSATION_FAILED` | `500` | `tool.undo()` or `TransactionScope` LIFO compensation threw an error; record transitions to `COMPENSATION_FAILED` (`error.details` lists `rolledBackUndoTokens` / `uncompensatedUndoTokens`). Resolve downstream failure and retry group recovery if applicable. |
| `ERR_INPUT_VALIDATION_FAILED` | `ERR_INPUT_VALIDATION_FAILED` | `400` | Input failed Zod v4 / Standard Schema v1 validation, malformed JSON, invalid `Content-Length`, invalid proxy method/path parameter, or invalid server config (`maxMessageBytes`, `maxRecords`). |
| `ERR_TOOL_NOT_FOUND` | `ERR_TOOL_NOT_FOUND` | `404` | Requested `toolId` is not in `ToolRegistry` or HTTP endpoint route is unmatched (`notFound`). Verify registered IDs via `toCompactCatalog()` / `/taac/catalog`. |
| `ERR_DRYRUN_TOKEN_EXPIRED` | `ERR_DRYRUN_TOKEN_EXPIRED` | `401` | `dryRunApprovalToken` exceeded `tokenTtlMs` (`300_000` ms default). Re-run `dryRun` to issue a fresh approval token. |
| `ERR_DRYRUN_TOKEN_INVALID` | `ERR_DRYRUN_TOKEN_INVALID` | `403` | Missing required `dryRunApprovalToken`, invalid HMAC signature, replayed single-use `jti`, or declined irreversible confirmation challenge. Check shared `systemSecret` / `previousSecrets` across workers and never reuse tokens. |
| `ERR_IDEMPOTENCY_CONFLICT` | `ERR_IDEMPOTENCY_CONFLICT` | `409` | Same `idempotencyKey` was reused with a different `inputHash` or step list, SQLite `UNIQUE constraint failed`, or concurrent distributed lock conflict (`acquireIdempotencyLock`). Generate a unique `idempotencyKey` per distinct operation. |
| `ERR_UNDO_EXPIRED` | `ERR_UNDO_EXPIRED` | `410` / `409` | `UndoRecord.status === 'EXPIRED'` or `now > expiresAtMs` (`undoTool()` returns HTTP `410`). Increase `ttlMs` (`86_400_000` ms default on transactions) if longer undo windows are required. |
| `ERR_UNDO_TOKEN_NOT_FOUND` | `ERR_UNDO_TOKEN_NOT_FOUND` | `404` / `400` / `500` | `404` when `undoToken` is absent from ledger; `400` when empty or omitted from HTTP/MCP request; `500` when no `UndoLedger` is configured on `Runtime`. |
| `ERR_UNKNOWN_PII_REF` | `ERR_UNKNOWN_PII_REF` | `400` | `restoreTokensInRam(..., { strict: true })` encountered an unknown, expired, evicted, or cross-tenant `pii_ref:<16hex>` handle. Ensure shared `TAAC_PII_VAULT_SECRET` + `PiiVaultStorePort` across replicas and matching `tenantId`. |
| `ERR_CRYPTO_INVALID_KEY` | `ERR_CRYPTO_INVALID_KEY` | `400` | Empty secret passed to `PiiSessionVault`, `NodeCryptoProvider`, `createDryRunApprovalToken`, or session signing, or unavailable Web Crypto CSPRNG. Provide a non-empty secret (`>= 32` random bytes recommended). |
| `ERR_PLANE_ISOLATION_VIOLATION` | `403_PLANE_ISOLATION_VIOLATION` | `403` | Tool, UDS dispatch frame, or session envelope declared `'plane-1'` (or an unknown plane) or envelope/frame planes mismatched. `J-TaaC` tools must use `'plane-2'` or `'plane-3'` only. |
| `ERR_ABORTED` | `ERR_ABORTED` | `499` | Caller `AbortSignal` cancelled execution before start, during `raceWithAbort`, or inside `reportProgress()` (`wrapScrubbedProgress` `throwIfAborted`). Expected cooperative cancellation. |
| `ERR_TRANSACTION_CLOSED` | `ERR_TRANSACTION_CLOSED` | `409` | `tx.dryRun()`, `tx.execute()`, or `tx.rollback()` called on a `TransactionScope` already in `COMMITTED`, `ROLLED_BACK`, or `COMPENSATION_FAILED` state. Open a new `withTransaction()`. |
| `ERR_IRREVERSIBLE_IN_TRANSACTION` | `ERR_IRREVERSIBLE_IN_TRANSACTION` | `400` | Mutating tool without `undo()` invoked inside `TransactionScope`. Implement `undo()` or pass `{ allowIrreversibleSteps: true }` explicitly if intended. |
| `ERR_REVERSIBILITY_UNDECLARED` | `ERR_REVERSIBILITY_UNDECLARED` | `400` | Mutating tool missing `undo()` and `irreversibleReason`, contradictory `policy.reversibility` vs `tool.reversibility`, or missing explicit reversibility when `requireExplicitReversibility: true`. |
| `ERR_NEEDS_UNDO_HANDLER` | `ERR_NEEDS_UNDO_HANDLER` | `403` | Tool declared `reversibility: 'needs_undo_handler'` (e.g., generated mutating OpenAPI draft). Implement deterministic `undo()` or explicit `reversibility: 'irreversible'` + `irreversibleReason`. |
| `ERR_LEDGER_CORRUPT` | `ERR_LEDGER_CORRUPT` | `500` | `SqliteWalUndoLedger` failed `JSON.parse()` on persisted `undo_data` or `receipt_data`. Inspect database integrity (`PRAGMA integrity_check;`) and restore from backup. |

---

## 2. HTTP, Proxy, MCP & UDS Transport Error Matrix

| Surface | Error / JSON-RPC Code | HTTP Status | Cause & Fix |
| :--- | :--- | :---: | :--- |
| **HTTP / Proxy** | `ERR_PROXY_SSRF_DENIED` | `403` | Blocked scheme (non-`http:`/`https:`), host not in `allowedHosts`, metadata/forbidden CIDR (including IPv6 embedded IPv4 transitions), DNS resolution to private/loopback/CGNAT IP, or path traversal (`..`, `%2f`). Add intended origin to `allowedHosts` (never `'*'`) and set `allowPrivateResolvedIps: true` only for vetted internal upstreams. |
| **HTTP / Proxy** | `ERR_PROXY_UPSTREAM_ERROR` | `4xx` / `5xx` (`502` fallback) | Upstream REST API returned non-2xx HTTP status (`error.details` preserves scrubbed `{ status, url, data }`). |
| **HTTP / Proxy** | `ERR_PROXY_REQUEST_FAILED` | `502` | Network, TLS, or redirect error (`redirect: 'error'`) reaching upstream proxy target. Check upstream reachability and disable redirects on proxy endpoints. |
| **HTTP / Client / UDS** | `ERR_TIMEOUT` | `504` | Outbound proxy (`timeoutMs`, default `30_000` ms), `createTaacClient` (`timeoutMs`), or UDS `ResidentClient` (`DEFAULT_CLIENT_TIMEOUT_MS = 5_000` ms) timed out. Raise per-call `timeoutMs` or optimize upstream handler. |
| **HTTP / MCP / Proxy / Client** | `ERR_PAYLOAD_TOO_LARGE` | `413` / `502` | Inbound HTTP/MCP body exceeded `maxBodyBytes` (`1_048_576` = `1 MB` -> `413` / MCP `-32000`), OR upstream proxy (`5 MB`) / browser client (`10 MB`) response exceeded `maxResponseBytes` (`502`). Adjust `maxBodyBytes` / `maxResponseBytes` appropriately. |
| **HTTP** | `ERR_UNSUPPORTED_MEDIA_TYPE` | `415` | HTTP `POST` or request with non-empty body lacked `Content-Type: application/json` (or `application/*+json`). Send `Content-Type: application/json`. |
| **HTTP Proxy Tool** | `ERR_PORT_MISSING` | `500` | `defineHttpProxyTool()` executed without `restProxy` in `ctx.ports` or tool config. Inject `createRestProxyPort()` into `createRuntime({ ports: { restProxy } })`. |
| **HTTP / MCP / Client** | `ERR_EXECUTION_FAILED` | `500` | Unhandled non-`TaacError` / non-Zod exception inside handler or stream (`redactInternalErrors: true` masks message to `'Internal server error'`). |
| **Node Storage** | `ERR_SQLITE_UNAVAILABLE` | `500` | `SqliteWalUndoLedger` could not load `process.getBuiltinModule('node:sqlite').DatabaseSync`. Use **Node.js `>= 22.5.0`** with built-in SQLite support on servers; keep browser code on `@j-tech-sa/taac`. |
| **MCP HTTP** | JSON-RPC `-32001` (`Session not found`) | `404` | `mcp-session-id` header is unknown or exceeded `sessionTtlMs` (`1_800_000` ms) / `maxSessions` (`1024`). Re-initialize MCP session. |
| **MCP HTTP** | JSON-RPC `-32003` (`ERR_RBAC_DENIED`) | `403` | `Host` header not in `allowedHosts` (`localhost`, `127.0.0.1`, `[::1]`, `::1`), invalid/cross-origin `Origin`, or `mcp-session-id` accessed by different `(tenantId, callerId)`. Configure `allowedHosts` / `allowedOrigins` explicitly behind reverse proxies. |
| **UDS** | `ERR_SIGNATURE_INVALID` | `403` | `HMAC-SHA256` verification failed against `secret` and `previousSecrets`, malformed 64-hex signature, or unexpected top-level keys on nested `v: 1` envelope. Verify `RFC 8785` JCS (`canonicalizeJson`) signing target and secret parity. |
| **UDS** | `ERR_SESSION_INVALID` | `400` / `401` | Missing envelope (`401`), missing/invalid required payload fields, `exp - iat > 60_000` ms (`SESSION_TTL_MAX_MS`), conflicting `userId`/`callerId`, or embedded `callerCredentials` inside signed payload (`400`). |
| **UDS** | `ERR_SESSION_EXPIRED` | `401` | `exp <= now - clockSkewToleranceMs` (`5_000` ms). Mint fresh short-lived envelopes (`<= 60s`) per request. |
| **UDS** | `ERR_CLOCK_SKEW` | `401` | `iat > now + clockSkewToleranceMs` (`5_000` ms). Synchronize host clock via NTP or check `nowMs`. |
| **UDS** | `ERR_REPLAYED_NONCE` | `403` | `NonceReplayCache` detected reuse of an unexpired cryptographic `nonce`. Generate a fresh CSPRNG `nonce` per dispatch frame. |
| **UDS** | `ERR_NONCE_CACHE_SATURATED` | `429` | `NonceReplayCache` (`nonceCacheCapacity = 10_000` default) filled with unexpired nonces; fails closed instead of evicting live nonces. Raise capacity or check for nonce flood. |
| **UDS** | `ERR_FRAME_OVERFLOW` | `400` | NDJSON line exceeded `maxMessageBytes` (`DEFAULT_MAX_MESSAGE_BYTES = 4 MB`, `MIN_MESSAGE_BYTES = 1024`). Use content-addressed blob handles (`blob:sha256:<64hex>`) instead of Base64 payloads. |
| **UDS** | `ERR_MALFORMED_MESSAGE` | `400` | Invalid JSON NDJSON line, non-object frame, missing message `id`, or missing nested `payload`. Ensure `\n`-delimited JSON frames carry required `id`. |
| **UDS** | `ERR_UDS_DISCONNECTED` | `503` | Socket closed before connect/response or `ResidentClient` not connected. Check `ResidentServer.start()`, socket path, and Mode `0660` permissions (`0700` parent dir). |
| **UDS** | `ERR_INVALID_HOST_ID` | `400` / `403` | `appId` or `hostId` failed `/^[a-zA-Z0-9_-]+$/`, `socketPath` exceeded `sun_path` (`107`/`103` bytes), parent dir is a symlink (`400`), or fallback dir UID does not match current UID (`403`). |

---

## 3. Strict-CSP UI (`stylingMode: 'classes'`)

By default, React and SolidJS components in `@j-tech-sa/taac-ui` use `stylingMode="inline"` so applications render immediately without setting up a stylesheet. Under strict Content-Security-Policy headers (`style-src 'self'; style-src-attr 'none'`), browsers block inline `style=` attributes.

1. **Switch all UI components to class mode (`0` inline `style=` attributes):**

```tsx
import { ToolActionFlow } from '@j-tech-sa/taac-ui/react'; // or '@j-tech-sa/taac-ui/solid'

<ToolActionFlow
  controller={controller}
  descriptor={descriptor}
  stylingMode="classes"
  locale="en"
/>
```

2. **Serve the static `.taac-*` stylesheet:**
   - Standalone apps: write or serve `toTaacUiStylesheet(theme, { includeVars, layer })` (emits `:root` `--taac-*` variables + risk badge variables + `TAAC_UI_COMPONENT_CSS`, unlayered by default or wrapped in `@layer` when `layer` is `true` or a sanitized layer name) from a static `.css` asset route covered by `style-src 'self'`.
   - Apps already defining `--jt-*`, `--jd-*`, or `--taac-*` custom properties: call `toTaacUiStylesheet(undefined, { includeVars: false, layer: 'jt.components' })` (or omit `layer` for unlayered mode) or import `TAAC_UI_COMPONENT_CSS` directly to avoid duplicate `:root` declarations.
3. **Token Sanitization Guarantee:** `sanitizeCssTokenValue()` validates all color and font tokens before CSS serialization (while linear `theme.cssVars` bridge parsing accepts both `var(--jt-...)` and `var(--jd-...)` declarations), falling back to `NEUTRAL_THEME` if any value contains `;`, `{`, `}`, `<`, `>`, `\`, `/*`, `*/`, `url(`, `expression(`, `image-set(`, `src(`, `@import`, `http:`/`https:`, unclosed quotes, or unbalanced parentheses.

---

## 4. Host `--jt-*` / `--jd-*` CSS Inheritance, `NEUTRAL_THEME` & RTL Isolation

- **Brand-Neutral Defaults (`PRESET_THEMES`):** `@j-tech-sa/taac-ui` ships brand-neutral `NEUTRAL_THEME` as `DEFAULT_TAAC_THEME` (WCAG AA contrast, offline system fonts, `0` external CDN requests) alongside `NEUTRAL_DARK_THEME` and opt-in Carbon Black (`JTECH_THEME`) / Paper White (`JTECH_LIGHT_THEME`) presets (`PRESET_THEMES = { neutral, 'neutral-dark', jtech, 'jtech-light' }`, featuring monochrome primary CTAs, `#FFFFFF` light editable inputs, `1px` hairlines, `6px` semantic dots, and adaptive `30–32px` desktop / `>= 44x44 px` touch sizing).
- **Automatic `--jt-*` -> `--jd-*` -> `--taac-*` Host Variable Inheritance:** `toTaacThemeCssVars()` (`DEFAULT_TAAC_CSS_VARS`) and `resolveComponentStyleTokens()` emit `--taac-*` tokens backed by `var(--jt-*, var(--jd-*, <fallback>))` (`--jt-bg`/`--jd-bg`, `--jt-surface`/`--jd-surface`, `--jt-surface-2`/`--jd-bg-subtle`, `--jt-active`/`--jd-surface-elevated`, `--jt-input-bg`/`--jd-surface-inset`, `--jt-border`/`--jd-border`, `--jt-border-strong`/`--jd-border-strong`, `--jt-ink`/`--jd-text`, `--jt-ink-2`/`--jd-text-secondary`, `--jt-ink-3`/`--jd-text-muted`, `--jt-cta-bg`/`--jd-cta-bg`, `--jt-cta-ink`/`--jd-cta-ink`, `--jt-brand`/`--jd-accent`, `--jt-brand-tint`/`--jd-accent-subtle`, `--jt-ok`/`--jd-success`, `--jt-warn`/`--jd-warning`, `--jt-crit`/`--jd-danger`, `--jt-ctl-h`/`--jt-input-h`/`--jd-target-min`, `--jt-font-sans`/`--jd-font-sans`, `--jt-font-ar`/`--jd-font-ar`, `--jt-font-mono`/`--jd-font-mono`).
  - **Symptom:** *Host `--jt-*` or `--jd-*` theme changes are ignored by `<ToolActionFlow />`.*
  - **Fix:** Omit the `theme` prop (or include `--jt-*` / `--jd-*` bridge variables in `theme.cssVars`). When `theme` is omitted (`explicitTheme === undefined`), `resolveComponentStyleTokens()` emits `var(--jt-*, var(--jd-*, var(--taac-*, <fallback>)))` dynamically; passing an explicit static `theme` object pins `--taac-*` to that preset's literal colors.
- **Arabic RTL & Code/Token LTR Isolation:** Pass `locale="ar"` (or `dir="rtl"`). Built-in rules in `toTaacThemeCssVars()` and `TAAC_UI_COMPONENT_CSS` set `direction: rtl; text-align: start;`, reset Tailwind tracking utilities (`letter-spacing: normal`), and isolate `<pre>`, `<code>`, `.taac-diff-pre`, `.taac-mono`, and `[data-taac-mono="true"]` with `direction: ltr; unicode-bidi: isolate;` so JSON diffs, IBANs, `pii_ref:<16hex>` tokens, and error codes never reverse characters in Arabic UIs.

---

## 5. Isolated `pnpm` `v10`/`v11` Overrides, Offline Tarballs & Node 22 `node:sqlite`

- **`pnpm` Ignores `package.json` `pnpm.overrides`:**
  - `pnpm` v10/v11+ reads `overrides` strictly from top-level `pnpm-workspace.yaml` (not `package.json` `"pnpm": { "overrides": ... }`). Copy `externalPnpmConfig.pnpmWorkspaceYaml.overrides` from `.tarballs/manifest.json` (generated by `pnpm pack:release`) into your consumer `pnpm-workspace.yaml` alongside `nodeLinker: isolated` and `blockExoticSubdeps: true`.
- **`ERR_PNPM_NO_OFFLINE_TARBALL` During `--offline` Installs:**
  - Ensure the workspace store is pre-warmed (`pnpm install --frozen-lockfile --ignore-scripts`) before running clean-room `--offline --ignore-scripts --store-dir <store>` installs, and confirm all transitive dependency pins in `pnpm-workspace.yaml` `overrides` (`@hono/node-server`, `@standard-schema/spec`, `@tanstack/form-core`, `@tanstack/store`, `hono`, `pkce-challenge`, `zod`) match the cached lockfile versions exactly.
- **Node.js `>= 22` & `node:sqlite` Runtime Notes:**
  - Server packages require `"engines": { "node": ">=22.0.0" }`, and `SqliteWalUndoLedger` uses native `node:sqlite` (`DatabaseSync`, available in Node `>= 22.5.0`) via `process.getBuiltinModule('node:sqlite')`.
  - Always call `await ledger.close()` during graceful shutdown to checkpoint the WAL (`PRAGMA wal_checkpoint(TRUNCATE);`) and preserve `0o600` file permissions cleanly.

---

## 6. W3C `traceparent`, `onExecutionEvent` & `hono ^4.13.28` Deduplication

- **Malformed `traceparent` Header Silently Ignored (Fresh `traceId` Emitted):**
  - `parseTraceparent()` fails safe without throwing: inputs exceeding `256` bytes, containing control characters, using version `ff`, carrying all-zero `traceId`/`parentId`, having trailing characters on version `00`, or containing uppercase hex are silently rejected (`undefined`). `resolveTraceContext()` falls back cleanly to the next valid source (`contextFactory` / `contextOverrides` > transport header > `_meta.traceparent` / `verified.metadata.traceparent`) or generates a fresh CSPRNG `traceId`. Verify lowercase W3C `00-<32hex>-<16hex>-<2hex>` formatting if downstream traces split.
- **`onExecutionEvent` or `TelemetryPort` Throws / Rejects Silently:**
  - By design, `safeEmitExecutionEvent()` and `createSafeTelemetryRecorder()` catch synchronous throws and attach no-op rejection handlers to returned promises so faulty observability sinks can never abort tool executions or leave `UndoRecord` state inconsistent. Attach a `try/catch` inside your own sink callback to log sink delivery errors separately.
- **Duplicate `hono` Versions After Upgrading to `^4.13.28`:**
  - Upgrading direct `hono` ranges to `^4.13.28` can leave an older transitive `hono` entry under `@hono/node-server` in `pnpm-lock.yaml`. Run `pnpm dedupe --ignore-scripts` so the lockfile collapses cleanly to a single `hono@4.13.28` resolution, then regenerate `.tarballs/manifest.json` (`pnpm pack:release`) so dynamic `offlineLockfileOverrides` automatically pick `"hono": "4.13.28"`.
