import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';

if (!globalThis.crypto || !(globalThis.crypto as any).subtle) {
  (globalThis as any).crypto = webcrypto;
}

import { z } from 'zod';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import {
  ToolRegistry,
  createRuntime,
  InMemoryUndoLedger,
  WebCryptoProvider,
  PiiSessionVault,
  type ToolDefinition,
} from '@j-tech-sa/taac';

import { createMcpAdapter, type McpAdapter } from '../src/index.ts';

interface TestHarness {
  client: Client;
  adapter: McpAdapter;
  registry: ToolRegistry;
  ledger: InMemoryUndoLedger;
  vault: PiiSessionVault;
  close: () => Promise<void>;
}

async function createTestHarness(options?: {
  mode?: 'progressive' | 'direct' | 'both';
  callerRole?: 'admin' | 'team' | 'user' | 'auditor';
}): Promise<TestHarness> {
  const registry = new ToolRegistry();
  const ledger = new InMemoryUndoLedger();
  const vault = new PiiSessionVault('mcp-harness-secret-key-1234');
  const crypto = new WebCryptoProvider();

  const runtime = createRuntime({
    registry,
    undoLedger: ledger,
    piiVault: vault,
    systemSecret: 'mcp-system-secret-0001',
    crypto,
  });

  const adapter = createMcpAdapter(runtime, {
    serverName: 'j-taac-mcp-test',
    serverVersion: '0.1.0',
    mode: options?.mode ?? 'progressive',
    defaultCallerRole: options?.callerRole ?? 'user',
    allowUnverifiedClaimsForDev: true,
    piiVault: vault,
  });

  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

  const client = new Client(
    { name: 'taac-test-client', version: '1.0.0' },
    { capabilities: {} }
  );

  await adapter.connect(serverTransport);
  await client.connect(clientTransport);

  return {
    client,
    adapter,
    registry,
    ledger,
    vault,
    close: async () => {
      await client.close();
      await adapter.close();
    },
  };
}

