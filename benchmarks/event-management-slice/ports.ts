/**
 * Track 6B Slice 1 — Event Management & VIP Ticketing Typed Ports
 *
 * Strict Port Injection: Zero global database or filesystem singletons inside tools.
 * Provides both InMemoryEventPorts (boot goldenTests & unit suites) and
 * SqliteEventPorts (real Node 22 node:sqlite WAL persistence).
 */

import { DatabaseSync } from 'node:sqlite';
import { formatBlobHandle, canonicalizeJson, TaacError, TAAC_ERROR_CODES } from '../shared/deps.ts';
import { sha256Hex } from '../shared/metrics.ts';
import type {
  EventRecord,
  VipSeatRecord,
  VipReservationRecord,
  QrBadgePayload,
} from './types.ts';

export interface EventRepoPort {
  createEvent(event: EventRecord, vipSeatCodes: readonly string[]): Promise<void>;
  findEvent(eventId: string): Promise<EventRecord | null>;
  deleteEvent(eventId: string): Promise<void>;
  listSeats(eventId: string): Promise<VipSeatRecord[]>;
  findSeat(eventId: string, seatCode: string): Promise<VipSeatRecord | null>;
  insertReservation(record: VipReservationRecord): Promise<void>;
  findReservation(reservationId: string): Promise<VipReservationRecord | null>;
  listReservations(eventId: string): Promise<VipReservationRecord[]>;
  deleteReservationAndReleaseSeat(reservationId: string): Promise<void>;
  markCheckedIn(reservationId: string, checkedInAtIso: string): Promise<VipReservationRecord>;
  revertCheckIn(reservationId: string): Promise<void>;
  markRefunded(reservationId: string, refundedAtIso: string): Promise<VipReservationRecord>;
  revertRefund(reservationId: string, previousStatus: 'ACTIVE' | 'CHECKED_IN', previousCheckedInIso: string | null): Promise<void>;
}

export interface QrBadgeBlobPort {
  issueBadgeBlob(payload: QrBadgePayload): Promise<{ blobHandle: string; byteLength: number }>;
  isBadgeValid(blobHandle: string): Promise<boolean>;
  invalidateBadge(blobHandle: string): Promise<void>;
  restoreBadge(blobHandle: string, payload: QrBadgePayload): Promise<void>;
}

export interface EventSlicePorts {
  readonly eventRepo: EventRepoPort;
  readonly qrBadgePort: QrBadgeBlobPort;
  computeStateHash(input?: unknown): Promise<string>;
}

function encodeBinaryQrBadgeFrame(payload: QrBadgePayload): Buffer {
  // Deterministic TLV-framed binary gate pass (zero raw citizen PII stored inside QR bytes)
  const fields = [
    Buffer.from(payload.eventId, 'utf8'),
    Buffer.from(payload.seatCode, 'utf8'),
    Buffer.from(payload.reservationId, 'utf8'),
    Buffer.from(payload.issuedAtIso, 'utf8'),
  ];
  const chunks: Buffer[] = [Buffer.from([0x4a, 0x45, 0x56, 0x54, 0x01])]; // Magic "JEVT" v1
  for (let i = 0; i < fields.length; i++) {
    const val = fields[i]!;
    chunks.push(Buffer.from([i + 1, val.length]));
    chunks.push(val);
  }
  return Buffer.concat(chunks);
}

export class InMemoryEventPorts implements EventSlicePorts {
  private readonly events = new Map<string, EventRecord>();
  private readonly seats = new Map<string, VipSeatRecord>();
  private readonly reservations = new Map<string, VipReservationRecord>();
  private readonly badges = new Map<string, { rawBytes: Buffer; active: boolean; payload: QrBadgePayload }>();

