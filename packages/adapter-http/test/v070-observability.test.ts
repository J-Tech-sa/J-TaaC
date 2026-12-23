// SPDX-License-Identifier: Apache-2.0
/**
 * @j-tech-sa/taac-http — Observability, W3C traceparent & Blocked-Execution Events Suite
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  z,
  defineTool,
  pii,
  createRegistry,
  createRuntime,
  InMemoryUndoLedger,
  TRANSACTION_GROUP_TOOL_ID,
  type ExecutionEvent,
  type TelemetryPort,
  type ToolProgressEvent,
} from '@j-tech-sa/taac';
import {
  createHttpAdapter,
  createTaacClient,
  createRestProxyPort,
  defineHttpProxyTool,
  REST_PROXY_PORT,
} from '../src/index.ts';

const TP_HEADER = '00-11111111111111111111111111111111-aaaaaaaaaaaaaaaa-01';
const TP_HEADER_TRACE_ID = '11111111111111111111111111111111';
const TP_HEADER_PARENT_ID = 'aaaaaaaaaaaaaaaa';

const TP_CUSTOM = '00-22222222222222222222222222222222-bbbbbbbbbbbbbbbb-01';
const TP_CUSTOM_TRACE_ID = '22222222222222222222222222222222';
const TP_CUSTOM_PARENT_ID = 'bbbbbbbbbbbbbbbb';

const TP_CLIENT_DEFAULT = '00-33333333333333333333333333333333-cccccccccccccccc-01';
const TP_CLIENT_DEFAULT_TRACE_ID = '33333333333333333333333333333333';
const TP_CLIENT_DEFAULT_PARENT_ID = 'cccccccccccccccc';

const TP_OVERRIDE = '00-44444444444444444444444444444444-dddddddddddddddd-01';
const TP_OVERRIDE_TRACE_ID = '44444444444444444444444444444444';
const TP_OVERRIDE_PARENT_ID = 'dddddddddddddddd';

const MALFORMED_TP = 'INVALID-TRACEPARENT-1098765432';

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

async function createHttpFixture(options?: {
  contextFactoryTraceparent?: string | undefined;
}) {
  const events: ExecutionEvent[] = [];
  const tel = createCountingTelemetry();
  const state = new Map<string, number>();

  const updateItem = defineTool({
    id: 'inv.updateStock',
    version: '1.0.0',
    summary: 'Update stock quantity',
    mutates: true,
    policy: { minRole: 'team', requireDryRunBeforeExecute: true },
    input: z.object({
      sku: z.string(),
      qty: z.number().int(),
      nationalId: pii(z.string(), { category: 'national_id' }).optional(),
    }),
    output: z.object({ sku: z.string(), qty: z.number() }),
    dryRun: async (input, ctx) => ({
      canExecute: true,
      reversible: true,
      preconditionStateHash: await ctx.computeStateHash(input),
    }),
    execute: async (input, ctx) => {
      const prev = state.get(input.sku) ?? 0;
      state.set(input.sku, input.qty);
      await ctx.reportProgress?.({ step: 'write', current: 1, total: 1, percent: 100 });
      return {
        data: { sku: input.sku, qty: input.qty },
        undoPayload: { sku: input.sku, prev },
      };
    },
    undo: async (payload: { sku: string; prev: number }) => {
      if (payload.prev === 0) state.delete(payload.sku);
      else state.set(payload.sku, payload.prev);
    },
    goldenTests: [
      {
        name: 'boot-update',
        mockPorts: () => ({ computeStateHash: () => JSON.stringify([...state.entries()]) }),
        input: { sku: 'boot-1', qty: 5 },
        expectOutput: (o) => o.qty === 5,
        verifyUndo: true,
      },
    ],
  });

  const tools = [updateItem] as const;
  const registry = await createRegistry(tools);
  state.clear();

  const runtime = createRuntime({
    registry,
    undoLedger: new InMemoryUndoLedger(),
    systemSecret: 'http-obs-test-secret-key-32bytes',
    telemetry: tel.telemetry,
    onExecutionEvent: (ev) => {
      events.push(ev);
    },
  });

  const app = createHttpAdapter(runtime, {
    allowUnverifiedClaimsForDev: true,
    defaultTenantId: 'tenant-http',
    defaultCallerId: 'caller-http',
    defaultCallerRole: 'team',
    ...(options?.contextFactoryTraceparent !== undefined
      ? {
          contextFactory: () => ({
            traceparent: options.contextFactoryTraceparent,
          }),
        }
      : {}),
  });

  return { tools, runtime, app, events, tel, state };
}

describe('@j-tech-sa/taac-http Observability & W3C traceparent', () => {
  it('propagates valid traceparent and ignores malformed values across dry-run, execute, NDJSON stream, transactions, and undo', async () => {
    const { tools, app, events, tel } = await createHttpFixture();
    const client = createTaacClient<typeof tools>('http://localhost', {
      fetch: (input, init) => Promise.resolve(app.request(input as string, init)),
      callerRole: 'team',
      recipient: 'ai',
      traceparent: TP_CLIENT_DEFAULT,
    });

    // 1. dry-run uses default client traceparent
    const dry = await client.dryRun('inv.updateStock', { sku: 'A1', qty: 10 });
    assert.ok(dry.dryRunApprovalToken);
    assert.equal(events.at(-1)?.phase, 'dryRun');
    assert.equal(events.at(-1)?.traceId, TP_CLIENT_DEFAULT_TRACE_ID);
    assert.equal(events.at(-1)?.parentSpanId, TP_CLIENT_DEFAULT_PARENT_ID);
    assert.equal(events.at(-1)?.undoStatus, null);

    // 2. execute overrides with per-request traceparent
    const exec = await client.execute(
      'inv.updateStock',
      { sku: 'A1', qty: 10 },
      { dryRunApprovalToken: dry.dryRunApprovalToken, traceparent: TP_OVERRIDE }
    );
    assert.ok(exec.undoToken);
    assert.equal(events.at(-1)?.phase, 'execute');
    assert.equal(events.at(-1)?.traceId, TP_OVERRIDE_TRACE_ID);
    assert.equal(events.at(-1)?.parentSpanId, TP_OVERRIDE_PARENT_ID);
    assert.equal(events.at(-1)?.undoStatus, 'ACTIVE');

    // 3. NDJSON stream propagates traceparent
    const dry2 = await client.dryRun('inv.updateStock', { sku: 'A2', qty: 20 });
    const progress: ToolProgressEvent[] = [];
    const streamExec = await client.executeStream(
      'inv.updateStock',
      { sku: 'A2', qty: 20 },
      {
        format: 'ndjson',
        dryRunApprovalToken: dry2.dryRunApprovalToken,
        traceparent: TP_HEADER,
        onProgress: (ev) => progress.push(ev),
      }
    );
    assert.equal(streamExec.data.qty, 20);
    assert.equal(progress.length, 1);
    assert.equal(events.at(-1)?.phase, 'execute');
    assert.equal(events.at(-1)?.traceId, TP_HEADER_TRACE_ID);
    assert.equal(events.at(-1)?.parentSpanId, TP_HEADER_PARENT_ID);

    // 4. transactions propagate traceparent to both outer and child spans
    events.length = 0;
    const tx = await client.executeTransaction(
      [{ toolId: 'inv.updateStock', input: { sku: 'A3', qty: 30 } }],
      { autoDryRun: true, traceparent: TP_HEADER }
    );
    assert.ok(tx.groupUndoToken);
    const txEvent = events.find((e) => e.phase === 'transaction');
    const childExecEvent = events.find((e) => e.phase === 'execute');
    assert.ok(txEvent);
    assert.ok(childExecEvent);
    assert.equal(txEvent.traceId, TP_HEADER_TRACE_ID);
    assert.equal(txEvent.parentSpanId, TP_HEADER_PARENT_ID);
    assert.equal(childExecEvent.traceId, TP_HEADER_TRACE_ID);
    assert.equal(childExecEvent.parentSpanId, TP_HEADER_PARENT_ID);

    // 5. undo propagates traceparent
    events.length = 0;
    const undone = await client.undo(exec.undoToken!, { traceparent: TP_OVERRIDE });
    assert.equal(undone.status, 'UNDONE');
    assert.equal(events.at(-1)?.phase, 'undo');
    assert.equal(events.at(-1)?.traceId, TP_OVERRIDE_TRACE_ID);
    assert.equal(events.at(-1)?.parentSpanId, TP_OVERRIDE_PARENT_ID);
    assert.equal(events.at(-1)?.undoStatus, 'UNDONE');

    // 6. malformed traceparent is silently ignored and never echoed
    events.length = 0;
    await client.dryRun('inv.updateStock', { sku: 'A4', qty: 1 }, { traceparent: MALFORMED_TP });
    const badEv = events.at(-1)!;
    assert.match(badEv.traceId, /^[0-9a-f]{32}$/);
    assert.notEqual(badEv.traceId, '0'.repeat(32));
    assert.equal(badEv.parentSpanId, undefined);
    assert.equal(JSON.stringify(badEv).includes(MALFORMED_TP), false);

    assert.equal(tel.spansStarted(), tel.spansEnded());
  });

  it('gives contextFactory traceparent precedence over HTTP header and falls back when custom traceparent is malformed', async () => {
    const customWin = await createHttpFixture({ contextFactoryTraceparent: TP_CUSTOM });
    const res1 = await customWin.app.request('http://localhost/taac/tools/inv.updateStock/dry-run', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        traceparent: TP_HEADER,
      },
      body: JSON.stringify({ sku: 'C1', qty: 2 }),
    });
    assert.equal(res1.status, 200);
    assert.equal(customWin.events.at(-1)?.traceId, TP_CUSTOM_TRACE_ID);
    assert.equal(customWin.events.at(-1)?.parentSpanId, TP_CUSTOM_PARENT_ID);

    const customBad = await createHttpFixture({ contextFactoryTraceparent: MALFORMED_TP });
    const res2 = await customBad.app.request('http://localhost/taac/tools/inv.updateStock/dry-run', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        traceparent: TP_HEADER,
      },
      body: JSON.stringify({ sku: 'C2', qty: 3 }),
    });
    assert.equal(res2.status, 200);
    assert.equal(customBad.events.at(-1)?.traceId, TP_HEADER_TRACE_ID);
    assert.equal(customBad.events.at(-1)?.parentSpanId, TP_HEADER_PARENT_ID);
  });

  it('forwards validated traceparent through RestProxyPort and defineHttpProxyTool while omitting malformed headers', async () => {
    const capturedHeaders: Array<string | null> = [];
    const proxyPort = createRestProxyPort({
      allowedHosts: ['127.0.0.1'],
      fetch: async (_url, init) => {
        const h = new Headers(init?.headers);
        capturedHeaders.push(h.get('traceparent'));
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      },
    });

    await proxyPort.request({
      method: 'GET',
      baseUrl: 'http://127.0.0.1:4555',
      pathTemplate: '/status',
      traceparent: `  ${TP_HEADER}  `,
    });
    await proxyPort.request({
      method: 'GET',
      baseUrl: 'http://127.0.0.1:4555',
      pathTemplate: '/status',
      traceparent: MALFORMED_TP,
    });
    await proxyPort.request({
      method: 'GET',
      baseUrl: 'http://127.0.0.1:4555',
      pathTemplate: '/status',
      headers: { traceparent: TP_CUSTOM },
      traceparent: TP_HEADER,
    });

    assert.deepEqual(capturedHeaders, [TP_HEADER, null, TP_CUSTOM]);

    capturedHeaders.length = 0;
    const proxyTool = defineHttpProxyTool({
      id: 'proxy.ping',
      summary: 'Ping upstream service',
      method: 'GET',
      baseUrl: 'http://127.0.0.1:4555',
      path: '/ping',
      input: z.object({}),
      output: z.object({ ok: z.boolean() }),
      goldenTests: [
        {
          name: 'boot-proxy',
          mockPorts: () => ({
            restProxy: {
              request: async () => ({
                status: 200,
                ok: true,
                url: 'http://127.0.0.1:4555/ping',
                headers: {},
                data: { ok: true },
              }),
            },
          }),
          input: {},
          expectOutput: (o) => o.ok === true,
        },
      ],
    });

    const registry = await createRegistry([proxyTool]);
    const runtime = createRuntime({
      registry,
      ports: { [REST_PROXY_PORT.id]: proxyPort },
      undoLedger: new InMemoryUndoLedger(),
      systemSecret: 'http-proxy-trace-secret-key-32bb',
    });
    const app = createHttpAdapter(runtime, {
      allowUnverifiedClaimsForDev: true,
      defaultCallerRole: 'user',
    });

    const okRes = await app.request('http://localhost/taac/tools/proxy.ping/execute', {
      method: 'POST',
      headers: { 'content-type': 'application/json', traceparent: TP_OVERRIDE },
      body: JSON.stringify({}),
    });
    assert.equal(okRes.status, 200);

    const badRes = await app.request('http://localhost/taac/tools/proxy.ping/execute', {
      method: 'POST',
      headers: { 'content-type': 'application/json', traceparent: MALFORMED_TP },
      body: JSON.stringify({}),
    });
    assert.equal(badRes.status, 200);
    assert.deepEqual(capturedHeaders, [TP_OVERRIDE, null]);
  });

  it('emits exactly one 403 ExecutionEvent across execute, transaction, and undo denials with zero double emission', async () => {
    const { app, events, tel, runtime } = await createHttpFixture();

    // Prepare an active undo token as team in tenant-http
    const dryRes = await app.request('http://localhost/taac/tools/inv.updateStock/dry-run', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-caller-role': 'team', 'x-tenant-id': 'tenant-http' },
      body: JSON.stringify({ sku: 'S1', qty: 5 }),
    });
    const dryBody = (await dryRes.json()) as { dryRunApprovalToken: string };
    const execRes = await app.request('http://localhost/taac/tools/inv.updateStock/execute', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-caller-role': 'team',
        'x-tenant-id': 'tenant-http',
        'x-dryrun-approval-token': dryBody.dryRunApprovalToken,
      },
      body: JSON.stringify({ sku: 'S1', qty: 5 }),
    });
    const execBody = (await execRes.json()) as { undoToken: string };
    assert.ok(execBody.undoToken);

    // 1. execute RBAC denial (user calling team mutating tool)
    events.length = 0;
    const execDenied = await app.request('http://localhost/taac/tools/inv.updateStock/execute', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-caller-role': 'user',
        'x-tenant-id': 'tenant-http',
        traceparent: TP_HEADER,
      },
      body: JSON.stringify({ sku: 'S2', qty: 9 }),
    });
    assert.equal(execDenied.status, 403);
    assert.equal(events.length, 1);
    assert.equal(events[0]!.phase, 'execute');
    assert.equal(events[0]!.statusCode, 403);
    assert.equal(events[0]!.undoStatus, null);
    assert.equal(events[0]!.traceId, TP_HEADER_TRACE_ID);

    // 2. transaction auditor denial
    events.length = 0;
    const txDenied = await app.request('http://localhost/taac/transactions', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-caller-role': 'auditor',
        'x-tenant-id': 'tenant-http',
        traceparent: TP_CUSTOM,
      },
      body: JSON.stringify({ steps: [{ toolId: 'inv.updateStock', input: { sku: 'S2', qty: 1 } }] }),
    });
    assert.equal(txDenied.status, 403);
    assert.equal(events.length, 1);
    assert.equal(events[0]!.phase, 'transaction');
    assert.equal(events[0]!.toolId, TRANSACTION_GROUP_TOOL_ID);
    assert.equal(events[0]!.statusCode, 403);
    assert.equal(events[0]!.undoStatus, null);
    assert.equal(events[0]!.traceId, TP_CUSTOM_TRACE_ID);

    // 3. undo auditor denial with active token (proves token stays ACTIVE and emits once)
    events.length = 0;
    const undoAudWithToken = await app.request('http://localhost/taac/undo', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-caller-role': 'auditor',
        'x-tenant-id': 'tenant-http',
        traceparent: TP_OVERRIDE,
      },
      body: JSON.stringify({ undoToken: execBody.undoToken }),
    });
    assert.equal(undoAudWithToken.status, 403);
    assert.equal(events.length, 1);
    assert.equal(events[0]!.phase, 'undo');
    assert.equal(events[0]!.statusCode, 403);
    assert.equal(events[0]!.undoStatus, 'ACTIVE');
    assert.equal(events[0]!.traceId, TP_OVERRIDE_TRACE_ID);

    // 4. undo auditor denial without token emits once with undoStatus: null
    events.length = 0;
    const undoAudNoToken = await app.request('http://localhost/taac/undo', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-caller-role': 'auditor',
        'x-tenant-id': 'tenant-http',
      },
      body: JSON.stringify({}),
    });
    assert.equal(undoAudNoToken.status, 403);
    assert.equal(events.length, 1);
    assert.equal(events[0]!.phase, 'undo');
    assert.equal(events[0]!.statusCode, 403);
    assert.equal(events[0]!.undoStatus, null);

    // 5. undo RBAC denial (user role on team undo token) emits once
    events.length = 0;
    const undoUserDenied = await app.request('http://localhost/taac/undo', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-caller-role': 'user',
        'x-tenant-id': 'tenant-http',
      },
      body: JSON.stringify({ undoToken: execBody.undoToken }),
    });
    assert.equal(undoUserDenied.status, 403);
    assert.equal(events.length, 1);
    assert.equal(events[0]!.statusCode, 403);
    assert.equal(events[0]!.undoStatus, 'ACTIVE');

    // 6. Token remains ACTIVE in ledger after all denials
    const rec = await runtime.undoLedger?.getUndoRecord(execBody.undoToken);
    assert.equal(rec?.status, 'ACTIVE');
    assert.equal(tel.spansStarted(), tel.spansEnded());
  });

  it('keeps packages/adapter-http/src/client.ts completely free of node:* imports', () => {
    const clientPath = fileURLToPath(new URL('../src/client.ts', import.meta.url));
    const source = fs.readFileSync(clientPath, 'utf8');
    assert.equal(/(?:from|import\s*\(|require\s*\(|getBuiltinModule\s*\()\s*['"]node:/.test(source), false);
  });
});
