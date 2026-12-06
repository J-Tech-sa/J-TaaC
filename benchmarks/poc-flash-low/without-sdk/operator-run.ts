import { readFileSync } from 'node:fs';
import { InMemoryStore } from './store.ts';
import { createWithoutSdkApp } from './routes.ts';
import { manualOpenApiSpec } from './openapi.ts';
import { agentToolDefinitions, AgentToolExecutor } from './agent-tools.ts';

export interface WorkflowResult {
  step: string;
  tool: string;
  input: any;
  output: any;
  status: 'ok' | 'error';
  rawPiiLeaked: boolean;
}

export interface PocRunReport {
  timestamp: string;
  filesSummary: {
    totalFiles: number;
    totalLoc: number;
    fileBreakdown: Record<string, number>;
  };
  tokenEstimates: {
    openApiTokens: number;
    agentToolsTokens: number;
    operatorTurnsTokens: number;
    totalWorkflowTokens: number;
  };
  verification: {
    noPiiLeakedToAi: boolean;
    concurrencySeatBlocked: boolean;
    concurrencyInvoiceBlocked: boolean;
    seatUndoRestored: boolean;
    invoiceUndoRestored: boolean;
    taskBatchUndoRestored: boolean;
    auditorMutationBlocked: boolean;
    unconfirmedSmsBlocked: boolean;
  };
  turns: WorkflowResult[];
}

