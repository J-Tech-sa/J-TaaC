# `@j-tech-sa/taac`

> **Define `1` TypeScript tool once — project a typed REST API, OpenAPI 3.1 spec, ~90%-smaller MCP server, React/SolidJS UI forms, and Mode `0660` UDS `J-Agent` bridge with `0.0 B` raw PII leakage and deterministic `dryRun -> execute -> undo`.**

`@j-tech-sa/taac` is the isomorphic core runtime and contract engine for **`J-TaaC`** (*`J-Tech` Tools-as-a-Core*). It replaces multi-file schema glue and blind fire-and-forget mutations with one self-tested TypeScript contract (`defineTool()`).

---

## Key Capabilities & Outcomes

- **Write Once, Project Everywhere:** A single `defineTool()` contract compiles identically into `@j-tech-sa/taac-http` (Hono REST + offline OpenAPI 3.1.0), `@j-tech-sa/taac-mcp` (`stdio` + Streamable HTTP MCP), `@j-tech-sa/taac-ui` (React 19, SolidJS 1.9, & Headless Auto-UI), and `@j-tech-sa/taac-j-agent` (`Mode 0660` UDS IPC).
- **Zero-Stub Boot Verification (`goldenTests`):** `createRegistry()` runs every tool's in-memory `goldenTests` (and `verifyUndo` state-symmetry checks) at startup, failing closed with `400 ERR_TOOL_UNVERIFIED` before traffic starts.
- **Tri-Phase Safety & Multi-Tool Turn Sagas:** Built-in `dryRun -> execute -> undo` with single-use `dryRunApprovalToken` JTI replay locks, `preconditionStateHash` drift locks (`409 ERR_DRYRUN_STATE_DRIFT`), `UNDO_PENDING` state-safe SQLite WAL rollback (`SqliteWalUndoLedger` via `@j-tech-sa/taac/node` with lazy `node:sqlite` loading — zero `ExperimentalWarning` on bare import), `withTransaction()` / `executeTransaction()` issuing composite `groupUndoToken` (`grp_undo_...`) with `LIFO` rollback, and optional distributed lock hooks (`acquireIdempotencyLock`).
- **Curated Public Surface & Rich Schema Compilation:** `@j-tech-sa/taac` (`215` documented exports) and `@j-tech-sa/taac/node` (`218` documented exports) ship explicit named barrels (`0` `export *`, `100%` JSDoc), supporting Zod v4 `.transform()`, `.pipe()`, `z.date()`, `z.bigint()`, `z.tuple()`, `z.record()`, Standard JSON Schema v1, structured `DryRunBlastRadius` (`DryRunReceipt.blastRadius`), and `10 MiB` / `50 MiB` `BlobUploadPort` limits (`DEFAULT_MAX_BLOB_BYTES` / `DEFAULT_MAX_TOTAL_BLOB_BYTES`).
- **Observability, W3C Trace Context & Pre-Span Auditability (`v0.7.0`):** Configure fail-safe `onExecutionEvent` (`ExecutionEventHandler`) alongside `TelemetryPort` on `createRuntime()` or per-call options (`DryRunOptions`, `ExecutionOptions`, `UndoOptions`, `TransactionOptions`) to emit one immutable, frozen `ExecutionEvent` (`traceId`, optional `parentSpanId`, `toolId`, `phase: ExecutionEventPhase`, allowlisted `role`, `tenantId`, `latencyMs`, `statusCode`, `errorCode`, `undoStatus`, optional `replay`, `timestampMs`) per lifecycle stage (`dryRun`, `execute`, `undo`, `undo.group`, `transaction`). Isomorphic `O(1)` ReDoS-safe helpers (`parseTraceparent` -> `ParsedTraceparent`, `isValidTraceId`, `generateTraceId`, `resolveTraceContext`, `createSafeTelemetryRecorder`, `observeBlockedExecution`) reject malformed or oversized (`> 256` chars) `traceparent` strings silently without backtracking, propagate validated `ToolContext.{traceparent,traceId}`, and enrich `TelemetrySpan` attributes backward-compatibly (`traceId`, `phase`, `role`, `parentSpanId`, `latencyMs`, `statusCode`, `errorCode`, `undoStatus` alongside `toolId`, `tenantId`, `callerRole`, `durationMs`, `mutates`, `transactionId`, `stepCount`, `replay`). Pre-span guards (`observeBlockedExecution`) emit single error spans/events for invalid tools, RBAC denials, reversibility errors, `undo` lookups/guards, and `Runtime.*` pre-delegation throws. `TransactionScope` / `executeWithTransaction()` share one `traceId` across `autoDryRun`, `execute`, `rollback`, and `undo`, and close spans/events cleanly on `COMPENSATION_FAILED`, commit replay, idempotency conflicts, and `recordUndo` errors. All strings are scrubbed for **Saudi PDPL Article 29** PII and caller credentials (`0.0 B` raw PII leaked), observer sync throws and async rejections are isolated, and neither sink incurs allocation when unconfigured (zero-allocation fast-path).
- **Saudi PDPL Article 29 Bidirectional `pii_ref` Vault, Re-Entrancy-Safe Scrubbing & Opt-In Credentials:** Fields tagged with `pii()` and free text scrubbed via `scrubFreeTextPii()` use per-loop stateless `RegExp` instances (eliminating nested `/g` `lastIndex` re-entrancy hazards), emit opaque `pii_ref:<16hex>` tokens to AI/MCP/UDS and SQLite WAL logs (`0.0 B` raw PII leaked) while detokenizing in RAM for multi-step workflows, scrub AWS access keys (`aws_access_key`) and JWT bearer tokens (`jwt_bearer`) by default, and expose opt-in public IPv4 & MAC recognizers (`CYBER_INDICATOR_PII_PATTERNS` via `includeCyberIndicators: true`). Forwarded credentials reside in non-enumerable `CallerCredentialsPort` instances scrubbed unconditionally across errors, dry-run receipts (including `blastRadius`), ledger rows, and custom ports.
- **Cooperative Mid-Progress Cancellation (`wrapScrubbedProgress`):** `ToolContext.reportProgress()` scrubs progress events and enforces `throwIfAborted(signal)` both before and after emitting each progress event, halting mutating `execute()` calls immediately with `499 ERR_ABORTED` (`0.0 B` raw PII leaked) when a listener aborts mid-flight.
- **NCA ECC-2:2024 4-Tier RBAC & Escalation Gates:** Enforces `admin > team > user > auditor` (`auditor` is strictly read-only and may only `dryRun` tools with `policy.minRole === 'auditor'`; mutations and higher-privilege previews fail closed with `403 ERR_RBAC_DENIED`), `requiresStepUp` TOTP verification on both mutating and sensitive non-mutating (`mutates: false`) tools without forcing an undo entry for reads, and `irreversibleReason` supervisor confirmation.
- **~90% Smaller AI Context (Compact Catalog + On-Demand Schema Hydration + `500+` Bilingual BM25):** `toCompactCatalog()` packs tools at `<= 15` tokens/tool, `rankCatalogTools()` / `toFilteredCompactCatalog()` filters `500+` Arabic/English tools to `< 250` tokens with zero dependencies, and `toZoneBHydrationSchema()` / `toStrictOpenAiToolSchema()` hydrates schemas on demand.
- **Frozen `v0.3.0` Paired Full-Stack Evaluation (`N = 4` Scenarios / `16` Paired Runs):** Recorded in the archived `v0.3.0` paired benchmark receipt (evaluating `@j-tech-sa/taac*` `v0.3.0` alongside archived `v0.2.0` UI styling tokens) on `gemini-3-flash-preview` (recorded as `gemini-3.8-flash` / fallback `gemini-3-flash-preview`) and offline local `J-Agent B1: 12B`. `Pass (<= 1 repair)` rose from `1/4` to `3/4` on Gemini (`+50.00 pp`, `98.96%` rubric) and `0/4` to `3/4` on `12B` (`+75.00 pp`, `0.0 B` WAN, `$0.00` COGS), with `Turn-1 Pass@1` at `1/4 (25.00%)` (`FS-03`, Control `0/4`). Tradeoffs: upfront guide tokens fell `-43.30%`, while full session `meanPromptTokens` grew `+188.8%` on Gemini (`9,654.75 -> 27,885.50`) and `+237.4%` on `12B` (`8,249.00 -> 27,834.25`), and `12B` wall time rose `+23.66%` (`267.13 s -> 330.32 s`, `FS-01` `65.22% -> 0%`). Pairs optionally with `J-Decision` (`@j-tech-sa/decision-taac`) for deterministic risk gating, and is optionally composed by `J-Airlock` (`@j-tech-sa/airlock*`) alongside `J-Decision` and `J-Sigma` with zero runtime coupling inside `@j-tech-sa/taac`.

