/**
 * J-Tech Tools-as-a-Core (J-TaaC) — ZATCA Invoice Slice
 * Tool 3: invoice.issueZatca
 *
 * Issues an authentic Saudi ZATCA Phase-2 tax invoice with 15% VAT and Tag 1..9 TLV QR Base64.
 *
 * Policy:
 * - Mutates: true
 * - minRole: 'team' (Auditors forbidden per NCA ECC-2:2024 Auditor Mutation Invariant)
 * - requireDryRunBeforeExecute: true
 * - auditClassification: 'INVOICE_ISSUANCE'
 * - Plane: 'plane-2'
 *
 * ZATCA Phase-2 Invariants:
 * - VAT Rate: strictly 15% computed in integer Halalas using computeVatHalalas().
 * - QR code: Tag 1..9 TLV encoded via encodeZatcaPhase2Tlv() with ECDSA P-256 + SHA-256 tags.
 * - Compensating undo: marks invoice as 'VOIDED' (e-invoicing audit trail compliance).
 *
 * Boot-Time Verification:
 * - goldenTests: issue-and-undo-zatca-invoice with verifyUndo: true
 */

import crypto from 'node:crypto';
import { z } from 'zod';
import {
  defineTool,
  pii,
  TaacError,
  TAAC_ERROR_CODES,
  BLOB_HANDLE_REGEX,
  createInMemoryBlobUploadPort,
  type ToolContext,
  type DryRunReceipt,
  type ToolResult,
} from '@j-tech-sa/taac';
import type { InvoiceRecord } from '../types.ts';
import type { SlicePorts } from '../ports/interfaces.ts';
import { createMockPorts } from '../ports/mock.ts';
import {
  SAUDI_VAT_REGEX,
  computeVatHalalas,
  computeTotalWithVatHalalas,
  formatHalalasToSar,
} from '../zatca/vat.ts';
import { encodeSignedZatcaInvoiceTlv } from '../zatca/tlv.ts';
import { maskDisplayName } from '../zatca/mask.ts';

const defaultInvoiceBlobStore = createInMemoryBlobUploadPort();

export const InvoiceLineItemSchema = z.object({
  description: z.string().min(1).max(120).describe('Item description'),
  quantity: z.number().int().positive().describe('Units'),
  unitPriceHalalas: z.number().int().positive().describe('Unit price in Halalas'),
});

export type InvoiceLineItem = z.infer<typeof InvoiceLineItemSchema>;

export const InvoiceIssueInputSchema = z.object({
  invoiceId: z.string().min(1).max(64).describe('Unique invoice identifier (auto-generated if omitted)').optional(),
  sellerName: z
    .string()
    .min(2)
    .max(120)
    .refine(
      (v) => new TextEncoder().encode(v).length <= 255,
      'Seller name UTF-8 byte length must not exceed 255 bytes (ZATCA Tag 1 TLV limit)'
    )
    .describe('Registered Saudi Seller / Vendor name (Arabic, English, or bilingual)'),
  vatNumber: z
    .string()
    .regex(SAUDI_VAT_REGEX, 'VAT number must be exactly 15 digits starting and ending with 3')
    .describe('15-digit ZATCA VAT Registration Number'),
  customerId: z.string().min(1).describe('Target Customer ID to bill'),
  subtotalHalalas: z
    .number()
    .int()
    .positive('Subtotal must be a positive integer in Halalas')
    .describe('Taxable subtotal amount in integer Halalas (1 SAR = 100 Halalas)'),
  lineItems: z
    .array(InvoiceLineItemSchema)
    .max(100)
    .describe('Optional structured invoice line items')
    .optional(),
});

