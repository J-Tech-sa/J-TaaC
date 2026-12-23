# `@j-tech-sa/taac-j-agent`

> **Sub-`0.08 ms` Mode `0660` Unix Domain Socket (`UDS`) wire bridge connecting any standalone `@j-tech-sa/taac` runtime to on-premises `J-Agent` (`12B` – `1T+`) for `$0.00` token COGS and `0.0 B` WAN egress.**

`@j-tech-sa/taac-j-agent` provides the authenticated `UDS` server/client, semantic `ToolRouterPort` (`128D` MRL + bilingual `AR/EN` BM25), progressive compact-catalog and on-demand schema hydration seam helpers, and zero-residue clean eject — with **zero runtime dependency** on `J-Agent` being installed.

---

## Key Capabilities & Outcomes

- **W3C `traceparent` Correlation & Single-Emission UDS `403` Observation (`v0.7.0`):** Resolves valid `traceparent` strictly in order `contextOverrides.traceparent` > flat/nested frame `traceparent` > `verified.metadata.traceparent` (silently ignoring malformed inputs), accepts `ResidentDispatchCallOptions.traceparent` across both `flat` and `j-agent` wire formats, and leaves HMAC-signed `SessionEnvelopePayload` and `JAgentSessionEnvelopePayload` fields unchanged. Pre-runtime `plane-1`, `plane-2`, `auditor`, and `dryRun` RBAC `403` denials emit exactly one PDPL-scrubbed `ExecutionEvent` / error span with same-tenant `undoStatus` (`0.0 B` raw PII leaked).
- **Standalone Mode `0660` UDS Server & Typed Client:** `ResidentServer<TTools>` and `ResidentClient<TTools>` communicate over newline-delimited JSON (`NDJSON`) on Mode `0660` Unix Domain Sockets (and Windows named pipes) with bounded `maxConnections`, backpressure handling, idle socket timeouts, a `4 MB` `ERR_FRAME_OVERFLOW` ceiling, per-UID `0700` socket directories, `lstatSync` non-symlink checks, and graceful `stop()` frame-queue draining (`75` curated exports with `100%` JSDoc, `0` `export *`).
- **Dual-Compatible `RFC 8785` JCS + Zero-Downtime Key Rotation (`HMAC-SHA256`):** Validates both flat `SignedSessionEnvelope` and nested `v: 1` `JAgentSignedSessionEnvelope` frames using `crypto.timingSafeEqual` over 32-byte digests with `previousSecrets` zero-downtime secret rotation, `<= 60s` TTL (`5s` skew tolerance), opt-in caller credentials (`forwardCallerCredentials: false` default), and a fail-closed `10,000`-entry `NonceReplayCache` (`403 ERR_REPLAYED_NONCE` / `429 ERR_NONCE_CACHE_SATURATED`).
- **Tri-Plane Isolation & 4-Tier RBAC:** Enforces `plane-2` (admin/team) and `plane-3` (user) boundaries while rejecting any `plane-1` dispatch with `403_PLANE_ISOLATION_VIOLATION`. `auditor` calls are restricted to read-only `list`, `describe`, and `dryRun` on tools declaring `policy.minRole === 'auditor'` (mutating `execute`/`undo` and higher-role tools fail closed with `403 ERR_RBAC_DENIED`).
- **`500+` Bilingual & Semantic Routing (`ToolRouterPort`) & Paired Live UDS Proof:** `createMrlProbeToolRouter()` pairs a `128D` Matryoshka cosine probe with automatic bilingual `AR/EN` BM25 fallback (`createBilingualBm25Router()` / `getFilteredZoneACatalog()`), keeping filtered compact slices strictly `< 250` tokens. Verified live on offline `J-Agent B1: 12B` (`FS-04`: `50` bilingual tools, `67`-tok MRL routing, `createResidentServer` over Mode `0660` UDS, bidirectional `pii_ref:<16hex>`, `100%` pass at `0.0 B` WAN / `$0.00` COGS) across `N = 4` paired full-stack scenarios (`16` runs; `12B` `Pass (<= 1 repair)` `0/4 -> 3/4`, `Turn-1 Pass@1` `1/4` on `FS-03` vs `0/4` Control, upfront guide `-43.30%`, `meanPromptTokens` `+237.4%` [`8,249.00 -> 27,834.25`], and wall time `+23.66%` [`267.13 s -> 330.32 s`, `FS-01` `65.22% -> 0%`]), alongside cooperative UDS mid-progress cancellation (`499 ERR_ABORTED`).
- **Zero-Residue Clean Eject & Seam Helpers:** `getZoneACatalog`, `resolveDeferredTool` (`grammar_lazy: true`), `wrapUntrustedResult` (`<tool_result trust="untrusted">` with `512`-token cap), `exportGoldenTestFixtures`, `isTrajectoryEligible`, `bindDomainPortToUds`, and `ejectResidentBridge()` (validates `/^[a-zA-Z0-9_-]+$/` and strictly preserves shared workstation SHM segments).