---

## Isomorphic Split (`@j-tech-sa/taac` vs `@j-tech-sa/taac/node`)

| Import Path | Target Environment | Included Primitives |
| :--- | :--- | :--- |
| **`@j-tech-sa/taac`** | Browser, Edge, Web Workers, Node.js (`0` `node:*` imports) | `z` (Zod v4), `@standard-schema/spec` v1 support, `defineTool`, `definePort`, `InferToolMap`, `pii`, `PiiSessionVault`, `createInMemoryPiiVaultStore`, `InMemoryUndoLedger`, `ToolRegistry`, `createRegistry`, `createRuntime`, `TransactionScope`, `parseTraceparent`, `isValidTraceId`, `generateTraceId`, `resolveTraceContext`, `createSafeTelemetryRecorder`, `observeBlockedExecution`, `ExecutionEvent`, `ParsedTraceparent`, `rankCatalogTools`, `toFilteredCompactCatalog`, `toCompactCatalog`, `toZoneBHydrationSchema`, `toStrictOpenAiToolSchema`, `toUiFormDescriptor`, `computeDryRunFieldChanges`, `compileDryRunFeedback`, `scrubFreeTextPii`, `createCanonicalStateHasher`, `createInMemoryBlobUploadPort`, `WebCryptoProvider`, `canonicalizeJson` |
| **`@j-tech-sa/taac/node`** | Node.js `>= 22.0.0` Server Only | Re-exports all of `@j-tech-sa/taac`, plus `NodeCryptoProvider` (`node:crypto`) and `SqliteWalUndoLedger` (native `node:sqlite` WAL with `0.0 B` raw PII persisted) |

