import {
  z,
  defineTool,
  pii,
  BLOB_HANDLE_REGEX,
  TaacError,
  TAAC_ERROR_CODES,
  type ToolContext,
  type DryRunReceipt,
  type ToolResult,
} from '../../shared/deps.ts';
import type { PocPorts } from './ports.ts';
import { createInMemoryPocPorts } from './ports.ts';
import type { CustomerRecord, InvoiceRecord, SeatBookingRecord, TaskRecord } from './types.ts';

/* ========================================================================= */
/* Use Case 1: Tax Billing & Customer Data Privacy (ZATCA / Tax Compliance)   */
/* ========================================================================= */

// 1. customer.register
export const CustomerRegisterInputSchema = z.object({
  customerId: z.string().min(1).max(64),
  fullName: pii(z.string().min(2).max(120), { category: 'name' }),
  nationalId: pii(
    z.string().regex(/^[12]\d{9}$/, 'National ID must be 10 digits starting with 1 or 2'),
    { category: 'national_id' }
  ),
  iban: pii(
    z.string().regex(/^SA\d{22}$/, 'Saudi IBAN must start with SA followed by 22 digits'),
    { category: 'saudi_iban' }
  ),
  email: pii(z.string().email(), { category: 'email' }),
});

export const CustomerRegisterOutputSchema = z.object({
  customerId: z.string(),
  fullName: pii(z.string(), { category: 'name' }),
  nationalId: pii(z.string(), { category: 'national_id' }),
  iban: pii(z.string(), { category: 'saudi_iban' }),
  email: pii(z.string(), { category: 'email' }),
  createdAtIso: z.string(),
});

export type CustomerRegisterInput = z.infer<typeof CustomerRegisterInputSchema>;
export type CustomerRegisterOutput = z.infer<typeof CustomerRegisterOutputSchema>;

export const customerRegisterTool = defineTool<CustomerRegisterInput, CustomerRegisterOutput, PocPorts>({
  id: 'customer.register',
  version: '1.0.0',
  summary: 'Register taxpayer customer',
  mutates: true,
  policy: {
    minRole: 'team',
    requireDryRunBeforeExecute: true,
    plane: 'plane-2',
    auditClassification: 'CUSTOMER_REGISTRATION',
  },
  input: CustomerRegisterInputSchema,
  output: CustomerRegisterOutputSchema,

  async dryRun(input: CustomerRegisterInput, ctx: ToolContext<PocPorts>): Promise<DryRunReceipt> {
    const existing = await ctx.ports.customers.findById(input.customerId);
    if (existing) {
      throw new TaacError(TAAC_ERROR_CODES.ERR_IDEMPOTENCY_CONFLICT, `Customer ${input.customerId} already exists`, 409);
    }
    const existingNid = await ctx.ports.customers.findByNationalId(input.nationalId);
    if (existingNid) {
      throw new TaacError(TAAC_ERROR_CODES.ERR_IDEMPOTENCY_CONFLICT, `National ID already registered`, 409);
    }
    const preconditionStateHash = await ctx.computeStateHash(input);
    return {
      canExecute: true,
      riskLevel: 'low',
      reversible: true,
      preconditionStateHash,
      summary: `Register customer ${input.customerId}`,
      diff: {
        before: null,
        after: { customerId: input.customerId, email: input.email },
      },
    };
  },

  async execute(input: CustomerRegisterInput, ctx: ToolContext<PocPorts>): Promise<ToolResult<CustomerRegisterOutput>> {
    const createdAtIso = ctx.nowIso();
    const record: CustomerRecord = {
      customerId: input.customerId,
      fullName: input.fullName,
      nationalId: input.nationalId,
      iban: input.iban,
      email: input.email,
      createdAtIso,
    };
    await ctx.ports.customers.insert(record);
    return {
      data: { ...record },
      undoPayload: { customerId: input.customerId },
    };
  },

  async undo(undoPayload: { customerId: string }, ctx: ToolContext<PocPorts>): Promise<void> {
    await ctx.ports.customers.delete(undoPayload.customerId);
  },

  goldenTests: [
    {
      name: 'register-and-undo-customer',
      input: {
        customerId: 'cust_001',
        fullName: 'Customer Alpha',
        nationalId: '1012345678',
        iban: 'SA1234567890123456789012',
        email: 'customer.alpha@example.sa',
      },
      mockPorts: createInMemoryPocPorts,
      verifyUndo: true,
      expectOutput: (out) => out.customerId === 'cust_001' && out.nationalId === '1012345678',
    },
  ],
});

// 2. customer.lookup
export const CustomerLookupInputSchema = z.object({
  customerId: z.string().min(1).optional(),
  nationalId: pii(z.string().regex(/^[12]\d{9}$/).optional(), { category: 'national_id' }),
}).refine(d => d.customerId !== undefined || d.nationalId !== undefined, {
  message: 'Either customerId or nationalId must be provided',
});

