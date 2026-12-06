/**
 * J-Tech Tools-as-a-Core (J-TaaC) — ZATCA Invoice Slice
 * Tool 5: ledger.exportAuditSummary
 *
 * Exports aggregate accounting and regulatory audit summary across all issued,
 * discounted, and voided invoices.
 *
 * Policy:
 * - Mutates: false (Read-only)
 * - minRole: 'auditor' (NCA ECC-2:2024 Auditor allowed!)
 * - auditClassification: 'REGULATORY_AUDIT'
 * - Plane: 'plane-3'
 *
 * Regulatory & Audit Invariants:
 * - Aggregates gross revenues and VAT collected exclusively for non-voided invoices.
 * - Counts voided invoices (compensating credit notes).
 * - Formats all Halalas amounts to authentic 2-decimal SAR strings.
 *
 * Boot-Time Verification:
 * - goldenTests: export-ledger-audit-summary
 */

import { z } from 'zod';
import {
  defineTool,
  type ToolContext,
  type ToolResult,
} from '@j-tech-sa/taac';
import type { SlicePorts } from '../ports/interfaces.ts';
import { createMockPorts } from '../ports/mock.ts';
import { formatHalalasToSar } from '../zatca/vat.ts';

export const LedgerAuditInputSchema = z.object({
  format: z.enum(['summary', 'detailed']).default('summary').describe('Export format mode').optional(),
});

export const LedgerAuditOutputSchema = z.object({
  totalInvoices: z.number().int().nonnegative().describe('Total invoices ever created'),
  grossAmountHalalas: z
    .number()
    .int()
    .nonnegative()
    .describe('Gross revenue amount in integer Halalas (non-voided invoices)'),
  grossAmountSar: z.string().describe('Gross revenue in SAR decimal string'),
  totalVatHalalas: z
    .number()
    .int()
    .nonnegative()
    .describe('Total VAT collected in integer Halalas (non-voided invoices)'),
  totalVatSar: z.string().describe('Total VAT collected in SAR decimal string'),
  voidedInvoices: z.number().int().nonnegative().describe('Count of voided invoices (credit note reversals)'),
  activeInvoices: z.number().int().nonnegative().describe('Count of active unmodified issued invoices'),
  discountedInvoices: z.number().int().nonnegative().describe('Count of active discounted invoices'),
  totalCustomers: z.number().int().nonnegative().describe('Count of active registered customers'),
  totalAuditEntries: z.number().int().nonnegative().describe('Count of audit records in ledger'),
  generatedAtIso: z.string().describe('ISO 8601 generation timestamp'),
});

export type LedgerAuditInput = z.infer<typeof LedgerAuditInputSchema>;
export type LedgerAuditOutput = z.infer<typeof LedgerAuditOutputSchema>;

export const ledgerAuditTool = defineTool<
  LedgerAuditInput,
  LedgerAuditOutput,
  SlicePorts,
  'ledger.exportAuditSummary'
>({
  id: 'ledger.exportAuditSummary',
  version: '1.0.0',
  summary: 'Export regulatory audit summary',
  summaryAr: 'تصدير ملخص المراجعة المحاسبية والضريبية التنظيمية',
  tags: ['ledger', 'audit', 'zatca', 'compliance', 'مراجعة', 'تدقيق'],
  outputDescriptor: {
    kind: 'kv',
    title: 'Regulatory Audit Summary',
    titleAr: 'ملخص التدقيق التنظيمي',
  },
  mutates: false,
  policy: {
    minRole: 'auditor',
    auditClassification: 'REGULATORY_AUDIT',
    plane: 'plane-3',
  },
  input: LedgerAuditInputSchema,
  output: LedgerAuditOutputSchema,

  execute: async (
    _input: LedgerAuditInput,
    ctx: ToolContext<SlicePorts>
  ): Promise<ToolResult<LedgerAuditOutput>> => {
    const summary = await ctx.ports.auditLedger.querySummary();

    return {
      data: {
        totalInvoices: summary.totalInvoices,
        grossAmountHalalas: summary.grossAmountHalalas,
        grossAmountSar: formatHalalasToSar(summary.grossAmountHalalas),
        totalVatHalalas: summary.totalVatHalalas,
        totalVatSar: formatHalalasToSar(summary.totalVatHalalas),
        voidedInvoices: summary.voidedInvoices,
        activeInvoices: summary.activeInvoices,
        discountedInvoices: summary.discountedInvoices,
        totalCustomers: summary.totalCustomers,
        totalAuditEntries: summary.totalAuditEntries,
        generatedAtIso: summary.generatedAtIso ?? ctx.nowIso(),
      },
    };
  },

  goldenTests: [
    {
      name: 'export-ledger-audit-summary',
      mockPorts: () => {
        const ports = createMockPorts();
        // Pre-seed customer
        ports.customerRepo.customers.set('cust_01', {
          id: 'cust_01',
          name: 'عميل تجريبي',
          nationalId: '1098765432',
          iban: 'SA1234567890123456789012',
          phone: '+966501234567',
          email: 'client@example.sa',
          status: 'ACTIVE',
          createdAtIso: '2026-11-08T00:00:00.000Z',
        });
        ports.customerRepo.nationalIdIndex.set('1098765432', 'cust_01');

        // Pre-seed active invoice
        ports.invoiceRepo.invoices.set('inv_01', {
          invoiceId: 'inv_01',
          sellerName: 'بائع تجريبي',
          vatNumber: '300000000000003',
          customerId: 'cust_01',
          customerNationalId: '1098765432',
          subtotalHalalas: 10000,
          vatHalalas: 1500,
          totalWithVatHalalas: 11500,
          discountHalalas: 0,
          zatcaTlvBase64: 'dGVzdA==',
          status: 'ISSUED',
          createdAtIso: '2026-11-08T00:00:00.000Z',
        });

        // Pre-seed voided invoice
        ports.invoiceRepo.invoices.set('inv_02', {
          invoiceId: 'inv_02',
          sellerName: 'بائع تجريبي',
          vatNumber: '300000000000003',
          customerId: 'cust_01',
          customerNationalId: '1098765432',
          subtotalHalalas: 5000,
          vatHalalas: 750,
          totalWithVatHalalas: 5750,
          discountHalalas: 0,
          zatcaTlvBase64: 'dGVzdA==',
          status: 'VOIDED',
          voidReason: 'Void test',
          createdAtIso: '2026-11-08T00:00:00.000Z',
        });

        return ports;
      },
      input: { format: 'summary' },
      expectOutput: (out) =>
        out.totalInvoices === 2 &&
        out.activeInvoices === 1 &&
        out.voidedInvoices === 1 &&
        out.grossAmountHalalas === 11500 &&
        out.grossAmountSar === '115.00' &&
        out.totalVatHalalas === 1500 &&
        out.totalVatSar === '15.00' &&
        out.totalCustomers === 1,
    },
  ],
});
