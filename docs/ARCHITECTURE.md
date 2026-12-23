# `J-TaaC` System Architecture & Trust Boundaries

> **Release Baseline:** **`v0.7.0`** · `5` Packages · `12` Export Subpaths · `0` `node:*` Imports in Browser Entrypoints · `0.0 B` Raw PII & Default WAN Egress · See also [`README.md`](../README.md), [`docs/DEPLOYMENT.md`](./DEPLOYMENT.md), [`docs/TROUBLESHOOTING.md`](./TROUBLESHOOTING.md), [`docs/BENCHMARKS.md`](./BENCHMARKS.md), [`SECURITY.md`](../SECURITY.md), and [`AGENTS.md`](../AGENTS.md).

---

## Contents

- [1. 5-Surface Compiler Pipeline](#1-5-surface-compiler-pipeline)
- [2. Browser vs. Node >= 22 Runtime Split & Port DI](#2-browser-vs-node--22-runtime-split--port-di)
- [3. Saudi PDPL Article 29 PiiSessionVault](#3-saudi-pdpl-article-29-piisessionvault)
- [4. Tri-Phase Execution, SqliteWalUndoLedger CAS & TransactionScope LIFO](#4-tri-phase-execution-sqlitewalundoledger-cas--transactionscope-lifo)
- [5. Mode 0660 UDS ResidentServer & ResidentClient](#5-mode-0660-uds-residentserver--residentclient)
- [6. HTTP, MCP & Outbound Proxy Trust Boundaries](#6-http-mcp--outbound-proxy-trust-boundaries)
- [7. Observability, W3C Trace Context & Pre-Span Event Pipeline](#7-observability-w3c-trace-context--pre-span-event-pipeline)

---

## 1. 5-Surface Compiler Pipeline

Every capability in `J-TaaC` is declared once using `defineTool()` + `definePort()` (`@j-tech-sa/taac`) and verified at boot via `createRegistry()` (`ToolRegistry.registerTool()`). A single verified contract projects synchronously across **5 surfaces** without duplicating validation schemas, RBAC rules, PII redaction, or undo logic:

```mermaid
flowchart LR
    Contract["1 defineTool() + definePort() Contract"] --> Registry["createRegistry() Boot-Time goldenTests Gate"]
    Registry --> Runtime["createRuntime() Pipeline (RBAC -> Vault -> Schema -> Ledger)"]

    Runtime --> S1["Surface 1: HTTP REST + OpenAPI 3.1 + /client (@j-tech-sa/taac-http)"]
    Runtime --> S2["Surface 2: Progressive & Streamable HTTP MCP (@j-tech-sa/taac-mcp)"]
    Runtime --> S3["Surface 3: Strict Function Schemas + AR/EN BM25 & 128D MRL (@j-tech-sa/taac)"]
    Runtime --> S4["Surface 4: React 19 / SolidJS 1.9 / Headless Auto-UI (@j-tech-sa/taac-ui)"]
    Runtime --> S5["Surface 5: Mode 0660 UDS ResidentServer (@j-tech-sa/taac-j-agent)"]
```

| Surface | Package & Entrypoint | Primary Compiler / Adapter Primitives | Key Design Invariants |
| :--- | :--- | :--- | :--- |
| **1. REST + OpenAPI 3.1 + Typed Client** | `@j-tech-sa/taac-http`, `@j-tech-sa/taac-http/client` | `createHttpAdapter()`, `generateOpenApiSpec()`, `generateOpenApi31Spec()`, `createTaacClient<TTools>()`, `parseOpenApiToToolDrafts()`, `createRestProxyPort()`, `defineHttpProxyTool()` | CSRF + `Content-Type` `415` + `1 MB` `413` guards; SSE & NDJSON progress streaming; browser-safe `/client` (`0` Hono/`node:*` imports) with `10 MB` response cap. |
| **2. Progressive & Streamable HTTP MCP** | `@j-tech-sa/taac-mcp` | `createMcpAdapter()`, `createMcpStreamableHttpGateway()`, `createMcpStreamableHttpHandler()`, `mountMcpStreamableHttp()`, `registerMcpResources()` | `5` `PROGRESSIVE_TOOLS` (`taac_list_tools`, `taac_inspect_tool`, `taac_dry_run`, `taac_execute`, `taac_undo`), `taac://` resources, `Host`/`Origin` `403`, `AsyncLocalStorage` isolation, `elicitation/create`. |
| **3. Function Calling & Bilingual Router** | `@j-tech-sa/taac`, `@j-tech-sa/taac-j-agent` | `toCompactCatalog()`, `toFilteredCompactCatalog()`, `rankCatalogTools()`, `toZoneBHydrationSchema()`, `toStrictOpenAiToolSchema()`, `createBilingualBm25Router()`, `createMrlProbeToolRouter()` | Zone A `<= 15` tok/tool (`MAX_ZONE_A_CATALOG_TOKENS`), filtered `< 250` tok (`DEFAULT_FILTERED_ZONE_A_MAX_TOKENS = 240`, `DEFAULT_FILTERED_TOP_K = 15`), Zone B `<= 850` tok (`MAX_ZONE_B_HYDRATION_TOKENS`), lazy GBNF `DEFAULT_THOUGHT_TRIGGERS`, `128D` MRL probe + AR/EN BM25. |
| **4. React / SolidJS / Headless Auto-UI** | `@j-tech-sa/taac-ui`, `/headless`, `/react`, `/solid` | `toUiFormDescriptor()`, `createToolFormController()`, `<ToolActionFlow />`, `<DryRunDiffCard />`, `<ExecutionReceiptBar />`, `<ToolOutputView />` | Brand-neutral `NEUTRAL_THEME` (`DEFAULT_TAAC_THEME`), Carbon Black / Paper White `PRESET_THEMES`, `stylingMode: 'classes'` + `toTaacUiStylesheet(theme, { includeVars, layer })` / `TAAC_UI_COMPONENT_CSS`, `var(--jt-*, var(--jd-*, var(--taac-*, <fallback>)))` CSS bridge, `0` external CDN requests. |
| **5. Mode `0660` UDS Bridge** | `@j-tech-sa/taac-j-agent` | `ResidentServer<TTools>`, `ResidentClient<TTools>`, `dispatchResidentMessage()`, `ToolRouterPort`, `exportGoldenTestFixtures()`, `ejectResidentBridge()` | `RFC 8785` JCS + `HMAC-SHA256` (`previousSecrets` rotation), `NonceReplayCache`, `plane-1` isolation, `4 MB` NDJSON cap, `0`-residue Clean Eject. |

### Bilingual Progressive Disclosure & `ToolRouterPort`

- **Zone A (Upfront Catalog Index):** `toCompactCatalog()` projects each tool to a `<= 15`-token descriptor (`MAX_ZONE_A_CATALOG_TOKENS = 15`) with optional `summaryAr` and `tags`.
- **500+ Tool Filtering (`< 250` Tokens):**
  - `@j-tech-sa/taac` ships a zero-dependency bilingual Arabic/English BM25 ranker (`rankCatalogTools()` / `toFilteredCompactCatalog()`) performing Arabic diacritic/tatweel stripping, Alef/Teh-Marbuta/Yeh normalization, consonantal root-skeleton matching, and Eastern/Extended Arabic-Indic digit folding within `DEFAULT_FILTERED_ZONE_A_MAX_TOKENS = 240`.
  - `@j-tech-sa/taac-j-agent` adds `createMrlProbeToolRouter()` (`ToolRouterPort`) combining normalized `128D` Float32 Matryoshka cosine probes (`dimensions = 128`, `vectorWeight = 0.65`, `bm25Weight = 0.35`, bounded `4,096`-entry LRU vector cache) with automatic fallback to `createBilingualBm25Router()`, clamping `getFilteredZoneACatalog()` strictly to `<= 248` tokens.
- **Zone B (On-Demand Schema Hydration):** `toZoneBHydrationSchema()` and `toStrictOpenAiToolSchema()` inline local `$defs`/`definitions`, enforce `additionalProperties: false`, optionally widen `pii()` fields to accept `pii_ref:<16hex>` (`allowPiiRefHandles`), and enforce a `850`-token ceiling (`MAX_ZONE_B_HYDRATION_TOKENS`).

---

## 2. Browser vs. Node >= 22 Runtime Split & Port DI

`J-TaaC` maintains strict runtime isolation across **`5` packages and `12` export subpaths** so browser and edge bundles never pull Node-only builtins:

| Package | Export Subpath | Environment | Runtime Services & Dependencies |
| :--- | :--- | :--- | :--- |
| **`@j-tech-sa/taac`** | `.` | Browser / Edge / Node | `0` `node:*` imports: `zod` v4, `@standard-schema/spec`, `WebCryptoProvider`, pure-JS `PiiSessionVault`, `InMemoryUndoLedger`, schema compiler, BM25 ranker, `TransactionScope`. |
| **`@j-tech-sa/taac`** | `./node` | Node `>= 22.0.0` | Re-exports core plus `NodeCryptoProvider` (`node:crypto`) and `SqliteWalUndoLedger` (lazy `process.getBuiltinModule('node:sqlite')` + `node:fs` `chmodSync`). |
| **`@j-tech-sa/taac-http`** | `.` | Node / Edge / Fetch | Thin Hono adapter (`createHttpAdapter`), offline OpenAPI 3.1 generator/parser, SSE/NDJSON streaming, SSRF-guarded `createRestProxyPort()` (uses `process.getBuiltinModule?.('node:dns')` when present). |
| **`@j-tech-sa/taac-http`** | `./client` | Browser / Edge / Node | Zero-Hono, zero-`node:*` `createTaacClient<TTools>()` (`DEFAULT_MAX_CLIENT_RESPONSE_BYTES = 10 MB`). |
| **`@j-tech-sa/taac-mcp`** | `.` | Node `>= 22.0.0` | Wraps `@modelcontextprotocol/sdk` (`stdio` & `WebStandardStreamableHTTPServerTransport`), `node:async_hooks` (`AsyncLocalStorage`), `node:crypto`. |
| **`@j-tech-sa/taac-ui`** | `.` | Browser / SSR / Node | Strictly framework-neutral (`0` `react`/`solid-js`/`node:*` imports): types, themes, CSS stylesheet emitters, PDPL masks, headless `ToolFormController`. |
| **`@j-tech-sa/taac-ui`** | `./headless` | Browser / SSR / Node | `@tanstack/form-core` + `@tanstack/store` form state machine and helpers (`0` framework runtime). |
| **`@j-tech-sa/taac-ui`** | `./react` | React `18/19` + `'use client';` | `<ToolActionFlow />`, `<ToolActionForm />`, `<DryRunDiffCard />`, `<ExecutionReceiptBar />`, `<ToolOutputView />`. |
| **`@j-tech-sa/taac-ui`** | `./solid`, `./solid/jsx-runtime`, `./solid/jsx-dev-runtime` | SolidJS `1.9` / SSR | Solid components + JSX runtime (`"jsxImportSource": "@j-tech-sa/taac-ui/solid"`). |
| **`@j-tech-sa/taac-j-agent`** | `.` | Node `>= 22.0.0` | Mode `0660` UDS `ResidentServer` / `ResidentClient`, `node:net`, `node:fs`, `node:crypto`. |

### Port Dependency Injection & Boot-Time `goldenTests`

1. **Zero Global Singletons (`definePort()`):** Tool handlers receive dependencies strictly through `ctx.ports`. At execution time, `mergePortObjects(runtime.ports, tool.ports, context.ports)` merges runtime defaults, tool-level overrides, and per-request overrides (with `CallerCredentialsPort` stripped from undo-phase merged ports).
2. **Mandatory Boot Gate (`ToolRegistry.registerTool()`):**
   - Rejects `plane-1` assignments (`403` `403_PLANE_ISOLATION_VIOLATION`) — tools may declare `'plane-2'` or `'plane-3'` only.
   - Enforces explicit reversibility consistency (`reversible` requires `undo()`, `irreversible` requires non-empty `irreversibleReason` and no `undo()`, `needs_undo_handler` cannot ship a fake `undo()`).
   - Executes every entry in `tool.goldenTests` against `mockPorts()` (plus `mockPorts.computeStateHash` when `verifyUndo: true`). Any missing or failing `goldenTests` or non-symmetric undo fails closed at boot with `400 ERR_TOOL_UNVERIFIED`.

---

## 3. Saudi PDPL Article 29 `PiiSessionVault`

`PiiSessionVault` enforces **Saudi PDPL Article 29** data minimization so `0.0 B` of raw citizen/customer PII or credentials reaches model prompts, MCP frames, UDS responses, error payloads, telemetry spans, or `UndoLedger` disk rows.

```mermaid
flowchart LR
    Inbound["Inbound Payload (pii_ref or Raw PII)"] --> Hydrate["hydrateTokensFromValue() + detokenizeInbound() (Tenant-Scoped RAM)"]
    Hydrate --> Validate["Zod v4 / Standard Schema Validation + registerInboundPii()"]
    Validate --> Exec["Tool dryRun() / execute() / undo() (Raw Values in Process RAM Only)"]
    Exec --> ScrubLedger["scrubForLedger() -> SqliteWalUndoLedger (0.0 B Raw PII on Disk)"]
    Exec --> Outbound{"RecipientSurface?"}
    Outbound -->|"ai / mcp / uds"| Tokenize["pii_ref:<16hex> + scrubFreeTextPii() (9 Default + 2 Opt-In)"]
    Outbound -->|"human"| Mask["maskPii() Masked Display Strings"]
```

### Recognizers & Re-Entrancy Safety

- **9 Default Free-Text Patterns (`FREE_TEXT_PII_PATTERNS`):**
  1. `jwt_bearer` (JWT tokens `eyJ...eyJ...`, ordered before numeric checks)
  2. `aws_access_key` (`AKIA` / `ASIA` / `ABIA` / `ACCA` + 16 chars)
  3. `saudi_iban` (`SA` + 22 alphanumerics, ASCII + Arabic-Indic digits)
  4. `email` (linear-time anchored local + domain labels)
  5. `phone` (Saudi mobile `+966` / `00966` / `966` / `05`, ASCII + Arabic-Indic digits)
  6. `national_id` (10 digits starting with `1`)
  7. `iqama` (10 digits starting with `2`)
  8. `zatca_tin` (15 digits starting and ending with `3`, ordered before `credit_card`)
  9. `credit_card` (15-digit Amex and 16-digit compact/grouped cards)
- **2 Opt-In Cyber Indicator Patterns (`CYBER_INDICATOR_PII_PATTERNS`):** `ipv4_public` (filtering out RFC1918/loopback/link-local/CGNAT/reserved ranges via `isPublicIpv4()`) and `mac_address`, enabled via `includeCyberIndicators: true` on `PiiSessionVaultOptions` or `ScrubFreeTextPiiOptions`.
- **Stateless Per-Loop Matching:** `scrubFreeTextPii()` strips invisible bidi/zero-width formatting marks (`ZWSP`, `LRM`/`RLM`, bidi overrides, `BOM`, `ALM`, soft hyphen while preserving `ZWNJ`/`ZWJ` outside PII spans), skips existing `pii_ref:<hex>` spans via fresh `createPiiHandleGlobalRegex()` instances, and compiles a fresh `new RegExp(pat.regex.source, pat.regex.flags)` per pattern pass so nested `/g` `lastIndex` mutation can never skip adjacent tokens.

### Vault Partitioning, Capacity & Horizontal Scaling

- **Tenant-Partitioned HMAC Handles:** `buildVaultCacheKey(category, value, tenantId)` formats `${tenantId}\0${category}:${value}` and signs with pure-JS `hmacSha256Pure(sessionSecret, valBytes)`, truncating the first 8 bytes (16 hex chars) into `pii_ref:<16hex>`. `isTenantAuthorizedForEntry()` blocks cross-tenant resolution (`strict: true` throws `400 ERR_UNKNOWN_PII_REF`).
- **Bounded LRU & Pinning:** Defaults to `DEFAULT_PII_VAULT_MAX_ENTRIES = 10_000` entries and `DEFAULT_PII_VAULT_TTL_MS = 3_600_000` (1 hour). Insertion-ordered `Map` eviction skips handles pinned via `pinHandles()` / `unpin()` while executions or transactions are active.
- **Horizontal Scaling (`PiiVaultStorePort`):** Multi-worker clusters attach an encrypted external store (`get`, `set`, optional `delete`, `clear`) alongside `flush()` so `hydrateTokensFromValue()` resolves `pii_ref:<16hex>` across replicas.

---

## 4. Tri-Phase Execution, `SqliteWalUndoLedger` CAS & `TransactionScope` LIFO

```mermaid
flowchart LR
    DryRun["dryRun(): RBAC + Schema + computeStateHash() + BlastRadius -> dryRunApprovalToken (JCS + HMAC-SHA256)"] --> Execute["execute(): Verify Token + Current State Hash + Step-Up + Irreversible Gate"]
    Execute -->|"State Hash Mismatch"| Drift["409 ERR_DRYRUN_STATE_DRIFT"]
    Execute -->|"Valid + Commit"| Active["UndoRecord Status: ACTIVE (0.0 B Raw PII)"]
    Active -->|"undoTool() CAS"| Pending["markUndoPending(): UNDO_PENDING"]
    Pending -->|"tool.undo() OK -> finalizeUndone()"| Undone["UNDONE (Idempotency Lock Released)"]
    Pending -->|"tool.undo() Error -> markCompensationFailed()"| Failed["COMPENSATION_FAILED (500 ERR_COMPENSATION_FAILED)"]
    Active -->|"expiresAtMs <= nowMs"| Expired["EXPIRED (410 ERR_UNDO_EXPIRED)"]
```

### Cryptographic `dryRunApprovalToken` & Escalation Gates

- **Token Binding (`packages/core/src/crypto/token.ts`):** `createDryRunApprovalToken()` signs `canonicalizeJson({ callerId, expiresAtUnixMs, inputHash, jti, preconditionStateHash, tenantId, toolId })` with `HMAC-SHA256` (default TTL `300_000` ms = 5 minutes).
- **TOCTOU & Swap Defense:** `verifyDryRunApprovalToken()` checks `secret` and rolling `previousSecrets` in constant time:
  - Input/caller/tenant/tool mismatch -> `403 ERR_DRYRUN_INPUT_MISMATCH`
  - Expired token -> `401 ERR_DRYRUN_TOKEN_EXPIRED`
  - Tampered/missing token or replayed `jti` (`MAX_CONSUMED_JTIS = 10_000`) -> `403 ERR_DRYRUN_TOKEN_INVALID`
  - State hash mismatch -> `409 ERR_DRYRUN_STATE_DRIFT`
- **Blast Radius, `requiresStepUp` & `irreversibleReason`:**
  - `DryRunReceipt.blastRadius` (`DryRunBlastRadius`) describes `scope` (`single_record`, `host`, `principal`, `subnet`, `tenant`, `organization`), `estimatedImpactCount`, `criticality`, and scrubbed `summary`.
  - `policy.requiresStepUp` (boolean or async predicate) is enforced independently during `execute()` for **both mutating and sensitive non-mutating (`mutates: false`) tools** via `options.verifyStepUp` or `stepUpConfirmed: true`.
  - Tools declaring `reversibility: 'needs_undo_handler'` force `dryRun` `canExecute: false`, strip any approval token, and fail closed with `403 ERR_NEEDS_UNDO_HANDLER` on `execute()`.

### `SqliteWalUndoLedger` & `TransactionScope` LIFO Rollbacks

- **SQLite WAL Hardening (`@j-tech-sa/taac/node`):** Configures `PRAGMA busy_timeout = 5000;` before `PRAGMA journal_mode = WAL;` and `PRAGMA synchronous = NORMAL;`, enforces `0o600` file permissions across `.sqlite`, `-wal`, and `-shm` on POSIX, and creates the partial unique index `idx_undo_idempotency ON undo_records (tenant_id, tool_id, idempotency_key) WHERE idempotency_key IS NOT NULL AND status != 'UNDONE'`.
- **Two-Phase CAS Transitions:** `undoTool()` executes `markUndoPending` (`ACTIVE -> UNDO_PENDING`), detokenizes scrubbed `undoData` strictly in RAM (`restoreTokensInRam(..., { strict: true })`), runs `tool.undo()`, and commits `finalizeUndone` (`ACTIVE | UNDO_PENDING -> UNDONE`). Replaying an already-undone token returns `409 ERR_ALREADY_UNDONE`.
- **Composite Multi-Tool Sagas (`TransactionScope`):** `runtime.createTransaction()` and `runtime.withTransaction()` / `executeWithTransaction()`:
  - Reject mutating steps without `undo()` unless `allowIrreversibleSteps: true` (`400 ERR_IRREVERSIBLE_IN_TRANSACTION`).
  - Pin active PII handles in RAM for the transaction lifetime and roll back committed mutating steps in strict **LIFO (`N -> ... -> 1`)** order on mid-chain failure (stripping aborted signals so compensation completes).
  - On `commit()`, persist a composite `UndoRecord` (`toolId = '__taac.transaction__'`, `groupUndoToken = 'grp_undo_...'`, extending child expiry via `extendExpiry()`) containing **only** step metadata and hashes (`0.0 B` raw PII).

---

## 5. Mode `0660` UDS `ResidentServer` & `ResidentClient`

`@j-tech-sa/taac-j-agent` exposes the same `Runtime` over local Mode `0660` Unix Domain Sockets (and Windows named pipes) for zero-WAN local agent IPC:

- **Per-UID Runtime Directory & Symlink Hardening:** `resolveTaacAppSocketPath(appId, runtimeDir)` validates `appId` strictly against `/^[a-zA-Z0-9_-]+$/` (`400 ERR_INVALID_HOST_ID`) and checks `sun_path` limits (`107` bytes Linux / `103` bytes BSD/macOS). Before listening, `ResidentServer` creates the fallback directory (`/tmp/j-taac-<uid>`) with mode `0o700`, inspects `fs.lstatSync()` to reject symlinks and foreign UIDs (`403 ERR_INVALID_HOST_ID`), probes stale sockets with a `1,000 ms` timeout, binds under `process.umask(0o117)`, verifies the bound path is a real socket, and runs `fs.chmodSync(socketPath, 0o660)`.
- **Bounded NDJSON Framing & Cooperative Cancellation:**
  - `DEFAULT_MAX_MESSAGE_BYTES = 4 * 1024 * 1024` (`4 MB`, `MIN_MESSAGE_BYTES = 1024`, enforced with `400 ERR_FRAME_OVERFLOW`)
  - `DEFAULT_MAX_CONNECTIONS = 128` (`503 ERR_MAX_CONNECTIONS`)
  - `DEFAULT_SOCKET_IDLE_TIMEOUT_MS = 60_000` (`60s`), `DEFAULT_STOP_DRAIN_TIMEOUT_MS = 5_000` (`5s`), `DEFAULT_CLIENT_TIMEOUT_MS = 5_000` (`5s`, `504 ERR_TIMEOUT`)
  - Out-of-band `abort` / `tool.cancel` frames abort matching in-flight or queued `AbortController` instances immediately.
- **Dual-Format JCS + HMAC Envelope & Key Rotation:** `verifySignedSessionEnvelope()` normalizes both flat `SignedSessionEnvelope` and nested `v: 1` `JAgentSignedSessionEnvelope` (`CompatibleSessionEnvelope`), computes `RFC 8785` JCS (`canonicalizeJson`) and `crypto.timingSafeEqual` `HMAC-SHA256` against `secret` and `previousSecrets`, enforces `SESSION_TTL_MAX_MS = 60_000` (`<= 60s`), `CLOCK_SKEW_TOLERANCE_MS = 5_000` (`5s`), `NonceReplayCache` (`10,000` capacity -> `403 ERR_REPLAYED_NONCE` / `429 ERR_NONCE_CACHE_SATURATED`), and `plane-1` isolation (`403` `403_PLANE_ISOLATION_VIOLATION`).
- **Clean Eject (`ejectResidentBridge()`):** Validates `hostId` (`/^[a-zA-Z0-9_-]+$/`), rejects symlinks via `lstatSync()`, and unlinks only the instance socket and `/dev/shm/j_agent_resident_${hostId}_*` segments while strictly preserving shared workstation segments matching `DEFAULT_PRESERVE_PATTERNS` (`host_shared_`, `workstation_global_`) or custom `preservePatterns`.

---

## 6. HTTP, MCP & Outbound Proxy Trust Boundaries

```mermaid
flowchart LR
    Caller["Untrusted Browser / API / MCP Client"] -->|"Boundary 1: Origin, Host, 415/413, contextFactory"| Gateway["HTTP Adapter / Streamable HTTP MCP"]
    Gateway -->|"Boundary 2: PiiSessionVault & RBAC"| Core["Process RAM Runtime & UndoLedger"]
    Core -->|"Boundary 3: SSRF CIDR + DNS-Rebinding + allowedCredentialOrigins"| Upstream["RestProxyPort / OpenAPI Drafts"]
    HostAgent["Local Resident Agent"] -->|"Boundary 4: 0660 UDS + JCS HMAC + Nonce + Plane Gate"| Core
```

- **HTTP Adapter Boundary (`createHttpAdapter`):**
  - `enforcePostCsrfGuard()` validates `Origin` against `allowedOrigins` (or strict same-origin host match) and blocks `Sec-Fetch-Site: cross-site` on `POST` routes (`403 ERR_FORBIDDEN`, enabled by default via `csrfProtection !== false`).
  - `parseBoundedJsonBody()` enforces `application/json` / `+json` (`415 ERR_UNSUPPORTED_MEDIA_TYPE`) and `maxBodyBytes` (`DEFAULT_MAX_HTTP_BODY_BYTES = 1_048_576` = `1 MB` -> `413 ERR_PAYLOAD_TOO_LARGE`).
  - `extractToolContext()` fails closed (`403 ERR_RBAC_DENIED`) if untrusted `x-caller-*` headers, `STRIPPED_CLAIM_KEYS`, or body `callerCredentials` arrive without authoritative `contextFactory` resolution (`allowUnverifiedClaimsForDev: false` default).
- **Streamable HTTP MCP Boundary (`createMcpStreamableHttpGateway`):**
  - `validateMcpHttpHeaders()` enables DNS-rebinding defense by default (`enableDnsRebindingProtection !== false`), allowing `DEFAULT_MCP_ALLOWED_HOSTS` (`localhost`, `127.0.0.1`, `[::1]`, `::1`, ignoring `'*'`) and checking `Origin` (`403` JSON-RPC `-32003 ERR_RBAC_DENIED`).
  - Binds each `mcp-session-id` to canonical `ownerKey = JSON.stringify([tenantId, callerId])` (`403 -32003` cross-tenant/cross-caller block, `404 -32001` missing/expired session, `DEFAULT_SESSION_TTL_MS = 1_800_000`, `maxSessions = 1024`), isolates per-request state via `AsyncLocalStorage`, enforces `DEFAULT_MAX_MCP_HTTP_BODY_BYTES = 1_048_576` (`413`), supports `elicitation/create` (`maybeElicitLaw4Confirmation()` with scrubbed `blastRadius`), and pairs previews via `createMcpDryRunReceiptCache(512, 300_000)` keyed by `(tenantId, callerId, toolId, SHA-256(canonicalJson(input)))` with immediate eviction on execution.
- **Outbound `RestProxyPort` Boundary (`createRestProxyPort`):**
  - Fails closed with `403 ERR_PROXY_SSRF_DENIED` unless the URL is `http:`/`https:` (`redirect: 'error'`, no embedded URL credentials) and matches `allowedHosts` (defaulting to loopback `DEFAULT_PROXY_ALLOWED_HOSTS`).
  - Unconditionally blocks cloud metadata hostnames (`metadata.google.internal`, `metadata.goog`, `metadata.azure.internal`, `metadata`) and forbidden IPv4/IPv6 ranges (`0.0.0.0/8`, `169.254.0.0/16`, `100.100.100.200`, `224.0.0.0/4`, `240.0.0.0/4`, `::/128`, `fe80::/10`, `fc00::/7`, `ff00::/8`, plus embedded transitions `::ffff:0:0/96`, `::/96`, NAT64 `64:ff9b::/96` & `64:ff9b:1::/48`, Teredo `2001:0000::/32`, `6to4` `2002::/16`).
  - Runs `enforceDnsRebindingCheck()` (`node:dns` `lookup(..., { all: true })` or custom `dnsLookup`) rejecting private/loopback/CGNAT IPs (`127.0.0.0/8`, `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `100.64.0.0/10`) unless `allowPrivateResolvedIps: true`.
  - Enforces `forwardCallerCredentials: false` by default across HTTP, MCP, and UDS; when opted in, `RestProxyPort` attaches non-enumerable `CallerCredentialsPort` headers only when the upstream origin strictly matches `allowedCredentialOrigins`, strips hop-by-hop/`x-forwarded-*` headers, filters prototype keys, and caps streamed responses at `DEFAULT_MAX_PROXY_RESPONSE_BYTES = 5 * 1024 * 1024` (`5 MB`).
- **Untrusted OpenAPI Ingestion (`parseOpenApiToToolDrafts`):** Enforces `maxSpecBytes = 2 * 1024 * 1024` (`2 MB`, checked prior to `JSON.parse`), `maxDepth = 32`, `maxExpandedNodes = 4_096`, `trustVendorExtensions: false` default, prototype-key sanitization, and `servers[0].url` SSRF validation against `allowedServerHosts`.

---

## 7. Observability, W3C Trace Context & Pre-Span Event Pipeline

`J-TaaC` ships isomorphic, zero-dependency observability primitives built directly on `TelemetryPort` and `ExecutionEventHandler` (`packages/core/src/engine/telemetry.ts`, zero `node:*` imports, mirrored identically across `@j-tech-sa/taac` and `@j-tech-sa/taac/node`):

- **`O(1)` ReDoS-Safe W3C `traceparent` Parsing & Precedence:** `parseTraceparent()` parses W3C Trace Context headers using constant-time character scans (max length `256`, rejects control chars, version `ff`, and all-zero `traceId`/`parentId`), silently returning `undefined` on malformed input. `resolveTraceContext()` selects valid `traceparent` -> valid `traceId` -> valid `fallbackTraceId` -> Web Crypto CSPRNG `generateTraceId()`. Each transport enforces strict precedence:
  - **HTTP (`@j-tech-sa/taac-http`):** `contextFactory` (`custom.traceparent`) > inbound HTTP `traceparent` header; `ClientRequestOptions.traceparent` and `RestProxyRequest.traceparent` (plus `defineHttpProxyTool`) propagate valid headers upstream.
  - **MCP (`@j-tech-sa/taac-mcp`):** `contextFactory` > HTTP `traceparent` header > `_meta.traceparent`.
  - **Mode `0660` UDS (`@j-tech-sa/taac-j-agent`):** `contextOverrides.traceparent` > flat/nested frame `traceparent` > `verified.metadata.traceparent` (leaving HMAC-signed envelope payloads unchanged); `ResidentClient` sends `ResidentDispatchCallOptions.traceparent` in both `flat` and `j-agent` wire formats.
- **Unified `TelemetrySpan` Enrichment & Frozen `ExecutionEvent`:** When `telemetry` or `onExecutionEvent` is configured, `startPhaseObservation()` creates one span (`taac.{dryRun|execute|undo|undo.group|transaction}`) with backward-compatible attributes (`toolId`, `tenantId`, `callerRole`, `durationMs`, `mutates`, `transactionId`, `stepCount`, `replay`) enriched with `traceId`, `phase`, allowlisted `role` (`'unknown'` fallback), optional `parentSpanId`, `latencyMs`, `statusCode`, `errorCode`, and `undoStatus`, and invokes `onExecutionEvent` once with a frozen `ExecutionEvent`. Sync throws and async rejections inside either sink are swallowed safely, and when neither sink is configured the pipeline returns immediately with zero allocation.
- **Pre-Span Guard & Transaction Coverage:** `observeBlockedExecution()` emits exactly one PDPL-scrubbed error span / `ExecutionEvent` for rejections occurring before normal execution spans (`invalid tool`, RBAC/step-up/reversibility guards, `undo` pre-checks, `Runtime.*` missing-tool/missing-ledger/empty-transaction throws, HTTP `auditor` `403`, MCP RBAC/`auditor`/elicitation-declined `403`, and UDS `plane-1`/`plane-2`/`auditor`/`dryRun` RBAC `403` with same-tenant `undoStatus`). `TransactionScope` and `executeWithTransaction()` share one `traceId` / `traceparent` across `autoDryRun`, `execute`, `rollback`, and `undo`, and guarantee span/event closure on `COMPENSATION_FAILED`, commit replay, idempotency conflicts, and `recordUndo` errors. All strings pass through **Saudi PDPL Article 29** `scrubFreeTextPii()` and `scrubCredentialsFromString()` (`0.0 B` raw PII leaked).