export const CustomerLookupOutputSchema = z.object({
  found: z.boolean(),
  customer: z.object({
    customerId: z.string(),
    fullName: pii(z.string(), { category: 'name' }),
    nationalId: pii(z.string(), { category: 'national_id' }),
    iban: pii(z.string(), { category: 'saudi_iban' }),
    email: pii(z.string(), { category: 'email' }),
    createdAtIso: z.string(),
  }).nullable(),
});

export type CustomerLookupInput = z.infer<typeof CustomerLookupInputSchema>;
export type CustomerLookupOutput = z.infer<typeof CustomerLookupOutputSchema>;

export const customerLookupTool = defineTool<CustomerLookupInput, CustomerLookupOutput, PocPorts>({
  id: 'customer.lookup',
  version: '1.0.0',
  summary: 'Look up customer record',
  mutates: false,
  policy: {
    minRole: 'auditor',
    plane: 'plane-3',
    auditClassification: 'CUSTOMER_READ',
  },
  input: CustomerLookupInputSchema,
  output: CustomerLookupOutputSchema,

  async execute(input: CustomerLookupInput, ctx: ToolContext<PocPorts>): Promise<ToolResult<CustomerLookupOutput>> {
    let rec: CustomerRecord | null = null;
    if (input.customerId) {
      rec = await ctx.ports.customers.findById(input.customerId);
    } else if (input.nationalId) {
      rec = await ctx.ports.customers.findByNationalId(input.nationalId);
    }
    if (!rec) {
      return { data: { found: false, customer: null } };
    }
    return { data: { found: true, customer: { ...rec } } };
  },

  goldenTests: [
    {
      name: 'lookup-customer',
      input: { customerId: 'cust_001' },
      mockPorts: () => {
        const ports = createInMemoryPocPorts();
        ports.customers.insert({
          customerId: 'cust_001',
          fullName: 'Customer Alpha',
          nationalId: '1012345678',
          iban: 'SA1234567890123456789012',
          email: 'customer.alpha@example.sa',
          createdAtIso: '2026-11-11T00:00:00.000Z',
        });
        return ports;
      },
      expectOutput: (out) => out.found === true && out.customer !== null,
    },
  ],
});

// 3. invoice.issue
export const InvoiceIssueInputSchema = z.object({
  invoiceId: z.string().min(1).max(64),
  customerId: z.string().min(1),
  subtotalCents: z.number().int().positive(),
});

export const InvoiceIssueOutputSchema = z.object({
  invoiceId: z.string(),
  customerId: z.string(),
  customerNationalId: pii(z.string(), { category: 'national_id' }),
  subtotalCents: z.number().int(),
  vatCents: z.number().int(),
  totalCents: z.number().int(),
  qrPayloadBlob: z.string().regex(BLOB_HANDLE_REGEX),
  status: z.enum(['ISSUED', 'DISCOUNTED', 'VOIDED']),
  createdAtIso: z.string(),
});

export type InvoiceIssueInput = z.infer<typeof InvoiceIssueInputSchema>;
export type InvoiceIssueOutput = z.infer<typeof InvoiceIssueOutputSchema>;

