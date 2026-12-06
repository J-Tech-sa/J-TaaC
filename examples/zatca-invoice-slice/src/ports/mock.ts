/**
 * In-Memory Mock Repository for J-TaaC ZATCA Invoice Slice
 *
 * High-performance RAM storage implementing CustomerRepoPort, InvoiceRepoPort,
 * and AuditLedgerPort using JavaScript Maps. Designed for boot-time goldenTests
 * and fast unit testing.
 */

import crypto from 'node:crypto';
import type {
  CustomerRecord,
  InvoiceRecord,
  AuditLedgerRecord,
  AuditSummary,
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

export class MockCustomerRepo implements CustomerRepoPort {
  public readonly customers = new Map<string, CustomerRecord>();
  public readonly nationalIdIndex = new Map<string, string>(); // nationalId -> customerId

  async findById(id: string): Promise<CustomerRecord | null> {
    const customer = this.customers.get(id);
    if (!customer) return null;
    return { ...customer };
  }

  async findByNationalId(nationalId: string): Promise<CustomerRecord | null> {
    const id = this.nationalIdIndex.get(nationalId);
    if (!id) return null;
    return this.findById(id);
  }

  async insert(customer: CustomerRecord): Promise<void> {
    if (this.customers.has(customer.id)) {
      throw new TaacError(
        TAAC_ERROR_CODES.ERR_IDEMPOTENCY_CONFLICT,
        `Customer with id '${customer.id}' already exists`,
        409
      );
    }
    if (this.nationalIdIndex.has(customer.nationalId)) {
      throw new TaacError(
        TAAC_ERROR_CODES.ERR_IDEMPOTENCY_CONFLICT,
        `Customer with nationalId '${customer.nationalId}' already exists`,
        409
      );
    }

    const cloned: CustomerRecord = {
      ...customer,
      status: customer.status ?? 'ACTIVE',
    };
    this.customers.set(customer.id, cloned);
    this.nationalIdIndex.set(customer.nationalId, customer.id);
  }

  async delete(id: string): Promise<void> {
    const existing = this.customers.get(id);
    if (existing) {
      this.nationalIdIndex.delete(existing.nationalId);
      this.customers.delete(id);
    }
  }

  clear(): void {
    this.customers.clear();
    this.nationalIdIndex.clear();
  }
}

export class MockInvoiceRepo implements InvoiceRepoPort {
  public readonly invoices = new Map<string, InvoiceRecord>();

  async findById(id: string): Promise<InvoiceRecord | null> {
    const inv = this.invoices.get(id);
    if (!inv) return null;
    return { ...inv };
  }

  async insert(invoice: InvoiceRecord): Promise<void> {
    if (this.invoices.has(invoice.invoiceId)) {
      throw new TaacError(
        TAAC_ERROR_CODES.ERR_IDEMPOTENCY_CONFLICT,
        `Invoice with id '${invoice.invoiceId}' already exists`,
        409
      );
    }
    this.invoices.set(invoice.invoiceId, { ...invoice });
  }

  async updateDiscount(
    id: string,
    discountHalalas: number,
    newTotalHalalas: number,
    newVatHalalas: number,
    newTlvBase64: string,
    reason?: string | undefined
  ): Promise<void> {
    const inv = this.invoices.get(id);
    if (!inv) {
      throw new TaacError(
        TAAC_ERROR_CODES.ERR_TOOL_NOT_FOUND,
        `Invoice with id '${id}' not found for discount update`,
        404
      );
    }
    if (inv.status === 'VOIDED') {
      throw new TaacError(
        TAAC_ERROR_CODES.ERR_FORBIDDEN,
        `Cannot apply or revert discount on VOIDED invoice '${id}'`,
        403
      );
    }
    inv.discountHalalas = discountHalalas;
    inv.totalWithVatHalalas = newTotalHalalas;
    inv.vatHalalas = newVatHalalas;
    inv.zatcaTlvBase64 = newTlvBase64;
    inv.status = discountHalalas === 0 ? 'ISSUED' : 'DISCOUNTED';
    if (reason !== undefined) {
      inv.discountReason = reason;
    } else {
      delete inv.discountReason;
    }
    inv.updatedAtIso = new Date().toISOString();
  }

  async markVoided(id: string, reason: string): Promise<void> {
    const inv = this.invoices.get(id);
    if (!inv) {
      throw new TaacError(
        TAAC_ERROR_CODES.ERR_TOOL_NOT_FOUND,
        `Invoice with id '${id}' not found for voiding`,
        404
      );
    }
    inv.status = 'VOIDED';
    inv.voidReason = reason;
    inv.updatedAtIso = new Date().toISOString();
  }

  clear(): void {
    this.invoices.clear();
  }
}

export class MockAuditLedger implements AuditLedgerPort {
  public readonly entries = new Map<string, AuditLedgerRecord>();

  private readonly customerRepo: MockCustomerRepo;
  private readonly invoiceRepo: MockInvoiceRepo;

  constructor(
    customerRepo: MockCustomerRepo,
    invoiceRepo: MockInvoiceRepo
  ) {
    this.customerRepo = customerRepo;
    this.invoiceRepo = invoiceRepo;
  }

  async recordAction(record: AuditLedgerRecord): Promise<void> {
    if (this.entries.has(record.id)) {
      throw new TaacError(
        TAAC_ERROR_CODES.ERR_IDEMPOTENCY_CONFLICT,
        `Audit record with id '${record.id}' already exists`,
        409
      );
    }
    this.entries.set(record.id, { ...record });
  }

  async querySummary(): Promise<AuditSummary> {
    let totalInvoices = 0;
    let grossAmountHalalas = 0;
    let totalVatHalalas = 0;
    let voidedInvoices = 0;
    let activeInvoices = 0;
    let discountedInvoices = 0;

    for (const inv of this.invoiceRepo.invoices.values()) {
      totalInvoices++;
      if (inv.status === 'VOIDED') {
        voidedInvoices++;
      } else {
        grossAmountHalalas += inv.totalWithVatHalalas;
        totalVatHalalas += inv.vatHalalas;
        if (inv.status === 'ISSUED') activeInvoices++;
        if (inv.status === 'DISCOUNTED') discountedInvoices++;
      }
    }

    return {
      totalInvoices,
      grossAmountHalalas,
      totalVatHalalas,
      voidedInvoices,
      activeInvoices,
      discountedInvoices,
      totalCustomers: this.customerRepo.customers.size,
      totalAuditEntries: this.entries.size,
      generatedAtIso: new Date().toISOString(),
    };
  }

  clear(): void {
    this.entries.clear();
  }
}

/**
 * Composite Mock Storage Container implementing SlicePorts
 */
export class MockSlicePorts implements SlicePorts {
  public readonly customerRepo: MockCustomerRepo;
  public readonly invoiceRepo: MockInvoiceRepo;
  public readonly auditLedger: MockAuditLedger;
  public readonly blobStore = createInMemoryBlobUploadPort();

  constructor() {
    this.customerRepo = new MockCustomerRepo();
    this.invoiceRepo = new MockInvoiceRepo();
    this.auditLedger = new MockAuditLedger(this.customerRepo, this.invoiceRepo);
  }

  /**
   * Resets all in-memory repository maps to empty state.
   */
  reset(): void {
    this.customerRepo.clear();
    this.invoiceRepo.clear();
    this.auditLedger.clear();
    this.blobStore.clear();
  }

  /**
   * Computes deterministic SHA-256 hash of target entity (ID-scoped) or full repository state.
   */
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
        invoice: invoiceId ? await this.invoiceRepo.findById(invoiceId) : null,
        customerByCustomerId: customerId ? await this.customerRepo.findById(customerId) : null,
        customerById: id ? await this.customerRepo.findById(id) : null,
        customerByNationalId: nationalId
          ? await this.customerRepo.findByNationalId(nationalId)
          : null,
      };
      return crypto.createHash('sha256').update(JSON.stringify(scopedSnapshot)).digest('hex');
    }

    const customersSorted = Array.from(this.customerRepo.customers.values()).sort((a, b) =>
      a.id.localeCompare(b.id)
    );
    const invoicesSorted = Array.from(this.invoiceRepo.invoices.values()).sort((a, b) =>
      a.invoiceId.localeCompare(b.invoiceId)
    );

    const snapshot = {
      customers: customersSorted,
      invoices: invoicesSorted,
      extra: extra ?? null,
    };

    return crypto.createHash('sha256').update(JSON.stringify(snapshot)).digest('hex');
  }
}

/**
 * Factory helper for clean dependency injection in tests.
 */
export function createMockPorts(): MockSlicePorts {
  return new MockSlicePorts();
}
