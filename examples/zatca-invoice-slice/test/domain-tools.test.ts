/**
 * J-Tech Tools-as-a-Core (J-TaaC) — ZATCA Invoice Slice
 * Comprehensive Domain Tools & Registry Test Suite
 *
 * Verifies:
 * 1. Boot-Time Registry Verification (boot self-tests)
 * 2. Tool 1: customer.register Lifecycle & Undo
 * 3. Tool 2: customer.lookup & PDPL Privacy Scrubber
 * 4. Tool 3: invoice.issueZatca Lifecycle & ZATCA TLV Verification
 * 5. Tool 4: invoice.applyDiscount Lifecycle & Reversal
 * 6. Tool 5: ledger.exportAuditSummary Metrics
 * 7. NCA ECC-2:2024 4-Tier RBAC & Auditor Mutation Invariant
 * 8. End-to-End Reversible Runtime Flow (createZatcaRuntime & TOCTOU Defense)
 *
 * All test databases are strictly isolated under os.tmpdir()/j-taac-test-*
 */

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto, { webcrypto } from 'node:crypto';
import { z } from 'zod';

// Ensure Web Crypto API is available in Node test runner
if (!globalThis.crypto) {
  // @ts-expect-error Node environment polyfill
  globalThis.crypto = webcrypto;
}
import {
  defineTool,
  ToolRegistry,
  TaacError,
  TAAC_ERROR_CODES,
  InMemoryUndoLedger,
  PiiSessionVault,
  toCompactCatalogEntry,
  estimateTokenCount,
  type ToolContext,
} from '@j-tech-sa/taac';

import {
  createZatcaRegistry,
  createZatcaRuntime,
  ZATCA_DOMAIN_TOOLS,
  customerRegisterTool,
  customerLookupTool,
  invoiceIssueTool,
  invoiceDiscountTool,
  ledgerAuditTool,
  decodeZatcaPhase2Tlv,
  ZatcaTlvTag,
  SqliteSliceRepository,
  type CustomerLookupOutput,
  type SlicePorts,
} from '../src/index.ts';

type SliceContext = ToolContext<SlicePorts> & { dryRunApprovalToken?: string };