---

## Installation

```bash
pnpm add @j-tech-sa/taac zod @standard-schema/spec
```

> **Note:** Requires Node.js `>= 22.0.0` when importing `@j-tech-sa/taac/node`.

---

## Quickstart: Reversible Tool, Multi-Tool Saga & Progressive Catalog

```ts
import {
  z,
  definePort,
  defineTool,
  pii,
  createRegistry,
  createRuntime,
  toCompactCatalog,
  toFilteredCompactCatalog,
  toStrictOpenAiToolSchema,
  type ToolContext,
  type DryRunReceipt,
  type ExtendedToolContext,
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

export const updatePayoutIbanTool = defineTool({
  id: 'billing.update_payout_iban',
  version: '1.0.0',
  summary: 'Update payout IBAN',
  summaryAr: 'تحديث آيبان الحساب مع إمكانية التراجع',
  tags: ['billing', 'payout', 'iban'],
  mutates: true,
  policy: {
    minRole: 'team',
    requireDryRunBeforeExecute: true,
    auditClassification: 'PAYOUT_DESTINATION_CHANGE',
    plane: 'plane-2',
  },
  input: z.object({
    accountId: z.string().min(1).describe('Account ID'),
    iban: pii(
      z.string().regex(/^SA\d{2}[0-9A-Z]{20}$/i).describe('24-character Saudi IBAN'),
      { category: 'saudi_iban', redaction: 'tokenize' }
    ),
  }),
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

// Runnable in-memory port adapter for quickstarts (swap for your production DB/API adapter)
const accountIbans = new Map<string, string>([['acct-101', 'SA0380000000608010167519']]);
const liveBillingPorts: BillingPorts = {
  payouts: {
    getIban: async (accountId) => accountIbans.get(accountId) ?? null,
    setIban: async (accountId, iban) => {
      accountIbans.set(accountId, iban);
    },
  },
};

export const registry = await createRegistry({ tools: [updatePayoutIbanTool] });
export type BillingToolMap = InferToolMap<typeof registry>;

export const runtime = createRuntime({
  registry,
  undoLedger: new SqliteWalUndoLedger('./taac-undo.sqlite'),
  ports: liveBillingPorts,
  previousSystemSecrets: [process.env.TAAC_PREV_SECRET ?? 'dev-previous-secret'],
});

export async function runExample(ctx: ExtendedToolContext) {
  // 1. Compact catalog index + bilingual BM25 slice for 500+ tools
  const compactCatalog = toCompactCatalog(registry.listTools());
  const filtered = toFilteredCompactCatalog(registry.listTools(), 'آيبان payout', { maxTokens: 240 });
  const strictSchema = toStrictOpenAiToolSchema(updatePayoutIbanTool);

  // 2. Single-tool dryRun -> execute -> undo
  const preview = await runtime.dryRun('billing.update_payout_iban', ctx, {
    accountId: 'acct-101',
    iban: 'SA4420000001234567891234',
  });
  const receipt = await runtime.execute(
    'billing.update_payout_iban',
    ctx,
    { accountId: 'acct-101', iban: 'SA4420000001234567891234' },
    { dryRunApprovalToken: preview.dryRunApprovalToken }
  );
  if (receipt.undoToken) {
    await runtime.undo(receipt.undoToken, { context: ctx });
  }

  // 3. Multi-tool atomic saga with LIFO rollback (groupUndoToken)
  const txReceipt = await runtime.executeTransaction(
    ctx,
    [
      {
        toolId: 'billing.update_payout_iban',
        input: { accountId: 'acct-101', iban: 'SA4420000001234567891234' },
      },
    ],
    { autoDryRun: true }
  );
  if (txReceipt.groupUndoToken) {
    await runtime.undo(txReceipt.groupUndoToken, { context: ctx });
  }

  return { compactCatalog, filteredCatalog: filtered.catalog, strictSchema };
}
```

