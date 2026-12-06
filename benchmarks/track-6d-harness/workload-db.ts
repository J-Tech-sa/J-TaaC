/**
 * Track 6D — Enterprise 30-Operation Back-Office SQLite Store & Legacy OpenAPI 3.0 Spec
 *
 * Powers Control A (untouched legacy HTTP/SQLite), Treatment B1 (brownfield J-TaaC strangler),
 * and Treatment B2 (greenfield J-TaaC native app over Mode 0660 UDS) on identical workloads.
 */

import { DatabaseSync } from 'node:sqlite';
import { canonicalizeJson, TaacError, TAAC_ERROR_CODES } from '../shared/deps.ts';
import { sha256Hex } from '../shared/metrics.ts';

export interface CitizenRow {
  citizenId: string;
  fullName: string;
  nationalId: string;
  iban: string;
  phone: string;
  email: string;
  status: 'ACTIVE' | 'SUSPENDED';
}

export interface BillingInvoiceRow {
  invoiceId: string;
  citizenId: string;
  amountHalalas: number;
  creditHalalas: number;
  status: 'OPEN' | 'PAID';
}

export interface VenueSeatRow {
  eventId: string;
  seatCode: string;
  holderCitizenId: string | null;
  status: 'FREE' | 'BOOKED' | 'CHECKED_IN';
}

export interface PmoTaskRow {
  taskId: string;
  title: string;
  assigneeId: string | null;
  sprintId: string | null;
  points: number;
  status: 'OPEN' | 'DONE';
}

export interface FleetVehicleRow {
  vehicleId: string;
  plateCode: string;
  driverNationalId: string;
  fuelCostHalalas: number;
  bayStatus: 'IDLE' | 'IN_BAY';
}

export interface OpsSkuRow {
  skuId: string;
  quantity: number;
  shipmentCount: number;
}

export interface SmsOutboxRow {
  smsId: string;
  recipientPhone: string;
  body: string;
  status: 'SENT_IMMEDIATE' | 'QUEUED_OUTBOX' | 'CANCELLED';
}

export class EnterpriseOpsSqliteStore {
  public readonly db: DatabaseSync;
  private closed = false;

