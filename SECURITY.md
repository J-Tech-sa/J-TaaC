# Security Policy

> **Authority:** `J-Tech` Systems Architecture Board (Saudi Arabia)

`J-TaaC` treats data privacy, cryptographic integrity, RBAC isolation, and supply-chain provenance as fail-closed runtime invariants rather than optional middleware.

---

## Supported Versions

| Version | Security Support | Release State |
| :--- | :--- | :--- |
| **`0.7.x`** | Supported | Current release baseline (`Apache-2.0`) |
| **`< 0.7.0`** | Unsupported | Upgrade to `0.7.x` |

---

## Private Vulnerability Reporting (`0` Pre-Patch Public Disclosure)

**Do NOT open public GitHub issues, pull requests, discussions, or forum posts for suspected security vulnerabilities before a coordinated patch is released.**

Report suspected vulnerabilities privately using one of the following channels:
1. **GitHub Security Advisories:** Submit a private report at [github.com/J-Tech-sa/J-TaaC/security/advisories/new](https://github.com/J-Tech-sa/J-TaaC/security/advisories/new).
2. **Direct Security Contact:** Email `security@j-tech.sa` with subject prefix `[SECURITY][J-TaaC]`.

### What to Include (Synthetic Data Only)
- Affected package(s) (`@j-tech-sa/taac`, `@j-tech-sa/taac-http`, `@j-tech-sa/taac-mcp`, `@j-tech-sa/taac-ui`, `@j-tech-sa/taac-j-agent`) and exact version.
- Minimal deterministic reproduction steps or unit test using **100% synthetic test data (`0` real citizen National IDs, Iqamas, IBANs, phone numbers, or production secrets)**.
- Expected fail-closed behavior vs. observed behavior, plus impact assessment (RBAC bypass, PII leak, replay, TOCTOU drift, or framing DoS).

### Response Commitments
- **Acknowledgment:** Within **48 hours**.
- **Initial Triage & Severity Classification:** Within **5 business days**.
- **Coordinated Fix & Advisory:** Patched and verified against the full test and gate suite prior to public disclosure.

---

## Threat Model & Core Security Invariants

### Trust Boundaries

- **Boundary 1 — Untrusted External Callers to HTTP / MCP Gateways:** Browsers, third-party API callers, and remote LLM clients connect to `@j-tech-sa/taac-http` (`createHttpAdapter`) and `@j-tech-sa/taac-mcp` (`createMcpStreamableHttpGateway` / `createMcpAdapter`). All incoming headers (`x-caller-*`, `Host`, `Origin`, `Sec-Fetch-Site`, `Content-Type`), JSON bodies, query parameters, and LLM tool arguments cross an untrusted boundary and are rejected unless verified by an authoritative `contextFactory` and structural request guards.
- **Boundary 2 — LLM / Model Context vs. Process RAM:** Model prompts, MCP `CallToolResult` payloads, UDS frames, error responses, telemetry spans, and `SqliteWalUndoLedger` disk storage sit outside the raw PII trust boundary; `PiiSessionVault` detokenizes `pii_ref:<16hex>` handles strictly in process RAM inside `execute()` / `dryRun()` after schema/RBAC verification.
- **Boundary 3 — Runtime to Outbound Upstream Services (`RestProxyPort`) & Untrusted Specs (`parseOpenApiToToolDrafts`):** Outbound proxy calls and ingested OpenAPI 3.0/3.1 specifications cross an SSRF, credential-leakage, and resource-exhaustion boundary enforced by `validateProxyTargetUrl()`, DNS-rebinding lookups, `allowedCredentialOrigins`, and OpenAPI expansion budgets.
- **Boundary 4 — Host `J-Agent` IPC (`@j-tech-sa/taac-j-agent`):** Local Mode `0660` Unix Domain Sockets (`RFC 8785` JCS + `HMAC-SHA256` envelopes) authenticate local resident callers within per-UID `0700` directories while enforcing `plane-1` isolation and non-replay guarantees.

### Attacker Capabilities

- **Unauthenticated / Cross-Site Browser Attacker:** Attempts CSRF `POST` requests, `Origin: null` or mismatched `Origin` headers, `Host` header DNS rebinding against `localhost` MCP gateways, or dev-header spoofing (`x-caller-role: admin`, `x-recipient: human`, body `callerCredentials` injection).
- **Prompt-Injected / Compromised LLM Agent:** Attempts to exfiltrate raw PII across turns, escalate roles (`auditor` mutating state), replay consumed `dryRunApprovalToken` / `UndoToken` values, bypass TOCTOU checks, or coax `RestProxyPort` into hitting cloud metadata IPs (`169.254.169.254`) or internal RFC1918 subnets.
- **Malicious OpenAPI Spec / Upstream Server:** Supplies deeply nested cyclic `$ref`/`allOf` graphs, `x-taac-*` vendor extension privilege escalations, `__proto__` prototype-pollution keys, oversized HTTP responses, or HTTP `3xx` redirects toward internal services.

### In-Scope vs. Out-of-Scope

- **In Scope:** Fail-closed RBAC and claim binding, Saudi PDPL Article 29 PII masking/tokenization, TOCTOU locking and single-use undo replay prevention, opt-in credential isolation, SSRF and DNS-rebinding defenses, bounded OpenAPI ingestion, CSRF/`Host`/`Origin` enforcement, Mode `0660` UDS authentication, and non-PRC permissive dependency hygiene.
- **Out of Scope (Host / Infrastructure Responsibility):** TLS termination and certificate lifecycle (terminate TLS at your reverse proxy or ingress), edge network DDoS / volumetric rate limiting, compromise of host OS root/`uid` permissions or `systemSecret`/`sessionSecret` environment secrets, and security of downstream application databases or external identity providers invoked inside user-written `ports` and `contextFactory`.

### Core Security Invariants & Mitigations

1. **Saudi PDPL Article 29 (`0.0 B` Raw PII Guarantee):**
   - Fields annotated with `pii()` and free text passed through `scrubFreeTextPii()` (using per-loop stateless `RegExp` instances free of nested `/g` `lastIndex` re-entrancy hazards) are masked (`human` surfaces) or replaced with session-bound `pii_ref:<16hex>` handles (`ai`, `mcp`, `uds` surfaces) before reaching LLM prompts, HTTP/MCP/UDS responses, error messages, telemetry spans, or `SqliteWalUndoLedger` disk rows. Always-on free-text recognizers also scrub AWS access keys (`aws_access_key`) and JWT bearer tokens (`jwt_bearer`), while opt-in `CYBER_INDICATOR_PII_PATTERNS` (`includeCyberIndicators: true`) scrub public IPv4 addresses (including sentence-final tokens) and MAC addresses.
   - `PiiSessionVault` partitions cache keys and HMAC handle derivation by `tenantId` (`0` cross-tenant detokenization) and detokenizes inbound `pii_ref:<16hex>` handles strictly in process RAM before Zod / Standard Schema validation.
2. **NCA ECC-2:2024 4-Tier RBAC & Claim Verification:**
   - Enforces strict role hierarchy (`admin: 40 > team: 30 > user: 20 > auditor: 15`) backed by null-prototype lookup (`Object.hasOwn`).
   - `auditor` is strictly read/dry-run only; any mutating call or `undo` fails closed (`403 ERR_RBAC_DENIED` / `ERR_FORBIDDEN`).
   - Unverified `x-caller-*` headers, body claims, and `recipient: 'human'` requests from unverified AI/MCP callers fail closed (`403 ERR_RBAC_DENIED`) unless authoritative identity is bound via `contextFactory` (never enable `allowUnverifiedClaimsForDev` in production).
3. **TOCTOU State-Drift Lock & Escalation Gates:**
   - `dryRunApprovalToken` binds `HMAC-SHA256` over RFC 8785 JCS of `(tenantId, callerId, toolId, inputHash, preconditionStateHash, expiresAtUnixMs)`. Concurrent record drift aborts with `409 ERR_DRYRUN_STATE_DRIFT`.
   - Mutating `execute()` records a single-use `UndoToken` (`409 ERR_ALREADY_UNDONE` on replay); multi-tool `TransactionScope` sagas issue `groupUndoToken` (`grp_undo_...`) with `LIFO` rollback; high-risk tools enforce `requiresStepUp` (on both mutating and sensitive non-mutating `mutates: false` tools) and `irreversibleReason` supervisor confirmation, with PDPL/credential scrubbing across `DryRunReceipt.blastRadius` and a bounded TTL, SHA-256-keyed MCP dry-run receipt cache that evicts on execution.
4. **Mode `0660` UDS Bridge Security (`@j-tech-sa/taac-j-agent`):**
   - Uses `XDG_RUNTIME_DIR` or a per-UID `0700` directory verified via `fs.lstatSync()` (rejecting symlinks/foreign ownership) before binding Mode `0660` sockets (`4 MB` `ERR_FRAME_OVERFLOW` NDJSON cap).
   - Verifies both flat and nested `v: 1` `CompatibleSessionEnvelope` frames via `RFC 8785` JCS + constant-time `crypto.timingSafeEqual` `HMAC-SHA256`, `<= 60s` max TTL (`5s` skew tolerance), and fail-closed `NonceReplayCache` (`403 ERR_REPLAYED_NONCE` / `429 ERR_NONCE_CACHE_SATURATED`).
   - Strictly rejects `plane-1` dispatches (`403_PLANE_ISOLATION_VIOLATION`) and preserves shared workstation SHM segments during `ejectResidentBridge()`.
5. **Opt-In Cross-Origin Credential Forwarding (`forwardCallerCredentials: false` & `allowedCredentialOrigins`):**
   - `forwardCallerCredentials` defaults to `false` across HTTP (`@j-tech-sa/taac-http`), MCP (`@j-tech-sa/taac-mcp`), and UDS (`@j-tech-sa/taac-j-agent`); request-body `callerCredentials` injection is rejected with `403 ERR_RBAC_DENIED`.
   - When explicitly enabled, credentials reside in a non-enumerable `CallerCredentialsPort` (`0` JSON leakage, stripped from errors/logs via `stripCallerCredentialsDeep` / `scrubCredentialsFromError`), and `cookie` plus CSRF headers (`x-csrf-token`, `x-xsrf-token`) remain omitted unless explicitly opted in (`{ includeCookie: true, includeCsrf: true }` / `allowCookieForwarding: true`).
   - Outbound `RestProxyPort` (`createRestProxyPort`) refuses to attach forwarded credentials unless the target upstream origin strictly matches `allowedCredentialOrigins`.
6. **Outbound `RestProxyPort` SSRF & Response-Flood Defense (`403 ERR_PROXY_SSRF_DENIED`):**
   - Permits `http:` / `https:` schemes only (`redirect: 'error'`, embedded URL credentials forbidden) against a fail-closed `allowedHosts` allowlist (defaulting to loopback `['127.0.0.1', 'localhost', '::1', '[::1]']`, ignoring wildcard `'*'`).
   - Unconditionally blocks numeric IPv4/IPv6 forbidden CIDRs (`0.0.0.0/8`, `169.254.0.0/16`, Alibaba `100.100.100.200`, `224.0.0.0/4` multicast, `240.0.0.0/4` reserved, `::/128`, `fe80::/10` link-local, `fc00::/7` ULA, `ff00::/8` multicast, plus embedded IPv4 transition formats `::ffff:0:0/96`, `::/96`, NAT64 `64:ff9b::/96` & `64:ff9b:1::/48`, Teredo `2001:0000::/32`, `6to4` `2002::/16`) and cloud metadata hostnames (`metadata.google.internal`, `metadata.goog`, `metadata.azure.internal`, `metadata`), even if listed in `allowedHosts`.
   - Runs DNS-rebinding validation (`checkDnsRebinding` via `node:dns` `lookup(..., { all: true })` or custom `dnsLookup`) blocking private/loopback/CGNAT IPs (`127.0.0.0/8`, `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `100.64.0.0/10`) and non-loopback `localhost` targets (`allowPrivateResolvedIps: true` permits RFC1918 while still blocking metadata/always-blocked ranges).
   - Blocks path-parameter traversal (`..`, `/`, `\`, encoded `%2f`/`%2e%2e`, control chars), strips hop-by-hop and `x-forwarded-*` headers, filters `__proto__` / `constructor` / `prototype` keys (`Object.create(null)`, `Object.hasOwn`), and caps streamed response bodies via `maxResponseBytes` (`5 MB` default on `RestProxyPort`; `10 MB` default on `createTaacClient`).
7. **Untrusted OpenAPI 3.x Ingestion Budgets (`parseOpenApiToToolDrafts`):**
   - Enforces `maxSpecBytes` (`2 MB` default, checked prior to `JSON.parse`), `maxDepth` (`32` default), and `maxExpandedNodes` (`4,096` default) to prevent exponential `$ref` / `allOf` expansion DoS.
   - Defaults `trustVendorExtensions` to `false` (blocking untrusted `x-taac-*` role/plane/reversibility overrides), rejects Swagger 2.0, filters `__proto__` / `constructor` / `prototype` keys, and validates `servers[0].url` against `allowedServerHosts` and always-blocked SSRF hosts.
8. **Streamable HTTP MCP DNS-Rebinding & HTTP CSRF Checks:**
   - `createMcpStreamableHttpGateway()` enables DNS-rebinding protection by default (`enableDnsRebindingProtection !== false`), rejecting non-allowlisted `Host` headers (`allowedHosts` defaults to `['localhost', '127.0.0.1', '[::1]', '::1']`, ignoring `'*'`) and invalid/cross-origin `Origin` headers (`allowedOrigins` or strict same-host/port match) with `403 ERR_RBAC_DENIED`, while enforcing canonical `JSON.stringify([tenantId, callerId])` session-owner binding and `AsyncLocalStorage` per-request isolation.
   - `@j-tech-sa/taac-http` (`createHttpAdapter`) enforces `Content-Type: application/json` (`+json`) (`415 ERR_UNSUPPORTED_MEDIA_TYPE`), `maxBodyBytes` (`1 MB` default -> `413 ERR_PAYLOAD_TOO_LARGE`), and `enforcePostCsrfGuard` (`Origin` allowlist/same-origin check + `Sec-Fetch-Site: cross-site` block -> `403 ERR_FORBIDDEN`) on all `POST` endpoints (`csrfProtection: true` default).
9. **Example Dev `/ui` Cookie Session Scoping vs. Fail-Closed Production `contextFactory`:**
   - When `startZatcaUnifiedServer()` in `examples/zatca-invoice-slice` runs without a custom `httpContextFactory` (`enableUiSessionAuth !== false`), `GET /`, `GET /ui`, and `GET /dashboard` issue an `HttpOnly; SameSite=Lax; Path=/` cookie (`taac_ui_session`) signed with `HMAC-SHA256` (`systemSecret`) and bound to a per-boot `uiSessionNonce`, rejecting `Sec-Fetch-Site: cross-site` and non-matching `Origin` headers while keeping `allowUnverifiedClaimsForDev: false`.
   - Supplying an explicit `httpContextFactory` disables the example `/ui` dev cookie automatically (`uiSessionAuthEnabled = false`). Production deployments must never ship the example dev cookie or `allowUnverifiedClaimsForDev: true`, and must bind authoritative `contextFactory` (`httpContextFactory` / `mcpContextFactory`) handlers that verify signed Bearer tokens or server-side `HttpOnly` sessions and fail closed (`403 ERR_RBAC_DENIED`) when missing or invalid.
10. **Observability, `O(1)` ReDoS-Safe W3C `traceparent` & Pre-Span `403` Auditability:**
    - `parseTraceparent()` parses W3C Trace Context headers strictly in `O(1)` time without backtracking regexes, capping length at `256` bytes, rejecting control characters, all-zero `traceId`/`parentId`, and version `ff`, and silently returning `undefined` on malformed inputs.
    - Structured `ExecutionEvent` records and enriched `TelemetrySpan` attributes pass through `scrubFreeTextPii()` (Saudi PDPL Article 29), `scrubCredentialsFromString()`, and `normalizeObservedRole()` (allowlisting known roles to `'unknown'` otherwise), with zero-PII pre-span `403` audit emission across core guards, HTTP, MCP, and Mode `0660` UDS adapters (including same-tenant `undoStatus` lookup without leaking cross-tenant state). Sync throws and async rejections inside `TelemetryPort` or `onExecutionEvent` observers are isolated cleanly.
11. **Supply-Chain, Strict-CSP UI & Zero-WAN Hygiene:**
   - `pnpm-workspace.yaml` enforces `nodeLinker: isolated` and `blockExoticSubdeps: true`.
   - `@j-tech-sa/taac-ui` supports `stylingMode: 'classes'` + `toTaacUiStylesheet()` (zero inline `style=` attributes for `style-src 'self'; style-src-attr 'none'`) with hardened `sanitizeCssTokenValue()` blocking CSS escape, comment, external URL, `image-set()`, `src()`, and quote/paren breakout vectors.
   - `scripts/verify-gates.mjs` audits `pnpm-lock.yaml` (`sha512-` integrity, `https://registry.npmjs.org/` tarballs only, zero exotic git/URL specs, zero copyleft licenses, zero PRC-origin dependencies) and checks for `0.0 B` unintended CDN/WAN calls.