  public readonly eventRepo: EventRepoPort = {
    createEvent: async (event, vipSeatCodes) => {
      if (this.events.has(event.eventId)) {
        throw new TaacError(
          TAAC_ERROR_CODES.ERR_IDEMPOTENCY_CONFLICT,
          `Event '${event.eventId}' already exists`,
          409
        );
      }
      this.events.set(event.eventId, { ...event });
      for (const code of vipSeatCodes) {
        this.seats.set(`${event.eventId}::${code}`, {
          eventId: event.eventId,
          seatCode: code,
          priceHalalas: event.vipPriceHalalas,
          status: 'AVAILABLE',
          reservationId: null,
        });
      }
    },

    findEvent: async (eventId) => {
      const e = this.events.get(eventId);
      return e ? { ...e } : null;
    },

    deleteEvent: async (eventId) => {
      this.events.delete(eventId);
      for (const key of Array.from(this.seats.keys())) {
        if (key.startsWith(`${eventId}::`)) {
          this.seats.delete(key);
        }
      }
      for (const [resId, res] of this.reservations.entries()) {
        if (res.eventId === eventId) {
          this.badges.delete(res.badgeQrBlob);
          this.reservations.delete(resId);
        }
      }
    },

    listSeats: async (eventId) => {
      const out: VipSeatRecord[] = [];
      for (const s of this.seats.values()) {
        if (s.eventId === eventId) out.push({ ...s });
      }
      return out.sort((a, b) => a.seatCode.localeCompare(b.seatCode));
    },

    findSeat: async (eventId, seatCode) => {
      const s = this.seats.get(`${eventId}::${seatCode}`);
      return s ? { ...s } : null;
    },

    insertReservation: async (record) => {
      const seatKey = `${record.eventId}::${record.seatCode}`;
      const seat = this.seats.get(seatKey);
      if (!seat) {
        throw new TaacError(
          TAAC_ERROR_CODES.ERR_TOOL_NOT_FOUND,
          `VIP seat '${record.seatCode}' does not exist for event '${record.eventId}'`,
          404
        );
      }
      if (seat.status !== 'AVAILABLE') {
        throw new TaacError(
          TAAC_ERROR_CODES.ERR_DRYRUN_STATE_DRIFT,
          `VIP seat '${record.seatCode}' is already ${seat.status}`,
          409
        );
      }
      seat.status = 'RESERVED';
      seat.reservationId = record.reservationId;
      this.reservations.set(record.reservationId, { ...record });
    },

    findReservation: async (reservationId) => {
      const r = this.reservations.get(reservationId);
      return r ? { ...r } : null;
    },

    listReservations: async (eventId) => {
      const out: VipReservationRecord[] = [];
      for (const r of this.reservations.values()) {
        if (r.eventId === eventId) out.push({ ...r });
      }
      return out.sort((a, b) => a.reservationId.localeCompare(b.reservationId));
    },

    deleteReservationAndReleaseSeat: async (reservationId) => {
      const res = this.reservations.get(reservationId);
      if (!res) return;
      const seat = this.seats.get(`${res.eventId}::${res.seatCode}`);
      if (seat && seat.reservationId === reservationId) {
        seat.status = 'AVAILABLE';
        seat.reservationId = null;
      }
      this.badges.delete(res.badgeQrBlob);
      this.reservations.delete(reservationId);
    },

    markCheckedIn: async (reservationId, checkedInAtIso) => {
      const res = this.reservations.get(reservationId);
      if (!res) {
        throw new TaacError(TAAC_ERROR_CODES.ERR_TOOL_NOT_FOUND, `Reservation '${reservationId}' not found`, 404);
      }
      if (res.status !== 'ACTIVE') {
        throw new TaacError(
          TAAC_ERROR_CODES.ERR_IDEMPOTENCY_CONFLICT,
          `Reservation '${reservationId}' cannot check in from status '${res.status}'`,
          409
        );
      }
      res.status = 'CHECKED_IN';
      res.checkedInAtIso = checkedInAtIso;
      const seat = this.seats.get(`${res.eventId}::${res.seatCode}`);
      if (seat) {
        seat.status = 'CHECKED_IN';
      }
      return { ...res };
    },

    revertCheckIn: async (reservationId) => {
      const res = this.reservations.get(reservationId);
      if (!res) return;
      res.status = 'ACTIVE';
      res.checkedInAtIso = null;
      const seat = this.seats.get(`${res.eventId}::${res.seatCode}`);
      if (seat && seat.reservationId === reservationId) {
        seat.status = 'RESERVED';
      }
    },

    markRefunded: async (reservationId, refundedAtIso) => {
      const res = this.reservations.get(reservationId);
      if (!res) {
        throw new TaacError(TAAC_ERROR_CODES.ERR_TOOL_NOT_FOUND, `Reservation '${reservationId}' not found`, 404);
      }
      if (res.status === 'REFUNDED') {
        throw new TaacError(
          TAAC_ERROR_CODES.ERR_IDEMPOTENCY_CONFLICT,
          `Reservation '${reservationId}' is already refunded`,
          409
        );
      }
      res.status = 'REFUNDED';
      res.refundedAtIso = refundedAtIso;
      const seat = this.seats.get(`${res.eventId}::${res.seatCode}`);
      if (seat && seat.reservationId === reservationId) {
        seat.status = 'AVAILABLE';
        seat.reservationId = null;
      }
      return { ...res };
    },

    revertRefund: async (reservationId, previousStatus, previousCheckedInIso) => {
      const res = this.reservations.get(reservationId);
      if (!res) return;
      const seat = this.seats.get(`${res.eventId}::${res.seatCode}`);
      if (seat && seat.status !== 'AVAILABLE') {
        throw new TaacError(
          TAAC_ERROR_CODES.ERR_DRYRUN_STATE_DRIFT,
          `Cannot restore refunded ticket: seat '${res.seatCode}' was re-booked`,
          409
        );
      }
      res.status = previousStatus;
      res.checkedInAtIso = previousCheckedInIso;
      res.refundedAtIso = null;
      if (seat) {
        seat.status = previousStatus === 'CHECKED_IN' ? 'CHECKED_IN' : 'RESERVED';
        seat.reservationId = reservationId;
      }
    },
  };

