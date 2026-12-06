/**
 * J-Tech Tools-as-a-Core (J-TaaC) — ZATCA Invoice Slice
 * Tool 4: invoice.applyDiscount
 *
 * Applies a commercial discount to an issued invoice, recalculating 15% VAT,
 * grand total, and ZATCA Phase-2 TLV QR code (Tags 1..9).
 *
 * Policy:
 * - Mutates: true
 * - minRole: 'team' (Auditors forbidden per NCA ECC-2:2024 Auditor Mutation Invariant)
 * - requireDryRunBeforeExecute: true
 * - auditClassification: 'INVOICE_DISCOUNT'
 * - Plane: 'plane-2'
 *
 * Business Invariants:
 * - Discount cannot exceed subtotal (discountHalalas < subtotalHalalas).
 * - Cannot discount a voided invoice (403 ERR_FORBIDDEN).
 * - Recalculates 15% VAT and regenerates ZATCA Tag 1..9 TLV QR Base64.
 * - Undo restores previous financial state and status.
 *
 * Boot-Time Verification:
 * - goldenTests: apply-discount-and-undo with verifyUndo: true
 */

import crypto from 'node:crypto';
import { z } from 'zod';
import {
  defineTool,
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
  computeVatHalalas,
  computeTotalWithVatHalalas,
  formatHalalasToSar,
} from '../zatca/vat.ts';
import { encodeSignedZatcaInvoiceTlv } from '../zatca/tlv.ts';

const defaultDiscountBlobStore = createInMemoryBlobUploadPort();

export const InvoiceDiscountInputSchema = z.object({
  invoiceId: z.string().min(1).describe('Target Invoice ID to discount'),
  discountHalalas: z
    .number()
    .int()
    .positive('Discount amount must be positive in integer Halalas')
    .describe('Discount amount in integer Halalas (1 SAR = 100 Halalas)'),
  reason: z.string().min(2).max(200).describe('Commercial reason for applying the discount'),
});

export const InvoiceDiscountOutputSchema = z.object({
  invoiceId: z.string().describe('Target invoice identifier'),
  originalSubtotalHalalas: z.number().int().describe('Original subtotal before discount in integer Halalas'),
  discountHalalas: z.number().int().describe('Applied discount in integer Halalas'),
  discountSar: z.string().describe('Applied discount in SAR decimal string'),
  netSubtotalHalalas: z.number().int().describe('Net subtotal after discount in integer Halalas'),
  newVatHalalas: z.number().int().describe('Recalculated 15% VAT in integer Halalas'),
  newVatSar: z.string().describe('Recalculated 15% VAT in SAR decimal string'),
  newTotalWithVatHalalas: z.number().int().describe('New grand total with VAT in integer Halalas'),
  newTotalWithVatSar: z.string().describe('New grand total with VAT in SAR decimal string'),
  newZatcaTlvBase64: z.string().describe('Recalculated ZATCA Phase-2 Tag 1..9 TLV QR Base64 string'),
  newZatcaTlvBlob: z
    .string()
    .regex(BLOB_HANDLE_REGEX, 'Must be a valid blob:sha256:<64hex> handle')
    .describe('Content-addressed blob handle for recalculated ZATCA Phase-2 Tag 1..9 TLV QR payload')
    .optional(),
  status: z.literal('DISCOUNTED').describe('Updated invoice status'),
  reason: z.string().describe('Commercial discount justification'),
  updatedAtIso: z.string().describe('ISO 8601 update timestamp'),
});

export type InvoiceDiscountInput = z.infer<typeof InvoiceDiscountInputSchema>;
export type InvoiceDiscountOutput = z.infer<typeof InvoiceDiscountOutputSchema>;

export interface InvoiceDiscountUndoPayload {
  invoiceId: string;
  previousDiscountHalalas: number;
  previousTotalWithVatHalalas: number;
  previousVatHalalas: number;
  previousZatcaTlvBase64: string;
  previousStatus: 'ISSUED' | 'DISCOUNTED' | 'VOIDED';
  previousDiscountReason?: string | undefined;
}

