/**
 * Track 6B Slice 1 — Event Management & VIP Ticketing Domain Tools (5 Governed Tools)
 *
 * Tools:
 * 1. event.create          (plane-2, mutates: true,  minRole: 'team')
 * 2. seat.reserveVip       (plane-2, mutates: true,  minRole: 'team')
 * 3. attendee.checkInQr    (plane-2, mutates: true,  minRole: 'team')
 * 4. ticket.refund         (plane-2, mutates: true,  minRole: 'team')
 * 5. guest.exportManifest  (plane-3, mutates: false, minRole: 'auditor')
 *
 * Every compact catalog entry is strictly <= 15 tokens (GATE-6.1).
 * Every mutating tool passes boot-time verifyUndo: true state-hash symmetry (GATE-6.7).
 */

import {
  z,
  defineTool,
  pii,
  BLOB_HANDLE_REGEX,
  isValidBlobHandle,
  TaacError,
  TAAC_ERROR_CODES,
  type ToolContext,
  type DryRunReceipt,
} from '../shared/deps.ts';
import type { EventSlicePorts } from './ports.ts';
import {
  createGoldenMockEventPorts,
  getGoldenReservationBlobHandle,
} from './ports.ts';
import type { VipReservationRecord, QrBadgePayload } from './types.ts';

/* ========================================================================= */
/* 1. event.create                                                           */
/* ========================================================================= */

export const EventCreateInputSchema = z.object({
  eventId: z.string().min(3).max(64).describe('Unique event identifier'),
  title: z.string().min(3).max(160).describe('Event title'),
  venue: z.string().min(2).max(120).describe('Event venue name'),
  eventDateIso: z.string().min(10).describe('ISO 8601 event start timestamp'),
  generalCapacity: z.number().int().positive().describe('Total general admission capacity'),
  vipSeatCodes: z.array(z.string().regex(/^VIP-[A-Z0-9-]+$/)).min(1).max(100).describe('Numbered VIP seat codes'),
  vipPriceHalalas: z.number().int().positive().describe('VIP ticket price in integer Halalas'),
});

export const EventCreateOutputSchema = z.object({
  eventId: z.string(),
  title: z.string(),
  venue: z.string(),
  vipSeatCount: z.number().int(),
  vipPriceHalalas: z.number().int(),
  createdAtIso: z.string(),
});

export type EventCreateInput = z.infer<typeof EventCreateInputSchema>;
export type EventCreateOutput = z.infer<typeof EventCreateOutputSchema>;

