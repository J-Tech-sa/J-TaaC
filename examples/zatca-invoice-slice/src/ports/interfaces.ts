/**
 * J-Tech Tools-as-a-Core (J-TaaC) — ZATCA Invoice Slice
 * Port Contracts
 *
 * Defines abstract interfaces for persistence and retrieval, insulating
 * domain tools from underlying database technologies.
 */

import type { BlobUploadPort } from '@j-tech-sa/taac';
import type {
  CustomerRecord,
  InvoiceRecord,
  AuditLedgerRecord,
  AuditSummary,
} from '../types.ts';

/**
 * Customer Repository Port Contract
 */
export interface CustomerRepoPort {
  /**
   * Retrieves a customer by unique primary ID.
   * Returns null if customer does not exist.
   */
  findById(id: string): Promise<CustomerRecord | null>;

  /**
   * Retrieves a customer by 10-digit Saudi National ID or Iqama.
   * Returns null if customer does not exist.
   */
  findByNationalId(nationalId: string): Promise<CustomerRecord | null>;

  /**
   * Inserts a new customer record.
   * Throws 409 ERR_IDEMPOTENCY_CONFLICT if customer ID or national ID already exists.
   */
  insert(customer: CustomerRecord): Promise<void>;

  /**
   * Deletes a customer record by ID.
   * Executed during compensating undo of customer.register.
   */
  delete(id: string): Promise<void>;
}

/**
 * Invoice Repository Port Contract
 */
export interface InvoiceRepoPort {
  /**
   * Retrieves an invoice by unique invoice ID.
   * Returns null if invoice does not exist.
   */
  findById(id: string): Promise<InvoiceRecord | null>;

  /**
   * Inserts a new invoice record.
   * Throws 409 ERR_IDEMPOTENCY_CONFLICT if invoice ID already exists.
   */
  insert(invoice: InvoiceRecord): Promise<void>;

  /**
   * Applies a commercial discount and updates grand totals, VAT, and ZATCA TLV Base64 QR.
   * Transitions invoice status to 'DISCOUNTED'.
   * Throws 404 ERR_TOOL_NOT_FOUND if invoice does not exist.
   */
  updateDiscount(
    id: string,
    discountHalalas: number,
    newTotalHalalas: number,
    newVatHalalas: number,
    newTlvBase64: string,
    reason?: string | undefined
  ): Promise<void>;

  /**
   * Marks an invoice as voided with an official reason.
   * Transitions invoice status to 'VOIDED'.
   * Executed during compensating undo of invoice.issueZatca.
   * Throws 404 ERR_TOOL_NOT_FOUND if invoice does not exist.
   */
  markVoided(id: string, reason: string): Promise<void>;
}

/**
 * Audit Ledger Port Contract
 */
export interface AuditLedgerPort {
  /**
   * Records an immutable audit log entry.
   */
  recordAction(record: AuditLedgerRecord): Promise<void>;

  /**
   * Queries aggregated audit metrics and VAT collection statistics.
   */
  querySummary(): Promise<AuditSummary>;
}

/**
 * Aggregate Port Bundle injected into ToolContext<SlicePorts>
 */
export interface SlicePorts {
  customerRepo: CustomerRepoPort;
  invoiceRepo: InvoiceRepoPort;
  auditLedger: AuditLedgerPort;
  /**
   * Content-addressed blob storage for ZATCA Phase-2 TLV payloads (zero raw Base64 bloat)
   */
  blobStore?: BlobUploadPort | undefined;
  /**
   * Optional deterministic state snapshot hashing method
   */
  computeStateHash?: ((input?: unknown) => Promise<string>) | undefined;
}