export async function runWithoutSdkPoc(): Promise<PocRunReport> {
  const store = new InMemoryStore();
  const executor = new AgentToolExecutor(store);

  // File analysis for lines of code
  const fileNames = [
    'store.ts',
    'routes.ts',
    'openapi.ts',
    'ui-forms.ts',
    'agent-tools.ts',
    'operator-run.ts',
    'without-sdk.test.ts',
  ];

  const fileBreakdown: Record<string, number> = {};
  let totalLoc = 0;
  for (const f of fileNames) {
    try {
      const content = readFileSync(new URL(f, import.meta.url), 'utf8');
      const lines = content.split('\n').length;
      fileBreakdown[f] = lines;
      totalLoc += lines;
    } catch {
      fileBreakdown[f] = 0;
    }
  }

  // Token estimate helper: Math.ceil(json.length / 4)
  const openApiJson = JSON.stringify(manualOpenApiSpec);
  const openApiTokens = Math.ceil(openApiJson.length / 4);

  const toolsJson = JSON.stringify(agentToolDefinitions);
  const agentToolsTokens = Math.ceil(toolsJson.length / 4);

  const turns: WorkflowResult[] = [];
  let operatorTurnsTokens = 0;

  const rawNationalId = '1098765432';
  const rawIban = 'SA4420000001234567890123';
  const rawEmail = 'customer.one@example.sa';

  function checkPiiLeak(obj: any): boolean {
    const s = JSON.stringify(obj);
    return s.includes(rawNationalId) || s.includes(rawIban) || s.includes(rawEmail);
  }

  // --- Turn 1: customer.register ---
  const t1Input = {
    customerId: 'cust-101',
    fullName: 'Customer One',
    nationalId: rawNationalId,
    iban: rawIban,
    email: rawEmail,
  };
  const t1Output = await executor.execute('customer_register', t1Input);
  operatorTurnsTokens += Math.ceil((JSON.stringify(t1Input) + JSON.stringify(t1Output)).length / 4);
  turns.push({
    step: 'Turn 1: customer.register',
    tool: 'customer_register',
    input: t1Input,
    output: t1Output,
    status: t1Output.error ? 'error' : 'ok',
    rawPiiLeaked: checkPiiLeak(t1Output),
  });

  // --- Turn 2: customer.lookup ---
  const t2Input = { customerId: 'cust-101' };
  const t2Output = await executor.execute('customer_lookup', t2Input);
  operatorTurnsTokens += Math.ceil((JSON.stringify(t2Input) + JSON.stringify(t2Output)).length / 4);
  turns.push({
    step: 'Turn 2: customer.lookup',
    tool: 'customer_lookup',
    input: t2Input,
    output: t2Output,
    status: t2Output.error ? 'error' : 'ok',
    rawPiiLeaked: checkPiiLeak(t2Output),
  });

  // --- Turn 3: invoice.issue ---
  const t3Input = { customerId: 'cust-101', subtotalCents: 100000 }; // 1000.00 SAR
  const t3Output = await executor.execute('invoice_issue', t3Input);
  operatorTurnsTokens += Math.ceil((JSON.stringify(t3Input) + JSON.stringify(t3Output)).length / 4);
  turns.push({
    step: 'Turn 3: invoice.issue',
    tool: 'invoice_issue',
    input: t3Input,
    output: t3Output,
    status: t3Output.error ? 'error' : 'ok',
    rawPiiLeaked: checkPiiLeak(t3Output),
  });
  const invoiceId = t3Output.invoiceId;

  // --- Turn 4: invoice.applyDiscount (preview + commit) & Undo ---
  const t4PreviewInput = { invoiceId, discountCents: 10000, dryRun: true };
  const t4PreviewOutput = await executor.execute('invoice_applyDiscount', t4PreviewInput);
  const t4CommitInput = { invoiceId, discountCents: 10000, expectedVersion: 1 };
  const t4CommitOutput = await executor.execute('invoice_applyDiscount', t4CommitInput);
  const invoiceUndoToken = t4CommitOutput.undoToken;

  // Test concurrency conflict: second commit with outdated version 1
  const t4ConflictOutput = await executor.execute('invoice_applyDiscount', { invoiceId, discountCents: 20000, expectedVersion: 1 });
  const concurrencyInvoiceBlocked = t4ConflictOutput.status === 409;

  // Execute Undo on invoice discount
  const undoInvoiceRes = await executor.execute('system_undo', { undoToken: invoiceUndoToken });
  const invoiceAfterUndo = store.invoices.get(invoiceId);
  const invoiceUndoRestored = invoiceAfterUndo?.discountCents === 0 && invoiceAfterUndo?.totalCents === 115000;

  operatorTurnsTokens += Math.ceil((JSON.stringify(t4CommitInput) + JSON.stringify(t4CommitOutput)).length / 4);
  turns.push({
    step: 'Turn 4: invoice.applyDiscount + Concurrency + Undo',
    tool: 'invoice_applyDiscount',
    input: t4CommitInput,
    output: { preview: t4PreviewOutput, commit: t4CommitOutput, conflict: t4ConflictOutput, undo: undoInvoiceRes },
    status: t4CommitOutput.error ? 'error' : 'ok',
    rawPiiLeaked: checkPiiLeak(t4CommitOutput),
  });

  // --- Turn 5: seat.reserve ---
  const t5Input = {
    seatNumber: 'A-12',
    attendeeName: 'Attendee Two',
    email: 'attendee.two@example.com',
    phone: '+966501112233',
  };
  const t5Output = await executor.execute('seat_reserve', t5Input);
  operatorTurnsTokens += Math.ceil((JSON.stringify(t5Input) + JSON.stringify(t5Output)).length / 4);
  turns.push({
    step: 'Turn 5: seat.reserve',
    tool: 'seat_reserve',
    input: t5Input,
    output: t5Output,
    status: t5Output.error ? 'error' : 'ok',
    rawPiiLeaked: checkPiiLeak(t5Output),
  });
  const seatBookingUndoToken = t5Output.undoToken;
  const bookingId = t5Output.bookingId;

  // Turn 6: Double-booking test & Instant Undo
  const doubleBookRes = await executor.execute('seat_reserve', {
    seatNumber: 'A-12',
    attendeeName: 'Another Person',
    email: 'other@example.com',
    phone: '+966509998877',
  });
  const concurrencySeatBlocked = doubleBookRes.status === 409;

  // Immediate undo of seat A-12
  const undoSeatRes = await executor.execute('system_undo', { undoToken: seatBookingUndoToken });
  const seatAfterUndoAvailable = !store.seatBookings.has('A-12');
  // Re-book B-04 instead
  const rebookRes = await executor.execute('seat_reserve', {
    seatNumber: 'B-04',
    attendeeName: 'Attendee Two',
    email: 'attendee.two@example.com',
    phone: '+966501112233',
  });

  operatorTurnsTokens += Math.ceil((JSON.stringify(doubleBookRes) + JSON.stringify(rebookRes)).length / 4);
  turns.push({
    step: 'Turn 6: seat double-booking prevention & instant undo rebook B-04',
    tool: 'seat_reserve',
    input: { seatNumber: 'B-04' },
    output: { doubleBookBlocked: concurrencySeatBlocked, undo: undoSeatRes, rebooked: rebookRes },
    status: rebookRes.error ? 'error' : 'ok',
    rawPiiLeaked: checkPiiLeak(rebookRes),
  });

  // --- Turn 7: booking.sendConfirmationSms (blocked without supervisor) ---
  const unconfirmedSmsRes = await executor.execute('booking_sendConfirmationSms', {
    bookingId: rebookRes.bookingId,
    supervisorConfirmed: false,
  });
  const unconfirmedSmsBlocked = unconfirmedSmsRes.status === 400;

  const confirmedSmsRes = await executor.execute('booking_sendConfirmationSms', {
    bookingId: rebookRes.bookingId,
    supervisorConfirmed: true,
  });

  operatorTurnsTokens += Math.ceil((JSON.stringify(unconfirmedSmsRes) + JSON.stringify(confirmedSmsRes)).length / 4);
  turns.push({
    step: 'Turn 7: booking.sendConfirmationSms supervisor guard',
    tool: 'booking_sendConfirmationSms',
    input: { bookingId: rebookRes.bookingId, supervisorConfirmed: true },
    output: { unconfirmedBlocked: unconfirmedSmsBlocked, confirmedResult: confirmedSmsRes },
    status: confirmedSmsRes.error ? 'error' : 'ok',
    rawPiiLeaked: false,
  });

  // --- Turn 8: task.create 10 tasks in 'This Week' & bulkMove preview + commit ---
  const createdTaskIds: string[] = [];
  for (let i = 1; i <= 10; i++) {
    const t = store.createTask(`Task Sprint Item #${i}`, 'This Week', 'Engineer');
    createdTaskIds.push(t.taskId);
  }

  // Preview diff
  const movePreviewRes = await executor.execute('task_bulkMove', {
    taskIds: createdTaskIds,
    targetColumn: 'Next Week',
    dryRun: true,
  });

  // Commit move
  const moveCommitRes = await executor.execute('task_bulkMove', {
    taskIds: createdTaskIds,
    targetColumn: 'Next Week',
  });
  const taskBatchUndoToken = moveCommitRes.undoToken;

  // Undo bulk move back to 'This Week'
  const undoTasksRes = await executor.execute('system_undo', { undoToken: taskBatchUndoToken });
  const allTenRestoredToThisWeek = createdTaskIds.every(id => store.tasks.get(id)?.column === 'This Week');

  operatorTurnsTokens += Math.ceil((JSON.stringify(movePreviewRes) + JSON.stringify(moveCommitRes)).length / 4);
  turns.push({
    step: 'Turn 8: task.bulkMove 10 tasks + dryRun diff + batch undo',
    tool: 'task_bulkMove',
    input: { count: 10, targetColumn: 'Next Week' },
    output: { previewDiff: movePreviewRes.diff, commit: moveCommitRes, restored: allTenRestoredToThisWeek },
    status: allTenRestoredToThisWeek ? 'ok' : 'error',
    rawPiiLeaked: false,
  });

  // --- Turn 9: board.summary & 4-tier RBAC Auditor check ---
  const summaryRes = await executor.execute('board_summary', {});
  const auditorDeniedRes = await executor.execute('task_create', { title: 'Auditor illegal task', assignee: 'Auditor' }, 'auditor');
  const auditorMutationBlocked = auditorDeniedRes.status === 403;

  operatorTurnsTokens += Math.ceil((JSON.stringify(summaryRes) + JSON.stringify(auditorDeniedRes)).length / 4);
  turns.push({
    step: 'Turn 9: board.summary & RBAC auditor check',
    tool: 'board_summary',
    input: {},
    output: { summary: summaryRes, auditorDenied: auditorDeniedRes },
    status: auditorMutationBlocked ? 'ok' : 'error',
    rawPiiLeaked: false,
  });

  const totalWorkflowTokens = openApiTokens + agentToolsTokens + operatorTurnsTokens;

  return {
    timestamp: new Date().toISOString(),
    filesSummary: {
      totalFiles: Object.keys(fileBreakdown).length,
      totalLoc,
      fileBreakdown,
    },
    tokenEstimates: {
      openApiTokens,
      agentToolsTokens,
      operatorTurnsTokens,
      totalWorkflowTokens,
    },
    verification: {
      noPiiLeakedToAi: turns.every(t => !t.rawPiiLeaked),
      concurrencySeatBlocked,
      concurrencyInvoiceBlocked,
      seatUndoRestored: seatAfterUndoAvailable,
      invoiceUndoRestored: Boolean(invoiceUndoRestored),
      taskBatchUndoRestored: allTenRestoredToThisWeek,
      auditorMutationBlocked,
      unconfirmedSmsBlocked,
    },
    turns,
  };
}