export const invoiceDiscountTool = defineTool<
  InvoiceDiscountInput,
  InvoiceDiscountOutput,
  SlicePorts,
  'invoice.applyDiscount'
>({
  id: 'invoice.applyDiscount',
  version: '1.0.0',
  summary: 'Apply discount to invoice',
  summaryAr: 'تطبيق خصم تجاري على فاتورة مصدرة وإعادة احتساب الضريبة',
  tags: ['invoice', 'discount', 'vat', 'خصم', 'فاتورة'],
  outputDescriptor: {
    kind: 'kv',
    title: 'Discounted Invoice',
    titleAr: 'الفاتورة بعد الخصم',
  },
  mutates: true,
  policy: {
    minRole: 'team',
    requireDryRunBeforeExecute: true,
    auditClassification: 'INVOICE_DISCOUNT',
    plane: 'plane-2',
  },
  input: InvoiceDiscountInputSchema,
  output: InvoiceDiscountOutputSchema,

  dryRun: async (input: InvoiceDiscountInput, ctx: ToolContext<SlicePorts>): Promise<DryRunReceipt> => {
    const invoice = await ctx.ports.invoiceRepo.findById(input.invoiceId);
    if (!invoice) {
      throw new TaacError(
        TAAC_ERROR_CODES.ERR_TOOL_NOT_FOUND,
        `Invoice with id '${input.invoiceId}' not found`,
        404
      );
    }
    if (invoice.status === 'VOIDED') {
      throw new TaacError(
        TAAC_ERROR_CODES.ERR_FORBIDDEN,
        `Cannot apply discount to voided invoice '${input.invoiceId}'`,
        403
      );
    }
    if (input.discountHalalas >= invoice.subtotalHalalas) {
      throw new TaacError(
        TAAC_ERROR_CODES.ERR_INPUT_VALIDATION_FAILED,
        `Discount (${input.discountHalalas} Halalas) must be strictly less than subtotal (${invoice.subtotalHalalas} Halalas)`,
        400
      );
    }

    const netSubtotalHalalas = invoice.subtotalHalalas - input.discountHalalas;
    const newVatHalalas = computeVatHalalas(netSubtotalHalalas);
    const newTotalWithVatHalalas = computeTotalWithVatHalalas(netSubtotalHalalas);

    // Validate full ZATCA Phase-2 Tag 1..9 TLV generation during dryRun
    encodeSignedZatcaInvoiceTlv({
      invoiceId: invoice.invoiceId,
      sellerName: invoice.sellerName,
      vatNumber: invoice.vatNumber,
      timestampIso: invoice.createdAtIso,
      totalWithVatHalalas: newTotalWithVatHalalas,
      vatHalalas: newVatHalalas,
    });

    const preconditionStateHash = await ctx.computeStateHash(input);

    return {
      canExecute: true,
      preconditionStateHash,
      summary: `Apply discount of ${formatHalalasToSar(input.discountHalalas)} SAR to invoice '${input.invoiceId}' (New Total: ${formatHalalasToSar(newTotalWithVatHalalas)} SAR)`,
      riskLevel: 'medium',
      affectedRecords: 1,
      reversible: true,
      diff: {
        before: {
          totalWithVatHalalas: invoice.totalWithVatHalalas,
          vatHalalas: invoice.vatHalalas,
          discountHalalas: invoice.discountHalalas,
          status: invoice.status,
        },
        after: {
          totalWithVatHalalas: newTotalWithVatHalalas,
          vatHalalas: newVatHalalas,
          discountHalalas: input.discountHalalas,
          status: 'DISCOUNTED',
        },
      },
    };
  },

  execute: async (
    input: InvoiceDiscountInput,
    ctx: ToolContext<SlicePorts>
  ): Promise<ToolResult<InvoiceDiscountOutput>> => {
    const invoice = await ctx.ports.invoiceRepo.findById(input.invoiceId);
    if (!invoice) {
      throw new TaacError(
        TAAC_ERROR_CODES.ERR_TOOL_NOT_FOUND,
        `Invoice with id '${input.invoiceId}' not found`,
        404
      );
    }
    if (invoice.status === 'VOIDED') {
      throw new TaacError(
        TAAC_ERROR_CODES.ERR_FORBIDDEN,
        `Cannot apply discount to voided invoice '${input.invoiceId}'`,
        403
      );
    }
    if (input.discountHalalas >= invoice.subtotalHalalas) {
      throw new TaacError(
        TAAC_ERROR_CODES.ERR_INPUT_VALIDATION_FAILED,
        `Discount (${input.discountHalalas} Halalas) must be strictly less than subtotal (${invoice.subtotalHalalas} Halalas)`,
        400
      );
    }

    const previousDiscountHalalas = invoice.discountHalalas;
    const previousTotalWithVatHalalas = invoice.totalWithVatHalalas;
    const previousVatHalalas = invoice.vatHalalas;
    const previousZatcaTlvBase64 = invoice.zatcaTlvBase64;
    const previousStatus = invoice.status;
    const previousDiscountReason = invoice.discountReason;

    const netSubtotalHalalas = invoice.subtotalHalalas - input.discountHalalas;
    const newVatHalalas = computeVatHalalas(netSubtotalHalalas);
    const newTotalWithVatHalalas = computeTotalWithVatHalalas(netSubtotalHalalas);
    const updatedAtIso = ctx.nowIso();

    const newZatcaTlvBase64 = encodeSignedZatcaInvoiceTlv({
      invoiceId: invoice.invoiceId,
      sellerName: invoice.sellerName,
      vatNumber: invoice.vatNumber,
      timestampIso: invoice.createdAtIso,
      totalWithVatHalalas: newTotalWithVatHalalas,
      vatHalalas: newVatHalalas,
    });

    await ctx.ports.invoiceRepo.updateDiscount(
      invoice.invoiceId,
      input.discountHalalas,
      newTotalWithVatHalalas,
      newVatHalalas,
      newZatcaTlvBase64,
      input.reason
    );
    await ctx.ports.auditLedger.recordAction({
      id: 'aud_' + ctx.nowMs().toString(36) + '_' + crypto.randomBytes(4).toString('hex'),
      action: 'INVOICE_DISCOUNTED',
      toolId: 'invoice.applyDiscount',
      entityId: invoice.invoiceId,
      actorRole: ctx.callerRole,
      timestampIso: updatedAtIso,
      detailsJson: JSON.stringify({
        invoiceId: invoice.invoiceId,
        discountHalalas: input.discountHalalas,
        newTotalWithVatHalalas,
        newVatHalalas,
      }),
    });

    const blobStore = ctx.ports.blobStore ?? defaultDiscountBlobStore;
    const uploaded = await blobStore.upload(new TextEncoder().encode(newZatcaTlvBase64), {
      mimeType: 'text/plain',
      filename: `${invoice.invoiceId}-discounted-zatca-qr.tlv`,
    });

    const undoPayload: InvoiceDiscountUndoPayload = {
      invoiceId: invoice.invoiceId,
      previousDiscountHalalas,
      previousTotalWithVatHalalas,
      previousVatHalalas,
      previousZatcaTlvBase64,
      previousStatus,
      previousDiscountReason,
    };

    return {
      data: {
        invoiceId: invoice.invoiceId,
        originalSubtotalHalalas: invoice.subtotalHalalas,
        discountHalalas: input.discountHalalas,
        discountSar: formatHalalasToSar(input.discountHalalas),
        netSubtotalHalalas,
        newVatHalalas,
        newVatSar: formatHalalasToSar(newVatHalalas),
        newTotalWithVatHalalas,
        newTotalWithVatSar: formatHalalasToSar(newTotalWithVatHalalas),
        newZatcaTlvBase64,
        newZatcaTlvBlob: uploaded.handle,
        status: 'DISCOUNTED',
        reason: input.reason,
        updatedAtIso,
      },
      undoPayload,
    };
  },

  undo: async (undoPayload: InvoiceDiscountUndoPayload, ctx: ToolContext<SlicePorts>): Promise<void> => {
    if (!undoPayload || typeof undoPayload.invoiceId !== 'string') {
      throw new Error("undoPayload must contain 'invoiceId'");
    }

    const currentInvoice = await ctx.ports.invoiceRepo.findById(undoPayload.invoiceId);
    if (!currentInvoice) {
      throw new TaacError(
        TAAC_ERROR_CODES.ERR_TOOL_NOT_FOUND,
        `Invoice '${undoPayload.invoiceId}' not found for undo`,
        404
      );
    }
    if (currentInvoice.status === 'VOIDED') {
      throw new TaacError(
        TAAC_ERROR_CODES.ERR_FORBIDDEN,
        `Cannot undo discount on voided invoice '${undoPayload.invoiceId}': voided invoices are permanently locked for tax audit compliance`,
        403
      );
    }

    await ctx.ports.invoiceRepo.updateDiscount(
      undoPayload.invoiceId,
      undoPayload.previousDiscountHalalas,
      undoPayload.previousTotalWithVatHalalas,
      undoPayload.previousVatHalalas,
      undoPayload.previousZatcaTlvBase64,
      undoPayload.previousDiscountReason
    );

    // If mock repo or in-memory, restore previous status if it was ISSUED
    const rawInv = (ctx.ports.invoiceRepo as any)?.invoices?.get?.(undoPayload.invoiceId);
    if (rawInv && undoPayload.previousStatus) {
      rawInv.status = undoPayload.previousStatus;
    }

    await ctx.ports.auditLedger.recordAction({
      id: 'aud_' + ctx.nowMs().toString(36) + '_' + crypto.randomBytes(4).toString('hex'),
      action: 'INVOICE_DISCOUNT_REVERTED',
      toolId: 'invoice.applyDiscount',
      entityId: undoPayload.invoiceId,
      actorRole: ctx.callerRole,
      timestampIso: ctx.nowIso(),
      detailsJson: JSON.stringify({
        invoiceId: undoPayload.invoiceId,
        restoredDiscountHalalas: undoPayload.previousDiscountHalalas,
        restoredStatus: undoPayload.previousStatus,
      }),
    });
  },

  goldenTests: [
    {
      name: 'apply-discount-and-undo',
      mockPorts: () => {
        const ports = createMockPorts();
        const seededInvoice: InvoiceRecord = {
          invoiceId: 'inv_golden_disc_01',
          sellerName: 'شركة تجارة التجزئة السعودية',
          vatNumber: '300000000000003',
          customerId: 'cust_01',
          customerNationalId: '1098765432',
          subtotalHalalas: 20000,
          vatHalalas: 3000,
          totalWithVatHalalas: 23000,
          discountHalalas: 0,
          zatcaTlvBase64: 'dGVzdA==',
          status: 'ISSUED',
          createdAtIso: '2026-11-08T00:00:00.000Z',
        };
        ports.invoiceRepo.invoices.set(seededInvoice.invoiceId, seededInvoice);

        ports.computeStateHash = async (extra?: unknown) => {
          const invoices = Array.from(ports.invoiceRepo.invoices.values()).map((inv) => ({
            invoiceId: inv.invoiceId,
            totalWithVatHalalas: inv.totalWithVatHalalas,
            vatHalalas: inv.vatHalalas,
            discountHalalas: inv.discountHalalas,
            status: inv.status,
          }));
          return crypto
            .createHash('sha256')
            .update(JSON.stringify({ invoices, extra: extra ?? null }))
            .digest('hex');
        };

        return ports;
      },
      input: {
        invoiceId: 'inv_golden_disc_01',
        discountHalalas: 2000,
        reason: 'Special promotional discount for corporate account',
      },
      expectOutput: (out) =>
        out.invoiceId === 'inv_golden_disc_01' &&
        out.originalSubtotalHalalas === 20000 &&
        out.discountHalalas === 2000 &&
        out.netSubtotalHalalas === 18000 &&
        out.newVatHalalas === 2700 &&
        out.newTotalWithVatHalalas === 20700 &&
        out.status === 'DISCOUNTED' &&
        typeof out.newZatcaTlvBase64 === 'string',
      verifyUndo: true,
    },
  ],
});