export const eventCreateTool = defineTool<EventCreateInput, EventCreateOutput, EventSlicePorts>({
  id: 'event.create',
  version: '1.0.0',
  summary: 'Create event and VIP seats',
  mutates: true,
  policy: {
    minRole: 'team',
    requireDryRunBeforeExecute: true,
    auditClassification: 'EVENT_PROVISIONING',
    plane: 'plane-2',
  },
  input: EventCreateInputSchema,
  output: EventCreateOutputSchema,

  async dryRun(input: EventCreateInput, ctx: ToolContext<EventSlicePorts>): Promise<DryRunReceipt> {
    const existing = await ctx.ports.eventRepo.findEvent(input.eventId);
    if (existing) {
      throw new TaacError(
        TAAC_ERROR_CODES.ERR_IDEMPOTENCY_CONFLICT,
        `Event '${input.eventId}' already exists`,
        409
      );
    }
    const preconditionStateHash = await ctx.computeStateHash(input);
    return {
      canExecute: true,
      riskLevel: 'low',
      reversible: true,
      preconditionStateHash,
      summary: `Create event '${input.title}' with ${input.vipSeatCodes.length} VIP seats`,
      diff: {
        before: null,
        after: {
          eventId: input.eventId,
          title: input.title,
          vipSeats: input.vipSeatCodes,
          vipPriceHalalas: input.vipPriceHalalas,
        },
      },
    };
  },

  async execute(input: EventCreateInput, ctx: ToolContext<EventSlicePorts>) {
    const createdAtIso = ctx.nowIso();
    await ctx.ports.eventRepo.createEvent(
      {
        eventId: input.eventId,
        title: input.title,
        venue: input.venue,
        eventDateIso: input.eventDateIso,
        generalCapacity: input.generalCapacity,
        vipPriceHalalas: input.vipPriceHalalas,
        createdAtIso,
      },
      input.vipSeatCodes
    );

    return {
      data: {
        eventId: input.eventId,
        title: input.title,
        venue: input.venue,
        vipSeatCount: input.vipSeatCodes.length,
        vipPriceHalalas: input.vipPriceHalalas,
        createdAtIso,
      },
      undoPayload: { eventId: input.eventId },
    };
  },

  async undo(undoPayload: { eventId: string }, ctx: ToolContext<EventSlicePorts>) {
    await ctx.ports.eventRepo.deleteEvent(undoPayload.eventId);
  },

  goldenTests: [
    {
      name: 'creates-event-with-vip-seats-and-undoes-cleanly',
      mockPorts: () => createGoldenMockEventPorts('empty'),
      input: {
        eventId: 'evt_golden_create_01',
        title: 'Future Hospitality Forum',
        venue: 'Riyadh Front Hall B',
        eventDateIso: '2026-12-15T10:00:00.000Z',
        generalCapacity: 500,
        vipSeatCodes: ['VIP-A01', 'VIP-A02'],
        vipPriceHalalas: 180_000,
      },
      expectOutput: (out) => out.eventId === 'evt_golden_create_01' && out.vipSeatCount === 2,
      verifyUndo: true,
    },
  ],
});

/* ========================================================================= */
/* 2. seat.reserveVip                                                        */
/* ========================================================================= */

export const SeatReserveVipInputSchema = z.object({
  reservationId: z.string().min(3).max(64).optional().describe('Optional explicit reservation ID'),
  eventId: z.string().min(3).max(64).describe('Target event ID'),
  seatCode: z.string().regex(/^VIP-[A-Z0-9-]+$/).describe('Numbered VIP seat code (e.g. VIP-A01)'),
  attendeeName: pii(z.string().min(2).max(120).describe('VIP attendee full name'), { category: 'name' }),
  nationalId: pii(
    z.string().regex(/^[12]\d{9}$/, '10-digit Saudi National ID or Iqama').describe('Saudi National ID or Iqama'),
    { category: 'saudi_national_id' }
  ),
  phone: pii(
    z.string().regex(/^(\+9665|05)\d{8}$/, 'Saudi mobile number').describe('Attendee Saudi mobile phone'),
    { category: 'phone' }
  ),
  email: pii(z.string().email().describe('Attendee email address'), { category: 'email' }),
});

export const SeatReserveVipOutputSchema = z.object({
  reservationId: z.string(),
  eventId: z.string(),
  seatCode: z.string(),
  attendeeName: pii(z.string(), { category: 'name' }),
  nationalId: pii(z.string(), { category: 'saudi_national_id' }),
  phone: pii(z.string(), { category: 'phone' }),
  email: pii(z.string(), { category: 'email' }),
  priceHalalas: z.number().int(),
  badgeQrBlob: z.string().regex(BLOB_HANDLE_REGEX, 'Expected blob:sha256:<64hex> handle'),
  status: z.enum(['ACTIVE', 'CHECKED_IN', 'REFUNDED']),
  reservedAtIso: z.string(),
});

export type SeatReserveVipInput = z.infer<typeof SeatReserveVipInputSchema>;
export type SeatReserveVipOutput = z.infer<typeof SeatReserveVipOutputSchema>;

