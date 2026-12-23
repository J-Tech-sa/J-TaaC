// SPDX-License-Identifier: Apache-2.0
/**
 * @j-tech-sa/taac-j-agent — Observability, W3C traceparent Precedence & Tri-Plane 403 Events Suite
 */

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { webcrypto } from 'node:crypto';
import {
  z,
  defineTool,
  pii,
  createRegistry,
  createRuntime,
  InMemoryUndoLedger,
  TAAC_ERROR_CODES,
  TRANSACTION_GROUP_TOOL_ID,
  type ExecutionEvent,
  type TelemetryPort,
} from '@j-tech-sa/taac';
import {
  createResidentServer,
  createResidentClient,
  dispatchResidentMessage,
  createSignedSessionEnvelopeSync,
  createJAgentSessionEnvelopeSync,
  verifySignedSessionEnvelope,
  resolveTaacAppSocketPath,
} from '../src/index.ts';

if (!globalThis.crypto || !(globalThis.crypto as { subtle?: unknown }).subtle) {
  (globalThis as unknown as { crypto: unknown }).crypto = webcrypto;
}

const SECRET = 'uds-obs-test-secret-key-32-bytes';

const TP_OVERRIDE = '00-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-1111111111111111-01';
const TP_OVERRIDE_TRACE_ID = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const TP_OVERRIDE_PARENT_ID = '1111111111111111';

const TP_MSG = '00-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb-2222222222222222-01';
const TP_MSG_TRACE_ID = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const TP_MSG_PARENT_ID = '2222222222222222';

const TP_META = '00-cccccccccccccccccccccccccccccccc-3333333333333333-01';
const TP_META_TRACE_ID = 'cccccccccccccccccccccccccccccccc';
const TP_META_PARENT_ID = '3333333333333333';

const MALFORMED_TP = 'MALFORMED-TP-1098765432';

function createCountingTelemetry(): {
  telemetry: TelemetryPort;
  spansStarted: () => number;
  spansEnded: () => number;
} {
  let started = 0;
  let ended = 0;
  return {
    telemetry: {
      startSpan() {
        started++;
        return {
          setAttribute() {},
          setAttributes() {},
          setStatus() {},
          recordException() {},
          end() {
            ended++;
          },
        };
      },
      recordCounter() {},
      recordHistogram() {},
    },
    spansStarted: () => started,
    spansEnded: () => ended,
  };
}

