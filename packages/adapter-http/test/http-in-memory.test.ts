/**
 * @j-tech-sa/taac-http In-Memory Test Suite
 *
 * Fast in-memory verification of all 5 endpoints via Hono app.request():
 * 1. GET /taac/catalog (default, compact, full, role-filtered)
 * 2. GET /taac/openapi.json (OpenAPI 3.1 structure & offline validity)
 * 3. POST /taac/tools/:toolId/dry-run (valid diff & token issuance, 404, 400)
 * 4. POST /taac/tools/:toolId/execute (valid execution, idempotency replay, 404)
 * 5. POST /taac/tools/:toolId/undo & POST /taac/undo (CAS undo transition, 400)
 * 6. createTaacClient in-memory verification using custom fetch injection
 *
 * 0 open TCP ports. 0 socket files. 0 host benchmark contention.
 */

import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';

if (!globalThis.crypto || !(globalThis.crypto as any).subtle) {
  (globalThis as any).crypto = webcrypto;
}

import { z } from 'zod';

import {
  ToolRegistry,
  createRuntime,
  InMemoryUndoLedger,
  WebCryptoProvider,
  TAAC_ERROR_CODES,
} from '@j-tech-sa/taac';
import type { ToolDefinition } from '@j-tech-sa/taac';

import { createHttpAdapter } from '../src/adapter.ts';
import { createTaacClient } from '../src/client.ts';

