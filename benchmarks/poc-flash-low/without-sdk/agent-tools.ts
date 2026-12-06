import { InMemoryStore } from './store.ts';
import { maskNationalId, maskIban, maskEmail } from './routes.ts';

export interface ToolDefinition {
  name: string;
  description: string;
  parameters: {
    type: 'object';
    properties: Record<string, any>;
    required?: string[];
  };
}

export const agentToolDefinitions: ToolDefinition[] = [
  {
    name: 'customer_register',
    description: 'Register customer with verified Saudi nationalId and IBAN. PII is securely masked in outputs.',
    parameters: {
      type: 'object',
      properties: {
        customerId: { type: 'string' },
        fullName: { type: 'string' },
        nationalId: { type: 'string', description: '10 digits starting with 1 or 2' },
        iban: { type: 'string', description: 'SA followed by 22 digits' },
        email: { type: 'string' },
      },
      required: ['customerId', 'fullName', 'nationalId', 'iban', 'email'],
    },
  },
  {
    name: 'customer_lookup',
    description: 'Lookup customer details. PII is masked to prevent LLM context leaks.',
    parameters: {
      type: 'object',
      properties: {
        customerId: { type: 'string' },
      },
      required: ['customerId'],
    },
  },
  {
    name: 'invoice_issue',
    description: 'Issue tax invoice computing 15% VAT and ZATCA Phase-2 compliant TLV QR code. Returns reversible undoToken.',
    parameters: {
      type: 'object',
      properties: {
        customerId: { type: 'string' },
        subtotalCents: { type: 'integer' },
        discountCents: { type: 'integer' },
      },
      required: ['customerId', 'subtotalCents'],
    },
  },
  {
    name: 'invoice_applyDiscount',
    description: 'Apply discount to invoice with optional optimistic concurrency version and preview mode.',
    parameters: {
      type: 'object',
      properties: {
        invoiceId: { type: 'string' },
        discountCents: { type: 'integer' },
        expectedVersion: { type: 'integer' },
        dryRun: { type: 'boolean' },
      },
      required: ['invoiceId', 'discountCents'],
    },
  },
  {
    name: 'seat_reserve',
    description: 'Reserve an event/flight seat, generating entrance QR pass and preventing double booking.',
    parameters: {
      type: 'object',
      properties: {
        seatNumber: { type: 'string' },
        attendeeName: { type: 'string' },
        email: { type: 'string' },
        phone: { type: 'string' },
      },
      required: ['seatNumber', 'attendeeName', 'email', 'phone'],
    },
  },
  {
    name: 'booking_sendConfirmationSms',
    description: 'Send irreversible external SMS confirmation. Requires explicit supervisor confirmation flag.',
    parameters: {
      type: 'object',
      properties: {
        bookingId: { type: 'string' },
        supervisorConfirmed: { type: 'boolean', description: 'Human supervisor confirmation' },
      },
      required: ['bookingId', 'supervisorConfirmed'],
    },
  },
  {
    name: 'task_create',
    description: 'Create a new task card on the board.',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        column: { type: 'string', enum: ['Backlog', 'This Week', 'Next Week', 'Done'] },
        assignee: { type: 'string' },
      },
      required: ['title', 'assignee'],
    },
  },
  {
    name: 'task_bulkMove',
    description: 'Atomically move multiple tasks between columns with preview diff and 1-step undoToken.',
    parameters: {
      type: 'object',
      properties: {
        taskIds: { type: 'array', items: { type: 'string' } },
        targetColumn: { type: 'string', enum: ['Backlog', 'This Week', 'Next Week', 'Done'] },
        dryRun: { type: 'boolean' },
      },
      required: ['taskIds', 'targetColumn'],
    },
  },
  {
    name: 'board_summary',
    description: 'Get total and per-column task counts from the board.',
    parameters: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'system_undo',
    description: 'Revert any reversible action using its undoToken.',
    parameters: {
      type: 'object',
      properties: {
        undoToken: { type: 'string' },
      },
      required: ['undoToken'],
    },
  },
];

export class AgentToolExecutor {
  private store: InMemoryStore;

  constructor(store: InMemoryStore) {
    this.store = store;
  }

