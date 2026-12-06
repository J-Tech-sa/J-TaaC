/**
 * J-Tech Tools-as-a-Core (J-TaaC) — ZATCA Invoice Slice
 * Tool 1: customer.register
 *
 * Registers a new Saudi citizen or commercial customer with National ID / Iqama,
 * Saudi IBAN, phone, and email.
 *
 * Policy:
 * - Mutates: true
 * - minRole: 'team' (Auditors forbidden per NCA ECC-2:2024 Auditor Mutation Invariant)
 * - requireDryRunBeforeExecute: true
 * - auditClassification: 'CUSTOMER_REGISTRATION'
 * - Plane: 'plane-2'
 *
 * Boot-Time Verification:
 * - goldenTests: register-and-undo-customer with verifyUndo: true
 */

import crypto from 'node:crypto';
import { z } from 'zod';
import {
  defineTool,
  pii,
  TaacError,
  TAAC_ERROR_CODES,
  type ToolContext,
  type DryRunReceipt,
  type ToolResult,
} from '@j-tech-sa/taac';
import type { CustomerRecord } from '../types.ts';
import type { SlicePorts } from '../ports/interfaces.ts';
import { createMockPorts } from '../ports/mock.ts';
import { maskDisplayName, maskNationalId } from '../zatca/mask.ts';

export const CustomerRegisterInputSchema = z.object({
  id: z.string().min(1).max(64).describe('Unique customer ID (auto-generated if omitted)').optional(),
  name: pii(z.string().min(2).max(120).describe('Full legal name or business commercial name'), { category: 'name' }),
  nationalId: pii(
    z
      .string()
      .regex(
        /^[12]\d{9}$/,
        'Saudi National ID / Iqama must be exactly 10 digits starting with 1 (Citizen) or 2 (Resident/Iqama)'
      )
      .describe('10-digit Saudi National ID or Iqama'),
    { category: 'national_id' }
  ),
  iban: pii(
    z
      .string()
      .regex(/^SA\d{2}[0-9A-Z]{20}$/i, 'Saudi IBAN must be 24 alphanumeric characters starting with SA')
      .describe('24-character Saudi IBAN'),
    { category: 'saudi_iban' }
  ),
  phone: pii(
    z
      .string()
      .regex(/^(\+9665|05)\d{8}$/, 'Saudi mobile phone must be formatted as +9665XXXXXXXX or 05XXXXXXXX')
      .describe('Saudi mobile phone number'),
    { category: 'phone' }
  ),
  email: pii(z.string().email('Invalid email address format').describe('Contact email address'), { category: 'email' }),
});

export const CustomerRegisterOutputSchema = z.object({
  customerId: z.string().describe('Assigned customer identifier'),
  name: pii(z.string().describe('Customer full name'), { category: 'name' }),
  nationalId: pii(z.string().describe('10-digit Saudi National ID or Iqama'), { category: 'national_id' }),
  iban: pii(z.string().describe('Saudi IBAN'), { category: 'saudi_iban' }),
  phone: pii(z.string().describe('Contact phone number'), { category: 'phone' }),
  email: pii(z.string().describe('Contact email address'), { category: 'email' }),
  status: z.enum(['ACTIVE', 'DELETED']).describe('Customer lifecycle status'),
  createdAtIso: z.string().describe('ISO 8601 creation timestamp'),
});

export type CustomerRegisterInput = z.infer<typeof CustomerRegisterInputSchema>;
export type CustomerRegisterOutput = z.infer<typeof CustomerRegisterOutputSchema>;

export const customerRegisterTool = defineTool<
  CustomerRegisterInput,
  CustomerRegisterOutput,
  SlicePorts,
  'customer.register'