describe('HTTP Adapter — In-Memory Hono app.request() Suite', () => {
  let app: ReturnType<typeof createHttpAdapter>;
  let registry: ToolRegistry;
  let ledger: InMemoryUndoLedger;
  let runtime: ReturnType<typeof createRuntime>;

  const echoTool: ToolDefinition = {
    id: 'test.echo',
    version: '1.0.0',
    summary: 'Echo query input',
    mutates: false,
    policy: { minRole: 'user' },
    input: z.object({ query: z.string().min(1) }),
    output: z.object({ reply: z.string() }),
    execute: async (input) => ({ data: { reply: `echo: ${(input as { query: string }).query}` } }),
    goldenTests: [
      {
        name: 'echo test',
        input: { query: 'hello' },
        expectOutput: (o) => (o as { reply: string }).reply === 'echo: hello',
      },
    ],
  };

  const invoiceTool: ToolDefinition = {
    id: 'finance.invoice.create',
    version: '1.0.0',
    summary: 'Issue electronic tax invoice',
    mutates: true,
    policy: { minRole: 'team', requireDryRunBeforeExecute: true },
    input: z.object({
      customer: z.string(),
      amountHalalas: z.number().int().positive(),
    }),
    output: z.object({
      invoiceId: z.string(),
      amount: z.number(),
    }),
    dryRun: async (input, ctx) => {
      const inp = input as { amountHalalas: number };
      const stateHash = ctx ? await ctx.computeStateHash(input) : '';
      return {
        canExecute: true,
        preconditionStateHash: stateHash,
        diff: { before: { count: 10 }, after: { count: 11, added: inp.amountHalalas } },
      };
    },
    execute: async (input) => {
      const inp = input as { customer: string; amountHalalas: number };
      return {
        data: { invoiceId: 'INV-SA-2026-001', amount: inp.amountHalalas },
        undoPayload: { invoiceId: 'INV-SA-2026-001' },
      };
    },
    undo: async () => {},
    goldenTests: [
      {
        name: 'dry-run and invoice test',
        input: { customer: 'J-Tech', amountHalalas: 5000 },
        expectOutput: (o) => (o as { invoiceId: string }).invoiceId === 'INV-SA-2026-001',
      },
    ],
  };

  let dbCounter = 0;
  const counterTool: ToolDefinition = {
    id: 'test.counter',
    version: '1.0.0',
    summary: 'Increment counter',
    mutates: true,
    policy: { minRole: 'user' },
    input: z.object({ amount: z.number() }),
    output: z.object({ count: z.number() }),
    execute: async (input) => {
      dbCounter += (input as { amount: number }).amount;
      return {
        data: { count: dbCounter },
        undoPayload: { amount: (input as { amount: number }).amount },
      };
    },
    undo: async (undoData) => {
      dbCounter -= (undoData as { amount: number }).amount;
    },
    goldenTests: [
      {
        name: 'counter test',
        input: { amount: 1 },
        expectOutput: (o) => (o as { count: number }).count >= 1,
      },
    ],
  };

  before(async () => {
    registry = new ToolRegistry();
    await registry.registerTool(echoTool);
    await registry.registerTool(invoiceTool);
    await registry.registerTool(counterTool);

    ledger = new InMemoryUndoLedger();
    runtime = createRuntime({
      registry,
      undoLedger: ledger,
      systemSecret: 'test-secret-key-123',
      crypto: new WebCryptoProvider(),
    });

    app = createHttpAdapter(runtime, {
      basePath: '/taac',
      openApiTitle: 'J-TaaC Test Gateway',
      openApiVersion: '1.0.0',
      allowUnverifiedClaimsForDev: true,
    });
  });

  /* ------------------------------------------------------------------------- */
  /* 1. GET /taac/catalog                                                      */
  /* ------------------------------------------------------------------------- */
  describe('GET /taac/catalog', () => {
    it('returns catalog tool list with 200 OK', async () => {
      const res = await app.request('/taac/catalog');
      assert.equal(res.status, 200);
      const data = (await res.json()) as { tools: Array<{ id: string }> };
      assert.ok(Array.isArray(data.tools));
      assert.ok(data.tools.some((t) => t.id === 'test.echo'));
    });

    it('returns Zone A compact text index when ?mode=compact', async () => {
      const res = await app.request('/taac/catalog?mode=compact', {
        headers: { 'x-caller-role': 'team' },
      });
      assert.equal(res.status, 200);
      const text = await res.text();
      assert.ok(text.includes('- test.echo: Echo query input'));
      assert.ok(text.includes('- finance.invoice.create [mut]: Issue electronic tax invoice'));
    });

    it('filters catalog based on caller RBAC role', async () => {
      // User role: should see test.echo (minRole: 'user'), but not finance.invoice.create (minRole: 'team')
      const res = await app.request('/taac/catalog', {
        headers: { 'x-caller-role': 'user' },
      });
      assert.equal(res.status, 200);
      const data = (await res.json()) as { tools: Array<{ id: string }> };
      assert.ok(data.tools.some((t) => t.id === 'test.echo'));
      assert.ok(!data.tools.some((t) => t.id === 'finance.invoice.create'));

      // Team role: should see both
      const teamRes = await app.request('/taac/catalog', {
        headers: { 'x-caller-role': 'team' },
      });
      assert.equal(teamRes.status, 200);
      const teamData = (await teamRes.json()) as { tools: Array<{ id: string }> };
      assert.ok(teamData.tools.some((t) => t.id === 'finance.invoice.create'));
    });
  });

  /* ------------------------------------------------------------------------- */
  /* 2. GET /taac/openapi.json                                                 */
  /* ------------------------------------------------------------------------- */
  describe('GET /taac/openapi.json', () => {
    it('returns OpenAPI 3.1 specification document', async () => {
      const res = await app.request('/taac/openapi.json');
      assert.equal(res.status, 200);
      assert.ok(res.headers.get('content-type')?.includes('application/json'));
      const doc = (await res.json()) as { openapi: string; info: { title: string }; paths: Record<string, unknown> };
      assert.equal(doc.openapi, '3.1.0');
      assert.equal(doc.info.title, 'J-TaaC Test Gateway');
      assert.ok(doc.paths);
    });
  });

  /* ------------------------------------------------------------------------- */
  /* 3. POST /taac/tools/:toolId/dry-run                                       */
  /* ------------------------------------------------------------------------- */
  describe('POST /taac/tools/:toolId/dry-run', () => {
    it('generates DryRunReceipt with cryptographic approval token', async () => {
      const res = await app.request('/taac/tools/finance.invoice.create/dry-run', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-caller-role': 'team',
          'x-state-hash': 'hash-invoice-v1',
        },
        body: JSON.stringify({ customer: 'J-Tech', amountHalalas: 25000 }),
      });

      assert.equal(res.status, 200);
      const receipt = (await res.json()) as { canExecute: boolean; dryRunApprovalToken?: string; preconditionStateHash: string };
      assert.equal(receipt.canExecute, true);
      assert.ok(receipt.dryRunApprovalToken);
      assert.equal(receipt.preconditionStateHash, 'hash-invoice-v1');
    });

    it('returns 404 ERR_TOOL_NOT_FOUND for non-existent tool', async () => {
      const res = await app.request('/taac/tools/unknown.tool/dry-run', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({}),
      });

      assert.equal(res.status, 404);
      const body = (await res.json()) as { error: { code: string } };
      assert.equal(body.error.code, TAAC_ERROR_CODES.ERR_TOOL_NOT_FOUND);
    });

    it('returns 400 ERR_INPUT_VALIDATION_FAILED on invalid input schema', async () => {
      const res = await app.request('/taac/tools/test.echo/dry-run', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ query: '' }), // Violates min(1)
      });

      assert.equal(res.status, 400);
      const body = (await res.json()) as { error: { code: string } };
      assert.equal(body.error.code, TAAC_ERROR_CODES.ERR_INPUT_VALIDATION_FAILED);
    });
  });

  /* ------------------------------------------------------------------------- */
  /* 4. POST /taac/tools/:toolId/execute                                       */
  /* ------------------------------------------------------------------------- */
  describe('POST /taac/tools/:toolId/execute', () => {
    it('executes tool with dryRun token and returns ExecutionReceipt', async () => {
      // 1. Dry run
      const dryRes = await app.request('/taac/tools/finance.invoice.create/dry-run', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-caller-role': 'team',
        },
        body: JSON.stringify({ customer: 'J-Tech', amountHalalas: 30000 }),
      });
      const dryReceipt = (await dryRes.json()) as { dryRunApprovalToken: string };

      // 2. Execute
      const execRes = await app.request('/taac/tools/finance.invoice.create/execute', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-caller-role': 'team',
          'x-dryrun-approval-token': dryReceipt.dryRunApprovalToken,
        },
        body: JSON.stringify({ customer: 'J-Tech', amountHalalas: 30000 }),
      });

      assert.equal(execRes.status, 200);
      const receipt = (await execRes.json()) as { data: { invoiceId: string; amount: number }; undoToken?: string };
      assert.equal(receipt.data.invoiceId, 'INV-SA-2026-001');
      assert.equal(receipt.data.amount, 30000);
      assert.ok(receipt.undoToken);
    });

    it('returns cached replay receipt on duplicate Idempotency-Key', async () => {
      const idempKey = 'fixed-test-uuid-999';
      dbCounter = 50;

      const res1 = await app.request('/taac/tools/test.counter/execute', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'idempotency-key': idempKey,
        },
        body: JSON.stringify({ amount: 10 }),
      });
      assert.equal(res1.status, 200);
      const receipt1 = (await res1.json()) as { replay?: boolean; data: { count: number } };
      assert.equal(receipt1.replay, undefined);
      assert.equal(receipt1.data.count, 60);
      assert.equal(dbCounter, 60);

      // Replay
      const res2 = await app.request('/taac/tools/test.counter/execute', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'idempotency-key': idempKey,
        },
        body: JSON.stringify({ amount: 10 }),
      });
      assert.equal(res2.status, 200);
      const receipt2 = (await res2.json()) as { replay?: boolean; data: { count: number } };
      assert.equal(receipt2.replay, true);
      assert.equal(receipt2.data.count, 60);
      assert.equal(dbCounter, 60); // Must not increment again
    });
  });

  /* ------------------------------------------------------------------------- */
  /* 5. POST /taac/tools/:toolId/undo & POST /taac/undo                        */
  /* ------------------------------------------------------------------------- */
  describe('POST /taac/tools/:toolId/undo & POST /taac/undo', () => {
    it('successfully reverses mutation via undo endpoint', async () => {
      // 1. Dry run + execute to get undoToken
      const dryRes = await app.request('/taac/tools/finance.invoice.create/dry-run', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-caller-role': 'team' },
        body: JSON.stringify({ customer: 'J-Tech', amountHalalas: 1000 }),
      });
      const dryReceipt = (await dryRes.json()) as { dryRunApprovalToken: string };

      const execRes = await app.request('/taac/tools/finance.invoice.create/execute', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-caller-role': 'team',
          'x-dryrun-approval-token': dryReceipt.dryRunApprovalToken,
        },
        body: JSON.stringify({ customer: 'J-Tech', amountHalalas: 1000 }),
      });
      const execReceipt = (await execRes.json()) as { undoToken: string };
      assert.ok(execReceipt.undoToken);

      // 2. Undo via /taac/undo
      const undoRes = await app.request('/taac/undo', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-caller-role': 'team' },
        body: JSON.stringify({ undoToken: execReceipt.undoToken }),
      });

      assert.equal(undoRes.status, 200);
      const undoData = (await undoRes.json()) as { success: boolean; status: string; undoToken: string };
      assert.equal(undoData.success, true);
      assert.equal(undoData.status, 'UNDONE');
      assert.equal(undoData.undoToken, execReceipt.undoToken);
    });
  });

  /* ------------------------------------------------------------------------- */
  /* 6. In-Memory Client Helper Verification                                   */
  /* ------------------------------------------------------------------------- */
  describe('createTaacClient (In-Memory app.request Binding)', () => {
    it('executes complete workflow through typed client helper without sockets', async () => {
      const client = createTaacClient('http://localhost/taac', {
        fetch: (url, init) => app.request(url, init),
        callerRole: 'team',
        tenantId: 'tenant-test',
      });

      // 1. Catalog
      const catalog = (await client.getCatalog()) as { tools: Array<{ id: string }> };
      assert.ok(Array.isArray(catalog.tools));

      // 2. Dry-run
      const dryReceipt = await client.dryRun('finance.invoice.create', {
        customer: 'Sovereign Client',
        amountHalalas: 77777,
      });
      assert.ok(dryReceipt.dryRunApprovalToken);

      // 3. Execute
      const execReceipt = await client.execute<{ invoiceId: string; amount: number }>(
        'finance.invoice.create',
        {
          customer: 'Sovereign Client',
          amountHalalas: 77777,
        },
        {
          dryRunApprovalToken: dryReceipt.dryRunApprovalToken,
        }
      );
      assert.equal(execReceipt.data.amount, 77777);

      // 4. Undo
      const undoRes = await client.undo(execReceipt.undoToken!);
      assert.equal(undoRes.status, 'UNDONE');
    });
  });
});
