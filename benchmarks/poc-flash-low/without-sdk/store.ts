import { randomUUID, createHash } from 'node:crypto';

export type Role = 'admin' | 'team' | 'user' | 'auditor';

export interface Customer {
  customerId: string;
  fullName: string;
  nationalId: string; // /^[12]\d{9}$/
  iban: string; // /^SA\d{22}$/
  email: string;
  createdAt: number;
}

export interface Invoice {
  invoiceId: string;
  customerId: string;
  subtotalCents: number;
  discountCents: number;
  taxableAmountCents: number;
  vatCents: number; // 15%
  totalCents: number;
  qrPayload: string; // TLV-encoded Base64
  status: 'issued' | 'voided';
  version: number;
  createdAt: number;
  updatedAt: number;
}

export interface SeatBooking {
  bookingId: string;
  seatNumber: string; // e.g. "A-12"
  attendeeName: string;
  email: string;
  phone: string;
  qrPass: string;
  smsSent: boolean;
  status: 'reserved' | 'cancelled';
  version: number;
  createdAt: number;
}

export interface TaskItem {
  taskId: string;
  title: string;
  column: 'Backlog' | 'This Week' | 'Next Week' | 'Done';
  assignee: string;
  version: number;
  createdAt: number;
  updatedAt: number;
}

export interface UndoEntry {
  undoToken: string;
  entityType: 'invoice' | 'seat' | 'task_batch';
  createdAt: number;
  snapshot: any;
}

// TLV Generator for ZATCA (Standard 5 tags: Seller Name, VAT Reg, Timestamp, Total with VAT, VAT Total)
export function generateZatcaTlv(sellerName: string, vatNumber: string, timestamp: string, total: string, vat: string): string {
  const encodeTag = (tagNum: number, val: string): Buffer => {
    const valBuf = Buffer.from(val, 'utf8');
    const tagBuf = Buffer.from([tagNum]);
    const lenBuf = Buffer.from([valBuf.length]);
    return Buffer.concat([tagBuf, lenBuf, valBuf]);
  };
  const parts = [
    encodeTag(1, sellerName),
    encodeTag(2, vatNumber),
    encodeTag(3, timestamp),
    encodeTag(4, total),
    encodeTag(5, vat),
  ];
  return Buffer.concat(parts).toString('base64');
}

export class InMemoryStore {
  customers = new Map<string, Customer>();
  invoices = new Map<string, Invoice>();
  seatBookings = new Map<string, SeatBooking>(); // key: seatNumber (for active reservations)
  allBookings = new Map<string, SeatBooking>(); // key: bookingId
  tasks = new Map<string, TaskItem>();
  undoStack = new Map<string, UndoEntry>();

  clear() {
    this.customers.clear();
    this.invoices.clear();
    this.seatBookings.clear();
    this.allBookings.clear();
    this.tasks.clear();
    this.undoStack.clear();
  }

  // Customer methods
  registerCustomer(customer: Omit<Customer, 'createdAt'>): Customer {
    const record: Customer = {
      ...customer,
      createdAt: Date.now(),
    };
    this.customers.set(customer.customerId, record);
    return record;
  }

  lookupCustomer(customerId: string): Customer | undefined {
    return this.customers.get(customerId);
  }

  // Invoice methods
  issueInvoice(params: { invoiceId?: string; customerId: string; subtotalCents: number; discountCents?: number }): { invoice: Invoice; undoToken: string } {
    const discount = params.discountCents ?? 0;
    const taxable = Math.max(0, params.subtotalCents - discount);
    const vat = Math.round(taxable * 0.15);
    const total = taxable + vat;
    const invId = params.invoiceId ?? `inv-${randomUUID()}`;

    const timestamp = new Date().toISOString();
    const qrPayload = generateZatcaTlv(
      'J-Tech Enterprise Ltd',
      '310123456700003',
      timestamp,
      (total / 100).toFixed(2),
      (vat / 100).toFixed(2)
    );

    const invoice: Invoice = {
      invoiceId: invId,
      customerId: params.customerId,
      subtotalCents: params.subtotalCents,
      discountCents: discount,
      taxableAmountCents: taxable,
      vatCents: vat,
      totalCents: total,
      qrPayload,
      status: 'issued',
      version: 1,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };

    this.invoices.set(invId, invoice);

    const undoToken = `undo-inv-${randomUUID()}`;
    this.undoStack.set(undoToken, {
      undoToken,
      entityType: 'invoice',
      createdAt: Date.now(),
      snapshot: { action: 'create', invoiceId: invId },
    });

    return { invoice, undoToken };
  }

  applyDiscount(invoiceId: string, discountCents: number, expectedVersion?: number): { invoice: Invoice; undoToken: string } {
    const existing = this.invoices.get(invoiceId);
    if (!existing) {
      throw new Error(`Invoice not found: ${invoiceId}`);
    }
    if (existing.status === 'voided') {
      throw new Error(`Cannot modify voided invoice: ${invoiceId}`);
    }
    if (expectedVersion !== undefined && existing.version !== expectedVersion) {
      throw new Error(`Conflict: version mismatch. Expected ${expectedVersion}, got ${existing.version}`);
    }

    const previousSnapshot = { ...existing };

    const newDiscount = discountCents;
    const taxable = Math.max(0, existing.subtotalCents - newDiscount);
    const vat = Math.round(taxable * 0.15);
    const total = taxable + vat;

    const timestamp = new Date().toISOString();
    const qrPayload = generateZatcaTlv(
      'J-Tech Enterprise Ltd',
      '310123456700003',
      timestamp,
      (total / 100).toFixed(2),
      (vat / 100).toFixed(2)
    );

    const updated: Invoice = {
      ...existing,
      discountCents: newDiscount,
      taxableAmountCents: taxable,
      vatCents: vat,
      totalCents: total,
      qrPayload,
      version: existing.version + 1,
      updatedAt: Date.now(),
    };

    this.invoices.set(invoiceId, updated);

    const undoToken = `undo-inv-discount-${randomUUID()}`;
    this.undoStack.set(undoToken, {
      undoToken,
      entityType: 'invoice',
      createdAt: Date.now(),
      snapshot: { action: 'update', previous: previousSnapshot },
    });

    return { invoice: updated, undoToken };
  }

