/**
 * Track 6D — 30 Governed J-TaaC Tool Contracts for Treatment B1 (Brownfield Strangler)
 * and Treatment B2 (Greenfield Native App)
 *
 * All 30 tools:
 * - Carry deterministic boot-time goldenTests (verifyUndo: true on reversible mutators)
 * - Enforce <= 15-token Zone A compact catalog descriptors
 * - Protect Saudi citizen PII (National ID, IBAN, phone, email, name) via pii()
 *
 * Architectural difference between B1 and B2 on Tool #30:
 * - Treatment B1 (Brownfield Strangler): `notification.sendSms` wraps a legacy inline carrier
 *   gateway (`mutates: true`, NO `undo` handler, `policy.irreversibleReason` set) -> enforces
 *   irreversible confirmation escalation gate!
 * - Treatment B2 (Greenfield Native): `notification.queueOutboxSms` writes to a transactional
 *   outbox table (`mutates: true`, full `dryRun -> execute -> undo` with `verifyUndo: true`)!
 */

import {
  z,
  defineTool,
  pii,
  TaacError,
  TAAC_ERROR_CODES,
  type ToolDefinition,
  type ToolContext,
  type DryRunReceipt,
} from '../shared/deps.ts';
import { EnterpriseOpsSqliteStore } from './workload-db.ts';

export interface EnterpriseOpsPorts {
  readonly store: EnterpriseOpsSqliteStore;
  computeStateHash(input?: unknown): Promise<string>;
}

export function createSeededEnterprisePorts(dbPath = ':memory:'): EnterpriseOpsPorts {
  const store = new EnterpriseOpsSqliteStore(dbPath);
  store.seedBaselineFixtures();
  return {
    store,
    computeStateHash: (input) => store.computeStateHash(input),
  };
}

