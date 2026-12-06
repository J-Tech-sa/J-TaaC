export type Role = 'admin' | 'team' | 'user' | 'auditor';

export interface CustomerRecord {
  customerId: string;
  fullName: string;
  nationalId: string;
  iban: string;
  email: string;
  createdAtIso: string;
}

export interface InvoiceRecord {
  invoiceId: string;
  customerId: string;
  customerNationalId: string;
  subtotalCents: number;
  discountCents: number;
  taxableAmountCents: number;
  vatCents: number; // 15%
  totalCents: number;
  qrPayloadBlob: string; // blob:sha256:<64hex>
  status: 'ISSUED' | 'DISCOUNTED' | 'VOIDED';
  version: number;
  createdAtIso: string;
  updatedAtIso: string;
}

export interface SeatBookingRecord {
  bookingId: string;
  seatNumber: string; // e.g. "A-12"
  attendeeName: string;
  email: string;
  phone: string;
  entryPassBlob: string; // blob:sha256:<64hex>
  smsSent: boolean;
  status: 'RESERVED' | 'CANCELLED';
  version: number;
  createdAtIso: string;
}

export interface TaskRecord {
  taskId: string;
  title: string;
  column: 'Backlog' | 'This Week' | 'Next Week' | 'Done';
  assignee: string;
  version: number;
  createdAtIso: string;
  updatedAtIso: string;
}
