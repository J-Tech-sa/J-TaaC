/**
 * J-Tech Tools-as-a-Core (J-TaaC) — ZATCA Invoice Slice
 * Tool 2: customer.lookup
 *
 * Looks up a registered Saudi customer by primary ID or 10-digit National ID / Iqama.
 *
 * Policy:
 * - Mutates: false (Read-only)
 * - minRole: 'auditor' (NCA ECC-2:2024 Auditor allowed!)
 * - auditClassification: 'CUSTOMER_READ'
 * - Plane: 'plane-3'
 *
 * Privacy (Saudi PDPL Art. 29):
 * - Fields annotated with pii({ category: ... }) are automatically masked for 'human' UI
 *   and tokenized into pii_ref handles for 'ai'/'mcp'/'uds' callers.
 *
 * Boot-Time Verification:
 * - goldenTests: lookup-existing-customer and lookup-missing-customer
 */

import { z } from 'zod';
import {
  defineTool,
  pii,
  type ToolContext,
  type ToolResult,
} from '@j-tech-sa/taac';
import type { CustomerRecord } from '../types.ts';
import type { SlicePorts } from '../ports/interfaces.ts';
import { createMockPorts } from '../ports/mock.ts';

export const CustomerLookupInputSchema = z
  .object({
    id: z.string().min(1).describe('Primary customer ID').optional(),
    nationalId: pii(
      z
        .string()
        .regex(/^[12]\d{9}$/, 'Saudi National ID / Iqama must be 10 digits starting with 1 or 2')
        .describe('10-digit Saudi National ID or Iqama')
        .optional(),
      { category: 'national_id' }
    ),
  })
  .refine((data) => data.id !== undefined || data.nationalId !== undefined, {
    message: 'Either id or nationalId must be specified for customer lookup',
  });

export const CustomerLookupOutputSchema = z.object({
  found: z.boolean().describe('Whether a matching customer record was located'),
  customer: z
    .object({
      id: z.string().describe('Unique customer ID'),
      name: pii(z.string().describe('Full customer name'), { category: 'name' }),
      nationalId: pii(z.string().describe('10-digit Saudi National ID / Iqama'), { category: 'national_id' }),
      iban: pii(z.string().describe('Saudi IBAN'), { category: 'saudi_iban' }),
      phone: pii(z.string().describe('Contact phone'), { category: 'phone' }),
      email: pii(z.string().describe('Contact email'), { category: 'email' }),
      status: z.enum(['ACTIVE', 'DELETED']).describe('Customer status'),
      createdAtIso: z.string().describe('Creation timestamp'),
      updatedAtIso: z.string().optional().describe('Update timestamp'),
    })
    .nullable()
    .describe('Customer record or null if not found'),
});

export type CustomerLookupInput = z.infer<typeof CustomerLookupInputSchema>;
export type CustomerLookupOutput = z.infer<typeof CustomerLookupOutputSchema>;

export const customerLookupTool = defineTool<
  CustomerLookupInput,
  CustomerLookupOutput,
  SlicePorts,
  'customer.lookup'
>({
  id: 'customer.lookup',
  version: '1.0.0',
  summary: 'Look up customer by ID or Iqama',
  summaryAr: 'البحث عن سجل العميل بالمعرف أو الهوية الوطنية',
  tags: ['customer', 'lookup', 'search', 'عميل', 'بحث'],
  outputDescriptor: {
    kind: 'kv',
    title: 'Customer Record',
    titleAr: 'بيانات العميل',
    itemsPath: 'customer',
    emptyMessage: 'Customer not found',
    emptyMessageAr: 'لم يتم العثور على العميل',
    columns: [
      { key: 'id', label: 'Customer ID', labelAr: 'معرف العميل', mono: true },
      { key: 'name', label: 'Customer Name', labelAr: 'اسم العميل', isPii: true, piiCategory: 'name' },
      { key: 'nationalId', label: 'National ID / Iqama', labelAr: 'الهوية الوطنية / الإقامة', isPii: true, piiCategory: 'national_id' },
      { key: 'iban', label: 'Saudi IBAN', labelAr: 'رقم الآيبان', isPii: true, piiCategory: 'saudi_iban' },
      { key: 'phone', label: 'Phone', labelAr: 'رقم الجوال', isPii: true, piiCategory: 'phone' },
      { key: 'email', label: 'Email', labelAr: 'البريد الإلكتروني', isPii: true, piiCategory: 'email' },
      { key: 'status', label: 'Status', labelAr: 'الحالة' },
    ],
  },
  mutates: false,
  policy: {
    minRole: 'auditor',
    auditClassification: 'CUSTOMER_READ',
    plane: 'plane-3',
  },
  input: CustomerLookupInputSchema,
  output: CustomerLookupOutputSchema,

  execute: async (
    input: CustomerLookupInput,
    ctx: ToolContext<SlicePorts>
  ): Promise<ToolResult<CustomerLookupOutput>> => {
    let record: CustomerRecord | null = null;
    if (input.id) {
      record = await ctx.ports.customerRepo.findById(input.id);
    } else if (input.nationalId) {
      record = await ctx.ports.customerRepo.findByNationalId(input.nationalId);
    }

    if (!record) {
      return {
        data: {
          found: false,
          customer: null,
        },
      };
    }

    return {
      data: {
        found: true,
        customer: {
          id: record.id,
          name: record.name,
          nationalId: record.nationalId,
          iban: record.iban,
          phone: record.phone,
          email: record.email,
          status: record.status,
          createdAtIso: record.createdAtIso,
          updatedAtIso: record.updatedAtIso,
        },
      },
    };
  },

  goldenTests: [
    {
      name: 'lookup-existing-customer',
      mockPorts: () => {
        const ports = createMockPorts();
        ports.customerRepo.customers.set('cust_lookup_01', {
          id: 'cust_lookup_01',
          name: 'عميل تجريبي',
          nationalId: '2098765431',
          iban: 'SA4400000000000000000001',
          phone: '+966551234567',
          email: 'customer.lookup@example.sa',
          status: 'ACTIVE',
          createdAtIso: '2026-11-08T00:00:00.000Z',
        });
        ports.customerRepo.nationalIdIndex.set('2098765431', 'cust_lookup_01');
        return ports;
      },
      input: { id: 'cust_lookup_01' },
      expectOutput: (out) => out.found === true && out.customer?.id === 'cust_lookup_01',
    },
    {
      name: 'lookup-missing-customer',
      mockPorts: () => createMockPorts(),
      input: { id: 'non-existent-id' },
      expectOutput: (out) => out.found === false && out.customer === null,
    },
  ],
});
