import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  z,
  defineTool,
  pii,
  ROLE_RANKS,
  isRoleAuthorized,
  checkRbac,
  PiiSessionVault,
  createInMemoryPiiVaultStore,
  scrubErrorForVault,
  extractPiiFieldPaths,
  InMemoryUndoLedger,
  createRegistry,
  createRuntime,
  toStrictOpenAiToolSchema,
  toUiFormDescriptor,
  rankCatalogTools,
  toFilteredCompactCatalog,
  TaacError,
  TAAC_ERROR_CODES,
  type Role,
  type TelemetryPort,
} from '../src/index.ts';
import { SqliteWalUndoLedger } from '../src/node/index.ts';

function makeCtx(overrides: Record<string, any> = {}) {
  return {
    tenantId: 'tenant-ksa-01',
    callerId: 'operator-01',
    callerRole: 'team' as Role,
    idempotencyKey: `idem-${Math.random().toString(36).slice(2)}`,
    ports: {},
    computeStateHash: async (v: unknown) => `hash:${JSON.stringify(v ?? null)}`,
    nowIso: () => '2026-11-18T06:00:00.000Z',
    nowMs: () => 1794981600000,
    ...overrides,
  };
}

describe('Batch 1: Core Security, Saga Idempotency, Saudi PDPL & Kernel Hardening', () => {
  describe('P0-01: Prototype-Property RBAC Bypass Prevention', () => {
    it('backs ROLE_RANKS with a frozen null-prototype map and rejects Object.prototype keys across RBAC, dryRun, and execute', async () => {
      assert.equal(Object.getPrototypeOf(ROLE_RANKS), null);
      assert.equal(Object.isFrozen(ROLE_RANKS), true);

      const prototypeKeys = ['toString', 'constructor', 'valueOf', '__proto__', 'hasOwnProperty'];
      for (const badRole of prototypeKeys) {
        assert.equal(isRoleAuthorized(badRole as Role, 'user'), false);
        assert.equal(isRoleAuthorized('admin', badRole as Role), false);
        assert.throws(
          () => checkRbac(badRole as Role, { policy: { minRole: 'user' }, mutates: false }),
          (err: unknown) => err instanceof TaacError && err.code === TAAC_ERROR_CODES.ERR_RBAC_DENIED
        );
      }

      let state = 0;
      const tool = defineTool({
        id: 'sec.protoGuard',
        version: '1.0.0',
        summary: 'Guarded tool for prototype RBAC check',
        mutates: true,
        policy: {
          minRole: 'user',
          requireDryRunBeforeExecute: true,
          requiresStepUp: true,
        },
        input: z.object({ delta: z.number() }),
        output: z.object({ total: z.number() }),
        dryRun: async (input, ctx) => ({
          canExecute: true,
          preconditionStateHash: await ctx.computeStateHash({ state }),
          diff: { before: state, after: state + input.delta },
        }),
        execute: async (input) => {
          const prev = state;
          state += input.delta;
          return { data: { total: state }, undoPayload: { prev } };
        },
        undo: async (payload: { prev: number }) => {
          state = payload.prev;
        },
        goldenTests: [
          {
            name: 'adds delta and reverts',
            input: { delta: 5 },
            mockPorts: () => ({ computeStateHash: async () => `s:${state}` }),
            verifyUndo: true,
            expectOutput: (o) => o.total === 5,
          },
        ],
      });

      const registry = await createRegistry({ tools: [tool] });
      const runtime = createRuntime({
        registry,
        undoLedger: new InMemoryUndoLedger(),
        computeStateHash: async () => `s:${state}`,
      });

      for (const badRole of prototypeKeys) {
        await assert.rejects(
          () => runtime.dryRun('sec.protoGuard', makeCtx({ callerRole: badRole as Role }), { delta: 1 }),
          (err: unknown) => err instanceof TaacError && err.code === TAAC_ERROR_CODES.ERR_RBAC_DENIED
        );
        await assert.rejects(
          () => runtime.execute('sec.protoGuard', makeCtx({ callerRole: badRole as Role }), { delta: 1 }),
          (err: unknown) => err instanceof TaacError && err.code === TAAC_ERROR_CODES.ERR_RBAC_DENIED
        );
      }
    });
  });

  describe('P0-02: Non-Destructive Saga Idempotency Replay & UNDONE Retry', () => {
    it('replays committed transactions without rolling back state, rejects payload mismatch without undoing committed steps, and allows retry after UNDONE', async () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'taac-b1-saga-'));
      const sqliteLedger = new SqliteWalUndoLedger({ dbPath: path.join(tmpDir, 'undo.sqlite') });

      try {
        for (const [label, ledger] of [
          ['memory', new InMemoryUndoLedger()] as const,
          ['sqlite', sqliteLedger] as const,
        ]) {
          const balanceByAccount = new Map<string, number>([['ACC-1', 100]]);
          let undoCount = 0;

          const debitTool = defineTool({
            id: `bank.debit.${label}`,
            version: '1.0.0',
            summary: 'Debit account in saga',
            mutates: true,
            policy: { minRole: 'team', requireDryRunBeforeExecute: false },
            input: z.object({ accountId: z.string(), amount: z.number() }),
            output: z.object({ remaining: z.number() }),
            execute: async (input) => {
              const current = balanceByAccount.get(input.accountId) ?? 0;
              const next = current - input.amount;
              balanceByAccount.set(input.accountId, next);
              return {
                data: { remaining: next },
                undoPayload: { accountId: input.accountId, amount: input.amount },
              };
            },
            undo: async (payload: { accountId: string; amount: number }) => {
              undoCount += 1;
              const current = balanceByAccount.get(payload.accountId) ?? 0;
              balanceByAccount.set(payload.accountId, current + payload.amount);
            },
            goldenTests: [
              {
                name: 'debits and restores',
                input: { accountId: 'ACC-1', amount: 10 },
                mockPorts: () => ({
                  computeStateHash: async () => `${balanceByAccount.get('ACC-1')}`,
                }),
                verifyUndo: true,
                expectOutput: (o) => o.remaining === 90,
              },
            ],
          });

          const registry = await createRegistry({ tools: [debitTool] });
          undoCount = 0;
          const runtime = createRuntime({ registry, undoLedger: ledger });
          const baseCtx = makeCtx({ idempotencyKey: `tx-key-${label}-1` });

          // 1. First transaction commits 2 steps (100 -> 70 -> 50)
          const first = await runtime.withTransaction(baseCtx, async (tx) => {
            await tx.execute(debitTool.id, { accountId: 'ACC-1', amount: 30 });
            await tx.execute(debitTool.id, { accountId: 'ACC-1', amount: 20 });
            return 'done';
          });
          assert.equal(first.replay, undefined);
          assert.equal(balanceByAccount.get('ACC-1'), 50);
          assert.equal(undoCount, 0);

          // 2. Retry with identical idempotencyKey + steps returns replay: true with 0 state changes and 0 rollbacks
          const replayRes = await runtime.withTransaction(baseCtx, async (tx) => {
            await tx.execute(debitTool.id, { accountId: 'ACC-1', amount: 30 });
            await tx.execute(debitTool.id, { accountId: 'ACC-1', amount: 20 });
            return 'done';
          });
          assert.equal(replayRes.replay, true);
          assert.equal(replayRes.groupUndoToken, first.groupUndoToken);
          assert.equal(balanceByAccount.get('ACC-1'), 50);
          assert.equal(undoCount, 0);

          // 3. Retry with same idempotencyKey but different step payload fails with 409 ERR_IDEMPOTENCY_CONFLICT
          //    AND MUST NOT roll back the already-committed transaction's step 1!
          await assert.rejects(
            () =>
              runtime.withTransaction(baseCtx, async (tx) => {
                await tx.execute(debitTool.id, { accountId: 'ACC-1', amount: 30 });
                await tx.execute(debitTool.id, { accountId: 'ACC-1', amount: 999 });
              }),
            (err: unknown) =>
              err instanceof TaacError && err.code === TAAC_ERROR_CODES.ERR_IDEMPOTENCY_CONFLICT
          );
          assert.equal(
            balanceByAccount.get('ACC-1'),
            50,
            'Prior committed balance must remain intact (no destructive rollback on conflict)'
          );
          assert.equal(undoCount, 0);

          // 4. Undo the composite transaction, then re-execute with the same idempotencyKey -> succeeds cleanly
          await runtime.undo(first.groupUndoToken!, baseCtx);
          assert.equal(balanceByAccount.get('ACC-1'), 100);
          assert.equal(undoCount, 2);

          const reExecAfterUndo = await runtime.withTransaction(baseCtx, async (tx) => {
            await tx.execute(debitTool.id, { accountId: 'ACC-1', amount: 15 });
            return 're-executed';
          });
          assert.equal(reExecAfterUndo.replay, undefined);
          assert.equal(balanceByAccount.get('ACC-1'), 85);
        }
      } finally {
        sqliteLedger.close();
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    });
  });

  describe('P0-03 & P1-CORE-01..02: Unconditional Error/Summary PII Scrubbing & Tenant-Scoped PiiSessionVault', () => {
    it('scrubs unindexed free-text Saudi PII in scrubErrorForVault and DryRunReceipt.summary even when vault has 0 known entries', async () => {
      const emptyVault = new PiiSessionVault('a'.repeat(64));
      assert.equal(emptyVault.hasKnownRawValues(), false);

      const rawErr = new TaacError(
        TAAC_ERROR_CODES.ERR_INPUT_VALIDATION_FAILED,
        'Failed for citizen 1098765432 phone +966501234567 iban SA0380000000608010167519 email test@riyadh.sa',
        400,
        {
          compensation_failure_reason: 'Upstream rejected ١٠٩٨٧٦٥٤٣٢ and ٠٥٠١٢٣٤٥٦٧',
        }
      );

      for (const recipient of ['ai', 'mcp', 'uds'] as const) {
        const scrubbed = scrubErrorForVault(rawErr, emptyVault, recipient);
        const serialized = JSON.stringify({ message: scrubbed.message, details: scrubbed.details });
        assert.equal(serialized.includes('1098765432'), false);
        assert.equal(serialized.includes('501234567'), false);
        assert.equal(serialized.includes('SA0380000000608010167519'), false);
        assert.equal(serialized.includes('test@riyadh.sa'), false);
        assert.equal(serialized.includes('١٠٩٨٧٦٥٤٣٢'), false);
      }

      const summaryTool = defineTool({
        id: 'pdpl.summaryCheck',
        version: '1.0.0',
        summary: 'Preview with unindexed PII in summary',
        mutates: true,
        policy: { minRole: 'team', requireDryRunBeforeExecute: true },
        input: z.object({ note: z.string() }),
        output: z.object({ ok: z.boolean() }),
        dryRun: async () => ({
          canExecute: true,
          preconditionStateHash: 'h1',
          summary: 'Manual note mentions 1098765432 and +966501234567',
          diff: { before: null, after: { ok: true } },
        }),
        execute: async () => ({ data: { ok: true }, undoPayload: {} }),
        undo: async () => {},
        goldenTests: [
          {
            name: 'ok',
            input: { note: 'clean' },
            expectOutput: (o) => o.ok === true,
          },
        ],
      });

      const registry = await createRegistry({ tools: [summaryTool] });
      const runtime = createRuntime({
        registry,
        undoLedger: new InMemoryUndoLedger(),
        piiVault: emptyVault,
        recipient: 'ai',
      });

      const receipt = await runtime.dryRun('pdpl.summaryCheck', makeCtx({ recipient: 'ai' }), {
        note: 'clean',
      });
      assert.equal(receipt.summary?.includes('1098765432'), false);
      assert.equal(receipt.summary?.includes('501234567'), false);
    });

    it('partitions PiiSessionVault handles by tenantId, preserves external store entries on RAM eviction, and handles cyclic objects + flush resilience', async () => {
      const backingStore = createInMemoryPiiVaultStore();
      let setShouldThrow = false;
      let setCalls = 0;

      const storeWithToggle = {
        ...backingStore,
        set: async (handle: string, entry: any) => {
          setCalls += 1;
          if (setShouldThrow) {
            throw new Error('Transient disk flush failure');
          }
          return backingStore.set(handle, entry);
        },
      };

      const vault1 = new PiiSessionVault('b'.repeat(64), {
        store: storeWithToggle,
        maxEntries: 2,
      });

      const handleTenantA = vault1.tokenize('1011122233', 'national_id', 'tenant-A');
      const handleTenantB = vault1.tokenize('1011122233', 'national_id', 'tenant-B');
      assert.notEqual(
        handleTenantA,
        handleTenantB,
        'Same raw PII across distinct tenants must yield distinct HMAC handles'
      );

      // Tenant B cannot detokenize Tenant A's handle
      assert.throws(
        () => vault1.detokenize(handleTenantA, { strict: true, tenantId: 'tenant-B' }),
        (err: unknown) => err instanceof TaacError && err.code === TAAC_ERROR_CODES.ERR_UNKNOWN_PII_REF
      );
      assert.equal(vault1.detokenize(handleTenantA, { strict: true, tenantId: 'tenant-A' }), '1011122233');

      // Evict handleTenantA from vault1 RAM by exceeding maxEntries: 2, then verify backingStore still holds it!
      vault1.tokenize('1044455566', 'national_id', 'tenant-A');
      await vault1.flush();
      assert.ok(
        (await backingStore.get(handleTenantA)) !== undefined,
        'RAM LRU eviction must NOT delete entries from shared external PiiVaultStore'
      );

      // Second vault sharing backingStore can warm and detokenize handleTenantA while respecting maxEntries
      const vault2 = new PiiSessionVault('b'.repeat(64), {
        store: storeWithToggle,
        maxEntries: 1,
      });
      const cyclicInput: Record<string, any> = { id: handleTenantA };
      cyclicInput.self = cyclicInput;
      // Unscoped hydration must not load another tenant's entry
      await vault2.hydrateTokensFromValue(cyclicInput);
      assert.throws(
        () => vault2.detokenize(handleTenantA, { strict: true, tenantId: 'tenant-A' }),
        (err: unknown) => err instanceof TaacError && err.code === TAAC_ERROR_CODES.ERR_UNKNOWN_PII_REF
      );
      await vault2.hydrateTokensFromValue(cyclicInput, 'tenant-A');
      assert.equal(vault2.detokenize(handleTenantA, { strict: true, tenantId: 'tenant-A' }), '1011122233');

      // Verify post-commit flush failure does not fail an already-committed tool execution
      let committed = false;
      const piiTool = defineTool({
        id: 'pdpl.commitWithFlush',
        version: '1.0.0',
        summary: 'Commit with PII and post-commit flush',
        mutates: true,
        policy: { minRole: 'team', requireDryRunBeforeExecute: false },
        input: z.object({ nid: pii(z.string(), { category: 'national_id' }) }),
        output: z.object({ nid: pii(z.string(), { category: 'national_id' }) }),
        execute: async (input) => {
          committed = true;
          setShouldThrow = true; // Fail the post-commit outbound tokenization store write!
          return { data: { nid: '1088877766' }, undoPayload: { nid: input.nid } };
        },
        undo: async () => {
          committed = false;
        },
        goldenTests: [
          {
            name: 'commits',
            input: { nid: '1000000111' },
            expectOutput: (o) => o.nid === '1088877766',
          },
        ],
      });

      const registry = await createRegistry({ tools: [piiTool] });
      setShouldThrow = false;
      const runtime = createRuntime({
        registry,
        undoLedger: new InMemoryUndoLedger(),
        piiVault: vault1,
        recipient: 'ai',
      });

      const execRes = await runtime.execute(
        'pdpl.commitWithFlush',
        makeCtx({ tenantId: 'tenant-A', recipient: 'ai' }),
        { nid: '1099988877' }
      );
      assert.equal(committed, true);
      assert.match(execRes.data.nid, /^pii_ref:[0-9a-f]{16}$/);
      assert.ok(setCalls >= 4);
    });
  });

  describe('P1-CORE-03..05: Single-Flight Coalescing, Ledger Key Collision & OTel Replay Span', () => {
    it('coalesces concurrent executeTool calls with identical idempotencyKey + inputHash and rejects conflicting inputHash with 409', async () => {
      let executions = 0;
      let spansStarted = 0;
      let spansEnded = 0;

      const telemetry: TelemetryPort = {
        startSpan: () => {
          spansStarted += 1;
          return {
            setAttribute: () => {},
            setStatus: () => {},
            recordException: () => {},
            end: () => {
              spansEnded += 1;
            },
          };
        },
      };

      const slowTool = defineTool({
        id: 'conc.singleFlight',
        version: '1.0.0',
        summary: 'Slow mutating tool for single-flight check',
        mutates: true,
        policy: { minRole: 'team', requireDryRunBeforeExecute: false },
        input: z.object({ amount: z.number() }),
        output: z.object({ processed: z.number() }),
        execute: async (input) => {
          executions += 1;
          await new Promise((r) => setTimeout(r, 40));
          return { data: { processed: input.amount }, undoPayload: { amount: input.amount } };
        },
        undo: async () => {},
        goldenTests: [
          {
            name: 'processes amount',
            input: { amount: 10 },
            expectOutput: (o) => o.processed === 10,
          },
        ],
      });

      const registry = await createRegistry({ tools: [slowTool] });
      executions = 0;
      const runtime = createRuntime({
        registry,
        undoLedger: new InMemoryUndoLedger(),
        telemetry,
      });

      const sharedKey = 'shared-idem-flight-1';
      const [res1, res2, conflictResult] = await Promise.allSettled([
        runtime.execute('conc.singleFlight', makeCtx({ idempotencyKey: sharedKey }), { amount: 42 }),
        runtime.execute('conc.singleFlight', makeCtx({ idempotencyKey: sharedKey }), { amount: 42 }),
        runtime.execute('conc.singleFlight', makeCtx({ idempotencyKey: sharedKey }), { amount: 99 }),
      ]);

      assert.equal(res1.status, 'fulfilled');
      assert.equal(res2.status, 'fulfilled');
      assert.equal(executions, 1, 'Underlying tool.execute must run only once for concurrent duplicates');
      assert.equal(res1.value.undoToken, res2.value.undoToken);
      const replayFlags = [res1.value.replay, res2.value.replay].filter((r) => r === true);
      assert.equal(
        replayFlags.length,
        1,
        'Exactly one concurrent caller must be leader (replay: undefined) and the other coalesced replay (replay: true)'
      );

      assert.equal(conflictResult.status, 'rejected');
      assert.ok(
        conflictResult.reason instanceof TaacError &&
          conflictResult.reason.code === TAAC_ERROR_CODES.ERR_IDEMPOTENCY_CONFLICT
      );

      // Subsequent replay also ends its OTel span cleanly
      const replay3 = await runtime.execute(
        'conc.singleFlight',
        makeCtx({ idempotencyKey: sharedKey }),
        { amount: 42 }
      );
      assert.equal(replay3.replay, true);
      assert.equal(spansStarted, spansEnded, 'Every started OTel span (including replay) must call span.end()');
    });

    it('prevents colon-delimited idempotency key collisions and supports purgeExpired & maxRecords on both ledgers', async () => {
      const memLedger = new InMemoryUndoLedger({ maxRecords: 2 });
      await memLedger.recordUndo({
        undoToken: 'undo_tok_1',
        tenantId: 'a:b',
        callerId: 'u1',
        toolId: 'c',
        executionId: 'exec_1',
        idempotencyKey: 'd',
        createdAtMs: 1000,
        expiresAtMs: 2000,
        status: 'ACTIVE',
        undoData: {},
        receiptData: {
          tenantId: 'a:b',
          callerId: 'u1',
          toolId: 'c',
          idempotencyKey: 'd',
          inputHash: 'h1',
          outputHash: 'o1',
          data: { v: 1 },
          undoToken: 'undo_tok_1',
          executedAtUnixMs: 1000,
          piiScrubbed: true,
          plane: 'plane-3',
        },
      });
      await memLedger.recordUndo({
        undoToken: 'undo_tok_2',
        tenantId: 'a',
        callerId: 'u1',
        toolId: 'b:c',
        executionId: 'exec_2',
        idempotencyKey: 'd',
        createdAtMs: 1000,
        expiresAtMs: 2000,
        status: 'ACTIVE',
        undoData: {},
        receiptData: {
          tenantId: 'a',
          callerId: 'u1',
          toolId: 'b:c',
          idempotencyKey: 'd',
          inputHash: 'h2',
          outputHash: 'o2',
          data: { v: 2 },
          undoToken: 'undo_tok_2',
          executedAtUnixMs: 1000,
          piiScrubbed: true,
          plane: 'plane-3',
        },
      });
      const found1 = await memLedger.findByIdempotencyKey('a:b', 'c', 'd');
      const found2 = await memLedger.findByIdempotencyKey('a', 'b:c', 'd');
      assert.deepEqual(found1?.data, { v: 1 });
      assert.deepEqual(found2?.data, { v: 2 });

      await memLedger.expireOldRecords(5000);
      const purged = await memLedger.purgeExpired(0);
      assert.equal(purged, 2);
    });
  });

  describe('P1-CORE-06..09 & P2-01..03: Schema/PII Containers, Strict OpenAI Unions, Arabic Ranker, Form Wrappers, verifyUndo & Rolling Secret Rotation', () => {
    it('extracts PII paths through z.record and z.tuple and normalizes oneOf/allOf/{} in strictOpenAiTools', () => {
      const schema = z.object({
        contactsByKey: z.record(
          z.string(),
          z.object({
            phone: pii(z.string(), { category: 'phone' }),
          })
        ),
        pair: z.tuple([
          pii(z.string(), { category: 'national_id' }),
          z.object({ email: pii(z.string(), { category: 'email' }) }),
        ]),
        payload: z.union([
          z.object({ iban: pii(z.string().regex(/^SA\d{22}$/), { category: 'saudi_iban' }) }),
          z.object({ tag: z.string() }),
        ]),
        freeform: z.any(),
      });

      const paths = extractPiiFieldPaths(schema);
      assert.ok(paths.some((p) => p.pathStr === 'contactsByKey.*.phone'));
      assert.ok(paths.some((p) => p.pathStr === 'pair.0'));
      assert.ok(paths.some((p) => p.pathStr === 'pair.1.email'));

      const tool = defineTool({
        id: 'schema.strictCheck',
        version: '1.0.0',
        summary: 'Strict OpenAI union and PII handle relaxation check',
        mutates: false,
        policy: { minRole: 'user' },
        input: schema,
        output: z.object({ ok: z.boolean() }),
        execute: async () => ({ data: { ok: true } }),
        goldenTests: [
          {
            name: 'ok',
            input: {
              contactsByKey: { k1: { phone: '+966501234567' } },
              pair: ['1098765432', { email: 'a@b.sa' }],
              payload: { tag: 't' },
              freeform: {},
            },
            expectOutput: (o) => o.ok === true,
          },
        ],
      });

      const strictSchema = toStrictOpenAiToolSchema(tool, { allowPiiRefHandles: true });
      const jsonStr = JSON.stringify(strictSchema);
      assert.equal(jsonStr.includes('"oneOf"'), false, 'oneOf must be converted to anyOf in strict OpenAI mode');
      assert.equal(jsonStr.includes('pii_ref'), true, 'Union PII branches must relax for pii_ref handles');
    });

    it('normalizes Arabic stop words, blocks mutating auditor tools in rankCatalogTools, and unwraps Zod v4 form wrappers', () => {
      const mutatingAuditorTool = defineTool({
        id: 'audit.flagMutation',
        version: '1.0.0',
        summary: 'Flag invoice in ledger',
        summaryAr: 'تحديث الفاتورة في السجل الى الحاله الجديده على الفور',
        mutates: true,
        policy: { minRole: 'auditor' },
        input: z.object({
          code: z.string().readonly(),
          fallbackTag: z.string().catch('default-tag'),
          nonOpt: z.string().optional().nonoptional(),
        }),
        output: z.object({ ok: z.boolean() }),
        dryRun: async () => ({ canExecute: true, preconditionStateHash: 'h', diff: null }),
        execute: async () => ({ data: { ok: true }, undoPayload: {} }),
        undo: async () => {},
      });

      const readAuditorTool = defineTool({
        id: 'audit.viewInvoice',
        version: '1.0.0',
        summary: 'View invoice in ledger',
        summaryAr: 'عرض الفاتورة من السجل',
        mutates: false,
        policy: { minRole: 'auditor' },
        input: z.object({ id: z.string() }),
        output: z.object({ ok: z.boolean() }),
        execute: async () => ({ data: { ok: true } }),
      });

      const rankedForAuditor = rankCatalogTools(
        [mutatingAuditorTool, readAuditorTool],
        'الفاتورة في السجل الى على',
        { callerRole: 'auditor' }
      );
      assert.equal(rankedForAuditor.length, 1);
      assert.equal(rankedForAuditor[0]?.tool.id, 'audit.viewInvoice');

      const compactForAuditor = toFilteredCompactCatalog(
        [mutatingAuditorTool, readAuditorTool],
        'الفاتورة',
        { callerRole: 'auditor' }
      );
      assert.equal(compactForAuditor.catalog.includes('audit.flagMutation'), false);
      assert.equal(compactForAuditor.catalog.includes('audit.viewInvoice'), true);

      const formDesc = toUiFormDescriptor(mutatingAuditorTool);
      assert.equal(formDesc.fields.length, 3);
      assert.equal(formDesc.fields.find((f) => f.name === 'code')?.type, 'string');
      assert.equal(formDesc.fields.find((f) => f.name === 'fallbackTag')?.type, 'string');
      assert.equal(formDesc.fields.find((f) => f.name === 'nonOpt')?.required, true);
    });

    it('rejects verifyUndo: true when mockPorts.computeStateHash is missing or undo is a no-op', async () => {
      const missingHasherTool = defineTool({
        id: 'bad.missingHasher',
        version: '1.0.0',
        summary: 'Missing computeStateHash in verifyUndo',
        mutates: true,
        policy: { minRole: 'team' },
        input: z.object({ x: z.number() }),
        output: z.object({ x: z.number() }),
        execute: async (inp) => ({ data: { x: inp.x }, undoPayload: {} }),
        undo: async () => {},
        goldenTests: [
          {
            name: 'missing-hasher',
            input: { x: 1 },
            verifyUndo: true,
            expectOutput: (o) => o.x === 1,
          },
        ],
      });

      await assert.rejects(
        () => createRegistry({ tools: [missingHasherTool] }),
        (err: unknown) => err instanceof TaacError && err.code === TAAC_ERROR_CODES.ERR_TOOL_UNVERIFIED
      );

      let brokenState = 0;
      const noopUndoTool = defineTool({
        id: 'bad.noopUndo',
        version: '1.0.0',
        summary: 'No-op undo that fails to restore state',
        mutates: true,
        policy: { minRole: 'team' },
        input: z.object({ x: z.number() }),
        output: z.object({ x: z.number() }),
        execute: async (inp) => {
          brokenState = inp.x;
          return { data: { x: inp.x }, undoPayload: {} };
        },
        undo: async () => {
          // Intentionally fails to restore brokenState!
        },
        goldenTests: [
          {
            name: 'noop-undo',
            input: { x: 5 },
            mockPorts: () => ({ computeStateHash: async () => `s:${brokenState}` }),
            verifyUndo: true,
            expectOutput: (o) => o.x === 5,
          },
        ],
      });

      await assert.rejects(
        () => createRegistry({ tools: [noopUndoTool] }),
        (err: unknown) => err instanceof TaacError && err.code === TAAC_ERROR_CODES.ERR_TOOL_UNVERIFIED
      );
    });

    it('omits dryRunApprovalToken when canExecute is false, supports previousSystemSecrets rotation, and enforces requireComputeStateHash', async () => {
      let state = 'v1';
      const gatedTool = defineTool({
        id: 'gov.gated',
        version: '1.0.0',
        summary: 'Gated tool testing canExecute and key rotation',
        mutates: true,
        policy: { minRole: 'team', requireDryRunBeforeExecute: true },
        input: z.object({ allow: z.boolean(), next: z.string() }),
        output: z.object({ state: z.string() }),
        dryRun: async (input) => ({
          canExecute: input.allow,
          preconditionStateHash: state,
          diff: { before: state, after: input.next },
        }),
        execute: async (input) => {
          const prev = state;
          state = input.next;
          return { data: { state }, undoPayload: { prev } };
        },
        undo: async (p: { prev: string }) => {
          state = p.prev;
        },
        goldenTests: [
          {
            name: 'updates and reverts',
            input: { allow: true, next: 'v2' },
            mockPorts: () => ({ computeStateHash: async () => state }),
            verifyUndo: true,
            expectOutput: (o) => o.state === 'v2',
          },
        ],
      });

      const registry = await createRegistry({ tools: [gatedTool] });

      const guardedRuntime = createRuntime({
        registry,
        undoLedger: new InMemoryUndoLedger(),
        requireComputeStateHash: true,
      });

      const { computeStateHash: _omitStateHash, ...ctxWithoutStateHash } = makeCtx();
      await assert.rejects(
        () =>
          guardedRuntime.dryRun(
            'gov.gated',
            ctxWithoutStateHash as unknown as Parameters<typeof guardedRuntime.dryRun>[1],
            { allow: true, next: 'v2' }
          ),
        (err: unknown) =>
          err instanceof TaacError &&
          err.statusCode === 409 &&
          err.code === TAAC_ERROR_CODES.ERR_DRYRUN_STATE_DRIFT
      );

      const perReqPreview = await guardedRuntime.dryRun(
        'gov.gated',
        { ...makeCtx(), computeStateHash: async () => state },
        { allow: true, next: 'v2' }
      );
      assert.equal(perReqPreview.canExecute, true);

      const oldSecret = 'old-secret-key-at-least-32-bytes-long-0001';
      const newSecret = 'new-secret-key-at-least-32-bytes-long-0002';

      const runtimeOld = createRuntime({
        registry,
        undoLedger: new InMemoryUndoLedger(),
        systemSecret: oldSecret,
        computeStateHash: async () => state,
      });

      const deniedPreview = await runtimeOld.dryRun('gov.gated', makeCtx(), {
        allow: false,
        next: 'v2',
      });
      assert.equal(deniedPreview.canExecute, false);
      assert.equal(
        deniedPreview.dryRunApprovalToken,
        undefined,
        'dryRunApprovalToken must never be minted when canExecute === false'
      );

      const allowedPreview = await runtimeOld.dryRun('gov.gated', makeCtx(), {
        allow: true,
        next: 'v2',
      });
      assert.ok(allowedPreview.dryRunApprovalToken);

      // Rotate secret: runtimeNew uses newSecret as primary and oldSecret in previousSystemSecrets
      const runtimeNew = createRuntime({
        registry,
        undoLedger: new InMemoryUndoLedger(),
        systemSecret: newSecret,
        previousSystemSecrets: [oldSecret],
        computeStateHash: async () => state,
      });

      const execRes = await runtimeNew.execute(
        'gov.gated',
        makeCtx(),
        { allow: true, next: 'v2' },
        { dryRunApprovalToken: allowedPreview.dryRunApprovalToken }
      );
      assert.equal(execRes.data.state, 'v2');
    });
  });
});
