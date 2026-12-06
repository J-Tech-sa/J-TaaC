/**
 * Production-Grade Node.js 22 SQLite WAL Repository
 *
 * Implements CustomerRepoPort, InvoiceRepoPort, and AuditLedgerPort using
 * native node:sqlite (DatabaseSync) with WAL journal mode, NORMAL synchronous,
 * and 5000ms busy timeout.
 */

import { DatabaseSync, type StatementSync } from 'node:sqlite';
import crypto from 'node:crypto';
import type {
  CustomerRecord,
  InvoiceRecord,
  AuditLedgerRecord,
  AuditSummary,
  CustomerStatus,
  InvoiceStatus,
} from '../types.ts';
import type {
  CustomerRepoPort,
  InvoiceRepoPort,
  AuditLedgerPort,
  SlicePorts,
} from './interfaces.ts';
import {
  TaacError,
  TAAC_ERROR_CODES,
  createInMemoryBlobUploadPort,
} from '@j-tech-sa/taac';

export interface SqliteSliceRepositoryOptions {
  /** File path for SQLite database or ':memory:' */
  dbPath?: string | undefined;
  /** Existing DatabaseSync instance */
  db?: DatabaseSync | undefined;
  /** Busy timeout in milliseconds (default: 5000) */
  busyTimeoutMs?: number | undefined;
}

export class SqliteSliceRepository implements SlicePorts {
  public readonly db: DatabaseSync;
  public readonly customerRepo: CustomerRepoPort;
  public readonly invoiceRepo: InvoiceRepoPort;
  public readonly auditLedger: AuditLedgerPort;
  public readonly blobStore = createInMemoryBlobUploadPort();

  // Customers statements
  private readonly insertCustomerStmt: StatementSync;
  private readonly findCustomerByIdStmt: StatementSync;
  private readonly findCustomerByNationalIdStmt: StatementSync;
  private readonly deleteCustomerStmt: StatementSync;

  // Invoices statements
  private readonly insertInvoiceStmt: StatementSync;
  private readonly findInvoiceByIdStmt: StatementSync;
  private readonly updateInvoiceDiscountStmt: StatementSync;
  private readonly markInvoiceVoidedStmt: StatementSync;

  // Audit statements
  private readonly insertAuditStmt: StatementSync;
  private readonly invoiceSummaryStmt: StatementSync;
  private readonly customerCountStmt: StatementSync;
  private readonly auditCountStmt: StatementSync;

  private isClosed = false;

