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
  pii,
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
  const vault = new PiiSessionVault('mcp-adversarial-secret-1234');
  const crypto = new WebCryptoProvider();

  const runtime = createRuntime({
    registry,
    undoLedger: ledger,
    piiVault: vault,
    systemSecret: 'mcp-system-secret-0001',
    crypto,
    ...(options?.nowMs ? { nowMs: options.nowMs } : {}),
  });

  const adapter = createMcpAdapter(runtime, {
    serverName: 'j-taac-mcp-adv-test',
    serverVersion: '0.1.0',
    mode: options?.mode ?? 'progressive',
    defaultCallerRole: options?.callerRole ?? 'user',
    allowUnverifiedClaimsForDev: true,
    piiVault: vault,
    ...(options?.nowMs ? { nowMs: options.nowMs } : {}),
  });

  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

  const client = new Client(
    { name: 'taac-adversarial-client', version: '1.0.0' },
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

describe('MCP Adapter — Adversarial Security & Reliability Invariants', () => {
  it('1. RBAC: blocks auditor caller from executing mutating tool with 403 ERR_FORBIDDEN', async () => {
    const harness = await createTestHarness({ mode: 'progressive' });
    let systemBalance = 500_000;

    const transferTool: ToolDefinition = {
      id: 'banking.account.transfer',
      version: '1.0.0',
      summary: 'Transfer balance between corporate accounts',
      mutates: true,
      policy: { minRole: 'auditor' }, // Even with minRole: auditor, mutates: true blocks execution!
      input: z.object({ amount: z.number().positive() }),
      output: z.object({ txId: z.string(), balance: z.number() }),
      execute: async (input) => {
        systemBalance -= (input as { amount: number }).amount;
        return { data: { txId: 'TX-001', balance: systemBalance } };
      },
      undo: async () => {},
      goldenTests: [{ name: 'gt', input: { amount: 100 }, expectOutput: () => true }],
    };
    await harness.registry.registerTool(transferTool);
    systemBalance = 500_000;

    const res = await harness.client.callTool({
      name: 'taac_execute',
      arguments: {
        toolId: 'banking.account.transfer',
        input: { amount: 50_000 },
        callerRole: 'auditor', // Malicious auditor attempting mutation
      },
    });

    assert.equal(res.isError, true);
    const errPayload = JSON.parse((res.content[0] as any).text);
    assert.equal(errPayload.code, 'ERR_FORBIDDEN');
    assert.equal(errPayload.statusCode, 403);
    assert.equal(systemBalance, 500_000, 'Balance must remain untouched');

    // Verify auditor CAN perform dry-run preview
    const dryRes = await harness.client.callTool({
      name: 'taac_dry_run',
      arguments: {
        toolId: 'banking.account.transfer',
        input: { amount: 50_000 },
        callerRole: 'auditor',
      },
    });
    assert.equal(dryRes.isError, false);

    await harness.close();
  });

  it('2. TOCTOU: state hash drift between dryRun and execute triggers 409 ERR_DRYRUN_STATE_DRIFT', async () => {
    const harness = await createTestHarness({ mode: 'progressive' });
    let underlyingDbState = 'db-version-seq-100';

    const inventoryTool: ToolDefinition = {
      id: 'warehouse.stock.reserve',
      version: '1.0.0',
      summary: 'Reserve warehouse inventory item',
      mutates: true,
      policy: { minRole: 'team', requireDryRunBeforeExecute: true },
      input: z.object({ sku: z.string(), qty: z.number() }),
      output: z.object({ reserved: z.boolean() }),
      dryRun: async () => ({
        canExecute: true,
        preconditionStateHash: underlyingDbState,
        diff: { before: { stock: 10 }, after: { stock: 8 } },
      }),
      execute: async () => ({
        data: { reserved: true },
        undoPayload: { sku: 'SKU-1' },
      }),
      undo: async () => {},
      goldenTests: [{ name: 'gt', input: { sku: 'SKU-1', qty: 2 }, expectOutput: () => true }],
    };
    await harness.registry.registerTool(inventoryTool);

    // 1. Dry run preview at initial state
    const dryRunRes = await harness.client.callTool({
      name: 'taac_dry_run',
      arguments: {
        toolId: 'warehouse.stock.reserve',
        input: { sku: 'SKU-1', qty: 2 },
        callerRole: 'team',
      },
    });
    assert.equal(dryRunRes.isError, false);
    const dryReceipt = JSON.parse((dryRunRes.content[0] as any).text);
    const approvalToken = dryReceipt.dryRunApprovalToken;

    // 2. State drifts concurrently (another customer reserved items)
    underlyingDbState = 'db-version-seq-101-drifted';

    // 3. Execution attempted with stale token
    const execRes = await harness.client.callTool({
      name: 'taac_execute',
      arguments: {
        toolId: 'warehouse.stock.reserve',
        input: { sku: 'SKU-1', qty: 2 },
        dryRunApprovalToken: approvalToken,
        callerRole: 'team',
      },
    });

    assert.equal(execRes.isError, true);
    const errPayload = JSON.parse((execRes.content[0] as any).text);
    assert.equal(errPayload.code, 'ERR_DRYRUN_STATE_DRIFT');
    assert.equal(errPayload.statusCode, 409);

    await harness.close();
  });

  it('3. Parameter Swap: altered input parameters trigger 403 ERR_DRYRUN_INPUT_MISMATCH', async () => {
    const harness = await createTestHarness({ mode: 'progressive' });

    const payoutTool: ToolDefinition = {
      id: 'payroll.disburse.bonus',
      version: '1.0.0',
      summary: 'Disburse employee bonus',
      mutates: true,
      policy: { minRole: 'team', requireDryRunBeforeExecute: true },
      input: z.object({ employeeId: z.string(), amountHalalas: z.number() }),
      output: z.object({ txId: z.string() }),
      dryRun: async () => ({
        canExecute: true,
        preconditionStateHash: 'payroll-hash-v1',
        diff: { before: {}, after: {} },
      }),
      execute: async () => ({
        data: { txId: 'TX-PAY-01' },
        undoPayload: {},
      }),
      undo: async () => {},
      goldenTests: [{ name: 'gt', input: { employeeId: 'E1', amountHalalas: 100 }, expectOutput: () => true }],
    };
    await harness.registry.registerTool(payoutTool);

    // 1. Dry run for safe amount: 5,000 Halalas (50 SAR)
    const dryRes = await harness.client.callTool({
      name: 'taac_dry_run',
      arguments: {
        toolId: 'payroll.disburse.bonus',
        input: { employeeId: 'EMP-007', amountHalalas: 5000 },
        callerRole: 'team',
      },
    });
    const token = JSON.parse((dryRes.content[0] as any).text).dryRunApprovalToken;

    // 2. Attacker attempts to execute with swapped amount: 50,000,000 Halalas
    const execRes = await harness.client.callTool({
      name: 'taac_execute',
      arguments: {
        toolId: 'payroll.disburse.bonus',
        input: { employeeId: 'EMP-007', amountHalalas: 50_000_000 },
        dryRunApprovalToken: token,
        callerRole: 'team',
      },
    });

    assert.equal(execRes.isError, true);
    const errPayload = JSON.parse((execRes.content[0] as any).text);
    assert.equal(errPayload.code, 'ERR_DRYRUN_INPUT_MISMATCH');
    assert.equal(errPayload.statusCode, 403);

    await harness.close();
  });

  it('4. Double-Undo: invoking taac_undo a second time triggers 409 ERR_ALREADY_UNDONE', async () => {
    const harness = await createTestHarness({ mode: 'progressive' });
    let rollbackCount = 0;

    const reversableTool: ToolDefinition = {
      id: 'billing.credit.grant',
      version: '1.0.0',
      summary: 'Grant promotional wallet credit',
      mutates: true,
      policy: { minRole: 'team' },
      input: z.object({ amount: z.number() }),
      output: z.object({ granted: z.boolean() }),
      execute: async () => ({
        data: { granted: true },
        undoPayload: { amount: 100 },
      }),
      undo: async () => {
        rollbackCount++;
      },
      goldenTests: [{ name: 'gt', input: { amount: 100 }, expectOutput: () => true }],
    };
    await harness.registry.registerTool(reversableTool);
    rollbackCount = 0;

    const execRes = await harness.client.callTool({
      name: 'taac_execute',
      arguments: {
        toolId: 'billing.credit.grant',
        input: { amount: 100 },
        callerRole: 'team',
      },
    });
    const undoToken = JSON.parse((execRes.content[0] as any).text).undoToken;
    assert.ok(undoToken);

    // First undo succeeds
    const undo1 = await harness.client.callTool({
      name: 'taac_undo',
      arguments: { undoToken, callerRole: 'team' },
    });
    assert.equal(undo1.isError, false);
    assert.equal(rollbackCount, 1);

    // Second undo fails closed
    const undo2 = await harness.client.callTool({
      name: 'taac_undo',
      arguments: { undoToken, callerRole: 'team' },
    });
    assert.equal(undo2.isError, true);
    const errPayload = JSON.parse((undo2.content[0] as any).text);
    assert.equal(errPayload.code, 'ERR_ALREADY_UNDONE');
    assert.equal(errPayload.statusCode, 409);
    assert.equal(rollbackCount, 1, 'Undo handler must not execute twice');

    await harness.close();
  });

  it('5. Expired Tokens: dryRun expiration triggers 401 and undo expiration triggers 410', async () => {
    let virtualClock = 1731000000000;
    const harness = await createTestHarness({
      mode: 'progressive',
      callerRole: 'team',
      nowMs: () => virtualClock,
    });

    const tool: ToolDefinition = {
      id: 'security.session.terminate',
      version: '1.0.0',
      summary: 'Terminate active session',
      mutates: true,
      policy: { minRole: 'team', requireDryRunBeforeExecute: true, dryRunApprovalTokenTtlMs: 5000 },
      input: z.object({ sessionId: z.string() }),
      output: z.object({ terminated: z.boolean() }),
      dryRun: async () => ({
        canExecute: true,
        preconditionStateHash: 'hash-v1',
        diff: { before: {}, after: {} },
      }),
      execute: async () => ({
        data: { terminated: true },
        undoPayload: { sessionId: 'S1' },
      }),
      undo: async () => {},
      goldenTests: [{ name: 'gt', input: { sessionId: 'S1' }, expectOutput: () => true }],
    };
    await harness.registry.registerTool(tool);

    // 1. Dry run with 5-second TTL
    const dryRes = await harness.client.callTool({
      name: 'taac_dry_run',
      arguments: {
        toolId: 'security.session.terminate',
        input: { sessionId: 'S1' },
        callerRole: 'team',
      },
    });
    const dryToken = JSON.parse((dryRes.content[0] as any).text).dryRunApprovalToken;

    // Advance clock by 5m10s (exceeds default 5-minute / 300,000ms TTL)
    virtualClock += 310_000;

    // Execute must fail with 401
    const execRes = await harness.client.callTool({
      name: 'taac_execute',
      arguments: {
        toolId: 'security.session.terminate',
        input: { sessionId: 'S1' },
        dryRunApprovalToken: dryToken,
        callerRole: 'team',
      },
    });
    assert.equal(execRes.isError, true);
    const errDry = JSON.parse((execRes.content[0] as any).text);
    assert.equal(errDry.code, 'ERR_DRYRUN_TOKEN_EXPIRED');
    assert.equal(errDry.statusCode, 401);

    // 2. Test undo expiration: save an already-expired record into ledger
    const expiredUndoToken = 'undo_test_expired_token_001';
    await harness.ledger.recordUndo({
      undoToken: expiredUndoToken,
      executionId: 'exec_test_001',
      tenantId: 'default',
      callerId: 'test-user',
      toolId: 'security.session.terminate',
      undoData: {},
      createdAtMs: virtualClock - 100_000,
      expiresAtMs: virtualClock - 5_000, // Expired 5 seconds ago
      status: 'ACTIVE',
      receiptData: {} as any,
    });

    const undoRes = await harness.client.callTool({
      name: 'taac_undo',
      arguments: { undoToken: expiredUndoToken },
    });
    assert.equal(undoRes.isError, true);
    const errUndo = JSON.parse((undoRes.content[0] as any).text);
    assert.equal(errUndo.code, 'ERR_UNDO_EXPIRED');
    assert.equal(errUndo.statusCode, 410);

    await harness.close();
  });

  it('6. Compensation Failure: external undo failure returns 500 ERR_COMPENSATION_FAILED and marks ledger', async () => {
    const harness = await createTestHarness({ mode: 'progressive' });

    const failingUndoTool: ToolDefinition = {
      id: 'payment.escrow.release',
      version: '1.0.0',
      summary: 'Release escrow funds to vendor',
      mutates: true,
      policy: { minRole: 'team' },
      input: z.object({ escrowId: z.string() }),
      output: z.object({ released: z.boolean() }),
      execute: async () => ({
        data: { released: true },
        undoPayload: { escrowId: 'ESC-99' },
      }),
      undo: async () => {
        throw new Error('SAMA RTGS central switch connection timeout');
      },
      goldenTests: [{ name: 'gt', input: { escrowId: 'ESC-99' }, expectOutput: () => true }],
    };
    await harness.registry.registerTool(failingUndoTool);

    const execRes = await harness.client.callTool({
      name: 'taac_execute',
      arguments: {
        toolId: 'payment.escrow.release',
        input: { escrowId: 'ESC-99' },
        callerRole: 'team',
      },
    });
    const undoToken = JSON.parse((execRes.content[0] as any).text).undoToken;

    const undoRes = await harness.client.callTool({
      name: 'taac_undo',
      arguments: { undoToken, callerRole: 'team' },
    });

    assert.equal(undoRes.isError, true);
    const errPayload = JSON.parse((undoRes.content[0] as any).text);
    assert.equal(errPayload.code, 'ERR_COMPENSATION_FAILED');
    assert.equal(errPayload.statusCode, 500);

    // Verify atomic ledger status transition to COMPENSATION_FAILED
    const record = await harness.ledger.getUndoRecord(undoToken);
    assert.equal(record?.status, 'COMPENSATION_FAILED');
    assert.ok((record?.compensationFailureReason ?? (record as any)?.failureReason)?.includes('SAMA RTGS'));

    await harness.close();
  });

  it('7. Saudi PDPL: CallToolResult contains 0.0 B raw citizen PII and emits pii_ref handles only', async () => {
    const harness = await createTestHarness({ mode: 'progressive' });

    const citizenSchema = z.object({
      nationalId: pii(z.string(), { category: 'national_id', redaction: 'tokenize' }),
      email: pii(z.string().email(), { category: 'email', redaction: 'tokenize' }),
      phone: pii(z.string(), { category: 'phone', redaction: 'tokenize' }),
      iban: pii(z.string(), { category: 'iban', redaction: 'tokenize' }),
      tier: z.string(), // non-PII
    });

    const rawCitizen = {
      nationalId: '1098765432',
      email: 'citizen.example@example.sa',
      phone: '+966501234567',
      iban: 'SA0380000000608010161234',
      tier: 'PLATINUM',
    };

    const citizenTool: ToolDefinition = {
      id: 'gov.citizen.profile.fetch',
      version: '1.0.0',
      summary: 'Fetch verified citizen registration data',
      mutates: false,
      policy: { minRole: 'user' },
      input: z.object({ id: z.string() }),
      output: citizenSchema,
      execute: async () => ({ data: rawCitizen }),
      goldenTests: [{ name: 'gt', input: { id: '1' }, expectOutput: () => true }],
    };
    await harness.registry.registerTool(citizenTool);

    const res = await harness.client.callTool({
      name: 'taac_execute',
      arguments: {
        toolId: 'gov.citizen.profile.fetch',
        input: { id: '1' },
        callerRole: 'user',
      },
    });

    assert.equal(res.isError, false);
    const resultText = (res.content[0] as any).text;

    // 1. Strict raw PII zero-exposure assertion
    assert.equal(resultText.includes('1098765432'), false, 'Raw National ID must never appear in MCP response');
    assert.equal(resultText.includes('citizen.example@example.sa'), false, 'Raw Email must never appear');
    assert.equal(resultText.includes('+966501234567'), false, 'Raw Phone must never appear');
    assert.equal(resultText.includes('SA0380000000608010161234'), false, 'Raw IBAN must never appear');

    // 2. Tokenized handles format assertion
    const parsed = JSON.parse(resultText);
    assert.match(parsed.data.nationalId, /^pii_ref:[0-9a-f]{16}$/);
    assert.match(parsed.data.email, /^pii_ref:[0-9a-f]{16}$/);
    assert.match(parsed.data.phone, /^pii_ref:[0-9a-f]{16}$/);
    assert.match(parsed.data.iban, /^pii_ref:[0-9a-f]{16}$/);
    assert.equal(parsed.data.tier, 'PLATINUM');

    // 3. Inbound round-trip resolution
    const verifyTool: ToolDefinition = {
      id: 'gov.citizen.verify',
      version: '1.0.0',
      summary: 'Verify citizen national ID format',
      mutates: false,
      policy: { minRole: 'user' },
      input: z.object({
        nationalId: pii(z.string().regex(/^[12]\d{9}$/), { category: 'national_id' }),
      }),
      output: z.object({ valid: z.boolean() }),
      execute: async (input) => ({
        data: { valid: (input as { nationalId: string }).nationalId === '1098765432' },
      }),
      goldenTests: [{ name: 'gt', input: { nationalId: '1098765432' }, expectOutput: () => true }],
    };
    await harness.registry.registerTool(verifyTool);

    // Pass handle back in inbound tool call
    const roundTripRes = await harness.client.callTool({
      name: 'taac_execute',
      arguments: {
        toolId: 'gov.citizen.verify',
        input: { nationalId: parsed.data.nationalId },
        callerRole: 'user',
      },
    });
    assert.equal(roundTripRes.isError, false);
    const roundTripData = JSON.parse((roundTripRes.content[0] as any).text);
    assert.equal(roundTripData.data.valid, true);

    await harness.close();
  });

  it('8. Unknown Handle: rejected with 400 ERR_UNKNOWN_PII_REF when handle is unrecognized or fabricated', async () => {
    const harness = await createTestHarness({ mode: 'progressive' });

    const queryTool: ToolDefinition = {
      id: 'telecom.account.lookup',
      version: '1.0.0',
      summary: 'Lookup account by national ID',
      mutates: false,
      policy: { minRole: 'user' },
      input: z.object({
        nationalId: pii(z.string(), { category: 'national_id' }),
      }),
      output: z.object({ found: z.boolean() }),
      execute: async () => ({ data: { found: true } }),
      goldenTests: [{ name: 'gt', input: { nationalId: '1098765432' }, expectOutput: () => true }],
    };
    await harness.registry.registerTool(queryTool);

    // Attacker fabricates an arbitrary pii_ref handle not present in PiiSessionVault
    const res = await harness.client.callTool({
      name: 'taac_execute',
      arguments: {
        toolId: 'telecom.account.lookup',
        input: { nationalId: 'pii_ref:deadbeefcafebabe' },
        callerRole: 'user',
      },
    });

    assert.equal(res.isError, true);
    const errPayload = JSON.parse((res.content[0] as any).text);
    assert.equal(errPayload.code, 'ERR_UNKNOWN_PII_REF');
    assert.equal(errPayload.statusCode, 400);

    await harness.close();
  });
});