  // Seat booking methods
  reserveSeat(params: { seatNumber: string; attendeeName: string; email: string; phone: string }): { booking: SeatBooking; undoToken: string } {
    const existing = this.seatBookings.get(params.seatNumber);
    if (existing && existing.status === 'reserved') {
      throw new Error(`Seat ${params.seatNumber} is already booked!`);
    }

    const bookingId = `book-${randomUUID()}`;
    const qrPass = createHash('sha256').update(`${bookingId}:${params.seatNumber}:${params.email}`).digest('hex');

    const booking: SeatBooking = {
      bookingId,
      seatNumber: params.seatNumber,
      attendeeName: params.attendeeName,
      email: params.email,
      phone: params.phone,
      qrPass,
      smsSent: false,
      status: 'reserved',
      version: 1,
      createdAt: Date.now(),
    };

    this.seatBookings.set(params.seatNumber, booking);
    this.allBookings.set(bookingId, booking);

    const undoToken = `undo-seat-${randomUUID()}`;
    this.undoStack.set(undoToken, {
      undoToken,
      entityType: 'seat',
      createdAt: Date.now(),
      snapshot: { bookingId, seatNumber: params.seatNumber },
    });

    return { booking, undoToken };
  }

  sendSmsConfirmation(bookingId: string, supervisorConfirmed: boolean): { success: boolean; booking: SeatBooking } {
    const booking = this.allBookings.get(bookingId);
    if (!booking) {
      throw new Error(`Booking ${bookingId} not found`);
    }
    if (!supervisorConfirmed) {
      throw new Error('Supervisor confirmation required before sending irreversible external SMS reminder');
    }
    booking.smsSent = true;
    return { success: true, booking };
  }

  // Task methods
  createTask(title: string, column: TaskItem['column'], assignee: string): TaskItem {
    const taskId = `task-${randomUUID()}`;
    const task: TaskItem = {
      taskId,
      title,
      column,
      assignee,
      version: 1,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    this.tasks.set(taskId, task);
    return task;
  }

  bulkMoveTasks(taskIds: string[], targetColumn: TaskItem['column']): { before: TaskItem[]; after: TaskItem[]; undoToken: string } {
    const before: TaskItem[] = [];
    for (const id of taskIds) {
      const t = this.tasks.get(id);
      if (!t) {
        throw new Error(`Task ${id} not found`);
      }
      before.push({ ...t });
    }

    const after: TaskItem[] = [];
    for (const b of before) {
      const updated: TaskItem = {
        ...b,
        column: targetColumn,
        version: b.version + 1,
        updatedAt: Date.now(),
      };
      this.tasks.set(updated.taskId, updated);
      after.push(updated);
    }

    const undoToken = `undo-task-batch-${randomUUID()}`;
    this.undoStack.set(undoToken, {
      undoToken,
      entityType: 'task_batch',
      createdAt: Date.now(),
      snapshot: { before },
    });

    return { before, after, undoToken };
  }

  // Undo execution
  applyUndo(undoToken: string): { restored: any; entityType: string } {
    const entry = this.undoStack.get(undoToken);
    if (!entry) {
      throw new Error(`Undo token ${undoToken} not found or already consumed`);
    }

    this.undoStack.delete(undoToken);

    if (entry.entityType === 'invoice') {
      const snap = entry.snapshot;
      if (snap.action === 'create') {
        const inv = this.invoices.get(snap.invoiceId);
        if (inv) {
          inv.status = 'voided';
          inv.updatedAt = Date.now();
          return { restored: inv, entityType: 'invoice' };
        }
      } else if (snap.action === 'update') {
        const prev = snap.previous as Invoice;
        this.invoices.set(prev.invoiceId, { ...prev, version: prev.version + 1, updatedAt: Date.now() });
        return { restored: this.invoices.get(prev.invoiceId), entityType: 'invoice' };
      }
    } else if (entry.entityType === 'seat') {
      const snap = entry.snapshot;
      const b = this.allBookings.get(snap.bookingId);
      if (b) {
        b.status = 'cancelled';
      }
      this.seatBookings.delete(snap.seatNumber);
      return { restored: { seatNumber: snap.seatNumber, status: 'cancelled' }, entityType: 'seat' };
    } else if (entry.entityType === 'task_batch') {
      const beforeList = entry.snapshot.before as TaskItem[];
      const restoredTasks: TaskItem[] = [];
      for (const t of beforeList) {
        const reverted: TaskItem = { ...t, version: t.version + 1, updatedAt: Date.now() };
        this.tasks.set(reverted.taskId, reverted);
        restoredTasks.push(reverted);
      }
      return { restored: restoredTasks, entityType: 'task_batch' };
    }

    throw new Error(`Unknown entity type: ${entry.entityType}`);
  }
}
