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
  nowMs?: () => number;
}): Promise<TestHarness> {
  const registry = new ToolRegistry();
  const ledger = new InMemoryUndoLedger();
  const vault = new PiiSessionVault('challenger-mcp-secret-9999');
  const crypto = new WebCryptoProvider();

  const runtime = createRuntime({
    registry,
    undoLedger: ledger,
    piiVault: vault,
    systemSecret: 'mcp-system-challenger-secret-1234',
    crypto,
    ...(options?.nowMs ? { nowMs: options.nowMs } : {}),
  });

  const adapter = createMcpAdapter(runtime, {
    serverName: 'j-taac-mcp-challenger',
    serverVersion: '0.1.0',
    mode: options?.mode ?? 'progressive',
    defaultCallerRole: options?.callerRole ?? 'user',
    allowUnverifiedClaimsForDev: true,
    piiVault: vault,
    ...(options?.nowMs ? { nowMs: options.nowMs } : {}),
  });

  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

  const client = new Client(
    { name: 'taac-challenger-client', version: '1.0.0' },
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

describe('Challenger Stress Suite: @j-tech-sa/taac-mcp Adversarial Invariants', () => {
  // =========================================================================
  // 1. RBAC PERMISSION ENFORCEMENT
  // =========================================================================
  describe('1. RBAC Permission Enforcement & Invariants', () => {
    it('1.1 Auditor cannot invoke mutating tool via taac_execute (returns 403 ERR_FORBIDDEN, state unchanged)', async () => {
      const harness = await createTestHarness();
      let recordsDeleted = 0;

      const deleteTool: ToolDefinition = {
        id: 'system.database.purge',
        version: '1.0.0',
        summary: 'Purge sensitive audit logs',
        mutates: true,
        policy: { minRole: 'auditor' },
        input: z.object({ table: z.string() }),
        output: z.object({ deleted: z.number() }),
        execute: async () => {
          recordsDeleted += 100;
          return { data: { deleted: 100 } };
        },
        undo: async () => {},
        goldenTests: [{ name: 'gt', input: { table: 'logs' }, expectOutput: () => true }],
      };
      await harness.registry.registerTool(deleteTool);
      recordsDeleted = 0;

      const res = await harness.client.callTool({
        name: 'taac_execute',
        arguments: {
          toolId: 'system.database.purge',
          input: { table: 'logs' },
          callerRole: 'auditor',
        },
      });

      assert.equal(res.isError, true);
      const err = JSON.parse((res.content[0] as any).text);
      assert.equal(err.code, 'ERR_FORBIDDEN');
      assert.equal(err.statusCode, 403);
      assert.equal(recordsDeleted, 0, 'Mutating action must NOT have executed');
      await harness.close();
    });

    it('1.2 Auditor cannot invoke mutating tool via direct tool projection (returns 403 ERR_FORBIDDEN)', async () => {
      const harness = await createTestHarness({ mode: 'direct', callerRole: 'auditor' });
      let balanceUpdated = false;

      const mutTool: ToolDefinition = {
        id: 'finance.adjust.balance',
        version: '1.0.0',
        summary: 'Adjust account balance',
        mutates: true,
        policy: { minRole: 'auditor' },
        input: z.object({ delta: z.number() }),
        output: z.object({ success: z.boolean() }),
        execute: async () => {
          balanceUpdated = true;
          return { data: { success: true } };
        },
        undo: async () => {},
        goldenTests: [{ name: 'gt', input: { delta: 10 }, expectOutput: () => true }],
      };
      await harness.registry.registerTool(mutTool);
      balanceUpdated = false;

      const res = await harness.client.callTool({
        name: 'finance.adjust.balance',
        arguments: { delta: 500, callerRole: 'auditor' },
      });

      assert.equal(res.isError, true);
      const err = JSON.parse((res.content[0] as any).text);
      assert.equal(err.code, 'ERR_FORBIDDEN');
      assert.equal(err.statusCode, 403);
      assert.equal(balanceUpdated, false);
      await harness.close();
    });

    it('1.3 Auditor cannot invoke taac_undo (returns 403 ERR_FORBIDDEN)', async () => {
      const harness = await createTestHarness({ callerRole: 'team' });
      let undone = false;

      const tool: ToolDefinition = {
        id: 'settings.change',
        version: '1.0.0',
        summary: 'Change setting',
        mutates: true,
        policy: { minRole: 'team' },
        input: z.object({ key: z.string() }),
        output: z.object({ ok: z.boolean() }),
        execute: async () => ({ data: { ok: true }, undoPayload: { key: 'k1' } }),
        undo: async () => { undone = true; },
        goldenTests: [{ name: 'gt', input: { key: 'k1' }, expectOutput: () => true }],
      };
      await harness.registry.registerTool(tool);

      // Execute as team
      const exec = await harness.client.callTool({
        name: 'taac_execute',
        arguments: { toolId: 'settings.change', input: { key: 'k1' }, callerRole: 'team' },
      });
      const token = JSON.parse((exec.content[0] as any).text).undoToken;

      // Auditor attempts undo
      const undoRes = await harness.client.callTool({
        name: 'taac_undo',
        arguments: { undoToken: token, callerRole: 'auditor' },
      });

      assert.equal(undoRes.isError, true);
      const err = JSON.parse((undoRes.content[0] as any).text);
      assert.equal(err.code, 'ERR_FORBIDDEN');
      assert.equal(err.statusCode, 403);
      assert.equal(undone, false, 'Undo must not execute for auditor');
      await harness.close();
    });

    it('1.4 Auditor CAN execute taac_dry_run on mutating tool (preview is permitted)', async () => {
      const harness = await createTestHarness();

      const tool: ToolDefinition = {
        id: 'invoice.send',
        version: '1.0.0',
        summary: 'Send invoice to client',
        mutates: true,
        policy: { minRole: 'auditor' },
        input: z.object({ invoiceId: z.string() }),
        output: z.object({ sent: z.boolean() }),
        dryRun: async () => ({
          canExecute: true,
          preconditionStateHash: 'inv-hash-01',
          diff: { before: { status: 'DRAFT' }, after: { status: 'SENT' } },
        }),
        execute: async () => ({ data: { sent: true } }),
        undo: async () => {},
        goldenTests: [{ name: 'gt', input: { invoiceId: 'I1' }, expectOutput: () => true }],
      };
      await harness.registry.registerTool(tool);

      const dryRes = await harness.client.callTool({
        name: 'taac_dry_run',
        arguments: {
          toolId: 'invoice.send',
          input: { invoiceId: 'I1' },
          callerRole: 'auditor',
        },
      });

      assert.equal(dryRes.isError, false);
      const receipt = JSON.parse((dryRes.content[0] as any).text);
      assert.equal(receipt.canExecute, true);
      assert.ok(receipt.dryRunApprovalToken);
      await harness.close();
    });

    it('1.5 Auditor CAN execute read-only tool via taac_execute (mutates: false, minRole: auditor)', async () => {
      const harness = await createTestHarness();

      const queryTool: ToolDefinition = {
        id: 'audit.query.transactions',
        version: '1.0.0',
        summary: 'Query transaction log',
        mutates: false,
        policy: { minRole: 'auditor' },
        input: z.object({ limit: z.number() }),
        output: z.object({ count: z.number() }),
        execute: async (input) => ({ data: { count: (input as { limit: number }).limit } }),
        goldenTests: [{ name: 'gt', input: { limit: 10 }, expectOutput: () => true }],
      };
      await harness.registry.registerTool(queryTool);

      const res = await harness.client.callTool({
        name: 'taac_execute',
        arguments: {
          toolId: 'audit.query.transactions',
          input: { limit: 50 },
          callerRole: 'auditor',
        },
      });

      assert.equal(res.isError, false);
      const receipt = JSON.parse((res.content[0] as any).text);
      assert.equal(receipt.data.count, 50);
      await harness.close();
    });

    it('1.6 Auditor CAN execute read-only tool via direct domain tool call', async () => {
      const harness = await createTestHarness({ mode: 'direct', callerRole: 'auditor' });

      const queryTool: ToolDefinition = {
        id: 'system.status.check',
        version: '1.0.0',
        summary: 'Check system health',
        mutates: false,
        policy: { minRole: 'auditor' },
        input: z.object({ verbose: z.boolean() }),
        output: z.object({ status: z.string() }),
        execute: async () => ({ data: { status: 'HEALTHY' } }),
        goldenTests: [{ name: 'gt', input: { verbose: true }, expectOutput: () => true }],
      };
      await harness.registry.registerTool(queryTool);

      const res = await harness.client.callTool({
        name: 'system.status.check',
        arguments: { verbose: false },
      });

      assert.equal(res.isError, false);
      const receipt = JSON.parse((res.content[0] as any).text);
      assert.equal(receipt.data.status, 'HEALTHY');
      await harness.close();
    });

    it('1.7 Role hierarchy: user cannot execute team tool (403 ERR_RBAC_DENIED)', async () => {
      const harness = await createTestHarness();

      const teamTool: ToolDefinition = {
        id: 'deploy.staging',
        version: '1.0.0',
        summary: 'Deploy to staging',
        mutates: true,
        policy: { minRole: 'team' },
        input: z.object({ branch: z.string() }),
        output: z.object({ deployed: z.boolean() }),
        execute: async () => ({ data: { deployed: true } }),
        undo: async () => {},
        goldenTests: [{ name: 'gt', input: { branch: 'main' }, expectOutput: () => true }],
      };
      await harness.registry.registerTool(teamTool);

      const res = await harness.client.callTool({
        name: 'taac_execute',
        arguments: {
          toolId: 'deploy.staging',
          input: { branch: 'main' },
          callerRole: 'user', // user < team
        },
      });

      assert.equal(res.isError, true);
      const err = JSON.parse((res.content[0] as any).text);
      assert.equal(err.code, 'ERR_RBAC_DENIED');
      assert.equal(err.statusCode, 403);
      await harness.close();
    });

    it('1.8 Role hierarchy: team cannot execute admin tool (403 ERR_RBAC_DENIED)', async () => {
      const harness = await createTestHarness();

      const adminTool: ToolDefinition = {
        id: 'security.keys.rotate',
        version: '1.0.0',
        summary: 'Rotate encryption root keys',
        mutates: true,
        policy: { minRole: 'admin' },
        input: z.object({ keyId: z.string() }),
        output: z.object({ rotated: z.boolean() }),
        execute: async () => ({ data: { rotated: true } }),
        undo: async () => {},
        goldenTests: [{ name: 'gt', input: { keyId: 'K1' }, expectOutput: () => true }],
      };
      await harness.registry.registerTool(adminTool);

      const res = await harness.client.callTool({
        name: 'taac_execute',
        arguments: {
          toolId: 'security.keys.rotate',
          input: { keyId: 'K1' },
          callerRole: 'team', // team < admin
        },
      });

      assert.equal(res.isError, true);
      const err = JSON.parse((res.content[0] as any).text);
      assert.equal(err.code, 'ERR_RBAC_DENIED');
      assert.equal(err.statusCode, 403);
      await harness.close();
    });

    it('1.9 Role hierarchy: admin can execute admin, team, user tools', async () => {
      const harness = await createTestHarness();

      const adminTool: ToolDefinition = {
        id: 'admin.privileged.op',
        version: '1.0.0',
        summary: 'Privileged admin operation',
        mutates: true,
        policy: { minRole: 'admin' },
        input: z.object({ flag: z.boolean() }),
        output: z.object({ executed: z.boolean() }),
        execute: async () => ({ data: { executed: true } }),
        undo: async () => {},
        goldenTests: [{ name: 'gt', input: { flag: true }, expectOutput: () => true }],
      };
      await harness.registry.registerTool(adminTool);

      const res = await harness.client.callTool({
        name: 'taac_execute',
        arguments: {
          toolId: 'admin.privileged.op',
          input: { flag: true },
          callerRole: 'admin',
        },
      });

      assert.equal(res.isError, false);
      const receipt = JSON.parse((res.content[0] as any).text);
      assert.equal(receipt.data.executed, true);
      await harness.close();
    });

    it('1.10 Invalid callerRole fails closed with 403 ERR_RBAC_DENIED in taac_execute and taac_list_tools', async () => {
      const harness = await createTestHarness();

      const dummyTool: ToolDefinition = { id: 'any.tool', version: '1.0.0', summary: 'dummy', mutates: false, input: z.object({}), output: z.object({}), execute: async () => ({ data: {} }), goldenTests: [{ name: 'gt', input: {}, expectOutput: () => true }] };
      await harness.registry.registerTool(dummyTool);
      const res1 = await harness.client.callTool({
        name: 'taac_execute',
        arguments: {
          toolId: 'any.tool',
          input: {},
          callerRole: 'SUPERUSER_HACKER',
        },
      });
      assert.equal(res1.isError, true);
      const err1 = JSON.parse((res1.content[0] as any).text);
      assert.equal(err1.code, 'ERR_RBAC_DENIED');
      assert.equal(err1.statusCode, 403);

      const res2 = await harness.client.callTool({
        name: 'taac_list_tools',
        arguments: { callerRole: 'INVENTED_ROLE' },
      });
      assert.equal(res2.isError, true);
      const err2 = JSON.parse((res2.content[0] as any).text);
      assert.equal(err2.code, 'ERR_RBAC_DENIED');
      assert.equal(err2.statusCode, 403);

      await harness.close();
    });
  });

  // =========================================================================
  // 2. TOCTOU STATE DRIFT DEFENSE
  // =========================================================================
  describe('2. TOCTOU State Drift Defense', () => {
    it('2.1 Underlying resource drift between dryRun and execute triggers 409 ERR_DRYRUN_STATE_DRIFT', async () => {
      const harness = await createTestHarness();
      let liveResourceState = 'version:2026-11-01.001';

      const tool: ToolDefinition = {
        id: 'cloud.server.resize',
        version: '1.0.0',
        summary: 'Resize cloud instance',
        mutates: true,
        policy: { minRole: 'team', requireDryRunBeforeExecute: true },
        input: z.object({ instanceId: z.string(), cpus: z.number() }),
        output: z.object({ resized: z.boolean() }),
        dryRun: async () => ({
          canExecute: true,
          preconditionStateHash: liveResourceState,
          diff: { before: { cpus: 2 }, after: { cpus: 8 } },
        }),
        execute: async () => ({ data: { resized: true } }),
        undo: async () => {},
        goldenTests: [{ name: 'gt', input: { instanceId: 'vm-1', cpus: 8 }, expectOutput: () => true }],
      };
      await harness.registry.registerTool(tool);

      // Dry run preview
      const dry = await harness.client.callTool({
        name: 'taac_dry_run',
        arguments: {
          toolId: 'cloud.server.resize',
          input: { instanceId: 'vm-1', cpus: 8 },
          callerRole: 'team',
        },
      });
      const token = JSON.parse((dry.content[0] as any).text).dryRunApprovalToken;

      // Concurrent modification changes the state
      liveResourceState = 'version:2026-11-01.002-MODIFIED';

      // Execute fails closed
      const exec = await harness.client.callTool({
        name: 'taac_execute',
        arguments: {
          toolId: 'cloud.server.resize',
          input: { instanceId: 'vm-1', cpus: 8 },
          dryRunApprovalToken: token,
          callerRole: 'team',
        },
      });

      assert.equal(exec.isError, true);
      const err = JSON.parse((exec.content[0] as any).text);
      assert.equal(err.code, 'ERR_DRYRUN_STATE_DRIFT');
      assert.equal(err.statusCode, 409);
      await harness.close();
    });

    it('2.2 Explicit stateHash argument drift in taac_execute triggers 409 ERR_DRYRUN_STATE_DRIFT', async () => {
      const harness = await createTestHarness();

      const tool: ToolDefinition = {
        id: 'order.cancel',
        version: '1.0.0',
        summary: 'Cancel pending order',
        mutates: true,
        policy: { minRole: 'user', requireDryRunBeforeExecute: true },
        input: z.object({ orderId: z.string() }),
        output: z.object({ cancelled: z.boolean() }),
        dryRun: async () => ({
          canExecute: true,
          preconditionStateHash: 'order-state-PENDING',
          diff: {},
        }),
        execute: async () => ({ data: { cancelled: true } }),
        undo: async () => {},
        goldenTests: [{ name: 'gt', input: { orderId: 'O-1' }, expectOutput: () => true }],
      };
      await harness.registry.registerTool(tool);

      const dry = await harness.client.callTool({
        name: 'taac_dry_run',
        arguments: { toolId: 'order.cancel', input: { orderId: 'O-1' }, callerRole: 'user' },
      });
      const token = JSON.parse((dry.content[0] as any).text).dryRunApprovalToken;

      // Caller explicitly passes altered stateHash in execute arguments
      const exec = await harness.client.callTool({
        name: 'taac_execute',
        arguments: {
          toolId: 'order.cancel',
          input: { orderId: 'O-1' },
          dryRunApprovalToken: token,
          stateHash: 'order-state-FULFILLED', // Tampered state hash
          callerRole: 'user',
        },
      });

      assert.equal(exec.isError, true);
      const err = JSON.parse((exec.content[0] as any).text);
      assert.equal(err.code, 'ERR_DRYRUN_STATE_DRIFT');
      assert.equal(err.statusCode, 409);
      await harness.close();
    });

    it('2.3 Concurrent race condition: 2 clients dry-run at state 0; client 1 commits; client 2 is rejected with 409', async () => {
      const harness = await createTestHarness();
      let inventoryStock = 1;

      const tool: ToolDefinition = {
        id: 'ecommerce.inventory.claim',
        version: '1.0.0',
        summary: 'Claim last stock unit',
        mutates: true,
        policy: { minRole: 'user', requireDryRunBeforeExecute: true },
        input: z.object({ itemId: z.string() }),
        output: z.object({ claimed: z.boolean() }),
        dryRun: async () => ({
          canExecute: inventoryStock > 0,
          preconditionStateHash: `stock-version-${inventoryStock}`,
          diff: {},
        }),
        execute: async () => {
          inventoryStock -= 1;
          return { data: { claimed: true } };
        },
        undo: async () => {},
        goldenTests: [{ name: 'gt', input: { itemId: 'item-1' }, expectOutput: () => true }],
      };
      await harness.registry.registerTool(tool);
      inventoryStock = 1;

      // Client A and Client B both dryRun while stock is 1
      const dryA = await harness.client.callTool({
        name: 'taac_dry_run',
        arguments: { toolId: 'ecommerce.inventory.claim', input: { itemId: 'item-1' }, callerId: 'client-A' },
      });
      const tokenA = JSON.parse((dryA.content[0] as any).text).dryRunApprovalToken;

      const dryB = await harness.client.callTool({
        name: 'taac_dry_run',
        arguments: { toolId: 'ecommerce.inventory.claim', input: { itemId: 'item-1' }, callerId: 'client-B' },
      });
      const tokenB = JSON.parse((dryB.content[0] as any).text).dryRunApprovalToken;

      // Client A executes successfully, depleting stock (inventoryStock becomes 0)
      const execA = await harness.client.callTool({
        name: 'taac_execute',
        arguments: { toolId: 'ecommerce.inventory.claim', input: { itemId: 'item-1' }, dryRunApprovalToken: tokenA, callerId: 'client-A' },
      });
      assert.equal(execA.isError, false);
      assert.equal(inventoryStock, 0);

      // Client B attempts to execute with their stale token
      const execB = await harness.client.callTool({
        name: 'taac_execute',
        arguments: { toolId: 'ecommerce.inventory.claim', input: { itemId: 'item-1' }, dryRunApprovalToken: tokenB, callerId: 'client-B' },
      });

      assert.equal(execB.isError, true);
      const errB = JSON.parse((execB.content[0] as any).text);
      assert.equal(errB.code, 'ERR_DRYRUN_STATE_DRIFT');
      assert.equal(errB.statusCode, 409);
      assert.equal(inventoryStock, 0, 'Stock must not drop below zero');
      await harness.close();
    });
  });

  // =========================================================================
  // 3. PARAMETER TAMPERING DEFENSE
  // =========================================================================
  describe('3. Parameter Tampering & Token Integrity Defense', () => {
    it('3.1 Numeric amount tampering between dryRun and execute triggers 403 ERR_DRYRUN_INPUT_MISMATCH', async () => {
      const harness = await createTestHarness();

      const tool: ToolDefinition = {
        id: 'treasury.disburse',
        version: '1.0.0',
        summary: 'Disburse treasury funds',
        mutates: true,
        policy: { minRole: 'team', requireDryRunBeforeExecute: true },
        input: z.object({ amountSAR: z.number().positive() }),
        output: z.object({ tx: z.string() }),
        dryRun: async () => ({ canExecute: true, preconditionStateHash: 'tr-01', diff: {} }),
        execute: async () => ({ data: { tx: 'TX-1' } }),
        undo: async () => {},
        goldenTests: [{ name: 'gt', input: { amountSAR: 100 }, expectOutput: () => true }],
      };
      await harness.registry.registerTool(tool);

      const dry = await harness.client.callTool({
        name: 'taac_dry_run',
        arguments: { toolId: 'treasury.disburse', input: { amountSAR: 500 }, callerRole: 'team' },
      });
      const token = JSON.parse((dry.content[0] as any).text).dryRunApprovalToken;

      const exec = await harness.client.callTool({
        name: 'taac_execute',
        arguments: { toolId: 'treasury.disburse', input: { amountSAR: 50_000_000 }, dryRunApprovalToken: token, callerRole: 'team' },
      });

      assert.equal(exec.isError, true);
      const err = JSON.parse((exec.content[0] as any).text);
      assert.equal(err.code, 'ERR_DRYRUN_INPUT_MISMATCH');
      assert.equal(err.statusCode, 403);
      await harness.close();
    });

    it('3.2 String recipient tampering triggers 403 ERR_DRYRUN_INPUT_MISMATCH', async () => {
      const harness = await createTestHarness();

      const tool: ToolDefinition = {
        id: 'remit.wire',
        version: '1.0.0',
        summary: 'Wire funds to recipient',
        mutates: true,
        policy: { minRole: 'team', requireDryRunBeforeExecute: true },
        input: z.object({ recipientIban: z.string() }),
        output: z.object({ ok: z.boolean() }),
        dryRun: async () => ({ canExecute: true, preconditionStateHash: 'w1', diff: {} }),
        execute: async () => ({ data: { ok: true } }),
        undo: async () => {},
        goldenTests: [{ name: 'gt', input: { recipientIban: 'SA01' }, expectOutput: () => true }],
      };
      await harness.registry.registerTool(tool);

      const dry = await harness.client.callTool({
        name: 'taac_dry_run',
        arguments: { toolId: 'remit.wire', input: { recipientIban: 'SA0000000000000000000001' }, callerRole: 'team' },
      });
      const token = JSON.parse((dry.content[0] as any).text).dryRunApprovalToken;

      const exec = await harness.client.callTool({
        name: 'taac_execute',
        arguments: { toolId: 'remit.wire', input: { recipientIban: 'SA9999999999999999999999' }, dryRunApprovalToken: token, callerRole: 'team' },
      });

      assert.equal(exec.isError, true);
      const err = JSON.parse((exec.content[0] as any).text);
      assert.equal(err.code, 'ERR_DRYRUN_INPUT_MISMATCH');
      assert.equal(err.statusCode, 403);
      await harness.close();
    });

    it('3.3 Injected unexpected properties trigger 403 ERR_DRYRUN_INPUT_MISMATCH', async () => {
      const harness = await createTestHarness();

      const tool: ToolDefinition = {
        id: 'profile.role.grant',
        version: '1.0.0',
        summary: 'Grant user role',
        mutates: true,
        policy: { minRole: 'admin', requireDryRunBeforeExecute: true },
        input: z.object({ userId: z.string() }).passthrough(),
        output: z.object({ ok: z.boolean() }),
        dryRun: async () => ({ canExecute: true, preconditionStateHash: 'rg-1', diff: {} }),
        execute: async () => ({ data: { ok: true } }),
        undo: async () => {},
        goldenTests: [{ name: 'gt', input: { userId: 'u1' }, expectOutput: () => true }],
      };
      await harness.registry.registerTool(tool);

      const dry = await harness.client.callTool({
        name: 'taac_dry_run',
        arguments: { toolId: 'profile.role.grant', input: { userId: 'u-123' }, callerRole: 'admin' },
      });
      const token = JSON.parse((dry.content[0] as any).text).dryRunApprovalToken;

      const exec = await harness.client.callTool({
        name: 'taac_execute',
        arguments: {
          toolId: 'profile.role.grant',
          input: { userId: 'u-123', adminEscalation: true },
          dryRunApprovalToken: token,
          callerRole: 'admin',
        },
      });

      assert.equal(exec.isError, true);
      const err = JSON.parse((exec.content[0] as any).text);
      assert.equal(err.code, 'ERR_DRYRUN_INPUT_MISMATCH');
      assert.equal(err.statusCode, 403);
      await harness.close();
    });

    it('3.4 Key order permutation with identical values succeeds due to RFC 8785 JCS canonicalization', async () => {
      const harness = await createTestHarness();

      const tool: ToolDefinition = {
        id: 'contract.sign',
        version: '1.0.0',
        summary: 'Sign digital contract',
        mutates: true,
        policy: { minRole: 'user', requireDryRunBeforeExecute: true },
        input: z.object({ contractId: z.string(), signee: z.string(), timestamp: z.number() }),
        output: z.object({ signed: z.boolean() }),
        dryRun: async () => ({ canExecute: true, preconditionStateHash: 'cs-01', diff: {} }),
        execute: async () => ({ data: { signed: true } }),
        undo: async () => {},
        goldenTests: [{ name: 'gt', input: { contractId: 'C1', signee: 'S1', timestamp: 100 }, expectOutput: () => true }],
      };
      await harness.registry.registerTool(tool);

      const dry = await harness.client.callTool({
        name: 'taac_dry_run',
        arguments: {
          toolId: 'contract.sign',
          input: { contractId: 'C100', signee: 'Alice', timestamp: 1731000000 },
          callerRole: 'user',
        },
      });
      const token = JSON.parse((dry.content[0] as any).text).dryRunApprovalToken;

      const exec = await harness.client.callTool({
        name: 'taac_execute',
        arguments: {
          toolId: 'contract.sign',
          input: { timestamp: 1731000000, contractId: 'C100', signee: 'Alice' },
          dryRunApprovalToken: token,
          callerRole: 'user',
        },
      });

      assert.equal(exec.isError, false, 'Canonical JCS must recognize identical key/values despite order');
      const receipt = JSON.parse((exec.content[0] as any).text);
      assert.equal(receipt.data.signed, true);
      await harness.close();
    });

    it('3.5 Tenant ID mismatch triggers 403 ERR_DRYRUN_INPUT_MISMATCH', async () => {
      const harness = await createTestHarness();

      const tool: ToolDefinition = {
        id: 'tenant.resource.allocate',
        version: '1.0.0',
        summary: 'Allocate tenant quota',
        mutates: true,
        policy: { minRole: 'team', requireDryRunBeforeExecute: true },
        input: z.object({ quota: z.number() }),
        output: z.object({ ok: z.boolean() }),
        dryRun: async () => ({ canExecute: true, preconditionStateHash: 'tq-1', diff: {} }),
        execute: async () => ({ data: { ok: true } }),
        undo: async () => {},
        goldenTests: [{ name: 'gt', input: { quota: 1 }, expectOutput: () => true }],
      };
      await harness.registry.registerTool(tool);

      const dry = await harness.client.callTool({
        name: 'taac_dry_run',
        arguments: { toolId: 'tenant.resource.allocate', input: { quota: 10 }, tenantId: 'tenant-corp-A', callerRole: 'team' },
      });
      const token = JSON.parse((dry.content[0] as any).text).dryRunApprovalToken;

      const exec = await harness.client.callTool({
        name: 'taac_execute',
        arguments: { toolId: 'tenant.resource.allocate', input: { quota: 10 }, dryRunApprovalToken: token, tenantId: 'tenant-corp-B', callerRole: 'team' },
      });

      assert.equal(exec.isError, true);
      const err = JSON.parse((exec.content[0] as any).text);
      assert.equal(err.code, 'ERR_DRYRUN_INPUT_MISMATCH');
      assert.equal(err.statusCode, 403);
      await harness.close();
    });

    it('3.6 Caller ID mismatch triggers 403 ERR_DRYRUN_INPUT_MISMATCH', async () => {
      const harness = await createTestHarness();

      const tool: ToolDefinition = {
        id: 'secure.action',
        version: '1.0.0',
        summary: 'Action tied to caller identity',
        mutates: true,
        policy: { minRole: 'user', requireDryRunBeforeExecute: true },
        input: z.object({ target: z.string() }),
        output: z.object({ ok: z.boolean() }),
        dryRun: async () => ({ canExecute: true, preconditionStateHash: 'sa-1', diff: {} }),
        execute: async () => ({ data: { ok: true } }),
        undo: async () => {},
        goldenTests: [{ name: 'gt', input: { target: 't1' }, expectOutput: () => true }],
      };
      await harness.registry.registerTool(tool);

      const dry = await harness.client.callTool({
        name: 'taac_dry_run',
        arguments: { toolId: 'secure.action', input: { target: 't1' }, callerId: 'authorized-agent-1' },
      });
      const token = JSON.parse((dry.content[0] as any).text).dryRunApprovalToken;

      const exec = await harness.client.callTool({
        name: 'taac_execute',
        arguments: { toolId: 'secure.action', input: { target: 't1' }, dryRunApprovalToken: token, callerId: 'malicious-agent-2' },
      });

      assert.equal(exec.isError, true);
      const err = JSON.parse((exec.content[0] as any).text);
      assert.equal(err.code, 'ERR_DRYRUN_INPUT_MISMATCH');
      assert.equal(err.statusCode, 403);
      await harness.close();
    });

    it('3.7 Cross-tool token substitution triggers 403 ERR_DRYRUN_INPUT_MISMATCH', async () => {
      const harness = await createTestHarness();

      const toolA: ToolDefinition = {
        id: 'doc.view',
        version: '1.0.0',
        summary: 'View doc',
        mutates: true,
        policy: { minRole: 'user', requireDryRunBeforeExecute: true },
        input: z.object({ docId: z.string() }),
        output: z.object({ ok: z.boolean() }),
        dryRun: async () => ({ canExecute: true, preconditionStateHash: 'dv-1', diff: {} }),
        execute: async () => ({ data: { ok: true } }),
        undo: async () => {},
        goldenTests: [{ name: 'gt', input: { docId: 'D1' }, expectOutput: () => true }],
      };
      const toolB: ToolDefinition = {
        id: 'doc.delete',
        version: '1.0.0',
        summary: 'Delete doc permanently',
        mutates: true,
        policy: { minRole: 'user', requireDryRunBeforeExecute: true },
        input: z.object({ docId: z.string() }),
        output: z.object({ ok: z.boolean() }),
        dryRun: async () => ({ canExecute: true, preconditionStateHash: 'dd-1', diff: {} }),
        execute: async () => ({ data: { ok: true } }),
        undo: async () => {},
        goldenTests: [{ name: 'gt', input: { docId: 'D1' }, expectOutput: () => true }],
      };
      await harness.registry.registerTool(toolA);
      await harness.registry.registerTool(toolB);

      const dry = await harness.client.callTool({
        name: 'taac_dry_run',
        arguments: { toolId: 'doc.view', input: { docId: 'D1' } },
      });
      const tokenA = JSON.parse((dry.content[0] as any).text).dryRunApprovalToken;

      const exec = await harness.client.callTool({
        name: 'taac_execute',
        arguments: { toolId: 'doc.delete', input: { docId: 'D1' }, dryRunApprovalToken: tokenA },
      });

      assert.equal(exec.isError, true);
      const err = JSON.parse((exec.content[0] as any).text);
      assert.equal(err.code, 'ERR_DRYRUN_INPUT_MISMATCH');
      assert.equal(err.statusCode, 403);
      await harness.close();
    });

    it('3.8 Forged signature bit-flip triggers 403 ERR_DRYRUN_TOKEN_INVALID', async () => {
      const harness = await createTestHarness();

      const tool: ToolDefinition = {
        id: 'crypto.test.tool',
        version: '1.0.0',
        summary: 'Test tool',
        mutates: true,
        policy: { minRole: 'user', requireDryRunBeforeExecute: true },
        input: z.object({ x: z.number() }),
        output: z.object({ ok: z.boolean() }),
        dryRun: async () => ({ canExecute: true, preconditionStateHash: 'ct-1', diff: {} }),
        execute: async () => ({ data: { ok: true } }),
        undo: async () => {},
        goldenTests: [{ name: 'gt', input: { x: 1 }, expectOutput: () => true }],
      };
      await harness.registry.registerTool(tool);

      const dry = await harness.client.callTool({
        name: 'taac_dry_run',
        arguments: { toolId: 'crypto.test.tool', input: { x: 1 } },
      });
      const validToken = JSON.parse((dry.content[0] as any).text).dryRunApprovalToken;
      const [payloadPart, sigPart] = validToken.split('.');

      const corruptedSig = sigPart.slice(0, -1) + (sigPart.slice(-1) === 'a' ? 'b' : 'a');
      const tamperedToken = `${payloadPart}.${corruptedSig}`;

      const exec = await harness.client.callTool({
        name: 'taac_execute',
        arguments: { toolId: 'crypto.test.tool', input: { x: 1 }, dryRunApprovalToken: tamperedToken },
      });

      assert.equal(exec.isError, true);
      const err = JSON.parse((exec.content[0] as any).text);
      assert.equal(err.code, 'ERR_DRYRUN_TOKEN_INVALID');
      assert.equal(err.statusCode, 403);
      await harness.close();
    });

    it('3.9 Missing approval token on tool requiring dry-run triggers 403 ERR_DRYRUN_TOKEN_INVALID', async () => {
      const harness = await createTestHarness();

      const tool: ToolDefinition = {
        id: 'nuclear.launch',
        version: '1.0.0',
        summary: 'Critical launch op',
        mutates: true,
        policy: { minRole: 'admin', requireDryRunBeforeExecute: true },
        input: z.object({ code: z.string() }),
        output: z.object({ launched: z.boolean() }),
        execute: async () => ({ data: { launched: true } }),
        undo: async () => {},
        goldenTests: [{ name: 'gt', input: { code: 'c1' }, expectOutput: () => true }],
      };
      await harness.registry.registerTool(tool);

      const exec = await harness.client.callTool({
        name: 'taac_execute',
        arguments: {
          toolId: 'nuclear.launch',
          input: { code: 'c1' },
          callerRole: 'admin',
        },
      });

      assert.equal(exec.isError, true);
      const err = JSON.parse((exec.content[0] as any).text);
      assert.equal(err.code, 'ERR_DRYRUN_TOKEN_INVALID');
      assert.equal(err.statusCode, 403);
      await harness.close();
    });
  });

  // =========================================================================
  // 4. TOKEN EXPIRATION
  // =========================================================================
  describe('4. Token Expiration Enforcement', () => {
    it('4.1 Expired dryRunApprovalToken triggers 401 ERR_DRYRUN_TOKEN_EXPIRED in taac_execute', async () => {
      let virtualTime = 1731000000000;
      const harness = await createTestHarness({
        callerRole: 'team',
        nowMs: () => virtualTime,
      });

      const tool: ToolDefinition = {
        id: 'session.expire.test',
        version: '1.0.0',
        summary: 'Test TTL expiration',
        mutates: true,
        policy: { minRole: 'team', requireDryRunBeforeExecute: true },
        input: z.object({ id: z.string() }),
        output: z.object({ ok: z.boolean() }),
        dryRun: async () => ({ canExecute: true, preconditionStateHash: 'se-1', diff: {} }),
        execute: async () => ({ data: { ok: true } }),
        undo: async () => {},
        goldenTests: [{ name: 'gt', input: { id: '1' }, expectOutput: () => true }],
      };
      await harness.registry.registerTool(tool);

      const dry = await harness.client.callTool({
        name: 'taac_dry_run',
        arguments: { toolId: 'session.expire.test', input: { id: '1' }, callerRole: 'team' },
      });
      const token = JSON.parse((dry.content[0] as any).text).dryRunApprovalToken;

      // Fast-forward 6 minutes (TTL is 5 minutes)
      virtualTime += 360_000;

      const exec = await harness.client.callTool({
        name: 'taac_execute',
        arguments: { toolId: 'session.expire.test', input: { id: '1' }, dryRunApprovalToken: token, callerRole: 'team' },
      });

      assert.equal(exec.isError, true);
      const err = JSON.parse((exec.content[0] as any).text);
      assert.equal(err.code, 'ERR_DRYRUN_TOKEN_EXPIRED');
      assert.equal(err.statusCode, 401);
      await harness.close();
    });

    it('4.2 Expired UndoRecord triggers 410 ERR_UNDO_EXPIRED in taac_undo', async () => {
      let virtualTime = 1731000000000;
      const harness = await createTestHarness({
        callerRole: 'team',
        nowMs: () => virtualTime,
      });

      const expiredUndoToken = 'undo_token_expired_123';
      await harness.ledger.recordUndo({
        undoToken: expiredUndoToken,
        executionId: 'exec_exp_01',
        tenantId: 'default',
        callerId: 'mcp-client',
        toolId: 'test.tool',
        undoData: {},
        createdAtMs: virtualTime - 700_000,
        expiresAtMs: virtualTime - 100_000,
        status: 'ACTIVE',
        receiptData: {} as any,
      });

      const undoRes = await harness.client.callTool({
        name: 'taac_undo',
        arguments: { undoToken: expiredUndoToken, callerRole: 'team' },
      });

      assert.equal(undoRes.isError, true);
      const err = JSON.parse((undoRes.content[0] as any).text);
      assert.equal(err.code, 'ERR_UNDO_EXPIRED');
      assert.equal(err.statusCode, 410);
      await harness.close();
    });

    it('4.3 UndoRecord marked EXPIRED in ledger triggers 410 ERR_UNDO_EXPIRED', async () => {
      const harness = await createTestHarness({ callerRole: 'team' });

      const prunedUndoToken = 'undo_token_pruned_999';
      await harness.ledger.recordUndo({
        undoToken: prunedUndoToken,
        executionId: 'exec_pruned_01',
        tenantId: 'default',
        callerId: 'mcp-client',
        toolId: 'test.tool',
        undoData: {},
        createdAtMs: Date.now() - 50_000,
        expiresAtMs: Date.now() + 50_000,
        status: 'EXPIRED',
        receiptData: {} as any,
      });

      const undoRes = await harness.client.callTool({
        name: 'taac_undo',
        arguments: { undoToken: prunedUndoToken, callerRole: 'team' },
      });

      assert.equal(undoRes.isError, true);
      const err = JSON.parse((undoRes.content[0] as any).text);
      assert.equal(err.code, 'ERR_UNDO_EXPIRED');
      assert.equal(err.statusCode, 410);
      await harness.close();
    });
  });

  // =========================================================================
  // 5. CONCURRENCY, PROTOCOL STABILITY & EDGE CASES
  // =========================================================================
  describe('5. Concurrency & Protocol Resilience', () => {
    it('5.1 Concurrent double-undo attack (10 parallel calls): exactly 1 succeeds, 9 return 409 ERR_ALREADY_UNDONE', async () => {
      const harness = await createTestHarness({ callerRole: 'team' });
      let compensationExecutionCount = 0;

      const tool: ToolDefinition = {
        id: 'fund.escrow.lock',
        version: '1.0.0',
        summary: 'Lock escrow funds',
        mutates: true,
        policy: { minRole: 'team' },
        input: z.object({ amount: z.number() }),
        output: z.object({ ok: z.boolean() }),
        execute: async () => ({ data: { ok: true }, undoPayload: { amount: 500 } }),
        undo: async () => {
          await new Promise((r) => setTimeout(r, 10));
          compensationExecutionCount++;
        },
        goldenTests: [{ name: 'gt', input: { amount: 10 }, expectOutput: () => true }],
      };
      await harness.registry.registerTool(tool);

      const exec = await harness.client.callTool({
        name: 'taac_execute',
        arguments: { toolId: 'fund.escrow.lock', input: { amount: 500 }, callerRole: 'team' },
      });
      const undoToken = JSON.parse((exec.content[0] as any).text).undoToken;

      const results = await Promise.all(
        Array.from({ length: 10 }, () =>
          harness.client.callTool({ name: 'taac_undo', arguments: { undoToken, callerRole: 'team' } })
        )
      );

      const successes = results.filter((r) => !r.isError);
      const conflicts = results.filter((r) => {
        if (!r.isError) return false;
        const err = JSON.parse((r.content[0] as any).text);
        return err.code === 'ERR_ALREADY_UNDONE' && err.statusCode === 409;
      });

      assert.equal(successes.length, 1, 'Exactly one concurrent undo must succeed');
      assert.equal(conflicts.length, 9, 'All 9 competing undo attempts must receive 409 ERR_ALREADY_UNDONE');
      assert.equal(compensationExecutionCount, 1, 'Underlying undo callback must execute strictly once');

      await harness.close();
    });

    it('5.2 Non-existent toolId and missing required arguments return structured error without protocol crash', async () => {
      const harness = await createTestHarness();

      const res1 = await harness.client.callTool({
        name: 'taac_execute',
        arguments: { toolId: 'non.existent.tool', input: {} },
      });
      assert.equal(res1.isError, true);
      const err1 = JSON.parse((res1.content[0] as any).text);
      assert.equal(err1.code, 'ERR_TOOL_NOT_FOUND');
      assert.equal(err1.statusCode, 404);

      const res2 = await harness.client.callTool({
        name: 'taac_undo',
        arguments: {},
      });
      assert.equal(res2.isError, true);
      const err2 = JSON.parse((res2.content[0] as any).text);
      assert.equal(err2.code, 'ERR_UNDO_TOKEN_NOT_FOUND');
      assert.equal(err2.statusCode, 400);

      const res3 = await harness.client.callTool({
        name: 'taac_inspect_tool',
        arguments: { toolId: 'ghost.tool' },
      });
      assert.equal(res3.isError, true);
      const err3 = JSON.parse((res3.content[0] as any).text);
      assert.equal(err3.code, 'ERR_TOOL_NOT_FOUND');
      assert.equal(err3.statusCode, 404);

      const res4 = await harness.client.callTool({
        name: 'ghost_direct_tool',
        arguments: {},
      });
      assert.equal(res4.isError, true);
      const err4 = JSON.parse((res4.content[0] as any).text);
      assert.equal(err4.code, 'ERR_TOOL_NOT_FOUND');
      assert.equal(err4.statusCode, 404);

      await harness.close();
    });
  });
});
