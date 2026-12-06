import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';

if (!globalThis.crypto) {
  (globalThis as any).crypto = webcrypto;
}

import { z } from 'zod';
import {
  ToolRegistry,
  createRegistry,
  executeTool,
  dryRunTool,
  undoTool,
  createRuntime,
  InMemoryUndoLedger,
  PiiSessionVault,
  pii,
  TaacError,
  TAAC_ERROR_CODES,
  WebCryptoProvider,
  generateCsprngHex,
} from '../src/index.ts';
import type { ToolDefinition, ToolContext } from '../src/types.ts';

describe('Execution Pipeline, Boot-Time Gate & Compensation Engine (M4)', () => {
  const crypto = new WebCryptoProvider();
  const SYSTEM_SECRET = 'test-taac-secret-key-12345';

  function createMockContext(overrides?: Partial<ToolContext>): ToolContext {
    return {
      tenantId: 'tenant-saudi-01',
      callerId: 'user-example',
      callerRole: 'admin',
      idempotencyKey: `idemp-${Date.now().toString(36)}-${generateCsprngHex(6)}`,
      ports: {},
      computeStateHash: async () => 'state-hash-v1',
      nowIso: () => new Date().toISOString(),
      nowMs: () => Date.now(),
      ...overrides,
    };
  }

  /* ========================================================================= */
  /* 1. Boot-Time goldenTests Gate                                             */
  /* ========================================================================= */
  describe('Boot-Time goldenTests Gate', () => {
    it('rejects tool without goldenTests with ERR_TOOL_UNVERIFIED (HTTP 400)', async () => {
      const registry = new ToolRegistry();
      const toolWithoutTests: ToolDefinition = {
        id: 'no.tests.tool',
        version: '1.0.0',
        summary: 'Hollow tool with no tests',
        mutates: false,
        policy: { minRole: 'user' },
        input: z.object({ query: z.string() }),
        output: z.object({ result: z.string() }),
        execute: async () => ({ data: { result: 'ok' } }),
      };

      await assert.rejects(
        async () => registry.registerTool(toolWithoutTests),
        (err: any) => {
          assert.equal(err.code, TAAC_ERROR_CODES.ERR_TOOL_UNVERIFIED);
          assert.equal(err.statusCode, 400);
          assert.ok(err.message.includes('has no goldenTests defined'));
          return true;
        }
      );
    });

    it('rejects tool with empty goldenTests array ([]) with ERR_TOOL_UNVERIFIED', async () => {
      const registry = new ToolRegistry();
      const toolWithEmptyTests: ToolDefinition = {
        id: 'empty.tests.tool',
        version: '1.0.0',
        summary: 'Hollow tool with empty tests',
        mutates: false,
        policy: { minRole: 'user' },
        input: z.object({}),
        output: z.object({}),
        execute: async () => ({ data: {} }),
        goldenTests: [],
      };

      await assert.rejects(
        async () => registry.registerTool(toolWithEmptyTests),
        (err: any) => {
          assert.equal(err.code, TAAC_ERROR_CODES.ERR_TOOL_UNVERIFIED);
          assert.equal(err.statusCode, 400);
          return true;
        }
      );
    });

    it('rejects tool when golden test expectOutput returns false', async () => {
      const registry = new ToolRegistry();
      const toolFailingAssertion: ToolDefinition = {
        id: 'failing.assert.tool',
        version: '1.0.0',
        summary: 'Tool that returns bad output',
        mutates: false,
        policy: { minRole: 'user' },
        input: z.object({ val: z.number() }),
        output: z.object({ val: z.number() }),
        execute: async (input) => ({ data: { val: input.val + 10 } }),
        goldenTests: [
          {
            name: 'fails assertion',
            input: { val: 5 },
            expectOutput: (out) => out.val === 5, // Fails: 15 !== 5
          },
        ],
      };

      await assert.rejects(
        async () => registry.registerTool(toolFailingAssertion),
        (err: any) => {
          assert.equal(err.code, TAAC_ERROR_CODES.ERR_TOOL_UNVERIFIED);
          assert.ok(err.message.includes('Output validation assertion returned false'));
          return true;
        }
      );
    });

    it('rejects tool when execute throws during golden test execution', async () => {
      const registry = new ToolRegistry();
      const crashingTool: ToolDefinition = {
        id: 'crashing.tool',
        version: '1.0.0',
        summary: 'Tool that crashes at boot',
        mutates: false,
        policy: { minRole: 'user' },
        input: z.object({}),
        output: z.object({}),
        execute: async () => {
          throw new Error('Database connection timed out');
        },
        goldenTests: [
          {
            name: 'smoke test',
            input: {},
            expectOutput: () => true,
          },
        ],
      };

      await assert.rejects(
        async () => registry.registerTool(crashingTool),
        (err: any) => {
          assert.equal(err.code, TAAC_ERROR_CODES.ERR_TOOL_UNVERIFIED);
          assert.ok(err.message.includes('Database connection timed out'));
          return true;
        }
      );
    });

    it('successfully registers valid tool and exposes registry query methods', async () => {
      const registry = new ToolRegistry();
      const validTool: ToolDefinition = {
        id: 'valid.echo.tool',
        version: '1.0.0',
        summary: 'Echo input text',
        mutates: false,
        policy: { minRole: 'user' },
        input: z.object({ text: z.string() }),
        output: z.object({ echo: z.string() }),
        execute: async (input) => ({ data: { echo: input.text } }),
        goldenTests: [
          {
            name: 'echoes accurately',
            input: { text: 'Sovereign J-TaaC' },
            expectOutput: (out) => out.echo === 'Sovereign J-TaaC',
          },
        ],
      };

      await registry.registerTool(validTool);

      assert.equal(registry.size(), 1);
      assert.equal(registry.hasTool('valid.echo.tool'), true);
      assert.equal(registry.has('valid.echo.tool'), true);
      assert.equal(registry.getTool('valid.echo.tool')?.id, 'valid.echo.tool');
      assert.equal(registry.listTools().length, 1);

      assert.equal(registry.unregisterTool('valid.echo.tool'), true);
      assert.equal(registry.size(), 0);
      assert.equal(registry.hasTool('valid.echo.tool'), false);
    });
  });

  /* ========================================================================= */
  /* 2. Automated verifyUndo: true Round-Trip Symmetry Gate                   */
  /* ========================================================================= */
  describe('Automated verifyUndo: true Round-Trip State Symmetry', () => {
    it('rejects mutating tool with verifyUndo: true if undo handler is missing', async () => {
      const registry = new ToolRegistry();
      const missingUndoTool: ToolDefinition = {
        id: 'missing.undo.tool',
        version: '1.0.0',
        summary: 'Mutating tool claiming verifyUndo without undo',
        mutates: true,
        policy: { minRole: 'team' },
        input: z.object({ count: z.number() }),
        output: z.object({ count: z.number() }),
        execute: async (input) => ({ data: { count: input.count } }),
        // undo handler intentionally omitted
        goldenTests: [
          {
            name: 'verify undo round-trip',
            input: { count: 10 },
            expectOutput: () => true,
            verifyUndo: true,
          },
        ],
      };

      await assert.rejects(
        async () => registry.registerTool(missingUndoTool),
        (err: any) => {
          assert.equal(err.code, TAAC_ERROR_CODES.ERR_TOOL_UNVERIFIED);
          assert.ok(err.message.includes('does not implement an undo handler'));
          return true;
        }
      );
    });

    it('rejects mutating tool when post-undo state differs from pre-execute state (state asymmetry)', async () => {
      const registry = new ToolRegistry();
      let dbCounter = 0;

      const leakyMutatingTool: ToolDefinition = {
        id: 'leaky.counter.tool',
        version: '1.0.0',
        summary: 'Counter that fails to reverse fully',
        mutates: true,
        policy: { minRole: 'team' },
        input: z.object({ inc: z.number() }),
        output: z.object({ current: z.number() }),
        execute: async (input, ctx) => {
          dbCounter += input.inc;
          return {
            data: { current: dbCounter },
            undoPayload: { inc: input.inc },
          };
        },
        undo: async (undoData, ctx) => {
          // Bug: only decrements by 1 instead of undoData.inc
          dbCounter -= 1;
        },
        goldenTests: [
          {
            name: 'leaky symmetry check',
            mockPorts: () => ({
              computeStateHash: async () => `hash-counter-${dbCounter}`,
            }),
            input: { inc: 5 },
            expectOutput: (out) => out.current === 5,
            verifyUndo: true,
          },
        ],
      };

      await assert.rejects(
        async () => registry.registerTool(leakyMutatingTool),
        (err: any) => {
          assert.equal(err.code, TAAC_ERROR_CODES.ERR_TOOL_UNVERIFIED);
          assert.ok(err.message.includes('State asymmetry detected during verifyUndo'));
          return true;
        }
      );
    });

    it('passes registration when verifyUndo achieves exact state symmetry', async () => {
      const registry = new ToolRegistry();
      const stateStore = new Map<string, string>();

      const reversibleTool: ToolDefinition = {
        id: 'store.set',
        version: '1.0.0',
        summary: 'Store key-value with reversible undo',
        mutates: true,
        policy: { minRole: 'team' },
        input: z.object({ key: z.string(), value: z.string() }),
        output: z.object({ key: z.string(), prev: z.string().optional() }),
        execute: async (input) => {
          const prev = stateStore.get(input.key);
          stateStore.set(input.key, input.value);
          return {
            data: { key: input.key, prev },
            undoPayload: { key: input.key, prev },
          };
        },
        undo: async (undoPayload) => {
          if (undoPayload.prev !== undefined) {
            stateStore.set(undoPayload.key, undoPayload.prev);
          } else {
            stateStore.delete(undoPayload.key);
          }
        },
        goldenTests: [
          {
            name: 'exact symmetry test',
            mockPorts: () => ({
              computeStateHash: async () => {
                const entries = Array.from(stateStore.entries()).sort();
                return JSON.stringify(entries);
              },
            }),
            input: { key: 'theme', value: 'dark' },
            expectOutput: (out) => out.key === 'theme',
            verifyUndo: true,
          },
        ],
      };

      await registry.registerTool(reversibleTool);
      assert.equal(registry.hasTool('store.set'), true);
      assert.equal(stateStore.size, 0); // Must be clean post-undo
    });
  });

  /* ========================================================================= */
  /* 3. dryRunApprovalToken, TOCTOU State Drift & Parameter Swap             */
  /* ========================================================================= */
  describe('dryRun Approval Token, TOCTOU State Drift & Parameter Swap Defense', () => {
    let invoiceDatabaseState = 'db-state-invoice-seq-100';

    const invoiceTool: ToolDefinition = {
      id: 'finance.invoice.create',
      version: '1.0.0',
      summary: 'Create e-invoice with dry-run preview',
      mutates: true,
      policy: {
        minRole: 'team',
        requireDryRunBeforeExecute: true,
      },
      input: z.object({
        customer: z.string(),
        amountHalalas: z.number().int().positive(),
      }),
      output: z.object({
        invoiceId: z.string(),
        total: z.number(),
      }),
      dryRun: async (input, ctx) => ({
        canExecute: true,
        preconditionStateHash: invoiceDatabaseState,
        diff: {
          before: { count: 100 },
          after: { count: 101, addedAmount: input.amountHalalas },
        },
      }),
      execute: async (input, ctx) => ({
        data: { invoiceId: 'INV-2026-001', total: input.amountHalalas },
        undoPayload: { invoiceId: 'INV-2026-001' },
      }),
      undo: async () => {},
      goldenTests: [
        {
          name: 'dry-run and execute test',
          input: { customer: 'J-Tech Saudi', amountHalalas: 15000 },
          expectOutput: (out) => out.invoiceId === 'INV-2026-001',
        },
      ],
    };

    it('issues dryRunApprovalToken during dryRun and executes successfully with token', async () => {
      const ledger = new InMemoryUndoLedger();
      const ctx = createMockContext({
        computeStateHash: async () => invoiceDatabaseState,
      });

      const dryRunReceipt = await dryRunTool(
        invoiceTool,
        ctx,
        { customer: 'J-Tech Saudi', amountHalalas: 50000 },
        { systemSecret: SYSTEM_SECRET, crypto }
      );

      assert.equal(dryRunReceipt.canExecute, true);
      assert.ok(dryRunReceipt.dryRunApprovalToken);
      assert.equal(dryRunReceipt.preconditionStateHash, invoiceDatabaseState);

      // Execute with the issued dryRunApprovalToken
      ctx.dryRunApprovalToken = dryRunReceipt.dryRunApprovalToken;

      const execReceipt = await executeTool(
        invoiceTool,
        ctx,
        { customer: 'J-Tech Saudi', amountHalalas: 50000 },
        { undoLedger: ledger, systemSecret: SYSTEM_SECRET, crypto }
      );

      assert.equal(execReceipt.data.invoiceId, 'INV-2026-001');
      assert.equal(execReceipt.data.total, 50000);
      assert.ok(execReceipt.undoToken);

      const savedUndo = await ledger.getUndoRecord(execReceipt.undoToken!);
      assert.ok(savedUndo);
      assert.equal(savedUndo.status, 'ACTIVE');
    });

    it('rejects execute with 403 ERR_DRYRUN_TOKEN_INVALID when approval token is missing', async () => {
      const ctx = createMockContext({
        computeStateHash: async () => invoiceDatabaseState,
      });

      await assert.rejects(
        async () =>
          executeTool(
            invoiceTool,
            ctx,
            { customer: 'J-Tech', amountHalalas: 1000 },
            { systemSecret: SYSTEM_SECRET, crypto }
          ),
        (err: any) => {
          assert.equal(err.code, TAAC_ERROR_CODES.ERR_DRYRUN_TOKEN_INVALID);
          assert.equal(err.statusCode, 403);
          return true;
        }
      );
    });

    it('detects parameter swap attack: throws 403 ERR_DRYRUN_INPUT_MISMATCH', async () => {
      const ctx = createMockContext({
        computeStateHash: async () => invoiceDatabaseState,
      });

      const dryRunReceipt = await dryRunTool(
        invoiceTool,
        ctx,
        { customer: 'J-Tech Saudi', amountHalalas: 10000 },
        { systemSecret: SYSTEM_SECRET, crypto }
      );

      // Malicious attempt: caller presents token for 10000 halalas but executes with 999999
      ctx.dryRunApprovalToken = dryRunReceipt.dryRunApprovalToken;

      await assert.rejects(
        async () =>
          executeTool(
            invoiceTool,
            ctx,
            { customer: 'J-Tech Saudi', amountHalalas: 999999 },
            { systemSecret: SYSTEM_SECRET, crypto }
          ),
        (err: any) => {
          assert.equal(err.code, TAAC_ERROR_CODES.ERR_DRYRUN_INPUT_MISMATCH);
          assert.equal(err.statusCode, 403);
          return true;
        }
      );
    });

    it('detects TOCTOU state drift: throws 409 ERR_DRYRUN_STATE_DRIFT when db state altered', async () => {
      let state = 'db-state-seq-100';
      const ctx = createMockContext({
        computeStateHash: async () => state,
      });

      const dryRunReceipt = await dryRunTool(
        invoiceTool,
        ctx,
        { customer: 'J-Tech Saudi', amountHalalas: 15000 },
        { systemSecret: SYSTEM_SECRET, crypto }
      );

      ctx.dryRunApprovalToken = dryRunReceipt.dryRunApprovalToken;

      // Underlying state changes before execute (another transaction committed)
      state = 'db-state-seq-101-drifted';

      await assert.rejects(
        async () =>
          executeTool(
            invoiceTool,
            ctx,
            { customer: 'J-Tech Saudi', amountHalalas: 15000 },
            { systemSecret: SYSTEM_SECRET, crypto }
          ),
        (err: any) => {
          assert.equal(err.code, TAAC_ERROR_CODES.ERR_DRYRUN_STATE_DRIFT);
          assert.equal(err.statusCode, 409);
          assert.ok(err.message.includes('Precondition state drift detected'));
          return true;
        }
      );
    });

    it('detects expired dryRunApprovalToken: throws 401 ERR_DRYRUN_TOKEN_EXPIRED', async () => {
      let currentTime = 1731000000000;
      const ctx = createMockContext({
        computeStateHash: async () => invoiceDatabaseState,
        nowMs: () => currentTime,
      });

      // Issue token with 5-second TTL
      const dryRunReceipt = await dryRunTool(
        invoiceTool,
        ctx,
        { customer: 'J-Tech Saudi', amountHalalas: 25000 },
        { systemSecret: SYSTEM_SECRET, crypto, tokenTtlMs: 5000 }
      );

      ctx.dryRunApprovalToken = dryRunReceipt.dryRunApprovalToken;

      // Advance time beyond token expiration (currentTime + 10s > expiresAtUnixMs)
      currentTime += 10000;

      await assert.rejects(
        async () =>
          executeTool(
            invoiceTool,
            ctx,
            { customer: 'J-Tech Saudi', amountHalalas: 25000 },
            { systemSecret: SYSTEM_SECRET, crypto }
          ),
        (err: any) => {
          assert.equal(err.code, TAAC_ERROR_CODES.ERR_DRYRUN_TOKEN_EXPIRED);
          assert.equal(err.statusCode, 401);
          assert.ok(err.message.includes('expired'));
          return true;
        }
      );
    });
  });

  /* ========================================================================= */
  /* 4. Idempotency Deduplication & Replay Cache                              */
  /* ========================================================================= */
  describe('Idempotency Replay Deduplication', () => {
    let executionCounter = 0;

    const counterTool: ToolDefinition = {
      id: 'system.counter.inc',
      version: '1.0.0',
      summary: 'Increments counter with idempotency',
      mutates: true,
      policy: { minRole: 'user' },
      input: z.object({ amount: z.number() }),
      output: z.object({ count: z.number() }),
      execute: async (input) => {
        executionCounter += input.amount;
        return {
          data: { count: executionCounter },
          undoPayload: { count: executionCounter },
        };
      },
      undo: async () => {},
      goldenTests: [
        { name: 't1', input: { amount: 1 }, expectOutput: (o) => o.count >= 1 },
      ],
    };

    it('returns cached receipt on replayed idempotencyKey without re-executing', async () => {
      const ledger = new InMemoryUndoLedger();
      const fixedIdempotencyKey = 'fixed-uuid-order-12345';
      const ctx = createMockContext({ idempotencyKey: fixedIdempotencyKey });

      executionCounter = 100;

      // First call
      const receipt1 = await executeTool(
        counterTool,
        ctx,
        { amount: 5 },
        { undoLedger: ledger, systemSecret: SYSTEM_SECRET, crypto }
      );

      assert.equal(receipt1.data.count, 105);
      assert.equal(executionCounter, 105);
      assert.equal(receipt1.replay, undefined);

      // Second call with same idempotencyKey
      const receipt2 = await executeTool(
        counterTool,
        ctx,
        { amount: 5 },
        { undoLedger: ledger, systemSecret: SYSTEM_SECRET, crypto }
      );

      assert.equal(receipt2.data.count, 105);
      assert.equal(receipt2.replay, true);
      assert.equal(executionCounter, 105); // Must not increment again!
    });
  });

  /* ========================================================================= */
  /* 5. Undo Lifecycle, Double-Undo & Compensation Failure Dead-Letters        */
  /* ========================================================================= */
  describe('Undo Lifecycle, Double-Undo & Compensation Failure Dead-Letters', () => {
    let testBalance = 1000;

    const transferTool: ToolDefinition = {
      id: 'finance.transfer',
      version: '1.0.0',
      summary: 'Fund transfer with compensation',
      mutates: true,
      policy: { minRole: 'team' },
      input: z.object({ amount: z.number() }),
      output: z.object({ balance: z.number() }),
      execute: async (input) => {
        testBalance -= input.amount;
        return {
          data: { balance: testBalance },
          undoPayload: { refundedAmount: input.amount },
        };
      },
      undo: async (undoPayload) => {
        if (undoPayload.refundedAmount === 9999) {
          throw new Error('Bank gateway timeout during compensation');
        }
        testBalance += undoPayload.refundedAmount;
      },
      goldenTests: [
        { name: 'smoke', input: { amount: 10 }, expectOutput: () => true },
      ],
    };

    it('executes successful undo and updates ledger state to UNDONE', async () => {
      const ledger = new InMemoryUndoLedger();
      const ctx = createMockContext();
      testBalance = 500;

      const execRes = await executeTool(
        transferTool,
        ctx,
        { amount: 100 },
        { undoLedger: ledger, systemSecret: SYSTEM_SECRET, crypto }
      );

      assert.equal(testBalance, 400);
      assert.ok(execRes.undoToken);

      // Perform undo
      await undoTool(execRes.undoToken!, {
        undoLedger: ledger,
        tools: [transferTool],
      });

      assert.equal(testBalance, 500); // Balance restored

      const record = await ledger.getUndoRecord(execRes.undoToken!);
      assert.equal(record?.status, 'UNDONE');
      assert.ok(record?.undoneAtMs);
    });

    it('rejects double undo on same token with 409 ERR_ALREADY_UNDONE', async () => {
      const ledger = new InMemoryUndoLedger();
      const ctx = createMockContext();
      testBalance = 500;

      const execRes = await executeTool(
        transferTool,
        ctx,
        { amount: 50 },
        { undoLedger: ledger, systemSecret: SYSTEM_SECRET, crypto }
      );

      // First undo succeeds
      await undoTool(execRes.undoToken!, {
        undoLedger: ledger,
        tools: [transferTool],
      });

      // Second undo fails closed
      await assert.rejects(
        async () =>
          undoTool(execRes.undoToken!, {
            undoLedger: ledger,
            tools: [transferTool],
          }),
        (err: any) => {
          assert.equal(err.code, TAAC_ERROR_CODES.ERR_ALREADY_UNDONE);
          assert.equal(err.statusCode, 409);
          return true;
        }
      );
    });

    it('records COMPENSATION_FAILED and throws 500 when tool.undo throws exception', async () => {
      const ledger = new InMemoryUndoLedger();
      const ctx = createMockContext();

      // Trigger the 9999 error condition in transferTool.undo
      const execRes = await executeTool(
        transferTool,
        ctx,
        { amount: 9999 },
        { undoLedger: ledger, systemSecret: SYSTEM_SECRET, crypto }
      );

      await assert.rejects(
        async () =>
          undoTool(execRes.undoToken!, {
            undoLedger: ledger,
            tools: [transferTool],
          }),
        (err: any) => {
          assert.equal(err.code, TAAC_ERROR_CODES.ERR_COMPENSATION_FAILED);
          assert.equal(err.statusCode, 500);
          assert.ok(err.message.includes('Bank gateway timeout'));
          return true;
        }
      );

      // Ledger must record COMPENSATION_FAILED
      const record = await ledger.getUndoRecord(execRes.undoToken!);
      assert.equal(record?.status, 'COMPENSATION_FAILED');
      assert.ok(record?.compensationFailureReason?.includes('Bank gateway timeout'));
    });
  });

  /* ========================================================================= */
  /* 6. Saudi PDPL PII RAM Detokenization & Outbound Scrubbing                */
  /* ========================================================================= */
  describe('Saudi PDPL PII RAM Detokenization & Outbound Scrubbing', () => {
    const vault = new PiiSessionVault('test-session-secret-999');

    const customerTool: ToolDefinition = {
      id: 'customer.lookup',
      version: '1.0.0',
      summary: 'Lookup citizen records',
      mutates: false,
      policy: { minRole: 'user' },
      input: z.object({
        nationalId: pii(z.string().regex(/^[12]\d{9}$/), {
          category: 'saudi_national_id',
          redaction: 'mask',
        }),
      }),
      output: z.object({
        nationalId: pii(z.string(), {
          category: 'saudi_national_id',
          redaction: 'mask',
        }),
        email: pii(z.string(), { category: 'email', redaction: 'mask' }),
        fullName: z.string(),
      }),
      execute: async (input) => ({
        data: {
          nationalId: input.nationalId,
          email: 'user@example.sa',
          fullName: 'Example Citizen',
        },
      }),
      goldenTests: [
        {
          name: 'lookup test',
          input: { nationalId: '1089123456' },
          expectOutput: (out) => out.fullName.includes('Example'),
        },
      ],
    };

    it('inbound detokenization replaces pii_ref in RAM so strict regex validation succeeds', async () => {
      const rawCitizenId = '1089123456';
      const handle = vault.tokenize(rawCitizenId, 'saudi_national_id');
      assert.ok(handle.startsWith('pii_ref:'));

      const ctx = createMockContext();

      // Model submits pii_ref handle as input
      const receipt = await executeTool(
        customerTool,
        ctx,
        { nationalId: handle },
        { piiVault: vault, recipient: 'ai' }
      );

      // Outbound to AI caller: raw PII must NOT leak (0.0 B raw PII in AI context)
      assert.ok(typeof receipt.data.nationalId === 'string');
      assert.ok(receipt.data.nationalId.startsWith('pii_ref:'));
      assert.ok(receipt.data.email.startsWith('pii_ref:'));
      assert.equal(receipt.data.fullName, 'Example Citizen');

      // Outbound to Human UI: formatted masked representation
      const humanReceipt = await executeTool(
        customerTool,
        ctx,
        { nationalId: handle },
        { piiVault: vault, recipient: 'human' }
      );

      assert.equal(humanReceipt.data.nationalId, '1******456');
      assert.equal(humanReceipt.data.email, 'u***@example.sa');
    });
  });

  /* ========================================================================= */
  /* 7. Sovereign NCA ECC RBAC & Auditor Read-Only Invariant                   */
  /* ========================================================================= */
  describe('Sovereign NCA ECC RBAC & Auditor Read-Only Invariant', () => {
    const adminDeleteTool: ToolDefinition = {
      id: 'system.db.delete',
      version: '1.0.0',
      summary: 'Delete database records',
      mutates: true,
      policy: { minRole: 'admin' },
      input: z.object({ target: z.string() }),
      output: z.object({ deleted: z.boolean() }),
      execute: async () => ({ data: { deleted: true } }),
      undo: async () => {},
      goldenTests: [{ name: 't1', input: { target: 't' }, expectOutput: () => true }],
    };

    it('auditor attempting to execute mutating tool throws 403 ERR_FORBIDDEN', async () => {
      const ctx = createMockContext({ callerRole: 'auditor' });

      await assert.rejects(
        async () => executeTool(adminDeleteTool, ctx, { target: 'users' }),
        (err: any) => {
          assert.equal(err.code, TAAC_ERROR_CODES.ERR_FORBIDDEN);
          assert.equal(err.statusCode, 403);
          return true;
        }
      );
    });

    it('caller with role user attempting admin tool throws 403 ERR_RBAC_DENIED', async () => {
      const ctx = createMockContext({ callerRole: 'user' });

      await assert.rejects(
        async () => executeTool(adminDeleteTool, ctx, { target: 'users' }),
        (err: any) => {
          assert.equal(err.code, TAAC_ERROR_CODES.ERR_RBAC_DENIED);
          assert.equal(err.statusCode, 403);
          return true;
        }
      );
    });

    const auditableMutatingTool: ToolDefinition = {
      id: 'system.audit.clear',
      version: '1.0.0',
      summary: 'Clear audit trail with dry-run preview',
      mutates: true,
      policy: { minRole: 'auditor' },
      input: z.object({ target: z.string() }),
      output: z.object({ cleared: z.boolean() }),
      execute: async () => ({ data: { cleared: true } }),
      undo: async () => {},
      goldenTests: [{ name: 't1', input: { target: 't' }, expectOutput: () => true }],
    };

    it('auditor attempting to execute auditable mutating tool throws 403 ERR_FORBIDDEN', async () => {
      const ctx = createMockContext({ callerRole: 'auditor' });

      await assert.rejects(
        async () => executeTool(auditableMutatingTool, ctx, { target: 'logs' }),
        (err: any) => {
          assert.equal(err.code, TAAC_ERROR_CODES.ERR_FORBIDDEN);
          assert.equal(err.statusCode, 403);
          return true;
        }
      );
    });

    it('auditor is allowed to execute dryRun preview on mutating tool', async () => {
      const ctx = createMockContext({ callerRole: 'auditor' });

      const dryRunRes = await dryRunTool(
        auditableMutatingTool,
        ctx,
        { target: 'logs' },
        { systemSecret: SYSTEM_SECRET, crypto }
      );

      assert.equal(dryRunRes.canExecute, true);
      assert.ok(dryRunRes.dryRunApprovalToken);
    });
  });

  /* ========================================================================= */
  /* 8. Runtime Coordinator Facade                                            */
  /* ========================================================================= */
  describe('Runtime Coordinator Facade (createRuntime)', () => {
    it('executes, dryRuns, and undos tools cleanly via unified Runtime instance', async () => {
      const registry = await createRegistry();
      const ledger = new InMemoryUndoLedger();
      const vault = new PiiSessionVault();

      let balance = 100;

      const walletTool: ToolDefinition = {
        id: 'wallet.add',
        version: '1.0.0',
        summary: 'Add balance to wallet',
        mutates: true,
        policy: { minRole: 'user' },
        input: z.object({ amount: z.number() }),
        output: z.object({ balance: z.number() }),
        execute: async (input) => {
          balance += input.amount;
          return {
            data: { balance },
            undoPayload: { amount: input.amount },
          };
        },
        undo: async (undoData) => {
          balance -= undoData.amount;
        },
        goldenTests: [{ name: 't1', input: { amount: 10 }, expectOutput: () => true }],
      };

      await registry.registerTool(walletTool);
      balance = 100; // Reset state after boot-time golden test execution

      const runtime = createRuntime({
        registry,
        undoLedger: ledger,
        piiVault: vault,
        systemSecret: SYSTEM_SECRET,
        crypto,
      });

      const ctx = createMockContext();

      // dryRun
      const dryReceipt = await runtime.dryRun('wallet.add', ctx, { amount: 50 });
      assert.equal(dryReceipt.canExecute, true);

      // execute
      const execReceipt = await runtime.execute<{ balance: number }>('wallet.add', ctx, { amount: 50 });
      assert.equal(execReceipt.data.balance, 150);
      assert.equal(balance, 150);
      assert.ok(execReceipt.undoToken);

      // undo
      await runtime.undo(execReceipt.undoToken!);
      assert.equal(balance, 100); // Balance restored
    });
  });

  /* ========================================================================= */
  /* 8. Phase 4.5 Pre-Bridge Alignment (Plane Isolation, Tenant Undo, Receipt)  */
  /* ========================================================================= */
  describe('Phase 4.5 Pre-Bridge Alignment', () => {
    it('rejects Plane-1 tool registration with 403_PLANE_ISOLATION_VIOLATION (HTTP 403)', async () => {
      const registry = new ToolRegistry();
      const plane1Tool: any = {
        id: 'host.workspace_surgery',
        version: '1.0.0',
        summary: 'Host tool attempting Plane 1 registration',
        mutates: false,
        policy: { minRole: 'admin', plane: 'plane-1' },
        input: z.object({ path: z.string() }),
        output: z.object({ ok: z.boolean() }),
        execute: async () => ({ data: { ok: true } }),
        goldenTests: [{ name: 't1', input: { path: '/tmp' }, expectOutput: () => true }],
      };

      await assert.rejects(
        async () => registry.registerTool(plane1Tool),
        (err: any) => {
          assert.equal(err instanceof TaacError, true);
          assert.equal(err.code, TAAC_ERROR_CODES.ERR_PLANE_ISOLATION_VIOLATION);
          assert.equal(err.statusCode, 403);
          assert.match(err.message, /Plane 1 is strictly isolated/);
          return true;
        }
      );
    });

    it('rejects tool registration with arbitrary invalid plane with 403_PLANE_ISOLATION_VIOLATION', async () => {
      const registry = new ToolRegistry();
      const invalidPlaneTool: any = {
        id: 'invalid.plane.tool',
        version: '1.0.0',
        summary: 'Tool with invalid plane',
        mutates: false,
        policy: { minRole: 'user', plane: 'plane-99' },
        input: z.object({ id: z.string() }),
        output: z.object({ ok: z.boolean() }),
        execute: async () => ({ data: { ok: true } }),
        goldenTests: [{ name: 't1', input: { id: 'x' }, expectOutput: () => true }],
      };

      await assert.rejects(
        async () => registry.registerTool(invalidPlaneTool),
        (err: any) => {
          assert.equal(err instanceof TaacError, true);
          assert.equal(err.code, TAAC_ERROR_CODES.ERR_PLANE_ISOLATION_VIOLATION);
          assert.equal(err.statusCode, 403);
          return true;
        }
      );
    });

    it('allows valid plane-2 and plane-3 registration and preserves plane in ExecutionReceipt', async () => {
      const registry = new ToolRegistry();
      const ledger = new InMemoryUndoLedger();

      const adminTool: ToolDefinition = {
        id: 'admin.manage',
        version: '1.0.0',
        summary: 'Admin management tool',
        mutates: false,
        policy: { minRole: 'admin', plane: 'plane-2' },
        input: z.object({ cmd: z.string() }),
        output: z.object({ ok: z.boolean() }),
        execute: async () => ({ data: { ok: true } }),
        goldenTests: [{ name: 't1', input: { cmd: 'status' }, expectOutput: () => true }],
      };

      const userTool: ToolDefinition = {
        id: 'user.query',
        version: '1.0.0',
        summary: 'User read-only query',
        mutates: false,
        policy: { minRole: 'user', plane: 'plane-3' },
        input: z.object({ q: z.string() }),
        output: z.object({ count: z.number() }),
        execute: async () => ({ data: { count: 42 } }),
        goldenTests: [{ name: 't1', input: { q: 'all' }, expectOutput: () => true }],
      };

      const mutatingUserTool: ToolDefinition = {
        id: 'user.action',
        version: '1.0.0',
        summary: 'User mutating action',
        mutates: true,
        policy: { minRole: 'user', plane: 'plane-3' },
        input: z.object({ item: z.string() }),
        output: z.object({ ok: z.boolean() }),
        execute: async () => ({ data: { ok: true }, undoPayload: {} }),
        undo: async () => {},
        goldenTests: [{ name: 't1', input: { item: 'a' }, expectOutput: () => true }],
      };

      await registry.registerTool(adminTool);
      await registry.registerTool(userTool);
      await registry.registerTool(mutatingUserTool);

      const ctxAdmin = createMockContext({ callerRole: 'admin' });
      const adminReceipt = await executeTool(adminTool, ctxAdmin, { cmd: 'status' }, { undoLedger: ledger });
      assert.equal(adminReceipt.piiScrubbed, true);
      assert.equal(adminReceipt.plane, 'plane-2');

      const ctxUser = createMockContext({ callerRole: 'user' });
      const userReceipt = await executeTool(userTool, ctxUser, { q: 'all' }, { undoLedger: ledger });
      assert.equal(userReceipt.piiScrubbed, true);
      assert.equal(userReceipt.plane, 'plane-3');

      // Test idempotency replay with mutating tool preserves piiScrubbed and plane
      const fixedIdempCtx = createMockContext({ callerRole: 'user', idempotencyKey: 'fixed-user-idemp' });
      const firstMutReceipt = await executeTool(mutatingUserTool, fixedIdempCtx, { item: 'widget' }, { undoLedger: ledger });
      assert.equal(firstMutReceipt.piiScrubbed, true);
      assert.equal(firstMutReceipt.plane, 'plane-3');
      assert.equal(firstMutReceipt.replay, undefined);

      const replayReceipt = await executeTool(mutatingUserTool, fixedIdempCtx, { item: 'widget' }, { undoLedger: ledger });
      assert.equal(replayReceipt.replay, true);
      assert.equal(replayReceipt.piiScrubbed, true);
      assert.equal(replayReceipt.plane, 'plane-3');
    });

    it('rejects cross-tenant undoTool() with ERR_FORBIDDEN (HTTP 403)', async () => {
      const ledger = new InMemoryUndoLedger();
      const registry = new ToolRegistry();

      let counter = 0;
      const mutatingTool: ToolDefinition = {
        id: 'tenant.mutation',
        version: '1.0.0',
        summary: 'Mutating tool for tenant isolation test',
        mutates: true,
        policy: { minRole: 'team' },
        input: z.object({ delta: z.number() }),
        output: z.object({ total: z.number() }),
        execute: async (input) => {
          counter += input.delta;
          return { data: { total: counter }, undoPayload: { delta: input.delta } };
        },
        undo: async (undoData) => {
          counter -= undoData.delta;
        },
        goldenTests: [{ name: 't1', input: { delta: 1 }, expectOutput: () => true }],
      };

      await registry.registerTool(mutatingTool);

      // Execute under tenant-A
      const ctxTenantA = createMockContext({ tenantId: 'tenant-A', callerRole: 'team' });
      const execReceipt = await executeTool(
        mutatingTool,
        ctxTenantA,
        { delta: 10 },
        { undoLedger: ledger }
      );
      assert.ok(execReceipt.undoToken);

      // Attempt undo under tenant-B -> Must be rejected with 403 ERR_FORBIDDEN
      await assert.rejects(
        async () =>
          undoTool(execReceipt.undoToken!, {
            undoLedger: ledger,
            tools: registry,
            context: { tenantId: 'tenant-B' },
          }),
        (err: any) => {
          assert.equal(err instanceof TaacError, true);
          assert.equal(err.code, TAAC_ERROR_CODES.ERR_FORBIDDEN);
          assert.equal(err.statusCode, 403);
          assert.match(err.message, /Cross-tenant undo forbidden/);
          return true;
        }
      );

      // Record must NOT have transitioned to UNDONE
      const record = await ledger.getUndoRecord(execReceipt.undoToken!);
      assert.equal(record?.status, 'ACTIVE');

      // Legitimate tenant-A undo must succeed
      await undoTool(execReceipt.undoToken!, {
        undoLedger: ledger,
        tools: registry,
        context: { tenantId: 'tenant-A' },
      });
      const updatedRecord = await ledger.getUndoRecord(execReceipt.undoToken!);
      assert.equal(updatedRecord?.status, 'UNDONE');
    });
  });
});