async function createUdsFixture() {
  const events: ExecutionEvent[] = [];
  const tel = createCountingTelemetry();
  const state = new Map<string, number>();

  const plane2Tool = defineTool({
    id: 'fin.postEntry',
    version: '1.0.0',
    summary: 'Post ledger entry',
    mutates: true,
    policy: { minRole: 'team', plane: 'plane-2', requireDryRunBeforeExecute: true },
    input: z.object({
      entryId: z.string(),
      amount: z.number(),
      nationalId: pii(z.string(), { category: 'national_id' }).optional(),
    }),
    output: z.object({ entryId: z.string(), amount: z.number() }),
    dryRun: async (input, ctx) => ({
      canExecute: true,
      reversible: true,
      preconditionStateHash: await ctx.computeStateHash(input),
    }),
    execute: async (input) => {
      const prev = state.get(input.entryId) ?? 0;
      state.set(input.entryId, input.amount);
      return {
        data: { entryId: input.entryId, amount: input.amount },
        undoPayload: { entryId: input.entryId, prev },
      };
    },
    undo: async (p: { entryId: string; prev: number }) => {
      if (p.prev === 0) state.delete(p.entryId);
      else state.set(p.entryId, p.prev);
    },
    goldenTests: [
      {
        name: 'boot-post',
        mockPorts: () => ({ computeStateHash: () => JSON.stringify([...state.entries()]) }),
        input: { entryId: 'e-boot', amount: 1 },
        expectOutput: (o) => o.amount === 1,
        verifyUndo: true,
      },
    ],
  });

  const adminPlane2Tool = defineTool({
    id: 'fin.sealLedger',
    version: '1.0.0',
    summary: 'Seal ledger period',
    mutates: true,
    policy: { minRole: 'admin', plane: 'plane-2', requireDryRunBeforeExecute: true },
    input: z.object({ period: z.string() }),
    output: z.object({ sealed: z.boolean() }),
    dryRun: async (input, ctx) => ({
      canExecute: true,
      reversible: true,
      preconditionStateHash: await ctx.computeStateHash(input),
    }),
    execute: async () => ({ data: { sealed: true }, undoPayload: {} }),
    undo: async () => {},
    goldenTests: [
      {
        name: 'boot-seal',
        mockPorts: () => ({ computeStateHash: () => 'seal-hash' }),
        input: { period: '2026-Q1' },
        expectOutput: (o) => o.sealed === true,
        verifyUndo: true,
      },
    ],
  });

  const plane1Tool = defineTool({
    id: 'host.patchKernel',
    version: '1.0.0',
    summary: 'Restricted plane-1 host operation',
    mutates: true,
    policy: { minRole: 'admin', plane: 'plane-2' },
    input: z.object({ target: z.string() }),
    output: z.object({ patched: z.boolean() }),
    dryRun: async (_input, ctx) => ({
      canExecute: true,
      reversible: true,
      preconditionStateHash: await ctx.computeStateHash({}),
    }),
    execute: async () => ({ data: { patched: true }, undoPayload: {} }),
    undo: async () => {},
    goldenTests: [
      {
        name: 'boot-p1',
        mockPorts: () => ({ computeStateHash: () => 'p1-hash' }),
        input: { target: 't1' },
        expectOutput: (o) => o.patched === true,
        verifyUndo: true,
      },
    ],
  });

  const tools = [plane2Tool, adminPlane2Tool, plane1Tool] as const;
  const registry = await createRegistry(tools);
  // Simulate a plane-1 tool bypassing registration to verify dispatch-time plane isolation telemetry.
  (registry.getTool('host.patchKernel')!.policy as { plane: string }).plane = 'plane-1';
  state.clear();

  const runtime = createRuntime({
    registry,
    undoLedger: new InMemoryUndoLedger(),
    systemSecret: 'uds-runtime-secret-key-32-bytes!',
    telemetry: tel.telemetry,
    onExecutionEvent: (ev) => {
      events.push(ev);
    },
  });

  return { tools, runtime, events, tel };
}

function makeFlatEnv(
  role: 'admin' | 'team' | 'user' | 'auditor',
  plane: 'plane-2' | 'plane-3',
  opts?: { tenantId?: string; metadata?: Record<string, unknown> }
) {
  const now = Date.now();
  return createSignedSessionEnvelopeSync(
    {
      sessionId: `sess-${Math.random().toString(16).slice(2)}`,
      tenantId: opts?.tenantId ?? 'tenant-uds',
      callerId: `caller-${role}`,
      callerRole: role,
      plane,
      iat: now,
      exp: now + 60_000,
      nonce: `nonce-${Math.random().toString(16).slice(2)}`,
      ...(opts?.metadata !== undefined ? { metadata: opts.metadata } : {}),
    },
    SECRET
  );
}

function makeNestedEnv(
  role: 'admin' | 'team' | 'user' | 'auditor',
  plane: 'plane-2' | 'plane-3',
  opts?: { tenantId?: string; metadata?: Record<string, unknown> }
) {
  const now = Date.now();
  return createJAgentSessionEnvelopeSync(
    {
      sessionId: `sess-${Math.random().toString(16).slice(2)}`,
      tenantId: opts?.tenantId ?? 'tenant-uds',
      userId: `user-${role}`,
      userRole: role,
      plane,
      iat: now,
      exp: now + 60_000,
      nonce: `nonce-${Math.random().toString(16).slice(2)}`,
      ...(opts?.metadata !== undefined ? { metadata: opts.metadata } : {}),
    },
    SECRET
  );
}