export const seatReserveVipTool = defineTool<SeatReserveVipInput, SeatReserveVipOutput, EventSlicePorts>({
  id: 'seat.reserveVip',
  version: '1.0.0',
  summary: 'Reserve numbered VIP seat',
  mutates: true,
  policy: {
    minRole: 'team',
    requireDryRunBeforeExecute: true,
    auditClassification: 'VIP_SEAT_ALLOCATION',
    plane: 'plane-2',
  },
  input: SeatReserveVipInputSchema,
  output: SeatReserveVipOutputSchema,

  async dryRun(input: SeatReserveVipInput, ctx: ToolContext<EventSlicePorts>): Promise<DryRunReceipt> {
    const seat = await ctx.ports.eventRepo.findSeat(input.eventId, input.seatCode);
    if (!seat) {
      throw new TaacError(
        TAAC_ERROR_CODES.ERR_TOOL_NOT_FOUND,
        `VIP seat '${input.seatCode}' not found for event '${input.eventId}'`,
        404
      );
    }
    if (seat.status !== 'AVAILABLE') {
      throw new TaacError(
        TAAC_ERROR_CODES.ERR_DRYRUN_STATE_DRIFT,
        `VIP seat '${input.seatCode}' is already ${seat.status}`,
        409
      );
    }

    const preconditionStateHash = await ctx.computeStateHash(input);
    return {
      canExecute: true,
      riskLevel: 'medium',
      reversible: true,
      preconditionStateHash,
      summary: `Reserve VIP seat ${input.seatCode} on event ${input.eventId} (${(seat.priceHalalas / 100).toFixed(2)} SAR)`,
      diff: {
        before: { eventId: input.eventId, seatCode: input.seatCode, status: 'AVAILABLE' },
        after: {
          eventId: input.eventId,
          seatCode: input.seatCode,
          status: 'RESERVED',
          priceHalalas: seat.priceHalalas,
        },
      },
    };
  },

  async execute(input: SeatReserveVipInput, ctx: ToolContext<EventSlicePorts>) {
    const seat = await ctx.ports.eventRepo.findSeat(input.eventId, input.seatCode);
    if (!seat) {
      throw new TaacError(
        TAAC_ERROR_CODES.ERR_TOOL_NOT_FOUND,
        `VIP seat '${input.seatCode}' not found for event '${input.eventId}'`,
        404
      );
    }
    if (seat.status !== 'AVAILABLE') {
      throw new TaacError(
        TAAC_ERROR_CODES.ERR_DRYRUN_STATE_DRIFT,
        `VIP seat '${input.seatCode}' is already ${seat.status}`,
        409
      );
    }

    const reservationId = input.reservationId ?? `res_${ctx.idempotencyKey}`;
    const reservedAtIso = ctx.nowIso();

    const badgePayload: QrBadgePayload = {
      reservationId,
      eventId: input.eventId,
      seatCode: input.seatCode,
      issuedAtIso: reservedAtIso,
    };
    const { blobHandle: badgeQrBlob } = await ctx.ports.qrBadgePort.issueBadgeBlob(badgePayload);

    const record: VipReservationRecord = {
      reservationId,
      eventId: input.eventId,
      seatCode: input.seatCode,
      attendeeName: input.attendeeName,
      nationalId: input.nationalId,
      phone: input.phone,
      email: input.email,
      priceHalalas: seat.priceHalalas,
      badgeQrBlob,
      status: 'ACTIVE',
      reservedAtIso,
      checkedInAtIso: null,
      refundedAtIso: null,
    };

    await ctx.ports.eventRepo.insertReservation(record);

    return {
      data: {
        reservationId: record.reservationId,
        eventId: record.eventId,
        seatCode: record.seatCode,
        attendeeName: record.attendeeName,
        nationalId: record.nationalId,
        phone: record.phone,
        email: record.email,
        priceHalalas: record.priceHalalas,
        badgeQrBlob: record.badgeQrBlob,
        status: record.status,
        reservedAtIso: record.reservedAtIso,
      },
      undoPayload: { reservationId: record.reservationId },
    };
  },

  async undo(undoPayload: { reservationId: string }, ctx: ToolContext<EventSlicePorts>) {
    await ctx.ports.eventRepo.deleteReservationAndReleaseSeat(undoPayload.reservationId);
  },

  goldenTests: [
    {
      name: 'reserves-vip-seat-emits-qr-blob-handle-and-releases-on-undo',
      mockPorts: () => createGoldenMockEventPorts('with-event'),
      input: {
        reservationId: 'res_golden_book_01',
        eventId: 'evt_riyadh_ai_01',
        seatCode: 'VIP-A01',
        attendeeName: 'ضيف تجريبي ثاني',
        nationalId: '1023456789',
        phone: '+966509876543',
        email: 'guest.book@example.sa',
      },
      expectOutput: (out) =>
        out.seatCode === 'VIP-A01' &&
        out.status === 'ACTIVE' &&
        isValidBlobHandle(out.badgeQrBlob),
      verifyUndo: true,
    },
  ],
});