  constructor(dbPath = ':memory:') {
    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA synchronous = NORMAL;');
    this.db.exec('PRAGMA busy_timeout = 5000;');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS citizens (
        citizen_id TEXT PRIMARY KEY,
        full_name TEXT NOT NULL,
        national_id TEXT NOT NULL,
        iban TEXT NOT NULL,
        phone TEXT NOT NULL,
        email TEXT NOT NULL,
        status TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS billing_invoices (
        invoice_id TEXT PRIMARY KEY,
        citizen_id TEXT NOT NULL,
        amount_halalas INTEGER NOT NULL,
        credit_halalas INTEGER NOT NULL,
        status TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS venue_seats (
        event_id TEXT NOT NULL,
        seat_code TEXT NOT NULL,
        holder_citizen_id TEXT,
        status TEXT NOT NULL,
        PRIMARY KEY (event_id, seat_code)
      );

      CREATE TABLE IF NOT EXISTS pmo_tasks (
        task_id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        assignee_id TEXT,
        sprint_id TEXT,
        points INTEGER NOT NULL,
        status TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS fleet_vehicles (
        vehicle_id TEXT PRIMARY KEY,
        plate_code TEXT NOT NULL,
        driver_national_id TEXT NOT NULL,
        fuel_cost_halalas INTEGER NOT NULL,
        bay_status TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS ops_skus (
        sku_id TEXT PRIMARY KEY,
        quantity INTEGER NOT NULL,
        shipment_count INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS sms_outbox (
        sms_id TEXT PRIMARY KEY,
        recipient_phone TEXT NOT NULL,
        body TEXT NOT NULL,
        status TEXT NOT NULL
      );
    `);
  }

  seedBaselineFixtures(): void {
    this.upsertCitizen({
      citizenId: 'cit_seed_01',
      fullName: 'عميل تجريبي',
      nationalId: '1098765432',
      iban: 'SA4420000001234567891234',
      phone: '+966501234567',
      email: 'citizen.seed01@example.sa',
      status: 'ACTIVE',
    });

    this.upsertInvoice({
      invoiceId: 'binv_seed_01',
      citizenId: 'cit_seed_01',
      amountHalalas: 100_000,
      creditHalalas: 0,
      status: 'OPEN',
    });

    this.createEventSeats('vevt_seed_01', ['V-01', 'V-02', 'V-03', 'V-04']);
    this.reserveVenueSeat('vevt_seed_01', 'V-02', 'cit_seed_01');

    this.upsertTask({
      taskId: 'ptask_seed_01',
      title: 'Audit gateway policies',
      assigneeId: 'eng_01',
      sprintId: null,
      points: 5,
      status: 'OPEN',
    });

    this.upsertVehicle({
      vehicleId: 'veh_seed_01',
      plateCode: 'KSA-4821',
      driverNationalId: '1077665544',
      fuelCostHalalas: 12_000,
      bayStatus: 'IDLE',
    });

    this.upsertSku({
      skuId: 'sku_seed_01',
      quantity: 200,
      shipmentCount: 0,
    });
  }

  // --- Module 1: Citizens ---
  upsertCitizen(row: CitizenRow): void {
    this.db
      .prepare(
        `INSERT INTO citizens (citizen_id, full_name, national_id, iban, phone, email, status)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(citizen_id) DO UPDATE SET
           full_name = excluded.full_name,
           national_id = excluded.national_id,
           iban = excluded.iban,
           phone = excluded.phone,
           email = excluded.email,
           status = excluded.status`
      )
      .run(
        row.citizenId,
        row.fullName,
        row.nationalId,
        row.iban,
        row.phone,
        row.email,
        row.status
      );
  }

  getCitizen(citizenId: string): CitizenRow | null {
    const r = this.db
      .prepare('SELECT * FROM citizens WHERE citizen_id = ?')
      .get(citizenId) as Record<string, unknown> | undefined;
    if (!r) return null;
    return {
      citizenId: String(r.citizen_id),
      fullName: String(r.full_name),
      nationalId: String(r.national_id),
      iban: String(r.iban),
      phone: String(r.phone),
      email: String(r.email),
      status: r.status as CitizenRow['status'],
    };
  }

  deleteCitizen(citizenId: string): void {
    this.db.prepare('DELETE FROM citizens WHERE citizen_id = ?').run(citizenId);
  }

  countCitizens(): { total: number; active: number } {
    const total = Number(
      (this.db.prepare('SELECT COUNT(*) as c FROM citizens').get() as { c: number }).c
    );
    const active = Number(
      (
        this.db
          .prepare("SELECT COUNT(*) as c FROM citizens WHERE status = 'ACTIVE'")
          .get() as { c: number }
      ).c
    );
    return { total, active };
  }

  // --- Module 2: Billing ---
  upsertInvoice(row: BillingInvoiceRow): void {
    this.db
      .prepare(
        `INSERT INTO billing_invoices (invoice_id, citizen_id, amount_halalas, credit_halalas, status)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(invoice_id) DO UPDATE SET
           citizen_id = excluded.citizen_id,
           amount_halalas = excluded.amount_halalas,
           credit_halalas = excluded.credit_halalas,
           status = excluded.status`
      )
      .run(row.invoiceId, row.citizenId, row.amountHalalas, row.creditHalalas, row.status);
  }

  getInvoice(invoiceId: string): BillingInvoiceRow | null {
    const r = this.db
      .prepare('SELECT * FROM billing_invoices WHERE invoice_id = ?')
      .get(invoiceId) as Record<string, unknown> | undefined;
    if (!r) return null;
    return {
      invoiceId: String(r.invoice_id),
      citizenId: String(r.citizen_id),
      amountHalalas: Number(r.amount_halalas),
      creditHalalas: Number(r.credit_halalas),
      status: r.status as BillingInvoiceRow['status'],
    };
  }

  deleteInvoice(invoiceId: string): void {
    this.db.prepare('DELETE FROM billing_invoices WHERE invoice_id = ?').run(invoiceId);
  }

  getRevenueSummary(): { invoiceCount: number; netHalalas: number } {
    const row = this.db
      .prepare(
        `SELECT COUNT(*) as cnt, COALESCE(SUM(amount_halalas - credit_halalas), 0) as net
         FROM billing_invoices`
      )
      .get() as { cnt: number; net: number };
    return { invoiceCount: Number(row.cnt), netHalalas: Number(row.net) };
  }

  // --- Module 3: Venue Seats ---
  createEventSeats(eventId: string, seatCodes: readonly string[]): void {
    const stmt = this.db.prepare(
      `INSERT OR IGNORE INTO venue_seats (event_id, seat_code, holder_citizen_id, status)
       VALUES (?, ?, NULL, 'FREE')`
    );
    for (const c of seatCodes) {
      stmt.run(eventId, c);
    }
  }

  deleteEventSeats(eventId: string): void {
    this.db.prepare('DELETE FROM venue_seats WHERE event_id = ?').run(eventId);
  }

  getVenueSeat(eventId: string, seatCode: string): VenueSeatRow | null {
    const r = this.db
      .prepare('SELECT * FROM venue_seats WHERE event_id = ? AND seat_code = ?')
      .get(eventId, seatCode) as Record<string, unknown> | undefined;
    if (!r) return null;
    return {
      eventId: String(r.event_id),
      seatCode: String(r.seat_code),
      holderCitizenId: r.holder_citizen_id != null ? String(r.holder_citizen_id) : null,
      status: r.status as VenueSeatRow['status'],
    };
  }

  setVenueSeat(row: VenueSeatRow): void {
    this.db
      .prepare(
        `UPDATE venue_seats SET holder_citizen_id = ?, status = ?
         WHERE event_id = ? AND seat_code = ?`
      )
      .run(row.holderCitizenId, row.status, row.eventId, row.seatCode);
  }

  reserveVenueSeat(eventId: string, seatCode: string, citizenId: string): void {
    const res = this.db
      .prepare(
        `UPDATE venue_seats SET holder_citizen_id = ?, status = 'BOOKED'
         WHERE event_id = ? AND seat_code = ? AND status = 'FREE'`
      )
      .run(citizenId, eventId, seatCode);
    if (Number(res.changes) !== 1) {
      throw new TaacError(
        TAAC_ERROR_CODES.ERR_DRYRUN_STATE_DRIFT,
        `Seat '${seatCode}' on '${eventId}' is not FREE`,
        409
      );
    }
  }

  getVenueManifest(eventId: string): { total: number; booked: number; checkedIn: number } {
    const rows = this.db
      .prepare('SELECT status FROM venue_seats WHERE event_id = ?')
      .all(eventId) as Array<{ status: string }>;
    return {
      total: rows.length,
      booked: rows.filter((r) => r.status === 'BOOKED').length,
      checkedIn: rows.filter((r) => r.status === 'CHECKED_IN').length,
    };
  }

  // --- Module 4: PMO Tasks ---
  upsertTask(row: PmoTaskRow): void {
    this.db
      .prepare(
        `INSERT INTO pmo_tasks (task_id, title, assignee_id, sprint_id, points, status)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(task_id) DO UPDATE SET
           title = excluded.title,
           assignee_id = excluded.assignee_id,
           sprint_id = excluded.sprint_id,
           points = excluded.points,
           status = excluded.status`
      )
      .run(row.taskId, row.title, row.assigneeId, row.sprintId, row.points, row.status);
  }

  getTask(taskId: string): PmoTaskRow | null {
    const r = this.db
      .prepare('SELECT * FROM pmo_tasks WHERE task_id = ?')
      .get(taskId) as Record<string, unknown> | undefined;
    if (!r) return null;
    return {
      taskId: String(r.task_id),
      title: String(r.title),
      assigneeId: r.assignee_id != null ? String(r.assignee_id) : null,
      sprintId: r.sprint_id != null ? String(r.sprint_id) : null,
      points: Number(r.points),
      status: r.status as PmoTaskRow['status'],
    };
  }

  deleteTask(taskId: string): void {
    this.db.prepare('DELETE FROM pmo_tasks WHERE task_id = ?').run(taskId);
  }

  getPmoVelocity(): { totalTasks: number; donePoints: number } {
    const row = this.db
      .prepare(
        `SELECT COUNT(*) as cnt, COALESCE(SUM(CASE WHEN status = 'DONE' THEN points ELSE 0 END), 0) as pts
         FROM pmo_tasks`
      )
      .get() as { cnt: number; pts: number };
    return { totalTasks: Number(row.cnt), donePoints: Number(row.pts) };
  }

  // --- Module 5: Fleet ---
  upsertVehicle(row: FleetVehicleRow): void {
    this.db
      .prepare(
        `INSERT INTO fleet_vehicles (vehicle_id, plate_code, driver_national_id, fuel_cost_halalas, bay_status)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(vehicle_id) DO UPDATE SET
           plate_code = excluded.plate_code,
           driver_national_id = excluded.driver_national_id,
           fuel_cost_halalas = excluded.fuel_cost_halalas,
           bay_status = excluded.bay_status`
      )
      .run(
        row.vehicleId,
        row.plateCode,
        row.driverNationalId,
        row.fuelCostHalalas,
        row.bayStatus
      );
  }

  getVehicle(vehicleId: string): FleetVehicleRow | null {
    const r = this.db
      .prepare('SELECT * FROM fleet_vehicles WHERE vehicle_id = ?')
      .get(vehicleId) as Record<string, unknown> | undefined;
    if (!r) return null;
    return {
      vehicleId: String(r.vehicle_id),
      plateCode: String(r.plate_code),
      driverNationalId: String(r.driver_national_id),
      fuelCostHalalas: Number(r.fuel_cost_halalas),
      bayStatus: r.bay_status as FleetVehicleRow['bayStatus'],
    };
  }

  deleteVehicle(vehicleId: string): void {
    this.db.prepare('DELETE FROM fleet_vehicles WHERE vehicle_id = ?').run(vehicleId);
  }

  getFleetSummary(): { vehicleCount: number; totalFuelHalalas: number } {
    const row = this.db
      .prepare(
        `SELECT COUNT(*) as cnt, COALESCE(SUM(fuel_cost_halalas), 0) as fuel
         FROM fleet_vehicles`
      )
      .get() as { cnt: number; fuel: number };
    return { vehicleCount: Number(row.cnt), totalFuelHalalas: Number(row.fuel) };
  }

  // --- Module 6: Warehouse & Notifications ---
  upsertSku(row: OpsSkuRow): void {
    this.db
      .prepare(
        `INSERT INTO ops_skus (sku_id, quantity, shipment_count) VALUES (?, ?, ?)
         ON CONFLICT(sku_id) DO UPDATE SET quantity = excluded.quantity, shipment_count = excluded.shipment_count`
      )
      .run(row.skuId, row.quantity, row.shipmentCount);
  }

  getSku(skuId: string): OpsSkuRow | null {
    const r = this.db
      .prepare('SELECT * FROM ops_skus WHERE sku_id = ?')
      .get(skuId) as Record<string, unknown> | undefined;
    if (!r) return null;
    return {
      skuId: String(r.sku_id),
      quantity: Number(r.quantity),
      shipmentCount: Number(r.shipment_count),
    };
  }

  insertSms(row: SmsOutboxRow): void {
    this.db
      .prepare(
        `INSERT INTO sms_outbox (sms_id, recipient_phone, body, status) VALUES (?, ?, ?, ?)
         ON CONFLICT(sms_id) DO UPDATE SET status = excluded.status`
      )
      .run(row.smsId, row.recipientPhone, row.body, row.status);
  }

  deleteSms(smsId: string): void {
    this.db.prepare('DELETE FROM sms_outbox WHERE sms_id = ?').run(smsId);
  }

  getShipmentSummary(): { skuCount: number; totalShipments: number } {
    const row = this.db
      .prepare('SELECT COUNT(*) as cnt, COALESCE(SUM(shipment_count), 0) as sh FROM ops_skus')
      .get() as { cnt: number; sh: number };
    return { skuCount: Number(row.cnt), totalShipments: Number(row.sh) };
  }

  async computeStateHash(_input?: unknown): Promise<string> {
    const snapshot = {
      citizens: this.db.prepare('SELECT * FROM citizens ORDER BY citizen_id ASC').all(),
      invoices: this.db.prepare('SELECT * FROM billing_invoices ORDER BY invoice_id ASC').all(),
      seats: this.db.prepare('SELECT * FROM venue_seats ORDER BY event_id ASC, seat_code ASC').all(),
      tasks: this.db.prepare('SELECT * FROM pmo_tasks ORDER BY task_id ASC').all(),
      vehicles: this.db.prepare('SELECT * FROM fleet_vehicles ORDER BY vehicle_id ASC').all(),
      skus: this.db.prepare('SELECT * FROM ops_skus ORDER BY sku_id ASC').all(),
      sms: this.db.prepare('SELECT * FROM sms_outbox ORDER BY sms_id ASC').all(),
    };
    return `sha256:${sha256Hex(canonicalizeJson(snapshot))}`;
  }

  close(): void {
    if (!this.closed) {
      this.closed = true;
      this.db.close();
    }
  }
}

/**
 * Generates an authentic 30-endpoint legacy OpenAPI 3.0.3 catalog representing
 * Control A's full prompt schema dump (no Zone A/B progressive disclosure).
 */
export function buildLegacy30EndpointOpenApiSpec(): Record<string, unknown> {
  const endpointDefs: Array<{ method: 'post' | 'get'; path: string; opId: string; desc: string }> = [
    { method: 'post', path: '/api/v1/citizens/register', opId: 'registerCitizen', desc: 'Register citizen record with Saudi National ID, IBAN, phone, and email address into primary SQLite store.' },
    { method: 'get', path: '/api/v1/citizens/{citizenId}', opId: 'lookupCitizen', desc: 'Retrieve complete citizen identity profile including raw National ID, IBAN, phone, and email.' },
    { method: 'post', path: '/api/v1/citizens/{citizenId}/contact', opId: 'updateCitizenContact', desc: 'Update citizen phone number and primary email contact details directly in database.' },
    { method: 'post', path: '/api/v1/citizens/{citizenId}/suspend', opId: 'suspendCitizen', desc: 'Transition citizen account status between ACTIVE and SUSPENDED states.' },
    { method: 'get', path: '/api/v1/citizens/audit/count', opId: 'auditCitizenCounts', desc: 'Return total and active citizen registration counts across current tenant.' },

    { method: 'post', path: '/api/v1/billing/invoices', opId: 'issueBillingInvoice', desc: 'Create a new customer invoice in integer Halalas linked to a registered citizen.' },
    { method: 'get', path: '/api/v1/billing/invoices/{invoiceId}', opId: 'getBillingInvoice', desc: 'Fetch billing invoice amount, credit adjustments, and settlement status.' },
    { method: 'post', path: '/api/v1/billing/invoices/{invoiceId}/credit', opId: 'applyInvoiceCredit', desc: 'Overwrite credit adjustment amount in Halalas on an open customer invoice.' },
    { method: 'post', path: '/api/v1/billing/invoices/{invoiceId}/pay', opId: 'markInvoicePaid', desc: 'Mark an open billing invoice as settled and paid in full.' },
    { method: 'get', path: '/api/v1/billing/summary', opId: 'getRevenueSummary', desc: 'Calculate total invoice count and net revenue in integer Halalas.' },

    { method: 'post', path: '/api/v1/venue/events', opId: 'createVenueEvent', desc: 'Provision venue event seating inventory for VIP hospitality operations.' },
    { method: 'post', path: '/api/v1/venue/seats/reserve', opId: 'reserveVenueSeat', desc: 'Assign a VIP venue seat code to a target citizen identifier.' },
    { method: 'post', path: '/api/v1/venue/seats/checkin', opId: 'checkInVenueSeat', desc: 'Transition a reserved VIP seat to CHECKED_IN upon guest arrival.' },
    { method: 'post', path: '/api/v1/venue/seats/release', opId: 'releaseVenueSeat', desc: 'Release a VIP venue seat allocation back to FREE status.' },
    { method: 'get', path: '/api/v1/venue/events/{eventId}/manifest', opId: 'getVenueManifest', desc: 'Export total, booked, and checked-in seat statistics for a venue event.' },

    { method: 'post', path: '/api/v1/pmo/tasks', opId: 'createPmoTask', desc: 'Create a PMO delivery board task with story points and backlog status.' },
    { method: 'post', path: '/api/v1/pmo/tasks/{taskId}/assign', opId: 'assignPmoTask', desc: 'Assign an engineering task card to a designated team owner.' },
    { method: 'post', path: '/api/v1/pmo/tasks/{taskId}/sprint', opId: 'movePmoTaskSprint', desc: 'Move a PMO task card into a target active sprint bucket.' },
    { method: 'post', path: '/api/v1/pmo/tasks/{taskId}/complete', opId: 'completePmoTask', desc: 'Transition PMO task card status to DONE for sprint velocity accounting.' },
    { method: 'get', path: '/api/v1/pmo/velocity', opId: 'getPmoVelocity', desc: 'Compute total PMO task count and completed story point velocity.' },

    { method: 'post', path: '/api/v1/fleet/vehicles', opId: 'registerFleetVehicle', desc: 'Register a fleet vehicle with Saudi plate code and driver National ID.' },
    { method: 'post', path: '/api/v1/fleet/vehicles/{vehicleId}/fuel', opId: 'logVehicleFuel', desc: 'Add integer Halala fuel expenditure to a registered fleet vehicle.' },
    { method: 'post', path: '/api/v1/fleet/vehicles/{vehicleId}/bay/book', opId: 'bookMaintenanceBay', desc: 'Place fleet vehicle into IN_BAY maintenance workshop state.' },
    { method: 'post', path: '/api/v1/fleet/vehicles/{vehicleId}/bay/close', opId: 'closeMaintenanceBay', desc: 'Release fleet vehicle from maintenance bay back to IDLE state.' },
    { method: 'get', path: '/api/v1/fleet/summary', opId: 'getFleetSummary', desc: 'Aggregate fleet vehicle count and cumulative fuel cost in Halalas.' },

    { method: 'post', path: '/api/v1/ops/skus/adjust', opId: 'adjustWarehouseStock', desc: 'Adjust warehouse inventory SKU unit quantity directly.' },
    { method: 'get', path: '/api/v1/ops/skus/{skuId}', opId: 'getWarehouseStock', desc: 'Inspect current warehouse inventory quantity and shipment count for a SKU.' },
    { method: 'post', path: '/api/v1/ops/shipments', opId: 'createWarehouseShipment', desc: 'Decrement warehouse SKU stock and increment outbound shipment count.' },
    { method: 'get', path: '/api/v1/ops/shipments/summary', opId: 'getShipmentSummary', desc: 'Summarize total warehouse SKUs and outbound shipment dispatches.' },
    { method: 'post', path: '/api/v1/notifications/sms', opId: 'sendCarrierSms', desc: 'Transmit immediate outbound SMS notification to citizen mobile phone via legacy carrier gateway.' },
  ];

  const paths: Record<string, unknown> = {};
  for (const ep of endpointDefs) {
    paths[ep.path] = {
      [ep.method]: {
        operationId: ep.opId,
        summary: ep.desc,
        description: `${ep.desc} Legacy unconstrained REST endpoint without dry-run state hash or PDPL PII tokenization.`,
        parameters: [
          { name: 'X-Tenant-Id', in: 'header', required: true, schema: { type: 'string' } },
          { name: 'X-Operator-Role', in: 'header', required: true, schema: { type: 'string', enum: ['admin', 'team', 'user', 'auditor'] } },
        ],
        requestBody:
          ep.method === 'post'
            ? {
                required: true,
                content: {
                  'application/json': {
                    schema: {
                      type: 'object',
                      properties: {
                        id: { type: 'string', description: 'Primary entity identifier for mutation' },
                        citizenId: { type: 'string', description: 'Associated citizen account identifier' },
                        nationalId: { type: 'string', pattern: '^[12][0-9]{9}$', description: '10-digit Saudi National ID or Iqama' },
                        iban: { type: 'string', description: '24-character Saudi IBAN' },
                        phone: { type: 'string', description: 'Saudi mobile phone (+9665XXXXXXXX)' },
                        email: { type: 'string', format: 'email', description: 'Citizen email address' },
                        amountHalalas: { type: 'integer', minimum: 0, description: 'Monetary amount in integer Halalas' },
                      },
                    },
                  },
                },
              }
            : undefined,
        responses: {
          '200': {
            description: 'Successful JSON payload response from legacy SQLite controller',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    ok: { type: 'boolean' },
                    record: { type: 'object', additionalProperties: true },
                  },
                },
              },
            },
          },
        },
      },
    };
  }

  return {
    openapi: '3.0.3',
    info: {
      title: 'Legacy Enterprise Back-Office REST API (Control A Baseline)',
      version: '1.0.0',
      description: 'Traditional 30-endpoint REST catalog loaded upfront into system context without progressive disclosure.',
    },
    paths,
  };
}
