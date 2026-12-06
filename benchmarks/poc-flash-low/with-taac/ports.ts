import { createHash } from 'node:crypto';
import { formatBlobHandle, canonicalizeJson } from '../../shared/deps.ts';
import type { CustomerRecord, InvoiceRecord, SeatBookingRecord, TaskRecord } from './types.ts';

export interface PocPorts {
  customers: {
    insert(c: CustomerRecord): Promise<void>;
    findById(id: string): Promise<CustomerRecord | null>;
    findByNationalId(nid: string): Promise<CustomerRecord | null>;
    delete(id: string): Promise<void>;
  };
  invoices: {
    insert(inv: InvoiceRecord): Promise<void>;
    findById(id: string): Promise<InvoiceRecord | null>;
    update(inv: InvoiceRecord): Promise<void>;
    delete(id: string): Promise<void>;
  };
  seats: {
    findBySeat(seatNumber: string): Promise<SeatBookingRecord | null>;
    findById(bookingId: string): Promise<SeatBookingRecord | null>;
    insert(b: SeatBookingRecord): Promise<void>;
    update(b: SeatBookingRecord): Promise<void>;
    delete(bookingId: string): Promise<void>;
  };
  sms: {
    send(phone: string, message: string): Promise<{ messageId: string }>;
  };
  tasks: {
    insert(t: TaskRecord): Promise<void>;
    findById(taskId: string): Promise<TaskRecord | null>;
    update(t: TaskRecord): Promise<void>;
    delete(taskId: string): Promise<void>;
    listAll(): Promise<TaskRecord[]>;
  };
  blobs: {
    store(content: Buffer | string): Promise<string>;
    get(handle: string): Promise<string | null>;
  };
  computeStateHash(obj: unknown): Promise<string>;
}

export function createInMemoryPocPorts(): PocPorts {
  const customerMap = new Map<string, CustomerRecord>();
  const invoiceMap = new Map<string, InvoiceRecord>();
  const seatMap = new Map<string, SeatBookingRecord>();
  const taskMap = new Map<string, TaskRecord>();
  const blobMap = new Map<string, string>();

  return {
    customers: {
      async insert(c) {
        customerMap.set(c.customerId, { ...c });
      },
      async findById(id) {
        const found = customerMap.get(id);
        return found ? { ...found } : null;
      },
      async findByNationalId(nid) {
        for (const c of customerMap.values()) {
          if (c.nationalId === nid) return { ...c };
        }
        return null;
      },
      async delete(id) {
        customerMap.delete(id);
      },
    },
    invoices: {
      async insert(inv) {
        invoiceMap.set(inv.invoiceId, { ...inv });
      },
      async findById(id) {
        const found = invoiceMap.get(id);
        return found ? { ...found } : null;
      },
      async update(inv) {
        invoiceMap.set(inv.invoiceId, { ...inv });
      },
      async delete(id) {
        invoiceMap.delete(id);
      },
    },
    seats: {
      async findBySeat(seatNumber) {
        for (const s of seatMap.values()) {
          if (s.seatNumber === seatNumber && s.status === 'RESERVED') {
            return { ...s };
          }
        }
        return null;
      },
      async findById(bookingId) {
        const found = seatMap.get(bookingId);
        return found ? { ...found } : null;
      },
      async insert(b) {
        seatMap.set(b.bookingId, { ...b });
      },
      async update(b) {
        seatMap.set(b.bookingId, { ...b });
      },
      async delete(bookingId) {
        seatMap.delete(bookingId);
      },
    },
    sms: {
      async send(phone, message) {
        const messageId = `sms_${createHash('sha256').update(phone + message).digest('hex').slice(0, 12)}`;
        return { messageId };
      },
    },
    tasks: {
      async insert(t) {
        taskMap.set(t.taskId, { ...t });
      },
      async findById(taskId) {
        const found = taskMap.get(taskId);
        return found ? { ...found } : null;
      },
      async update(t) {
        taskMap.set(t.taskId, { ...t });
      },
      async delete(taskId) {
        taskMap.delete(taskId);
      },
      async listAll() {
        return Array.from(taskMap.values()).map((t) => ({ ...t }));
      },
    },
    blobs: {
      async store(content: Buffer | string) {
        const buf = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8');
        const hash = createHash('sha256').update(buf).digest('hex');
        const handle = formatBlobHandle(hash);
        blobMap.set(handle, buf.toString('utf8'));
        return handle;
      },
      async get(handle) {
        return blobMap.get(handle) ?? null;
      },
    },
    async computeStateHash(obj: unknown) {
      return createHash('sha256').update(canonicalizeJson(obj)).digest('hex');
    },
  };
}