export const invoiceIssueTool = defineTool<InvoiceIssueInput, InvoiceIssueOutput, PocPorts>({
  id: 'invoice.issue',
  version: '1.0.0',
  summary: 'Issue tax invoice with 15% VAT',
  mutates: true,
  policy: {
    minRole: 'team',
    requireDryRunBeforeExecute: true,
    plane: 'plane-2',
    auditClassification: 'INVOICE_ISSUANCE',
  },
  input: InvoiceIssueInputSchema,
  output: InvoiceIssueOutputSchema,

  async dryRun(input: InvoiceIssueInput, ctx: ToolContext<PocPorts>): Promise<DryRunReceipt> {
    const cust = await ctx.ports.customers.findById(input.customerId);
    if (!cust) {
      throw new TaacError(TAAC_ERROR_CODES.ERR_TOOL_NOT_FOUND, `Customer ${input.customerId} not found`, 404);
    }
    const existing = await ctx.ports.invoices.findById(input.invoiceId);
    if (existing) {
      throw new TaacError(TAAC_ERROR_CODES.ERR_IDEMPOTENCY_CONFLICT, `Invoice ${input.invoiceId} already exists`, 409);
    }
    const vatCents = Math.round(input.subtotalCents * 0.15);
    const totalCents = input.subtotalCents + vatCents;
    const preconditionStateHash = await ctx.computeStateHash(input);
    return {
      canExecute: true,
      riskLevel: 'medium',
      reversible: true,
      preconditionStateHash,
      summary: `Issue invoice ${input.invoiceId} total ${totalCents} cents`,
      diff: {
        before: null,
        after: { invoiceId: input.invoiceId, totalCents, vatCents },
      },
    };
  },

  async execute(input: InvoiceIssueInput, ctx: ToolContext<PocPorts>): Promise<ToolResult<InvoiceIssueOutput>> {
    const cust = await ctx.ports.customers.findById(input.customerId);
    if (!cust) {
      throw new TaacError(TAAC_ERROR_CODES.ERR_TOOL_NOT_FOUND, `Customer ${input.customerId} not found`, 404);
    }
    const vatCents = Math.round(input.subtotalCents * 0.15);
    const totalCents = input.subtotalCents + vatCents;
    const nowIso = ctx.nowIso();
    const qrText = `TLV:SELLER=JTech|VAT=300000000000003|TOTAL=${totalCents}|VAT=${vatCents}|TIME=${nowIso}`;
    const qrPayloadBlob = await ctx.ports.blobs.store(Buffer.from(qrText, 'utf8'));

    const inv: InvoiceRecord = {
      invoiceId: input.invoiceId,
      customerId: cust.customerId,
      customerNationalId: cust.nationalId,
      subtotalCents: input.subtotalCents,
      discountCents: 0,
      taxableAmountCents: input.subtotalCents,
      vatCents,
      totalCents,
      qrPayloadBlob,
      status: 'ISSUED',
      version: 1,
      createdAtIso: nowIso,
      updatedAtIso: nowIso,
    };
    await ctx.ports.invoices.insert(inv);
    return {
      data: {
        invoiceId: inv.invoiceId,
        customerId: inv.customerId,
        customerNationalId: inv.customerNationalId,
        subtotalCents: inv.subtotalCents,
        vatCents: inv.vatCents,
        totalCents: inv.totalCents,
        qrPayloadBlob: inv.qrPayloadBlob,
        status: inv.status,
        createdAtIso: inv.createdAtIso,
      },
      undoPayload: { invoiceId: inv.invoiceId },
    };
  },

  async undo(undoPayload: { invoiceId: string }, ctx: ToolContext<PocPorts>): Promise<void> {
    await ctx.ports.invoices.delete(undoPayload.invoiceId);
  },

  goldenTests: [
    {
      name: 'issue-and-undo-invoice',
      input: {
        invoiceId: 'inv_001',
        customerId: 'cust_001',
        subtotalCents: 10000,
      },
      mockPorts: () => {
        const ports = createInMemoryPocPorts();
        ports.customers.insert({
          customerId: 'cust_001',
          fullName: 'Customer Alpha',
          nationalId: '1012345678',
          iban: 'SA1234567890123456789012',
          email: 'customer.alpha@example.sa',
          createdAtIso: '2026-11-11T00:00:00.000Z',
        });
        return ports;
      },
      verifyUndo: true,
      expectOutput: (out) => out.invoiceId === 'inv_001' && out.vatCents === 1500 && out.totalCents === 11500,
    },
  ],
});

// 4. invoice.applyDiscount
export const InvoiceDiscountInputSchema = z.object({
  invoiceId: z.string().min(1),
  discountCents: z.number().int().positive(),
  expectedVersion: z.number().int().optional(),
});

export const InvoiceDiscountOutputSchema = z.object({
  invoiceId: z.string(),
  subtotalCents: z.number().int(),
  discountCents: z.number().int(),
  taxableAmountCents: z.number().int(),
  vatCents: z.number().int(),
  totalCents: z.number().int(),
  status: z.literal('DISCOUNTED'),
  version: z.number().int(),
});

export type InvoiceDiscountInput = z.infer<typeof InvoiceDiscountInputSchema>;
export type InvoiceDiscountOutput = z.infer<typeof InvoiceDiscountOutputSchema>;

