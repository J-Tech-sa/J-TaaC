/**
 * J-Tech Tools-as-a-Core (J-TaaC) — ZATCA Invoice Slice
 * Domain Types and Data Contracts
 *
 * Implements domain records for Saudi e-invoicing, customer registry,
 * audit ledger entries, and port contract aggregates.
 *
 * Financial amounts are strictly represented as integer Halalas (1 SAR = 100 Halalas).
 */

export type Role = 'admin' | 'team' | 'user' | 'auditor';

export type CustomerStatus = 'ACTIVE' | 'DELETED';

export type InvoiceStatus = 'ISSUED' | 'DISCOUNTED' | 'VOIDED';

/**
 * Customer entity representing a registered Saudi individual or commercial client.
 * Fields marked with @pii are subject to Saudi PDPL Article 29 masking.
 */
export interface CustomerRecord {
  /** Unique customer identifier (e.g. 'cust_01j7...') */
  id: string;
  /** Legal business name or individual full name */
  name: string;
  /** 10-digit Saudi National ID or Iqama (@pii) */
  nationalId: string;
  /** 24-character Saudi International Bank Account Number (@pii) */
  iban: string;
  /** E.164 formatted contact telephone (@pii) */
  phone: string;
  /** Contact email address (@pii) */
  email: string;
  /** Lifecycle status of customer registration */
  status: CustomerStatus;
  /** ISO 8601 UTC creation timestamp */
  createdAtIso: string;
  /** Optional ISO 8601 UTC update timestamp */
  updatedAtIso?: string | undefined;
}

/**
 * Invoice entity representing an authentic Saudi ZATCA Phase-2 tax invoice.
 */
export interface InvoiceRecord {
  /** Unique invoice identifier (e.g. 'inv_01j7...') */
  invoiceId: string;
  /** Registered Saudi Seller / Vendor name */
  sellerName: string;
  /** 15-digit ZATCA VAT Registration Number (/^3[0-9]{13}3$/) */
  vatNumber: string;
  /** Foreign key referencing CustomerRecord.id */
  customerId: string;
  /** Customer National ID / Iqama (@pii) */
  customerNationalId: string;
  /** Taxable subtotal in integer Halalas */
  subtotalHalalas: number;
  /** 15% VAT in integer Halalas */
  vatHalalas: number;
  /** Grand total with VAT in integer Halalas (subtotal + vat) */
  totalWithVatHalalas: number;
  /** Discount applied in integer Halalas (default 0) */
  discountHalalas: number;
  /** Commercial reason for discount if applied */
  discountReason?: string | undefined;
  /** Authentic ZATCA Phase-2 QR Tag 1..9 TLV Base64 encoded string */
  zatcaTlvBase64: string;
  /** Current invoice lifecycle status */
  status: InvoiceStatus;
  /** Reason recorded when invoice is voided / credit-note reversed */
  voidReason?: string | undefined;
  /** ISO 8601 UTC issuance timestamp */
  createdAtIso: string;
  /** Optional ISO 8601 UTC update timestamp */
  updatedAtIso?: string | undefined;
}

/**
 * Immutable audit ledger record documenting regulatory actions and mutations.
 */
export interface AuditLedgerRecord {
  /** Unique audit record identifier (e.g. 'audit_01j7...') */
  id: string;
  /** Canonical action name (e.g. 'customer.register', 'invoice.issueZatca') */
  action: string;
  /** J-TaaC tool ID responsible for action */
  toolId: string;
  /** Target entity identifier (customer ID or invoice ID) */
  entityId: string;
  /** Security role of actor initiating the action */
  actorRole: string;
  /** ISO 8601 UTC execution timestamp */
  timestampIso: string;
  /** Serialized JSON payload containing action metadata, diffs, and context */
  detailsJson: string;
}

/**
 * Aggregated audit and accounting summary metrics.
 */
export interface AuditSummary {
  /** Total number of invoices ever issued */
  totalInvoices: number;
  /** Gross revenue amount in integer Halalas for non-voided invoices */
  grossAmountHalalas: number;
  /** Total VAT collected in integer Halalas for non-voided invoices */
  totalVatHalalas: number;
  /** Count of voided invoices (credit note reversals) */
  voidedInvoices: number;
  /** Count of active unmodified issued invoices */
  activeInvoices: number;
  /** Count of discounted invoices */
  discountedInvoices: number;
  /** Total active registered customers */
  totalCustomers: number;
  /** Total audit entries in ledger */
  totalAuditEntries: number;
  /** ISO 8601 UTC timestamp when summary was generated */
  generatedAtIso: string;
}

/**
 * Input for ZATCA Phase-2 TLV generation.
 */
export interface ZatcaTlvInput {
  sellerName: string;
  vatNumber: string;
  timestampIso: string;
  totalWithVatHalalas: number | string;
  vatHalalas: number | string;
  invoiceHash?: string | Uint8Array | undefined;
  digitalSignature?: string | Uint8Array | undefined;
  publicKey?: string | Uint8Array | undefined;
  cryptographicStampId?: string | Uint8Array | undefined;
}

// Re-export port interfaces
export type {
  CustomerRepoPort,
  InvoiceRepoPort,
  AuditLedgerPort,
  SlicePorts,
} from './ports/interfaces.ts';