describe('@j-tech-sa/taac-j-agent Observability & W3C traceparent', () => {
  let tmpDir: string;
  let socketPath: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'taac-v070-uds-'));
    socketPath = resolveTaacAppSocketPath('v070-obs', tmpDir);
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('keeps HMAC-signed SessionEnvelopePayload and JAgentSessionEnvelopePayload fields unchanged', () => {
    const flatEnv = makeFlatEnv('team', 'plane-2', { metadata: { traceparent: TP_META } });
    assert.deepEqual(Object.keys(flatEnv).sort(), [
      'callerId',
      'callerRole',
      'exp',
      'iat',
      'metadata',
      'nonce',
      'plane',
      'sessionId',
      'signature',
      'tenantId',
    ]);
    assert.equal(verifySignedSessionEnvelope(flatEnv, SECRET).metadata?.traceparent, TP_META);

    const nestedEnv = makeNestedEnv('team', 'plane-2', { metadata: { traceparent: TP_META } });
    assert.deepEqual(Object.keys(nestedEnv.payload).sort(), [
      'exp',
      'iat',
      'metadata',
      'nonce',
      'plane',
      'sessionId',
      'tenantId',
      'userId',
      'userRole',
      'v',
    ]);
    assert.equal(verifySignedSessionEnvelope(nestedEnv, SECRET).metadata?.traceparent, TP_META);
  });

  it('enforces traceparent precedence across flat, nested, verified.metadata, and contextOverrides', async () => {
    const { runtime, events, tel } = await createUdsFixture();

    // 1. verified.metadata.traceparent fallback when message omits traceparent
    await dispatchResidentMessage(
      {
        id: 'm1',
        type: 'dispatch',
        action: 'dryRun',
        toolId: 'fin.postEntry',
        args: { entryId: 'e1', amount: 10 },
        plane: 'plane-2',
        envelope: makeFlatEnv('team', 'plane-2', { metadata: { traceparent: TP_META } }),
      },
      { runtime, secret: SECRET }
    );
    assert.equal(events.at(-1)?.traceId, TP_META_TRACE_ID);
    assert.equal(events.at(-1)?.parentSpanId, TP_META_PARENT_ID);

    // 2. flat message.traceparent overrides verified.metadata.traceparent
    await dispatchResidentMessage(
      {
        id: 'm2',
        type: 'dispatch',
        action: 'dryRun',
        toolId: 'fin.postEntry',
        args: { entryId: 'e2', amount: 20 },
        plane: 'plane-2',
        traceparent: TP_MSG,
        envelope: makeFlatEnv('team', 'plane-2', { metadata: { traceparent: TP_META } }),
      },
      { runtime, secret: SECRET }
    );
    assert.equal(events.at(-1)?.traceId, TP_MSG_TRACE_ID);
    assert.equal(events.at(-1)?.parentSpanId, TP_MSG_PARENT_ID);

    // 3. nested payload.traceparent overrides verified.metadata.traceparent
    await dispatchResidentMessage(
      {
        id: 'm3',
        type: 'dispatch',
        payload: {
          action: 'dryRun',
          toolId: 'fin.postEntry',
          args: { entryId: 'e3', amount: 30 },
          plane: 'plane-2',
          traceparent: TP_MSG,
          session: makeNestedEnv('team', 'plane-2', { metadata: { traceparent: TP_META } }),
        },
      },
      { runtime, secret: SECRET }
    );
    assert.equal(events.at(-1)?.traceId, TP_MSG_TRACE_ID);
    assert.equal(events.at(-1)?.parentSpanId, TP_MSG_PARENT_ID);

    // 4. contextOverrides.traceparent overrides both message.traceparent and metadata.traceparent
    await dispatchResidentMessage(
      {
        id: 'm4',
        type: 'dispatch',
        action: 'dryRun',
        toolId: 'fin.postEntry',
        args: { entryId: 'e4', amount: 40 },
        plane: 'plane-2',
        traceparent: TP_MSG,
        envelope: makeFlatEnv('team', 'plane-2', { metadata: { traceparent: TP_META } }),
      },
      { runtime, secret: SECRET, contextOverrides: { traceparent: TP_OVERRIDE } }
    );
    assert.equal(events.at(-1)?.traceId, TP_OVERRIDE_TRACE_ID);
    assert.equal(events.at(-1)?.parentSpanId, TP_OVERRIDE_PARENT_ID);

    // 5. malformed contextOverrides + malformed message falls back to valid verified.metadata.traceparent
    await dispatchResidentMessage(
      {
        id: 'm5',
        type: 'dispatch',
        action: 'dryRun',
        toolId: 'fin.postEntry',
        args: { entryId: 'e5', amount: 50 },
        plane: 'plane-2',
        traceparent: MALFORMED_TP,
        envelope: makeFlatEnv('team', 'plane-2', { metadata: { traceparent: TP_META } }),
      },
      { runtime, secret: SECRET, contextOverrides: { traceparent: MALFORMED_TP } }
    );
    assert.equal(events.at(-1)?.traceId, TP_META_TRACE_ID);
    assert.equal(events.at(-1)?.parentSpanId, TP_META_PARENT_ID);

    // 6. all malformed produces fresh valid traceId and never echoes raw value
    await dispatchResidentMessage(
      {
        id: 'm6',
        type: 'dispatch',
        action: 'dryRun',
        toolId: 'fin.postEntry',
        args: { entryId: 'e6', amount: 60 },
        plane: 'plane-2',
        traceparent: MALFORMED_TP,
        envelope: makeFlatEnv('team', 'plane-2', { metadata: { traceparent: MALFORMED_TP } }),
      },
      { runtime, secret: SECRET }
    );
    assert.match(events.at(-1)!.traceId, /^[0-9a-f]{32}$/);
    assert.equal(events.at(-1)?.parentSpanId, undefined);
    assert.equal(JSON.stringify(events.at(-1)).includes(MALFORMED_TP), false);

    assert.equal(tel.spansStarted(), tel.spansEnded());
  });

  it('propagates ResidentClient traceparent call options in both flat and j-agent wire formats over Mode 0660 UDS', async () => {
    const { tools, runtime, events, tel } = await createUdsFixture();
    const server = await createResidentServer({
      runtime,
      socketPath,
      secret: SECRET,
    });

    try {
      for (const wireFormat of ['flat', 'j-agent'] as const) {
        const client = await createResidentClient<typeof tools>({
          socketPath,
          secret: SECRET,
          tenantId: 'tenant-uds',
          callerId: `client-${wireFormat}`,
          callerRole: 'team',
          plane: 'plane-2',
          wireFormat,
        });

        try {
          events.length = 0;
          const dry = await client.dryRunTool(
            'fin.postEntry',
            { entryId: `u-${wireFormat}`, amount: 100 },
            { traceparent: TP_MSG }
          );
          assert.equal(dry.status, 'ok');
          assert.equal(events.at(-1)?.phase, 'dryRun');
          assert.equal(events.at(-1)?.traceId, TP_MSG_TRACE_ID);
          assert.equal(events.at(-1)?.parentSpanId, TP_MSG_PARENT_ID);

          events.length = 0;
          const exec = await client.executeTool(
            'fin.postEntry',
            { entryId: `u-${wireFormat}`, amount: 100 },
            { dryRunApprovalToken: dry.dryRunApprovalToken, traceparent: TP_META }
          );
          assert.equal(exec.status, 'ok');
          assert.equal(events.at(-1)?.phase, 'execute');
          assert.equal(events.at(-1)?.traceId, TP_META_TRACE_ID);
          assert.equal(events.at(-1)?.parentSpanId, TP_META_PARENT_ID);

          events.length = 0;
          const tx = await client.executeTransaction(
            [{ toolId: 'fin.postEntry', input: { entryId: `tx-${wireFormat}`, amount: 5 } }],
            { autoDryRun: true, traceparent: TP_OVERRIDE }
          );
          assert.equal(tx.status, 'ok');
          assert.equal(events.find((e) => e.phase === 'transaction')?.traceId, TP_OVERRIDE_TRACE_ID);
          assert.equal(events.find((e) => e.phase === 'execute')?.traceId, TP_OVERRIDE_TRACE_ID);

          events.length = 0;
          const undone = await client.undoToken(exec.receipt!.undoToken!, {
            traceparent: TP_MSG,
          });
          assert.equal(undone.status, 'ok');
          assert.equal(events.at(-1)?.phase, 'undo');
          assert.equal(events.at(-1)?.traceId, TP_MSG_TRACE_ID);
          assert.equal(events.at(-1)?.parentSpanId, TP_MSG_PARENT_ID);
        } finally {
          await client.close();
        }
      }
      assert.equal(tel.spansStarted(), tel.spansEnded());
    } finally {
      await server.stop();
    }
  });

  it('emits exactly one 403 ExecutionEvent for plane-1, plane-2, auditor, and dryRun RBAC denials with 0.0 B raw PII', async () => {
    const { runtime, events, tel } = await createUdsFixture();
    const rawNationalId = '1099887766';
    const rawBearer = 'Bearer secret-token-value-1234567890';
    const piiTenant = `tenant-${rawNationalId}-${rawBearer}`;

    // Seed single and group active undo tokens
    const dryRes = await dispatchResidentMessage(
      {
        id: 'seed-dry',
        type: 'dispatch',
        action: 'dryRun',
        toolId: 'fin.postEntry',
        args: { entryId: 's1', amount: 12, nationalId: rawNationalId },
        plane: 'plane-2',
        envelope: makeFlatEnv('team', 'plane-2', { tenantId: piiTenant }),
      },
      { runtime, secret: SECRET }
    );
    const execRes = await dispatchResidentMessage(
      {
        id: 'seed-exec',
        type: 'dispatch',
        action: 'execute',
        toolId: 'fin.postEntry',
        args: { entryId: 's1', amount: 12, nationalId: rawNationalId },
        dryRunApprovalToken: dryRes.dryRunApprovalToken,
        plane: 'plane-2',
        envelope: makeFlatEnv('team', 'plane-2', { tenantId: piiTenant }),
      },
      { runtime, secret: SECRET }
    );
    const singleUndoToken = execRes.receipt!.undoToken!;
    const txRes = await dispatchResidentMessage(
      {
        id: 'seed-tx',
        type: 'dispatch',
        action: 'transaction',
        steps: [{ toolId: 'fin.postEntry', input: { entryId: 's2', amount: 8 } }],
        args: { autoDryRun: true },
        plane: 'plane-2',
        envelope: makeFlatEnv('team', 'plane-2', { tenantId: piiTenant }),
      },
      { runtime, secret: SECRET }
    );
    const groupUndoToken = txRes.groupUndoToken!;

    // 1. plane-1 tool blocked on execute
    events.length = 0;
    const p1Exec = await dispatchResidentMessage(
      {
        id: 'd1',
        type: 'dispatch',
        action: 'execute',
        toolId: 'host.patchKernel',
        args: { target: 'k' },
        plane: 'plane-2',
        traceparent: TP_MSG,
        envelope: makeFlatEnv('admin', 'plane-2', { tenantId: piiTenant }),
      },
      { runtime, secret: SECRET }
    );
    assert.equal(p1Exec.error?.status, 403);
    assert.equal(events.length, 1);
    assert.equal(events[0]!.errorCode, TAAC_ERROR_CODES.ERR_PLANE_ISOLATION_VIOLATION);
    assert.equal(events[0]!.phase, 'execute');
    assert.equal(events[0]!.traceId, TP_MSG_TRACE_ID);

    // 2. plane-2 tool blocked for user role on execute
    events.length = 0;
    const p2Exec = await dispatchResidentMessage(
      {
        id: 'd2',
        type: 'dispatch',
        action: 'execute',
        toolId: 'fin.postEntry',
        args: { entryId: 'x', amount: 1, nationalId: rawNationalId },
        plane: 'plane-3',
        traceparent: TP_META,
        envelope: makeFlatEnv('user', 'plane-3', { tenantId: piiTenant }),
      },
      { runtime, secret: SECRET }
    );
    assert.equal(p2Exec.error?.status, 403);
    assert.equal(events.length, 1);
    assert.equal(events[0]!.errorCode, TAAC_ERROR_CODES.ERR_RBAC_DENIED);
    assert.equal(events[0]!.phase, 'execute');
    assert.equal(events[0]!.traceId, TP_META_TRACE_ID);

    // 3. team dryRun blocked on admin tool (assertToolPlaneAndRole at dryRun)
    events.length = 0;
    const adminDry = await dispatchResidentMessage(
      {
        id: 'd3',
        type: 'dispatch',
        action: 'dryRun',
        toolId: 'fin.sealLedger',
        args: { period: '2026-Q2' },
        plane: 'plane-2',
        traceparent: TP_OVERRIDE,
        envelope: makeFlatEnv('team', 'plane-2', { tenantId: piiTenant }),
      },
      { runtime, secret: SECRET }
    );
    assert.equal(adminDry.error?.status, 403);
    assert.equal(events.length, 1);
    assert.equal(events[0]!.phase, 'dryRun');
    assert.equal(events[0]!.traceId, TP_OVERRIDE_TRACE_ID);

    // 4. auditor blocked on transaction
    events.length = 0;
    const audTx = await dispatchResidentMessage(
      {
        id: 'd4',
        type: 'dispatch',
        action: 'transaction',
        steps: [{ toolId: 'fin.postEntry', input: { entryId: 'a', amount: 1 } }],
        plane: 'plane-3',
        envelope: makeFlatEnv('auditor', 'plane-3', { tenantId: piiTenant }),
      },
      { runtime, secret: SECRET }
    );
    assert.equal(audTx.error?.status, 403);
    assert.equal(events.length, 1);
    assert.equal(events[0]!.phase, 'transaction');
    assert.equal(events[0]!.toolId, TRANSACTION_GROUP_TOOL_ID);

    // 5. user blocked on transaction with plane-2 step
    events.length = 0;
    const userTx = await dispatchResidentMessage(
      {
        id: 'd5',
        type: 'dispatch',
        action: 'transaction',
        steps: [{ toolId: 'fin.postEntry', input: { entryId: 'u', amount: 1 } }],
        plane: 'plane-3',
        envelope: makeFlatEnv('user', 'plane-3', { tenantId: piiTenant }),
      },
      { runtime, secret: SECRET }
    );
    assert.equal(userTx.error?.status, 403);
    assert.equal(events.length, 1);
    assert.equal(events[0]!.phase, 'transaction');

    // 6. auditor blocked on single active undo token (preserves ACTIVE undoStatus, exact phase & toolId)
    events.length = 0;
    const audUndo = await dispatchResidentMessage(
      {
        id: 'd6',
        type: 'dispatch',
        action: 'undo',
        undoToken: singleUndoToken,
        plane: 'plane-3',
        envelope: makeFlatEnv('auditor', 'plane-3', { tenantId: piiTenant }),
      },
      { runtime, secret: SECRET }
    );
    assert.equal(audUndo.error?.status, 403);
    assert.equal(events.length, 1);
    assert.equal(events[0]!.phase, 'undo');
    assert.equal(events[0]!.toolId, 'fin.postEntry');
    assert.equal(events[0]!.undoStatus, 'ACTIVE');

    // 6b. auditor blocked on group active undo token (reports undo.group & ACTIVE undoStatus)
    events.length = 0;
    const audGroupUndo = await dispatchResidentMessage(
      {
        id: 'd6b',
        type: 'dispatch',
        action: 'undo',
        undoToken: groupUndoToken,
        plane: 'plane-3',
        envelope: makeFlatEnv('auditor', 'plane-3', { tenantId: piiTenant }),
      },
      { runtime, secret: SECRET }
    );
    assert.equal(audGroupUndo.error?.status, 403);
    assert.equal(events.length, 1);
    assert.equal(events[0]!.phase, 'undo.group');
    assert.equal(events[0]!.toolId, TRANSACTION_GROUP_TOOL_ID);
    assert.equal(events[0]!.undoStatus, 'ACTIVE');

    // 6c. auditor blocked on unknown undo token reports toolId 'unknown' & undoStatus null
    events.length = 0;
    const audUnknownUndo = await dispatchResidentMessage(
      {
        id: 'd6c',
        type: 'dispatch',
        action: 'undo',
        undoToken: 'undo_nonexistent_token',
        plane: 'plane-3',
        envelope: makeFlatEnv('auditor', 'plane-3', { tenantId: piiTenant }),
      },
      { runtime, secret: SECRET }
    );
    assert.equal(audUnknownUndo.error?.status, 403);
    assert.equal(events.length, 1);
    assert.equal(events[0]!.phase, 'undo');
    assert.equal(events[0]!.toolId, 'unknown');
    assert.equal(events[0]!.undoStatus, null);

    // 6d. auditor blocked on cross-tenant undo token does not leak other tenant toolId or status
    events.length = 0;
    const audCrossUndo = await dispatchResidentMessage(
      {
        id: 'd6d',
        type: 'dispatch',
        action: 'undo',
        undoToken: singleUndoToken,
        plane: 'plane-3',
        envelope: makeFlatEnv('auditor', 'plane-3', { tenantId: 'other-tenant' }),
      },
      { runtime, secret: SECRET }
    );
    assert.equal(audCrossUndo.error?.status, 403);
    assert.equal(events.length, 1);
    assert.equal(events[0]!.phase, 'undo');
    assert.equal(events[0]!.toolId, 'unknown');
    assert.equal(events[0]!.undoStatus, null);

    // 7. user blocked on single undo for plane-2 tool (preserves ACTIVE undoStatus)
    events.length = 0;
    const userSingleUndo = await dispatchResidentMessage(
      {
        id: 'd7',
        type: 'dispatch',
        action: 'undo',
        undoToken: singleUndoToken,
        plane: 'plane-3',
        envelope: makeFlatEnv('user', 'plane-3', { tenantId: piiTenant }),
      },
      { runtime, secret: SECRET }
    );
    assert.equal(userSingleUndo.error?.status, 403);
    assert.equal(events.length, 1);
    assert.equal(events[0]!.phase, 'undo');
    assert.equal(events[0]!.undoStatus, 'ACTIVE');

    // 8. user blocked on group undo containing plane-2 step (preserves ACTIVE undoStatus)
    events.length = 0;
    const userGroupUndo = await dispatchResidentMessage(
      {
        id: 'd8',
        type: 'dispatch',
        action: 'undo',
        undoToken: groupUndoToken,
        plane: 'plane-3',
        envelope: makeFlatEnv('user', 'plane-3', { tenantId: piiTenant }),
      },
      { runtime, secret: SECRET }
    );
    assert.equal(userGroupUndo.error?.status, 403);
    assert.equal(events.length, 1);
    assert.equal(events[0]!.phase, 'undo.group');
    assert.equal(events[0]!.toolId, TRANSACTION_GROUP_TOOL_ID);
    assert.equal(events[0]!.undoStatus, 'ACTIVE');

    // Zero raw PII or credentials leaked into any emitted event (check across last batch)
    assert.equal(JSON.stringify(events).includes(rawNationalId), false);
    assert.equal(JSON.stringify(events).includes('secret-token-value-1234567890'), false);

    // describe does not emit a blocked execution event
    events.length = 0;
    const descDenied = await dispatchResidentMessage(
      {
        id: 'd9',
        type: 'dispatch',
        action: 'describe',
        toolId: 'host.patchKernel',
        plane: 'plane-2',
        envelope: makeFlatEnv('admin', 'plane-2', { tenantId: piiTenant }),
      },
      { runtime, secret: SECRET }
    );
    assert.equal(descDenied.error?.status, 403);
    assert.equal(events.length, 0);

    assert.equal(tel.spansStarted(), tel.spansEnded());
  });
});