  public readonly qrBadgePort: QrBadgeBlobPort = {
    issueBadgeBlob: async (payload) => {
      const bytes = encodeBinaryQrBadgeFrame(payload);
      const digest = sha256Hex(bytes);
      const blobHandle = formatBlobHandle(digest);
      this.badges.set(blobHandle, { rawBytes: bytes, active: true, payload });
      return { blobHandle, byteLength: bytes.length };
    },

    isBadgeValid: async (blobHandle) => {
      const entry = this.badges.get(blobHandle);
      return Boolean(entry && entry.active);
    },

    invalidateBadge: async (blobHandle) => {
      const entry = this.badges.get(blobHandle);
      if (entry) {
        entry.active = false;
      }
    },

    restoreBadge: async (blobHandle, payload) => {
      const existing = this.badges.get(blobHandle);
      if (existing) {
        existing.active = true;
      } else {
        const bytes = encodeBinaryQrBadgeFrame(payload);
        this.badges.set(blobHandle, { rawBytes: bytes, active: true, payload });
      }
    },
  };

  async computeStateHash(_input?: unknown): Promise<string> {
    const snapshot = {
      events: Array.from(this.events.values()).sort((a, b) => a.eventId.localeCompare(b.eventId)),
      seats: Array.from(this.seats.values()).sort((a, b) =>
        `${a.eventId}:${a.seatCode}`.localeCompare(`${b.eventId}:${b.seatCode}`)
      ),
      reservations: Array.from(this.reservations.values()).sort((a, b) =>
        a.reservationId.localeCompare(b.reservationId)
      ),
      activeBadges: Array.from(this.badges.entries())
        .filter(([, v]) => v.active)
        .map(([k]) => k)
        .sort(),
    };
    return `sha256:${sha256Hex(canonicalizeJson(snapshot))}`;
  }
}

export class SqliteEventPorts implements EventSlicePorts {
  public readonly db: DatabaseSync;
  private closed = false;

