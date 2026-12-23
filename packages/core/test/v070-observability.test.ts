// SPDX-License-Identifier: Apache-2.0
/**
 * Structured Observability, W3C Trace Context & Pre-Span Coverage Tests
 *
 * Covers:
 * - O(1) ReDoS-safe W3C `parseTraceparent`, `isValidTraceId`, `generateTraceId`, `resolveTraceContext`
 * - Pre-span RBAC, reversibility, invalid-tool, undo, undo.group, no-handler markUndone, and Runtime.* rejections
 * - Exact `undoStatus` semantics across dryRun, execute, replay, undo, undo.group, and transaction
 * - TransactionScope & withTransaction shared traceId, COMPENSATION_FAILED closure, commit() replay/conflict/recordUndo closure, autoDryRun & rollback forwarding
 * - Hostile sync-throw & async-rejection isolation across onExecutionEvent and TelemetryPort
 * - Saudi PDPL Article 29 adversarial PII & credential scrubbing across event fields (0.0 B leaks, Object.isFrozen)
 * - Zero-allocation fast-path sanity (no CSPRNG or event emission when observers are absent)
 * - Dual-entrypoint export parity between `@j-tech-sa/taac` and `@j-tech-sa/taac/node`
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  z,
  pii,
  defineTool,
  createRegistry,
  createRuntime,
  createCallerCredentialsPort,
  dryRunTool,
  executeTool,
  undoTool,
  InMemoryUndoLedger,
  PiiSessionVault,
  authorizeAdapterUndo,
  isValidTraceId,
  generateTraceId,
  parseTraceparent,
  resolveTraceContext,
  observeBlockedExecution,
  TRANSACTION_GROUP_TOOL_ID,
  TaacError,
  TAAC_ERROR_CODES,
  type ExecutionEvent,
  type TelemetryPort,
  type ToolContext,
} from '../src/index.ts';
import * as rootEntry from '../src/index.ts';
import * as nodeEntry from '../src/node/index.ts';

interface RecordedSpan {
  name: string;
  attrs: Record<string, string | number | boolean>;
  status?: { code: number; message?: string | undefined };
  exceptions: string[];
  ended: number;
}

interface RecordedMetric {
  name: string;
  value: number;
  attrs?: Record<string, string | number | boolean>;
}

function createRecordingTelemetry() {
  const spans: RecordedSpan[] = [];
  const counters: RecordedMetric[] = [];
  const histograms: RecordedMetric[] = [];
  const telemetry: TelemetryPort = {
    startSpan(name, opts) {
      const span: RecordedSpan = {
        name,
        attrs: { ...(opts?.attributes ?? {}) },
        exceptions: [],
        ended: 0,
      };
      spans.push(span);
      return {
        setAttribute(k, v) {
          span.attrs[k] = v;
        },
        setAttributes(attrs) {
          Object.assign(span.attrs, attrs);
        },
        setStatus(s) {
          span.status = s;
        },
        recordException(ex) {
          span.exceptions.push(ex instanceof Error ? ex.message : String(ex));
        },
        end() {
          span.ended += 1;
        },
      };
    },
    recordCounter(name, value, attrs) {
      counters.push({ name, value, ...(attrs ? { attrs } : {}) });
    },
    recordHistogram(name, value, attrs) {
      histograms.push({ name, value, ...(attrs ? { attrs } : {}) });
    },
  };
  return {
    telemetry,
    spans,
    counters,
    histograms,
    assertBalanced() {
      assert.ok(spans.length > 0, 'Expected at least one span to be recorded');
      for (const s of spans) {
        assert.equal(s.ended, 1, `Span '${s.name}' ended ${s.ended} times (expected exactly 1)`);
      }
    },
  };
}

let seq = 0;
function makeCtx(overrides?: Partial<ToolContext>): ToolContext {
  seq += 1;
  return {
    tenantId: 'tenant-acme',
    callerId: 'caller-1',
    callerRole: 'admin',
    idempotencyKey: `idem-obs-${seq}-${Date.now()}`,
    ports: {},
    computeStateHash: async () => 'state-hash-v1',
    nowIso: () => '2026-12-23T12:00:00.000Z',
    nowMs: () => 1_798_027_200_000,
    ...overrides,
  };
}

const VALID_TRACE_ID = '4bf92f3577b34da6a3ce929d0e0e4736';
const VALID_PARENT_ID = '00f067aa0ba902b7';
const VALID_TP_SAMPLED = `00-${VALID_TRACE_ID}-${VALID_PARENT_ID}-01`;
const VALID_TP_UNSAMPLED = `00-${VALID_TRACE_ID}-${VALID_PARENT_ID}-00`;

describe('Observability, W3C Trace Context & Pre-Span Coverage', () => {
  describe('Dual-entrypoint export parity', () => {
    it('mirrors all observability exports identically on root and /node entrypoints', () => {
      const names = [
        'isValidTraceId',
        'generateTraceId',
        'parseTraceparent',
        'resolveTraceContext',
        'createSafeTelemetryRecorder',
        'observeBlockedExecution',
      ] as const;
      for (const name of names) {
        assert.equal(typeof rootEntry[name], 'function', `root missing ${name}`);
        assert.equal(nodeEntry[name], rootEntry[name], `/node mismatched ${name}`);
      }
    });
  });

  describe('W3C Trace Context parsing & ReDoS resistance', () => {
    it('parses valid v00 and future versions and rejects every malformed variant', () => {
      const sampled = parseTraceparent(VALID_TP_SAMPLED);
      assert.ok(sampled);
      assert.equal(Object.isFrozen(sampled), true);
      assert.deepEqual(sampled, {
        version: '00',
        traceId: VALID_TRACE_ID,
        parentId: VALID_PARENT_ID,
        traceFlags: '01',
        sampled: true,
      });

      const unsampled = parseTraceparent(`  ${VALID_TP_UNSAMPLED}  `);
      assert.ok(unsampled);
      assert.equal(unsampled.sampled, false);

      const futureExact = parseTraceparent(`01-${VALID_TRACE_ID}-${VALID_PARENT_ID}-02`);
      assert.ok(futureExact);
      assert.equal(futureExact.version, '01');
      assert.equal(futureExact.sampled, false);

      const futureExt = parseTraceparent(`fe-${VALID_TRACE_ID}-${VALID_PARENT_ID}-03-futureext`);
      assert.ok(futureExt);
      assert.equal(futureExt.version, 'fe');
      assert.equal(futureExt.sampled, true);

      const invalidCases: unknown[] = [
        undefined,
        null,
        123,
        {},
        [VALID_TP_SAMPLED],
        '',
        '   ',
        `00-${VALID_TRACE_ID}-${VALID_PARENT_ID}-01`.padEnd(257, '0'),
        `\r${VALID_TP_SAMPLED}`,
        `${VALID_TP_SAMPLED}\n`,
        `${VALID_TP_SAMPLED}\0`,
        `\t${VALID_TP_SAMPLED}`,
        `${VALID_TP_SAMPLED}\x7f`,
        `00-${VALID_TRACE_ID.toUpperCase()}-${VALID_PARENT_ID}-01`,
        `00-${VALID_TRACE_ID}-${VALID_PARENT_ID.toUpperCase()}-01`,
        `00-${VALID_TRACE_ID}-${VALID_PARENT_ID}-0A`,
        `FF-${VALID_TRACE_ID}-${VALID_PARENT_ID}-01`,
        `ff-${VALID_TRACE_ID}-${VALID_PARENT_ID}-01`,
        `00-${'0'.repeat(32)}-${VALID_PARENT_ID}-01`,
        `00-${VALID_TRACE_ID}-${'0'.repeat(16)}-01`,
        `00-${VALID_TRACE_ID}-${VALID_PARENT_ID}-01-extra`,
        `00-${VALID_TRACE_ID}-${VALID_PARENT_ID}-01x`,
        `01-${VALID_TRACE_ID}-${VALID_PARENT_ID}-01-`,
        `01-${VALID_TRACE_ID}-${VALID_PARENT_ID}-01x`,
        `00_${VALID_TRACE_ID}-${VALID_PARENT_ID}-01`,
        `00-${VALID_TRACE_ID}_${VALID_PARENT_ID}-01`,
        `00-${VALID_TRACE_ID}-${VALID_PARENT_ID}_01`,
        `00-${VALID_TRACE_ID}-${VALID_PARENT_ID}-0`,
      ];
      for (const bad of invalidCases) {
        assert.equal(parseTraceparent(bad), undefined, `Expected invalid for ${JSON.stringify(bad)}`);
      }
    });

    it('rejects 50 KB adversarial inputs in well under 50 ms (O(1) non-backtracking)', () => {
      const payloads = [
        '00-'.repeat(18_000),
        `${VALID_TP_SAMPLED}-${'a'.repeat(50_000)}`,
        ' '.repeat(50_000) + VALID_TP_SAMPLED,
      ];
      const start = performance.now();
      for (const p of payloads) {
        assert.equal(parseTraceparent(p), undefined);
      }
      const elapsedMs = performance.now() - start;
      assert.ok(elapsedMs < 50, `Expected < 50 ms, took ${elapsedMs.toFixed(2)} ms`);
    });

    it('validates trace IDs, generates non-zero IDs, and enforces resolveTraceContext precedence', () => {
      assert.equal(isValidTraceId(VALID_TRACE_ID), true);
      assert.equal(isValidTraceId('0'.repeat(32)), false);
      assert.equal(isValidTraceId(VALID_TRACE_ID.toUpperCase()), false);
      assert.equal(isValidTraceId('abcd'), false);

      const generated = generateTraceId();
      assert.equal(isValidTraceId(generated), true);

      const altTraceId = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
      const fallbackId = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';

      // Valid traceparent beats traceId in same source
      const r1 = resolveTraceContext([{ traceparent: VALID_TP_SAMPLED, traceId: altTraceId }], fallbackId);
      assert.equal(r1.traceId, VALID_TRACE_ID);
      assert.equal(r1.parentSpanId, VALID_PARENT_ID);
      assert.equal(r1.traceparent, VALID_TP_SAMPLED);

      // Malformed traceparent falls back to valid explicit traceId in same source
      const r2 = resolveTraceContext([{ traceparent: 'bad\r\nheader', traceId: altTraceId }], fallbackId);
      assert.equal(r2.traceId, altTraceId);
      assert.equal(r2.parentSpanId, undefined);
      assert.equal(r2.traceparent, undefined);

      // Earlier source valid traceId beats later source traceparent
      const r3 = resolveTraceContext([{ traceId: altTraceId }, { traceparent: VALID_TP_SAMPLED }], fallbackId);
      assert.equal(r3.traceId, altTraceId);
      assert.equal(r3.traceparent, undefined);

      // Fallback traceId used when sources have none
      const r4 = resolveTraceContext([undefined, { traceparent: 'ff-bad' }], fallbackId);
      assert.equal(r4.traceId, fallbackId);

      // Fresh CSPRNG ID generated when all invalid/absent
      const r5 = resolveTraceContext([{ traceparent: 'invalid', traceId: '0'.repeat(32) }]);
      assert.equal(isValidTraceId(r5.traceId), true);
    });
  });

  describe('Pre-span guards, undoStatus matrix & Runtime.* pre-delegation coverage', () => {
    it('covers invalid tool, RBAC denials, reversibility errors, execute/replay, undo, undo.group, no-handler markUndone, and Runtime.* throws', async () => {
      const rec = createRecordingTelemetry();
      const events: ExecutionEvent[] = [];
      const onExecutionEvent = (ev: ExecutionEvent) => {
        assert.equal(Object.isFrozen(ev), true);
        events.push(ev);
      };

      const ledger = new InMemoryUndoLedger();
      let failUndo = false;

      const mutatingTool = defineTool({
        id: 'ledger.write',
        version: '1.0.0',
        summary: 'Reversible write tool',
        mutates: true,
        policy: { minRole: 'team', reversibility: 'reversible' },
        input: z.object({ value: z.number() }),
        output: z.object({ value: z.number() }),
        execute: async (inp) => ({ data: { value: inp.value }, undoPayload: { prev: inp.value } }),
        undo: async () => {
          if (failUndo) throw new Error('undo sink failure');
        },
        goldenTests: [{ name: 'ok', input: { value: 1 }, expectOutput: (o) => o.value === 1 }],
      });

      const readTool = defineTool({
        id: 'ledger.read',
        version: '1.0.0',
        summary: 'Read-only tool',
        mutates: false,
        policy: { minRole: 'user' },
        input: z.object({ id: z.string() }),
        output: z.object({ ok: z.boolean() }),
        execute: async () => ({ data: { ok: true } }),
        goldenTests: [{ name: 'ok', input: { id: '1' }, expectOutput: (o) => o.ok }],
      });

      const irreversibleTool = defineTool({
        id: 'ledger.seal',
        version: '1.0.0',
        summary: 'Irreversible sealed write',
        mutates: true,
        policy: {
          minRole: 'admin',
          reversibility: 'irreversible',
          irreversibleReason: 'Statutory archive cannot be reversed',
        },
        input: z.object({ ref: z.string() }),
        output: z.object({ sealed: z.boolean() }),
        execute: async () => ({ data: { sealed: true } }),
        goldenTests: [{ name: 'ok', input: { ref: 'r1' }, expectOutput: (o) => o.sealed }],
      });

      const brokenRevTool = defineTool({
        id: 'ledger.brokenRev',
        version: '1.0.0',
        summary: 'Invalid reversibility declaration',
        mutates: true,
        policy: { minRole: 'team', reversibility: 'reversible' },
        input: z.object({}),
        output: z.object({}),
        execute: async () => ({ data: {} }),
      });

      const registry = await createRegistry([mutatingTool, readTool, irreversibleTool]);
      const rt = createRuntime({
        registry,
        undoLedger: ledger,
        telemetry: rec.telemetry,
        onExecutionEvent,
      });

      // 1. Direct dryRunTool / executeTool invalid tool -> 404
      await assert.rejects(
        () => dryRunTool(null as any, makeCtx(), {}, { telemetry: rec.telemetry, onExecutionEvent }),
        (e: any) => e.statusCode === 404
      );
      assert.equal(events.at(-1)?.phase, 'dryRun');
      assert.equal(events.at(-1)?.toolId, 'unknown');
      assert.equal(events.at(-1)?.statusCode, 404);
      assert.equal(events.at(-1)?.undoStatus, null);

      await assert.rejects(
        () => executeTool({} as any, makeCtx(), {}, { telemetry: rec.telemetry, onExecutionEvent }),
        (e: any) => e.statusCode === 404
      );
      assert.equal(events.at(-1)?.phase, 'execute');
      assert.equal(events.at(-1)?.statusCode, 404);
      assert.equal(events.at(-1)?.undoStatus, null);

      // 2. Pre-span RBAC denials on dryRun and execute (user -> team tool, auditor -> mutating tool)
      await assert.rejects(
        () => rt.dryRun('ledger.write', makeCtx({ callerRole: 'user' }), { value: 1 }),
        (e: any) => e.statusCode === 403
      );
      assert.equal(events.at(-1)?.statusCode, 403);
      assert.equal(events.at(-1)?.errorCode, TAAC_ERROR_CODES.ERR_RBAC_DENIED);
      assert.equal(events.at(-1)?.undoStatus, null);

      await assert.rejects(
        () => rt.execute('ledger.write', makeCtx({ callerRole: 'auditor' }), { value: 1 }),
        (e: any) => e.statusCode === 403
      );
      assert.equal(events.at(-1)?.statusCode, 403);
      assert.equal(events.at(-1)?.errorCode, TAAC_ERROR_CODES.ERR_FORBIDDEN);
      assert.equal(events.at(-1)?.undoStatus, null);

      // 3. Pre-span assertToolReversibilityValid failure
      await assert.rejects(
        () =>
          dryRunTool(brokenRevTool, makeCtx(), {}, { telemetry: rec.telemetry, onExecutionEvent }),
        (e: any) => e.code === TAAC_ERROR_CODES.ERR_REVERSIBILITY_UNDECLARED
      );
      assert.equal(events.at(-1)?.statusCode, 400);
      assert.equal(events.at(-1)?.errorCode, TAAC_ERROR_CODES.ERR_REVERSIBILITY_UNDECLARED);

      await assert.rejects(
        () =>
          executeTool(brokenRevTool, makeCtx(), {}, { telemetry: rec.telemetry, onExecutionEvent }),
        (e: any) => e.code === TAAC_ERROR_CODES.ERR_REVERSIBILITY_UNDECLARED
      );
      assert.equal(events.at(-1)?.errorCode, TAAC_ERROR_CODES.ERR_REVERSIBILITY_UNDECLARED);

      // 4. Runtime pre-delegation throws: dryRun/execute missing tool (404), undo missing ledger (500), executeTransaction empty steps (400)
      await assert.rejects(
        () => rt.dryRun('missing.tool' as any, makeCtx(), {}),
        (e: any) => e.statusCode === 404
      );
      assert.equal(events.at(-1)?.phase, 'dryRun');
      assert.equal(events.at(-1)?.toolId, 'missing.tool');
      assert.equal(events.at(-1)?.statusCode, 404);

      await assert.rejects(
        () => rt.execute('missing.tool' as any, makeCtx(), {}),
        (e: any) => e.statusCode === 404
      );
      assert.equal(events.at(-1)?.phase, 'execute');
      assert.equal(events.at(-1)?.toolId, 'missing.tool');
      assert.equal(events.at(-1)?.statusCode, 404);

      const rtNoLedger = createRuntime({
        registry,
        telemetry: rec.telemetry,
        onExecutionEvent,
      });
      await assert.rejects(
        () => rtNoLedger.undo('tok-1', { context: makeCtx() }),
        (e: any) => e.statusCode === 500
      );
      assert.equal(events.at(-1)?.phase, 'undo');
      assert.equal(events.at(-1)?.statusCode, 500);
      assert.equal(events.at(-1)?.undoStatus, null);

      await assert.rejects(
        () => rt.executeTransaction(makeCtx(), [] as any),
        (e: any) => e.statusCode === 400
      );
      assert.equal(events.at(-1)?.phase, 'transaction');
      assert.equal(events.at(-1)?.toolId, TRANSACTION_GROUP_TOOL_ID);
      assert.equal(events.at(-1)?.statusCode, 400);
      assert.equal(events.at(-1)?.errorCode, TAAC_ERROR_CODES.ERR_INPUT_VALIDATION_FAILED);

      // 5. execute undoStatus semantics: read-only -> null, irreversible+ledger -> EXPIRED, replay preserves EXPIRED/ACTIVE
      const ro = await rt.execute('ledger.read', makeCtx(), { id: 'a' });
      assert.equal(ro.data.ok, true);
      assert.equal(events.at(-1)?.undoStatus, null);

      const irrevCtx = makeCtx({ irreversibleConfirmed: true, idempotencyKey: 'irrev-key-1' });
      await rt.execute('ledger.seal', irrevCtx, { ref: 'r1' });
      assert.equal(events.at(-1)?.undoStatus, 'EXPIRED');
      const irrevReplay = await rt.execute('ledger.seal', irrevCtx, { ref: 'r1' });
      assert.equal(irrevReplay.replay, true);
      assert.equal(events.at(-1)?.undoStatus, 'EXPIRED');
      assert.equal(events.at(-1)?.replay, true);

      // No ledger on execute -> null
      const noLedgerMut = await rtNoLedger.execute('ledger.write', makeCtx(), { value: 7 });
      assert.equal(noLedgerMut.data.value, 7);
      assert.equal(events.at(-1)?.undoStatus, null);

      // Mutating + ledger -> ACTIVE, replay -> ACTIVE
      const mutCtx = makeCtx({ idempotencyKey: 'mut-key-1', traceparent: VALID_TP_SAMPLED });
      const mutExec = await rt.execute('ledger.write', mutCtx, { value: 10 });
      assert.ok(mutExec.undoToken);
      assert.equal(events.at(-1)?.undoStatus, 'ACTIVE');
      assert.equal(events.at(-1)?.traceId, VALID_TRACE_ID);
      assert.equal(events.at(-1)?.parentSpanId, VALID_PARENT_ID);
      const mutReplay = await rt.execute('ledger.write', mutCtx, { value: 10 });
      assert.equal(mutReplay.replay, true);
      assert.equal(events.at(-1)?.undoStatus, 'ACTIVE');
      assert.equal(events.at(-1)?.replay, true);

      // 6. Undo pre-CAS guards: invalid token (400), missing token (404), auditor (403 -> ACTIVE), cross-tenant (403 -> ACTIVE, caller tenant only!), RBAC (403 -> ACTIVE)
      await assert.rejects(
        () => rt.undo('', { context: makeCtx() }),
        (e: any) => e.statusCode === 400
      );
      assert.equal(events.at(-1)?.phase, 'undo');
      assert.equal(events.at(-1)?.statusCode, 400);
      assert.equal(events.at(-1)?.undoStatus, null);

      await assert.rejects(
        () => rt.undo('undo_nonexistent', { context: makeCtx() }),
        (e: any) => e.statusCode === 404
      );
      assert.equal(events.at(-1)?.statusCode, 404);
      assert.equal(events.at(-1)?.undoStatus, null);

      await assert.rejects(
        () => rt.undo(mutExec.undoToken!, { context: makeCtx({ callerRole: 'auditor' }) }),
        (e: any) => e.statusCode === 403
      );
      assert.equal(events.at(-1)?.statusCode, 403);
      assert.equal(events.at(-1)?.undoStatus, 'ACTIVE');
      assert.equal(events.at(-1)?.toolId, 'ledger.write');

      await assert.rejects(
        () => rt.undo(mutExec.undoToken!, { context: makeCtx({ tenantId: 'tenant-other' }) }),
        (e: any) => e.statusCode === 403
      );
      assert.equal(events.at(-1)?.statusCode, 403);
      assert.equal(events.at(-1)?.undoStatus, 'ACTIVE');
      assert.equal(events.at(-1)?.tenantId, 'tenant-other');

      await assert.rejects(
        () => rt.undo(mutExec.undoToken!, { context: makeCtx({ callerRole: 'user' }) }),
        (e: any) => e.statusCode === 403
      );
      assert.equal(events.at(-1)?.statusCode, 403);
      assert.equal(events.at(-1)?.undoStatus, 'ACTIVE');

      // authorizeAdapterUndo covers auditor/empty-tenant/cross-tenant/RBAC with undoStatus: ACTIVE
      await assert.rejects(
        () => authorizeAdapterUndo(rt, mutExec.undoToken!, makeCtx({ callerRole: 'auditor' })),
        (e: any) => e.statusCode === 403
      );
      assert.equal(events.at(-1)?.undoStatus, 'ACTIVE');
      assert.equal(events.at(-1)?.toolId, 'ledger.write');

      await assert.rejects(
        () => authorizeAdapterUndo(rt, mutExec.undoToken!, makeCtx({ tenantId: '' })),
        (e: any) => e.statusCode === 403
      );
      assert.equal(events.at(-1)?.undoStatus, 'ACTIVE');

      await assert.rejects(
        () => authorizeAdapterUndo(rt, mutExec.undoToken!, makeCtx({ tenantId: 'tenant-other' })),
        (e: any) => e.statusCode === 403
      );
      assert.equal(events.at(-1)?.undoStatus, 'ACTIVE');
      assert.equal(events.at(-1)?.tenantId, 'tenant-other');

      await assert.rejects(
        () => authorizeAdapterUndo(rt, mutExec.undoToken!, makeCtx({ callerRole: 'user' })),
        (e: any) => e.statusCode === 403
      );
      assert.equal(events.at(-1)?.undoStatus, 'ACTIVE');

      // Successful undo -> UNDONE, repeat undo -> 409 UNDONE
      await rt.undo(mutExec.undoToken!, { context: makeCtx() });
      assert.equal(events.at(-1)?.undoStatus, 'UNDONE');
      assert.equal(events.at(-1)?.statusCode, 200);

      await assert.rejects(
        () => rt.undo(mutExec.undoToken!, { context: makeCtx() }),
        (e: any) => e.statusCode === 409
      );
      assert.equal(events.at(-1)?.statusCode, 409);
      assert.equal(events.at(-1)?.undoStatus, 'UNDONE');

      // Expired undo -> 410 EXPIRED
      const expExec = await rt.execute('ledger.write', makeCtx(), { value: 20 });
      await assert.rejects(
        () => rt.undo(expExec.undoToken!, { context: makeCtx(), nowMs: 1_798_027_200_000 + 999_999_999 }),
        (e: any) => e.statusCode === 410
      );
      assert.equal(events.at(-1)?.statusCode, 410);
      assert.equal(events.at(-1)?.undoStatus, 'EXPIRED');

      // Compensation failure -> 500 COMPENSATION_FAILED, subsequent retry -> 500 COMPENSATION_FAILED
      failUndo = true;
      const failExec = await rt.execute('ledger.write', makeCtx(), { value: 30 });
      await assert.rejects(
        () => rt.undo(failExec.undoToken!, { context: makeCtx() }),
        (e: any) => e.code === TAAC_ERROR_CODES.ERR_COMPENSATION_FAILED
      );
      assert.equal(events.at(-1)?.statusCode, 500);
      assert.equal(events.at(-1)?.undoStatus, 'COMPENSATION_FAILED');

      await assert.rejects(
        () => rt.undo(failExec.undoToken!, { context: makeCtx() }),
        (e: any) => e.code === TAAC_ERROR_CODES.ERR_COMPENSATION_FAILED
      );
      assert.equal(events.at(-1)?.statusCode, 500);
      assert.equal(events.at(-1)?.undoStatus, 'COMPENSATION_FAILED');
      failUndo = false;

      // No-handler markUndone path -> 200 undoStatus: 'UNDONE'
      const noHandlerTool = defineTool({
        id: 'ledger.noHandler',
        version: '1.0.0',
        summary: 'No undo handler tool',
        mutates: true,
        policy: {
          minRole: 'team',
          reversibility: 'irreversible',
          irreversibleReason: 'Test record without handler',
        },
        input: z.object({}),
        output: z.object({}),
        execute: async () => ({ data: {} }),
      });
      await ledger.recordUndo({
        undoToken: 'undo_no_handler_1',
        tenantId: 'tenant-acme',
        callerId: 'caller-1',
        toolId: 'ledger.noHandler',
        executionId: 'exec-nh-1',
        createdAtMs: 1_798_027_200_000,
        expiresAtMs: 1_798_027_200_000 + 86_400_000,
        status: 'ACTIVE',
        undoData: {},
        receiptData: {},
      });
      await undoTool('undo_no_handler_1', {
        undoLedger: ledger,
        tools: [noHandlerTool],
        context: makeCtx(),
        telemetry: rec.telemetry,
        onExecutionEvent,
      });
      assert.equal(events.at(-1)?.phase, 'undo');
      assert.equal(events.at(-1)?.statusCode, 200);
      assert.equal(events.at(-1)?.undoStatus, 'UNDONE');

      // Group undo shares single traceId across undo.group and all child undo events
      const txReceipt = await rt.withTransaction(makeCtx({ traceparent: VALID_TP_SAMPLED }), async (tx) => {
        await tx.execute('ledger.write', { value: 100 });
        await tx.execute('ledger.write', { value: 200 });
      });
      assert.ok(txReceipt.groupUndoToken);

      const groupEventsStart = events.length;
      await rt.undo(txReceipt.groupUndoToken!, { context: makeCtx() });
      const groupBatch = events.slice(groupEventsStart);
      const parentGroupEvent = groupBatch.find((e) => e.phase === 'undo.group');
      const childUndoEvents = groupBatch.filter((e) => e.phase === 'undo');
      assert.ok(parentGroupEvent);
      assert.equal(parentGroupEvent.undoStatus, 'UNDONE');
      assert.equal(childUndoEvents.length, 2);
      for (const child of childUndoEvents) {
        assert.equal(child.traceId, parentGroupEvent.traceId);
        assert.equal(child.undoStatus, 'UNDONE');
      }

      // getUndoRecord lookup rejection is observed and balanced
      const flakyLedger = new InMemoryUndoLedger();
      flakyLedger.getUndoRecord = async () => {
        throw new Error('ledger connection lost');
      };
      await assert.rejects(() =>
        undoTool('tok-lookup-fail', {
          undoLedger: flakyLedger,
          context: makeCtx(),
          telemetry: rec.telemetry,
          onExecutionEvent,
        })
      );
      assert.equal(events.at(-1)?.phase, 'undo');
      assert.equal(events.at(-1)?.statusCode, 500);
      assert.equal(events.at(-1)?.undoStatus, null);

      rec.assertBalanced();
    });
  });

  describe('TransactionScope & withTransaction traceId sharing and bug fixes', () => {
    it('shares one traceId across autoDryRun, execute, rollback, and closes spans on COMPENSATION_FAILED and commit replay/conflict/recordUndo errors', async () => {
      const rec = createRecordingTelemetry();
      const events: ExecutionEvent[] = [];
      const onExecutionEvent = (ev: ExecutionEvent) => {
        assert.equal(Object.isFrozen(ev), true);
        events.push(ev);
      };

      const seenCtxTraceIds: string[] = [];
      let failUndo = false;
      let failRecordGroup = false;

      const baseLedger = new InMemoryUndoLedger();
      const origRecordUndo = baseLedger.recordUndo.bind(baseLedger);
      baseLedger.recordUndo = async (record) => {
        if (failRecordGroup && record.toolId === TRANSACTION_GROUP_TOOL_ID) {
          throw new Error('ledger write failed on group commit');
        }
        return origRecordUndo(record);
      };

      const stepTool = defineTool({
        id: 'tx.step',
        version: '1.0.0',
        summary: 'Transactional step requiring dryRun',
        mutates: true,
        policy: { minRole: 'team', requireDryRunBeforeExecute: true, reversibility: 'reversible' },
        input: z.object({ n: z.number() }),
        output: z.object({ n: z.number() }),
        dryRun: async (inp, ctx) => {
          if (ctx.traceId) seenCtxTraceIds.push(ctx.traceId);
          return { canExecute: true, preconditionStateHash: 'h1', diff: { before: null, after: inp } };
        },
        execute: async (inp, ctx) => {
          if (ctx.traceId) seenCtxTraceIds.push(ctx.traceId);
          if (inp.n < 0) throw new Error('negative step');
          return { data: { n: inp.n }, undoPayload: { n: inp.n } };
        },
        undo: async (_payload, ctx) => {
          if (ctx.traceId) seenCtxTraceIds.push(ctx.traceId);
          if (failUndo) throw new Error('compensation crash');
        },
        goldenTests: [{ name: 'ok', input: { n: 1 }, expectOutput: (o) => o.n === 1 }],
      });

      const registry = await createRegistry([stepTool]);
      const rt = createRuntime({
        registry,
        undoLedger: baseLedger,
        telemetry: rec.telemetry,
        onExecutionEvent,
      });

      // Shared traceId + autoDryRun override telemetry/onExecutionEvent forwarding (Bug 3)
      const txOverrideRec = createRecordingTelemetry();
      const txOverrideEvents: ExecutionEvent[] = [];
      const txCtx1 = makeCtx({ idempotencyKey: 'tx-idem-shared-1', traceparent: VALID_TP_SAMPLED });
      const committed = await rt.withTransaction(
        txCtx1,
        async (tx) => {
          await tx.execute('tx.step', { n: 1 });
          await tx.execute('tx.step', { n: 2 });
        },
        {
          autoDryRun: true,
          telemetry: txOverrideRec.telemetry,
          onExecutionEvent: (ev) => txOverrideEvents.push(ev),
        }
      );
      assert.equal(committed.status, 'COMMITTED');
      assert.ok(txOverrideEvents.some((e) => e.phase === 'dryRun'));
      assert.ok(txOverrideEvents.some((e) => e.phase === 'execute'));
      assert.ok(txOverrideEvents.some((e) => e.phase === 'transaction' && e.undoStatus === 'ACTIVE'));
      for (const ev of txOverrideEvents) {
        assert.equal(ev.traceId, VALID_TRACE_ID);
        assert.equal(ev.parentSpanId, VALID_PARENT_ID);
      }
      assert.ok(seenCtxTraceIds.every((id) => id === VALID_TRACE_ID));
      txOverrideRec.assertBalanced();

      // Bug 1: withTransaction COMPENSATION_FAILED closes outer span and emits 500 ERR_COMPENSATION_FAILED
      failUndo = true;
      const compStart = events.length;
      await assert.rejects(
        () =>
          rt.withTransaction(
            makeCtx(),
            async (tx) => {
              await tx.execute('tx.step', { n: 5 });
              await tx.execute('tx.step', { n: -1 });
            },
            { autoDryRun: true }
          ),
        (e: any) => e.code === TAAC_ERROR_CODES.ERR_COMPENSATION_FAILED
      );
      const compEvents = events.slice(compStart);
      const outerCompEvent = compEvents.find((e) => e.phase === 'transaction');
      assert.ok(outerCompEvent);
      assert.equal(outerCompEvent.statusCode, 500);
      assert.equal(outerCompEvent.errorCode, TAAC_ERROR_CODES.ERR_COMPENSATION_FAILED);
      assert.equal(outerCompEvent.undoStatus, 'COMPENSATION_FAILED');
      const rollbackUndoEvent = compEvents.find((e) => e.phase === 'undo');
      assert.ok(rollbackUndoEvent);
      assert.equal(rollbackUndoEvent.traceId, outerCompEvent.traceId);
      assert.equal(rollbackUndoEvent.undoStatus, 'COMPENSATION_FAILED');
      failUndo = false;

      // Clean rollback after mid-chain failure -> UNDONE
      const cleanRbStart = events.length;
      await assert.rejects(
        () =>
          rt.withTransaction(
            makeCtx(),
            async (tx) => {
              await tx.execute('tx.step', { n: 7 });
              await tx.execute('tx.step', { n: -2 });
            },
            { autoDryRun: true }
          )
      );
      const cleanRbTx = events.slice(cleanRbStart).find((e) => e.phase === 'transaction');
      assert.ok(cleanRbTx);
      assert.equal(cleanRbTx.undoStatus, 'UNDONE');

      // Bug 2a: direct TransactionScope.commit() replay closes owned span and unpins vault
      const vault = new PiiSessionVault();
      const txReplay = rt.createTransaction(makeCtx({ idempotencyKey: 'tx-idem-shared-1' }), {
        autoDryRun: true,
        piiVault: vault,
      });
      await txReplay.execute('tx.step', { n: 1 });
      await txReplay.execute('tx.step', { n: 2 });
      const replayCommit = await txReplay.commit();
      assert.equal(replayCommit.replay, true);
      assert.equal(events.at(-1)?.phase, 'transaction');
      assert.equal(events.at(-1)?.replay, true);
      assert.equal(events.at(-1)?.undoStatus, 'ACTIVE');

      // Bug 2b: direct TransactionScope.commit() 409 idempotency conflict closes owned span
      const txConflict = rt.createTransaction(makeCtx({ idempotencyKey: 'tx-idem-shared-1' }), {
        autoDryRun: true,
      });
      await txConflict.execute('tx.step', { n: 1 });
      await assert.rejects(
        () => txConflict.commit(),
        (e: any) => e.statusCode === 409 && e.code === TAAC_ERROR_CODES.ERR_IDEMPOTENCY_CONFLICT
      );
      assert.equal(events.at(-1)?.phase, 'transaction');
      assert.equal(events.at(-1)?.statusCode, 409);
      assert.equal(events.at(-1)?.undoStatus, null);

      // Bug 2c: direct TransactionScope.commit() recordUndo error closes owned span
      failRecordGroup = true;
      const txLedgerErr = rt.createTransaction(makeCtx({ idempotencyKey: 'tx-ledger-err-1' }), {
        autoDryRun: true,
      });
      await txLedgerErr.execute('tx.step', { n: 9 });
      await assert.rejects(() => txLedgerErr.commit(), /ledger write failed/);
      assert.equal(events.at(-1)?.phase, 'transaction');
      assert.equal(events.at(-1)?.statusCode, 500);
      assert.equal(events.at(-1)?.undoStatus, null);
      failRecordGroup = false;

      // Direct TransactionScope rollback with 0 steps -> null; with 1 step -> UNDONE
      const txEmptyRb = rt.createTransaction(makeCtx());
      await txEmptyRb.rollback('empty');
      assert.equal(events.at(-1)?.phase, 'transaction');
      assert.equal(events.at(-1)?.undoStatus, null);

      rec.assertBalanced();
    });
  });

  describe('Observer isolation, adversarial PII scrubbing & fast-path sanity', () => {
    it('isolates sync throws and async rejections in both TelemetryPort and onExecutionEvent', async () => {
      let eventCalls = 0;
      const hostileTelemetry: TelemetryPort = {
        startSpan() {
          throw new Error('sync startSpan crash');
        },
        recordCounter() {
          return Promise.reject(new Error('async counter boom')) as any;
        },
        recordHistogram() {
          throw new Error('sync histogram crash');
        },
      };
      const hostileHandler = () => {
        eventCalls += 1;
        if (eventCalls === 1) throw new Error('sync handler boom');
        return Promise.reject(new Error('async handler boom'));
      };

      const tool = defineTool({
        id: 'iso.ping',
        version: '1.0.0',
        summary: 'Ping',
        mutates: false,
        policy: { minRole: 'user' },
        input: z.object({}),
        output: z.object({ ok: z.boolean() }),
        execute: async () => ({ data: { ok: true } }),
        goldenTests: [{ name: 'ok', input: {}, expectOutput: (o) => o.ok }],
      });
      const rt = createRuntime({
        registry: await createRegistry([tool]),
        telemetry: hostileTelemetry,
        onExecutionEvent: hostileHandler,
      });

      const r1 = await rt.execute('iso.ping', makeCtx(), {});
      const r2 = await rt.execute('iso.ping', makeCtx(), {});
      assert.equal(r1.data.ok, true);
      assert.equal(r2.data.ok, true);
      assert.equal(eventCalls, 2);

      // Even when TelemetryPort crashes, onExecutionEvent still fires
      const captured: ExecutionEvent[] = [];
      await rt.execute('iso.ping', makeCtx(), {}, {
        onExecutionEvent: (ev) => {
          captured.push(ev);
        },
      });
      assert.equal(captured.length, 1);
      assert.equal(captured[0]!.statusCode, 200);
    });

    it('scrubs adversarial PII & caller credentials and never emits raw payload fields', async () => {
      const secretBearer =
        'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.c2lnbmF0dXJlX2Zha2Vfc2lnbmF0dXJlXzEyMzQ';
      const secretApiKey = 'custom-secret-token-xyz987';
      const rawNatId = '1055667788';
      const rawIban = 'SA0380000000608010167519';
      const creds = createCallerCredentialsPort({
        authorization: `Bearer ${secretApiKey}`,
      });

      const rec = createRecordingTelemetry();
      const events: ExecutionEvent[] = [];
      let shouldThrow = false;
      const tool = defineTool({
        id: 'pdpl.secret',
        version: '1.0.0',
        summary: 'PII tool',
        mutates: false,
        policy: { minRole: 'user' },
        input: z.object({
          nationalId: pii(z.string(), { category: 'national_id' }),
          note: z.string(),
        }),
        output: z.object({ ok: z.boolean() }),
        execute: async () => {
          if (shouldThrow) {
            throw new TaacError(
              `ERR_${rawNatId}_${secretApiKey}`,
              `boom ${rawIban} ${secretBearer}`,
              500
            );
          }
          return { data: { ok: true } };
        },
        goldenTests: [
          {
            name: 'ok',
            input: { nationalId: rawNatId, note: 'safe' },
            expectOutput: (o) => o.ok === true,
          },
        ],
      });

      const rt = createRuntime({
        registry: await createRegistry([tool]),
        telemetry: rec.telemetry,
        onExecutionEvent: (ev) => events.push(ev),
      });
      shouldThrow = true;

      const adversarialCtx = makeCtx({
        tenantId: `t-${rawNatId}-${rawIban}-${secretApiKey}`,
        callerRole: `evil-${rawNatId}` as any,
        traceparent: `bad-${rawNatId}\r\n${secretApiKey}`,
        callerCredentials: creds,
      });

      await assert.rejects(() =>
        rt.execute('pdpl.secret', adversarialCtx, { nationalId: rawNatId, note: rawIban })
      );
      await assert.rejects(() =>
        rt.execute(`missing-${rawNatId}-${secretApiKey}` as any, adversarialCtx, {})
      );

      observeBlockedExecution(rt, {
        phase: 'execute',
        toolId: `blocked-${rawNatId}-${secretApiKey}`,
        context: adversarialCtx,
        error: new TaacError(`${secretBearer}`, `detail ${rawIban}`, 403),
      });

      const dump = JSON.stringify({ events, spans: rec.spans });
      for (const secret of [rawNatId, rawIban, secretBearer, secretApiKey]) {
        assert.equal(dump.includes(secret), false, `Secret/PII leaked in telemetry: ${secret}`);
      }
      for (const ev of events) {
        assert.equal(Object.isFrozen(ev), true);
        assert.equal(ev.role, 'unknown');
        assert.equal(isValidTraceId(ev.traceId), true);
        assert.equal(ev.parentSpanId, undefined);
        const keys = new Set(Object.keys(ev));
        for (const forbidden of [
          'input',
          'output',
          'diff',
          'undoData',
          'undoToken',
          'dryRunApprovalToken',
          'message',
        ]) {
          assert.equal(keys.has(forbidden), false, `Forbidden field '${forbidden}' on ExecutionEvent`);
        }
      }
      rec.assertBalanced();
    });

    it('keeps fast-path overhead zero when neither telemetry nor onExecutionEvent is configured', async () => {
      const tool = defineTool({
        id: 'fast.noop',
        version: '1.0.0',
        summary: 'Fast path tool',
        mutates: false,
        policy: { minRole: 'user' },
        input: z.object({ x: z.number() }),
        output: z.object({ x: z.number() }),
        execute: async (inp, ctx) => {
          assert.equal(ctx.traceId, undefined);
          return { data: { x: inp.x } };
        },
        goldenTests: [{ name: 'ok', input: { x: 1 }, expectOutput: (o) => o.x === 1 }],
      });
      const rt = createRuntime({
        registry: await createRegistry([tool]),
        undoLedger: new InMemoryUndoLedger(),
      });

      const origGetRandomValues = globalThis.crypto.getRandomValues.bind(globalThis.crypto);
      let csprngCalls = 0;
      const descriptor = Object.getOwnPropertyDescriptor(globalThis.crypto, 'getRandomValues');
      if (descriptor?.writable || descriptor?.configurable) {
        Object.defineProperty(globalThis.crypto, 'getRandomValues', {
          configurable: true,
          value: (arr: Uint8Array) => {
            csprngCalls += 1;
            return origGetRandomValues(arr);
          },
        });
      }
      try {
        const res = await rt.execute('fast.noop', makeCtx(), { x: 42 });
        assert.equal(res.data.x, 42);
        assert.equal(csprngCalls, 0, 'Expected 0 CSPRNG calls on non-mutating fast path');
      } finally {
        if (descriptor) {
          Object.defineProperty(globalThis.crypto, 'getRandomValues', descriptor);
        }
      }
    });
  });
});
