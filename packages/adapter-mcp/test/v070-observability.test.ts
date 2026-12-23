// SPDX-License-Identifier: Apache-2.0
/**
 * @j-tech-sa/taac-mcp — Observability, W3C traceparent Precedence & Blocked-Execution Events Suite
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { z } from 'zod';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import {
  defineTool,
  createRegistry,
  createRuntime,
  InMemoryUndoLedger,
  TAAC_ERROR_CODES,
  type ExecutionEvent,
  type Role,
  type TelemetryPort,
} from '@j-tech-sa/taac';
import { createMcpAdapter, createMcpStreamableHttpHandler } from '../src/index.ts';

if (!globalThis.crypto || !(globalThis.crypto as { subtle?: unknown }).subtle) {
  (globalThis as unknown as { crypto: unknown }).crypto = webcrypto;
}

const TP_FACTORY = '00-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-1111111111111111-01';
const TP_FACTORY_TRACE_ID = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const TP_FACTORY_PARENT_ID = '1111111111111111';

const TP_HEADER = '00-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb-2222222222222222-01';
const TP_HEADER_TRACE_ID = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const TP_HEADER_PARENT_ID = '2222222222222222';

const TP_META = '00-cccccccccccccccccccccccccccccccc-3333333333333333-01';
const TP_META_TRACE_ID = 'cccccccccccccccccccccccccccccccc';
const TP_META_PARENT_ID = '3333333333333333';

const MALFORMED_TP = 'BAD-TRACEPARENT-1088776655';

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

async function createMcpFixture() {
  const events: ExecutionEvent[] = [];
  const tel = createCountingTelemetry();
  const state = new Map<string, number>();

  const updateOrder = defineTool({
    id: 'orders.update',
    version: '1.0.0',
    summary: 'Update order amount',
    mutates: true,
    policy: { minRole: 'team', requireDryRunBeforeExecute: true },
    input: z.object({ orderId: z.string(), amount: z.number() }),
    output: z.object({ orderId: z.string(), amount: z.number() }),
    dryRun: async (input, ctx) => ({
      canExecute: true,
      reversible: true,
      preconditionStateHash: await ctx.computeStateHash(input),
    }),
    execute: async (input) => {
      const prev = state.get(input.orderId) ?? 0;
      state.set(input.orderId, input.amount);
      return {
        data: { orderId: input.orderId, amount: input.amount },
        undoPayload: { orderId: input.orderId, prev },
      };
    },
    undo: async (p: { orderId: string; prev: number }) => {
      if (p.prev === 0) state.delete(p.orderId);
      else state.set(p.orderId, p.prev);
    },
    goldenTests: [
      {
        name: 'boot-order',
        mockPorts: () => ({ computeStateHash: () => JSON.stringify([...state.entries()]) }),
        input: { orderId: 'o-boot', amount: 10 },
        expectOutput: (o) => o.amount === 10,
        verifyUndo: true,
      },
    ],
  });

  const stepUpTool = defineTool({
    id: 'vault.approveTransfer',
    version: '1.0.0',
    summary: 'Approve sensitive transfer',
    mutates: false,
    policy: {
      minRole: 'team',
      requiresStepUp: true,
      stepUpReason: 'Supervisor sign-off required',
    },
    input: z.object({ ref: z.string() }),
    output: z.object({ approved: z.boolean() }),
    execute: async () => ({ data: { approved: true } }),
    goldenTests: [
      {
        name: 'boot-approve',
        input: { ref: 'boot-r1' },
        expectOutput: (o) => o.approved === true,
      },
    ],
  });

  const irreversibleTool = defineTool({
    id: 'ledger.finalizeYear',
    version: '1.0.0',
    summary: 'Finalize fiscal year irreversibly',
    mutates: true,
    irreversibleReason: 'Statutory fiscal year seal cannot be undone',
    policy: { minRole: 'team', requireDryRunBeforeExecute: true },
    input: z.object({ year: z.number().int() }),
    output: z.object({ sealed: z.boolean() }),
    dryRun: async (input, ctx) => ({
      canExecute: true,
      reversible: false,
      irreversibleReason: 'Statutory fiscal year seal cannot be undone',
      preconditionStateHash: await ctx.computeStateHash(input),
    }),
    execute: async () => ({ data: { sealed: true } }),
    goldenTests: [
      {
        name: 'boot-seal',
        input: { year: 2026 },
        expectOutput: (o) => o.sealed === true,
      },
    ],
  });

  const registry = await createRegistry([updateOrder, stepUpTool, irreversibleTool]);
  state.clear();

  const runtime = createRuntime({
    registry,
    undoLedger: new InMemoryUndoLedger(),
    systemSecret: 'mcp-obs-test-secret-key-32-bytes',
    telemetry: tel.telemetry,
    onExecutionEvent: (ev) => {
      events.push(ev);
    },
  });

  return { runtime, events, tel };
}

async function callHttpMcpTool(
  handler: (req: Request) => Promise<Response>,
  name: string,
  args: Record<string, unknown>,
  opts?: { headers?: Record<string, string>; meta?: Record<string, unknown> }
): Promise<Record<string, unknown>> {
  const res = await handler(
    new Request('http://localhost/mcp', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        ...(opts?.headers ?? {}),
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name,
          arguments: args,
          ...(opts?.meta ? { _meta: opts.meta } : {}),
        },
      }),
    })
  );
  assert.equal(res.status, 200);
  const body = (await res.json()) as { result: Record<string, unknown> };
  return body.result;
}

describe('@j-tech-sa/taac-mcp Observability & W3C traceparent', () => {
  it('enforces traceparent precedence contextFactory > HTTP header > _meta.traceparent and ignores malformed inputs', async () => {
    const { runtime, events, tel } = await createMcpFixture();

    // 1. InMemory / stdio transport: _meta.traceparent vs contextFactory
    let factoryTp: string | undefined;
    const adapter = createMcpAdapter(runtime, {
      mode: 'both',
      contextFactory: () => ({
        tenantId: 'tenant-mcp',
        callerId: 'caller-mcp',
        callerRole: 'team',
        ...(factoryTp !== undefined ? { traceparent: factoryTp } : {}),
      }),
    });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'obs-test', version: '1.0.0' });
    await adapter.connect(serverTransport);
    await client.connect(clientTransport);

    try {
      // _meta.traceparent applied when contextFactory omits traceparent
      await client.callTool({
        name: 'taac_dry_run',
        arguments: { toolId: 'orders.update', input: { orderId: 'o1', amount: 1 } },
        _meta: { traceparent: TP_META },
      });
      assert.equal(events.at(-1)?.traceId, TP_META_TRACE_ID);
      assert.equal(events.at(-1)?.parentSpanId, TP_META_PARENT_ID);

      // contextFactory overrides _meta.traceparent
      factoryTp = TP_FACTORY;
      await client.callTool({
        name: 'taac_dry_run',
        arguments: { toolId: 'orders.update', input: { orderId: 'o2', amount: 2 } },
        _meta: { traceparent: TP_META },
      });
      assert.equal(events.at(-1)?.traceId, TP_FACTORY_TRACE_ID);
      assert.equal(events.at(-1)?.parentSpanId, TP_FACTORY_PARENT_ID);

      // malformed contextFactory falls back to valid _meta.traceparent
      factoryTp = MALFORMED_TP;
      await client.callTool({
        name: 'taac_dry_run',
        arguments: { toolId: 'orders.update', input: { orderId: 'o3', amount: 3 } },
        _meta: { traceparent: TP_META },
      });
      assert.equal(events.at(-1)?.traceId, TP_META_TRACE_ID);
      assert.equal(events.at(-1)?.parentSpanId, TP_META_PARENT_ID);

      // malformed _meta.traceparent ignored cleanly without echo
      factoryTp = undefined;
      await client.callTool({
        name: 'taac_dry_run',
        arguments: { toolId: 'orders.update', input: { orderId: 'o4', amount: 4 } },
        _meta: { traceparent: MALFORMED_TP },
      });
      assert.match(events.at(-1)!.traceId, /^[0-9a-f]{32}$/);
      assert.equal(events.at(-1)?.parentSpanId, undefined);
      assert.equal(JSON.stringify(events.at(-1)).includes(MALFORMED_TP), false);
    } finally {
      await client.close();
      await adapter.close();
    }

    // 2. Streamable HTTP transport: contextFactory > HTTP header > _meta.traceparent
    let httpFactoryTp: string | undefined;
    const handler = createMcpStreamableHttpHandler(runtime, {
      stateful: false,
      enableJsonResponse: true,
      contextFactory: () => ({
        tenantId: 'tenant-http-mcp',
        callerId: 'caller-http-mcp',
        callerRole: 'team',
        ...(httpFactoryTp !== undefined ? { traceparent: httpFactoryTp } : {}),
      }),
    });

    try {
      // HTTP header wins over _meta.traceparent
      events.length = 0;
      await callHttpMcpTool(
        handler,
        'taac_dry_run',
        { toolId: 'orders.update', input: { orderId: 'h1', amount: 5 } },
        { headers: { traceparent: TP_HEADER }, meta: { traceparent: TP_META } }
      );
      assert.equal(events.at(-1)?.traceId, TP_HEADER_TRACE_ID);
      assert.equal(events.at(-1)?.parentSpanId, TP_HEADER_PARENT_ID);

      // contextFactory wins over BOTH HTTP header and _meta.traceparent
      httpFactoryTp = TP_FACTORY;
      events.length = 0;
      await callHttpMcpTool(
        handler,
        'taac_dry_run',
        { toolId: 'orders.update', input: { orderId: 'h2', amount: 6 } },
        { headers: { traceparent: TP_HEADER }, meta: { traceparent: TP_META } }
      );
      assert.equal(events.at(-1)?.traceId, TP_FACTORY_TRACE_ID);
      assert.equal(events.at(-1)?.parentSpanId, TP_FACTORY_PARENT_ID);

      // malformed HTTP header falls back to valid _meta.traceparent
      httpFactoryTp = undefined;
      events.length = 0;
      await callHttpMcpTool(
        handler,
        'taac_dry_run',
        { toolId: 'orders.update', input: { orderId: 'h3', amount: 7 } },
        { headers: { traceparent: MALFORMED_TP }, meta: { traceparent: TP_META } }
      );
      assert.equal(events.at(-1)?.traceId, TP_META_TRACE_ID);
      assert.equal(events.at(-1)?.parentSpanId, TP_META_PARENT_ID);

      // malformed HTTP header and no _meta produces fresh valid traceId
      events.length = 0;
      await callHttpMcpTool(
        handler,
        'taac_dry_run',
        { toolId: 'orders.update', input: { orderId: 'h4', amount: 8 } },
        { headers: { traceparent: MALFORMED_TP } }
      );
      assert.match(events.at(-1)!.traceId, /^[0-9a-f]{32}$/);
      assert.equal(events.at(-1)?.parentSpanId, undefined);
      assert.equal(JSON.stringify(events.at(-1)).includes(MALFORMED_TP), false);
    } finally {
      await handler.closeAll();
    }

    assert.equal(tel.spansStarted(), tel.spansEnded());
  });

  it('emits exactly one 403 ExecutionEvent for RBAC, auditor, undo, step-up decline, and irreversible decline', async () => {
    const { runtime, events, tel } = await createMcpFixture();
    let role: Role = 'team';
    let tenantId = 'tenant-mcp-auth';
    let elicitConfirmed = false;

    const adapter = createMcpAdapter(runtime, {
      mode: 'both',
      contextFactory: () => ({
        tenantId,
        callerId: 'caller-auth',
        callerRole: role,
        recipient: 'mcp',
      }),
      onElicitConfirmation: async () => elicitConfirmed,
    });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'obs-auth-test', version: '1.0.0' });
    await adapter.connect(serverTransport);
    await client.connect(clientTransport);

    try {
      // Seed one active undoToken as team
      const dryRes = await client.callTool({
        name: 'taac_dry_run',
        arguments: { toolId: 'orders.update', input: { orderId: 'seed-1', amount: 50 } },
      });
      const dryPayload = JSON.parse((dryRes.content as Array<{ text: string }>)[0]!.text) as {
        dryRunApprovalToken: string;
      };
      const execRes = await client.callTool({
        name: 'taac_execute',
        arguments: {
          toolId: 'orders.update',
          input: { orderId: 'seed-1', amount: 50 },
          dryRunApprovalToken: dryPayload.dryRunApprovalToken,
        },
      });
      const execPayload = JSON.parse((execRes.content as Array<{ text: string }>)[0]!.text) as {
        undoToken: string;
      };
      assert.ok(execPayload.undoToken);

      // 1. taac_execute RBAC denial (user role on team tool)
      role = 'user';
      events.length = 0;
      const userExec = await client.callTool({
        name: 'taac_execute',
        arguments: { toolId: 'orders.update', input: { orderId: 'u1', amount: 1 } },
        _meta: { traceparent: TP_META },
      });
      assert.equal(userExec.isError, true);
      assert.equal(events.length, 1);
      assert.equal(events[0]!.phase, 'execute');
      assert.equal(events[0]!.statusCode, 403);
      assert.equal(events[0]!.undoStatus, null);
      assert.equal(events[0]!.traceId, TP_META_TRACE_ID);

      // 2. direct mutating tool call by auditor
      role = 'auditor';
      events.length = 0;
      const audDirect = await client.callTool({
        name: 'orders.update',
        arguments: { orderId: 'a1', amount: 2 },
        _meta: { traceparent: TP_HEADER },
      });
      assert.equal(audDirect.isError, true);
      assert.equal(events.length, 1);
      assert.equal(events[0]!.phase, 'execute');
      assert.equal(events[0]!.toolId, 'orders.update');
      assert.equal(events[0]!.statusCode, 403);
      assert.equal(events[0]!.undoStatus, null);
      assert.equal(events[0]!.traceId, TP_HEADER_TRACE_ID);

      // 3. taac_undo by auditor with active token preserves ACTIVE undoStatus
      events.length = 0;
      const audUndo = await client.callTool({
        name: 'taac_undo',
        arguments: { undoToken: execPayload.undoToken },
        _meta: { traceparent: TP_META },
      });
      assert.equal(audUndo.isError, true);
      assert.equal(events.length, 1);
      assert.equal(events[0]!.phase, 'undo');
      assert.equal(events[0]!.statusCode, 403);
      assert.equal(events[0]!.undoStatus, 'ACTIVE');
      assert.equal(events[0]!.traceId, TP_META_TRACE_ID);

      // 4. taac_undo by auditor without token emits once with undoStatus: null
      events.length = 0;
      const audUndoEmpty = await client.callTool({
        name: 'taac_undo',
        arguments: { undoToken: '' },
      });
      assert.equal(audUndoEmpty.isError, true);
      assert.equal(events.length, 1);
      assert.equal(events[0]!.statusCode, 403);
      assert.equal(events[0]!.undoStatus, null);

      // 5. taac_undo cross-tenant denial emits once with undoStatus: 'ACTIVE'
      role = 'team';
      tenantId = 'other-tenant';
      events.length = 0;
      const crossUndo = await client.callTool({
        name: 'taac_undo',
        arguments: { undoToken: execPayload.undoToken },
      });
      assert.equal(crossUndo.isError, true);
      assert.equal(events.length, 1);
      assert.equal(events[0]!.statusCode, 403);
      assert.equal(events[0]!.undoStatus, 'ACTIVE');

      // 6. Step-up confirmation declined emits once
      tenantId = 'tenant-mcp-auth';
      elicitConfirmed = false;
      events.length = 0;
      const stepUpDeclined = await client.callTool({
        name: 'taac_execute',
        arguments: { toolId: 'vault.approveTransfer', input: { ref: 'r-deny' } },
        _meta: { traceparent: TP_META },
      });
      assert.equal(stepUpDeclined.isError, true);
      assert.equal(events.length, 1);
      assert.equal(events[0]!.statusCode, 403);
      assert.equal(events[0]!.errorCode, TAAC_ERROR_CODES.ERR_RBAC_DENIED);
      assert.equal(events[0]!.traceId, TP_META_TRACE_ID);

      // 7. Irreversible confirmation declined emits once
      const irrevDry = await client.callTool({
        name: 'taac_dry_run',
        arguments: { toolId: 'ledger.finalizeYear', input: { year: 2026 } },
      });
      const irrevDryBody = JSON.parse((irrevDry.content as Array<{ text: string }>)[0]!.text) as {
        dryRunApprovalToken: string;
      };
      events.length = 0;
      const irrevDeclined = await client.callTool({
        name: 'taac_execute',
        arguments: {
          toolId: 'ledger.finalizeYear',
          input: { year: 2026 },
          dryRunApprovalToken: irrevDryBody.dryRunApprovalToken,
        },
        _meta: { traceparent: TP_HEADER },
      });
      assert.equal(irrevDeclined.isError, true);
      assert.equal(events.length, 1);
      assert.equal(events[0]!.statusCode, 403);
      assert.equal(events[0]!.errorCode, TAAC_ERROR_CODES.ERR_DRYRUN_TOKEN_INVALID);
      assert.equal(events[0]!.traceId, TP_HEADER_TRACE_ID);

      // 8. Transaction step RBAC denial emits once
      role = 'user';
      events.length = 0;
      const txStepDenied = await client.callTool({
        name: 'taac_execute',
        arguments: { steps: [{ toolId: 'orders.update', input: { orderId: 'tx1', amount: 1 } }] },
      });
      assert.equal(txStepDenied.isError, true);
      assert.equal(events.length, 1);
      assert.equal(events[0]!.statusCode, 403);
      assert.equal(events[0]!.phase, 'execute');

      const seededRec = await runtime.undoLedger?.getUndoRecord(execPayload.undoToken);
      assert.equal(seededRec?.status, 'ACTIVE');
      assert.equal(tel.spansStarted(), tel.spansEnded());
    } finally {
      await client.close();
      await adapter.close();
    }
  });
});