export const invoiceDiscountTool = defineTool<InvoiceDiscountInput, InvoiceDiscountOutput, PocPorts>({
  id: 'invoice.applyDiscount',
  version: '1.0.0',
  summary: 'Apply discount to invoice',
  mutates: true,
  policy: {
    minRole: 'team',
    requireDryRunBeforeExecute: true,
    plane: 'plane-2',
    auditClassification: 'INVOICE_DISCOUNT',
  },
  input: InvoiceDiscountInputSchema,
  output: InvoiceDiscountOutputSchema,

  async dryRun(input: InvoiceDiscountInput, ctx: ToolContext<PocPorts>): Promise<DryRunReceipt> {
    const inv = await ctx.ports.invoices.findById(input.invoiceId);
    if (!inv) {
      throw new TaacError(TAAC_ERROR_CODES.ERR_TOOL_NOT_FOUND, `Invoice ${input.invoiceId} not found`, 404);
    }
    if (inv.status === 'VOIDED') {
      throw new TaacError(TAAC_ERROR_CODES.ERR_FORBIDDEN, `Cannot discount voided invoice`, 403);
    }
    if (input.discountCents >= inv.subtotalCents) {
      throw new TaacError(TAAC_ERROR_CODES.ERR_INPUT_VALIDATION_FAILED, `Discount cannot exceed subtotal`, 400);
    }
    const preconditionStateHash = await ctx.computeStateHash(input);
    const net = inv.subtotalCents - input.discountCents;
    const vat = Math.round(net * 0.15);
    const total = net + vat;

    return {
      canExecute: true,
      riskLevel: 'medium',
      reversible: true,
      preconditionStateHash,
      summary: `Apply discount of ${input.discountCents} to invoice ${input.invoiceId}`,
      diff: {
        before: { totalCents: inv.totalCents, discountCents: inv.discountCents, version: inv.version },
        after: { totalCents: total, discountCents: input.discountCents, version: inv.version + 1 },
      },
    };
  },

  async execute(input: InvoiceDiscountInput, ctx: ToolContext<PocPorts>): Promise<ToolResult<InvoiceDiscountOutput>> {
    const inv = await ctx.ports.invoices.findById(input.invoiceId);
    if (!inv) {
      throw new TaacError(TAAC_ERROR_CODES.ERR_TOOL_NOT_FOUND, `Invoice ${input.invoiceId} not found`, 404);
    }
    if (inv.status === 'VOIDED') {
      throw new TaacError(TAAC_ERROR_CODES.ERR_FORBIDDEN, `Cannot discount voided invoice`, 403);
    }
    if (input.discountCents >= inv.subtotalCents) {
      throw new TaacError(TAAC_ERROR_CODES.ERR_INPUT_VALIDATION_FAILED, `Discount cannot exceed subtotal`, 400);
    }
    if (input.expectedVersion !== undefined && inv.version !== input.expectedVersion) {
      throw new TaacError(
        TAAC_ERROR_CODES.ERR_DRYRUN_STATE_DRIFT,
        `Concurrent modification detected on invoice ${input.invoiceId}: expected version ${input.expectedVersion}, got ${inv.version}`,
        409
      );
    }

    const previousSnapshot = { ...inv };
    const net = inv.subtotalCents - input.discountCents;
    const vat = Math.round(net * 0.15);
    const total = net + vat;

    inv.discountCents = input.discountCents;
    inv.taxableAmountCents = net;
    inv.vatCents = vat;
    inv.totalCents = total;
    inv.status = 'DISCOUNTED';
    inv.version += 1;
    inv.updatedAtIso = ctx.nowIso();

    await ctx.ports.invoices.update(inv);

    return {
      data: {
        invoiceId: inv.invoiceId,
        subtotalCents: inv.subtotalCents,
        discountCents: inv.discountCents,
        taxableAmountCents: inv.taxableAmountCents,
        vatCents: inv.vatCents,
        totalCents: inv.totalCents,
        status: 'DISCOUNTED',
        version: inv.version,
      },
      undoPayload: { previousSnapshot },
    };
  },

  async undo(undoPayload: { previousSnapshot: InvoiceRecord }, ctx: ToolContext<PocPorts>): Promise<void> {
    await ctx.ports.invoices.update(undoPayload.previousSnapshot);
  },

  goldenTests: [
    {
      name: 'apply-discount-and-undo',
      input: {
        invoiceId: 'inv_001',
        discountCents: 2000,
      },
      mockPorts: () => {
        const ports = createInMemoryPocPorts();
        ports.invoices.insert({
          invoiceId: 'inv_001',
          customerId: 'cust_001',
          customerNationalId: '1012345678',
          subtotalCents: 10000,
          discountCents: 0,
          taxableAmountCents: 10000,
          vatCents: 1500,
          totalCents: 11500,
          qrPayloadBlob: 'blob:sha256:0000000000000000000000000000000000000000000000000000000000000000',
          status: 'ISSUED',
          version: 1,
          createdAtIso: '2026-11-11T00:00:00.000Z',
          updatedAtIso: '2026-11-11T00:00:00.000Z',
        });
        return ports;
      },
      verifyUndo: true,
      expectOutput: (out) => out.invoiceId === 'inv_001' && out.discountCents === 2000 && out.totalCents === 9200,
    },
  ],
});

/* ========================================================================= */
/* Use Case 2: Consumer Seat Booking & Instant Mistake Undo                  */
/* ========================================================================= */

// 5. seat.reserve
export const SeatReserveInputSchema = z.object({
  bookingId: z.string().min(1).max(64),
  seatNumber: z.string().regex(/^[A-Z]-\d{2}$/, 'Seat must follow format A-12'),
  attendeeName: pii(z.string().min(2).max(100), { category: 'name' }),
  email: pii(z.string().email(), { category: 'email' }),
  phone: pii(z.string().regex(/^\+?\d{10,15}$/, 'Phone number format invalid'), { category: 'phone' }),
});

export const SeatReserveOutputSchema = z.object({
  bookingId: z.string(),
  seatNumber: z.string(),
  attendeeName: pii(z.string(), { category: 'name' }),
  email: pii(z.string(), { category: 'email' }),
  phone: pii(z.string(), { category: 'phone' }),
  entryPassBlob: z.string().regex(BLOB_HANDLE_REGEX),
  status: z.literal('RESERVED'),
});

