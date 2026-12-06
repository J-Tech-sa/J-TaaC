// SPDX-License-Identifier: Apache-2.0
/**
 * Dedicated Phase 13 Wave 3 Stage 3.2 Core Reliability & PDPL Regression Suite
 * Covers all 13 Stage 3.2 IDs:
 * JTAC-08, 10, 11, 14, 15, 18, 33, 37, 41, 42, 47, 52, 54
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import {
  z,
  defineTool,
  pii,
  createRegistry,
  createRuntime,
  executeTool,
  dryRunTool,
  undoTool,
  checkRbac,
  authorizeAdapterUndo,
  InMemoryUndoLedger,
  DEFAULT_IN_MEMORY_LEDGER_MAX_RECORDS,
  PiiSessionVault,
  createInMemoryPiiVaultStore,
  detokenizeInbound,
  scrubForLedger,
  projectOutboundForRecipient,
  restoreTokensInRam,
  extractPiiFieldPaths,
  computeDryRunFieldChanges,
  toToolJsonSchema,
  toStrictOpenAiToolSchema,
  createDryRunApprovalToken,
  verifyDryRunApprovalToken,
  WebCryptoProvider,
  TaacError,
  TAAC_ERROR_CODES,
  markAuthoritativeComputeStateHash,
  hasAuthoritativeComputeStateHash,
  AUTHORITATIVE_COMPUTE_STATE_HASH_SYMBOL,
  type Role,
  type TelemetryPort,
  type ToolContext,
  type ToolDefinition,
  type UndoLedger,
  type UndoRecord,
} from '../src/index.ts';
import { SqliteWalUndoLedger } from '../src/node/index.ts';

const TEST_SECRET = 'phase3-2-core-reliability-secret-0123456789';

function makeCtx(overrides: Partial<ToolContext> = {}): ToolContext {
  return {
    tenantId: 'tenant-alpha',
    callerId: 'caller-01',
    callerRole: 'team',
    idempotencyKey: `idem-${Math.random().toString(36).slice(2)}`,
    ports: {},
    computeStateHash: async () => 'state-v1',
    nowIso: () => '2026-11-21T12:00:00.000Z',
    nowMs: () => 1795262400000,
    ...overrides,
  };
}

describe('Phase 13 Wave 3 Stage 3.2 — Core Runtime, PDPL & Saga Hardening', () => {
  it('JTAC-08: blocks empty tenantId on undo/adapter, enforces single-use JTI without burning on rejected pre-checks, and supports per-request computeStateHash', async () => {
    let value = 0;
    const tool = defineTool({
      id: 'sec.jtac08.op',
      version: '1.0.0',
      summary: 'Test JTAC-08 invariants',
      mutates: true,
      policy: { minRole: 'team', requireDryRunBeforeExecute: true },
      input: z.object({ delta: z.number().int().positive() }),
      output: z.object({ value: z.number() }),
      dryRun: async (inp, ctx) => ({
        canExecute: true,
        preconditionStateHash: await ctx.computeStateHash(inp),
        diff: { before: value, after: value + inp.delta },
      }),
      execute: async (inp) => {
        const prev = value;
        value += inp.delta;
        return { data: { value }, undoPayload: { prev } };
      },
      undo: async (p: { prev: number }) => {
        value = p.prev;
      },
      goldenTests: [
        { name: 'ok', input: { delta: 1 }, expectOutput: (o) => o.value >= 1 },
      ],
    });

    const registry = await createRegistry([tool]);
    value = 0;
    const ledger = new InMemoryUndoLedger();
    const runtime = createRuntime({
      registry,
      undoLedger: ledger,
      systemSecret: TEST_SECRET,
      requireComputeStateHash: true,
    });

    const preview = await runtime.dryRun(
      'sec.jtac08.op',
      makeCtx({ computeStateHash: async () => `v:${value}` }),
      { delta: 5 }
    );
    const token = preview.dryRunApprovalToken!;
    assert.ok(token);

    // Rejected pre-check (input mismatch) must NOT consume single-use JTI
    await assert.rejects(
      () =>
        runtime.execute(
          'sec.jtac08.op',
          makeCtx({
            dryRunApprovalToken: token,
            computeStateHash: async () => `v:${value}`,
          }),
          { delta: 99 }
        ),
      (err: unknown) => err instanceof TaacError && err.code === TAAC_ERROR_CODES.ERR_DRYRUN_INPUT_MISMATCH
    );

    // Original valid input still succeeds because JTI was not burnt on failed pre-check
    const exec1 = await runtime.execute(
      'sec.jtac08.op',
      makeCtx({
        dryRunApprovalToken: token,
        computeStateHash: async () => `v:${value}`,
      }),
      { delta: 5 }
    );
    assert.equal(exec1.data.value, 5);

    // Reset state hash back so only JTI replay causes rejection on second attempt
    const replayCtx = makeCtx({
      dryRunApprovalToken: token,
      computeStateHash: async () => 'v:0',
    });
    await assert.rejects(
      () => runtime.execute('sec.jtac08.op', replayCtx, { delta: 5 }),
      (err: unknown) => err instanceof TaacError && err.code === TAAC_ERROR_CODES.ERR_DRYRUN_TOKEN_INVALID
    );

    // Empty tenantId must fail closed in undoTool and authorizeAdapterUndo
    await assert.rejects(
      () =>
        undoTool(exec1.undoToken!, {
          undoLedger: ledger,
          tools: [tool],
          context: makeCtx({ tenantId: '' }),
        }),
      (err: unknown) => err instanceof TaacError && err.code === TAAC_ERROR_CODES.ERR_FORBIDDEN
    );
    await assert.rejects(
      () => authorizeAdapterUndo(runtime, exec1.undoToken!, makeCtx({ tenantId: '' }) as any),
      (err: unknown) => err instanceof TaacError && err.code === TAAC_ERROR_CODES.ERR_FORBIDDEN
    );

    // Missing computeStateHash fails closed when requireComputeStateHash: true
    const { computeStateHash: _omit, ...ctxNoHash } = makeCtx();
    await assert.rejects(
      () => runtime.dryRun('sec.jtac08.op', ctxNoHash as any, { delta: 1 }),
      (err: unknown) => err instanceof TaacError && err.code === TAAC_ERROR_CODES.ERR_DRYRUN_STATE_DRIFT
    );

    // Explicit irreversible denial must NOT burn single-use JTI before supervisor confirms
    let irrevRuns = 0;
    const irrevTool = defineTool({
      id: 'sec.jtac08.irrev',
      version: '1.0.0',
      summary: 'Irreversible confirmation pre-check',
      mutates: true,
      policy: {
        minRole: 'team',
        requireDryRunBeforeExecute: true,
        irreversibleReason: 'External audit dispatch cannot be undone',
      },
      input: z.object({ msg: z.string() }),
      output: z.object({ sent: z.boolean() }),
      execute: async () => {
        irrevRuns += 1;
        return { data: { sent: true } };
      },
      goldenTests: [
        { name: 'ok', input: { msg: 'hi' }, expectOutput: (o) => o.sent === true },
      ],
    });
    const irrevReg = await createRegistry([irrevTool]);
    irrevRuns = 0;
    const irrevRt = createRuntime({
      registry: irrevReg,
      undoLedger: new InMemoryUndoLedger(),
      systemSecret: TEST_SECRET,
    });
    const irrevPreview = await irrevRt.dryRun('sec.jtac08.irrev', makeCtx(), { msg: 'go' });
    await assert.rejects(
      () =>
        irrevRt.execute(
          'sec.jtac08.irrev',
          makeCtx({
            dryRunApprovalToken: irrevPreview.dryRunApprovalToken,
            irreversibleConfirmed: false,
          }),
          { msg: 'go' }
        ),
      (err: unknown) => err instanceof TaacError && err.code === TAAC_ERROR_CODES.ERR_FORBIDDEN
    );
    const irrevExec = await irrevRt.execute(
      'sec.jtac08.irrev',
      makeCtx({
        dryRunApprovalToken: irrevPreview.dryRunApprovalToken,
        irreversibleConfirmed: true,
      }),
      { msg: 'go' }
    );
    assert.equal(irrevExec.data.sent, true);
    assert.equal(irrevRuns, 1);
  });

  it('JTAC-10: enforces strict tenant isolation across detokenize, tokenize, hydrateTokensFromValue, and fresh human outputs', async () => {
    const store = createInMemoryPiiVaultStore();
    const vaultA = new PiiSessionVault('tenant-isolation-secret-32-bytes-01', {
      store,
      maxEntries: 5,
    });
    const rawNid = '1098765432';
    const rawIban = 'SA4420000001234567891234';

    // Unscoped tokenize followed by tenant-scoped tokenize must NOT hijack/mutate unscoped entry
    const unscopedHandle = vaultA.tokenize(rawNid, 'national_id');
    const tenantBHandle = vaultA.tokenize(rawNid, 'national_id', 'tenant-B');
    const tenantAHandle = vaultA.tokenize(rawIban, 'saudi_iban', 'tenant-A');
    assert.notEqual(unscopedHandle, tenantBHandle);
    assert.equal(vaultA.detokenize(unscopedHandle), rawNid);

    // detokenize(tenantHandle, undefined) must fail closed
    assert.equal(vaultA.detokenize(tenantAHandle, undefined), undefined);
    assert.throws(
      () => vaultA.detokenize(tenantAHandle, { strict: true }),
      (err: unknown) => err instanceof TaacError && err.code === TAAC_ERROR_CODES.ERR_UNKNOWN_PII_REF
    );
    await vaultA.flush();

    // Cold vault hydrates only authorized tenant entries
    const vaultCold = new PiiSessionVault('tenant-isolation-secret-32-bytes-01', { store });
    await vaultCold.hydrateTokensFromValue({ val: tenantAHandle }, undefined);
    assert.equal(vaultCold.detokenize(tenantAHandle, 'tenant-A'), undefined);
    await vaultCold.hydrateTokensFromValue({ val: tenantAHandle }, 'tenant-A');
    assert.equal(vaultCold.detokenize(tenantAHandle, 'tenant-A'), rawIban);

    // Fresh human output hydrates pre-tokenized store handle so masked UI shows partial chars instead of fallback
    const seededHandle = vaultA.tokenize('1077788899', 'national_id', 'tenant-A');
    await vaultA.flush();

    const workerVault = new PiiSessionVault('tenant-isolation-secret-32-bytes-01', { store });
    const echoTool = defineTool({
      id: 'pdpl.hydrateOutput',
      version: '1.0.0',
      summary: 'Returns pre-tokenized store handle',
      mutates: false,
      policy: { minRole: 'user' },
      input: z.object({}),
      output: z.object({ nid: pii(z.string(), { category: 'national_id' }) }),
      execute: async () => ({ data: { nid: seededHandle } }),
      goldenTests: [
        { name: 'ok', input: {}, expectOutput: (o) => typeof o.nid === 'string' },
      ],
    });
    const rt = createRuntime({
      registry: await createRegistry([echoTool]),
      piiVault: workerVault,
    });
    const receipt = await rt.execute(
      'pdpl.hydrateOutput',
      makeCtx({ tenantId: 'tenant-A', recipient: 'human' }),
      {}
    );
    assert.equal(receipt.data.nid, '1******899');
  });

  it('JTAC-11: guards cycles, preserves Map/Set/Date, ignores non-16-hex strings, and supports scrubUnannotatedOutputs', async () => {
    const vault = new PiiSessionVault('cycle-and-builtins-secret-32bytes');
    const schema = z.object({ nid: pii(z.string(), { category: 'national_id' }) });

    const cyc: Record<string, unknown> = { nid: '1012345678', shortRef: 'pii_ref:abc' };
    cyc.self = cyc;
    const scrubbedCyc = scrubForLedger(cyc, vault, schema, 't1') as Record<string, unknown>;
    assert.equal(scrubbedCyc.self, '[Circular]');
    assert.equal(scrubbedCyc.shortRef, 'pii_ref:abc');
    assert.match(String(scrubbedCyc.nid), /^pii_ref:[0-9a-f]{16}$/);

    // Non-plain objects preserved across detokenize/scrub/project/restore
    const when = new Date('2026-11-21T00:00:00.000Z');
    const m = new Map([['k', 'v']]);
    const s = new Set([1, 2]);
    const rich = { when, m, s, handle: 'pii_ref:nothex' };
    const afterScrub = scrubForLedger(rich, vault, undefined, 't1') as typeof rich;
    assert.ok(afterScrub.when instanceof Date);
    assert.ok(afterScrub.m instanceof Map);
    assert.ok(afterScrub.s instanceof Set);
    assert.equal(afterScrub.handle, 'pii_ref:nothex');
    const afterProj = projectOutboundForRecipient(afterScrub, vault, 'human', undefined, 't1') as typeof rich;
    assert.ok(afterProj.when instanceof Date);
    assert.ok(afterProj.m instanceof Map);
    const afterDetok = detokenizeInbound(afterScrub, vault, undefined, 't1') as typeof rich;
    assert.ok(afterDetok.s instanceof Set);
    const afterRest = restoreTokensInRam(afterScrub, vault, 't1') as typeof rich;
    assert.ok(afterRest.when instanceof Date);

    // Circular diff in review helper doesn't stack-overflow
    const diffCyclic: Record<string, unknown> = { ok: 1 };
    diffCyclic.self = diffCyclic;
    const diffChanges = computeDryRunFieldChanges({ diff: { before: diffCyclic, after: { ok: 2 } } });
    assert.ok(Array.isArray(diffChanges));

    // scrubUnannotatedOutputs scrubs unannotated string outputs when enabled
    const unannotatedTool = defineTool({
      id: 'pdpl.unannotatedOut',
      version: '1.0.0',
      summary: 'Unannotated string output',
      mutates: false,
      policy: { minRole: 'user' },
      input: z.object({}),
      output: z.object({ note: z.string() }),
      execute: async () => ({
        data: { note: 'Customer ID 1098765432 / SA4420000001234567891234' },
      }),
      goldenTests: [
        { name: 'ok', input: {}, expectOutput: (o) => typeof o.note === 'string' },
      ],
    });
    const reg = await createRegistry([unannotatedTool]);
    const rtScrub = createRuntime({
      registry: reg,
      piiVault: vault,
      scrubUnannotatedOutputs: true,
    });
    const res = await rtScrub.execute('pdpl.unannotatedOut', makeCtx({ recipient: 'ai' }), {});
    assert.equal(res.data.note.includes('1098765432'), false);
    assert.equal(res.data.note.includes('SA4420000001234567891234'), false);
  });

  it('JTAC-14: exposes uncompensatedUndoTokens, allows idempotent group undo retry, extends child expiry, and protects active group children from LRU eviction', async () => {
    let failStep1Undo = false;
    const log: string[] = [];

    const step1 = defineTool({
      id: 'saga.step1',
      version: '1.0.0',
      summary: 'First step',
      mutates: true,
      policy: { minRole: 'team' },
      input: z.object({ v: z.string() }),
      output: z.object({ ok: z.boolean() }),
      execute: async (inp) => {
        log.push(`exec1:${inp.v}`);
        return { data: { ok: true }, undoPayload: { v: inp.v } };
      },
      undo: async (p: { v: string }) => {
        if (failStep1Undo) {
          throw new Error('step1 down');
        }
        log.push(`undo1:${p.v}`);
      },
      goldenTests: [
        { name: 'ok', input: { v: 'g' }, expectOutput: (o) => o.ok === true },
      ],
    });
    const step2 = defineTool({
      id: 'saga.step2',
      version: '1.0.0',
      summary: 'Second step',
      mutates: true,
      policy: { minRole: 'team' },
      input: z.object({ v: z.string() }),
      output: z.object({ ok: z.boolean() }),
      execute: async (inp) => {
        log.push(`exec2:${inp.v}`);
        return { data: { ok: true }, undoPayload: { v: inp.v } };
      },
      undo: async (p: { v: string }) => {
        log.push(`undo2:${p.v}`);
      },
      goldenTests: [
        { name: 'ok', input: { v: 'g' }, expectOutput: (o) => o.ok === true },
      ],
    });

    // Small maxRecords + group child protection test
    const ledger = new InMemoryUndoLedger({ maxRecords: 4 });
    const reg = await createRegistry([step1, step2]);
    log.length = 0;
    failStep1Undo = true;
    const rt = createRuntime({
      registry: reg,
      undoLedger: ledger,
      systemSecret: TEST_SECRET,
    });

    const baseNow = 1_800_000_000_000;
    const committed = await rt.withTransaction(
      makeCtx({ nowMs: () => baseNow }),
      async (tx) => {
        await tx.execute('saga.step1', { v: 'a' }, { ttlMs: 1_000 });
        await ledger.recordUndo({
          undoToken: 'noise_interleaved',
          tenantId: 'tenant-alpha',
          callerId: 'caller-01',
          toolId: 'noise.tool',
          executionId: 'noise_interleaved',
          createdAtMs: baseNow + 1,
          status: 'ACTIVE',
          undoData: {},
          receiptData: {},
        });
        await tx.execute('saga.step2', { v: 'b' }, { ttlMs: 1_000 });
        return 'done';
      },
      { ttlMs: 60_000 }
    );
    const groupTok = committed.groupUndoToken!;
    assert.ok(groupTok);

    // Child expiresAtMs should have been extended to parent's >= baseNow + 60_000
    const child1Tok = committed.steps[0]!.undoToken!;
    const child2Tok = committed.steps[1]!.undoToken!;
    const child1Rec = await ledger.getUndoRecord(child1Tok);
    assert.ok((child1Rec?.expiresAtMs ?? 0) >= baseNow + 60_000);

    // Overflow maxRecords: 4 -> unprotected `noise_interleaved` must be evicted while older protected `child1`, `child2`, and `groupTok` survive!
    await ledger.recordUndo({
      undoToken: 'noise_overflow',
      tenantId: 'tenant-alpha',
      callerId: 'caller-01',
      toolId: 'noise.tool',
      executionId: 'noise_overflow',
      createdAtMs: baseNow + 2,
      status: 'ACTIVE',
      undoData: {},
      receiptData: {},
    });
    assert.equal(await ledger.getUndoRecord('noise_interleaved'), null, 'Unprotected interleaved record must be evicted');
    assert.ok(await ledger.getUndoRecord(child1Tok), 'Protected older child 1 must survive eviction');
    assert.ok(await ledger.getUndoRecord(child2Tok), 'Protected child 2 must survive eviction');
    assert.ok(await ledger.getUndoRecord(groupTok), 'Active group record must survive');

    // First group undo fails on step1 (step2 succeeds) -> uncompensatedUndoTokens reported & recoverable
    await assert.rejects(
      () => rt.undo(groupTok, { nowMs: baseNow + 2_000 }),
      (err: unknown) => {
        assert.ok(err instanceof TaacError);
        assert.equal(err.code, TAAC_ERROR_CODES.ERR_COMPENSATION_FAILED);
        const details = err.details as { uncompensatedUndoTokens?: string[]; compensatedUndoTokens?: string[] };
        assert.deepEqual(details.compensatedUndoTokens, [child2Tok]);
        assert.deepEqual(details.uncompensatedUndoTokens, [child1Tok]);
        return true;
      }
    );

    // Fix transient outage & retry the EXACT SAME groupUndoToken -> step2 skipped, step1 compensated once!
    failStep1Undo = false;
    await rt.undo(groupTok, { nowMs: baseNow + 3_000 });
    assert.deepEqual(log, ['exec1:a', 'exec2:b', 'undo2:b', 'undo1:a']);
    assert.equal((await ledger.getUndoRecord(groupTok))?.status, 'UNDONE');
  });

  it('JTAC-15: isolates inFlight maps per Runtime and calls distributed acquire/release idempotency locks', async () => {
    const releaseA: Array<() => void> = [];
    let gateActive = false;
    let runsA = 0;
    let runsB = 0;

    const toolA = defineTool({
      id: 'flight.shared',
      version: '1.0.0',
      summary: 'Flight test A',
      mutates: true,
      policy: { minRole: 'team' },
      input: z.object({}),
      output: z.object({ from: z.string() }),
      execute: async () => {
        runsA += 1;
        if (gateActive) {
          await new Promise<void>((res) => releaseA.push(res));
        }
        return { data: { from: 'A' }, undoPayload: {} };
      },
      undo: async () => {},
      goldenTests: [
        { name: 'ok', input: {}, expectOutput: (o) => o.from === 'A' },
      ],
    });
    const toolB = defineTool({
      id: 'flight.shared',
      version: '1.0.0',
      summary: 'Flight test B',
      mutates: true,
      policy: { minRole: 'team' },
      input: z.object({}),
      output: z.object({ from: z.string() }),
      execute: async () => {
        runsB += 1;
        return { data: { from: 'B' }, undoPayload: {} };
      },
      undo: async () => {},
      goldenTests: [
        { name: 'ok', input: {}, expectOutput: (o) => o.from === 'B' },
      ],
    });

    const acquired: string[] = [];
    const released: string[] = [];
    const baseLedgerA = new InMemoryUndoLedger();
    const lockLedgerA: UndoLedger = {
      recordUndo: (r) => baseLedgerA.recordUndo(r),
      getUndoRecord: (t) => baseLedgerA.getUndoRecord(t),
      markUndone: (t, ms) => baseLedgerA.markUndone(t, ms),
      markCompensationFailed: (t, reason) => baseLedgerA.markCompensationFailed(t, reason),
      findByIdempotencyKey: (tid, toolId, key) => baseLedgerA.findByIdempotencyKey(tid, toolId, key),
      expireOldRecords: (n) => baseLedgerA.expireOldRecords(n),
      purgeExpired: (n) => baseLedgerA.purgeExpired(n),
      acquireIdempotencyLock: async (k) => {
        acquired.push(k);
        return `tok:${k}`;
      },
      releaseIdempotencyLock: async (k, tok) => {
        released.push(`${k}:${tok}`);
      },
    };

    const rtA = createRuntime({ registry: await createRegistry([toolA]), undoLedger: lockLedgerA });
    const rtB = createRuntime({ registry: await createRegistry([toolB]), undoLedger: new InMemoryUndoLedger() });
    runsA = 0;
    runsB = 0;
    gateActive = true;

    const pA = rtA.execute('flight.shared', makeCtx({ idempotencyKey: 'shared-k' }), {});
    // Runtime B with SAME idempotencyKey completes independently while Runtime A is still in-flight
    const resB = await rtB.execute('flight.shared', makeCtx({ idempotencyKey: 'shared-k' }), {});
    assert.equal(resB.data.from, 'B');
    assert.equal(runsA, 1);
    assert.equal(runsB, 1);

    releaseA[0]?.();
    const resA = await pA;
    assert.equal(resA.data.from, 'A');
    assert.equal(acquired.length, 1);
    assert.equal(released.length, 1);
  });

  it('JTAC-18: enforces reversibility on direct executeTool/dryRunTool after RBAC, handles undefined root output, and isolates goldenTest ports', async () => {
    const undeclaredMutating: ToolDefinition = {
      id: 'direct.missingUndo',
      version: '1.0.0',
      summary: 'Mutating without undo or irreversibleReason',
      mutates: true,
      policy: { minRole: 'team' },
      input: z.object({}),
      output: z.object({ ok: z.boolean() }),
      execute: async () => ({ data: { ok: true } }),
    };

    // RBAC auditor check happens before reversibility check
    await assert.rejects(
      () => executeTool(undeclaredMutating, makeCtx({ callerRole: 'auditor' }), {}),
      (err: unknown) => err instanceof TaacError && err.code === TAAC_ERROR_CODES.ERR_FORBIDDEN
    );
    await assert.rejects(
      () => executeTool(undeclaredMutating, makeCtx({ callerRole: 'team' }), {}),
      (err: unknown) => err instanceof TaacError && err.code === TAAC_ERROR_CODES.ERR_REVERSIBILITY_UNDECLARED
    );
    await assert.rejects(
      () => dryRunTool(undeclaredMutating, makeCtx({ callerRole: 'team' }), {}),
      (err: unknown) => err instanceof TaacError && err.code === TAAC_ERROR_CODES.ERR_REVERSIBILITY_UNDECLARED
    );

    // Compatibility guard: `reversibility: 'needs_undo_handler'` allows dryRun and fails execute with ERR_NEEDS_UNDO_HANDLER; undefined root output works cleanly
    const compatTool = defineTool({
      id: 'compat.needsUndo',
      version: '1.0.0',
      summary: 'v0.3 compatible declaration',
      mutates: true,
      reversibility: 'needs_undo_handler',
      policy: { minRole: 'team' },
      input: z.object({}),
      output: z.undefined(),
      execute: async () => ({ data: undefined }),
    });
    const compatDry = await dryRunTool(compatTool, makeCtx({ callerRole: 'team' }), {});
    assert.equal(compatDry.canExecute, false);
    assert.equal(compatDry.reversibility, 'needs_undo_handler');
    await assert.rejects(
      () => executeTool(compatTool, makeCtx({ callerRole: 'team' }), {}),
      (err: unknown) => err instanceof TaacError && err.code === TAAC_ERROR_CODES.ERR_NEEDS_UNDO_HANDLER
    );

    const undefOutputTool = defineTool({
      id: 'read.undefinedRoot',
      version: '1.0.0',
      summary: 'Read tool returning undefined root',
      mutates: false,
      policy: { minRole: 'user' },
      input: z.object({}),
      output: z.undefined(),
      execute: async () => ({ data: undefined }),
    });
    const undefReceipt = await executeTool(undefOutputTool, makeCtx(), {});
    assert.equal(undefReceipt.data, undefined);

    // goldenTests must NOT fall back to live `tool.ports` when `mockPorts` is omitted
    let touchedLivePort = false;
    await assert.rejects(
      () =>
        createRegistry([
          defineTool({
            id: 'ports.isolated',
            version: '1.0.0',
            summary: 'Requires mockPorts isolation',
            mutates: false,
            policy: { minRole: 'user' },
            ports: {
              liveDb: () => {
                touchedLivePort = true;
              },
            },
            input: z.object({}),
            output: z.object({ ok: z.boolean() }),
            execute: async (_inp, ctx) => {
              (ctx.ports as { liveDb?: () => void }).liveDb?.();
              return { data: { ok: true } };
            },
            goldenTests: [
              {
                name: 'expects isolated ports',
                input: {},
                expectOutput: () => {
                  assert.equal(touchedLivePort, false);
                  return false;
                },
              },
            ],
          }),
        ]),
      /Golden test/
    );
    assert.equal(touchedLivePort, false);
  });

  it('JTAC-33 & JTAC-37: accepts explicit undefined options, enforces eviction/proto/hmac/rbac invariants & ERR_LEDGER_CORRUPT', async () => {
    assert.equal(DEFAULT_IN_MEMORY_LEDGER_MAX_RECORDS, 10_000);
    assert.equal(TAAC_ERROR_CODES.ERR_LEDGER_CORRUPT, 'ERR_LEDGER_CORRUPT');

    // Explicit undefined options runtime smoke
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'taac-p32-'));
    const dbPath = path.join(tmpDir, 'ledger.db');
    const sqlite = new SqliteWalUndoLedger({ dbPath, maxRecords: undefined, busyTimeoutMs: undefined });
    try {
      const schemaTool = defineTool({
        id: 'opt.smoke',
        version: '1.0.0',
        summary: 'Explicit undefined option check',
        mutates: false,
        policy: { minRole: 'user' },
        input: z.object({ nid: pii(z.string(), { category: 'national_id', redaction: undefined }) }),
        output: z.object({ ok: z.boolean() }),
        execute: async () => ({ data: { ok: true } }),
        goldenTests: [
          { name: 'ok', input: { nid: '1012345678' }, expectOutput: (o) => o.ok === true },
        ],
      });
      const reg = await createRegistry([schemaTool]);
      const rt = createRuntime({
        registry: reg,
        undoLedger: undefined,
        piiVault: undefined,
        systemSecret: undefined,
        previousSystemSecrets: undefined,
        crypto: undefined,
        recipient: undefined,
        ports: undefined,
        computeStateHash: undefined,
        requireComputeStateHash: undefined,
        singleUseApprovalTokens: undefined,
        scrubUnannotatedOutputs: undefined,
        telemetry: undefined,
        verifyStepUp: undefined,
      });
      assert.ok(toToolJsonSchema(schemaTool, { allowPiiRefHandles: undefined, strictOpenAiTools: undefined }));
      assert.ok(rt);

      // SQLite purgeExpired under BEGIN IMMEDIATE
      const now = 1_800_000_000_000;
      await sqlite.recordUndo({
        undoToken: 'exp_1',
        tenantId: 't',
        callerId: 'c',
        toolId: 'x',
        executionId: 'e1',
        createdAtMs: now - 10_000,
        expiresAtMs: now - 1,
        status: 'ACTIVE',
        undoData: {},
        receiptData: {},
      });
      const purged = await sqlite.purgeExpired(now);
      assert.ok(purged >= 0);

      // InMemoryUndoLedger eviction priority: EXPIRED/UNDONE first, ACTIVE next, preserve COMPENSATION_FAILED
      const smallMem = new InMemoryUndoLedger({ maxRecords: 2 });
      await smallMem.recordUndo({
        undoToken: 'cf_keep',
        tenantId: 't',
        callerId: 'c',
        toolId: 'x',
        executionId: '1',
        createdAtMs: 1,
        status: 'COMPENSATION_FAILED',
        undoData: {},
        receiptData: {},
      });
      await smallMem.recordUndo({
        undoToken: 'undone_evict',
        tenantId: 't',
        callerId: 'c',
        toolId: 'x',
        executionId: '2',
        createdAtMs: 2,
        status: 'UNDONE',
        undoData: {},
        receiptData: {},
      });
      await smallMem.recordUndo({
        undoToken: 'active_new',
        tenantId: 't',
        callerId: 'c',
        toolId: 'x',
        executionId: '3',
        createdAtMs: 3,
        status: 'ACTIVE',
        undoData: {},
        receiptData: {},
      });
      assert.ok(await smallMem.getUndoRecord('cf_keep'));
      assert.equal(await smallMem.getUndoRecord('undone_evict'), null);

      // WebCryptoProvider hashed HMAC key cache avoids prefix/raw collisions on long >64B secrets
      const crypto = new WebCryptoProvider();
      const s1 = 'x'.repeat(70) + '-secret-1';
      const s2 = 'x'.repeat(70) + '-secret-2';
      const tok1 = await createDryRunApprovalToken(
        { tenantId: 't', callerId: 'c', toolId: 'a', inputHash: 'h', preconditionStateHash: 's' },
        s1,
        crypto
      );
      await assert.rejects(() =>
        verifyDryRunApprovalToken(
          tok1,
          { tenantId: 't', callerId: 'c', toolId: 'a', inputHash: 'h', preconditionStateHash: 's' },
          s2,
          crypto,
          undefined
        )
      );

      // checkRbac prefers tool.policy.minRole over legacy requiredRole & defaults mutating fallback to 'team'
      assert.throws(() =>
        checkRbac('user' as Role, { mutates: true, requiredRole: 'user', policy: { minRole: 'team' } })
      );
      assert.throws(() => checkRbac('user' as Role, { mutates: true }));
      assert.doesNotThrow(() => checkRbac('team' as Role, { mutates: true }));

      // strictOpenAi schema compiler strips prototype keys safely
      const safeStrict = toStrictOpenAiToolSchema(schemaTool);
      assert.equal(Object.hasOwn(safeStrict.function.parameters.properties as object, '__proto__'), false);
    } finally {
      await sqlite.close();
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('JTAC-41: insulates dryRun, execute, undo, and TransactionScope from throwing/rejecting TelemetryPort', async () => {
    const events: string[] = [];
    const hostileTelemetry: TelemetryPort = {
      startSpan(name) {
        events.push(`start:${name}`);
        if (name === 'taac.execute') throw new Error('sync startSpan crash');
        return {
          setAttribute() {
            return Promise.reject(new Error('async setAttribute boom'));
          },
          setStatus() {
            throw new Error('sync setStatus crash');
          },
          recordException() {
            throw new Error('sync recordException crash');
          },
          end() {
            throw new Error('sync end crash');
          },
        };
      },
      recordCounter() {
        throw new Error('sync recordCounter crash');
      },
      recordHistogram() {
        return Promise.reject(new Error('async recordHistogram boom')) as any;
      },
    };

    const tool = defineTool({
      id: 'tel.resilient',
      version: '1.0.0',
      summary: 'Tool under hostile telemetry',
      mutates: true,
      policy: { minRole: 'team' },
      input: z.object({ x: z.number() }),
      output: z.object({ x: z.number() }),
      execute: async (inp) => ({ data: { x: inp.x }, undoPayload: {} }),
      undo: async () => {},
      goldenTests: [
        { name: 'ok', input: { x: 1 }, expectOutput: (o) => o.x === 1 },
      ],
    });
    const rt = createRuntime({
      registry: await createRegistry([tool]),
      undoLedger: new InMemoryUndoLedger(),
      telemetry: hostileTelemetry,
    });

    const dry = await rt.dryRun('tel.resilient', makeCtx(), { x: 1 });
    assert.equal(dry.canExecute, true);
    const exec = await rt.execute('tel.resilient', makeCtx(), { x: 2 });
    assert.equal(exec.data.x, 2);
    await rt.undo(exec.undoToken!, { nowMs: 1795262400000 + 1_000 });

    const txCommit = await rt.withTransaction(makeCtx(), async (tx) => {
      return tx.execute('tel.resilient', { x: 3 });
    });
    assert.equal(txCommit.status, 'COMMITTED');

    const tx = rt.createTransaction(makeCtx());
    await tx.execute('tel.resilient', { x: 4 });
    await tx.rollback('manual rollback');
    assert.ok(events.includes('start:taac.transaction'));
  });

  it('JTAC-42 & JTAC-47: surfaces store.set errors in flush(), hydrates undo store BEFORE CAS, pins active tx PII handles, and throws strict restore errors', async () => {
    const store = createInMemoryPiiVaultStore();
    let failSet = false;
    let failGet = false;
    const flakyStore = {
      ...store,
      async get(h: string) {
        if (failGet) throw new Error('store.get offline');
        return store.get(h);
      },
      async set(h: string, entry: any) {
        if (failSet) throw new Error('store.set failed');
        return store.set(h, entry);
      },
    };

    const vault = new PiiSessionVault('tx-pin-flush-secret-32-bytes-01', {
      store: flakyStore,
      maxEntries: 2,
    });

    // JTAC-42: trackStoreWrite retains error across concurrent calls until flush() rejects
    failSet = true;
    vault.tokenize('1099112233', 'national_id', 'tenant-alpha');
    await assert.rejects(() => vault.flush(), /store\.set failed/);
    failSet = false;

    // JTAC-47: active TransactionScope pins handles against LRU eviction until commit/rollback
    const txVault = new PiiSessionVault('tx-pin-flush-secret-32-bytes-02', {
      maxEntries: 2,
    });
    const piiStep = defineTool({
      id: 'tx.pinStep',
      version: '1.0.0',
      summary: 'Step using PII inside tx',
      mutates: true,
      policy: { minRole: 'team' },
      input: z.object({ nid: pii(z.string(), { category: 'national_id' }) }),
      output: z.object({ nid: pii(z.string(), { category: 'national_id' }) }),
      execute: async (inp) => ({
        data: { nid: inp.nid },
        undoPayload: { nid: inp.nid },
      }),
      undo: async () => {},
      goldenTests: [
        { name: 'ok', input: { nid: '1012345678' }, expectOutput: (o) => typeof o.nid === 'string' },
      ],
    });
    const rtPin = createRuntime({
      registry: await createRegistry([piiStep]),
      undoLedger: new InMemoryUndoLedger(),
      piiVault: txVault,
    });
    const tx = rtPin.createTransaction(makeCtx({ tenantId: 'tenant-alpha' }));
    const stepReceipt = await tx.execute('tx.pinStep', { nid: '1011223344' });
    const pinnedHandle = stepReceipt.data.nid;
    // Overflow RAM with other entries while transaction is open
    txVault.tokenize('1022334455', 'national_id', 'tenant-alpha');
    txVault.tokenize('1033445566', 'national_id', 'tenant-alpha');
    txVault.tokenize('1044556677', 'national_id', 'tenant-alpha');
    assert.equal(txVault.detokenize(pinnedHandle, 'tenant-alpha'), '1011223344');
    await tx.rollback('verify unpin + undo restoration');

    // restoreTokensInRam strict throws on unknown handle
    assert.throws(
      () => restoreTokensInRam({ nid: 'pii_ref:0000000000000000' }, txVault, 'tenant-alpha', { strict: true }),
      (err: unknown) => err instanceof TaacError && err.code === TAAC_ERROR_CODES.ERR_UNKNOWN_PII_REF
    );

    // JTAC-42: undoTool hydrates store BEFORE marking UNDO_PENDING/UNDONE when store.get fails
    const ledger = new InMemoryUndoLedger();
    const sharedTool = defineTool({
      id: 'undo.preCasHydrate',
      version: '1.0.0',
      summary: 'Verify pre-CAS hydration order',
      mutates: true,
      policy: { minRole: 'team' },
      input: z.object({ nid: pii(z.string(), { category: 'national_id' }) }),
      output: z.object({ ok: z.boolean() }),
      execute: async (inp) => ({ data: { ok: true }, undoPayload: { nid: inp.nid } }),
      undo: async () => {},
      goldenTests: [
        { name: 'ok', input: { nid: '1012345678' }, expectOutput: (o) => o.ok === true },
      ],
    });
    const rtPreCas = createRuntime({
      registry: await createRegistry([sharedTool]),
      undoLedger: ledger,
      piiVault: vault,
    });
    const execRec = await rtPreCas.execute(
      'undo.preCasHydrate',
      makeCtx({ tenantId: 'tenant-alpha' }),
      { nid: '1055667788' }
    );
    vault.clear();
    // Re-seed backing store only and fail store.get during undo
    const coldVault = new PiiSessionVault('tx-pin-flush-secret-32-bytes-01', { store: flakyStore });
    failGet = true;
    await assert.rejects(
      () =>
        rtPreCas.undo(execRec.undoToken!, {
          piiVault: coldVault,
          nowMs: 1795262400000 + 1_000,
        } as any),
      /store\.get offline/
    );
    // Record must STILL be ACTIVE (not corrupted to UNDONE or COMPENSATION_FAILED before hydration succeeded)
    assert.equal((await ledger.getUndoRecord(execRec.undoToken!))?.status, 'ACTIVE');
  });

  it('JTAC-52 & JTAC-54: protects AuthoritativeComputeStateHash via non-enumerable Symbol and uses positional tuple PII indices', async () => {
    // JTAC-52
    const realCtx: Record<string, unknown> = { tenantId: 't1' };
    markAuthoritativeComputeStateHash(realCtx);
    assert.equal(hasAuthoritativeComputeStateHash(realCtx), true);
    assert.equal(
      (realCtx as Record<symbol, unknown>)[AUTHORITATIVE_COMPUTE_STATE_HASH_SYMBOL],
      true
    );
    assert.deepEqual(Object.keys(realCtx), ['tenantId']);
    assert.equal(JSON.stringify(realCtx), '{"tenantId":"t1"}');

    const spoofed = { __authoritativeComputeStateHash: true };
    assert.equal(hasAuthoritativeComputeStateHash(spoofed), false);

    // JTAC-54: Positional tuple PII paths must leave non-PII sibling tuple items unredacted
    const tupleSchema = z.object({
      pair: z.tuple([
        pii(z.string(), { category: 'national_id' }),
        z.string(),
        z.object({ iban: pii(z.string(), { category: 'saudi_iban' }) }),
      ]),
    });
    const paths = extractPiiFieldPaths(tupleSchema);
    assert.ok(paths.some((p) => p.pathStr === 'pair.0'));
    assert.ok(!paths.some((p) => p.pathStr === 'pair.*'));
    assert.ok(paths.some((p) => p.pathStr === 'pair.2.iban'));

    const vault = new PiiSessionVault('tuple-positional-secret-32bytes!');
    const sample = {
      pair: ['1098765432', 'non-pii-reference-label', { iban: 'SA4420000001234567891234' }],
    };
    const scrubbed = scrubForLedger(sample, vault, tupleSchema, 't1') as { pair: [string, string, { iban: string }] };
    assert.match(scrubbed.pair[0], /^pii_ref:[0-9a-f]{16}$/);
    assert.equal(scrubbed.pair[1], 'non-pii-reference-label');
    assert.match(scrubbed.pair[2].iban, /^pii_ref:[0-9a-f]{16}$/);
  });
});