---

## Canonical Error Codes (`TAAC_ERROR_CODES`)

| Error Code | Default HTTP Status | Trigger Condition |
| :--- | :---: | :--- |
| `ERR_TOOL_UNVERIFIED` | `400` | Tool lacks `goldenTests`, fails `expectOutput`, or fails `verifyUndo` state symmetry |
| `ERR_INPUT_VALIDATION_FAILED` | `400` | Zod / Standard Schema v1 validation failure or compact catalog entry `> 15` tokens |
| `ERR_UNKNOWN_PII_REF` | `400` | Unrecognized, expired, or cross-tenant `pii_ref:<16hex>` handle |
| `ERR_CRYPTO_INVALID_KEY` | `400` | Missing/empty cryptographic secret or unavailable CSPRNG entropy source |
| `ERR_REVERSIBILITY_UNDECLARED` | `400` | Conflicting/missing explicit reversibility declaration or missing `undo()`/`irreversibleReason` on mutation |
| `ERR_IRREVERSIBLE_IN_TRANSACTION` | `400` | Attempt to execute an irreversible mutation inside a `TransactionScope` without `allowIrreversibleSteps: true` |
| `ERR_DRYRUN_TOKEN_EXPIRED` | `401` | `dryRunApprovalToken` exceeded its TTL (`300,000 ms` default) |
| `ERR_RBAC_DENIED` | `403` | Caller role rank is below `policy.minRole`, step-up confirmation failed, or unverified claims sent without `contextFactory` |
| `ERR_FORBIDDEN` | `403` | `auditor` mutation/undo attempt, cross-tenant undo, or unconfirmed `irreversibleReason` |
| `ERR_DRYRUN_INPUT_MISMATCH` | `403` | Parameter swap between `dryRun` and `execute` |
| `ERR_DRYRUN_TOKEN_INVALID` | `403` | Malformed, forged, missing, or replayed single-use `dryRunApprovalToken` |
| `ERR_NEEDS_UNDO_HANDLER` | `403` | Attempt to execute a scaffolded tool declaring `reversibility: 'needs_undo_handler'` |
| `403_PLANE_ISOLATION_VIOLATION` | `403` | Attempt to register or dispatch a tool inside `plane-1` |
| `ERR_TOOL_NOT_FOUND` / `ERR_UNDO_TOKEN_NOT_FOUND` | `404` | Missing tool ID or unknown `undoToken` |
| `ERR_DRYRUN_STATE_DRIFT` | `409` | TOCTOU concurrent mutation changed `preconditionStateHash` since `dryRun` (or missing hash when required) |
| `ERR_ALREADY_UNDONE` | `409` | Replay of an already-consumed `UndoToken` or `groupUndoToken` |
| `ERR_IDEMPOTENCY_CONFLICT` | `409` | Conflicting payload under an already-committed `idempotencyKey` (or locked concurrent flight) |
| `ERR_TRANSACTION_CLOSED` | `409` | Step or commit attempted after `TransactionScope` already committed or rolled back |
| `ERR_UNDO_EXPIRED` | `410` | `UndoRecord` exceeded its retention TTL |
| `ERR_ABORTED` | `499` | Cooperative cancellation via `ToolContext.signal` (`AbortSignal`), including mid-progress listener aborts enforced by `wrapScrubbedProgress` (`throwIfAborted`) before subsequent mutations |
| `ERR_COMPENSATION_FAILED` | `500` | Domain `undo()` threw during reversal (`COMPENSATION_FAILED` recorded) |
| `ERR_LEDGER_CORRUPT` | `500` | Corrupted JSON payload encountered while reading a persisted `UndoLedger` row |

---

## License & Repository

Licensed under **`Apache-2.0`** ([`./LICENSE`](./LICENSE) · [`./NOTICE`](./NOTICE)). Built in Saudi Arabia by **`J-Tech`** (`https://github.com/J-Tech-sa/J-TaaC`).