export const InvoiceIssueOutputSchema = z.object({
  invoiceId: z.string().describe('Issued invoice identifier'),
  sellerName: z.string().describe('Seller / Vendor legal name'),
  vatNumber: z.string().describe('15-digit ZATCA VAT registration number'),
  customerId: z.string().describe('Customer identifier'),
  customerNationalId: pii(z.string().describe('Customer National ID / Iqama'), { category: 'national_id' }),
  subtotalHalalas: z.number().int().describe('Subtotal before tax in integer Halalas'),
  subtotalSar: z.string().describe('Subtotal in SAR decimal string'),
  vatHalalas: z.number().int().describe('15% VAT in integer Halalas'),
  vatSar: z.string().describe('15% VAT in SAR decimal string'),
  totalWithVatHalalas: z.number().int().describe('Grand total with VAT in integer Halalas'),
  totalWithVatSar: z.string().describe('Grand total with VAT in SAR decimal string'),
  zatcaTlvBlob: z
    .string()
    .regex(BLOB_HANDLE_REGEX, 'Must be a valid blob:sha256:<64hex> handle')
    .describe('Content-addressed blob handle for ZATCA Phase-2 Tag 1..9 TLV QR payload (zero raw Base64 bloat)'),
  status: z.enum(['ISSUED', 'DISCOUNTED', 'VOIDED']).describe('Invoice status'),
  createdAtIso: z.string().describe('ISO 8601 issuance timestamp'),
});

export type InvoiceIssueInput = z.infer<typeof InvoiceIssueInputSchema>;
export type InvoiceIssueOutput = z.infer<typeof InvoiceIssueOutputSchema>;

function validateLineItemsSubtotal(input: InvoiceIssueInput): void {
  if (!Number.isSafeInteger(input.subtotalHalalas)) {
    throw new TaacError(
      TAAC_ERROR_CODES.ERR_INPUT_VALIDATION_FAILED,
      `subtotalHalalas must be a safe integer`,
      400
    );
  }
  if (!input.lineItems || input.lineItems.length === 0) return;
  let computedSubtotal = 0n;
  for (const item of input.lineItems) {
    if (!Number.isSafeInteger(item.quantity) || !Number.isSafeInteger(item.unitPriceHalalas)) {
      throw new TaacError(
        TAAC_ERROR_CODES.ERR_INPUT_VALIDATION_FAILED,
        `Line item quantity and unitPriceHalalas must be safe integers`,
        400
      );
    }
    computedSubtotal += BigInt(item.quantity) * BigInt(item.unitPriceHalalas);
  }
  if (computedSubtotal > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new TaacError(
      TAAC_ERROR_CODES.ERR_INPUT_VALIDATION_FAILED,
      `Invoice lineItems subtotal exceeds Number.MAX_SAFE_INTEGER`,
      400
    );
  }
  if (computedSubtotal !== BigInt(input.subtotalHalalas)) {
    throw new TaacError(
      TAAC_ERROR_CODES.ERR_INPUT_VALIDATION_FAILED,
      `Invoice lineItems subtotal (${computedSubtotal.toString()} Halalas) must equal subtotalHalalas (${input.subtotalHalalas} Halalas)`,
      400
    );
  }
}

export const invoiceIssueTool = defineTool<
  InvoiceIssueInput,
  InvoiceIssueOutput,
  SlicePorts,
  'invoice.issueZatca'