export function buildEnterprise30Tools(mode: 'b1-brownfield' | 'b2-greenfield'): ToolDefinition<any, any, EnterpriseOpsPorts>[] {
  const tools: ToolDefinition<any, any, EnterpriseOpsPorts>[] = [
    // --- MODULE 1: CITIZENS (5 tools) ---
    defineTool({
      id: 'citizen.register',
      version: '1.0.0',
      summary: 'Register citizen record',
      mutates: true,
      policy: { minRole: 'team', requireDryRunBeforeExecute: true, plane: 'plane-2' },
      input: z.object({
        citizenId: z.string().min(3),
        fullName: pii(z.string().min(2), { category: 'name' }),
        nationalId: pii(z.string().regex(/^[12]\d{9}$/), { category: 'saudi_national_id' }),
        iban: pii(z.string().regex(/^SA\d{2}[0-9A-Z]{20}$/i), { category: 'saudi_iban' }),
        phone: pii(z.string().regex(/^(\+9665|05)\d{8}$/), { category: 'phone' }),
        email: pii(z.string().email(), { category: 'email' }),
      }),
      output: z.object({
        citizenId: z.string(),
        fullName: pii(z.string(), { category: 'name' }),
        nationalId: pii(z.string(), { category: 'saudi_national_id' }),
        iban: pii(z.string(), { category: 'saudi_iban' }),
        phone: pii(z.string(), { category: 'phone' }),
        email: pii(z.string(), { category: 'email' }),
        status: z.enum(['ACTIVE', 'SUSPENDED']),
      }),
      async dryRun(input, ctx: ToolContext<EnterpriseOpsPorts>): Promise<DryRunReceipt> {
        return {
          canExecute: true,
          reversible: true,
          preconditionStateHash: await ctx.computeStateHash(input),
          diff: { before: null, after: { citizenId: input.citizenId, status: 'ACTIVE' } },
        };
      },
      async execute(input, ctx: ToolContext<EnterpriseOpsPorts>) {
        ctx.ports.store.upsertCitizen({ ...input, status: 'ACTIVE' });
        return {
          data: { ...input, status: 'ACTIVE' as const },
          undoPayload: { citizenId: input.citizenId },
        };
      },
      async undo(payload: { citizenId: string }, ctx: ToolContext<EnterpriseOpsPorts>) {
        ctx.ports.store.deleteCitizen(payload.citizenId);
      },
      goldenTests: [
        {
          name: 'register-and-undo-citizen',
          mockPorts: () => createSeededEnterprisePorts(),
          input: {
            citizenId: 'cit_gt_01',
            fullName: 'عميل تجريبي',
            nationalId: '1055443322',
            iban: 'SA5520000001234567899999',
            phone: '+966559998877',
            email: 'customer.seed@example.sa',
          },
          expectOutput: (o) => o.citizenId === 'cit_gt_01' && o.status === 'ACTIVE',
          verifyUndo: true,
        },
      ],
    }),

    defineTool({
      id: 'citizen.lookup',
      version: '1.0.0',
      summary: 'Look up citizen record',
      mutates: false,
      policy: { minRole: 'auditor', plane: 'plane-3' },
      input: z.object({ citizenId: z.string().min(2) }),
      output: z.object({
        citizenId: z.string(),
        fullName: pii(z.string(), { category: 'name' }),
        nationalId: pii(z.string(), { category: 'saudi_national_id' }),
        iban: pii(z.string(), { category: 'saudi_iban' }),
        phone: pii(z.string(), { category: 'phone' }),
        email: pii(z.string(), { category: 'email' }),
        status: z.enum(['ACTIVE', 'SUSPENDED']),
      }),
      async execute(input, ctx: ToolContext<EnterpriseOpsPorts>) {
        const row = ctx.ports.store.getCitizen(input.citizenId);
        if (!row) throw TaacError.toolNotFound(`Citizen '${input.citizenId}' not found`);
        return { data: row };
      },
      goldenTests: [
        {
          name: 'lookup-seeded-citizen',
          mockPorts: () => createSeededEnterprisePorts(),
          input: { citizenId: 'cit_seed_01' },
          expectOutput: (o) => o.citizenId === 'cit_seed_01',
        },
      ],
    }),

    defineTool({
      id: 'citizen.updateContact',
      version: '1.0.0',
      summary: 'Update citizen contact',
      mutates: true,
      policy: { minRole: 'team', requireDryRunBeforeExecute: true, plane: 'plane-2' },
      input: z.object({
        citizenId: z.string().min(2),
        phone: pii(z.string().regex(/^(\+9665|05)\d{8}$/), { category: 'phone' }),
        email: pii(z.string().email(), { category: 'email' }),
      }),
      output: z.object({
        citizenId: z.string(),
        phone: pii(z.string(), { category: 'phone' }),
        email: pii(z.string(), { category: 'email' }),
      }),
      async dryRun(input, ctx: ToolContext<EnterpriseOpsPorts>): Promise<DryRunReceipt> {
        const before = ctx.ports.store.getCitizen(input.citizenId);
        if (!before) throw TaacError.toolNotFound(`Citizen '${input.citizenId}' not found`);
        return {
          canExecute: true,
          reversible: true,
          preconditionStateHash: await ctx.computeStateHash(input),
          diff: { before: { citizenId: input.citizenId }, after: { citizenId: input.citizenId } },
        };
      },
      async execute(input, ctx: ToolContext<EnterpriseOpsPorts>) {
        const before = ctx.ports.store.getCitizen(input.citizenId);
        if (!before) throw TaacError.toolNotFound(`Citizen '${input.citizenId}' not found`);
        ctx.ports.store.upsertCitizen({ ...before, phone: input.phone, email: input.email });
        return {
          data: { citizenId: input.citizenId, phone: input.phone, email: input.email },
          undoPayload: before,
        };
      },
      async undo(before, ctx: ToolContext<EnterpriseOpsPorts>) {
        ctx.ports.store.upsertCitizen(before);
      },
      goldenTests: [
        {
          name: 'updates-contact-and-undoes',
          mockPorts: () => createSeededEnterprisePorts(),
          input: { citizenId: 'cit_seed_01', phone: '+966509998888', email: 'updated@example.sa' },
          expectOutput: (o) => o.citizenId === 'cit_seed_01',
          verifyUndo: true,
        },
      ],
    }),

    defineTool({
      id: 'citizen.suspend',
      version: '1.0.0',
      summary: 'Suspend citizen account',
      mutates: true,
      policy: { minRole: 'admin', requireDryRunBeforeExecute: true, plane: 'plane-2' },
      input: z.object({ citizenId: z.string().min(2) }),
      output: z.object({ citizenId: z.string(), status: z.enum(['SUSPENDED']) }),
      async dryRun(input, ctx: ToolContext<EnterpriseOpsPorts>): Promise<DryRunReceipt> {
        return {
          canExecute: true,
          reversible: true,
          preconditionStateHash: await ctx.computeStateHash(input),
          diff: { before: { status: 'ACTIVE' }, after: { status: 'SUSPENDED' } },
        };
      },
      async execute(input, ctx: ToolContext<EnterpriseOpsPorts>) {
        const before = ctx.ports.store.getCitizen(input.citizenId);
        if (!before) throw TaacError.toolNotFound(`Citizen '${input.citizenId}' not found`);
        ctx.ports.store.upsertCitizen({ ...before, status: 'SUSPENDED' });
        return { data: { citizenId: input.citizenId, status: 'SUSPENDED' as const }, undoPayload: before };
      },
      async undo(before, ctx: ToolContext<EnterpriseOpsPorts>) {
        ctx.ports.store.upsertCitizen(before);
      },
      goldenTests: [
        {
          name: 'suspends-and-restores-citizen',
          mockPorts: () => createSeededEnterprisePorts(),
          input: { citizenId: 'cit_seed_01' },
          expectOutput: (o) => o.status === 'SUSPENDED',
          verifyUndo: true,
        },
      ],
    }),

    defineTool({
      id: 'citizen.auditCount',
      version: '1.0.0',
      summary: 'Count citizen accounts',
      mutates: false,
      policy: { minRole: 'auditor', plane: 'plane-3' },
      input: z.object({}),
      output: z.object({ total: z.number().int(), active: z.number().int() }),
      async execute(_input, ctx: ToolContext<EnterpriseOpsPorts>) {
        return { data: ctx.ports.store.countCitizens() };
      },
      goldenTests: [
        {
          name: 'counts-seeded-citizens',
          mockPorts: () => createSeededEnterprisePorts(),
          input: {},
          expectOutput: (o) => o.total >= 1,
        },
      ],
    }),

    // --- MODULE 2: BILLING (5 tools) ---
    defineTool({
      id: 'billing.issueInvoice',
      version: '1.0.0',
      summary: 'Issue billing invoice',
      mutates: true,
      policy: { minRole: 'team', requireDryRunBeforeExecute: true, plane: 'plane-2' },
      input: z.object({
        invoiceId: z.string().min(2),
        citizenId: z.string().min(2),
        amountHalalas: z.number().int().positive(),
      }),
      output: z.object({
        invoiceId: z.string(),
        amountHalalas: z.number().int(),
        status: z.enum(['OPEN']),
      }),
      async dryRun(input, ctx: ToolContext<EnterpriseOpsPorts>): Promise<DryRunReceipt> {
        return {
          canExecute: true,
          reversible: true,
          preconditionStateHash: await ctx.computeStateHash(input),
          diff: { before: null, after: input },
        };
      },
      async execute(input, ctx: ToolContext<EnterpriseOpsPorts>) {
        ctx.ports.store.upsertInvoice({
          invoiceId: input.invoiceId,
          citizenId: input.citizenId,
          amountHalalas: input.amountHalalas,
          creditHalalas: 0,
          status: 'OPEN',
        });
        return {
          data: { invoiceId: input.invoiceId, amountHalalas: input.amountHalalas, status: 'OPEN' as const },
          undoPayload: { invoiceId: input.invoiceId },
        };
      },
      async undo(p: { invoiceId: string }, ctx: ToolContext<EnterpriseOpsPorts>) {
        ctx.ports.store.deleteInvoice(p.invoiceId);
      },
      goldenTests: [
        {
          name: 'issues-and-voids-invoice',
          mockPorts: () => createSeededEnterprisePorts(),
          input: { invoiceId: 'binv_gt_01', citizenId: 'cit_seed_01', amountHalalas: 50_000 },
          expectOutput: (o) => o.amountHalalas === 50_000,
          verifyUndo: true,
        },
      ],
    }),

    defineTool({
      id: 'billing.getInvoice',
      version: '1.0.0',
      summary: 'Fetch billing invoice',
      mutates: false,
      policy: { minRole: 'auditor', plane: 'plane-3' },
      input: z.object({ invoiceId: z.string().min(2) }),
      output: z.object({
        invoiceId: z.string(),
        citizenId: z.string(),
        amountHalalas: z.number().int(),
        creditHalalas: z.number().int(),
        status: z.enum(['OPEN', 'PAID']),
      }),
      async execute(input, ctx: ToolContext<EnterpriseOpsPorts>) {
        const inv = ctx.ports.store.getInvoice(input.invoiceId);
        if (!inv) throw TaacError.toolNotFound(`Invoice '${input.invoiceId}' not found`);
        return { data: inv };
      },
      goldenTests: [
        {
          name: 'fetches-seeded-invoice',
          mockPorts: () => createSeededEnterprisePorts(),
          input: { invoiceId: 'binv_seed_01' },
          expectOutput: (o) => o.amountHalalas === 100_000,
        },
      ],
    }),

    defineTool({
      id: 'billing.applyCredit',
      version: '1.0.0',
      summary: 'Apply invoice credit',
      mutates: true,
      policy: { minRole: 'team', requireDryRunBeforeExecute: true, plane: 'plane-2' },
      input: z.object({
        invoiceId: z.string().min(2),
        creditHalalas: z.number().int().nonnegative(),
      }),
      output: z.object({
        invoiceId: z.string(),
        creditHalalas: z.number().int(),
        netHalalas: z.number().int(),
      }),
      async dryRun(input, ctx: ToolContext<EnterpriseOpsPorts>): Promise<DryRunReceipt> {
        const before = ctx.ports.store.getInvoice(input.invoiceId);
        if (!before) throw TaacError.toolNotFound(`Invoice '${input.invoiceId}' not found`);
        return {
          canExecute: true,
          reversible: true,
          preconditionStateHash: await ctx.computeStateHash(input),
          diff: { before: { creditHalalas: before.creditHalalas }, after: { creditHalalas: input.creditHalalas } },
        };
      },
      async execute(input, ctx: ToolContext<EnterpriseOpsPorts>) {
        const before = ctx.ports.store.getInvoice(input.invoiceId);
        if (!before) throw TaacError.toolNotFound(`Invoice '${input.invoiceId}' not found`);
        ctx.ports.store.upsertInvoice({ ...before, creditHalalas: input.creditHalalas });
        return {
          data: {
            invoiceId: input.invoiceId,
            creditHalalas: input.creditHalalas,
            netHalalas: before.amountHalalas - input.creditHalalas,
          },
          undoPayload: before,
        };
      },
      async undo(before, ctx: ToolContext<EnterpriseOpsPorts>) {
        ctx.ports.store.upsertInvoice(before);
      },
      goldenTests: [
        {
          name: 'applies-credit-and-restores',
          mockPorts: () => createSeededEnterprisePorts(),
          input: { invoiceId: 'binv_seed_01', creditHalalas: 15_000 },
          expectOutput: (o) => o.netHalalas === 85_000,
          verifyUndo: true,
        },
      ],
    }),

    defineTool({
      id: 'billing.markPaid',
      version: '1.0.0',
      summary: 'Mark invoice as paid',
      mutates: true,
      policy: { minRole: 'team', requireDryRunBeforeExecute: true, plane: 'plane-2' },
      input: z.object({ invoiceId: z.string().min(2) }),
      output: z.object({ invoiceId: z.string(), status: z.enum(['PAID']) }),
      async dryRun(input, ctx: ToolContext<EnterpriseOpsPorts>): Promise<DryRunReceipt> {
        return {
          canExecute: true,
          reversible: true,
          preconditionStateHash: await ctx.computeStateHash(input),
          diff: { before: { status: 'OPEN' }, after: { status: 'PAID' } },
        };
      },
      async execute(input, ctx: ToolContext<EnterpriseOpsPorts>) {
        const before = ctx.ports.store.getInvoice(input.invoiceId);
        if (!before) throw TaacError.toolNotFound(`Invoice '${input.invoiceId}' not found`);
        ctx.ports.store.upsertInvoice({ ...before, status: 'PAID' });
        return { data: { invoiceId: input.invoiceId, status: 'PAID' as const }, undoPayload: before };
      },
      async undo(before, ctx: ToolContext<EnterpriseOpsPorts>) {
        ctx.ports.store.upsertInvoice(before);
      },
      goldenTests: [
        {
          name: 'marks-paid-and-reverts',
          mockPorts: () => createSeededEnterprisePorts(),
          input: { invoiceId: 'binv_seed_01' },
          expectOutput: (o) => o.status === 'PAID',
          verifyUndo: true,
        },
      ],
    }),

    defineTool({
      id: 'billing.revenueSummary',
      version: '1.0.0',
      summary: 'Export revenue summary',
      mutates: false,
      policy: { minRole: 'auditor', plane: 'plane-3' },
      input: z.object({}),
      output: z.object({ invoiceCount: z.number().int(), netHalalas: z.number().int() }),
      async execute(_input, ctx: ToolContext<EnterpriseOpsPorts>) {
        return { data: ctx.ports.store.getRevenueSummary() };
      },
      goldenTests: [
        {
          name: 'computes-revenue',
          mockPorts: () => createSeededEnterprisePorts(),
          input: {},
          expectOutput: (o) => o.netHalalas === 100_000,
        },
      ],
    }),

    // --- MODULE 3: VENUE SEATS (5 tools) ---
    defineTool({
      id: 'venue.createEvent',
      version: '1.0.0',
      summary: 'Create venue event',
      mutates: true,
      policy: { minRole: 'team', requireDryRunBeforeExecute: true, plane: 'plane-2' },
      input: z.object({ eventId: z.string().min(2), seatCodes: z.array(z.string()).min(1) }),
      output: z.object({ eventId: z.string(), seatCount: z.number().int() }),
      async dryRun(input, ctx: ToolContext<EnterpriseOpsPorts>): Promise<DryRunReceipt> {
        return {
          canExecute: true,
          reversible: true,
          preconditionStateHash: await ctx.computeStateHash(input),
          diff: { before: null, after: { eventId: input.eventId, seatCount: input.seatCodes.length } },
        };
      },
      async execute(input, ctx: ToolContext<EnterpriseOpsPorts>) {
        ctx.ports.store.createEventSeats(input.eventId, input.seatCodes);
        return {
          data: { eventId: input.eventId, seatCount: input.seatCodes.length },
          undoPayload: { eventId: input.eventId },
        };
      },
      async undo(p: { eventId: string }, ctx: ToolContext<EnterpriseOpsPorts>) {
        ctx.ports.store.deleteEventSeats(p.eventId);
      },
      goldenTests: [
        {
          name: 'creates-and-deletes-venue-event',
          mockPorts: () => createSeededEnterprisePorts(),
          input: { eventId: 'vevt_gt_01', seatCodes: ['A1', 'A2'] },
          expectOutput: (o) => o.seatCount === 2,
          verifyUndo: true,
        },
      ],
    }),

    defineTool({
      id: 'venue.reserveSeat',
      version: '1.0.0',
      summary: 'Reserve venue seat',
      mutates: true,
      policy: { minRole: 'team', requireDryRunBeforeExecute: true, plane: 'plane-2' },
      input: z.object({
        eventId: z.string().min(2),
        seatCode: z.string().min(1),
        citizenId: z.string().min(2),
      }),
      output: z.object({
        eventId: z.string(),
        seatCode: z.string(),
        status: z.enum(['BOOKED']),
      }),
      async dryRun(input, ctx: ToolContext<EnterpriseOpsPorts>): Promise<DryRunReceipt> {
        const seat = ctx.ports.store.getVenueSeat(input.eventId, input.seatCode);
        if (!seat || seat.status !== 'FREE') {
          throw new TaacError(
            TAAC_ERROR_CODES.ERR_DRYRUN_STATE_DRIFT,
            `Seat '${input.seatCode}' is unavailable`,
            409
          );
        }
        return {
          canExecute: true,
          reversible: true,
          preconditionStateHash: await ctx.computeStateHash(input),
          diff: { before: { status: 'FREE' }, after: { status: 'BOOKED' } },
        };
      },
      async execute(input, ctx: ToolContext<EnterpriseOpsPorts>) {
        const before = ctx.ports.store.getVenueSeat(input.eventId, input.seatCode);
        if (!before) throw TaacError.toolNotFound(`Seat '${input.seatCode}' not found`);
        ctx.ports.store.reserveVenueSeat(input.eventId, input.seatCode, input.citizenId);
        return {
          data: { eventId: input.eventId, seatCode: input.seatCode, status: 'BOOKED' as const },
          undoPayload: before,
        };
      },
      async undo(before, ctx: ToolContext<EnterpriseOpsPorts>) {
        ctx.ports.store.setVenueSeat(before);
      },
      goldenTests: [
        {
          name: 'reserves-and-releases-seat',
          mockPorts: () => createSeededEnterprisePorts(),
          input: { eventId: 'vevt_seed_01', seatCode: 'V-01', citizenId: 'cit_seed_01' },
          expectOutput: (o) => o.status === 'BOOKED',
          verifyUndo: true,
        },
      ],
    }),

    defineTool({
      id: 'venue.checkInSeat',
      version: '1.0.0',
      summary: 'Check in venue seat',
      mutates: true,
      policy: { minRole: 'team', requireDryRunBeforeExecute: true, plane: 'plane-2' },
      input: z.object({ eventId: z.string().min(2), seatCode: z.string().min(1) }),
      output: z.object({ eventId: z.string(), seatCode: z.string(), status: z.enum(['CHECKED_IN']) }),
      async dryRun(input, ctx: ToolContext<EnterpriseOpsPorts>): Promise<DryRunReceipt> {
        return {
          canExecute: true,
          reversible: true,
          preconditionStateHash: await ctx.computeStateHash(input),
          diff: { before: { status: 'BOOKED' }, after: { status: 'CHECKED_IN' } },
        };
      },
      async execute(input, ctx: ToolContext<EnterpriseOpsPorts>) {
        const before = ctx.ports.store.getVenueSeat(input.eventId, input.seatCode);
        if (!before) throw TaacError.toolNotFound(`Seat '${input.seatCode}' not found`);
        ctx.ports.store.setVenueSeat({ ...before, status: 'CHECKED_IN' });
        return {
          data: { eventId: input.eventId, seatCode: input.seatCode, status: 'CHECKED_IN' as const },
          undoPayload: before,
        };
      },
      async undo(before, ctx: ToolContext<EnterpriseOpsPorts>) {
        ctx.ports.store.setVenueSeat(before);
      },
      goldenTests: [
        {
          name: 'checks-in-and-reverts-seat',
          mockPorts: () => createSeededEnterprisePorts(),
          input: { eventId: 'vevt_seed_01', seatCode: 'V-02' },
          expectOutput: (o) => o.status === 'CHECKED_IN',
          verifyUndo: true,
        },
      ],
    }),

    defineTool({
      id: 'venue.releaseSeat',
      version: '1.0.0',
      summary: 'Release venue seat',
      mutates: true,
      policy: { minRole: 'team', requireDryRunBeforeExecute: true, plane: 'plane-2' },
      input: z.object({ eventId: z.string().min(2), seatCode: z.string().min(1) }),
      output: z.object({ eventId: z.string(), seatCode: z.string(), status: z.enum(['FREE']) }),
      async dryRun(input, ctx: ToolContext<EnterpriseOpsPorts>): Promise<DryRunReceipt> {
        return {
          canExecute: true,
          reversible: true,
          preconditionStateHash: await ctx.computeStateHash(input),
          diff: { before: { status: 'BOOKED' }, after: { status: 'FREE' } },
        };
      },
      async execute(input, ctx: ToolContext<EnterpriseOpsPorts>) {
        const before = ctx.ports.store.getVenueSeat(input.eventId, input.seatCode);
        if (!before) throw TaacError.toolNotFound(`Seat '${input.seatCode}' not found`);
        ctx.ports.store.setVenueSeat({ eventId: input.eventId, seatCode: input.seatCode, holderCitizenId: null, status: 'FREE' });
        return {
          data: { eventId: input.eventId, seatCode: input.seatCode, status: 'FREE' as const },
          undoPayload: before,
        };
      },
      async undo(before, ctx: ToolContext<EnterpriseOpsPorts>) {
        ctx.ports.store.setVenueSeat(before);
      },
      goldenTests: [
        {
          name: 'releases-and-restores-seat',
          mockPorts: () => createSeededEnterprisePorts(),
          input: { eventId: 'vevt_seed_01', seatCode: 'V-02' },
          expectOutput: (o) => o.status === 'FREE',
          verifyUndo: true,
        },
      ],
    }),

    defineTool({
      id: 'venue.seatManifest',
      version: '1.0.0',
      summary: 'Get venue seat manifest',
      mutates: false,
      policy: { minRole: 'auditor', plane: 'plane-3' },
      input: z.object({ eventId: z.string().min(2) }),
      output: z.object({ total: z.number().int(), booked: z.number().int(), checkedIn: z.number().int() }),
      async execute(input, ctx: ToolContext<EnterpriseOpsPorts>) {
        return { data: ctx.ports.store.getVenueManifest(input.eventId) };
      },
      goldenTests: [
        {
          name: 'reads-venue-manifest',
          mockPorts: () => createSeededEnterprisePorts(),
          input: { eventId: 'vevt_seed_01' },
          expectOutput: (o) => o.total === 4 && o.booked === 1,
        },
      ],
    }),

    // --- MODULE 4: PMO TASKS (5 tools) ---
    defineTool({
      id: 'pmo.createTask',
      version: '1.0.0',
      summary: 'Create PMO task card',
      mutates: true,
      policy: { minRole: 'user', requireDryRunBeforeExecute: true, plane: 'plane-3' },
      input: z.object({ taskId: z.string().min(2), title: z.string().min(2), points: z.number().int().positive() }),
      output: z.object({ taskId: z.string(), status: z.enum(['OPEN']) }),
      async dryRun(input, ctx: ToolContext<EnterpriseOpsPorts>): Promise<DryRunReceipt> {
        return {
          canExecute: true,
          reversible: true,
          preconditionStateHash: await ctx.computeStateHash(input),
          diff: { before: null, after: input },
        };
      },
      async execute(input, ctx: ToolContext<EnterpriseOpsPorts>) {
        ctx.ports.store.upsertTask({
          taskId: input.taskId,
          title: input.title,
          assigneeId: null,
          sprintId: null,
          points: input.points,
          status: 'OPEN',
        });
        return { data: { taskId: input.taskId, status: 'OPEN' as const }, undoPayload: { taskId: input.taskId } };
      },
      async undo(p: { taskId: string }, ctx: ToolContext<EnterpriseOpsPorts>) {
        ctx.ports.store.deleteTask(p.taskId);
      },
      goldenTests: [
        {
          name: 'creates-and-undoes-pmo-task',
          mockPorts: () => createSeededEnterprisePorts(),
          input: { taskId: 'ptask_gt_01', title: 'Write compliance doc', points: 3 },
          expectOutput: (o) => o.status === 'OPEN',
          verifyUndo: true,
        },
      ],
    }),

    defineTool({
      id: 'pmo.assignTask',
      version: '1.0.0',
      summary: 'Assign PMO task owner',
      mutates: true,
      policy: { minRole: 'team', requireDryRunBeforeExecute: true, plane: 'plane-2' },
      input: z.object({ taskId: z.string().min(2), assigneeId: z.string().min(2) }),
      output: z.object({ taskId: z.string(), assigneeId: z.string() }),
      async dryRun(input, ctx: ToolContext<EnterpriseOpsPorts>): Promise<DryRunReceipt> {
        return {
          canExecute: true,
          reversible: true,
          preconditionStateHash: await ctx.computeStateHash(input),
          diff: { before: null, after: input },
        };
      },
      async execute(input, ctx: ToolContext<EnterpriseOpsPorts>) {
        const before = ctx.ports.store.getTask(input.taskId);
        if (!before) throw TaacError.toolNotFound(`Task '${input.taskId}' not found`);
        ctx.ports.store.upsertTask({ ...before, assigneeId: input.assigneeId });
        return { data: { taskId: input.taskId, assigneeId: input.assigneeId }, undoPayload: before };
      },
      async undo(before, ctx: ToolContext<EnterpriseOpsPorts>) {
        ctx.ports.store.upsertTask(before);
      },
      goldenTests: [
        {
          name: 'assigns-and-reverts-pmo-task',
          mockPorts: () => createSeededEnterprisePorts(),
          input: { taskId: 'ptask_seed_01', assigneeId: 'eng_02' },
          expectOutput: (o) => o.assigneeId === 'eng_02',
          verifyUndo: true,
        },
      ],
    }),

    defineTool({
      id: 'pmo.moveSprint',
      version: '1.0.0',
      summary: 'Move PMO task to sprint',
      mutates: true,
      policy: { minRole: 'team', requireDryRunBeforeExecute: true, plane: 'plane-2' },
      input: z.object({ taskId: z.string().min(2), sprintId: z.string().min(2) }),
      output: z.object({ taskId: z.string(), sprintId: z.string() }),
      async dryRun(input, ctx: ToolContext<EnterpriseOpsPorts>): Promise<DryRunReceipt> {
        return {
          canExecute: true,
          reversible: true,
          preconditionStateHash: await ctx.computeStateHash(input),
          diff: { before: null, after: input },
        };
      },
      async execute(input, ctx: ToolContext<EnterpriseOpsPorts>) {
        const before = ctx.ports.store.getTask(input.taskId);
        if (!before) throw TaacError.toolNotFound(`Task '${input.taskId}' not found`);
        ctx.ports.store.upsertTask({ ...before, sprintId: input.sprintId });
        return { data: { taskId: input.taskId, sprintId: input.sprintId }, undoPayload: before };
      },
      async undo(before, ctx: ToolContext<EnterpriseOpsPorts>) {
        ctx.ports.store.upsertTask(before);
      },
      goldenTests: [
        {
          name: 'moves-sprint-and-reverts',
          mockPorts: () => createSeededEnterprisePorts(),
          input: { taskId: 'ptask_seed_01', sprintId: 'sp-20' },
          expectOutput: (o) => o.sprintId === 'sp-20',
          verifyUndo: true,
        },
      ],
    }),

    defineTool({
      id: 'pmo.completeTask',
      version: '1.0.0',
      summary: 'Complete PMO task card',
      mutates: true,
      policy: { minRole: 'user', requireDryRunBeforeExecute: true, plane: 'plane-3' },
      input: z.object({ taskId: z.string().min(2) }),
      output: z.object({ taskId: z.string(), status: z.enum(['DONE']) }),
      async dryRun(input, ctx: ToolContext<EnterpriseOpsPorts>): Promise<DryRunReceipt> {
        return {
          canExecute: true,
          reversible: true,
          preconditionStateHash: await ctx.computeStateHash(input),
          diff: { before: { status: 'OPEN' }, after: { status: 'DONE' } },
        };
      },
      async execute(input, ctx: ToolContext<EnterpriseOpsPorts>) {
        const before = ctx.ports.store.getTask(input.taskId);
        if (!before) throw TaacError.toolNotFound(`Task '${input.taskId}' not found`);
        ctx.ports.store.upsertTask({ ...before, status: 'DONE' });
        return { data: { taskId: input.taskId, status: 'DONE' as const }, undoPayload: before };
      },
      async undo(before, ctx: ToolContext<EnterpriseOpsPorts>) {
        ctx.ports.store.upsertTask(before);
      },
      goldenTests: [
        {
          name: 'completes-and-reopens-task',
          mockPorts: () => createSeededEnterprisePorts(),
          input: { taskId: 'ptask_seed_01' },
          expectOutput: (o) => o.status === 'DONE',
          verifyUndo: true,
        },
      ],
    }),

    defineTool({
      id: 'pmo.velocityReport',
      version: '1.0.0',
      summary: 'Get PMO sprint velocity',
      mutates: false,
      policy: { minRole: 'auditor', plane: 'plane-3' },
      input: z.object({}),
      output: z.object({ totalTasks: z.number().int(), donePoints: z.number().int() }),
      async execute(_input, ctx: ToolContext<EnterpriseOpsPorts>) {
        return { data: ctx.ports.store.getPmoVelocity() };
      },
      goldenTests: [
        {
          name: 'reads-pmo-velocity',
          mockPorts: () => createSeededEnterprisePorts(),
          input: {},
          expectOutput: (o) => o.totalTasks >= 1,
        },
      ],
    }),

    // --- MODULE 5: FLEET (5 tools) ---
    defineTool({
      id: 'fleet.registerVehicle',
      version: '1.0.0',
      summary: 'Register fleet vehicle',
      mutates: true,
      policy: { minRole: 'team', requireDryRunBeforeExecute: true, plane: 'plane-2' },
      input: z.object({
        vehicleId: z.string().min(2),
        plateCode: z.string().min(3),
        driverNationalId: pii(z.string().regex(/^[12]\d{9}$/), { category: 'saudi_national_id' }),
      }),
      output: z.object({
        vehicleId: z.string(),
        plateCode: z.string(),
        driverNationalId: pii(z.string(), { category: 'saudi_national_id' }),
      }),
      async dryRun(input, ctx: ToolContext<EnterpriseOpsPorts>): Promise<DryRunReceipt> {
        return {
          canExecute: true,
          reversible: true,
          preconditionStateHash: await ctx.computeStateHash(input),
          diff: { before: null, after: { vehicleId: input.vehicleId } },
        };
      },
      async execute(input, ctx: ToolContext<EnterpriseOpsPorts>) {
        ctx.ports.store.upsertVehicle({
          vehicleId: input.vehicleId,
          plateCode: input.plateCode,
          driverNationalId: input.driverNationalId,
          fuelCostHalalas: 0,
          bayStatus: 'IDLE',
        });
        return { data: input, undoPayload: { vehicleId: input.vehicleId } };
      },
      async undo(p: { vehicleId: string }, ctx: ToolContext<EnterpriseOpsPorts>) {
        ctx.ports.store.deleteVehicle(p.vehicleId);
      },
      goldenTests: [
        {
          name: 'registers-and-undoes-vehicle',
          mockPorts: () => createSeededEnterprisePorts(),
          input: { vehicleId: 'veh_gt_01', plateCode: 'KSA-9001', driverNationalId: '1044332211' },
          expectOutput: (o) => o.vehicleId === 'veh_gt_01',
          verifyUndo: true,
        },
      ],
    }),

    defineTool({
      id: 'fleet.logFuel',
      version: '1.0.0',
      summary: 'Log vehicle fuel cost',
      mutates: true,
      policy: { minRole: 'team', requireDryRunBeforeExecute: true, plane: 'plane-2' },
      input: z.object({ vehicleId: z.string().min(2), addedHalalas: z.number().int().positive() }),
      output: z.object({ vehicleId: z.string(), fuelCostHalalas: z.number().int() }),
      async dryRun(input, ctx: ToolContext<EnterpriseOpsPorts>): Promise<DryRunReceipt> {
        return {
          canExecute: true,
          reversible: true,
          preconditionStateHash: await ctx.computeStateHash(input),
          diff: { before: null, after: input },
        };
      },
      async execute(input, ctx: ToolContext<EnterpriseOpsPorts>) {
        const before = ctx.ports.store.getVehicle(input.vehicleId);
        if (!before) throw TaacError.toolNotFound(`Vehicle '${input.vehicleId}' not found`);
        const updated = before.fuelCostHalalas + input.addedHalalas;
        ctx.ports.store.upsertVehicle({ ...before, fuelCostHalalas: updated });
        return { data: { vehicleId: input.vehicleId, fuelCostHalalas: updated }, undoPayload: before };
      },
      async undo(before, ctx: ToolContext<EnterpriseOpsPorts>) {
        ctx.ports.store.upsertVehicle(before);
      },
      goldenTests: [
        {
          name: 'logs-and-reverses-fuel',
          mockPorts: () => createSeededEnterprisePorts(),
          input: { vehicleId: 'veh_seed_01', addedHalalas: 8_000 },
          expectOutput: (o) => o.fuelCostHalalas === 20_000,
          verifyUndo: true,
        },
      ],
    }),

    defineTool({
      id: 'fleet.bookBay',
      version: '1.0.0',
      summary: 'Book maintenance bay',
      mutates: true,
      policy: { minRole: 'team', requireDryRunBeforeExecute: true, plane: 'plane-2' },
      input: z.object({ vehicleId: z.string().min(2) }),
      output: z.object({ vehicleId: z.string(), bayStatus: z.enum(['IN_BAY']) }),
      async dryRun(input, ctx: ToolContext<EnterpriseOpsPorts>): Promise<DryRunReceipt> {
        return {
          canExecute: true,
          reversible: true,
          preconditionStateHash: await ctx.computeStateHash(input),
          diff: { before: { bayStatus: 'IDLE' }, after: { bayStatus: 'IN_BAY' } },
        };
      },
      async execute(input, ctx: ToolContext<EnterpriseOpsPorts>) {
        const before = ctx.ports.store.getVehicle(input.vehicleId);
        if (!before) throw TaacError.toolNotFound(`Vehicle '${input.vehicleId}' not found`);
        ctx.ports.store.upsertVehicle({ ...before, bayStatus: 'IN_BAY' });
        return { data: { vehicleId: input.vehicleId, bayStatus: 'IN_BAY' as const }, undoPayload: before };
      },
      async undo(before, ctx: ToolContext<EnterpriseOpsPorts>) {
        ctx.ports.store.upsertVehicle(before);
      },
      goldenTests: [
        {
          name: 'books-and-releases-bay',
          mockPorts: () => createSeededEnterprisePorts(),
          input: { vehicleId: 'veh_seed_01' },
          expectOutput: (o) => o.bayStatus === 'IN_BAY',
          verifyUndo: true,
        },
      ],
    }),

    defineTool({
      id: 'fleet.closeBay',
      version: '1.0.0',
      summary: 'Release maintenance bay',
      mutates: true,
      policy: { minRole: 'team', requireDryRunBeforeExecute: true, plane: 'plane-2' },
      input: z.object({ vehicleId: z.string().min(2) }),
      output: z.object({ vehicleId: z.string(), bayStatus: z.enum(['IDLE']) }),
      async dryRun(input, ctx: ToolContext<EnterpriseOpsPorts>): Promise<DryRunReceipt> {
        return {
          canExecute: true,
          reversible: true,
          preconditionStateHash: await ctx.computeStateHash(input),
          diff: { before: null, after: { bayStatus: 'IDLE' } },
        };
      },
      async execute(input, ctx: ToolContext<EnterpriseOpsPorts>) {
        const before = ctx.ports.store.getVehicle(input.vehicleId);
        if (!before) throw TaacError.toolNotFound(`Vehicle '${input.vehicleId}' not found`);
        ctx.ports.store.upsertVehicle({ ...before, bayStatus: 'IDLE' });
        return { data: { vehicleId: input.vehicleId, bayStatus: 'IDLE' as const }, undoPayload: before };
      },
      async undo(before, ctx: ToolContext<EnterpriseOpsPorts>) {
        ctx.ports.store.upsertVehicle(before);
      },
      goldenTests: [
        {
          name: 'closes-bay-cleanly',
          mockPorts: () => {
            const p = createSeededEnterprisePorts();
            const v = p.store.getVehicle('veh_seed_01');
            if (v) {
              p.store.upsertVehicle({ ...v, bayStatus: 'IN_BAY' });
            }
            return p;
          },
          input: { vehicleId: 'veh_seed_01' },
          expectOutput: (o) => o.bayStatus === 'IDLE',
          verifyUndo: true,
        },
      ],
    }),

    defineTool({
      id: 'fleet.fleetSummary',
      version: '1.0.0',
      summary: 'Export fleet summary',
      mutates: false,
      policy: { minRole: 'auditor', plane: 'plane-3' },
      input: z.object({}),
      output: z.object({ vehicleCount: z.number().int(), totalFuelHalalas: z.number().int() }),
      async execute(_input, ctx: ToolContext<EnterpriseOpsPorts>) {
        return { data: ctx.ports.store.getFleetSummary() };
      },
      goldenTests: [
        {
          name: 'reads-fleet-summary',
          mockPorts: () => createSeededEnterprisePorts(),
          input: {},
          expectOutput: (o) => o.vehicleCount >= 1,
        },
      ],
    }),

    // --- MODULE 6: WAREHOUSE & NOTIFICATIONS (5 tools -> total 30 tools) ---
    defineTool({
      id: 'ops.adjustStock',
      version: '1.0.0',
      summary: 'Adjust warehouse stock',
      mutates: true,
      policy: { minRole: 'team', requireDryRunBeforeExecute: true, plane: 'plane-2' },
      input: z.object({ skuId: z.string().min(2), quantity: z.number().int().nonnegative() }),
      output: z.object({ skuId: z.string(), quantity: z.number().int() }),
      async dryRun(input, ctx: ToolContext<EnterpriseOpsPorts>): Promise<DryRunReceipt> {
        return {
          canExecute: true,
          reversible: true,
          preconditionStateHash: await ctx.computeStateHash(input),
          diff: { before: null, after: input },
        };
      },
      async execute(input, ctx: ToolContext<EnterpriseOpsPorts>) {
        const before = ctx.ports.store.getSku(input.skuId) ?? { skuId: input.skuId, quantity: 0, shipmentCount: 0 };
        ctx.ports.store.upsertSku({ ...before, quantity: input.quantity });
        return { data: { skuId: input.skuId, quantity: input.quantity }, undoPayload: before };
      },
      async undo(before, ctx: ToolContext<EnterpriseOpsPorts>) {
        ctx.ports.store.upsertSku(before);
      },
      goldenTests: [
        {
          name: 'adjusts-and-reverts-stock',
          mockPorts: () => createSeededEnterprisePorts(),
          input: { skuId: 'sku_seed_01', quantity: 250 },
          expectOutput: (o) => o.quantity === 250,
          verifyUndo: true,
        },
      ],
    }),

    defineTool({
      id: 'ops.getStock',
      version: '1.0.0',
      summary: 'Get warehouse SKU stock',
      mutates: false,
      policy: { minRole: 'auditor', plane: 'plane-3' },
      input: z.object({ skuId: z.string().min(2) }),
      output: z.object({ skuId: z.string(), quantity: z.number().int(), shipmentCount: z.number().int() }),
      async execute(input, ctx: ToolContext<EnterpriseOpsPorts>) {
        const sku = ctx.ports.store.getSku(input.skuId);
        if (!sku) throw TaacError.toolNotFound(`SKU '${input.skuId}' not found`);
        return { data: sku };
      },
      goldenTests: [
        {
          name: 'reads-sku-stock',
          mockPorts: () => createSeededEnterprisePorts(),
          input: { skuId: 'sku_seed_01' },
          expectOutput: (o) => o.quantity === 200,
        },
      ],
    }),

    defineTool({
      id: 'ops.createShipment',
      version: '1.0.0',
      summary: 'Create SKU shipment',
      mutates: true,
      policy: { minRole: 'team', requireDryRunBeforeExecute: true, plane: 'plane-2' },
      input: z.object({ skuId: z.string().min(2), units: z.number().int().positive() }),
      output: z.object({ skuId: z.string(), remainingQuantity: z.number().int(), shipmentCount: z.number().int() }),
      async dryRun(input, ctx: ToolContext<EnterpriseOpsPorts>): Promise<DryRunReceipt> {
        return {
          canExecute: true,
          reversible: true,
          preconditionStateHash: await ctx.computeStateHash(input),
          diff: { before: null, after: input },
        };
      },
      async execute(input, ctx: ToolContext<EnterpriseOpsPorts>) {
        const before = ctx.ports.store.getSku(input.skuId);
        if (!before || before.quantity < input.units) {
          throw TaacError.inputValidationFailed(`Insufficient stock for '${input.skuId}'`);
        }
        const remainingQuantity = before.quantity - input.units;
        const shipmentCount = before.shipmentCount + 1;
        ctx.ports.store.upsertSku({ skuId: input.skuId, quantity: remainingQuantity, shipmentCount });
        return { data: { skuId: input.skuId, remainingQuantity, shipmentCount }, undoPayload: before };
      },
      async undo(before, ctx: ToolContext<EnterpriseOpsPorts>) {
        ctx.ports.store.upsertSku(before);
      },
      goldenTests: [
        {
          name: 'creates-and-undoes-shipment',
          mockPorts: () => createSeededEnterprisePorts(),
          input: { skuId: 'sku_seed_01', units: 10 },
          expectOutput: (o) => o.remainingQuantity === 190 && o.shipmentCount === 1,
          verifyUndo: true,
        },
      ],
    }),

    defineTool({
      id: 'ops.shipmentSummary',
      version: '1.0.0',
      summary: 'Export shipment summary',
      mutates: false,
      policy: { minRole: 'auditor', plane: 'plane-3' },
      input: z.object({}),
      output: z.object({ skuCount: z.number().int(), totalShipments: z.number().int() }),
      async execute(_input, ctx: ToolContext<EnterpriseOpsPorts>) {
        return { data: ctx.ports.store.getShipmentSummary() };
      },
      goldenTests: [
        {
          name: 'reads-shipment-summary',
          mockPorts: () => createSeededEnterprisePorts(),
          input: {},
          expectOutput: (o) => o.skuCount >= 1,
        },
      ],
    }),
  ];

  // Tool #30: Brownfield Irreversible Carrier SMS vs Greenfield Reversible Transactional Outbox SMS
  if (mode === 'b1-brownfield') {
    const irreversiblePolicy = {
      minRole: 'team' as const,
      // Intentionally omit requireDryRunBeforeExecute so automatic escalation from
      // `irreversibleReason` (without `undo`) is directly proven at runtime!
      auditClassification: 'CARRIER_SMS_DISPATCH',
      plane: 'plane-2' as const,
      irreversibleReason:
        'Legacy inline carrier SMS gateway transmits immediately over PSTN and cannot be recalled',
    };

    tools.push(
      defineTool({
        id: 'notification.sendSms',
        version: '1.0.0',
        summary: 'Send carrier SMS alert',
        mutates: true,
        policy: irreversiblePolicy,
        input: z.object({
          smsId: z.string().min(2),
          recipientPhone: pii(z.string().regex(/^(\+9665|05)\d{8}$/), { category: 'phone' }),
          body: z.string().min(2).max(160),
        }),
        output: z.object({
          smsId: z.string(),
          recipientPhone: pii(z.string(), { category: 'phone' }),
          status: z.enum(['SENT_IMMEDIATE']),
        }),
        async dryRun(input, ctx: ToolContext<EnterpriseOpsPorts>): Promise<DryRunReceipt> {
          return {
            canExecute: true,
            riskLevel: 'high',
            reversible: false,
            preconditionStateHash: await ctx.computeStateHash(input),
            summary: `Irreversible carrier SMS transmission (${input.smsId})`,
            diff: {
              before: null,
              after: { smsId: input.smsId, status: 'SENT_IMMEDIATE' },
            },
          };
        },
        async execute(input, ctx: ToolContext<EnterpriseOpsPorts>) {
          if (ctx.irreversibleConfirmed !== true) {
            throw new TaacError(
              TAAC_ERROR_CODES.ERR_FORBIDDEN,
              'Irreversible carrier SMS requires explicit supervisor confirmation (irreversibleConfirmed === true)',
              403
            );
          }
          ctx.ports.store.insertSms({
            smsId: input.smsId,
            recipientPhone: input.recipientPhone,
            body: input.body,
            status: 'SENT_IMMEDIATE',
          });
          return {
            data: {
              smsId: input.smsId,
              recipientPhone: input.recipientPhone,
              status: 'SENT_IMMEDIATE' as const,
            },
          };
        },
        // Intentionally NO undo handler: models unrefactored inline external side effect
        goldenTests: [
          {
            name: 'sends-legacy-irreversible-sms',
            mockPorts: () => createSeededEnterprisePorts(),
            input: {
              smsId: 'sms_gt_01',
              recipientPhone: '+966501234567',
              body: 'Invoice issued notification',
            },
            expectOutput: (o) => o.status === 'SENT_IMMEDIATE',
          },
        ],
      })
    );
  } else {
    tools.push(
      defineTool({
        id: 'notification.queueSms',
        version: '1.0.0',
        summary: 'Queue outbox SMS alert',
        mutates: true,
        policy: {
          minRole: 'team',
          requireDryRunBeforeExecute: true,
          auditClassification: 'OUTBOX_SMS_STAGING',
          plane: 'plane-2',
        },
        input: z.object({
          smsId: z.string().min(2),
          recipientPhone: pii(z.string().regex(/^(\+9665|05)\d{8}$/), { category: 'phone' }),
          body: z.string().min(2).max(160),
        }),
        output: z.object({
          smsId: z.string(),
          recipientPhone: pii(z.string(), { category: 'phone' }),
          status: z.enum(['QUEUED_OUTBOX']),
        }),
        async dryRun(input, ctx: ToolContext<EnterpriseOpsPorts>): Promise<DryRunReceipt> {
          return {
            canExecute: true,
            riskLevel: 'low',
            reversible: true,
            preconditionStateHash: await ctx.computeStateHash(input),
            diff: {
              before: null,
              after: { smsId: input.smsId, status: 'QUEUED_OUTBOX' },
            },
          };
        },
        async execute(input, ctx: ToolContext<EnterpriseOpsPorts>) {
          ctx.ports.store.insertSms({
            smsId: input.smsId,
            recipientPhone: input.recipientPhone,
            body: input.body,
            status: 'QUEUED_OUTBOX',
          });
          return {
            data: {
              smsId: input.smsId,
              recipientPhone: input.recipientPhone,
              status: 'QUEUED_OUTBOX' as const,
            },
            undoPayload: { smsId: input.smsId },
          };
        },
        async undo(p: { smsId: string }, ctx: ToolContext<EnterpriseOpsPorts>) {
          ctx.ports.store.deleteSms(p.smsId);
        },
        goldenTests: [
          {
            name: 'queues-and-cancels-outbox-sms',
            mockPorts: () => createSeededEnterprisePorts(),
            input: {
              smsId: 'sms_gt_b2_01',
              recipientPhone: '+966501234567',
              body: 'Outbox staged notification',
            },
            expectOutput: (o) => o.status === 'QUEUED_OUTBOX',
            verifyUndo: true,
          },
        ],
      })
    );
  }

  return tools;
}