export type SeatReserveInput = z.infer<typeof SeatReserveInputSchema>;
export type SeatReserveOutput = z.infer<typeof SeatReserveOutputSchema>;

export const seatReserveTool = defineTool<SeatReserveInput, SeatReserveOutput, PocPorts>({
  id: 'seat.reserve',
  version: '1.0.0',
  summary: 'Reserve seat for event attendee',
  mutates: true,
  policy: {
    minRole: 'user',
    requireDryRunBeforeExecute: true,
    plane: 'plane-2',
    auditClassification: 'SEAT_RESERVATION',
  },
  input: SeatReserveInputSchema,
  output: SeatReserveOutputSchema,

  async dryRun(input: SeatReserveInput, ctx: ToolContext<PocPorts>): Promise<DryRunReceipt> {
    const existingSeat = await ctx.ports.seats.findBySeat(input.seatNumber);
    if (existingSeat) {
      throw new TaacError(
        TAAC_ERROR_CODES.ERR_DRYRUN_STATE_DRIFT,
        `Seat ${input.seatNumber} is already reserved by another attendee`,
        409
      );
    }
    const existingBooking = await ctx.ports.seats.findById(input.bookingId);
    if (existingBooking) {
      throw new TaacError(TAAC_ERROR_CODES.ERR_IDEMPOTENCY_CONFLICT, `Booking ${input.bookingId} already exists`, 409);
    }
    const preconditionStateHash = await ctx.computeStateHash(input);

    return {
      canExecute: true,
      riskLevel: 'low',
      reversible: true,
      preconditionStateHash,
      summary: `Reserve seat ${input.seatNumber} for ${input.attendeeName}`,
      diff: {
        before: null,
        after: { bookingId: input.bookingId, seatNumber: input.seatNumber },
      },
    };
  },

  async execute(input: SeatReserveInput, ctx: ToolContext<PocPorts>): Promise<ToolResult<SeatReserveOutput>> {
    const existingSeat = await ctx.ports.seats.findBySeat(input.seatNumber);
    if (existingSeat) {
      throw new TaacError(
        TAAC_ERROR_CODES.ERR_DRYRUN_STATE_DRIFT,
        `Seat ${input.seatNumber} is already reserved by another attendee`,
        409
      );
    }
    const nowIso = ctx.nowIso();
    const entryPassBlob = await ctx.ports.blobs.store(`PASS:${input.bookingId}:${input.seatNumber}:${nowIso}`);
    const record: SeatBookingRecord = {
      bookingId: input.bookingId,
      seatNumber: input.seatNumber,
      attendeeName: input.attendeeName,
      email: input.email,
      phone: input.phone,
      entryPassBlob,
      smsSent: false,
      status: 'RESERVED',
      version: 1,
      createdAtIso: nowIso,
    };
    await ctx.ports.seats.insert(record);

    return {
      data: {
        bookingId: record.bookingId,
        seatNumber: record.seatNumber,
        attendeeName: record.attendeeName,
        email: record.email,
        phone: record.phone,
        entryPassBlob: record.entryPassBlob,
        status: 'RESERVED',
      },
      undoPayload: { bookingId: record.bookingId },
    };
  },

  async undo(undoPayload: { bookingId: string }, ctx: ToolContext<PocPorts>): Promise<void> {
    await ctx.ports.seats.delete(undoPayload.bookingId);
  },

  goldenTests: [
    {
      name: 'reserve-and-undo-seat',
      input: {
        bookingId: 'bk_001',
        seatNumber: 'A-12',
        attendeeName: 'Attendee Two',
        email: 'attendee.two@example.com',
        phone: '+966501234567',
      },
      mockPorts: createInMemoryPocPorts,
      verifyUndo: true,
      expectOutput: (out) => out.bookingId === 'bk_001' && out.seatNumber === 'A-12',
    },
  ],
});

// 6. booking.sendConfirmationSms (Irreversible!)
export const BookingSendConfirmationSmsInputSchema = z.object({
  bookingId: z.string().min(1),
  phone: pii(z.string().regex(/^\+?\d{10,15}$/), { category: 'phone' }),
  messageBody: z.string().min(5).max(160),
});

export const BookingSendConfirmationSmsOutputSchema = z.object({
  bookingId: z.string(),
  phone: pii(z.string(), { category: 'phone' }),
  messageId: z.string(),
  dispatched: z.literal(true),
  timestampIso: z.string(),
});

export type BookingSendConfirmationSmsInput = z.infer<typeof BookingSendConfirmationSmsInputSchema>;
export type BookingSendConfirmationSmsOutput = z.infer<typeof BookingSendConfirmationSmsOutputSchema>;