describe('ZATCA Invoice Slice — Domain Tools & Registry', () => {
  let tmpDir: string;
  let dbPath: string;
  let repo: SqliteSliceRepository;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'j-taac-test-'));
    dbPath = path.join(tmpDir, 'test-slice.db');
    repo = new SqliteSliceRepository({ dbPath });
  });

  afterEach(() => {
    repo.close();
    if (fs.existsSync(tmpDir)) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  function makeContext(callerRole: 'admin' | 'team' | 'user' | 'auditor' = 'team'): SliceContext {
    return {
      tenantId: 'tenant-sa-01',
      callerId: 'operator-sa-01',
      callerRole,
      idempotencyKey: `idemp-${crypto.randomUUID()}`,
      ports: repo,
      computeStateHash: (input?: unknown) => repo.computeStateHash(input),
      nowIso: () => new Date().toISOString(),
      nowMs: () => Date.now(),
    };
  }

  /* ========================================================================= */
  /* Suite 1: Boot-Time Registry Verification                                 */
  /* ========================================================================= */
  describe('Suite 1: Boot-Time Registry Verification', () => {
    it('successfully registers all 5 ZATCA domain tools with passing goldenTests', async () => {
      const registry = await createZatcaRegistry(repo);
      assert.equal(registry.size(), 5);
      assert.equal(registry.hasTool('customer.register'), true);
      assert.equal(registry.hasTool('customer.lookup'), true);
      assert.equal(registry.hasTool('invoice.issueZatca'), true);
      assert.equal(registry.hasTool('invoice.applyDiscount'), true);
      assert.equal(registry.hasTool('ledger.exportAuditSummary'), true);
      assert.equal(ZATCA_DOMAIN_TOOLS.length, 5);
    });

    it('fails closed with ERR_TOOL_UNVERIFIED when registering a tool without goldenTests', async () => {
      const emptyRegistry = new ToolRegistry();
      const stubTool = defineTool({
        id: 'unverified.stub',
        version: '1.0.0',
        summary: 'Stub tool with no golden tests',
        mutates: false,
        policy: { minRole: 'user' },
        input: z.object({}),
        output: z.object({}),
        execute: async () => ({ data: {} }),
      });

      await assert.rejects(
        async () => emptyRegistry.registerTool(stubTool),
        (err: any) => {
          assert.equal(err instanceof TaacError, true);
          assert.equal(err.code, TAAC_ERROR_CODES.ERR_TOOL_UNVERIFIED);
          assert.equal(err.statusCode, 400);
          return true;
        }
      );
    });

    it('fails closed when mutating tool with verifyUndo: true lacks an undo handler', async () => {
      const emptyRegistry = new ToolRegistry();
      const brokenUndoTool = defineTool({
        id: 'broken.undo.tool',
        version: '1.0.0',
        summary: 'Mutating tool with verifyUndo but no undo handler',
        mutates: true,
        policy: { minRole: 'team' },
        input: z.object({ value: z.string() }),
        output: z.object({ done: z.boolean() }),
        execute: async () => ({ data: { done: true } }),
        goldenTests: [
          {
            name: 'test-undo',
            input: { value: 'test' },
            expectOutput: (out) => out.done === true,
            verifyUndo: true,
          },
        ],
      });

      await assert.rejects(
        async () => emptyRegistry.registerTool(brokenUndoTool),
        (err: any) => {
          assert.equal(err instanceof TaacError, true);
          assert.equal(err.code, TAAC_ERROR_CODES.ERR_TOOL_UNVERIFIED);
          return true;
        }
      );
    });
  });

  /* ========================================================================= */
  /* Suite 2: Tool 1 customer.register Lifecycle & Undo                        */
  /* ========================================================================= */
  describe('Suite 2: Tool 1 customer.register Lifecycle & Undo', () => {
    it('performs dry-run, execution, idempotency rejection, and compensating undo', async () => {
      const ctx = makeContext('team');
      const input = {
        id: 'cust-sa-101',
        name: 'عميل تجريبي ب',
        nationalId: '1087654321',
        iban: 'SA0380000000000000000101',
        phone: '+966501112233',
        email: 'customer.b@example.sa',
      };

      // 1. Dry-run preview
      const dryRes = await customerRegisterTool.dryRun!(input, ctx);
      assert.equal(dryRes.canExecute, true);
      assert.equal(dryRes.reversible, true);
      assert.ok(dryRes.diff?.after);
      assert.equal((dryRes.diff.after as any).name, input.name);

      // 2. Execute insertion
      const execRes = await customerRegisterTool.execute(input, ctx);
      assert.equal(execRes.data.customerId, input.id);
      assert.equal(execRes.data.status, 'ACTIVE');

      const saved = await repo.customerRepo.findById(input.id);
      assert.ok(saved);
      assert.equal(saved.nationalId, input.nationalId);

      // 3. Duplicate National ID rejected with 409 ERR_IDEMPOTENCY_CONFLICT
      await assert.rejects(
        async () =>
          customerRegisterTool.execute(
            {
              ...input,
              id: 'cust-sa-102',
            },
            ctx
          ),
        (err: any) => {
          assert.equal(err instanceof TaacError, true);
          assert.equal(err.code, TAAC_ERROR_CODES.ERR_IDEMPOTENCY_CONFLICT);
          assert.equal(err.statusCode, 409);
          return true;
        }
      );

      // 4. Compensating undo (deletes customer)
      await customerRegisterTool.undo!(execRes.undoPayload, ctx);
      const postUndo = await repo.customerRepo.findById(input.id);
      assert.equal(postUndo, null);
    });
  });

  /* ========================================================================= */
  /* Suite 3: Tool 2 customer.lookup & PDPL Privacy Scrubber                   */
  /* ========================================================================= */
  describe('Suite 3: Tool 2 customer.lookup & PDPL Privacy Scrubber', () => {
    beforeEach(async () => {
      await repo.customerRepo.insert({
        id: 'cust-lookup-01',
        name: 'عميل تجريبي ج',
        nationalId: '1098765432',
        iban: 'SA4400000000000000000777',
        phone: '+966551234567',
        email: 'customer.c@example.sa',
        status: 'ACTIVE',
        createdAtIso: '2026-11-08T12:00:00.000Z',
      });
    });

    it('looks up existing customer and returns not-found for non-existent id', async () => {
      const ctx = makeContext('auditor');
      const foundRes = await customerLookupTool.execute({ id: 'cust-lookup-01' }, ctx);
      assert.equal(foundRes.data.found, true);
      assert.equal(foundRes.data.customer?.id, 'cust-lookup-01');
      assert.equal(foundRes.data.customer?.nationalId, '1098765432');

      const notFoundRes = await customerLookupTool.execute({ id: 'cust-unknown' }, ctx);
      assert.equal(notFoundRes.data.found, false);
      assert.equal(notFoundRes.data.customer, null);
    });

    it('scrubs outbound PII for human UI (formatted masking) vs AI/MCP (session pii_ref handles)', async () => {
      const ctx = makeContext('auditor');
      const vault = new PiiSessionVault(crypto.randomBytes(32).toString('hex'));

      // Human UI Runtime
      const humanRuntime = await createZatcaRuntime({
        ports: repo,
        undoLedger: new InMemoryUndoLedger(),
        piiVault: vault,
        recipient: 'human',
      });

      const humanRes = await humanRuntime.execute<CustomerLookupOutput>(
        'customer.lookup',
        ctx,
        { id: 'cust-lookup-01' }
      );
      assert.equal(humanRes.data.found, true);
      const humanCust = humanRes.data.customer!;

      // Formatted masking checks (human UI view)
      assert.match(humanCust.nationalId, /^1\*{6}\d{3}$/);
      assert.match(humanCust.iban, /^SA\*{18}\d{4}$/);
      assert.match(humanCust.phone, /^\+966-5\*{4}-\d{4}$/);
      assert.match(humanCust.email, /^[a-zA-Z0-9]\*{3}@[a-zA-Z0-9.-]+$/);

      // AI Context Runtime (0.0 B raw citizen PII)
      const aiRuntime = await createZatcaRuntime({
        ports: repo,
        undoLedger: new InMemoryUndoLedger(),
        piiVault: vault,
        recipient: 'ai',
      });

      const aiRes = await aiRuntime.execute<CustomerLookupOutput>(
        'customer.lookup',
        ctx,
        { id: 'cust-lookup-01' }
      );
      assert.equal(aiRes.data.found, true);
      const aiCust = aiRes.data.customer!;

      assert.equal(aiCust.nationalId.startsWith('pii_ref:'), true);
      assert.equal(aiCust.iban.startsWith('pii_ref:'), true);
      assert.equal(aiCust.phone.startsWith('pii_ref:'), true);
      assert.equal(aiCust.email.startsWith('pii_ref:'), true);
      assert.equal(aiCust.name.startsWith('pii_ref:'), true);
    });
  });

  /* ========================================================================= */
  /* Suite 4: Tool 3 invoice.issueZatca Lifecycle & ZATCA TLV Verification     */
  /* ========================================================================= */
  describe('Suite 4: Tool 3 invoice.issueZatca Lifecycle & ZATCA TLV Verification', () => {
    beforeEach(async () => {
      await repo.customerRepo.insert({
        id: 'cust-invoice-01',
        name: 'مؤسسة الرياض التجارية',
        nationalId: '1012345678',
        iban: 'SA1280000000000000000001',
        phone: '+966509876543',
        email: 'sales@riyadh-trade.sa',
        status: 'ACTIVE',
        createdAtIso: '2026-11-08T10:00:00.000Z',
      });
    });

    it('issues an authentic ZATCA invoice with 15% VAT, validates Tag 1..5 TLV QR, and compensates via voiding', async () => {
      const ctx = makeContext('team');
      const input = {
        invoiceId: 'inv-zatca-901',
        sellerName: 'شركة أنظمة J-Tech للتقنية',
        vatNumber: '300000000000003',
        customerId: 'cust-invoice-01',
        subtotalHalalas: 100000, // 1,000.00 SAR
      };

      // 1. Dry-run preview
      const dryRes = await invoiceIssueTool.dryRun!(input, ctx);
      assert.equal(dryRes.canExecute, true);
      assert.equal((dryRes.diff?.after as any).vatHalalas, 15000);
      assert.equal((dryRes.diff?.after as any).totalWithVatHalalas, 115000);

      // 2. Execute
      const execRes = await invoiceIssueTool.execute(input, ctx);
      assert.equal(execRes.data.invoiceId, input.invoiceId);
      assert.equal(execRes.data.vatHalalas, 15000);
      assert.equal(execRes.data.vatSar, '150.00');
      assert.equal(execRes.data.totalWithVatHalalas, 115000);
      assert.equal(execRes.data.totalWithVatSar, '1150.00');
      assert.equal(execRes.data.status, 'ISSUED');

      // 3. Verify content-addressed blob handle & retrieve underlying TLV from storage
      assert.match(execRes.data.zatcaTlvBlob, /^blob:sha256:[a-f0-9]{64}$/);
      const savedInv = await repo.invoiceRepo.findById(input.invoiceId);
      assert.ok(savedInv);
      const expectedHash = crypto.createHash('sha256').update(savedInv.zatcaTlvBase64).digest('hex');
      assert.equal(execRes.data.zatcaTlvBlob, `blob:sha256:${expectedHash}`);
      const tags = decodeZatcaPhase2Tlv(savedInv.zatcaTlvBase64);
      assert.equal(tags[ZatcaTlvTag.SELLER_NAME], input.sellerName);
      assert.equal(tags[ZatcaTlvTag.VAT_NUMBER], input.vatNumber);
      assert.equal(tags[ZatcaTlvTag.TOTAL_WITH_VAT], '1150.00');
      assert.equal(tags[ZatcaTlvTag.VAT_TOTAL], '150.00');

      // 4. Missing customer throws 404 ERR_TOOL_NOT_FOUND
      await assert.rejects(
        async () => invoiceIssueTool.execute({ ...input, customerId: 'non-existent' }, ctx),
        (err: any) => {
          assert.equal(err instanceof TaacError, true);
          assert.equal(err.code, TAAC_ERROR_CODES.ERR_TOOL_NOT_FOUND);
          assert.equal(err.statusCode, 404);
          return true;
        }
      );

      // 5. Compensating undo transitions invoice to VOIDED
      await invoiceIssueTool.undo!(execRes.undoPayload, ctx);
      const voidedInv = await repo.invoiceRepo.findById(input.invoiceId);
      assert.ok(voidedInv);
      assert.equal(voidedInv.status, 'VOIDED');
      assert.ok(voidedInv.voidReason?.includes('Compensating'));
    });
  });

  /* ========================================================================= */
  /* Suite 5: Tool 4 invoice.applyDiscount Lifecycle & Reversal               */
  /* ========================================================================= */
  describe('Suite 5: Tool 4 invoice.applyDiscount Lifecycle & Reversal', () => {
    beforeEach(async () => {
      await repo.customerRepo.insert({
        id: 'cust-disc-01',
        name: 'مجموعة الأفق للاستثمار',
        nationalId: '1099887766',
        iban: 'SA5580000000000000000002',
        phone: '+966551122334',
        email: 'finance@alofooq.sa',
        status: 'ACTIVE',
        createdAtIso: '2026-11-08T08:00:00.000Z',
      });

      // Insert issued invoice: 200.00 SAR subtotal (20,000 Halalas), 30.00 SAR VAT, 230.00 SAR total
      await repo.invoiceRepo.insert({
        invoiceId: 'inv-disc-01',
        sellerName: 'شركة أنظمة J-Tech للتقنية',
        vatNumber: '300000000000003',
        customerId: 'cust-disc-01',
        customerNationalId: '1099887766',
        subtotalHalalas: 20000,
        vatHalalas: 3000,
        totalWithVatHalalas: 23000,
        discountHalalas: 0,
        zatcaTlvBase64: 'placeholder',
        status: 'ISSUED',
        createdAtIso: '2026-11-08T09:00:00.000Z',
      });
    });

    it('applies discount, recalculates 15% VAT and QR code, and reverts via undo', async () => {
      const ctx = makeContext('team');
      const discountInput = {
        invoiceId: 'inv-disc-01',
        discountHalalas: 5000, // 50.00 SAR discount -> net subtotal = 150.00 SAR (15,000 Halalas)
        reason: 'Corporate volume discount agreement',
      };

      // 1. Dry-run preview
      const dryRes = await invoiceDiscountTool.dryRun!(discountInput, ctx);
      assert.equal(dryRes.canExecute, true);
      assert.equal((dryRes.diff?.after as any).totalWithVatHalalas, 17250); // 15,000 + 15% (2,250) = 17,250

      // 2. Execute discount
      const execRes = await invoiceDiscountTool.execute(discountInput, ctx);
      assert.equal(execRes.data.netSubtotalHalalas, 15000);
      assert.equal(execRes.data.newVatHalalas, 2250);
      assert.equal(execRes.data.newVatSar, '22.50');
      assert.equal(execRes.data.newTotalWithVatHalalas, 17250);
      assert.equal(execRes.data.newTotalWithVatSar, '172.50');
      assert.equal(execRes.data.status, 'DISCOUNTED');

      // Verify recalculated ZATCA TLV QR
      const updatedTags = decodeZatcaPhase2Tlv(execRes.data.newZatcaTlvBase64);
      assert.equal(updatedTags[ZatcaTlvTag.TOTAL_WITH_VAT], '172.50');
      assert.equal(updatedTags[ZatcaTlvTag.VAT_TOTAL], '22.50');

      // 3. Compensating undo restores original financial state
      await invoiceDiscountTool.undo!(execRes.undoPayload, ctx);
      const restored = await repo.invoiceRepo.findById('inv-disc-01');
      assert.ok(restored);
      assert.equal(restored.discountHalalas, 0);
      assert.equal(restored.totalWithVatHalalas, 23000);
      assert.equal(restored.vatHalalas, 3000);
    });

    it('rejects excessive discount and discount on voided invoice', async () => {
      const ctx = makeContext('team');

      // Excessive discount (>= subtotal) throws 400
      await assert.rejects(
        async () =>
          invoiceDiscountTool.execute(
            {
              invoiceId: 'inv-disc-01',
              discountHalalas: 25000, // exceeds 20,000
              reason: 'Over-discount',
            },
            ctx
          ),
        (err: any) => {
          assert.equal(err instanceof TaacError, true);
          assert.equal(err.code, TAAC_ERROR_CODES.ERR_INPUT_VALIDATION_FAILED);
          assert.equal(err.statusCode, 400);
          return true;
        }
      );

      // Void invoice then attempt discount -> throws 403 ERR_FORBIDDEN
      await repo.invoiceRepo.markVoided('inv-disc-01', 'Voided for testing');
      await assert.rejects(
        async () =>
          invoiceDiscountTool.execute(
            {
              invoiceId: 'inv-disc-01',
              discountHalalas: 1000,
              reason: 'Discount on voided',
            },
            ctx
          ),
        (err: any) => {
          assert.equal(err instanceof TaacError, true);
          assert.equal(err.code, TAAC_ERROR_CODES.ERR_FORBIDDEN);
          assert.equal(err.statusCode, 403);
          return true;
        }
      );
    });
  });

  /* ========================================================================= */
  /* Suite 6: Tool 5 ledger.exportAuditSummary Metrics                         */
  /* ========================================================================= */
  describe('Suite 6: Tool 5 ledger.exportAuditSummary Metrics', () => {
    it('aggregates gross amounts and VAT exclusively across non-voided invoices', async () => {
      const ctx = makeContext('auditor');

      // Seed 2 customers
      await repo.customerRepo.insert({
        id: 'cust-sum-1',
        name: 'عميل 1',
        nationalId: '1000000001',
        iban: 'SA0000000000000000000001',
        phone: '+966500000001',
        email: 'c1@test.sa',
        status: 'ACTIVE',
        createdAtIso: '2026-11-08T00:00:00Z',
      });
      await repo.customerRepo.insert({
        id: 'cust-sum-2',
        name: 'عميل 2',
        nationalId: '1000000002',
        iban: 'SA0000000000000000000002',
        phone: '+966500000002',
        email: 'c2@test.sa',
        status: 'ACTIVE',
        createdAtIso: '2026-11-08T00:00:00Z',
      });

      // Invoice 1: Active ISSUED, 1,000.00 SAR subtotal (100,000 Halalas), 150.00 SAR VAT (15,000), 1,150.00 total (115,000)
      await repo.invoiceRepo.insert({
        invoiceId: 'inv-sum-1',
        sellerName: 'J-Tech',
        vatNumber: '300000000000003',
        customerId: 'cust-sum-1',
        customerNationalId: '1000000001',
        subtotalHalalas: 100000,
        vatHalalas: 15000,
        totalWithVatHalalas: 115000,
        discountHalalas: 0,
        zatcaTlvBase64: 'tlv1',
        status: 'ISSUED',
        createdAtIso: '2026-11-08T01:00:00Z',
      });

      // Invoice 2: DISCOUNTED, 500.00 SAR subtotal, 50.00 SAR discount -> net 450.00 subtotal, 67.50 VAT (6,750), 517.50 total (51,750)
      await repo.invoiceRepo.insert({
        invoiceId: 'inv-sum-2',
        sellerName: 'J-Tech',
        vatNumber: '300000000000003',
        customerId: 'cust-sum-2',
        customerNationalId: '1000000002',
        subtotalHalalas: 50000,
        vatHalalas: 6750,
        totalWithVatHalalas: 51750,
        discountHalalas: 5000,
        zatcaTlvBase64: 'tlv2',
        status: 'DISCOUNTED',
        createdAtIso: '2026-11-08T02:00:00Z',
      });

      // Invoice 3: VOIDED, 2,000.00 SAR subtotal, 300.00 VAT, 2,300.00 total (must NOT count toward gross/VAT totals)
      await repo.invoiceRepo.insert({
        invoiceId: 'inv-sum-3',
        sellerName: 'J-Tech',
        vatNumber: '300000000000003',
        customerId: 'cust-sum-1',
        customerNationalId: '1000000001',
        subtotalHalalas: 200000,
        vatHalalas: 30000,
        totalWithVatHalalas: 230000,
        discountHalalas: 0,
        zatcaTlvBase64: 'tlv3',
        status: 'VOIDED',
        voidReason: 'Mistaken duplicate invoice',
        createdAtIso: '2026-11-08T03:00:00Z',
      });

      const summaryRes = await ledgerAuditTool.execute({ format: 'summary' }, ctx);
      const data = summaryRes.data;

      assert.equal(data.totalInvoices, 3);
      assert.equal(data.activeInvoices, 1);
      assert.equal(data.discountedInvoices, 1);
      assert.equal(data.voidedInvoices, 1);
      assert.equal(data.totalCustomers, 2);

      // Gross amount: 115,000 + 51,750 = 166,750 Halalas (1667.50 SAR)
      assert.equal(data.grossAmountHalalas, 166750);
      assert.equal(data.grossAmountSar, '1667.50');

      // Total VAT: 15,000 + 6,750 = 21,750 Halalas (217.50 SAR)
      assert.equal(data.totalVatHalalas, 21750);
      assert.equal(data.totalVatSar, '217.50');
    });
  });

  /* ========================================================================= */
  /* Suite 7: NCA ECC-2:2024 4-Tier RBAC & Auditor Mutation Invariant          */
  /* ========================================================================= */
  describe('Suite 7: NCA ECC-2:2024 4-Tier RBAC & Auditor Mutation Invariant', () => {
    it('allows auditor to execute read-only tools and strictly forbids mutating tools (403 ERR_FORBIDDEN)', async () => {
      const runtime = await createZatcaRuntime({
        ports: repo,
        undoLedger: new InMemoryUndoLedger(),
      });

      const auditorCtx = makeContext('auditor');

      // 1. Auditor invokes read-only customer.lookup -> PERMITTED
      const lookupRes = await runtime.execute('customer.lookup', auditorCtx, { id: 'test' });
      assert.equal(lookupRes.data !== undefined, true);

      // 2. Auditor invokes read-only ledger.exportAuditSummary -> PERMITTED
      const auditRes = await runtime.execute('ledger.exportAuditSummary', auditorCtx, { format: 'summary' });
      assert.equal(auditRes.data !== undefined, true);

      // 3. Auditor invokes mutating customer.register -> FORBIDDEN (403)
      await assert.rejects(
        async () =>
          runtime.execute('customer.register', auditorCtx, {
            id: 'c1',
            name: 'name',
            nationalId: '1000000000',
            iban: 'SA0000000000000000000000',
            phone: '+966500000000',
            email: 'a@b.sa',
          }),
        (err: any) => {
          assert.equal(err instanceof TaacError, true);
          assert.equal(err.code, TAAC_ERROR_CODES.ERR_FORBIDDEN);
          assert.equal(err.statusCode, 403);
          return true;
        }
      );

      // 4. Auditor invokes mutating invoice.issueZatca -> FORBIDDEN (403)
      await assert.rejects(
        async () =>
          runtime.execute('invoice.issueZatca', auditorCtx, {
            sellerName: 'J-Tech',
            vatNumber: '300000000000003',
            customerId: 'c1',
            subtotalHalalas: 1000,
          }),
        (err: any) => {
          assert.equal(err instanceof TaacError, true);
          assert.equal(err.code, TAAC_ERROR_CODES.ERR_FORBIDDEN);
          assert.equal(err.statusCode, 403);
          return true;
        }
      );

      // 5. User role (rank 20) denied for tool requiring team (rank 30) -> 403 ERR_RBAC_DENIED
      const userCtx = makeContext('user');
      await assert.rejects(
        async () =>
          runtime.execute('customer.register', userCtx, {
            id: 'c1',
            name: 'name',
            nationalId: '1000000000',
            iban: 'SA0000000000000000000000',
            phone: '+966500000000',
            email: 'a@b.sa',
          }),
        (err: any) => {
          assert.equal(err instanceof TaacError, true);
          assert.equal(err.code, TAAC_ERROR_CODES.ERR_RBAC_DENIED);
          assert.equal(err.statusCode, 403);
          return true;
        }
      );
    });
  });

  /* ========================================================================= */
  /* Suite 8: End-to-End Reversible Runtime Flow & TOCTOU Defense              */
  /* ========================================================================= */
  describe('Suite 8: End-to-End Reversible Runtime Flow & TOCTOU Defense', () => {
    it('executes dryRun -> approvalToken -> execute -> undoToken -> undo with TOCTOU defense', async () => {
      const undoLedger = new InMemoryUndoLedger();
      const vault = new PiiSessionVault(crypto.randomBytes(32).toString('hex'));
      const runtime = await createZatcaRuntime({
        ports: repo,
        undoLedger,
        piiVault: vault,
      });

      const ctx = makeContext('team');
      const input = {
        id: 'cust-e2e-01',
        name: 'عميل تجريبي د',
        nationalId: '1044332211',
        iban: 'SA9900000000000000000099',
        phone: '+966504445566',
        email: 'customer.d@example.sa',
      };

      // 1. Dry Run generates dryRunApprovalToken
      const dryRes = await runtime.dryRun('customer.register', ctx, input);
      assert.ok(dryRes.dryRunApprovalToken);
      const approvalToken = dryRes.dryRunApprovalToken;

      // 2. Execute with valid token
      const execRes = await runtime.execute(
        'customer.register',
        { ...ctx, dryRunApprovalToken: approvalToken },
        input
      );
      assert.ok(execRes.undoToken);
      const undoToken = execRes.undoToken;

      const customerInDb = await repo.customerRepo.findById('cust-e2e-01');
      assert.ok(customerInDb);

      // 3. Undo successfully rolls back customer
      await runtime.undo(undoToken, { context: ctx });
      const customerAfterUndo = await repo.customerRepo.findById('cust-e2e-01');
      assert.equal(customerAfterUndo, null);

      // 4. Repeated undo fails with 409 ERR_ALREADY_UNDONE
      await assert.rejects(
        async () => runtime.undo(undoToken, { context: ctx }),
        (err: any) => {
          assert.equal(err instanceof TaacError, true);
          assert.equal(err.code, TAAC_ERROR_CODES.ERR_ALREADY_UNDONE);
          assert.equal(err.statusCode, 409);
          return true;
        }
      );

      // 5. TOCTOU State Drift Defense: modify database state between dryRun and execute
      const ctx2 = makeContext('team');
      const input2 = {
        id: 'cust-toctou-02',
        name: 'عميل تجريبي هـ',
        nationalId: '1055667788',
        iban: 'SA8800000000000000000088',
        phone: '+966507778899',
        email: 'customer.e@example.sa',
      };

      const dryRes2 = await runtime.dryRun('customer.register', ctx2, input2);
      const approvalToken2 = dryRes2.dryRunApprovalToken!;

      // Induce TOCTOU state drift on target entity ID directly in DB between dryRun and execute
      await repo.customerRepo.insert({
        id: 'cust-toctou-02',
        name: 'Drift Seed',
        nationalId: '1099999999',
        iban: 'SA7700000000000000000077',
        phone: '+966509999999',
        email: 'drift@seed.sa',
        status: 'ACTIVE',
        createdAtIso: new Date().toISOString(),
      });

      // Attempt execution with stale approval token -> throws 409 ERR_DRYRUN_STATE_DRIFT
      await assert.rejects(
        async () =>
          runtime.execute(
            'customer.register',
            { ...ctx2, dryRunApprovalToken: approvalToken2 },
            input2
          ),
        (err: any) => {
          assert.equal(err instanceof TaacError, true);
          assert.equal(err.code, TAAC_ERROR_CODES.ERR_DRYRUN_STATE_DRIFT);
          assert.equal(err.statusCode, 409);
          return true;
        }
      );

      // 6. Parameter Swap Defense: alter input after dryRun -> throws 403 ERR_DRYRUN_INPUT_MISMATCH
      const ctx3 = makeContext('team');
      const input3 = {
        id: 'cust-param-03',
        name: 'عميل تجريبي و',
        nationalId: '1022334455',
        iban: 'SA6600000000000000000066',
        phone: '+966502223344',
        email: 'customer.f@example.sa',
      };

      const dryRes3 = await runtime.dryRun('customer.register', ctx3, input3);
      const approvalToken3 = dryRes3.dryRunApprovalToken!;

      await assert.rejects(
        async () =>
          runtime.execute(
            'customer.register',
            { ...ctx3, dryRunApprovalToken: approvalToken3 },
            { ...input3, name: 'Modified Name Attempt' }
          ),
        (err: any) => {
          assert.equal(err instanceof TaacError, true);
          assert.equal(err.code, TAAC_ERROR_CODES.ERR_DRYRUN_INPUT_MISMATCH);
          assert.equal(err.statusCode, 403);
          return true;
        }
      );
    });
  });

  describe('Suite 7: Phase 4.5 Pre-Bridge Contract Hardening', () => {
    it('enforces <= 15-token compact catalog entry across all 5 ZATCA tools', () => {
      const tools = [
        customerRegisterTool,
        customerLookupTool,
        invoiceIssueTool,
        invoiceDiscountTool,
        ledgerAuditTool,
      ];

      for (const tool of tools) {
        // 1. Tool summary itself must be <= 15 tokens
        const summaryTokens = estimateTokenCount(tool.summary);
        assert.ok(
          summaryTokens <= 15,
          `Tool ${tool.id} summary '${tool.summary}' exceeds 15 tokens: got ${summaryTokens}`
        );

        // 2. Full compact catalog entry line must be <= 15 tokens
        const entry = toCompactCatalogEntry(tool as any);
        const entryTokens = estimateTokenCount(entry);
        assert.ok(
          entryTokens <= 15,
          `Tool ${tool.id} catalog entry '${entry}' exceeds 15 tokens: got ${entryTokens}`
        );
      }
    });

    it('guarantees zero raw Base64 TLV bloat in invoice.issueZatca output and validates content-addressing', async () => {
      await repo.customerRepo.insert({
        id: 'cust-invoice-01',
        name: 'عميل تجريبي أول',
        nationalId: '1088776655',
        iban: 'SA0380000000608010167519',
        phone: '+966501122334',
        email: 'customer@example.sa',
        status: 'ACTIVE',
        createdAtIso: '2026-11-08T10:00:00.000Z',
      });

      const ctx = makeContext('team');
      const input = {
        invoiceId: 'inv-zero-bloat-01',
        sellerName: 'شركة أنظمة J-Tech للتقنية',
        vatNumber: '300000000000003',
        customerId: 'cust-invoice-01',
        subtotalHalalas: 50000,
      };

      const res = await invoiceIssueTool.execute(input, ctx);

      // 1. Output must NOT contain zatcaTlvBase64
      assert.strictEqual((res.data as any).zatcaTlvBase64, undefined);

      // 2. Output must expose valid content-addressed blob handle
      assert.match(res.data.zatcaTlvBlob, /^blob:sha256:[a-f0-9]{64}$/);

      // 3. Database repository must preserve authentic Base64 TLV for compliance
      const stored = await repo.invoiceRepo.findById(input.invoiceId);
      assert.ok(stored);
      assert.ok(stored.zatcaTlvBase64.length > 20);

      // 4. Blob handle SHA-256 must match SHA-256 of persisted TLV
      const hash = crypto.createHash('sha256').update(stored.zatcaTlvBase64).digest('hex');
      assert.strictEqual(res.data.zatcaTlvBlob, `blob:sha256:${hash}`);
    });
  });
});