/* ========================================================================= */
/* 3. attendee.checkInQr                                                     */
/* ========================================================================= */

export const AttendeeCheckInQrInputSchema = z.object({
  reservationId: z.string().min(3).max(64).describe('VIP reservation identifier'),
  badgeQrBlob: z.string().regex(BLOB_HANDLE_REGEX).describe('Content-addressed QR badge blob handle'),
  gateCode: z.string().min(2).max(32).describe('Venue entry gate identifier'),
});

export const AttendeeCheckInQrOutputSchema = z.object({
  reservationId: z.string(),
  eventId: z.string(),
  seatCode: z.string(),
  gateCode: z.string(),
  badgeQrBlob: z.string().regex(BLOB_HANDLE_REGEX),
  status: z.enum(['CHECKED_IN']),
  checkedInAtIso: z.string(),
});

export type AttendeeCheckInQrInput = z.infer<typeof AttendeeCheckInQrInputSchema>;
export type AttendeeCheckInQrOutput = z.infer<typeof AttendeeCheckInQrOutputSchema>;

export const attendeeCheckInQrTool = defineTool<
  AttendeeCheckInQrInput,
  AttendeeCheckInQrOutput,
  EventSlicePorts
>({
  id: 'attendee.checkInQr',
  version: '1.0.0',
  summary: 'Check in VIP QR badge',
  mutates: true,
  policy: {
    minRole: 'team',
    requireDryRunBeforeExecute: true,
    auditClassification: 'GATE_CHECK_IN',
    plane: 'plane-2',
  },
  input: AttendeeCheckInQrInputSchema,
  output: AttendeeCheckInQrOutputSchema,

  async dryRun(input: AttendeeCheckInQrInput, ctx: ToolContext<EventSlicePorts>): Promise<DryRunReceipt> {
    const res = await ctx.ports.eventRepo.findReservation(input.reservationId);
    if (!res) {
      throw new TaacError(
        TAAC_ERROR_CODES.ERR_TOOL_NOT_FOUND,
        `Reservation '${input.reservationId}' not found`,
        404
      );
    }
    const badgeValid = await ctx.ports.qrBadgePort.isBadgeValid(input.badgeQrBlob);
    if (!badgeValid || res.badgeQrBlob !== input.badgeQrBlob) {
      throw new TaacError(
        TAAC_ERROR_CODES.ERR_INPUT_VALIDATION_FAILED,
        `Badge QR handle '${input.badgeQrBlob}' is invalid or voided for reservation '${input.reservationId}'`,
        400
      );
    }
    const preconditionStateHash = await ctx.computeStateHash(input);
    return {
      canExecute: true,
      riskLevel: 'low',
      reversible: true,
      preconditionStateHash,
      summary: `Check in reservation ${res.reservationId} (${res.seatCode}) at ${input.gateCode}`,
      diff: {
        before: { reservationId: res.reservationId, status: res.status },
        after: { reservationId: res.reservationId, status: 'CHECKED_IN', gateCode: input.gateCode },
      },
    };
  },

  async execute(input: AttendeeCheckInQrInput, ctx: ToolContext<EventSlicePorts>) {
    const res = await ctx.ports.eventRepo.findReservation(input.reservationId);
    if (!res) {
      throw new TaacError(
        TAAC_ERROR_CODES.ERR_TOOL_NOT_FOUND,
        `Reservation '${input.reservationId}' not found`,
        404
      );
    }
    const badgeValid = await ctx.ports.qrBadgePort.isBadgeValid(input.badgeQrBlob);
    if (!badgeValid || res.badgeQrBlob !== input.badgeQrBlob) {
      throw new TaacError(
        TAAC_ERROR_CODES.ERR_INPUT_VALIDATION_FAILED,
        `Badge QR handle '${input.badgeQrBlob}' is invalid or voided`,
        400
      );
    }

    const checkedInAtIso = ctx.nowIso();
    const updated = await ctx.ports.eventRepo.markCheckedIn(input.reservationId, checkedInAtIso);

    return {
      data: {
        reservationId: updated.reservationId,
        eventId: updated.eventId,
        seatCode: updated.seatCode,
        gateCode: input.gateCode,
        badgeQrBlob: updated.badgeQrBlob,
        status: 'CHECKED_IN',
        checkedInAtIso,
      },
      undoPayload: { reservationId: updated.reservationId },
    };
  },

  async undo(undoPayload: { reservationId: string }, ctx: ToolContext<EventSlicePorts>) {
    await ctx.ports.eventRepo.revertCheckIn(undoPayload.reservationId);
  },

  goldenTests: [
    {
      name: 'checks-in-vip-qr-badge-and-reverts-on-undo',
      mockPorts: () => createGoldenMockEventPorts('with-reservation'),
      input: {
        reservationId: 'res_golden_vip_01',
        badgeQrBlob: getGoldenReservationBlobHandle(),
        gateCode: 'ROYAL-GATE-1',
      },
      expectOutput: (out) => out.status === 'CHECKED_IN' && out.seatCode === 'VIP-A01',
      verifyUndo: true,
    },
  ],
});