export const bookingSendConfirmationSmsTool = defineTool<
  BookingSendConfirmationSmsInput,
  BookingSendConfirmationSmsOutput,
  PocPorts
>({
  id: 'booking.sendConfirmationSms',
  version: '1.0.0',
  summary: 'Send SMS pass',
  mutates: true,
  policy: {
    minRole: 'team',
    requireDryRunBeforeExecute: true,
    plane: 'plane-2',
    irreversibleReason: 'External carrier SMS cannot be unsent once dispatched',
    auditClassification: 'SMS_DISPATCH',
  },
  input: BookingSendConfirmationSmsInputSchema,
  output: BookingSendConfirmationSmsOutputSchema,

  async dryRun(input: BookingSendConfirmationSmsInput, ctx: ToolContext<PocPorts>): Promise<DryRunReceipt> {
    const booking = await ctx.ports.seats.findById(input.bookingId);
    if (!booking) {
      throw new TaacError(TAAC_ERROR_CODES.ERR_TOOL_NOT_FOUND, `Booking ${input.bookingId} not found`, 404);
    }
    const preconditionStateHash = await ctx.computeStateHash(input);

    return {
      canExecute: true,
      riskLevel: 'high',
      reversible: false,
      preconditionStateHash,
      summary: `Send carrier SMS for booking ${input.bookingId}`,
      diff: {
        before: { smsSent: booking.smsSent },
        after: { smsSent: true },
      },
    };
  },

  async execute(
    input: BookingSendConfirmationSmsInput,
    ctx: ToolContext<PocPorts>
  ): Promise<ToolResult<BookingSendConfirmationSmsOutput>> {
    // Supervisor gate for irreversible action
    if (!ctx.irreversibleConfirmed) {
      throw new TaacError(
        TAAC_ERROR_CODES.ERR_FORBIDDEN,
        `Operation is irreversible: External carrier SMS cannot be unsent once dispatched. Confirmation required.`,
        403
      );
    }
    const booking = await ctx.ports.seats.findById(input.bookingId);
    if (!booking) {
      throw new TaacError(TAAC_ERROR_CODES.ERR_TOOL_NOT_FOUND, `Booking ${input.bookingId} not found`, 404);
    }
    const { messageId } = await ctx.ports.sms.send(input.phone as string, input.messageBody);
    booking.smsSent = true;
    await ctx.ports.seats.update(booking);

    return {
      data: {
        bookingId: booking.bookingId,
        phone: input.phone,
        messageId,
        dispatched: true,
        timestampIso: ctx.nowIso(),
      },
    };
  },

  goldenTests: [
    {
      name: 'send-sms-with-confirmation',
      input: {
        bookingId: 'bk_001',
        phone: '+966501234567',
        messageBody: 'Your seat A-12 is confirmed!',
      },
      mockPorts: () => {
        const ports = createInMemoryPocPorts();
        ports.seats.insert({
          bookingId: 'bk_001',
          seatNumber: 'A-12',
          attendeeName: 'Attendee Two',
          email: 'attendee.two@example.com',
          phone: '+966501234567',
          entryPassBlob: 'blob:sha256:0000000000000000000000000000000000000000000000000000000000000000',
          smsSent: false,
          status: 'RESERVED',
          version: 1,
          createdAtIso: '2026-11-11T00:00:00.000Z',
        });
        return ports;
      },
      expectOutput: (out) => out.bookingId === 'bk_001' && out.dispatched === true,
    },
  ],
});

/* ========================================================================= */
/* Use Case 3: Team Task Board Bulk Move & Read-Only Guest Safety            */
/* ========================================================================= */

// 7. task.create
export const TaskCreateInputSchema = z.object({
  taskId: z.string().min(1).max(64),
  title: z.string().min(2).max(120),
  column: z.enum(['Backlog', 'This Week', 'Next Week', 'Done']).default('Backlog'),
  assignee: z.string().min(1).default('unassigned'),
});

export const TaskCreateOutputSchema = z.object({
  taskId: z.string(),
  title: z.string(),
  column: z.enum(['Backlog', 'This Week', 'Next Week', 'Done']),
  assignee: z.string(),
  createdAtIso: z.string(),
});

export type TaskCreateInput = z.infer<typeof TaskCreateInputSchema>;
export type TaskCreateOutput = z.infer<typeof TaskCreateOutputSchema>;