  constructor(dbPath = ':memory:') {
    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA synchronous = NORMAL;');
    this.db.exec('PRAGMA busy_timeout = 5000;');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS events (
        event_id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        venue TEXT NOT NULL,
        event_date_iso TEXT NOT NULL,
        general_capacity INTEGER NOT NULL,
        vip_price_halalas INTEGER NOT NULL,
        created_at_iso TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS vip_seats (
        event_id TEXT NOT NULL,
        seat_code TEXT NOT NULL,
        price_halalas INTEGER NOT NULL,
        status TEXT NOT NULL,
        reservation_id TEXT,
        PRIMARY KEY (event_id, seat_code)
      );

      CREATE TABLE IF NOT EXISTS vip_reservations (
        reservation_id TEXT PRIMARY KEY,
        event_id TEXT NOT NULL,
        seat_code TEXT NOT NULL,
        attendee_name TEXT NOT NULL,
        national_id TEXT NOT NULL,
        phone TEXT NOT NULL,
        email TEXT NOT NULL,
        price_halalas INTEGER NOT NULL,
        badge_qr_blob TEXT NOT NULL,
        status TEXT NOT NULL,
        reserved_at_iso TEXT NOT NULL,
        checked_in_at_iso TEXT,
        refunded_at_iso TEXT
      );

      CREATE TABLE IF NOT EXISTS qr_blobs (
        blob_handle TEXT PRIMARY KEY,
        byte_length INTEGER NOT NULL,
        active INTEGER NOT NULL
      );
    `);
  }

  public readonly eventRepo: EventRepoPort = {
    createEvent: async (event, vipSeatCodes) => {
      const existing = this.db
        .prepare('SELECT event_id FROM events WHERE event_id = ?')
        .get(event.eventId);
      if (existing) {
        throw new TaacError(
          TAAC_ERROR_CODES.ERR_IDEMPOTENCY_CONFLICT,
          `Event '${event.eventId}' already exists`,
          409
        );
      }
      this.db.exec('BEGIN IMMEDIATE;');
      try {
        this.db
          .prepare(
            `INSERT INTO events (event_id, title, venue, event_date_iso, general_capacity, vip_price_halalas, created_at_iso)
             VALUES (?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            event.eventId,
            event.title,
            event.venue,
            event.eventDateIso,
            event.generalCapacity,
            event.vipPriceHalalas,
            event.createdAtIso
          );
        const seatStmt = this.db.prepare(
          `INSERT INTO vip_seats (event_id, seat_code, price_halalas, status, reservation_id)
           VALUES (?, ?, ?, 'AVAILABLE', NULL)`
        );
        for (const code of vipSeatCodes) {
          seatStmt.run(event.eventId, code, event.vipPriceHalalas);
        }
        this.db.exec('COMMIT;');
      } catch (err) {
        this.db.exec('ROLLBACK;');
        throw err;
      }
    },

    findEvent: async (eventId) => {
      const row = this.db
        .prepare('SELECT * FROM events WHERE event_id = ?')
        .get(eventId) as Record<string, unknown> | undefined;
      if (!row) return null;
      return {
        eventId: String(row.event_id),
        title: String(row.title),
        venue: String(row.venue),
        eventDateIso: String(row.event_date_iso),
        generalCapacity: Number(row.general_capacity),
        vipPriceHalalas: Number(row.vip_price_halalas),
        createdAtIso: String(row.created_at_iso),
      };
    },

    deleteEvent: async (eventId) => {
      this.db.exec('BEGIN IMMEDIATE;');
      try {
        const resRows = this.db
          .prepare('SELECT badge_qr_blob FROM vip_reservations WHERE event_id = ?')
          .all(eventId) as Array<{ badge_qr_blob: string }>;
        for (const r of resRows) {
          this.db.prepare('DELETE FROM qr_blobs WHERE blob_handle = ?').run(r.badge_qr_blob);
        }
        this.db.prepare('DELETE FROM vip_reservations WHERE event_id = ?').run(eventId);
        this.db.prepare('DELETE FROM vip_seats WHERE event_id = ?').run(eventId);
        this.db.prepare('DELETE FROM events WHERE event_id = ?').run(eventId);
        this.db.exec('COMMIT;');
      } catch (err) {
        this.db.exec('ROLLBACK;');
        throw err;
      }
    },

    listSeats: async (eventId) => {
      const rows = this.db
        .prepare('SELECT * FROM vip_seats WHERE event_id = ? ORDER BY seat_code ASC')
        .all(eventId) as Array<Record<string, unknown>>;
      return rows.map((r) => ({
        eventId: String(r.event_id),
        seatCode: String(r.seat_code),
        priceHalalas: Number(r.price_halalas),
        status: r.status as VipSeatRecord['status'],
        reservationId: r.reservation_id != null ? String(r.reservation_id) : null,
      }));
    },

    findSeat: async (eventId, seatCode) => {
      const r = this.db
        .prepare('SELECT * FROM vip_seats WHERE event_id = ? AND seat_code = ?')
        .get(eventId, seatCode) as Record<string, unknown> | undefined;
      if (!r) return null;
      return {
        eventId: String(r.event_id),
        seatCode: String(r.seat_code),
        priceHalalas: Number(r.price_halalas),
        status: r.status as VipSeatRecord['status'],
        reservationId: r.reservation_id != null ? String(r.reservation_id) : null,
      };
    },