/* ========================================================================= */
/* 4. ticket.refund                                                          */
/* ========================================================================= */

export const TicketRefundInputSchema = z.object({
  reservationId: z.string().min(3).max(64).describe('VIP reservation ID to refund'),
  reason: z.string().min(3).max(200).describe('Operational refund reason'),
});

export const TicketRefundOutputSchema = z.object({
  reservationId: z.string(),
  eventId: z.string(),
  releasedSeatCode: z.string(),
  refundedHalalas: z.number().int(),
  status: z.enum(['REFUNDED']),
  refundedAtIso: z.string(),
});

export type TicketRefundInput = z.infer<typeof TicketRefundInputSchema>;
export type TicketRefundOutput = z.infer<typeof TicketRefundOutputSchema>;

interface TicketRefundUndoPayload {
  reservationId: string;
  badgeQrBlob: string;
  badgePayload: QrBadgePayload;
  previousStatus: 'ACTIVE' | 'CHECKED_IN';
  previousCheckedInIso: string | null;
}

export const ticketRefundTool = defineTool<TicketRefundInput, TicketRefundOutput, EventSlicePorts>({
  id: 'ticket.refund',
  version: '1.0.0',
  summary: 'Refund VIP seat ticket',
  mutates: true,
  policy: {
    minRole: 'team',
    requireDryRunBeforeExecute: true,
    auditClassification: 'TICKET_REFUND',
    plane: 'plane-2',
  },
  input: TicketRefundInputSchema,
  output: TicketRefundOutputSchema,

  async dryRun(input: TicketRefundInput, ctx: ToolContext<EventSlicePorts>): Promise<DryRunReceipt> {
    const res = await ctx.ports.eventRepo.findReservation(input.reservationId);
    if (!res) {
      throw new TaacError(
        TAAC_ERROR_CODES.ERR_TOOL_NOT_FOUND,
        `Reservation '${input.reservationId}' not found`,
        404
      );
    }
    if (res.status === 'REFUNDED') {
      throw new TaacError(
        TAAC_ERROR_CODES.ERR_IDEMPOTENCY_CONFLICT,
        `Reservation '${input.reservationId}' is already refunded`,
        409
      );
    }
    const preconditionStateHash = await ctx.computeStateHash(input);
    return {
      canExecute: true,
      riskLevel: 'high',
      reversible: true,
      preconditionStateHash,
      summary: `Refund VIP seat ${res.seatCode} (${(res.priceHalalas / 100).toFixed(2)} SAR)`,
      diff: {
        before: { reservationId: res.reservationId, seatCode: res.seatCode, status: res.status },
        after: {
          reservationId: res.reservationId,
          seatCode: res.seatCode,
          status: 'REFUNDED',
          seatReleased: true,
          refundedHalalas: res.priceHalalas,
        },
      },
    };
  },

  async execute(input: TicketRefundInput, ctx: ToolContext<EventSlicePorts>) {
    const before = await ctx.ports.eventRepo.findReservation(input.reservationId);
    if (!before) {
      throw new TaacError(
        TAAC_ERROR_CODES.ERR_TOOL_NOT_FOUND,
        `Reservation '${input.reservationId}' not found`,
        404
      );
    }
    if (before.status === 'REFUNDED') {
      throw new TaacError(
        TAAC_ERROR_CODES.ERR_IDEMPOTENCY_CONFLICT,
        `Reservation '${input.reservationId}' is already refunded`,
        409
      );
    }

    const refundedAtIso = ctx.nowIso();
    const updated = await ctx.ports.eventRepo.markRefunded(input.reservationId, refundedAtIso);
    await ctx.ports.qrBadgePort.invalidateBadge(before.badgeQrBlob);

    const undoPayload: TicketRefundUndoPayload = {
      reservationId: before.reservationId,
      badgeQrBlob: before.badgeQrBlob,
      badgePayload: {
        reservationId: before.reservationId,
        eventId: before.eventId,
        seatCode: before.seatCode,
        issuedAtIso: before.reservedAtIso,
      },
      previousStatus: before.status,
      previousCheckedInIso: before.checkedInAtIso,
    };

    return {
      data: {
        reservationId: updated.reservationId,
        eventId: updated.eventId,
        releasedSeatCode: updated.seatCode,
        refundedHalalas: updated.priceHalalas,
        status: 'REFUNDED',
        refundedAtIso,
      },
      undoPayload,
    };
  },

  async undo(undoPayload: TicketRefundUndoPayload, ctx: ToolContext<EventSlicePorts>) {
    await ctx.ports.eventRepo.revertRefund(
      undoPayload.reservationId,
      undoPayload.previousStatus,
      undoPayload.previousCheckedInIso
    );
    await ctx.ports.qrBadgePort.restoreBadge(undoPayload.badgeQrBlob, undoPayload.badgePayload);
  },

  goldenTests: [
    {
      name: 'refunds-vip-ticket-frees-seat-and-restores-on-undo',
      mockPorts: () => createGoldenMockEventPorts('with-reservation'),
      input: {
        reservationId: 'res_golden_vip_01',
        reason: 'Attendee schedule change',
      },
      expectOutput: (out) =>
        out.status === 'REFUNDED' &&
        out.releasedSeatCode === 'VIP-A01' &&
        out.refundedHalalas === 250_000,
      verifyUndo: true,
    },
  ],
});

