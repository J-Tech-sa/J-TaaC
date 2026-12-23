# `J-TaaC` Production Deployment, Scaling & Hardening Guide

Operational guide for deploying **`J-TaaC` (`v0.7.0`)** across Node.js `>= 22`, Next.js, Hono, MCP, and on-premises `J-Agent` Unix Domain Socket topologies with `0.0 B` raw PII leakage and `0.0 B` unintended WAN egress. See also [`docs/ARCHITECTURE.md`](./ARCHITECTURE.md), [`docs/TROUBLESHOOTING.md`](./TROUBLESHOOTING.md), [`docs/BENCHMARKS.md`](./BENCHMARKS.md), [`README.md`](../README.md), [`SECURITY.md`](../SECURITY.md), [`AGENTS.md`](../AGENTS.md), and [`CHANGELOG.md`](../CHANGELOG.md).

---

## Contents

- [1. Built-In Security Guarantees](#1-built-in-security-guarantees)
- [2. Hono cors(), Rate Limiting & TLS Reverse-Proxy contextFactory](#2-hono-cors-rate-limiting--tls-reverse-proxy-contextfactory)
- [3. Horizontally Scaled PiiVaultStorePort & Distributed UndoLedger Locks](#3-horizontally-scaled-piivaultstoreport--distributed-undoledger-locks)
- [4. Offline Tarball Consumption (pnpm-workspace.yaml overrides)](#4-offline-tarball-consumption-pnpm-workspaceyaml-overrides)
- [5. Browser vs. Node Boundary, State Hashing & Host CSS Inheritance](#5-browser-vs-node-boundary-state-hashing--host-css-inheritance)
- [6. Troubleshooting Common Error Codes](#6-troubleshooting-common-error-codes)
- [7. Semantic Versioning & Upgrade Policy](#7-semantic-versioning--upgrade-policy)

---

## 1. Built-In Security Guarantees

- **Saudi PDPL Article 29 Bidirectional `pii_ref` Vault (`0.0 B` Raw PII Leak):** Schema fields wrapped with `pii()` and free-text payloads passed through re-entrancy-safe `scrubFreeTextPii()` replace National IDs, Iqamas, Saudi IBANs, phone numbers, emails, ZATCA TINs, credit cards, secrets, AWS access keys, JWT bearer tokens, and opt-in network indicators (`includeCyberIndicators: true` for public IPv4 & MAC) with opaque `pii_ref:<16hex>` tokens before reaching LLM prompts, MCP frames, UDS messages, or SQLite WAL logs while detokenizing in RAM for authorized tool execution.
- **RFC 6238 TOTP Step-Up (`requiresStepUp`) & 4-Tier RBAC (`NCA ECC-2:2024`):** Enforce `admin > team > user > auditor` (`auditor` is strictly read-only and may only `dryRun` tools declaring `policy.minRole === 'auditor'`; mutating `execute`/`undo` and higher-role calls fail closed with `403 ERR_RBAC_DENIED`), plus step-up verification for both high-risk mutations and sensitive non-mutating (`mutates: false`) tools.
- **Optimistic TOCTOU Lock & Atomic Delta Undo (`SqliteWalUndoLedger`):** `dryRun` binds a canonical state hash (`createCanonicalStateHasher`); concurrent drift fails closed with `409 ERR_DRYRUN_STATE_DRIFT`. Every mutating `execute` issues a single-use `UndoToken` (`409 ERR_ALREADY_UNDONE` on replay), and `withTransaction()` rolls back multi-tool turns in strict `LIFO` order via `groupUndoToken`.
- **Cooperative Mid-Progress Cancellation (`wrapScrubbedProgress`):** `ToolContext.reportProgress()` scrubs outbound progress payloads and enforces `throwIfAborted(signal)` before and after progress listeners run, halting mutating `execute()` calls immediately with `499 ERR_ABORTED` (`0.0 B` raw PII leaked).
- **`0.0 B` Default WAN / CDN Egress:** Zero external font, icon, or telemetry requests across all `5` packages.

---

## 2. Hono `cors()`, Rate Limiting & TLS Reverse-Proxy `contextFactory`

Terminate TLS (`https://`) at your reverse proxy or load balancer, allowlist explicit browser origins with Hono's `cors()` middleware, rate-limit inbound traffic using the proxy-forwarded client IP, and bind verified caller identity strictly server-side inside `contextFactory` (never enable `allowUnverifiedClaimsForDev: true` in production):

```ts
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { TaacError, type Role } from '@j-tech-sa/taac';
import { createHttpAdapter } from '@j-tech-sa/taac-http';
import { runtime } from './tools.js';

const ALLOWED_ORIGINS: readonly string[] = ['https://app.example.com'];
const rateBuckets = new Map<string, { count: number; resetAtMs: number }>();

async function verifySessionFromProxy(
  req: Request
): Promise<{ tenantId: string; userId: string; role: Role }> {
  const auth = req.headers.get('authorization');
  if (!auth?.startsWith('Bearer ')) {
    throw TaacError.rbacDenied('Missing Bearer session token');
  }
  // Verify JWT / HMAC token or session cookie against your identity store
  return { tenantId: 'tenant-prod', userId: 'operator-1', role: 'team' };
}

const app = new Hono();

// 1. Origin-allowlisted CORS for browser clients behind your TLS reverse proxy
app.use(
  '/taac/*',
  cors({
    origin: (origin) => (ALLOWED_ORIGINS.includes(origin) ? origin : null),
    allowMethods: ['GET', 'POST', 'OPTIONS'],
    allowHeaders: ['Content-Type', 'Authorization', 'Idempotency-Key'],
    credentials: true,
    maxAge: 600,
  })
);

// 2. Per-IP sliding window rate limiter reading X-Forwarded-For only behind a trusted proxy
app.use('/taac/*', async (c, next) => {
  const forwardedIp = c.req.header('x-forwarded-for')?.split(',')[0]?.trim();
  const clientKey = forwardedIp || 'direct-peer';
  const now = Date.now();
  const bucket = rateBuckets.get(clientKey);
  if (!bucket || now >= bucket.resetAtMs) {
    rateBuckets.set(clientKey, { count: 1, resetAtMs: now + 60_000 });
  } else if (bucket.count >= 120) {
    return c.json({ error: { code: 'ERR_RATE_LIMITED', message: 'Too many requests' } }, 429);
  } else {
    bucket.count += 1;
  }
  return next();
});

// 3. Hardened J-TaaC HTTP adapter (allowUnverifiedClaimsForDev remains false)
const taacHttp = createHttpAdapter(runtime, {
  basePath: '/taac',
  allowedOrigins: ALLOWED_ORIGINS,
  redactInternalErrors: true,
  maxBodyBytes: 1_048_576,
  contextFactory: async (c) => {
    const session = await verifySessionFromProxy(c.req.raw);
    return {
      tenantId: session.tenantId,
      callerId: session.userId,
      callerRole: session.role,
      recipient: 'human',
    };
  },
});

app.route('/', taacHttp);
export default app;
```

---

## 3. Horizontally Scaled `PiiVaultStorePort` & Distributed `UndoLedger` Locks

When running multiple Node.js worker instances behind a load balancer, share the same `TAAC_PII_VAULT_SECRET` and `TAAC_SYSTEM_SECRET` across replicas, back `PiiSessionVault` with an encrypted `PiiVaultStorePort` (for cross-worker `pii_ref:<16hex>` resolution), and attach atomic `acquireIdempotencyLock` / `releaseIdempotencyLock` hooks to your shared `UndoLedger`:

```ts
import crypto from 'node:crypto';
import {
  PiiSessionVault,
  createRuntime,
  type PiiVaultStorePort,
  type PiiVaultStoreEntry,
  type ToolRegistry,
  type UndoLedger,
  type UndoRecord,
} from '@j-tech-sa/taac';

export interface RedisClusterClient {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, mode: 'PX', ttlMs: number, condition?: 'NX'): Promise<string | null>;
  del(key: string): Promise<number>;
  eval(script: string, numKeys: number, ...args: string[]): Promise<unknown>;
}

const RELEASE_LOCK_LUA =
  "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end";

export function createRedisPiiVaultStore(redis: RedisClusterClient): PiiVaultStorePort {
  return {
    async get(handle: string): Promise<PiiVaultStoreEntry | null> {
      const raw = await redis.get(`taac:pii:${handle}`);
      return raw ? (JSON.parse(raw) as PiiVaultStoreEntry) : null;
    },
    async set(handle: string, entry: PiiVaultStoreEntry): Promise<void> {
      const ttlMs = Math.max(1_000, (entry.expiresAtMs ?? Date.now() + 3_600_000) - Date.now());
      // Use TLS + at-rest encryption on Redis/KMS backing stores for PDPL Article 29 compliance
      await redis.set(`taac:pii:${handle}`, JSON.stringify(entry), 'PX', ttlMs);
    },
    async delete(handle: string): Promise<void> {
      await redis.del(`taac:pii:${handle}`);
    },
  };
}

export function createDistributedUndoLedger(
  redis: RedisClusterClient,
  backingLedger: UndoLedger
): UndoLedger {
  return {
    recordUndo: (record: UndoRecord) => backingLedger.recordUndo(record),
    getUndoRecord: (undoToken: string) => backingLedger.getUndoRecord(undoToken),
    markUndoPending: (undoToken, opts) =>
      backingLedger.markUndoPending
        ? backingLedger.markUndoPending(undoToken, opts)
        : Promise.resolve(true),
    finalizeUndone: (undoToken, undoneAtMs) =>
      backingLedger.finalizeUndone
        ? backingLedger.finalizeUndone(undoToken, undoneAtMs)
        : backingLedger.markUndone(undoToken, undoneAtMs),
    markUndone: (undoToken, undoneAtMs) => backingLedger.markUndone(undoToken, undoneAtMs),
    markCompensationFailed: (undoToken, reason) =>
      backingLedger.markCompensationFailed(undoToken, reason),
    findByIdempotencyKey: (tenantId, toolId, key) =>
      backingLedger.findByIdempotencyKey(tenantId, toolId, key),
    expireOldRecords: (nowMs) => backingLedger.expireOldRecords(nowMs),
    purgeExpired: (olderThanMs) => backingLedger.purgeExpired(olderThanMs),
    ...(backingLedger.extendExpiry
      ? { extendExpiry: (tokens, minMs) => backingLedger.extendExpiry!(tokens, minMs) }
      : {}),
    ...(backingLedger.close ? { close: () => backingLedger.close!() } : {}),
    async acquireIdempotencyLock(key: string, ttlMs: number): Promise<string | null> {
      const lockToken = crypto.randomUUID();
      const acquired = await redis.set(`taac:lock:${key}`, lockToken, 'PX', Math.max(1_000, ttlMs), 'NX');
      return acquired === 'OK' ? lockToken : null;
    },
    async releaseIdempotencyLock(key: string, lockToken: string): Promise<void> {
      await redis.eval(RELEASE_LOCK_LUA, 1, `taac:lock:${key}`, lockToken);
    },
  };
}

export function createClusterRuntime<TTools>(
  registry: ToolRegistry<TTools>,
  ports: Record<string, unknown>,
  redis: RedisClusterClient,
  backingLedger: UndoLedger
) {
  const clusterVaultSecret = process.env.TAAC_PII_VAULT_SECRET;
  const clusterSystemSecret = process.env.TAAC_SYSTEM_SECRET;
  if (!clusterVaultSecret || !clusterSystemSecret) {
    throw new Error('TAAC_PII_VAULT_SECRET and TAAC_SYSTEM_SECRET are required across cluster workers');
  }

  return createRuntime({
    registry,
    ports,
    piiVault: new PiiSessionVault({
      sessionSecret: clusterVaultSecret,
      store: createRedisPiiVaultStore(redis),
    }),
    undoLedger: createDistributedUndoLedger(redis, backingLedger),
    systemSecret: clusterSystemSecret,
  });
}
```

---

## 4. Offline Tarball Consumption (`pnpm-workspace.yaml` `overrides`)

- **Air-Gapped `.tarballs/` Bundles:** Run `pnpm pack:release` to emit self-contained `dist/`-only archives into `.tarballs/` (`5 / 5` tarballs totaling `390,558 B` with `0` `.map` files + `manifest.json`, with all `workspace:*` specifiers resolved and strict `files: ["dist", "README.md", "LICENSE", "NOTICE"]` allowlists excluding `src/`, `test/`, and internal docs).
- **Dynamic Lockfile-Derived Offline Overrides:** `scripts/pack-release.mjs`, `benchmarks/scale-and-link-bench/index.ts`, and CI clean-room smoke tests derive third-party offline overrides (`@hono/node-server`, `@standard-schema/spec`, `@tanstack/form-core`, `@tanstack/store`, `hono`, `pkce-challenge`, `zod`) and dev pins (`@types/node`, `@types/react`, `@types/react-dom`, `react`, `react-dom`, `solid-js`) directly from `pnpm-lock.yaml` (`offlineLockfileOverrides` in `.tarballs/manifest.json`) rather than hardcoded version strings, picking the highest semver match automatically after dependency upgrades (e.g., `hono: "4.13.28"`, `@types/react: "19.3.4"`, `solid-js: "1.9.21"`).
- **Downstream `pnpm` Pinning:** Downstream `pnpm` workspaces (`nodeLinker: isolated`, `blockExoticSubdeps: true`) can copy the `externalPnpmConfig` snippets from `.tarballs/manifest.json` to pin `@j-tech-sa/taac*` cleanly via top-level `overrides` in `pnpm-workspace.yaml` (required on pnpm v10/v11+; `pnpm.overrides` in `package.json` is ignored by pnpm v11) pointing to `file:../J-TaaC/.tarballs/*.tgz` without external npm registry calls.

---

## 5. Browser vs. Node Boundary, State Hashing & Host CSS Inheritance

- **Zero-PII Observability & W3C `traceparent` Wiring (`v0.7.0`):** Pass `onExecutionEvent: (event) => logger.info(event)` (alongside optional `telemetry: TelemetryPort`) to `createRuntime()` to capture frozen, **Saudi PDPL Article 29**-scrubbed `ExecutionEvent` records across every stage and pre-span `403` denial without risking execution crashes (`sync` throws and async rejections are isolated; zero allocation when neither sink is set). Propagate `traceparent` via inbound HTTP headers (or `contextFactory` return value), `ClientRequestOptions.traceparent`, `RestProxyRequest.traceparent`, MCP `_meta.traceparent` / HTTP header, or `ResidentDispatchCallOptions.traceparent` over Mode `0660` UDS; allow `traceparent` in CORS `allowHeaders` when browser clients pass trace headers cross-origin.
- **Browser vs. Node Boundary:** Only import `@j-tech-sa/taac/node` (`SqliteWalUndoLedger`, `NodeCryptoProvider`), `@j-tech-sa/taac-mcp`, and `@j-tech-sa/taac-j-agent` on Node `>= 22` servers. Client/browser bundles should use `@j-tech-sa/taac`, `createTaacClient` from `@j-tech-sa/taac-http/client` (minimal browser bundle; `@j-tech-sa/taac-http` also re-exports it), keep `@j-tech-sa/taac-ui` root strictly framework-neutral (`types`, `theme`, `mask`, `headless`, `0` `react`/`solid-js` imports), and import UI components exclusively from `@j-tech-sa/taac-ui/react`, `@j-tech-sa/taac-ui/solid`, or `@j-tech-sa/taac-ui/headless`.
- **Fail-Closed Auth & Zero Raw PII Errors:** Always supply an authoritative `contextFactory` in production HTTP/MCP mounts (`allowUnverifiedClaimsForDev: true` is strictly for local dev tests). Pass a shared `PiiSessionVault` into `createRuntime({ piiVault })` so thrown errors, `409`/`403` payloads, and SQLite WAL records emit `0.0 B` raw PII.
- **ID-Scoped State Hashing & Undo:** Key `createCanonicalStateHasher()` and domain `undo()` handlers off `input.<recordId>` rather than global table snapshots so concurrent operations on unrelated records never trigger false `409 ERR_DRYRUN_STATE_DRIFT`.
- **Host `--jt-*` / `--jd-*` CSS Custom-Property Inheritance & Strict CSP (`stylingMode: 'classes'`):** `@j-tech-sa/taac-ui` ships brand-neutral `NEUTRAL_THEME` out of the box alongside opt-in Carbon Black (`JTECH_THEME`) and Paper White (`JTECH_LIGHT_THEME`) presets, while `toTaacThemeCssVars()` emits semantic `--taac-*` variables reading `var(--jt-*, var(--jd-*, <fallback>))` so host applications defining `--jt-*` (`--jt-bg`, `--jt-surface`, `--jt-cta-bg`, `--jt-brand`, `--jt-font-sans`, `--jt-ctl-h`, `--jt-input-h`) or legacy `--jd-*` CSS custom properties inherit styling, monochrome CTAs, adaptive sizing (`30–32px` desktop controls/inputs expanding to `>= 44x44 px` touch targets under `@media (max-width: 1023px), (pointer: coarse)`), and RTL direction seamlessly with zero external design-system package dependency. For deployments enforcing strict Content-Security-Policy headers (`style-src 'self'; style-src-attr 'none'`), serve `toTaacUiStylesheet(theme, { includeVars, layer })` (unlayered by default, or wrapped in `@layer` when `layer` is supplied) as a static stylesheet and pass `stylingMode="classes"` to all React/Solid `@j-tech-sa/taac-ui` components (`0` inline `style=` attributes emitted).

---

## 6. Troubleshooting Common Error Codes

For the complete `23`-code `TAAC_ERROR_CODES` matrix, HTTP/Proxy/MCP/UDS transport diagnostics, strict-CSP UI setup, `--jt-*` / `--jd-*` CSS variable inheritance, and offline tarball/Node `>= 22` notes, see [`docs/TROUBLESHOOTING.md`](./TROUBLESHOOTING.md).

| Error Code / Symptom | Cause | Resolution |
| :--- | :--- | :--- |
| `400 ERR_TOOL_UNVERIFIED` | Tool registered with `0` `goldenTests`, failing `expectOutput`, or failing `verifyUndo` symmetry at boot | Provide deterministic in-memory `goldenTests` (and ensure `undo()` restores the pre-mutation state when `verifyUndo: true`). |
| `403 ERR_RBAC_DENIED` | Caller role is below `policy.minRole`, caller is `auditor` on a mutating tool or non-`auditor` `dryRun` target, or unverified `x-caller-*` headers were sent without `contextFactory` | Bind authoritative session claims in `contextFactory` (or pass `allowUnverifiedClaimsForDev: true` only in local tests). |
| `409 ERR_DRYRUN_STATE_DRIFT` | Underlying record changed between `dryRun` and `execute`, or state hash was computed over a global table instead of the target record ID | Re-run `dryRun` to refresh `dryRunApprovalToken`, and scope `computeStateHash` to `input.<recordId>`. |
| `409 ERR_ALREADY_UNDONE` | `undoToken` or `groupUndoToken` was already consumed | Each `UndoToken` is strictly single-use; inspect the execution ledger before retrying. |
| `499 ERR_ABORTED` | `ToolContext.signal` aborted prior to or during a `reportProgress()` callback (`wrapScrubbedProgress` `throwIfAborted`) | Expected cooperative cancellation; inspect partial progress logs (`0.0 B` raw PII) or retry with a fresh `AbortController`. |
| `pnpm install` ignores `package.json` `pnpm.overrides` | `pnpm` v10/v11+ requires top-level `overrides` in `pnpm-workspace.yaml` | Copy the `pnpmWorkspaceYaml.overrides` map from `.tarballs/manifest.json` into `pnpm-workspace.yaml`. |

---

## 7. Semantic Versioning & Upgrade Policy

- **Pre-`1.0` (`0.x`) Stability:** All `5` `@j-tech-sa/taac*` packages follow [Semantic Versioning 2.0.0](https://semver.org/spec/v2.0.0.html) (`0.x.y` patch releases guarantee backwards-compatible bug fixes and security hardening; `0.x.0` minor releases may introduce documented API or default-policy improvements).
- **Synchronized Workspace Releases:** Every `@j-tech-sa/taac*` package versions and ships together so generics (`InferToolMap<TTools>`), receipts, and wire envelopes stay aligned across REST, MCP, Auto-UI, and UDS.
- **Upgrade & Migration Notes:** Every breaking change, default policy adjustment, or deprecation is documented explicitly with migration guidance in [`CHANGELOG.md`](../CHANGELOG.md).
- **Runtime Support Floor:** `Node.js >= 22.0.0` (`"engines": { "node": ">=22.0.0" }`, `pnpm >= 9.0.0`) is required across server adapters (`@j-tech-sa/taac/node`, `@j-tech-sa/taac-mcp`, `@j-tech-sa/taac-j-agent`), leveraging native `node:sqlite`, `node:test`, and TypeScript type stripping. Browser entrypoints (`@j-tech-sa/taac`, `@j-tech-sa/taac-http/client`, `@j-tech-sa/taac-ui`) remain zero-`node:*` isomorphic ES2023 modules.