>({
  id: 'invoice.issueZatca',
  version: '1.0.0',
  summary: 'Issue ZATCA invoice with TLV QR',
  summaryAr: 'إصدار فاتورة ضريبية متوافقة مع هيئة الزكاة والضريبة والجمارك',
  tags: ['invoice', 'zatca', 'vat', 'billing', 'فاتورة', 'ضريبة'],
  outputDescriptor: {
    kind: 'kv',
    title: 'Issued Tax Invoice',
    titleAr: 'الفاتورة الضريبية المصدرة',
  },
  mutates: true,
  policy: {
    minRole: 'team',
    requireDryRunBeforeExecute: true,
    auditClassification: 'INVOICE_ISSUANCE',
    plane: 'plane-2',
  },
  input: InvoiceIssueInputSchema,
  output: InvoiceIssueOutputSchema,

  dryRun: async (input: InvoiceIssueInput, ctx: ToolContext<SlicePorts>): Promise<DryRunReceipt> => {
    validateLineItemsSubtotal(input);
    if (input.invoiceId) {
      const existingInvoice = await ctx.ports.invoiceRepo.findById(input.invoiceId);
      if (existingInvoice) {
        throw new TaacError(
          TAAC_ERROR_CODES.ERR_IDEMPOTENCY_CONFLICT,
          `Invoice with id '${input.invoiceId}' already exists`,
          409
        );
      }
    }
    const customer = await ctx.ports.customerRepo.findById(input.customerId);
    if (!customer) {
      throw new TaacError(
        TAAC_ERROR_CODES.ERR_TOOL_NOT_FOUND,
        `Customer with id '${input.customerId}' not found`,
        404
      );
    }

    const vatHalalas = computeVatHalalas(input.subtotalHalalas);
    const totalWithVatHalalas = computeTotalWithVatHalalas(input.subtotalHalalas);
    const timestampIso = ctx.nowIso();
    const invoiceId =
      input.invoiceId ?? ('inv_' + ctx.nowMs().toString(36) + '_' + crypto.randomBytes(4).toString('hex'));

    const zatcaTlvBase64 = encodeSignedZatcaInvoiceTlv({
      invoiceId,
      sellerName: input.sellerName,
      vatNumber: input.vatNumber,
      timestampIso,
      totalWithVatHalalas,
      vatHalalas,
    });

    const preconditionStateHash = await ctx.computeStateHash(input);
    const tlvHash = crypto.createHash('sha256').update(zatcaTlvBase64).digest('hex');
    const zatcaTlvBlob = `blob:sha256:${tlvHash}`;

    const previewInvoice: InvoiceIssueOutput = {
      invoiceId,
      sellerName: input.sellerName,
      vatNumber: input.vatNumber,
      customerId: input.customerId,
      customerNationalId: customer.nationalId,
      subtotalHalalas: input.subtotalHalalas,
      subtotalSar: formatHalalasToSar(input.subtotalHalalas),
      vatHalalas,
      vatSar: formatHalalasToSar(vatHalalas),
      totalWithVatHalalas,
      totalWithVatSar: formatHalalasToSar(totalWithVatHalalas),
      zatcaTlvBlob,
      status: 'ISSUED',
      createdAtIso: timestampIso,
    };

    return {
      canExecute: true,
      preconditionStateHash,
      summary: `Issue ZATCA invoice for ${input.sellerName} to customer ${maskDisplayName(customer.name)} (Total: ${formatHalalasToSar(totalWithVatHalalas)} SAR)`,
      riskLevel: 'medium',
      affectedRecords: 1,
      reversible: true,
      diff: {
        before: null,
        after: previewInvoice,
      },
    };
  },

  execute: async (
    input: InvoiceIssueInput,
    ctx: ToolContext<SlicePorts>
  ): Promise<ToolResult<InvoiceIssueOutput>> => {
    validateLineItemsSubtotal(input);
    const customer = await ctx.ports.customerRepo.findById(input.customerId);
    if (!customer) {
      throw new TaacError(
        TAAC_ERROR_CODES.ERR_TOOL_NOT_FOUND,
        `Customer with id '${input.customerId}' not found`,
        404
      );
    }

    const vatHalalas = computeVatHalalas(input.subtotalHalalas);
    const totalWithVatHalalas = computeTotalWithVatHalalas(input.subtotalHalalas);
    const timestampIso = ctx.nowIso();
    const invoiceId =
      input.invoiceId ?? ('inv_' + ctx.nowMs().toString(36) + '_' + crypto.randomBytes(4).toString('hex'));

    const zatcaTlvBase64 = encodeSignedZatcaInvoiceTlv({
      invoiceId,
      sellerName: input.sellerName,
      vatNumber: input.vatNumber,
      timestampIso,
      totalWithVatHalalas,
      vatHalalas,
    });

    const invoiceRecord: InvoiceRecord = {
      invoiceId,
      sellerName: input.sellerName,
      vatNumber: input.vatNumber,
      customerId: input.customerId,
      customerNationalId: customer.nationalId,
      subtotalHalalas: input.subtotalHalalas,
      vatHalalas,
      totalWithVatHalalas,
      discountHalalas: 0,
      zatcaTlvBase64,
      status: 'ISSUED',
      createdAtIso: timestampIso,
    };

    await ctx.ports.invoiceRepo.insert(invoiceRecord);
    await ctx.ports.auditLedger.recordAction({
      id: 'aud_' + ctx.nowMs().toString(36) + '_' + crypto.randomBytes(4).toString('hex'),
      action: 'INVOICE_ISSUED',
      toolId: 'invoice.issueZatca',
      entityId: invoiceId,
      actorRole: ctx.callerRole,
      timestampIso,
      detailsJson: JSON.stringify({
        invoiceId,
        customerId: input.customerId,
        subtotalHalalas: input.subtotalHalalas,
        vatHalalas,
        totalWithVatHalalas,
      }),
    });

    const blobStore = ctx.ports.blobStore ?? defaultInvoiceBlobStore;
    const uploaded = await blobStore.upload(new TextEncoder().encode(zatcaTlvBase64), {
      mimeType: 'text/plain',
      filename: `${invoiceId}-zatca-qr.tlv`,
    });
    const zatcaTlvBlob = uploaded.handle;

    return {
      data: {
        invoiceId,
        sellerName: input.sellerName,
        vatNumber: input.vatNumber,
        customerId: input.customerId,
        customerNationalId: customer.nationalId,
        subtotalHalalas: input.subtotalHalalas,
        subtotalSar: formatHalalasToSar(input.subtotalHalalas),
        vatHalalas,
        vatSar: formatHalalasToSar(vatHalalas),
        totalWithVatHalalas,
        totalWithVatSar: formatHalalasToSar(totalWithVatHalalas),
        zatcaTlvBlob,
        status: 'ISSUED',
        createdAtIso: timestampIso,
      },
      undoPayload: {
        invoiceId,
        reason: 'Compensating transaction: voided issued invoice',
      },
    };
  },

  undo: async (
    undoPayload: { invoiceId: string; reason?: string },
    ctx: ToolContext<SlicePorts>
  ): Promise<void> => {
    if (!undoPayload || typeof undoPayload.invoiceId !== 'string') {
      throw new Error("undoPayload must contain 'invoiceId'");
    }
    await ctx.ports.invoiceRepo.markVoided(
      undoPayload.invoiceId,
      undoPayload.reason ?? 'Compensating transaction: voided issued invoice'
    );
    await ctx.ports.auditLedger.recordAction({
      id: 'aud_' + ctx.nowMs().toString(36) + '_' + crypto.randomBytes(4).toString('hex'),
      action: 'INVOICE_VOIDED',
      toolId: 'invoice.issueZatca',
      entityId: undoPayload.invoiceId,
      actorRole: ctx.callerRole,
      timestampIso: ctx.nowIso(),
      detailsJson: JSON.stringify({
        invoiceId: undoPayload.invoiceId,
        reason: undoPayload.reason ?? 'Compensating transaction: voided issued invoice',
      }),
    });
  },

  goldenTests: [
    {
      name: 'issue-and-undo-zatca-invoice',
      mockPorts: () => {
        const ports = createMockPorts();
        ports.customerRepo.customers.set('cust_golden_01', {
          id: 'cust_golden_01',
          name: 'شركة التقنية السعودية المحدودة',
          nationalId: '1098765432',
          iban: 'SA1234567890123456789012',
          phone: '+966501234567',
          email: 'tech@example.sa',
          status: 'ACTIVE',
          createdAtIso: '2026-11-08T00:00:00.000Z',
        });
        ports.customerRepo.nationalIdIndex.set('1098765432', 'cust_golden_01');

        ports.computeStateHash = async (extra?: unknown) => {
          const activeInvoices = Array.from(ports.invoiceRepo.invoices.values())
            .filter((inv) => inv.status !== 'VOIDED')
            .sort((a, b) => a.invoiceId.localeCompare(b.invoiceId));
          const customers = Array.from(ports.customerRepo.customers.values()).sort((a, b) =>
            a.id.localeCompare(b.id)
          );
          return crypto
            .createHash('sha256')
            .update(JSON.stringify({ customers, activeInvoices, extra: extra ?? null }))
            .digest('hex');
        };

        return ports;
      },
      input: {
        invoiceId: 'inv_golden_01',
        sellerName: 'مؤسسة الحلول الرقمية',
        vatNumber: '300000000000003',
        customerId: 'cust_golden_01',
        subtotalHalalas: 10000,
      },
      expectOutput: (out) =>
        out.invoiceId === 'inv_golden_01' &&
        out.subtotalHalalas === 10000 &&
        out.vatHalalas === 1500 &&
        out.totalWithVatHalalas === 11500 &&
        out.status === 'ISSUED' &&
        typeof out.zatcaTlvBlob === 'string' &&
        BLOB_HANDLE_REGEX.test(out.zatcaTlvBlob),
      verifyUndo: true,
    },
  ],
});