/* ========================================================================= */
/* 5. guest.exportManifest                                                   */
/* ========================================================================= */

export const GuestExportManifestInputSchema = z.object({
  eventId: z.string().min(3).max(64).describe('Event identifier to audit'),
});

export const GuestManifestEntrySchema = z.object({
  reservationId: z.string(),
  seatCode: z.string(),
  attendeeName: pii(z.string(), { category: 'name' }),
  nationalId: pii(z.string(), { category: 'saudi_national_id' }),
  phone: pii(z.string(), { category: 'phone' }),
  email: pii(z.string(), { category: 'email' }),
  badgeQrBlob: z.string().regex(BLOB_HANDLE_REGEX),
  status: z.enum(['ACTIVE', 'CHECKED_IN', 'REFUNDED']),
});

export const GuestExportManifestOutputSchema = z.object({
  eventId: z.string(),
  title: z.string(),
  venue: z.string(),
  totalVipSeats: z.number().int(),
  availableVipSeats: z.number().int(),
  reservedVipCount: z.number().int(),
  checkedInVipCount: z.number().int(),
  refundedVipCount: z.number().int(),
  netRevenueHalalas: z.number().int(),
  guests: z.array(GuestManifestEntrySchema),
});

export type GuestExportManifestInput = z.infer<typeof GuestExportManifestInputSchema>;
export type GuestExportManifestOutput = z.infer<typeof GuestExportManifestOutputSchema>;

