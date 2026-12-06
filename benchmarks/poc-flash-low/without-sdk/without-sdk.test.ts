import test from 'node:test';
import assert from 'node:assert/strict';
import { InMemoryStore } from './store.ts';
import { createWithoutSdkApp } from './routes.ts';
import { AgentToolExecutor, agentToolDefinitions } from './agent-tools.ts';
import { runWithoutSdkPoc } from './operator-run.ts';

test('Without-SDK Stack: Comprehensive Integration & Verification', async (t) => {
  const store = new InMemoryStore();
  const app = createWithoutSdkApp(store);
  const executor = new AgentToolExecutor(store);

  await t.test('Use Case 1: Tax Billing, ZATCA TLV & Customer PII Protection', async () => {
    // 1. Register customer via HTTP
    const regRes = await app.request('/api/customers', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-role': 'user' },
      body: JSON.stringify({
        customerId: 'c-1',
        fullName: 'Customer One',
        nationalId: '1012345678',
        iban: 'SA0380000000608010167519',
        email: 'customer.one@example.sa',
      }),
    });
    assert.equal(regRes.status, 201);
    const regData: any = await regRes.json();
    assert.match(regData.nationalId, /\*+/);
    assert.match(regData.iban, /\*+/);
    assert.match(regData.email, /\*+/);

    // 2. Issue invoice via HTTP
    const invRes = await app.request('/api/invoices', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-role': 'user' },
      body: JSON.stringify({
        customerId: 'c-1',
        subtotalCents: 10000, // 100.00 SAR
      }),
    });
    assert.equal(invRes.status, 201);
    const invData: any = await invRes.json();
    assert.equal(invData.invoice.vatCents, 1500); // 15% of 10000
    assert.equal(invData.invoice.totalCents, 11500);
    assert.ok(invData.invoice.qrPayload.length > 20);

    // 3. Discount with dryRun preview
    const dryRes = await app.request(`/api/invoices/${invData.invoice.invoiceId}/discount?dryRun=true`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-role': 'user' },
      body: JSON.stringify({ discountCents: 2000 }),
    });
    assert.equal(dryRes.status, 200);
    const dryData: any = await dryRes.json();
    assert.equal(dryData.diff.after.totalCents, 9200);

    // 4. Commit discount
    const commitRes = await app.request(`/api/invoices/${invData.invoice.invoiceId}/discount`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-role': 'user' },
      body: JSON.stringify({ discountCents: 2000, expectedVersion: 1 }),
    });
    assert.equal(commitRes.status, 200);
    const commitData: any = await commitRes.json();
    assert.equal(commitData.invoice.totalCents, 9200);

    // 5. Version conflict rejection
    const conflictRes = await app.request(`/api/invoices/${invData.invoice.invoiceId}/discount`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-role': 'user' },
      body: JSON.stringify({ discountCents: 3000, expectedVersion: 1 }),
    });
    assert.equal(conflictRes.status, 409);

    // 6. Undo discount
    const undoRes = await app.request('/api/undo', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-role': 'user' },
      body: JSON.stringify({ undoToken: commitData.undoToken }),
    });
    assert.equal(undoRes.status, 200);
    assert.equal(store.invoices.get(invData.invoice.invoiceId)?.totalCents, 11500);
  });

  await t.test('Use Case 2: Seat Booking Concurrency, SMS Guard & Instant Undo', async () => {
    // 1. Reserve seat A-12
    const seatRes1 = await app.request('/api/seats/reserve', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-role': 'user' },
      body: JSON.stringify({
        seatNumber: 'A-12',
        attendeeName: 'Attendee One',
        email: 'attendee1@example.com',
        phone: '+966550001122',
      }),
    });
    assert.equal(seatRes1.status, 201);
    const seatData1: any = await seatRes1.json();

    // 2. Concurrency: duplicate booking of A-12 fails
    const seatRes2 = await app.request('/api/seats/reserve', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-role': 'user' },
      body: JSON.stringify({
        seatNumber: 'A-12',
        attendeeName: 'Attendee Two',
        email: 'attendee2@example.com',
        phone: '+966553334455',
      }),
    });
    assert.equal(seatRes2.status, 409);

    // 3. Undo reservation of A-12
    const undoRes = await app.request('/api/undo', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-role': 'user' },
      body: JSON.stringify({ undoToken: seatData1.undoToken }),
    });
    assert.equal(undoRes.status, 200);
    assert.equal(store.seatBookings.has('A-12'), false);

    // 4. Reserve B-04 instead
    const seatRes3 = await app.request('/api/seats/reserve', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-role': 'user' },
      body: JSON.stringify({
        seatNumber: 'B-04',
        attendeeName: 'Attendee One',
        email: 'attendee1@example.com',
        phone: '+966550001122',
      }),
    });
    assert.equal(seatRes3.status, 201);
    const seatData3: any = await seatRes3.json();

    // 5. SMS confirmation safety guard: fails without supervisor
    const unconfirmedSms = await app.request(`/api/bookings/${seatData3.booking.bookingId}/send-sms`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-role': 'user' },
      body: JSON.stringify({ supervisorConfirmed: false }),
    });
    assert.equal(unconfirmedSms.status, 400);

    // 6. Dispatched with supervisor confirmation
    const confirmedSms = await app.request(`/api/bookings/${seatData3.booking.bookingId}/send-sms`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-role': 'user' },
      body: JSON.stringify({ supervisorConfirmed: true }),
    });
    assert.equal(confirmedSms.status, 200);
  });

  await t.test('Use Case 3: Task Board Bulk Move, Batch Undo & Auditor 403', async () => {
    const taskIds: string[] = [];
    for (let i = 1; i <= 10; i++) {
      const res = await app.request('/api/tasks', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-role': 'team' },
        body: JSON.stringify({ title: `Board Task #${i}`, column: 'This Week', assignee: 'Dev' }),
      });
      assert.equal(res.status, 201);
      const data: any = await res.json();
      taskIds.push(data.taskId);
    }

    // Bulk move preview
    const previewRes = await app.request('/api/tasks/bulk-move?dryRun=true', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-role': 'team' },
      body: JSON.stringify({ taskIds, targetColumn: 'Next Week' }),
    });
    assert.equal(previewRes.status, 200);

    // Bulk move commit
    const commitRes = await app.request('/api/tasks/bulk-move', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-role': 'team' },
      body: JSON.stringify({ taskIds, targetColumn: 'Next Week' }),
    });
    assert.equal(commitRes.status, 200);
    const commitData: any = await commitRes.json();
    assert.equal(commitData.after.length, 10);

    // Batch Undo back to 'This Week'
    const undoRes = await app.request('/api/undo', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-role': 'team' },
      body: JSON.stringify({ undoToken: commitData.undoToken }),
    });
    assert.equal(undoRes.status, 200);
    for (const id of taskIds) {
      assert.equal(store.tasks.get(id)?.column, 'This Week');
    }

    // Auditor read is 200
    const summaryRes = await app.request('/api/board/summary', {
      headers: { 'x-role': 'auditor' },
    });
    assert.equal(summaryRes.status, 200);

    // Auditor mutation is 403 Forbidden
    const auditorMutateRes = await app.request('/api/tasks', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-role': 'auditor' },
      body: JSON.stringify({ title: 'Forbidden', column: 'Backlog', assignee: 'Auditor' }),
    });
    assert.equal(auditorMutateRes.status, 403);
  });

  await t.test('Full Operator Telemetry & Self-Measurement Run', async () => {
    const report = await runWithoutSdkPoc();
    assert.equal(report.filesSummary.totalFiles, 7);
    assert.ok(report.filesSummary.totalLoc > 200);
    assert.ok(report.verification.noPiiLeakedToAi);
    assert.ok(report.verification.concurrencySeatBlocked);
    assert.ok(report.verification.concurrencyInvoiceBlocked);
    assert.ok(report.verification.seatUndoRestored);
    assert.ok(report.verification.invoiceUndoRestored);
    assert.ok(report.verification.taskBatchUndoRestored);
    assert.ok(report.verification.auditorMutationBlocked);
    assert.ok(report.verification.unconfirmedSmsBlocked);
  });
});