export const taskCreateTool = defineTool<TaskCreateInput, TaskCreateOutput, PocPorts>({
  id: 'task.create',
  version: '1.0.0',
  summary: 'Create task on sprint board',
  mutates: true,
  policy: {
    minRole: 'user',
    requireDryRunBeforeExecute: true,
    plane: 'plane-3',
    auditClassification: 'TASK_CREATION',
  },
  input: TaskCreateInputSchema,
  output: TaskCreateOutputSchema,

  async dryRun(input: TaskCreateInput, ctx: ToolContext<PocPorts>): Promise<DryRunReceipt> {
    const existing = await ctx.ports.tasks.findById(input.taskId);
    if (existing) {
      throw new TaacError(TAAC_ERROR_CODES.ERR_IDEMPOTENCY_CONFLICT, `Task ${input.taskId} already exists`, 409);
    }
    const preconditionStateHash = await ctx.computeStateHash(input);
    return {
      canExecute: true,
      riskLevel: 'low',
      reversible: true,
      preconditionStateHash,
      summary: `Create task ${input.taskId} in ${input.column}`,
      diff: {
        before: null,
        after: { taskId: input.taskId, title: input.title, column: input.column },
      },
    };
  },

  async execute(input: TaskCreateInput, ctx: ToolContext<PocPorts>): Promise<ToolResult<TaskCreateOutput>> {
    const nowIso = ctx.nowIso();
    const task: TaskRecord = {
      taskId: input.taskId,
      title: input.title,
      column: input.column,
      assignee: input.assignee,
      version: 1,
      createdAtIso: nowIso,
      updatedAtIso: nowIso,
    };
    await ctx.ports.tasks.insert(task);

    return {
      data: {
        taskId: task.taskId,
        title: task.title,
        column: task.column,
        assignee: task.assignee,
        createdAtIso: task.createdAtIso,
      },
      undoPayload: { taskId: task.taskId },
    };
  },

  async undo(undoPayload: { taskId: string }, ctx: ToolContext<PocPorts>): Promise<void> {
    await ctx.ports.tasks.delete(undoPayload.taskId);
  },

  goldenTests: [
    {
      name: 'create-and-undo-task',
      input: {
        taskId: 'task_001',
        title: 'Draft architecture roadmap',
        column: 'This Week',
        assignee: 'Manager One',
      },
      mockPorts: createInMemoryPocPorts,
      verifyUndo: true,
      expectOutput: (out) => out.taskId === 'task_001' && out.column === 'This Week',
    },
  ],
});

// 8. task.bulkMove
export const TaskBulkMoveInputSchema = z.object({
  taskIds: z.array(z.string().min(1)).min(1).max(50),
  fromColumn: z.enum(['Backlog', 'This Week', 'Next Week', 'Done']),
  toColumn: z.enum(['Backlog', 'This Week', 'Next Week', 'Done']),
});

export const TaskBulkMoveOutputSchema = z.object({
  movedCount: z.number().int(),
  fromColumn: z.enum(['Backlog', 'This Week', 'Next Week', 'Done']),
  toColumn: z.enum(['Backlog', 'This Week', 'Next Week', 'Done']),
  movedTaskIds: z.array(z.string()),
});

export type TaskBulkMoveInput = z.infer<typeof TaskBulkMoveInputSchema>;
export type TaskBulkMoveOutput = z.infer<typeof TaskBulkMoveOutputSchema>;

