/**
 * SQLite WAL Repository & Port Integration Test Suite
 *
 * Verifies SqliteSliceRepository:
 * - PRAGMA settings (WAL journal mode, NORMAL synchronous, 5000ms busy timeout)
 * - Customer CRUD operations & unique National ID constraint enforcement
 * - Invoice lifecycle: issuance, discount recalculation, and voiding compensation
 * - Audit ledger logging & statistical summary aggregation
 * - Concurrency under WAL mode with dual DatabaseSync connections
 * - Strict temporary database isolation under os.tmpdir()/j-taac-test-*
 */

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { SqliteSliceRepository } from '../src/ports/sqlite.ts';
import type { CustomerRecord, InvoiceRecord, AuditLedgerRecord } from '../src/types.ts';

describe('SqliteSliceRepository (Node 22 SQLite WAL Storage)', () => {
  let tmpDir: string;
  let dbPath: string;
  let repo: SqliteSliceRepository;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'j-taac-test-'));
    dbPath = path.join(tmpDir, 'slice-test.db');
    repo = new SqliteSliceRepository({ dbPath });
  });

  afterEach(() => {
    repo.close();
    if (fs.existsSync(tmpDir)) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('configures WAL mode, NORMAL synchronous, and 5000ms busy timeout', () => {
    const journalMode = repo.getJournalMode();
    assert.equal(journalMode.toLowerCase(), 'wal');

    const syncValue = repo.getSynchronous();
    // 1 corresponds to NORMAL in SQLite
    assert.equal(syncValue, 1);

    const timeout = repo.getBusyTimeout();
    assert.equal(timeout, 5000);
  });

  it('manages Customer lifecycle: insert -> lookup -> delete (undo)', async () => {
    const customer: CustomerRecord = {
      id: 'cust-sa-001',
      name: 'شركة أنظمة J-Tech السيادية',
      nationalId: '1098765432',
      iban: 'SA1234567890123456789012',
      phone: '+966501234567',
      email: 'corp@j-tech.sa',
      status: 'ACTIVE',
      createdAtIso: new Date().toISOString(),
    };

    await repo.customerRepo.insert(customer);

    // Lookup by ID
    const foundById = await repo.customerRepo.findById('cust-sa-001');
    assert.ok(foundById);
    assert.equal(foundById.id, 'cust-sa-001');
    assert.equal(foundById.name, 'شركة أنظمة J-Tech السيادية');
    assert.equal(foundById.nationalId, '1098765432');

    // Lookup by National ID
    const foundByNid = await repo.customerRepo.findByNationalId('1098765432');
    assert.ok(foundByNid);
    assert.equal(foundByNid.id, 'cust-sa-001');

    // Delete customer (undo registration)
    await repo.customerRepo.delete('cust-sa-001');
    const afterDelete = await repo.customerRepo.findById('cust-sa-001');
    assert.equal(afterDelete, null);

    const afterDeleteNid = await repo.customerRepo.findByNationalId('1098765432');
    assert.equal(afterDeleteNid, null);
  });

  it('rejects duplicate customer ID or National ID with 409 conflict', async () => {
    const c1: CustomerRecord = {
      id: 'c1',
      name: 'Client One',
      nationalId: '1000000001',
      iban: 'SA1111111111111111111111',
      phone: '+966500000001',
      email: 'c1@example.com',
      status: 'ACTIVE',
      createdAtIso: new Date().toISOString(),
    };
    await repo.customerRepo.insert(c1);

    // Same ID conflict
    await assert.rejects(
      async () => {
        await repo.customerRepo.insert({ ...c1, nationalId: '1000000002' });
      },
      (err: any) => err.statusCode === 409 || err.code === 'ERR_IDEMPOTENCY_CONFLICT'
    );

    // Same National ID conflict
    await assert.rejects(
      async () => {
        await repo.customerRepo.insert({ ...c1, id: 'c2' });
      },
      (err: any) => err.statusCode === 409 || err.code === 'ERR_IDEMPOTENCY_CONFLICT'
    );
  });

  it('manages Invoice lifecycle: issue -> discount -> void (credit note reversal)', async () => {
    // 1. Insert customer prerequisite
    const customer: CustomerRecord = {
      id: 'cust-inv-01',
      name: 'Tuwaiq Enterprise',
      nationalId: '1055555555',
      iban: 'SA5555555555555555555555',
      phone: '+966555555555',
      email: 'tuwaiq@example.sa',
      status: 'ACTIVE',
      createdAtIso: new Date().toISOString(),
    };
    await repo.customerRepo.insert(customer);

    // 2. Issue Invoice
    const invoice: InvoiceRecord = {
      invoiceId: 'inv-zatca-100',
      sellerName: 'J-Tech Vendor',
      vatNumber: '300000000000003',
      customerId: 'cust-inv-01',
      customerNationalId: '1055555555',
      subtotalHalalas: 10000, // 100.00 SAR
      vatHalalas: 1500, // 15.00 SAR
      totalWithVatHalalas: 11500, // 115.00 SAR
      discountHalalas: 0,
      zatcaTlvBase64: 'AQZKAFRlY2g=',
      status: 'ISSUED',
      createdAtIso: new Date().toISOString(),
    };
    await repo.invoiceRepo.insert(invoice);

    const issued = await repo.invoiceRepo.findById('inv-zatca-100');
    assert.ok(issued);
    assert.equal(issued.status, 'ISSUED');
    assert.equal(issued.totalWithVatHalalas, 11500);

    // 3. Apply Discount
    await repo.invoiceRepo.updateDiscount(
      'inv-zatca-100',
      1000, // 10.00 SAR discount
      10350, // 90.00 SAR + 13.50 VAT = 103.50 SAR (10350 Halalas)
      1350, // 13.50 SAR VAT
      'AQZKAFRlY2hEaXNjb3VudA==',
      'Early settlement discount'
    );

    const discounted = await repo.invoiceRepo.findById('inv-zatca-100');
    assert.ok(discounted);
    assert.equal(discounted.status, 'DISCOUNTED');
    assert.equal(discounted.discountHalalas, 1000);
    assert.equal(discounted.totalWithVatHalalas, 10350);
    assert.equal(discounted.vatHalalas, 1350);
    assert.equal(discounted.discountReason, 'Early settlement discount');

    // 4. Void Invoice (Undo)
    await repo.invoiceRepo.markVoided('inv-zatca-100', 'Customer requested cancellation');

    const voided = await repo.invoiceRepo.findById('inv-zatca-100');
    assert.ok(voided);
    assert.equal(voided.status, 'VOIDED');
    assert.equal(voided.voidReason, 'Customer requested cancellation');
  });

  it('records Audit Ledger entries and returns accurate accounting summary', async () => {
    // Setup customer and invoice
    await repo.customerRepo.insert({
      id: 'cust-audit-01',
      name: 'Client Audit',
      nationalId: '1088888888',
      iban: 'SA8888888888888888888888',
      phone: '+966588888888',
      email: 'audit@example.sa',
      status: 'ACTIVE',
      createdAtIso: new Date().toISOString(),
    });

    await repo.invoiceRepo.insert({
      invoiceId: 'inv-aud-1',
      sellerName: 'J-Tech Vendor',
      vatNumber: '300000000000003',
      customerId: 'cust-audit-01',
      customerNationalId: '1088888888',
      subtotalHalalas: 20000,
      vatHalalas: 3000,
      totalWithVatHalalas: 23000,
      discountHalalas: 0,
      zatcaTlvBase64: 'dGVzdDE=',
      status: 'ISSUED',
      createdAtIso: new Date().toISOString(),
    });

    await repo.invoiceRepo.insert({
      invoiceId: 'inv-aud-2',
      sellerName: 'J-Tech Vendor',
      vatNumber: '300000000000003',
      customerId: 'cust-audit-01',
      customerNationalId: '1088888888',
      subtotalHalalas: 40000,
      vatHalalas: 6000,
      totalWithVatHalalas: 46000,
      discountHalalas: 0,
      zatcaTlvBase64: 'dGVzdDI=',
      status: 'ISSUED',
      createdAtIso: new Date().toISOString(),
    });

    // Record audit entries
    const auditRecord: AuditLedgerRecord = {
      id: 'audit-001',
      action: 'invoice.issueZatca',
      toolId: 'invoice.issueZatca',
      entityId: 'inv-aud-1',
      actorRole: 'team',
      timestampIso: new Date().toISOString(),
      detailsJson: JSON.stringify({ subtotal: 20000, vat: 3000 }),
    };
    await repo.auditLedger.recordAction(auditRecord);

    let summary = await repo.auditLedger.querySummary();
    assert.equal(summary.totalInvoices, 2);
    assert.equal(summary.grossAmountHalalas, 69000); // 23000 + 46000
    assert.equal(summary.totalVatHalalas, 9000); // 3000 + 6000
    assert.equal(summary.activeInvoices, 2);
    assert.equal(summary.voidedInvoices, 0);
    assert.equal(summary.totalCustomers, 1);
    assert.equal(summary.totalAuditEntries, 1);

    // Void one invoice
    await repo.invoiceRepo.markVoided('inv-aud-2', 'Correction');
    summary = await repo.auditLedger.querySummary();

    // Voided invoice is subtracted from gross amounts
    assert.equal(summary.totalInvoices, 2);
    assert.equal(summary.voidedInvoices, 1);
    assert.equal(summary.activeInvoices, 1);
    assert.equal(summary.grossAmountHalalas, 23000);
    assert.equal(summary.totalVatHalalas, 3000);
  });

  it('demonstrates non-blocking multi-connection reader concurrency under WAL mode', async () => {
    // Insert initial customer
    await repo.customerRepo.insert({
      id: 'cust-conc-01',
      name: 'Concurrent Customer',
      nationalId: '1077777777',
      iban: 'SA7777777777777777777777',
      phone: '+966577777777',
      email: 'conc@example.sa',
      status: 'ACTIVE',
      createdAtIso: new Date().toISOString(),
    });

    // Open second concurrent read-only connection
    const readerDb = new DatabaseSync(dbPath);
    readerDb.exec('PRAGMA busy_timeout = 5000;');

    // Verify reader reads existing data
    const readRow = readerDb.prepare('SELECT * FROM customers WHERE id = ?').get('cust-conc-01') as any;
    assert.ok(readRow);
    assert.equal(readRow.name, 'Concurrent Customer');

    // Writer writes invoice while reader connection is open
    await repo.invoiceRepo.insert({
      invoiceId: 'inv-conc-01',
      sellerName: 'J-Tech Vendor',
      vatNumber: '300000000000003',
      customerId: 'cust-conc-01',
      customerNationalId: '1077777777',
      subtotalHalalas: 50000,
      vatHalalas: 7500,
      totalWithVatHalalas: 57500,
      discountHalalas: 0,
      zatcaTlvBase64: 'Y29uYw==',
      status: 'ISSUED',
      createdAtIso: new Date().toISOString(),
    });

    // Reader reads new invoice immediately via WAL without blocking
    const invRow = readerDb.prepare('SELECT * FROM invoices WHERE invoice_id = ?').get('inv-conc-01') as any;
    assert.ok(invRow);
    assert.equal(Number(invRow.total_with_vat_halalas), 57500);

    readerDb.close();
  });
});