describe('MCP Adapter — In-Memory Client-Server Suite', () => {
  it('initializes server and advertises serverInfo and capabilities', async () => {
    const harness = await createTestHarness();
    const version = harness.client.getServerVersion();
    assert.deepEqual(version, { name: 'j-taac-mcp-test', version: '0.1.0' });
    await harness.close();
  });

  it('exposes exactly 5 progressive disclosure meta-tools in progressive mode', async () => {
    const harness = await createTestHarness({ mode: 'progressive' });
    const list = await harness.client.listTools();
    const names = list.tools.map((t) => t.name);

    assert.equal(list.tools.length, 5);
    assert.deepEqual(names.sort(), [
      'taac_dry_run',
      'taac_execute',
      'taac_inspect_tool',
      'taac_list_tools',
      'taac_undo',
    ]);

    for (const tool of list.tools) {
      assert.ok(tool.inputSchema, `Tool ${tool.name} must specify inputSchema`);
      assert.equal(tool.inputSchema.type, 'object');
    }

    await harness.close();
  });

  it('executes taac_list_tools returning compact Zone A catalog index', async () => {
    const harness = await createTestHarness();

    const sampleTool: ToolDefinition = {
      id: 'finance.invoice.create',
      version: '1.0.0',
      summary: 'Create tax invoice',
      mutates: true,
      policy: { minRole: 'user' },
      input: z.object({ amount: z.number() }),
      output: z.object({ id: z.string() }),
      execute: async () => ({ data: { id: 'INV-1' } }),
      goldenTests: [{ name: 'gt', input: { amount: 100 }, expectOutput: () => true }],
    };
    await harness.registry.registerTool(sampleTool);

    const res = await harness.client.callTool({
      name: 'taac_list_tools',
      arguments: {},
    });

    assert.equal(res.isError, false);
    assert.equal(res.content.length, 1);
    const text = (res.content[0] as { type: 'text'; text: string }).text;
    assert.match(text, /finance\.invoice\.create \[mut\]: Create tax invoice/);

    await harness.close();
  });

  it('executes taac_inspect_tool returning hydrated draft-2020-12 schema and handles 404', async () => {
    const harness = await createTestHarness();

    const sampleTool: ToolDefinition = {
      id: 'system.health.check',
      version: '1.0.0',
      summary: 'Performs deep subsystem diagnostic health check',
      mutates: false,
      policy: { minRole: 'user' },
      input: z.object({ subsystem: z.string() }),
      output: z.object({ healthy: z.boolean() }),
      execute: async () => ({ data: { healthy: true } }),
      goldenTests: [{ name: 'gt', input: { subsystem: 'db' }, expectOutput: () => true }],
    };
    await harness.registry.registerTool(sampleTool);

    // Valid inspection
    const validRes = await harness.client.callTool({
      name: 'taac_inspect_tool',
      arguments: { toolId: 'system.health.check' },
    });
    assert.equal(validRes.isError, false);
    const parsed = JSON.parse((validRes.content[0] as { type: 'text'; text: string }).text);
    assert.equal(parsed.type, 'function');
    assert.equal(parsed.function.name, 'system.health.check');
    assert.equal(parsed.grammar_lazy, true);

    // Invalid tool ID (404)
    const invalidRes = await harness.client.callTool({
      name: 'taac_inspect_tool',
      arguments: { toolId: 'unknown.nonexistent.tool' },
    });
    assert.equal(invalidRes.isError, true);
    const errPayload = JSON.parse((invalidRes.content[0] as { type: 'text'; text: string }).text);
    assert.equal(errPayload.code, 'ERR_TOOL_NOT_FOUND');
    assert.equal(errPayload.statusCode, 404);

    await harness.close();
  });

  it('executes tri-phase mutation lifecycle: dryRun -> execute -> undo', async () => {
    const harness = await createTestHarness({ callerRole: 'team' });
    let accountBalance = 1000;

    const withdrawTool: ToolDefinition = {
      id: 'bank.account.withdraw',
      version: '1.0.0',
      summary: 'Withdraw funds from corporate checking account',
      mutates: true,
      policy: { minRole: 'team', requireDryRunBeforeExecute: true },
      input: z.object({ amount: z.number().positive() }),
      output: z.object({ txId: z.string(), newBalance: z.number() }),
      dryRun: async (input) => ({
        canExecute: true,
        preconditionStateHash: `bal-${accountBalance}`,
        diff: {
          before: { balance: accountBalance },
          after: { balance: accountBalance - input.amount },
        },
      }),
      execute: async (input) => {
        accountBalance -= input.amount;
        return {
          data: { txId: 'TX-WITHDRAW-001', newBalance: accountBalance },
          undoPayload: { restoredAmount: input.amount },
        };
      },
      undo: async (undoData) => {
        accountBalance += (undoData as { restoredAmount: number }).restoredAmount;
      },
      goldenTests: [{ name: 'gt', input: { amount: 100 }, expectOutput: () => true }],
    };
    await harness.registry.registerTool(withdrawTool);
    accountBalance = 1000;

    // Step 1: dry-run
    const dryRes = await harness.client.callTool({
      name: 'taac_dry_run',
      arguments: {
        toolId: 'bank.account.withdraw',
        input: { amount: 250 },
        callerRole: 'team',
      },
    });
    assert.equal(dryRes.isError, false);
    const dryReceipt = JSON.parse((dryRes.content[0] as { type: 'text'; text: string }).text);
    assert.equal(dryReceipt.canExecute, true);
    assert.equal(dryReceipt.preconditionStateHash, 'bal-1000');
    assert.ok(dryReceipt.dryRunApprovalToken);
    assert.equal(accountBalance, 1000, 'Balance must remain unchanged after dry-run');

    // Step 2: execute
    const execRes = await harness.client.callTool({
      name: 'taac_execute',
      arguments: {
        toolId: 'bank.account.withdraw',
        input: { amount: 250 },
        dryRunApprovalToken: dryReceipt.dryRunApprovalToken,
        callerRole: 'team',
      },
    });
    assert.equal(execRes.isError, false);
    const execReceipt = JSON.parse((execRes.content[0] as { type: 'text'; text: string }).text);
    assert.equal(execReceipt.data.newBalance, 750);
    assert.ok(execReceipt.undoToken);
    assert.equal(accountBalance, 750, 'Balance must update after execute');

    // Step 3: undo
    const undoRes = await harness.client.callTool({
      name: 'taac_undo',
      arguments: {
        undoToken: execReceipt.undoToken,
        callerRole: 'team',
      },
    });
    assert.equal(undoRes.isError, false);
    const undoPayload = JSON.parse((undoRes.content[0] as { type: 'text'; text: string }).text);
    assert.equal(undoPayload.success, true);
    assert.equal(undoPayload.status, 'UNDONE');
    assert.equal(accountBalance, 1000, 'Balance must be restored after undo');

    await harness.close();
  });

  it('projects domain tools directly in direct mode and routes execution', async () => {
    const harness = await createTestHarness({ mode: 'direct' });

    const pingTool: ToolDefinition = {
      id: 'system.ping',
      version: '1.0.0',
      summary: 'Ping gateway',
      mutates: false,
      policy: { minRole: 'user' },
      input: z.object({ msg: z.string() }),
      output: z.object({ echo: z.string(), pong: z.boolean() }),
      execute: async (input) => ({ data: { echo: input.msg, pong: true } }),
      goldenTests: [{ name: 'gt', input: { msg: 'hi' }, expectOutput: () => true }],
    };
    await harness.registry.registerTool(pingTool);

    const list = await harness.client.listTools();
    assert.equal(list.tools.length, 1);
    assert.equal(list.tools[0]?.name, 'system.ping');

    const callRes = await harness.client.callTool({
      name: 'system.ping',
      arguments: { msg: 'hello-mcp' },
    });
    assert.equal(callRes.isError, false);
    const parsed = JSON.parse((callRes.content[0] as { type: 'text'; text: string }).text);
    assert.equal(parsed.data.echo, 'hello-mcp');
    assert.equal(parsed.data.pong, true);

    await harness.close();
  });

  it('exposes both meta-tools and domain tools in mode: both', async () => {
    const harness = await createTestHarness({ mode: 'both' });

    const sampleTool: ToolDefinition = {
      id: 'billing.calc',
      version: '1.0.0',
      summary: 'Compute tax',
      mutates: false,
      policy: { minRole: 'user' },
      input: z.object({ subtotal: z.number() }),
      output: z.object({ total: z.number() }),
      execute: async (input) => ({ data: { total: input.subtotal * 1.15 } }),
      goldenTests: [{ name: 'gt', input: { subtotal: 100 }, expectOutput: () => true }],
    };
    await harness.registry.registerTool(sampleTool);

    const list = await harness.client.listTools();
    assert.equal(list.tools.length, 6);
    const names = list.tools.map((t) => t.name);
    assert.ok(names.includes('billing.calc'));
    assert.ok(names.includes('taac_execute'));

    await harness.close();
  });

  it('deduplicates calls via idempotencyKey returning cached replay receipt', async () => {
    const harness = await createTestHarness();
    let invocationCounter = 0;

    const opTool: ToolDefinition = {
      id: 'order.payment.capture',
      version: '1.0.0',
      summary: 'Capture order payment',
      mutates: true,
      policy: { minRole: 'user' },
      input: z.object({ orderId: z.string() }),
      output: z.object({ status: z.string(), counter: z.number() }),
      execute: async () => {
        invocationCounter++;
        return { data: { status: 'CAPTURED', counter: invocationCounter }, undoPayload: { orderId: 'ORD-999' } };
      },
      undo: async () => {},
      goldenTests: [{ name: 'gt', input: { orderId: 'O-1' }, expectOutput: () => true }],
    };
    await harness.registry.registerTool(opTool);
    invocationCounter = 0;

    const firstRes = await harness.client.callTool({
      name: 'taac_execute',
      arguments: {
        toolId: 'order.payment.capture',
        input: { orderId: 'ORD-999' },
        idempotencyKey: 'idem-uuid-001',
      },
    });
    assert.equal(firstRes.isError, false);
    const firstData = JSON.parse((firstRes.content[0] as { type: 'text'; text: string }).text);
    assert.equal(firstData.data.counter, 1);
    assert.equal(firstData.replay, undefined);
    assert.equal(invocationCounter, 1);

    const secondRes = await harness.client.callTool({
      name: 'taac_execute',
      arguments: {
        toolId: 'order.payment.capture',
        input: { orderId: 'ORD-999' },
        idempotencyKey: 'idem-uuid-001',
      },
    });
    assert.equal(secondRes.isError, false);
    const secondData = JSON.parse((secondRes.content[0] as { type: 'text'; text: string }).text);
    assert.equal(secondData.data.counter, 1);
    assert.equal(secondData.replay, true);
    assert.equal(invocationCounter, 1, 'Handler must not execute a second time for duplicate idempotencyKey');

    await harness.close();
  });
});