export const taskBulkMoveTool = defineTool<TaskBulkMoveInput, TaskBulkMoveOutput, PocPorts>({
  id: 'task.bulkMove',
  version: '1.0.0',
  summary: 'Bulk move sprint tasks',
  mutates: true,
  policy: {
    minRole: 'team',
    requireDryRunBeforeExecute: true,
    plane: 'plane-2',
    auditClassification: 'TASK_BULK_MOVE',
  },
  input: TaskBulkMoveInputSchema,
  output: TaskBulkMoveOutputSchema,

  async dryRun(input: TaskBulkMoveInput, ctx: ToolContext<PocPorts>): Promise<DryRunReceipt> {
    const tasks: TaskRecord[] = [];
    for (const id of input.taskIds) {
      const t = await ctx.ports.tasks.findById(id);
      if (!t) {
        throw new TaacError(TAAC_ERROR_CODES.ERR_TOOL_NOT_FOUND, `Task ${id} not found`, 404);
      }
      if (t.column !== input.fromColumn) {
        throw new TaacError(
          TAAC_ERROR_CODES.ERR_DRYRUN_STATE_DRIFT,
          `Task ${id} is in column '${t.column}', expected '${input.fromColumn}'`,
          409
        );
      }
      tasks.push(t);
    }
    const preconditionStateHash = await ctx.computeStateHash(input);

    return {
      canExecute: true,
      riskLevel: 'medium',
      reversible: true,
      preconditionStateHash,
      summary: `Move ${input.taskIds.length} tasks from ${input.fromColumn} to ${input.toColumn}`,
      diff: {
        before: { column: input.fromColumn, taskIds: input.taskIds },
        after: { column: input.toColumn, taskIds: input.taskIds },
      },
    };
  },

  async execute(input: TaskBulkMoveInput, ctx: ToolContext<PocPorts>): Promise<ToolResult<TaskBulkMoveOutput>> {
    const previousSnapshots: TaskRecord[] = [];
    for (const id of input.taskIds) {
      const t = await ctx.ports.tasks.findById(id);
      if (!t) {
        throw new TaacError(TAAC_ERROR_CODES.ERR_TOOL_NOT_FOUND, `Task ${id} not found`, 404);
      }
      if (t.column !== input.fromColumn) {
        throw new TaacError(
          TAAC_ERROR_CODES.ERR_DRYRUN_STATE_DRIFT,
          `Task ${id} is in column '${t.column}', expected '${input.fromColumn}'`,
          409
        );
      }
      previousSnapshots.push({ ...t });
    }

    const nowIso = ctx.nowIso();
    for (const prev of previousSnapshots) {
      const updated: TaskRecord = {
        ...prev,
        column: input.toColumn,
        version: prev.version + 1,
        updatedAtIso: nowIso,
      };
      await ctx.ports.tasks.update(updated);
    }

    return {
      data: {
        movedCount: input.taskIds.length,
        fromColumn: input.fromColumn,
        toColumn: input.toColumn,
        movedTaskIds: input.taskIds,
      },
      undoPayload: { previousSnapshots },
    };
  },

  async undo(undoPayload: { previousSnapshots: TaskRecord[] }, ctx: ToolContext<PocPorts>): Promise<void> {
    for (const snap of undoPayload.previousSnapshots) {
      await ctx.ports.tasks.update(snap);
    }
  },

  goldenTests: [
    {
      name: 'bulk-move-and-undo-10-tasks',
      input: {
        taskIds: ['t1', 't2', 't3', 't4', 't5', 't6', 't7', 't8', 't9', 't10'],
        fromColumn: 'This Week',
        toColumn: 'Next Week',
      },
      mockPorts: () => {
        const ports = createInMemoryPocPorts();
        for (let i = 1; i <= 10; i++) {
          ports.tasks.insert({
            taskId: `t${i}`,
            title: `Task item ${i}`,
            column: 'This Week',
            assignee: 'DevTeam',
            version: 1,
            createdAtIso: '2026-11-11T00:00:00.000Z',
            updatedAtIso: '2026-11-11T00:00:00.000Z',
          });
        }
        return ports;
      },
      verifyUndo: true,
      expectOutput: (out) => out.movedCount === 10 && out.toColumn === 'Next Week',
    },
  ],
});

// 9. board.summary
export const BoardSummaryInputSchema = z.object({
  filterAssignee: z.string().optional(),
});

export const BoardSummaryOutputSchema = z.object({
  totalTasks: z.number().int(),
  columns: z.object({
    backlog: z.number().int(),
    thisWeek: z.number().int(),
    nextWeek: z.number().int(),
    done: z.number().int(),
  }),
});

export type BoardSummaryInput = z.infer<typeof BoardSummaryInputSchema>;
export type BoardSummaryOutput = z.infer<typeof BoardSummaryOutputSchema>;

export const boardSummaryTool = defineTool<BoardSummaryInput, BoardSummaryOutput, PocPorts>({
  id: 'board.summary',
  version: '1.0.0',
  summary: 'Summarize board column counts',
  mutates: false,
  policy: {
    minRole: 'auditor',
    plane: 'plane-3',
    auditClassification: 'BOARD_READ',
  },
  input: BoardSummaryInputSchema,
  output: BoardSummaryOutputSchema,

  async execute(input: BoardSummaryInput, ctx: ToolContext<PocPorts>): Promise<ToolResult<BoardSummaryOutput>> {
    const all = await ctx.ports.tasks.listAll();
    const filtered = input.filterAssignee ? all.filter(t => t.assignee === input.filterAssignee) : all;

    const counts = {
      backlog: 0,
      thisWeek: 0,
      nextWeek: 0,
      done: 0,
    };

    for (const t of filtered) {
      if (t.column === 'Backlog') counts.backlog++;
      else if (t.column === 'This Week') counts.thisWeek++;
      else if (t.column === 'Next Week') counts.nextWeek++;
      else if (t.column === 'Done') counts.done++;
    }

    return {
      data: {
        totalTasks: filtered.length,
        columns: counts,
      },
    };
  },

  goldenTests: [
    {
      name: 'summarize-board',
      input: {},
      mockPorts: () => {
        const ports = createInMemoryPocPorts();
        ports.tasks.insert({
          taskId: 't1',
          title: 'T1',
          column: 'This Week',
          assignee: 'Alice',
          version: 1,
          createdAtIso: '2026-11-11T00:00:00.000Z',
          updatedAtIso: '2026-11-11T00:00:00.000Z',
        });
        ports.tasks.insert({
          taskId: 't2',
          title: 'T2',
          column: 'Done',
          assignee: 'Bob',
          version: 1,
          createdAtIso: '2026-11-11T00:00:00.000Z',
          updatedAtIso: '2026-11-11T00:00:00.000Z',
        });
        return ports;
      },
      expectOutput: (out) => out.totalTasks === 2 && out.columns.thisWeek === 1 && out.columns.done === 1,
    },
  ],
});