export const guestExportManifestTool = defineTool<
  GuestExportManifestInput,
  GuestExportManifestOutput,
  EventSlicePorts
>({
  id: 'guest.exportManifest',
  version: '1.0.0',
  summary: 'Export event guest manifest',
  mutates: false,
  policy: {
    minRole: 'auditor',
    auditClassification: 'COMPLIANCE_MANIFEST_EXPORT',
    plane: 'plane-3',
  },
  input: GuestExportManifestInputSchema,
  output: GuestExportManifestOutputSchema,

  async execute(input: GuestExportManifestInput, ctx: ToolContext<EventSlicePorts>) {
    const event = await ctx.ports.eventRepo.findEvent(input.eventId);
    if (!event) {
      throw new TaacError(
        TAAC_ERROR_CODES.ERR_TOOL_NOT_FOUND,
        `Event '${input.eventId}' not found`,
        404
      );
    }

    const seats = await ctx.ports.eventRepo.listSeats(input.eventId);
    const reservations = await ctx.ports.eventRepo.listReservations(input.eventId);

    const availableVipSeats = seats.filter((s) => s.status === 'AVAILABLE').length;
    const reservedVipCount = reservations.filter((r) => r.status === 'ACTIVE').length;
    const checkedInVipCount = reservations.filter((r) => r.status === 'CHECKED_IN').length;
    const refundedVipCount = reservations.filter((r) => r.status === 'REFUNDED').length;
    const netRevenueHalalas = reservations
      .filter((r) => r.status !== 'REFUNDED')
      .reduce((acc, r) => acc + r.priceHalalas, 0);

    return {
      data: {
        eventId: event.eventId,
        title: event.title,
        venue: event.venue,
        totalVipSeats: seats.length,
        availableVipSeats,
        reservedVipCount,
        checkedInVipCount,
        refundedVipCount,
        netRevenueHalalas,
        guests: reservations.map((r) => ({
          reservationId: r.reservationId,
          seatCode: r.seatCode,
          attendeeName: r.attendeeName,
          nationalId: r.nationalId,
          phone: r.phone,
          email: r.email,
          badgeQrBlob: r.badgeQrBlob,
          status: r.status,
        })),
      },
    };
  },

  goldenTests: [
    {
      name: 'exports-compliance-manifest-with-exact-halala-totals',
      mockPorts: () => createGoldenMockEventPorts('with-reservation'),
      input: { eventId: 'evt_riyadh_ai_01' },
      expectOutput: (out) =>
        out.totalVipSeats === 3 &&
        out.availableVipSeats === 2 &&
        out.reservedVipCount === 1 &&
        out.netRevenueHalalas === 250_000,
    },
  ],
});