    insertReservation: async (record) => {
      this.db.exec('BEGIN IMMEDIATE;');
      try {
        const res = this.db
          .prepare(
            `UPDATE vip_seats SET status = 'RESERVED', reservation_id = ?
             WHERE event_id = ? AND seat_code = ? AND status = 'AVAILABLE'`
          )
          .run(record.reservationId, record.eventId, record.seatCode);
        if (Number(res.changes) !== 1) {
          throw new TaacError(
            TAAC_ERROR_CODES.ERR_DRYRUN_STATE_DRIFT,
            `VIP seat '${record.seatCode}' is unavailable or already reserved`,
            409
          );
        }
        this.db
          .prepare(
            `INSERT INTO vip_reservations (
               reservation_id, event_id, seat_code, attendee_name, national_id, phone, email,
               price_halalas, badge_qr_blob, status, reserved_at_iso, checked_in_at_iso, refunded_at_iso
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            record.reservationId,
            record.eventId,
            record.seatCode,
            record.attendeeName,
            record.nationalId,
            record.phone,
            record.email,
            record.priceHalalas,
            record.badgeQrBlob,
            record.status,
            record.reservedAtIso,
            record.checkedInAtIso,
            record.refundedAtIso
          );
        this.db.exec('COMMIT;');
      } catch (err) {
        this.db.exec('ROLLBACK;');
        throw err;
      }
    },

    findReservation: async (reservationId) => {
      const r = this.db
        .prepare('SELECT * FROM vip_reservations WHERE reservation_id = ?')
        .get(reservationId) as Record<string, unknown> | undefined;
      if (!r) return null;
      return mapReservationRow(r);
    },

    listReservations: async (eventId) => {
      const rows = this.db
        .prepare('SELECT * FROM vip_reservations WHERE event_id = ? ORDER BY reservation_id ASC')
        .all(eventId) as Array<Record<string, unknown>>;
      return rows.map(mapReservationRow);
    },

    deleteReservationAndReleaseSeat: async (reservationId) => {
      const res = await this.eventRepo.findReservation(reservationId);
      if (!res) return;
      this.db.exec('BEGIN IMMEDIATE;');
      try {
        this.db
          .prepare(
            `UPDATE vip_seats SET status = 'AVAILABLE', reservation_id = NULL
             WHERE event_id = ? AND seat_code = ? AND reservation_id = ?`
          )
          .run(res.eventId, res.seatCode, reservationId);
        this.db.prepare('DELETE FROM qr_blobs WHERE blob_handle = ?').run(res.badgeQrBlob);
        this.db.prepare('DELETE FROM vip_reservations WHERE reservation_id = ?').run(reservationId);
        this.db.exec('COMMIT;');
      } catch (err) {
        this.db.exec('ROLLBACK;');
        throw err;
      }
    },

    markCheckedIn: async (reservationId, checkedInAtIso) => {
      const res = await this.eventRepo.findReservation(reservationId);
      if (!res) {
        throw new TaacError(TAAC_ERROR_CODES.ERR_TOOL_NOT_FOUND, `Reservation '${reservationId}' not found`, 404);
      }
      if (res.status !== 'ACTIVE') {
        throw new TaacError(
          TAAC_ERROR_CODES.ERR_IDEMPOTENCY_CONFLICT,
          `Reservation '${reservationId}' cannot check in from status '${res.status}'`,
          409
        );
      }
      this.db.exec('BEGIN IMMEDIATE;');
      try {
        this.db
          .prepare(`UPDATE vip_reservations SET status = 'CHECKED_IN', checked_in_at_iso = ? WHERE reservation_id = ?`)
          .run(checkedInAtIso, reservationId);
        this.db
          .prepare(`UPDATE vip_seats SET status = 'CHECKED_IN' WHERE event_id = ? AND seat_code = ?`)
          .run(res.eventId, res.seatCode);
        this.db.exec('COMMIT;');
      } catch (err) {
        this.db.exec('ROLLBACK;');
        throw err;
      }
      return (await this.eventRepo.findReservation(reservationId))!;
    },

    revertCheckIn: async (reservationId) => {
      const res = await this.eventRepo.findReservation(reservationId);
      if (!res) return;
      this.db.exec('BEGIN IMMEDIATE;');
      try {
        this.db
          .prepare(`UPDATE vip_reservations SET status = 'ACTIVE', checked_in_at_iso = NULL WHERE reservation_id = ?`)
          .run(reservationId);
        this.db
          .prepare(`UPDATE vip_seats SET status = 'RESERVED' WHERE event_id = ? AND seat_code = ? AND reservation_id = ?`)
          .run(res.eventId, res.seatCode, reservationId);
        this.db.exec('COMMIT;');
      } catch (err) {
        this.db.exec('ROLLBACK;');
        throw err;
      }
    },

    markRefunded: async (reservationId, refundedAtIso) => {
      const res = await this.eventRepo.findReservation(reservationId);
      if (!res) {
        throw new TaacError(TAAC_ERROR_CODES.ERR_TOOL_NOT_FOUND, `Reservation '${reservationId}' not found`, 404);
      }
      if (res.status === 'REFUNDED') {
        throw new TaacError(
          TAAC_ERROR_CODES.ERR_IDEMPOTENCY_CONFLICT,
          `Reservation '${reservationId}' is already refunded`,
          409
        );
      }
      this.db.exec('BEGIN IMMEDIATE;');
      try {
        this.db
          .prepare(`UPDATE vip_reservations SET status = 'REFUNDED', refunded_at_iso = ? WHERE reservation_id = ?`)
          .run(refundedAtIso, reservationId);
        this.db
          .prepare(
            `UPDATE vip_seats SET status = 'AVAILABLE', reservation_id = NULL
             WHERE event_id = ? AND seat_code = ? AND reservation_id = ?`
          )
          .run(res.eventId, res.seatCode, reservationId);
        this.db.exec('COMMIT;');
      } catch (err) {
        this.db.exec('ROLLBACK;');
        throw err;
      }
      return (await this.eventRepo.findReservation(reservationId))!;
    },

    revertRefund: async (reservationId, previousStatus, previousCheckedInIso) => {
      const res = await this.eventRepo.findReservation(reservationId);
      if (!res) return;
      this.db.exec('BEGIN IMMEDIATE;');
      try {
        const seatUpdate = this.db
          .prepare(
            `UPDATE vip_seats SET status = ?, reservation_id = ?
             WHERE event_id = ? AND seat_code = ? AND status = 'AVAILABLE'`
          )
          .run(previousStatus === 'CHECKED_IN' ? 'CHECKED_IN' : 'RESERVED', reservationId, res.eventId, res.seatCode);
        if (Number(seatUpdate.changes) !== 1) {
          throw new TaacError(
            TAAC_ERROR_CODES.ERR_DRYRUN_STATE_DRIFT,
            `Seat '${res.seatCode}' is no longer available`,
            409
          );
        }
        this.db
          .prepare(
            `UPDATE vip_reservations SET status = ?, checked_in_at_iso = ?, refunded_at_iso = NULL
             WHERE reservation_id = ?`
          )
          .run(previousStatus, previousCheckedInIso, reservationId);
        this.db.exec('COMMIT;');
      } catch (err) {
        this.db.exec('ROLLBACK;');
        throw err;
      }
    },
  };

  public readonly qrBadgePort: QrBadgeBlobPort = {
    issueBadgeBlob: async (payload) => {
      const bytes = encodeBinaryQrBadgeFrame(payload);
      const blobHandle = formatBlobHandle(sha256Hex(bytes));
      this.db
        .prepare(
          `INSERT INTO qr_blobs (blob_handle, byte_length, active) VALUES (?, ?, 1)
           ON CONFLICT(blob_handle) DO UPDATE SET active = 1`
        )
        .run(blobHandle, bytes.length);
      return { blobHandle, byteLength: bytes.length };
    },

    isBadgeValid: async (blobHandle) => {
      const row = this.db
        .prepare('SELECT active FROM qr_blobs WHERE blob_handle = ?')
        .get(blobHandle) as { active?: number } | undefined;
      return row?.active === 1;
    },

    invalidateBadge: async (blobHandle) => {
      this.db.prepare('UPDATE qr_blobs SET active = 0 WHERE blob_handle = ?').run(blobHandle);
    },

    restoreBadge: async (blobHandle, payload) => {
      const bytes = encodeBinaryQrBadgeFrame(payload);
      this.db
        .prepare(
          `INSERT INTO qr_blobs (blob_handle, byte_length, active) VALUES (?, ?, 1)
           ON CONFLICT(blob_handle) DO UPDATE SET active = 1`
        )
        .run(blobHandle, bytes.length);
    },
  };

  async computeStateHash(_input?: unknown): Promise<string> {
    const events = this.db.prepare('SELECT * FROM events ORDER BY event_id ASC').all();
    const seats = this.db
      .prepare('SELECT * FROM vip_seats ORDER BY event_id ASC, seat_code ASC')
      .all();
    const reservations = this.db
      .prepare('SELECT * FROM vip_reservations ORDER BY reservation_id ASC')
      .all();
    const activeBadges = (
      this.db.prepare('SELECT blob_handle FROM qr_blobs WHERE active = 1 ORDER BY blob_handle ASC').all() as Array<{
        blob_handle: string;
      }>
    ).map((r) => r.blob_handle);

    return `sha256:${sha256Hex(canonicalizeJson({ events, seats, reservations, activeBadges }))}`;
  }

  close(): void {
    if (!this.closed) {
      this.closed = true;
      this.db.close();
    }
  }
}

function mapReservationRow(r: Record<string, unknown>): VipReservationRecord {
  return {
    reservationId: String(r.reservation_id),
    eventId: String(r.event_id),
    seatCode: String(r.seat_code),
    attendeeName: String(r.attendee_name),
    nationalId: String(r.national_id),
    phone: String(r.phone),
    email: String(r.email),
    priceHalalas: Number(r.price_halalas),
    badgeQrBlob: String(r.badge_qr_blob),
    status: r.status as VipReservationRecord['status'],
    reservedAtIso: String(r.reserved_at_iso),
    checkedInAtIso: r.checked_in_at_iso != null ? String(r.checked_in_at_iso) : null,
    refundedAtIso: r.refunded_at_iso != null ? String(r.refunded_at_iso) : null,
  };
}

/**
 * Factory creating pre-seeded mock ports for boot-time goldenTests verification.
 */
export function createGoldenMockEventPorts(mode: 'empty' | 'with-event' | 'with-reservation'): InMemoryEventPorts {
  const ports = new InMemoryEventPorts();
  if (mode === 'empty') {
    return ports;
  }

  const baseEvent: EventRecord = {
    eventId: 'evt_riyadh_ai_01',
    title: 'Riyadh Sovereign Systems Summit',
    venue: 'KAICC Main Hall',
    eventDateIso: '2026-12-01T09:00:00.000Z',
    generalCapacity: 1200,
    vipPriceHalalas: 250_000,
    createdAtIso: '2026-11-01T08:00:00.000Z',
  };

  // Synchronously kick off deterministic in-memory seeding
  void ports.eventRepo.createEvent(baseEvent, ['VIP-A01', 'VIP-A02', 'VIP-A03']);

  if (mode === 'with-reservation') {
    const issuedAtIso = '2026-11-02T10:00:00.000Z';
    const badgePayload: QrBadgePayload = {
      reservationId: 'res_golden_vip_01',
      eventId: 'evt_riyadh_ai_01',
      seatCode: 'VIP-A01',
      issuedAtIso,
    };
    const bytes = encodeBinaryQrBadgeFrame(badgePayload);
    const blobHandle = formatBlobHandle(sha256Hex(bytes));
    void ports.qrBadgePort.restoreBadge(blobHandle, badgePayload);
    void ports.eventRepo.insertReservation({
      reservationId: 'res_golden_vip_01',
      eventId: 'evt_riyadh_ai_01',
      seatCode: 'VIP-A01',
      attendeeName: 'ضيف تجريبي أول',
      nationalId: '1087654321',
      phone: '+966551234567',
      email: 'guest.golden@example.sa',
      priceHalalas: 250_000,
      badgeQrBlob: blobHandle,
      status: 'ACTIVE',
      reservedAtIso: issuedAtIso,
      checkedInAtIso: null,
      refundedAtIso: null,
    });
  }

  return ports;
}

export function getGoldenReservationBlobHandle(): string {
  const bytes = encodeBinaryQrBadgeFrame({
    reservationId: 'res_golden_vip_01',
    eventId: 'evt_riyadh_ai_01',
    seatCode: 'VIP-A01',
    issuedAtIso: '2026-11-02T10:00:00.000Z',
  });
  return formatBlobHandle(sha256Hex(bytes));
}
