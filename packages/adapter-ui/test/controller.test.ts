import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';
import { defineTool } from '@j-tech-sa/taac';
import { createToolFormController } from '../src/headless/controller.ts';
import { maskCreditCard, maskPii } from '../src/mask.ts';
import type { ToolRuntimeClient } from '../src/types.ts';

describe('ToolFormController Headless Engine', () => {
  const invoiceTool = defineTool({
    id: 'invoice.applyDiscount',
    version: '1.0.0',
    summary: 'Apply percentage discount to invoice',
    mutates: true,
    policy: { minRole: 'team', requireDryRunBeforeExecute: true },
    input: z.object({
      invoiceId: z.string().min(3, 'Invoice ID required'),
      discountPercent: z.number().min(1, 'Discount min 1%').max(50, 'Discount max 50%'),
    }),
    output: z.object({ success: z.boolean(), newTotal: z.number() }),
    execute: async () => ({ data: { success: true, newTotal: 90 } }),
  });

  const createMockRuntime = (): ToolRuntimeClient => ({
    dryRun: async (_toolId, input) => ({
      canExecute: true,
      preconditionStateHash: 'sha256:pre123',
      dryRunApprovalToken: 'approval-token-xyz',
      riskLevel: 'medium',
      summary: `Will apply ${input.discountPercent}% discount to ${input.invoiceId}`,
      diff: { before: { total: 100 }, after: { total: 90 } },
    }),
    execute: async (toolId) => ({
      tenantId: 'default',
      callerId: 'user-1',
      toolId,
      idempotencyKey: 'idemp-1',
      inputHash: 'hash-in',
      outputHash: 'hash-out',
      data: { success: true, newTotal: 90 },
      undoToken: 'undo-token-abc',
      executedAtUnixMs: Date.now(),
    }),
    undo: async (undoToken) => ({ undone: true, undoToken }),
  });

  test('initializes with default values and idle status', () => {
    const ctrl = createToolFormController({
      tool: invoiceTool,
      runtime: createMockRuntime(),
      initialValues: { invoiceId: 'INV-100', discountPercent: 10 },
    });

    const s = ctrl.state;
    assert.equal(s.status, 'idle');
    assert.equal(s.values.invoiceId, 'INV-100');
    assert.equal(s.values.discountPercent, 10);
    assert.equal(s.isDirty, false);
    assert.equal(s.isValid, true);
    assert.equal(s.dryRunDiff, null);
  });

  test('validates input and populates field error map', async () => {
    const ctrl = createToolFormController({
      tool: invoiceTool,
      runtime: createMockRuntime(),
      initialValues: { invoiceId: 'I', discountPercent: 75 }, // Both invalid
    });

    const valid = await ctrl.validate();
    assert.equal(valid, false);
    assert.equal(ctrl.state.status, 'error');
    assert.ok(ctrl.state.errors.invoiceId);
    assert.ok(ctrl.state.errors.discountPercent);
  });

  test('executes full tri-phase mutation lifecycle (dryRun -> execute -> undo)', async () => {
    const runtime = createMockRuntime();
    let dryRunCalled = false;
    let executeCalled = false;
    let undoCalled = false;

    const ctrl = createToolFormController({
      tool: invoiceTool,
      runtime,
      initialValues: { invoiceId: 'INV-200', discountPercent: 15 },
      onDryRun: () => { dryRunCalled = true; },
      onExecute: () => { executeCalled = true; },
      onUndo: () => { undoCalled = true; },
    });

    // 1. Dry Run
    const diff = await ctrl.dryRun();
    assert.ok(diff);
    assert.equal(ctrl.state.status, 'preview');
    assert.equal(ctrl.state.dryRunDiff?.dryRunApprovalToken, 'approval-token-xyz');
    assert.equal(dryRunCalled, true);

    // 2. Execute
    const receipt = await ctrl.execute();
    assert.ok(receipt);
    assert.equal(ctrl.state.status, 'executed');
    assert.equal(ctrl.state.executionReceipt?.undoToken, 'undo-token-abc');
    assert.equal(executeCalled, true);

    // 3. Undo
    const undoRes = await ctrl.undo();
    assert.ok(undoRes);
    assert.equal(ctrl.state.status, 'undone');
    assert.equal(undoCalled, true);

    // 4. Reset
    ctrl.reset();
    assert.equal(ctrl.state.status, 'idle');
    assert.equal(ctrl.state.dryRunDiff, null);
    assert.equal(ctrl.state.executionReceipt, null);
  });

  test('subscription unwrapping provides clean unsubscribe cleanup function', () => {
    const ctrl = createToolFormController({
      tool: invoiceTool,
      runtime: createMockRuntime(),
      initialValues: { invoiceId: 'INV-300', discountPercent: 20 },
    });

    let calls = 0;
    const unsubscribe = ctrl.subscribe(() => {
      calls++;
    });

    assert.equal(typeof unsubscribe, 'function');
    ctrl.setFieldValue('discountPercent', 25);
    assert.ok(calls >= 1);

    unsubscribe();
    const currentCalls = calls;
    ctrl.setFieldValue('discountPercent', 30);
    assert.equal(calls, currentCalls); // No further invocations after unsubscribe
  });

  test('returnToEdit() preserves user-edited draft values while rejectPreview() emits PDPL-scrubbed feedback', async () => {
    let returnedDiscount: number | undefined;
    let rejectedFeedbackReason = '';
    let rejectedFeedbackDecision = '';

    const ctrl = createToolFormController({
      tool: invoiceTool,
      runtime: createMockRuntime(),
      initialValues: { invoiceId: 'INV-400', discountPercent: 10 },
      onReturnToEdit: (vals) => {
        returnedDiscount = vals.discountPercent as number;
      },
      onRejectPreview: (fb) => {
        rejectedFeedbackReason = fb.reason ?? '';
        rejectedFeedbackDecision = fb.decision;
      },
    });

    // User edits discountPercent from 10 -> 35 and runs preview
    ctrl.setFieldValue('discountPercent', 35);
    assert.equal(ctrl.state.isDirty, true);
    await ctrl.dryRun();
    assert.equal(ctrl.state.status, 'preview');
    assert.equal(ctrl.state.dryRunDiff !== null, true);

    // Non-destructive returnToEdit preserves edited 35 (unlike reset() which reverts to 10)
    ctrl.returnToEdit();
    assert.equal(ctrl.state.status, 'idle');
    assert.equal(ctrl.state.dryRunDiff === null, true);
    assert.equal(ctrl.state.values.discountPercent, 35);
    assert.equal(ctrl.state.isDirty, true);
    assert.equal(returnedDiscount, 35);

    // Re-preview and rejectPreview with raw Saudi phone in note -> scrubbed to pii_ref
    await ctrl.dryRun();
    const fb = ctrl.rejectPreview({
      reason: 'Verify with +966501234567 and lower to 20%',
      adjustments: [{ field: 'discountPercent', requestedValue: 20 }],
      recipient: 'ai',
    });
    assert.equal(ctrl.state.status, 'idle');
    assert.equal(ctrl.state.values.discountPercent, 35);
    assert.equal(rejectedFeedbackDecision, 'revise');
    assert.equal(fb.decision, 'revise');
    assert.equal(fb.piiScrubbed, true);
    assert.equal(rejectedFeedbackReason.includes('966501234567'), false);
    assert.equal(fb.agentPrompt.includes('966501234567'), false);
  });

  test('fails closed on execute() when dryRunDiff.canExecute is false, avoids preview validation flicker, and masks idempotently', async () => {
    let executeCalls = 0;
    const blockedCtrl = createToolFormController({
      tool: invoiceTool,
      initialValues: { invoiceId: 'INV-500', discountPercent: 15 },
      runtime: {
        dryRun: async () => ({
          canExecute: false,
          preconditionStateHash: 'sha256:blocked',
          summary: 'Credit hold active on account',
          diff: { before: { total: 100 }, after: { total: 85 } },
        }),
        execute: async (toolId) => {
          executeCalls += 1;
          return {
            tenantId: 'default',
            callerId: 'u1',
            toolId,
            idempotencyKey: 'k1',
            inputHash: 'h1',
            outputHash: 'h2',
            data: { success: true, newTotal: 85 },
            executedAtUnixMs: 1,
          };
        },
        undo: async () => ({ undone: true }),
      },
    });

    await blockedCtrl.dryRun();
    assert.equal(blockedCtrl.state.status, 'preview');
    const blockedReceipt = await blockedCtrl.execute();
    assert.equal(blockedReceipt, null);
    assert.equal(executeCalls, 0);
    assert.equal(blockedCtrl.state.status, 'error');
    assert.equal(blockedCtrl.state.errorMessage, 'Credit hold active on account');

    blockedCtrl.returnToEdit();
    assert.equal(blockedCtrl.state.status, 'idle');
    assert.equal(blockedCtrl.state.values.invoiceId, 'INV-500');

    // Verify 0 validating->idle step-1 flicker when executing from preview
    const observedStatuses: string[] = [];
    const smoothCtrl = createToolFormController({
      tool: invoiceTool,
      runtime: createMockRuntime(),
      initialValues: { invoiceId: 'INV-501', discountPercent: 10 },
    });
    await smoothCtrl.dryRun();
    smoothCtrl.subscribe((s) => observedStatuses.push(s.status));
    await smoothCtrl.execute();
    assert.equal(observedStatuses.includes('idle'), false);
    assert.deepEqual(observedStatuses, ['preview', 'executing', 'executed']);

    // Verify client-side maskPii idempotency on address & credit card
    assert.equal(maskPii(maskPii('Olaya Tower, Riyadh', 'address'), 'address'), 'Ola***');
    assert.equal(maskCreditCard(maskCreditCard('4111222233334444')), '************4444');
  });

  test('Batch 7 (R2-UI-03): stale dryRun finally block after returnToEdit() does not overwrite active second dryRun', async () => {
    let resolveFirst!: (val: any) => void;
    let resolveSecond!: (val: any) => void;
    let notifyFirstEntered!: () => void;
    let notifySecondEntered!: () => void;
    const firstEntered = new Promise<void>((r) => {
      notifyFirstEntered = r;
    });
    const secondEntered = new Promise<void>((r) => {
      notifySecondEntered = r;
    });

    let dryRunCalls = 0;
    const deferredRuntime: ToolRuntimeClient = {
      dryRun: async () => {
        dryRunCalls += 1;
        if (dryRunCalls === 1) {
          notifyFirstEntered();
          return new Promise((res) => {
            resolveFirst = res;
          });
        }
        notifySecondEntered();
        return new Promise((res) => {
          resolveSecond = res;
        });
      },
      execute: createMockRuntime().execute,
      undo: createMockRuntime().undo,
    };

    const ctrl = createToolFormController({
      tool: invoiceTool,
      runtime: deferredRuntime,
      initialValues: { invoiceId: 'INV-R2UI', discountPercent: 15 },
    });

    const p1 = ctrl.dryRun();
    await firstEntered;

    ctrl.returnToEdit();
    const p2 = ctrl.dryRun();
    await secondEntered;

    // Settle stale call #1 while call #2 is still in flight
    resolveFirst({
      canExecute: true,
      preconditionStateHash: 'stale-hash',
      dryRunApprovalToken: 'stale-token',
      riskLevel: 'low',
      summary: 'stale',
      diff: { before: { total: 100 }, after: { total: 85 } },
    });
    assert.equal(await p1, null);

    // Concurrent dryRun() while #2 is still active must coalesce onto #2 (inFlightDryRun was NOT cleared by #1)
    const p2Dup = ctrl.dryRun();
    assert.equal(dryRunCalls, 2);

    resolveSecond({
      canExecute: true,
      preconditionStateHash: 'fresh-hash',
      dryRunApprovalToken: 'fresh-token',
      riskLevel: 'medium',
      summary: 'fresh',
      diff: { before: { total: 100 }, after: { total: 85 } },
    });

    const [res2, res2Dup] = await Promise.all([p2, p2Dup]);
    assert.equal(res2?.preconditionStateHash, 'fresh-hash');
    assert.equal(res2Dup?.preconditionStateHash, 'fresh-hash');
    assert.equal(ctrl.state.status, 'preview');
    assert.equal(ctrl.state.dryRunDiff?.dryRunApprovalToken, 'fresh-token');
  });
});