>({
  id: 'customer.register',
  version: '1.0.0',
  summary: 'Register a Saudi customer',
  summaryAr: 'تسجيل عميل سعودي بالهوية الوطنية والآيبان',
  tags: ['customer', 'onboarding', 'pdpl', 'عميل', 'تسجيل'],
  mutates: true,
  policy: {
    minRole: 'team',
    requireDryRunBeforeExecute: true,
    auditClassification: 'CUSTOMER_REGISTRATION',
    plane: 'plane-2',
  },
  input: CustomerRegisterInputSchema,
  output: CustomerRegisterOutputSchema,

  dryRun: async (input: CustomerRegisterInput, ctx: ToolContext<SlicePorts>): Promise<DryRunReceipt> => {
    if (input.id) {
      const existingById = await ctx.ports.customerRepo.findById(input.id);
      if (existingById) {
        throw new TaacError(
          TAAC_ERROR_CODES.ERR_IDEMPOTENCY_CONFLICT,
          `Customer with id '${input.id}' already exists`,
          409
        );
      }
    }
    const existing = await ctx.ports.customerRepo.findByNationalId(input.nationalId);
    if (existing) {
      throw new TaacError(
        TAAC_ERROR_CODES.ERR_IDEMPOTENCY_CONFLICT,
        `Customer with nationalId '${input.nationalId}' already exists`,
        409
      );
    }

    const preconditionStateHash = await ctx.computeStateHash(input);
    const customerId = input.id ?? 'preview_cust_id';

    const previewRecord: CustomerRecord = {
      id: customerId,
      name: input.name,
      nationalId: input.nationalId,
      iban: input.iban,
      phone: input.phone,
      email: input.email,
      status: 'ACTIVE',
      createdAtIso: ctx.nowIso(),
    };

    return {
      canExecute: true,
      preconditionStateHash,
      summary: `Register new customer '${maskDisplayName(input.name)}' with National ID '${maskNationalId(input.nationalId)}'`,
      riskLevel: 'low',
      affectedRecords: 1,
      reversible: true,
      diff: {
        before: null,
        after: previewRecord,
      },
    };
  },

  execute: async (
    input: CustomerRegisterInput,
    ctx: ToolContext<SlicePorts>
  ): Promise<ToolResult<CustomerRegisterOutput>> => {
    const existing = await ctx.ports.customerRepo.findByNationalId(input.nationalId);
    if (existing) {
      throw new TaacError(
        TAAC_ERROR_CODES.ERR_IDEMPOTENCY_CONFLICT,
        `Customer with nationalId '${input.nationalId}' already exists`,
        409
      );
    }

    const customerId =
      input.id ?? ('cust_' + ctx.nowMs().toString(36) + '_' + crypto.randomBytes(4).toString('hex'));
    const createdAtIso = ctx.nowIso();

    const record: CustomerRecord = {
      id: customerId,
      name: input.name,
      nationalId: input.nationalId,
      iban: input.iban,
      phone: input.phone,
      email: input.email,
      status: 'ACTIVE',
      createdAtIso,
    };

    await ctx.ports.customerRepo.insert(record);
    await ctx.ports.auditLedger.recordAction({
      id: 'aud_' + ctx.nowMs().toString(36) + '_' + crypto.randomBytes(4).toString('hex'),
      action: 'CUSTOMER_REGISTERED',
      toolId: 'customer.register',
      entityId: record.id,
      actorRole: ctx.callerRole,
      timestampIso: createdAtIso,
      detailsJson: JSON.stringify({
        customerId: record.id,
        status: record.status,
      }),
    });

    return {
      data: {
        customerId: record.id,
        name: record.name,
        nationalId: record.nationalId,
        iban: record.iban,
        phone: record.phone,
        email: record.email,
        status: record.status,
        createdAtIso: record.createdAtIso,
      },
      undoPayload: {
        customerId: record.id,
      },
    };
  },

  undo: async (undoPayload: { customerId: string }, ctx: ToolContext<SlicePorts>): Promise<void> => {
    if (!undoPayload || typeof undoPayload.customerId !== 'string') {
      throw new Error("undoPayload must contain 'customerId'");
    }
    await ctx.ports.customerRepo.delete(undoPayload.customerId);
    await ctx.ports.auditLedger.recordAction({
      id: 'aud_' + ctx.nowMs().toString(36) + '_' + crypto.randomBytes(4).toString('hex'),
      action: 'CUSTOMER_REGISTRATION_REVERTED',
      toolId: 'customer.register',
      entityId: undoPayload.customerId,
      actorRole: ctx.callerRole,
      timestampIso: ctx.nowIso(),
      detailsJson: JSON.stringify({
        customerId: undoPayload.customerId,
        status: 'DELETED',
      }),
    });
  },

  goldenTests: [
    {
      name: 'register-and-undo-customer',
      mockPorts: () => createMockPorts(),
      input: {
        id: 'cust_golden_01',
        name: 'عميل تجريبي',
        nationalId: '1098765432',
        iban: 'SA1234567890123456789012',
        phone: '+966501234567',
        email: 'customer.golden@example.sa',
      },
      expectOutput: (out) => out.customerId === 'cust_golden_01' && out.status === 'ACTIVE',
      verifyUndo: true,
    },
  ],
});