---

## Socket Separation Convention

| Direction | Helper | Default Path |
| :--- | :--- | :--- |
| **Forward** (`J-Agent` -> `J-TaaC` App `ResidentServer`) | `resolveTaacAppSocketPath(appId, runtimeDir?)` | `${runtimeDir \|\| XDG_RUNTIME_DIR \|\| '/tmp/j-taac-<uid>'}/j-taac-app-${appId}.sock` |
| **Reverse** (`J-TaaC` `bindDomainPortToUds` -> Host Specialists) | `resolveJAgentResidentSocketPath(runtimeDir?)` | `${runtimeDir \|\| XDG_RUNTIME_DIR \|\| '/tmp/j-taac-<uid>'}/j-agent-resident.sock` |

---

## Installation

```bash
pnpm add @j-tech-sa/taac-j-agent @j-tech-sa/taac
```

> **Note:** Node.js `>= 22.0.0` server/IPC adapter.

---

## Quickstart: Authenticated UDS Server, Typed Client & MRL Tool Router

```ts
import {
  createResidentServer,
  createResidentClient,
  createMrlProbeToolRouter,
  getFilteredZoneACatalog,
  resolveTaacAppSocketPath,
  ejectResidentBridge,
} from '@j-tech-sa/taac-j-agent';
import { runtime, registry, type BillingToolMap } from './tools.js';

export async function startResidentBridge(secret: string) {
  // Optional 128D MRL semantic router (falls back cleanly to bilingual AR/EN BM25 on error)
  const toolRouter = createMrlProbeToolRouter({
    dimensions: 128,
    embed: async (text) => new Float32Array(128).fill(text.length > 0 ? 1 : 0),
  });

  const filteredCatalog = await getFilteredZoneACatalog(registry, 'payout iban', {
    router: toolRouter,
    maxTokens: 240,
  });

  const socketPath = resolveTaacAppSocketPath('billing-app');

  // 1. Start Mode 0660 UDS server accepting flat & nested J-Agent v:1 frames
  const server = await createResidentServer<BillingToolMap>({
    runtime,
    secret,
    socketPath,
    toolRouter,
  });

  // 2. Connect zero-byte typed ResidentClient
  const client = await createResidentClient<BillingToolMap>({
    socketPath: server.path,
    secret,
    tenantId: 'tenant-prod',
    callerId: 'agent-worker-1',
    callerRole: 'team',
    plane: 'plane-2',
    wireFormat: 'flat',
  });

  const input = { accountId: 'acct-101', iban: 'SA4420000001234567891234' };
  const preview = await client.dryRunTool('billing.update_payout_iban', input);
  const execRes = await client.executeTool('billing.update_payout_iban', input, {
    dryRunApprovalToken: preview.dryRunApprovalToken,
  });

  if (execRes.receipt?.undoToken) {
    await client.undoToken(execRes.receipt.undoToken);
  }

  // 3. Multi-tool composite saga over Mode 0660 UDS
  const txRes = await client.executeTransaction(
    [{ toolId: 'billing.update_payout_iban', input }],
    { autoDryRun: true, idempotencyKey: 'tx-billing-001' }
  );
  if (txRes.groupUndoToken) {
    await client.undoToken(txRes.groupUndoToken);
  }

  await client.close();
  await server.close();
  ejectResidentBridge({ hostId: 'billing-app', socketPath });

  return { filteredCatalog };
}
```

---

## License & Repository

Licensed under **`Apache-2.0`** ([`./LICENSE`](./LICENSE) · [`./NOTICE`](./NOTICE)). Built in Saudi Arabia by **`J-Tech`** (`https://github.com/J-Tech-sa/J-TaaC`).
