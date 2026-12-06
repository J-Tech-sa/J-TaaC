/**
 * Track 6B Slice 1 — Event Management & VIP Ticketing Domain Types
 *
 * Domain-neutral proof slice outside packages/core (preserving COV-02 & COV-03).
 */

export type SeatStatus = 'AVAILABLE' | 'RESERVED' | 'CHECKED_IN';
export type ReservationStatus = 'ACTIVE' | 'CHECKED_IN' | 'REFUNDED';

export interface EventRecord {
  readonly eventId: string;
  readonly title: string;
  readonly venue: string;
  readonly eventDateIso: string;
  readonly generalCapacity: number;
  readonly vipPriceHalalas: number;
  readonly createdAtIso: string;
}

export interface VipSeatRecord {
  readonly eventId: string;
  readonly seatCode: string;
  readonly priceHalalas: number;
  status: SeatStatus;
  reservationId: string | null;
}

export interface VipReservationRecord {
  readonly reservationId: string;
  readonly eventId: string;
  readonly seatCode: string;
  readonly attendeeName: string;
  readonly nationalId: string;
  readonly phone: string;
  readonly email: string;
  readonly priceHalalas: number;
  readonly badgeQrBlob: string;
  status: ReservationStatus;
  readonly reservedAtIso: string;
  checkedInAtIso: string | null;
  refundedAtIso: string | null;
}

export interface QrBadgePayload {
  readonly reservationId: string;
  readonly eventId: string;
  readonly seatCode: string;
  readonly issuedAtIso: string;
}
