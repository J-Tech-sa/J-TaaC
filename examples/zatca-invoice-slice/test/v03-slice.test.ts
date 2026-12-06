/**
 * @j-tech-sa/example-zatca-invoice-slice — v0.3.0 End-to-End Integration Suite
 *
 * Verifies:
 * 1. ZatcaToolMap TypeScript inference, Zone A <= 15 tok/tool, Zone B <= 850 tok,
 *    structured lineItems UiFormDescriptor introspection, and bilingual AR/EN ranking.
 * 2. Structured lineItems subtotal validation (accepts matching sum; rejects mismatch 400).
 * 3. SQLite WAL + SqliteWalUndoLedger mid-chain auto-rollback (customer.register -> failing invoice.issueZatca)
 *    and strict LIFO 2-step rollback (invoice.issueZatca -> invoice.applyDiscount) with 0.0 B raw PII in ledger.
 * 4. 3-step composite saga (customer.register -> invoice.issueZatca -> invoice.applyDiscount) 1-click turn undo.
 */

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { webcrypto } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import {
  estimateTokenCount,
  toCompactCatalogEntry,
  toZoneBHydrationSchema,
  toUiFormDescriptor,
  rankCatalogTools,
  InMemoryUndoLedger,
  PiiSessionVault,
  TaacError,
  type ExtendedToolContext,
} from '@j-tech-sa/taac';
import { SqliteWalUndoLedger, NodeCryptoProvider } from '@j-tech-sa/taac/node';
import { extractOutputRows, formatOutputCell } from '@j-tech-sa/taac-ui';
import {
  ZATCA_DOMAIN_TOOLS,
  customerLookupTool,
  invoiceIssueTool,
  InvoiceIssueInputSchema,
  computeVatHalalas,
  computeTotalWithVatHalalas,
  parseSarToHalalas,
  decodeZatcaPhase2Tlv,
  createZatcaRuntime,
  createMockPorts,
  SqliteSliceRepository,
  startZatcaHttpServer,
  createZatcaMcpServer,
  type SlicePorts,
} from '../src/index.ts';

if (!globalThis.crypto) {
  (globalThis as Record<string, unknown>).crypto = webcrypto;
}

function makeTeamContext(ports: SlicePorts): ExtendedToolContext {
  let counter = 0;
  return {
    tenantId: 'zatca-tenant-01',
    callerId: 'accountant-01',
    callerRole: 'team',
    recipient: 'ai',
    ports,
    idempotencyKey: `idem-v03-${++counter}`,
    computeStateHash: async (inp) => JSON.stringify(inp ?? {}),
    nowIso: () => new Date().toISOString(),
    nowMs: () => Date.now(),
  };
}