  async execute(name: string, args: any, role: string = 'admin'): Promise<any> {
    // RBAC check
    const mutatingTools = [
      'customer_register',
      'invoice_issue',
      'invoice_applyDiscount',
      'seat_reserve',
      'booking_sendConfirmationSms',
      'task_create',
      'task_bulkMove',
      'system_undo',
    ];
    if (role === 'auditor' && mutatingTools.includes(name)) {
      return { error: 'Forbidden: Auditor role is strictly read-only and cannot mutate state', status: 403 };
    }

    switch (name) {
      case 'customer_register': {
        if (!/^[12]\d{9}$/.test(args.nationalId)) {
          return { error: 'Invalid Saudi National ID format', status: 400 };
        }
        if (!/^SA\d{22}$/.test(args.iban)) {
          return { error: 'Invalid Saudi IBAN format', status: 400 };
        }
        const cust = this.store.registerCustomer(args);
        return {
          customerId: cust.customerId,
          fullName: cust.fullName,
          nationalId: maskNationalId(cust.nationalId),
          iban: maskIban(cust.iban),
          email: maskEmail(cust.email),
          status: 'registered',
        };
      }
      case 'customer_lookup': {
        const cust = this.store.lookupCustomer(args.customerId);
        if (!cust) return { error: 'Customer not found', status: 404 };
        return {
          customerId: cust.customerId,
          fullName: cust.fullName,
          nationalId: maskNationalId(cust.nationalId),
          iban: maskIban(cust.iban),
          email: maskEmail(cust.email),
        };
      }
      case 'invoice_issue': {
        const result = this.store.issueInvoice(args);
        return {
          invoiceId: result.invoice.invoiceId,
          taxableAmountCents: result.invoice.taxableAmountCents,
          vatCents: result.invoice.vatCents,
          totalCents: result.invoice.totalCents,
          qrPayload: result.invoice.qrPayload,
          status: result.invoice.status,
          undoToken: result.undoToken,
        };
      }
      case 'invoice_applyDiscount': {
        const existing = this.store.invoices.get(args.invoiceId);
        if (!existing) return { error: 'Invoice not found', status: 404 };
        if (args.expectedVersion !== undefined && existing.version !== args.expectedVersion) {
          return { error: `Conflict: version mismatch. Expected ${args.expectedVersion}, got ${existing.version}`, status: 409 };
        }
        if (args.dryRun) {
          const discount = args.discountCents;
          const taxable = Math.max(0, existing.subtotalCents - discount);
          const vat = Math.round(taxable * 0.15);
          const total = taxable + vat;
          return {
            dryRun: true,
            diff: {
              before: { discountCents: existing.discountCents, totalCents: existing.totalCents },
              after: { discountCents: discount, totalCents: total },
            },
          };
        }
        try {
          const res = this.store.applyDiscount(args.invoiceId, args.discountCents, args.expectedVersion);
          return {
            invoiceId: res.invoice.invoiceId,
            discountCents: res.invoice.discountCents,
            totalCents: res.invoice.totalCents,
            version: res.invoice.version,
            undoToken: res.undoToken,
          };
        } catch (err: any) {
          return { error: err.message, status: 409 };
        }
      }
      case 'seat_reserve': {
        try {
          const res = this.store.reserveSeat(args);
          return {
            bookingId: res.booking.bookingId,
            seatNumber: res.booking.seatNumber,
            attendeeName: res.booking.attendeeName,
            email: maskEmail(res.booking.email),
            qrPass: res.booking.qrPass,
            undoToken: res.undoToken,
          };
        } catch (err: any) {
          return { error: err.message, status: 409 };
        }
      }
      case 'booking_sendConfirmationSms': {
        if (!args.supervisorConfirmed) {
          return { error: 'Supervisor confirmation required before sending irreversible external SMS reminder', status: 400 };
        }
        try {
          const res = this.store.sendSmsConfirmation(args.bookingId, true);
          return { success: true, bookingId: res.booking.bookingId, smsSent: true };
        } catch (err: any) {
          return { error: err.message, status: 404 };
        }
      }
      case 'task_create': {
        const task = this.store.createTask(args.title, args.column || 'Backlog', args.assignee);
        return { taskId: task.taskId, title: task.title, column: task.column, assignee: task.assignee };
      }
      case 'task_bulkMove': {
        if (args.dryRun) {
          const previewBefore: any[] = [];
          const previewAfter: any[] = [];
          for (const id of args.taskIds) {
            const t = this.store.tasks.get(id);
            if (!t) return { error: `Task ${id} not found`, status: 404 };
            previewBefore.push({ taskId: t.taskId, column: t.column });
            previewAfter.push({ taskId: t.taskId, column: args.targetColumn });
          }
          return { dryRun: true, diff: { before: previewBefore, after: previewAfter } };
        }
        try {
          const res = this.store.bulkMoveTasks(args.taskIds, args.targetColumn);
          return {
            movedCount: res.after.length,
            targetColumn: args.targetColumn,
            undoToken: res.undoToken,
          };
        } catch (err: any) {
          return { error: err.message, status: 400 };
        }
      }
      case 'board_summary': {
        const tasks = Array.from(this.store.tasks.values());
        const counts: Record<string, number> = {
          'Backlog': 0,
          'This Week': 0,
          'Next Week': 0,
          'Done': 0,
        };
        for (const t of tasks) {
          counts[t.column] = (counts[t.column] || 0) + 1;
        }
        return { totalTasks: tasks.length, columns: counts };
      }
      case 'system_undo': {
        try {
          const res = this.store.applyUndo(args.undoToken);
          return { success: true, restored: res.restored, entityType: res.entityType };
        } catch (err: any) {
          return { error: err.message, status: 400 };
        }
      }
      default:
        return { error: `Unknown tool: ${name}`, status: 404 };
    }
  }
}