  constructor(optionsOrPath?: string | SqliteSliceRepositoryOptions) {
    let database: DatabaseSync;
    let busyTimeout = 5000;

    if (typeof optionsOrPath === 'string') {
      database = new DatabaseSync(optionsOrPath);
    } else if (optionsOrPath && typeof optionsOrPath === 'object') {
      if (optionsOrPath.db) {
        database = optionsOrPath.db;
      } else {
        database = new DatabaseSync(optionsOrPath.dbPath ?? ':memory:');
      }
      if (typeof optionsOrPath.busyTimeoutMs === 'number') {
        busyTimeout = optionsOrPath.busyTimeoutMs;
      }
    } else {
      database = new DatabaseSync(':memory:');
    }

    this.db = database;

    // Configure high-performance concurrency PRAGMAs (busy_timeout before WAL per Batch 1/7 hardening)
    this.db.exec(`PRAGMA busy_timeout = ${busyTimeout};`);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA synchronous = NORMAL;');
    this.db.exec('PRAGMA foreign_keys = ON;');

    // Initialize DDL schema
    this.initSchema();

    // Prepare compiled statements
    // Customers
    this.insertCustomerStmt = this.db.prepare(`
      INSERT INTO customers (id, name, national_id, iban, phone, email, status, created_at_iso, updated_at_iso)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    this.findCustomerByIdStmt = this.db.prepare('SELECT * FROM customers WHERE id = ?');
    this.findCustomerByNationalIdStmt = this.db.prepare('SELECT * FROM customers WHERE national_id = ?');
    this.deleteCustomerStmt = this.db.prepare('DELETE FROM customers WHERE id = ?');

    // Invoices
    this.insertInvoiceStmt = this.db.prepare(`
      INSERT INTO invoices (
        invoice_id, seller_name, vat_number, customer_id, customer_national_id,
        subtotal_halalas, vat_halalas, total_with_vat_halalas, discount_halalas,
        discount_reason, zatca_tlv_base64, status, void_reason, created_at_iso, updated_at_iso
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    this.findInvoiceByIdStmt = this.db.prepare('SELECT * FROM invoices WHERE invoice_id = ?');
    this.updateInvoiceDiscountStmt = this.db.prepare(`
      UPDATE invoices
      SET discount_halalas = ?1, total_with_vat_halalas = ?2, vat_halalas = ?3,
          zatca_tlv_base64 = ?4, status = CASE WHEN ?1 = 0 THEN 'ISSUED' ELSE 'DISCOUNTED' END, discount_reason = ?5, updated_at_iso = ?6
      WHERE invoice_id = ?7 AND status != 'VOIDED'
    `);
    this.markInvoiceVoidedStmt = this.db.prepare(`
      UPDATE invoices
      SET status = 'VOIDED', void_reason = ?, updated_at_iso = ?
      WHERE invoice_id = ?
    `);

    // Audit
    this.insertAuditStmt = this.db.prepare(`
      INSERT INTO audit_ledger (id, action, tool_id, entity_id, actor_role, timestamp_iso, details_json)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    this.invoiceSummaryStmt = this.db.prepare(`
      SELECT 
        COUNT(*) as total_invoices,
        COALESCE(SUM(CASE WHEN status != 'VOIDED' THEN total_with_vat_halalas ELSE 0 END), 0) as gross_amount_halalas,
        COALESCE(SUM(CASE WHEN status != 'VOIDED' THEN vat_halalas ELSE 0 END), 0) as total_vat_halalas,
        COALESCE(SUM(CASE WHEN status = 'VOIDED' THEN 1 ELSE 0 END), 0) as voided_invoices,
        COALESCE(SUM(CASE WHEN status = 'ISSUED' THEN 1 ELSE 0 END), 0) as active_invoices,
        COALESCE(SUM(CASE WHEN status = 'DISCOUNTED' THEN 1 ELSE 0 END), 0) as discounted_invoices
      FROM invoices
    `);
    this.customerCountStmt = this.db.prepare("SELECT COUNT(*) as count FROM customers WHERE status != 'DELETED'");
    this.auditCountStmt = this.db.prepare('SELECT COUNT(*) as count FROM audit_ledger');

    // Bind port adapters
    this.customerRepo = {
      findById: async (id: string) => this.findCustomerById(id),
      findByNationalId: async (nationalId: string) => this.findCustomerByNationalId(nationalId),
      insert: async (customer: CustomerRecord) => this.insertCustomer(customer),
      delete: async (id: string) => this.deleteCustomer(id),
    };

    this.invoiceRepo = {
      findById: async (id: string) => this.findInvoiceById(id),
      insert: async (invoice: InvoiceRecord) => this.insertInvoice(invoice),
      updateDiscount: async (
        id: string,
        discountHalalas: number,
        newTotalHalalas: number,
        newVatHalalas: number,
        newTlvBase64: string,
        reason?: string | undefined
      ) => this.updateInvoiceDiscount(id, discountHalalas, newTotalHalalas, newVatHalalas, newTlvBase64, reason),
      markVoided: async (id: string, reason: string) => this.markInvoiceVoided(id, reason),
    };

    this.auditLedger = {
      recordAction: async (record: AuditLedgerRecord) => this.recordAuditAction(record),
      querySummary: async () => this.queryAuditSummary(),
    };
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS customers (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        national_id TEXT NOT NULL UNIQUE,
        iban TEXT NOT NULL,
        phone TEXT NOT NULL,
        email TEXT NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('ACTIVE', 'DELETED')) DEFAULT 'ACTIVE',
        created_at_iso TEXT NOT NULL,
        updated_at_iso TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_customers_national_id ON customers (national_id);

      CREATE TABLE IF NOT EXISTS invoices (
        invoice_id TEXT PRIMARY KEY,
        seller_name TEXT NOT NULL,
        vat_number TEXT NOT NULL,
        customer_id TEXT NOT NULL REFERENCES customers(id),
        customer_national_id TEXT NOT NULL,
        subtotal_halalas INTEGER NOT NULL,
        vat_halalas INTEGER NOT NULL,
        total_with_vat_halalas INTEGER NOT NULL,
        discount_halalas INTEGER NOT NULL DEFAULT 0,
        discount_reason TEXT,
        zatca_tlv_base64 TEXT NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('ISSUED', 'DISCOUNTED', 'VOIDED')) DEFAULT 'ISSUED',
        void_reason TEXT,
        created_at_iso TEXT NOT NULL,
        updated_at_iso TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_invoices_customer ON invoices (customer_id);
      CREATE INDEX IF NOT EXISTS idx_invoices_status ON invoices (status);

      CREATE TABLE IF NOT EXISTS audit_ledger (
        id TEXT PRIMARY KEY,
        action TEXT NOT NULL,
        tool_id TEXT NOT NULL,
        entity_id TEXT NOT NULL,
        actor_role TEXT NOT NULL,
        timestamp_iso TEXT NOT NULL,
        details_json TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_audit_ledger_timestamp ON audit_ledger (timestamp_iso);
      CREATE INDEX IF NOT EXISTS idx_audit_ledger_entity ON audit_ledger (entity_id);
    `);
  }

  private mapCustomerRow(row: any): CustomerRecord | null {
    if (!row) return null;
    return {
      id: String(row.id),
      name: String(row.name),
      nationalId: String(row.national_id),
      iban: String(row.iban),
      phone: String(row.phone),
      email: String(row.email),
      status: row.status as CustomerStatus,
      createdAtIso: String(row.created_at_iso),
      updatedAtIso: row.updated_at_iso ? String(row.updated_at_iso) : undefined,
    };
  }

  private mapInvoiceRow(row: any): InvoiceRecord | null {
    if (!row) return null;
    return {
      invoiceId: String(row.invoice_id),
      sellerName: String(row.seller_name),
      vatNumber: String(row.vat_number),
      customerId: String(row.customer_id),
      customerNationalId: String(row.customer_national_id),
      subtotalHalalas: Number(row.subtotal_halalas),
      vatHalalas: Number(row.vat_halalas),
      totalWithVatHalalas: Number(row.total_with_vat_halalas),
      discountHalalas: Number(row.discount_halalas ?? 0),
      discountReason: row.discount_reason ? String(row.discount_reason) : undefined,
      zatcaTlvBase64: String(row.zatca_tlv_base64),
      status: row.status as InvoiceStatus,
      voidReason: row.void_reason ? String(row.void_reason) : undefined,
      createdAtIso: String(row.created_at_iso),
      updatedAtIso: row.updated_at_iso ? String(row.updated_at_iso) : undefined,
    };
  }

  private findCustomerById(id: string): CustomerRecord | null {
    const row = this.findCustomerByIdStmt.get(id);
    return this.mapCustomerRow(row);
  }

  private findCustomerByNationalId(nationalId: string): CustomerRecord | null {
    const row = this.findCustomerByNationalIdStmt.get(nationalId);
    return this.mapCustomerRow(row);
  }

  private insertCustomer(customer: CustomerRecord): void {
    try {
      this.insertCustomerStmt.run(
        customer.id,
        customer.name,
        customer.nationalId,
        customer.iban,
        customer.phone,
        customer.email,
        customer.status ?? 'ACTIVE',
        customer.createdAtIso,
        customer.updatedAtIso ?? null
      );
    } catch (err: any) {
      if (err && typeof err.message === 'string' && err.message.includes('UNIQUE constraint failed')) {
        throw new TaacError(
          TAAC_ERROR_CODES.ERR_IDEMPOTENCY_CONFLICT,
          `Customer with id '${customer.id}' or nationalId '${customer.nationalId}' already exists`,
          409,
          err
        );
      }
      throw err;
    }
  }

  private deleteCustomer(id: string): void {
    this.deleteCustomerStmt.run(id);
  }

  private findInvoiceById(id: string): InvoiceRecord | null {
    const row = this.findInvoiceByIdStmt.get(id);
    return this.mapInvoiceRow(row);
  }

  private insertInvoice(invoice: InvoiceRecord): void {
    try {
      this.insertInvoiceStmt.run(
        invoice.invoiceId,
        invoice.sellerName,
        invoice.vatNumber,
        invoice.customerId,
        invoice.customerNationalId,
        invoice.subtotalHalalas,
        invoice.vatHalalas,
        invoice.totalWithVatHalalas,
        invoice.discountHalalas ?? 0,
        invoice.discountReason ?? null,
        invoice.zatcaTlvBase64,
        invoice.status ?? 'ISSUED',
        invoice.voidReason ?? null,
        invoice.createdAtIso,
        invoice.updatedAtIso ?? null
      );
    } catch (err: any) {
      if (err && typeof err.message === 'string' && err.message.includes('UNIQUE constraint failed')) {
        throw new TaacError(
          TAAC_ERROR_CODES.ERR_IDEMPOTENCY_CONFLICT,
          `Invoice with id '${invoice.invoiceId}' already exists`,
          409,
          err
        );
      }
      throw err;
    }
  }

  private updateInvoiceDiscount(
    id: string,
    discountHalalas: number,
    newTotalHalalas: number,
    newVatHalalas: number,
    newTlvBase64: string,
    reason?: string | undefined
  ): void {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const existing = this.findInvoiceByIdStmt.get(id) as { status?: string } | undefined;
      if (!existing) {
        throw new TaacError(
          TAAC_ERROR_CODES.ERR_TOOL_NOT_FOUND,
          `Invoice with id '${id}' not found for discount update`,
          404
        );
      }
      if (existing.status === 'VOIDED') {
        throw new TaacError(
          TAAC_ERROR_CODES.ERR_FORBIDDEN,
          `Cannot apply or revert discount on VOIDED invoice '${id}'`,
          403
        );
      }
      const result = this.updateInvoiceDiscountStmt.run(
        discountHalalas,
        newTotalHalalas,
        newVatHalalas,
        newTlvBase64,
        reason ?? null,
        new Date().toISOString(),
        id
      );
      if (Number(result.changes) === 0) {
        throw new TaacError(
          TAAC_ERROR_CODES.ERR_FORBIDDEN,
          `Cannot apply or revert discount on VOIDED invoice '${id}'`,
          403
        );
      }
      this.db.exec('COMMIT');
    } catch (err) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // ignore rollback failure
      }
      throw err;
    }
  }

  private markInvoiceVoided(id: string, reason: string): void {
    const result = this.markInvoiceVoidedStmt.run(
      reason,
      new Date().toISOString(),
      id
    );
    if (Number(result.changes) === 0) {
      throw new TaacError(
        TAAC_ERROR_CODES.ERR_TOOL_NOT_FOUND,
        `Invoice with id '${id}' not found for voiding`,
        404
      );
    }
  }

  private recordAuditAction(record: AuditLedgerRecord): void {
    try {
      this.insertAuditStmt.run(
        record.id,
        record.action,
        record.toolId,
        record.entityId,
        record.actorRole,
        record.timestampIso,
        record.detailsJson
      );
    } catch (err: any) {
      if (err && typeof err.message === 'string' && err.message.includes('UNIQUE constraint failed')) {
        throw new TaacError(
          TAAC_ERROR_CODES.ERR_IDEMPOTENCY_CONFLICT,
          `Audit record with id '${record.id}' already exists`,
          409,
          err
        );
      }
      throw err;
    }
  }

  private queryAuditSummary(): AuditSummary {
    const invSummary = this.invoiceSummaryStmt.get() as any;
    const custCount = this.customerCountStmt.get() as any;
    const auditCount = this.auditCountStmt.get() as any;

    return {
      totalInvoices: Number(invSummary?.total_invoices ?? 0),
      grossAmountHalalas: Number(invSummary?.gross_amount_halalas ?? 0),
      totalVatHalalas: Number(invSummary?.total_vat_halalas ?? 0),
      voidedInvoices: Number(invSummary?.voided_invoices ?? 0),
      activeInvoices: Number(invSummary?.active_invoices ?? 0),
      discountedInvoices: Number(invSummary?.discounted_invoices ?? 0),
      totalCustomers: Number(custCount?.count ?? 0),
      totalAuditEntries: Number(auditCount?.count ?? 0),
      generatedAtIso: new Date().toISOString(),
    };
  }

  async computeStateHash(extra?: unknown): Promise<string> {
    const rec =
      extra !== null && typeof extra === 'object' ? (extra as Record<string, unknown>) : null;
    const invoiceId =
      typeof rec?.invoiceId === 'string' && rec.invoiceId ? rec.invoiceId : undefined;
    const customerId =
      typeof rec?.customerId === 'string' && rec.customerId ? rec.customerId : undefined;
    const id = typeof rec?.id === 'string' && rec.id ? rec.id : undefined;
    const nationalId =
      typeof rec?.nationalId === 'string' && rec.nationalId ? rec.nationalId : undefined;

    if (invoiceId || customerId || id || nationalId) {
      const scopedSnapshot = {
        scoped: true,
        invoice: invoiceId ? this.findInvoiceById(invoiceId) : null,
        customerByCustomerId: customerId ? this.findCustomerById(customerId) : null,
        customerById: id ? this.findCustomerById(id) : null,
        customerByNationalId: nationalId ? this.findCustomerByNationalId(nationalId) : null,
      };
      return crypto.createHash('sha256').update(JSON.stringify(scopedSnapshot)).digest('hex');
    }

    const customers = this.db.prepare('SELECT * FROM customers ORDER BY id ASC').all();
    const invoices = this.db.prepare('SELECT * FROM invoices ORDER BY invoice_id ASC').all();

    const snapshot = {
      customers,
      invoices,
      extra: extra ?? null,
    };

    return crypto.createHash('sha256').update(JSON.stringify(snapshot)).digest('hex');
  }

  getJournalMode(): string {
    const row = this.db.prepare('PRAGMA journal_mode;').get() as { journal_mode?: string } | undefined;
    return row?.journal_mode ?? 'unknown';
  }

  getSynchronous(): number {
    const row = this.db.prepare('PRAGMA synchronous;').get() as { synchronous?: number } | undefined;
    return Number(row?.synchronous ?? 0);
  }

  getBusyTimeout(): number {
    const row = this.db.prepare('PRAGMA busy_timeout;').get() as { timeout?: number } | undefined;
    return Number(row?.timeout ?? 0);
  }

  close(): void {
    if (!this.isClosed) {
      this.db.close();
      this.isClosed = true;
    }
  }
}