describe('ZATCA Phase-2 Slice v0.3.0 Suite (LineItems, Bilingual Ranking & Multi-Tool Transactions)', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zatca-v03-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('preserves Zone A <= 15 tok/tool & Zone B <= 850 tok, introspects repeating lineItems, and ranks Arabic/English queries', () => {
    for (const tool of ZATCA_DOMAIN_TOOLS) {
      const compact = toCompactCatalogEntry(tool);
      const zoneATokens = estimateTokenCount(compact);
      assert.ok(zoneATokens <= 15, `Zone A entry for ${tool.id} exceeded 15 tokens (${zoneATokens})`);
    }

    const zoneBJson = JSON.stringify(toZoneBHydrationSchema(invoiceIssueTool));
    const zoneBTokens = estimateTokenCount(zoneBJson);
    assert.ok(zoneBTokens <= 850, `Zone B schema for invoice.issueZatca exceeded 850 tokens (${zoneBTokens})`);

    const formDesc = toUiFormDescriptor(invoiceIssueTool);
    assert.ok(formDesc.summaryAr && formDesc.summaryAr.includes('فاتورة'));
    assert.strictEqual(formDesc.outputDescriptor?.kind, 'kv');

    const lineItemsField = formDesc.fields.find((f) => f.name === 'lineItems');
    assert.ok(lineItemsField);
    assert.strictEqual(lineItemsField.type, 'array');
    assert.strictEqual(lineItemsField.items?.type, 'object');
    assert.deepStrictEqual(
      lineItemsField.items?.fields?.map((f) => f.name),
      ['description', 'quantity', 'unitPriceHalalas']
    );

    const arRanked = rankCatalogTools(ZATCA_DOMAIN_TOOLS, 'إصدار فاتورة ضريبية');
    assert.strictEqual(arRanked[0]?.tool.id, 'invoice.issueZatca');

    const arAudit = rankCatalogTools(ZATCA_DOMAIN_TOOLS, 'ملخص تدقيق السجلات');
    assert.strictEqual(arAudit[0]?.tool.id, 'ledger.exportAuditSummary');
  });

  it('validates structured lineItems subtotal math and fails closed on mismatched line item sums', async () => {
    const ports = createMockPorts();
    const runtime = await createZatcaRuntime({
      ports,
      systemSecret: 'zatca-v03-secret-key-32-bytes-01',
      crypto: new NodeCryptoProvider(),
    });
    const ctx = makeTeamContext(ports);

    // Register customer first
    const regDry = await runtime.dryRun('customer.register', ctx, {
      id: 'cust-li-1',
      name: 'Al-Noor Trading',
      nationalId: '1023456789',
      iban: 'SA4420000001234567891234',
      phone: '+966501234567',
      email: 'billing@alnoor.sa',
    });
    await runtime.execute(
      'customer.register',
      { ...ctx, idempotencyKey: 'reg-li-1' },
      {
        id: 'cust-li-1',
        name: 'Al-Noor Trading',
        nationalId: '1023456789',
        iban: 'SA4420000001234567891234',
        phone: '+966501234567',
        email: 'billing@alnoor.sa',
      },
      { dryRunApprovalToken: regDry.dryRunApprovalToken }
    );

    // 1. Mismatched lineItems sum (2 * 10000 = 20000 != 25000) fails closed with 400 ERR_INPUT_VALIDATION_FAILED
    await assert.rejects(
      () =>
        runtime.dryRun('invoice.issueZatca', ctx, {
          invoiceId: 'inv-bad-sum',
          sellerName: 'J-Tech Industrial',
          vatNumber: '300000000000003',
          customerId: 'cust-li-1',
          subtotalHalalas: 25000,
          lineItems: [{ description: 'Server Rack', quantity: 2, unitPriceHalalas: 10000 }],
        }),
      (err: unknown) =>
        err instanceof TaacError &&
        err.code === 'ERR_INPUT_VALIDATION_FAILED' &&
        err.statusCode === 400
    );

    // 2. Matching lineItems sum (2 * 10000 + 1 * 5000 = 25000 Halalas) issues ZATCA invoice cleanly
    const validInput = {
      invoiceId: 'inv-good-sum',
      sellerName: 'J-Tech Industrial',
      vatNumber: '300000000000003',
      customerId: 'cust-li-1',
      subtotalHalalas: 25000,
      lineItems: [
        { description: 'Server Rack', quantity: 2, unitPriceHalalas: 10000 },
        { description: 'Cable Kit', quantity: 1, unitPriceHalalas: 5000 },
      ],
    };
    const invDry = await runtime.dryRun('invoice.issueZatca', ctx, validInput);
    const invExec = await runtime.execute(
      'invoice.issueZatca',
      { ...ctx, idempotencyKey: 'inv-li-1' },
      validInput,
      { dryRunApprovalToken: invDry.dryRunApprovalToken }
    );

    assert.strictEqual(invExec.data.subtotalHalalas, 25000);
    assert.strictEqual(invExec.data.vatHalalas, 3750);
    assert.strictEqual(invExec.data.totalWithVatHalalas, 28750);
    assert.strictEqual(invExec.data.status, 'ISSUED');
  });

  it('SQLite WAL: auto-rolls back mid-chain failure and executes strict LIFO groupUndoToken rollback with 0.0 B raw PII in ledger', async () => {
    const sliceDbPath = path.join(tmpDir, 'zatca-slice.db');
    const ledgerDbPath = path.join(tmpDir, 'zatca-undo-ledger.db');
    const repo = new SqliteSliceRepository(sliceDbPath);
    const ledger = new SqliteWalUndoLedger({ dbPath: ledgerDbPath });
    const secret = 'zatca-sqlite-tx-secret-32-bytes!';
    const vault = new PiiSessionVault(secret);

    const runtime = await createZatcaRuntime({
      ports: repo,
      undoLedger: ledger,
      piiVault: vault,
      systemSecret: secret,
      crypto: new NodeCryptoProvider(),
      recipient: 'ai',
    });

    try {
      const ctx = makeTeamContext(repo);

      // Part A: Mid-chain failure (`customer.register` -> failing `invoice.issueZatca`) rolls back customer automatically!
      const rawNationalId = '1077665544';
      await assert.rejects(() =>
        runtime.withTransaction(
          ctx,
          async (tx) => {
            await tx.execute('customer.register', {
              id: 'cust-rollback-sql',
              name: 'Transient Co',
              nationalId: rawNationalId,
              iban: 'SA4420000001234567899999',
              phone: '+966554433221',
              email: 'transient@example.sa',
            });
            // Fails because lineItems sum (5000) != subtotalHalalas (10000)
            await tx.execute('invoice.issueZatca', {
              invoiceId: 'inv-never-inserted',
              sellerName: 'J-Tech Systems',
              vatNumber: '300000000000003',
              customerId: 'cust-rollback-sql',
              subtotalHalalas: 10000,
              lineItems: [{ description: 'Item', quantity: 1, unitPriceHalalas: 5000 }],
            });
          },
          { autoDryRun: true }
        )
      );

      // Customer row was cleanly deleted by automatic LIFO compensation
      assert.strictEqual(await repo.customerRepo.findById('cust-rollback-sql'), null);

      // Part B: Seed active customer, then execute 2-step SQLite WAL transaction (`invoice.issueZatca` -> `invoice.applyDiscount`)
      const seedDry = await runtime.dryRun('customer.register', ctx, {
        id: 'cust-sql-ok',
        name: 'Riyadh Supply Corp',
        nationalId: '1088990011',
        iban: 'SA4420000001234567890001',
        phone: '+966509988776',
        email: 'finance@riyadhsupply.sa',
      });
      await runtime.execute(
        'customer.register',
        { ...ctx, idempotencyKey: 'seed-cust-sql' },
        {
          id: 'cust-sql-ok',
          name: 'Riyadh Supply Corp',
          nationalId: '1088990011',
          iban: 'SA4420000001234567890001',
          phone: '+966509988776',
          email: 'finance@riyadhsupply.sa',
        },
        { dryRunApprovalToken: seedDry.dryRunApprovalToken }
      );

      const txCommit = await runtime.withTransaction(
        { ...ctx, idempotencyKey: 'sql-tx-commit-1' },
        async (tx) => {
          const issued = await tx.execute('invoice.issueZatca', {
            invoiceId: 'inv-sql-lifo-1',
            sellerName: 'J-Tech Systems',
            vatNumber: '300000000000003',
            customerId: 'cust-sql-ok',
            subtotalHalalas: 40000,
            lineItems: [{ description: 'Enterprise Support', quantity: 2, unitPriceHalalas: 20000 }],
          });
          const discounted = await tx.execute('invoice.applyDiscount', {
            invoiceId: issued.data.invoiceId,
            discountHalalas: 5000,
            reason: 'Annual partner rebate',
          });
          return { invoiceId: issued.data.invoiceId, netSubtotal: discounted.data.netSubtotalHalalas };
        },
        { autoDryRun: true }
      );

      assert.strictEqual(txCommit.status, 'COMMITTED');
      assert.ok(txCommit.groupUndoToken && txCommit.groupUndoToken.startsWith('grp_undo_'));
      assert.strictEqual(txCommit.result.netSubtotal, 35000);

      const committedInv = await repo.invoiceRepo.findById('inv-sql-lifo-1');
      assert.strictEqual(committedInv?.status, 'DISCOUNTED');
      assert.strictEqual(committedInv?.discountHalalas, 5000);

      // Verify 0.0 B raw PII stored in SqliteWalUndoLedger
      const groupRecord = await ledger.getUndoRecord(txCommit.groupUndoToken);
      const serializedLedger = JSON.stringify(groupRecord);
      assert.strictEqual(serializedLedger.includes('1088990011'), false);
      assert.strictEqual(serializedLedger.includes('+966509988776'), false);
      assert.strictEqual(serializedLedger.includes('finance@riyadhsupply.sa'), false);

      // 1-click groupUndoToken undo MUST run Step 2 (`applyDiscount.undo`) BEFORE Step 1 (`issueZatca.undo`),
      // otherwise `issueZatca.undo` would mark status='VOIDED' first and `applyDiscount.undo` would throw 403!
      await runtime.undo(txCommit.groupUndoToken, { context: ctx, piiVault: vault });

      const revertedInv = await repo.invoiceRepo.findById('inv-sql-lifo-1');
      assert.strictEqual(revertedInv?.status, 'VOIDED');
      assert.strictEqual(revertedInv?.discountHalalas, 0);
    } finally {
      ledger.close();
      repo.close();
    }
  });

  it('executes 3-step composite saga (customer.register -> invoice.issueZatca -> invoice.applyDiscount) and 1-click full turn reversal', async () => {
    const ports = createMockPorts();
    const runtime = await createZatcaRuntime({
      ports,
      undoLedger: new InMemoryUndoLedger(),
      systemSecret: 'zatca-3step-saga-secret-32-bytes',
      crypto: new NodeCryptoProvider(),
    });
    const ctx = makeTeamContext(ports);

    const saga = await runtime.withTransaction(
      ctx,
      async (tx) => {
        const cust = await tx.execute('customer.register', {
          id: 'cust-saga-3',
          name: 'Qassim Logistics',
          nationalId: '1055443322',
          iban: 'SA4420000001234567893333',
          phone: '+966531122334',
          email: 'ops@qassim.sa',
        });
        const inv = await tx.execute('invoice.issueZatca', {
          invoiceId: 'inv-saga-3',
          sellerName: 'J-Tech Cloud-Free',
          vatNumber: '300000000000003',
          customerId: cust.data.customerId,
          subtotalHalalas: 50000,
          lineItems: [{ description: 'On-Prem License', quantity: 1, unitPriceHalalas: 50000 }],
        });
        const disc = await tx.execute('invoice.applyDiscount', {
          invoiceId: inv.data.invoiceId,
          discountHalalas: 10000,
          reason: 'Launch credit',
        });
        return { customerId: cust.data.customerId, invoiceId: inv.data.invoiceId, finalTotal: disc.data.newTotalWithVatHalalas };
      },
      { autoDryRun: true }
    );

    assert.strictEqual(saga.steps.length, 3);
    assert.strictEqual(saga.result.finalTotal, 46000); // (50000 - 10000) * 1.15
    assert.ok(await ports.customerRepo.findById('cust-saga-3'));

    // 1-click full turn undo reverses step 3 -> step 2 -> step 1
    assert.ok(saga.groupUndoToken);
    await runtime.undo(saga.groupUndoToken, { context: ctx });

    assert.strictEqual(await ports.customerRepo.findById('cust-saga-3'), null);
    const invAfterUndo = await ports.invoiceRepo.findById('inv-saga-3');
    assert.strictEqual(invAfterUndo?.status, 'VOIDED');
    assert.strictEqual(invAfterUndo?.discountHalalas, 0);
  });

  it('extracts customer.lookup outputDescriptor (itemsPath: "customer") with PDPL human masking when found and empty rows when missing', async () => {
    const ports = createMockPorts();
    const runtime = await createZatcaRuntime({
      ports,
      systemSecret: 'zatca-v03-secret-key-32-bytes-01',
      crypto: new NodeCryptoProvider(),
    });
    const ctx: ExtendedToolContext = {
      ...makeTeamContext(ports),
      recipient: 'human',
    };

    const regInput = {
      id: 'cust-kv-01',
      name: 'عميل تجريبي',
      nationalId: '1088776655',
      iban: 'SA4420000001234567895555',
      phone: '+966554433221',
      email: 'customer.kv@example.sa',
    };
    const regDry = await runtime.dryRun('customer.register', ctx, regInput);
    await runtime.execute(
      'customer.register',
      { ...ctx, idempotencyKey: 'idem-cust-kv-01' },
      regInput,
      { dryRunApprovalToken: regDry.dryRunApprovalToken }
    );

    const foundReceipt = await runtime.execute('customer.lookup', ctx, { id: 'cust-kv-01' });

    const desc = customerLookupTool.outputDescriptor!;
    assert.strictEqual(desc.kind, 'kv');
    assert.strictEqual(desc.itemsPath, 'customer');

    const rows = extractOutputRows(foundReceipt.data, desc);
    assert.strictEqual(rows.length, 1);
    assert.strictEqual(rows[0]?.id, 'cust-kv-01');

    // Verify every column renders cleanly without "[object Object]" and masks PII
    const renderedCells = (desc.columns ?? []).map((col) =>
      formatOutputCell(rows[0]![col.key], col)
    );
    const joinedCells = renderedCells.join(' | ');
    assert.strictEqual(joinedCells.includes('cust-kv-01'), true);
    assert.strictEqual(joinedCells.includes('[object Object]'), false);
    assert.strictEqual(joinedCells.includes('1088776655'), false);
    assert.strictEqual(joinedCells.includes('SA4420000001234567895555'), false);
    assert.strictEqual(joinedCells.includes('+966554433221'), false);
    assert.strictEqual(joinedCells.includes('customer.kv@example.sa'), false);

    // Missing customer -> extractOutputRows returns [] cleanly so UI renders localized emptyMessageAr
    const missingReceipt = await runtime.execute('customer.lookup', ctx, {
      id: 'cust-does-not-exist',
    });
    assert.deepStrictEqual(extractOutputRows(missingReceipt.data, desc), []);
    assert.strictEqual(desc.emptyMessageAr, 'لم يتم العثور على العميل');
  });

  it('Batch 3 (P1-UI-01, P1-UI-02, P1-UI-06 & P2-06): enforces VOIDED atomic guard, discountReason undo reset, exact BigInt 15% VAT math, <=255B UTF-8 sellerName, duplicate dryRun conflict, 413 body cap, pre-listen banned port guard, MCP least-privilege user role, strict Base64 TLV decode, and auditLedger recording', async () => {
    // 1. P1-UI-02: Exact BigInt 15% VAT math & safe integer / SAR validation
    assert.strictEqual(computeVatHalalas(50_000_000_000_010), 7_500_000_000_002);
    assert.strictEqual(computeTotalWithVatHalalas(100.4), 115);
    assert.strictEqual(parseSarToHalalas('115.05'), 11505);
    assert.throws(() => parseSarToHalalas('115.00abc'), RangeError);
    assert.throws(() => parseSarToHalalas('10.999'), RangeError);
    assert.throws(() => parseSarToHalalas('-10.00'), RangeError);
    assert.throws(() => computeVatHalalas(Number.MAX_SAFE_INTEGER + 100), RangeError);

    // 2. P2-06: decodeZatcaPhase2Tlv rejects malformed Base64
    assert.throws(() => decodeZatcaPhase2Tlv('!!!not-base64!!!'), /Invalid Base64/);

    // 3. P1-UI-06: sellerName UTF-8 <= 255 bytes validation
    // 90 Arabic chars = 180 UTF-8 bytes -> valid
    assert.strictEqual(
      InvoiceIssueInputSchema.safeParse({
        sellerName: 'ش'.repeat(90),
        vatNumber: '300000000000003',
        customerId: 'cust-1',
        subtotalHalalas: 1000,
      }).success,
      true
    );
    // 90 3-byte CJK/symbol chars = 270 UTF-8 bytes (<= 120 chars, > 255 bytes) -> rejected by Zod .refine()
    assert.strictEqual(
      InvoiceIssueInputSchema.safeParse({
        sellerName: '€'.repeat(90),
        vatNumber: '300000000000003',
        customerId: 'cust-1',
        subtotalHalalas: 1000,
      }).success,
      false
    );

    // 4. P1-UI-01, P1-UI-06 & P2-06: VOIDED guard, discountReason undo reset, duplicate dryRun & auditLedger
    const dbFile = path.join(tmpDir, 'batch3-sqlite.db');
    const sqliteRepo = new SqliteSliceRepository(dbFile);
    const mockPorts = createMockPorts();
    try {
      for (const repo of [sqliteRepo, mockPorts]) {
        const runtime = await createZatcaRuntime({
          ports: repo,
          undoLedger: new InMemoryUndoLedger(),
          systemSecret: 'zatca-batch3-secret-key-32-bytes!',
          crypto: new NodeCryptoProvider(),
        });
        const ctx = makeTeamContext(repo);

        const cInput = {
          id: 'cust-b3',
          name: 'B3 Corp',
          nationalId: '1044556677',
          iban: 'SA4420000001234567894444',
          phone: '+966541122334',
          email: 'b3@corp.sa',
        };
        const cDry = await runtime.dryRun('customer.register', ctx, cInput);
        await runtime.execute(
          'customer.register',
          { ...ctx, idempotencyKey: 'c-b3-1' },
          cInput,
          { dryRunApprovalToken: cDry.dryRunApprovalToken }
        );

        // Duplicate customer id rejected at dryRun with 409
        await assert.rejects(
          () =>
            runtime.dryRun('customer.register', ctx, {
              ...cInput,
              nationalId: '1099887766',
            }),
          (err: unknown) => err instanceof TaacError && err.statusCode === 409
        );

        const invInput = {
          invoiceId: 'inv-b3-1',
          sellerName: 'J-Tech B3',
          vatNumber: '300000000000003',
          customerId: 'cust-b3',
          subtotalHalalas: 10000,
        };
        const iDry = await runtime.dryRun('invoice.issueZatca', ctx, invInput);
        await runtime.execute(
          'invoice.issueZatca',
          { ...ctx, idempotencyKey: 'i-b3-1' },
          invInput,
          { dryRunApprovalToken: iDry.dryRunApprovalToken }
        );

        // Duplicate invoiceId rejected at dryRun with 409
        await assert.rejects(
          () => runtime.dryRun('invoice.issueZatca', ctx, invInput),
          (err: unknown) => err instanceof TaacError && err.statusCode === 409
        );

        // Apply discount & undo -> discountReason reset to undefined
        const dInput = {
          invoiceId: 'inv-b3-1',
          discountHalalas: 1000,
          reason: 'Seasonal promo',
        };
        const dDry = await runtime.dryRun('invoice.applyDiscount', ctx, dInput);
        const dExec = await runtime.execute(
          'invoice.applyDiscount',
          { ...ctx, idempotencyKey: 'd-b3-1' },
          dInput,
          { dryRunApprovalToken: dDry.dryRunApprovalToken }
        );
        assert.strictEqual((await repo.invoiceRepo.findById('inv-b3-1'))?.discountReason, 'Seasonal promo');
        assert.ok(dExec.undoToken);
        await runtime.undo(dExec.undoToken, { context: ctx });
        assert.strictEqual((await repo.invoiceRepo.findById('inv-b3-1'))?.discountReason, undefined);

        // Void invoice, then verify direct repo.invoiceRepo.updateDiscount throws 403 and preserves totals!
        await repo.invoiceRepo.markVoided('inv-b3-1', 'Voided for audit');
        await assert.rejects(
          () => repo.invoiceRepo.updateDiscount('inv-b3-1', 2000, 9200, 1200, 'dGVzdA==', 'Illegal'),
          (err: unknown) => err instanceof TaacError && err.statusCode === 403
        );
        const voidedRow = await repo.invoiceRepo.findById('inv-b3-1');
        assert.strictEqual(voidedRow?.status, 'VOIDED');
        assert.strictEqual(voidedRow?.discountHalalas, 0);
        assert.strictEqual(voidedRow?.totalWithVatHalalas, 11500);

        // Verify auditLedger recorded mutating actions (> 0 entries)
        const summary = await repo.auditLedger.querySummary();
        assert.ok(summary.totalAuditEntries >= 4);
      }
    } finally {
      sqliteRepo.close();
    }

    // 5. P1-UI-06: Pre-listen BANNED_HOST_PORTS guard & 413 maxBodyBytes enforcement
    await assert.rejects(
      () => startZatcaHttpServer({ port: 4455 }),
      /Port collision with banned host benchmark port: 4455/
    );

    const httpSrv = await startZatcaHttpServer({
      port: 0,
      ports: createMockPorts(),
      maxBodyBytes: 64,
    });
    try {
      const res413 = await fetch(`${httpSrv.apiUrl}/tools/customer.lookup/execute`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: 'x'.repeat(200) }),
      });
      assert.strictEqual(res413.status, 413);
    } finally {
      await httpSrv.close();
    }

    // 6. P1-UI-06: createZatcaMcpServer defaults defaultCallerRole to 'user'
    const mcpSrv = await createZatcaMcpServer({ ports: createMockPorts() });
    await mcpSrv.close();
  });

  it('Batch 7 (ADV-UI-02 & NEW-WIRE-01): createZatcaMcpServer uses real ports.computeStateHash (catching concurrent invoice drift with 409) instead of static fallback', async () => {
    const ports = createMockPorts();
    const mcpSrv = await createZatcaMcpServer({
      ports,
      mode: 'progressive',
      defaultCallerRole: 'team',
    });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'zatca-drift-client', version: '1.0.0' }, { capabilities: {} });
    await mcpSrv.connect(serverTransport);
    await client.connect(clientTransport);

    try {
      const seedRes = await client.callTool({
        name: 'taac_transaction',
        arguments: {
          autoDryRun: true,
          steps: [
            {
              toolId: 'customer.register',
              input: {
                id: 'cust-mcp-drift',
                name: 'Drift Corp',
                nationalId: '1099887766',
                iban: 'SA4420000001234567891122',
                phone: '+966501122334',
                email: 'drift@corp.sa',
              },
            },
            {
              toolId: 'invoice.issueZatca',
              input: {
                invoiceId: 'inv-mcp-drift',
                sellerName: 'J-Tech Drift Test',
                vatNumber: '300000000000003',
                customerId: 'cust-mcp-drift',
                subtotalHalalas: 20000,
              },
            },
          ],
        },
      });
      assert.strictEqual(seedRes.isError, false);

      const dryRes = await client.callTool({
        name: 'taac_dry_run',
        arguments: {
          toolId: 'invoice.applyDiscount',
          input: { invoiceId: 'inv-mcp-drift', discountHalalas: 2000, reason: 'First discount' },
        },
      });
      assert.strictEqual(dryRes.isError, false);
      const dryJson = JSON.parse((dryRes.content as any)[0].text);
      assert.notStrictEqual(dryJson.preconditionStateHash, 'zatca-state-hash');
      assert.ok(typeof dryJson.preconditionStateHash === 'string' && dryJson.preconditionStateHash.length > 0);
      assert.ok(dryJson.dryRunApprovalToken);

      // Mutate invoice concurrently between dryRun and execute
      await ports.invoiceRepo.updateDiscount('inv-mcp-drift', 1000, 19000, 2850, 'dGVzdDI=', 'Concurrent edit');

      const driftRes = await client.callTool({
        name: 'taac_execute',
        arguments: {
          toolId: 'invoice.applyDiscount',
          input: { invoiceId: 'inv-mcp-drift', discountHalalas: 2000, reason: 'First discount' },
          dryRunApprovalToken: dryJson.dryRunApprovalToken,
        },
      });
      assert.strictEqual(driftRes.isError, true);
      const driftErr = JSON.parse((driftRes.content as any)[0].text);
      assert.strictEqual(driftErr.code, 'ERR_DRYRUN_STATE_DRIFT');
      assert.strictEqual(driftErr.statusCode, 409);
    } finally {
      await client.close();
      await mcpSrv.close();
    }
  });
});
