import { Hono } from 'hono';
import { InMemoryStore, type Role } from './store.ts';

export function maskNationalId(id: string): string {
  if (id.length <= 4) return '******';
  return id.slice(0, 2) + '******' + id.slice(-2);
}

export function maskIban(iban: string): string {
  if (iban.length <= 6) return 'SA**********************';
  return iban.slice(0, 4) + '****************' + iban.slice(-4);
}

export function maskEmail(email: string): string {
  const parts = email.split('@');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return '***@***';
  const name = parts[0];
  const domain = parts[1];
  const maskedName = name.length > 2 ? name[0] + '***' + name.slice(-1) : '***';
  return `${maskedName}@${domain}`;
}

export function createWithoutSdkApp(store: InMemoryStore) {
  const app = new Hono();

  // Middleware for 4-tier RBAC check
  const rbacMiddleware = (minRole: 'auditor' | 'user' | 'team' | 'admin', mutates: boolean) => {
    return async (c: any, next: any) => {
      const role = (c.req.header('x-role') || 'admin') as Role;
      if (mutates && role === 'auditor') {
        return c.json({ error: 'Forbidden: Auditor role is strictly read-only and cannot mutate state' }, 403);
      }
      c.set('role', role);
      await next();
    };
  };

  // --- Use Case 1: Tax / Customer ---
  app.post('/api/customers', rbacMiddleware('user', true), async (c: any) => {
    const body = await c.req.json();
    if (!/^[12]\d{9}$/.test(body.nationalId)) {
      return c.json({ error: 'Invalid Saudi National ID format (must be 10 digits starting with 1 or 2)' }, 400);
    }
    if (!/^SA\d{22}$/.test(body.iban)) {
      return c.json({ error: 'Invalid Saudi IBAN format (must be SA followed by 22 digits)' }, 400);
    }
    const customer = store.registerCustomer(body);
    return c.json({
      ...customer,
      nationalId: maskNationalId(customer.nationalId),
      iban: maskIban(customer.iban),
      email: maskEmail(customer.email),
    }, 201);
  });

  app.get('/api/customers/:id', rbacMiddleware('auditor', false), async (c: any) => {
    const id = c.req.param('id');
    const customer = store.lookupCustomer(id);
    if (!customer) {
      return c.json({ error: 'Customer not found' }, 404);
    }
    const raw = c.req.query('raw') === 'true';
    if (raw) {
      return c.json(customer);
    }
    return c.json({
      ...customer,
      nationalId: maskNationalId(customer.nationalId),
      iban: maskIban(customer.iban),
      email: maskEmail(customer.email),
    });
  });

  app.post('/api/invoices', rbacMiddleware('user', true), async (c: any) => {
    const body = await c.req.json();
    const result = store.issueInvoice({
      customerId: body.customerId,
      subtotalCents: body.subtotalCents,
      discountCents: body.discountCents,
    });
    return c.json(result, 201);
  });

  app.post('/api/invoices/:id/discount', rbacMiddleware('user', true), async (c: any) => {
    const id = c.req.param('id');
    const body = await c.req.json();
    const dryRun = c.req.query('dryRun') === 'true';
    const existing = store.invoices.get(id);
    if (!existing) {
      return c.json({ error: 'Invoice not found' }, 404);
    }
    if (body.expectedVersion !== undefined && existing.version !== body.expectedVersion) {
      return c.json({ error: `Conflict: version mismatch. Expected ${body.expectedVersion}, got ${existing.version}` }, 409);
    }

    if (dryRun) {
      const discount = body.discountCents;
      const taxable = Math.max(0, existing.subtotalCents - discount);
      const vat = Math.round(taxable * 0.15);
      const total = taxable + vat;
      return c.json({
        dryRun: true,
        diff: {
          before: { discountCents: existing.discountCents, totalCents: existing.totalCents },
          after: { discountCents: discount, totalCents: total },
        },
      });
    }

    try {
      const result = store.applyDiscount(id, body.discountCents, body.expectedVersion);
      return c.json(result);
    } catch (err: any) {
      return c.json({ error: err.message }, 409);
    }
  });

  // --- Use Case 2: Seat Booking ---
  app.post('/api/seats/reserve', rbacMiddleware('user', true), async (c: any) => {
    const body = await c.req.json();
    try {
      const result = store.reserveSeat(body);
      return c.json(result, 201);
    } catch (err: any) {
      return c.json({ error: err.message }, 409);
    }
  });

  app.post('/api/bookings/:id/send-sms', rbacMiddleware('user', true), async (c: any) => {
    const id = c.req.param('id');
    const body = await c.req.json().catch(() => ({}));
    if (!body.supervisorConfirmed) {
      return c.json({ error: 'Supervisor confirmation required before sending irreversible external SMS reminder' }, 400);
    }
    try {
      const result = store.sendSmsConfirmation(id, true);
      return c.json(result);
    } catch (err: any) {
      return c.json({ error: err.message }, 404);
    }
  });

  // --- Use Case 3: Task Board ---
  app.post('/api/tasks', rbacMiddleware('user', true), async (c: any) => {
    const body = await c.req.json();
    const task = store.createTask(body.title, body.column || 'Backlog', body.assignee);
    return c.json(task, 201);
  });

  app.post('/api/tasks/bulk-move', rbacMiddleware('user', true), async (c: any) => {
    const body = await c.req.json();
    const dryRun = c.req.query('dryRun') === 'true';

    if (dryRun) {
      const previewBefore: any[] = [];
      const previewAfter: any[] = [];
      for (const id of body.taskIds) {
        const t = store.tasks.get(id);
        if (!t) return c.json({ error: `Task ${id} not found` }, 404);
        previewBefore.push({ taskId: t.taskId, column: t.column });
        previewAfter.push({ taskId: t.taskId, column: body.targetColumn });
      }
      return c.json({ dryRun: true, diff: { before: previewBefore, after: previewAfter } });
    }

    try {
      const result = store.bulkMoveTasks(body.taskIds, body.targetColumn);
      return c.json(result);
    } catch (err: any) {
      return c.json({ error: err.message }, 400);
    }
  });

  app.get('/api/board/summary', rbacMiddleware('auditor', false), async (c: any) => {
    const tasks = Array.from(store.tasks.values());
    const counts: Record<string, number> = {
      'Backlog': 0,
      'This Week': 0,
      'Next Week': 0,
      'Done': 0,
    };
    for (const t of tasks) {
      counts[t.column] = (counts[t.column] || 0) + 1;
    }
    return c.json({
      totalTasks: tasks.length,
      columns: counts,
    });
  });

  // Global Undo Endpoint
  app.post('/api/undo', rbacMiddleware('user', true), async (c: any) => {
    const body = await c.req.json();
    try {
      const result = store.applyUndo(body.undoToken);
      return c.json({ success: true, ...result });
    } catch (err: any) {
      return c.json({ error: err.message }, 400);
    }
  });

  return app;
}
