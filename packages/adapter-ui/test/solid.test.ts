/**
 * @j-tech-sa/taac-ui — SolidJS 70/20/10 Component Lifecycle Test Suite
 *
 * Interactive DOM tests executing completely in RAM via happy-dom.
 * Tests:
 * 1. <ToolActionForm /> input rendering, PDPL masking, and error validation
 * 2. <DryRunDiffCard /> before/after preview diff and confirm execution
 * 3. <ExecutionReceiptBar /> cryptographic digest, status, and 1-click Undo
 * 4. <ToolActionFlow /> full 3-step sequential progression
 * 5. UI Surface Guardrails:
 *    - Zero Keyboard Shortcuts (0 global listeners, 0 <kbd>)
 *    - Single-focus flow (1 primary CTA per step)
 *    - Outcome-First UI Copy (0 forbidden jargon words)
 *    - 70/20/10 visual design tokens
 *
 * Zero fixed ports. Zero GPU. Low-noise CPU.
 */

import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { z } from 'zod';
import { GlobalWindow } from 'happy-dom';
import { defineTool, pii } from '@j-tech-sa/taac';

// Setup module resolver to ensure solid-js & solid-js/web resolve to client dist in RAM DOM
const loaderCode = `
export async function resolve(specifier, context, nextResolve) {
  if (specifier === 'solid-js') {
    const orig = await nextResolve(specifier, context);
    return { url: orig.url.replace('/dist/server.js', '/dist/solid.js'), format: 'module', shortCircuit: true };
  }
  if (specifier === 'solid-js/web') {
    const orig = await nextResolve(specifier, context);
    return { url: orig.url.replace('/dist/server.js', '/dist/web.js'), format: 'module', shortCircuit: true };
  }
  return nextResolve(specifier, context);
}
`;
register('data:text/javascript;base64,' + Buffer.from(loaderCode).toString('base64'), import.meta.url);

// Global DOM in RAM
const win = new GlobalWindow({ url: 'http://localhost:3000' });
let obj = win;
while (obj && obj !== Object.prototype) {
  for (const p of Object.getOwnPropertyNames(obj)) {
    if (!(p in globalThis)) {
      try {
        const d = Object.getOwnPropertyDescriptor(obj, p);
        if (d) Object.defineProperty(globalThis, p, d);
      } catch {}
    }
  }
  obj = Object.getPrototypeOf(obj);
}
globalThis.window = win as any;
globalThis.document = win.document as any;
globalThis.Element = win.Element as any;
globalThis.SVGElement = win.SVGElement as any;

const { render } = await import('solid-js/web');
const {
  ToolActionForm,
  DryRunDiffCard,
  ExecutionReceiptBar,
  ToolActionFlow,
} = await import('../dist/solid/index.js');
const { createToolFormController } = await import('../dist/headless/index.js');
const { toUiFormDescriptor } = await import('../dist/index.js');
import type { ToolRuntimeClient } from '../dist/types.js';

describe('SolidJS 70/20/10 UI Components (@j-tech-sa/taac-ui/solid)', () => {
  let container: HTMLDivElement;
  let dispose: (() => void) | null | undefined = null;

  beforeEach(() => {
    container = win.document.createElement('div') as any;
    win.document.body.appendChild(container as any);
  });

  afterEach(() => {
    if (dispose) {
      dispose();
      dispose = null;
    }
    if (container?.parentNode) {
      container.parentNode.removeChild(container);
    }
  });

  const invoiceTool = defineTool({
    id: 'invoice.applyDiscount',
    version: '1.0.0',
    summary: 'Apply percentage discount to customer invoice',
    mutates: true,
    policy: { minRole: 'team', requireDryRunBeforeExecute: true },
    input: z.object({
      invoiceId: z.string().min(3, 'Invoice ID required'),
      discountPercent: z.number().min(1, 'Min 1%').max(50, 'Max 50%'),
      nationalId: pii(z.string().regex(/^[12]\d{9}$/), { category: 'national_id' }),
      notifyCustomer: z.boolean().default(true),
    }),
    output: z.object({ success: z.boolean(), newTotal: z.number() }),
    execute: async () => ({ data: { success: true, newTotal: 85 } }),
  });

  const createMockRuntime = (): ToolRuntimeClient => ({
    dryRun: async (_toolId, input) => ({
      canExecute: true,
      preconditionStateHash: 'sha256:precondition999',
      dryRunApprovalToken: 'approval-token-xyz',
      riskLevel: 'medium',
      summary: `Will apply ${input.discountPercent}% discount to ${input.invoiceId}`,
      diff: {
        before: { total: 100, status: 'unpaid' },
        after: { total: 85, status: 'discounted' },
      },
      reversible: true,
    }),
    execute: async (toolId) => ({
      tenantId: 'default',
      callerId: 'user-1',
      toolId,
      idempotencyKey: 'idemp-101',
      inputHash: 'sha256:input1234567890abcdef',
      outputHash: 'sha256:output1234567890abcdef',
      data: { success: true, newTotal: 85 },
      undoToken: 'undo-token-abc',
      executedAtUnixMs: Date.now(),
    }),
    undo: async (undoToken) => ({ undone: true, undoToken }),
  });

  test('ToolActionForm renders fields, bilingual labels, and PDPL masked placeholders', () => {
    const desc = toUiFormDescriptor(invoiceTool);
    const ctrl = createToolFormController({
      tool: invoiceTool,
      runtime: createMockRuntime(),
      initialValues: { invoiceId: 'INV-101', discountPercent: 15 },
    });

    dispose = render(() => ToolActionForm({ controller: ctrl, descriptor: desc, locale: 'en' }), container);

    // Verify rendered fields
    const invoiceInput = container.querySelector('input[name="invoiceId"]') as HTMLInputElement;
    assert.ok(invoiceInput, 'invoiceId input must be rendered');
    assert.equal(invoiceInput.value, 'INV-101');

    const discountInput = container.querySelector('input[name="discountPercent"]') as HTMLInputElement;
    assert.ok(discountInput, 'discountPercent input must be rendered');
    assert.equal(discountInput.value, '15');

    // Verify PDPL Masked placeholder and badge
    const nationalIdInput = container.querySelector('input[name="nationalId"]') as HTMLInputElement;
    assert.ok(nationalIdInput, 'nationalId input must be rendered');
    assert.equal(nationalIdInput.placeholder, '1******890');

    const pdplBadge = container.querySelector('[data-testid="pdpl-badge"]');
    assert.ok(pdplBadge, 'PDPL badge must be displayed');
    assert.equal(pdplBadge.textContent, 'PDPL Masked');

    // Verify Single Focus Submit CTA
    const submitBtn = container.querySelector('[data-testid="form-submit-btn"]') as HTMLButtonElement;
    assert.ok(submitBtn, 'Submit button must exist');
    assert.equal(submitBtn.textContent, 'Preview Changes');
  });

  test('ToolActionForm displays inline validation errors on invalid input', async () => {
    const desc = toUiFormDescriptor(invoiceTool);
    const ctrl = createToolFormController({
      tool: invoiceTool,
      runtime: createMockRuntime(),
      initialValues: { invoiceId: 'I', discountPercent: 99 }, // Invalid values
    });

    dispose = render(() => ToolActionForm({ controller: ctrl, descriptor: desc, locale: 'en' }), container);

    const submitBtn = container.querySelector('[data-testid="form-submit-btn"]') as HTMLButtonElement;
    submitBtn.click();

    // Allow async validate to settle
    await new Promise((r) => setTimeout(r, 60));

    const invError = container.querySelector('[data-testid="error-invoiceId"]');
    assert.ok(invError, 'Invoice error must be displayed');
    assert.ok(invError.textContent?.includes('Invoice ID required'));

    const discError = container.querySelector('[data-testid="error-discountPercent"]');
    assert.ok(discError, 'Discount error must be displayed');
    assert.ok(discError.textContent?.includes('Max 50%'));
  });

  test('DryRunDiffCard renders before/after diff panels and confirms execution', async () => {
    const ctrl = createToolFormController({
      tool: invoiceTool,
      runtime: createMockRuntime(),
      initialValues: { invoiceId: 'INV-102', discountPercent: 15, nationalId: '1000000890' },
    });

    await ctrl.dryRun();
    assert.equal(ctrl.state.status, 'preview');

    dispose = render(
      () =>
        DryRunDiffCard({
          controller: ctrl,
          descriptor: toUiFormDescriptor(invoiceTool),
          diff: ctrl.state.dryRunDiff!,
          locale: 'en',
        }),
      container
    );

    // Assert Diff Panels rendered
    const beforeContent = container.querySelector('[data-testid="diff-before-content"]');
    assert.ok(beforeContent?.textContent?.includes('"total": 100'));

    const afterContent = container.querySelector('[data-testid="diff-after-content"]');
    assert.ok(afterContent?.textContent?.includes('"total": 85'));

    // Assert Risk Badge
    const riskBadge = container.querySelector('[data-testid="risk-badge"]');
    assert.equal(riskBadge?.textContent, 'Medium Risk');

    // Assert Confirm CTA button
    const confirmBtn = container.querySelector('[data-testid="diff-confirm-btn"]') as HTMLButtonElement;
    assert.ok(confirmBtn);
    assert.equal(confirmBtn.textContent, 'Confirm & Apply');

    confirmBtn.click();
    await new Promise((r) => setTimeout(r, 50));

    assert.equal(ctrl.state.status, 'executed');
    assert.ok(ctrl.state.executionReceipt?.undoToken);
  });

  test('ExecutionReceiptBar renders cryptographic digest and executes 1-click Undo', async () => {
    const ctrl = createToolFormController({
      tool: invoiceTool,
      runtime: createMockRuntime(),
      initialValues: { invoiceId: 'INV-103', discountPercent: 15, nationalId: '1000000890' },
    });

    await ctrl.dryRun();
    await ctrl.execute();
    assert.equal(ctrl.state.status, 'executed');

    dispose = render(
      () =>
        ExecutionReceiptBar({
          controller: ctrl,
          receipt: ctrl.state.executionReceipt,
          locale: 'en',
        }),
      container
    );

    // Assert status badge
    const statusBadge = container.querySelector('[data-testid="execution-status-badge"]');
    assert.equal(statusBadge?.textContent, 'Verified Execution');

    // Assert truncated hashes
    const inputHash = container.querySelector('[data-testid="receipt-input-hash"]');
    assert.ok(inputHash?.textContent?.startsWith('sha256:input1234'));

    // Assert 1-Click Undo button
    const undoBtn = container.querySelector('[data-testid="receipt-undo-btn"]') as HTMLButtonElement;
    assert.ok(undoBtn);
    assert.equal(undoBtn.textContent, 'Revert Changes');

    undoBtn.click();
    await new Promise((r) => setTimeout(r, 50));

    assert.equal(ctrl.state.status, 'undone');
  });

  test('ToolActionFlow orchestrates full 3-step lifecycle with single-focus steps', async () => {
    const desc = toUiFormDescriptor(invoiceTool);
    const ctrl = createToolFormController({
      tool: invoiceTool,
      runtime: createMockRuntime(),
      initialValues: { invoiceId: 'INV-104', discountPercent: 20, nationalId: '1000000890' },
    });

    dispose = render(
      () => ToolActionFlow({ controller: ctrl, descriptor: desc, locale: 'en' }),
      container
    );

    // Step 1: Input Form active
    assert.ok(container.querySelector('[data-testid="tool-action-form"]'));
    assert.ok(!container.querySelector('[data-testid="dry-run-diff-card"]'));
    assert.ok(!container.querySelector('[data-testid="execution-receipt-bar"]'));

    // Submit -> Move to Step 2
    const submitBtn = container.querySelector('[data-testid="form-submit-btn"]') as HTMLButtonElement;
    submitBtn.click();
    await new Promise((r) => setTimeout(r, 60));

    // Step 2: Preview active
    assert.ok(!container.querySelector('[data-testid="tool-action-form"]'));
    assert.ok(container.querySelector('[data-testid="dry-run-diff-card"]'));
    assert.ok(!container.querySelector('[data-testid="execution-receipt-bar"]'));

    // Confirm -> Move to Step 3
    const confirmBtn = container.querySelector('[data-testid="diff-confirm-btn"]') as HTMLButtonElement;
    confirmBtn.click();
    await new Promise((r) => setTimeout(r, 60));

    // Step 3: Receipt active
    assert.ok(!container.querySelector('[data-testid="tool-action-form"]'));
    assert.ok(!container.querySelector('[data-testid="dry-run-diff-card"]'));
    assert.ok(container.querySelector('[data-testid="execution-receipt-bar"]'));

    // Undo -> transitions to undone
    const undoBtn = container.querySelector('[data-testid="receipt-undo-btn"]') as HTMLButtonElement;
    undoBtn.click();
    await new Promise((r) => setTimeout(r, 60));

    assert.equal(ctrl.state.status, 'undone');
  });

  test('Enforces Zero Keyboard Shortcuts, Single Focus, and Outcome-First Copy', () => {
    const desc = toUiFormDescriptor(invoiceTool);
    const ctrl = createToolFormController({
      tool: invoiceTool,
      runtime: createMockRuntime(),
      initialValues: { invoiceId: 'INV-105', discountPercent: 10, nationalId: '1000000890' },
    });

    dispose = render(
      () => ToolActionFlow({ controller: ctrl, descriptor: desc, locale: 'en' }),
      container
    );

    // 1. Pointer-first interaction: 0 <kbd> tags
    assert.equal(container.querySelectorAll('kbd').length, 0, 'Must have zero <kbd> elements');

    // 2. Single-focus surface: Exactly 1 primary CTA
    const primaryBtns = container.querySelectorAll('button[type="submit"]');
    assert.equal(primaryBtns.length, 1, 'Exactly one primary CTA allowed');

    // 3. Outcome-First Copy: Zero banned jargon in rendered DOM
    const text = container.textContent || '';
    const bannedJargon = ['Zod', 'AST', 'DAG', 'Tarjan', 'DDL', 'Myers diff', 'QVAC', 'SIMD', 'Standard Schema'];
    for (const word of bannedJargon) {
      assert.equal(
        text.toLowerCase().includes(word.toLowerCase()),
        false,
        `Banned jargon '${word}' found in rendered DOM text`
      );
    }
  });

  test('Parity: Solid ToolActionForm renders JSON textarea for object/array fields and ToolActionFlow invokes onComplete/onReset', async () => {
    const jsonTool = defineTool({
      id: 'meta.update',
      version: '1.0.0',
      summary: 'Update object metadata.',
      mutates: false,
      policy: { minRole: 'user', plane: 'plane-3' },
      input: z.object({
        metadata: z.object({ env: z.string() }),
      }),
      output: z.object({ ok: z.boolean() }),
      execute: async () => ({ data: { ok: true } }),
      goldenTests: [
        {
          name: 'accepts object input',
          input: { metadata: { env: 'prod' } },
          expectOutput: (out) => out.ok === true,
        },
      ],
    });

    const desc = toUiFormDescriptor(jsonTool);
    const mockRt = createMockRuntime();
    const ctrl = createToolFormController({
      tool: jsonTool,
      runtime: mockRt,
      initialValues: { metadata: { env: 'prod' } },
    });

    let completedToolId = '';
    let resetCount = 0;
    dispose = render(
      () =>
        ToolActionFlow({
          controller: ctrl,
          descriptor: desc,
          locale: 'en',
          onComplete: (receipt) => {
            completedToolId = receipt.toolId;
          },
          onReset: () => {
            resetCount += 1;
          },
        }),
      container
    );

    const textarea = container.querySelector('textarea#field-metadata[name="metadata"]') as HTMLTextAreaElement | null;
    assert.equal(textarea !== null, true);
    assert.equal((textarea?.value ?? '').includes('"env": "prod"'), true);

    const submitBtn = container.querySelector('[data-testid="form-submit-btn"]') as HTMLButtonElement;
    submitBtn.click();
    await new Promise((r) => setTimeout(r, 60));

    assert.equal(completedToolId, 'meta.update');
    const resetBtn = container.querySelector('[data-testid="flow-reset-btn"]') as HTMLButtonElement | null;
    assert.equal(resetBtn !== null, true);
    resetBtn?.click();
    assert.equal(resetCount, 1);
  });

  test('Parity: Solid boolean checkbox displays field label and DryRunDiffCard supports optional diff prop via controller', async () => {
    const termsTool = defineTool({
      id: 'terms.acceptSolid',
      version: '1.0.0',
      summary: 'Accept terms.',
      mutates: true,
      policy: { minRole: 'user', plane: 'plane-3' },
      input: z.object({
        acceptedTerms: z.boolean().describe('Accept Enterprise Policy'),
        code: z.string().min(4),
      }),
      output: z.object({ ok: z.boolean() }),
      dryRun: async () => ({
        canExecute: true,
        preconditionStateHash: 'hash-solid-opt',
        diff: { before: { acceptedTerms: false }, after: { acceptedTerms: true } },
        reversible: true,
      }),
      execute: async () => ({ data: { ok: true }, undoPayload: {} }),
      undo: async () => {},
      goldenTests: [
        { name: 'valid', input: { acceptedTerms: true, code: '1234' }, expectOutput: (o) => o.ok === true },
      ],
    });

    const desc = toUiFormDescriptor(termsTool);
    const mockRt = createMockRuntime();
    const ctrl = createToolFormController({
      tool: termsTool,
      runtime: mockRt,
      initialValues: { acceptedTerms: false, code: '1234' },
    });

    dispose = render(
      () => ToolActionForm({ controller: ctrl, descriptor: desc, locale: 'en' }),
      container
    );

    const boolWrapperText = container.querySelector('[data-testid="field-wrapper-acceptedTerms"]')?.textContent ?? '';
    assert.equal(boolWrapperText.includes('Accepted Terms'), true);
    dispose();
    dispose = undefined;

    await ctrl.dryRun();
    dispose = render(
      () => DryRunDiffCard({ controller: ctrl, descriptor: desc, locale: 'en' }),
      container
    );
    const cardEl = container.querySelector('[data-testid="dry-run-diff-card"]');
    assert.equal(cardEl !== null, true);
    const afterText = container.querySelector('[data-testid="diff-after-content"]')?.textContent ?? '';
    assert.equal(afterText.includes('"total": 85'), true);
    dispose();
    dispose = undefined;
  });

  test('Parity: Solid DryRunDiffCard & ExecutionReceiptBar execute controller actions before invoking callbacks', async () => {
    let executeCalls = 0;
    let undoCalls = 0;
    let confirmCbCalls = 0;
    let cancelCbCalls = 0;
    let undoCbCalls = 0;

    const trackedRuntime = {
      dryRun: async (_toolId: string, input: Record<string, unknown>) => ({
        canExecute: true,
        preconditionStateHash: 'hash-parity-solid',
        dryRunApprovalToken: 'approve-parity-solid',
        riskLevel: 'medium' as const,
        summary: `Apply ${String(input.discountPercent)}%`,
        diff: { before: { total: 100 }, after: { total: 80 } },
      }),
      execute: async (toolId: string) => {
        executeCalls += 1;
        return {
          tenantId: 't1',
          callerId: 'u1',
          toolId,
          idempotencyKey: 'idemp-parity',
          inputHash: 'sha256:in',
          outputHash: 'sha256:out',
          data: { newTotal: 80 },
          undoToken: 'undo-parity-solid',
          executedAtUnixMs: Date.now(),
        };
      },
      undo: async (undoToken: string) => {
        undoCalls += 1;
        return { undone: true, undoToken };
      },
    };

    // 1. Standalone DryRunDiffCard with BOTH controller and onCancel
    const cancelCtrl = createToolFormController({
      tool: invoiceTool,
      runtime: trackedRuntime,
      initialValues: { invoiceId: 'INV-P1', discountPercent: 20, nationalId: '1000000890' },
    });
    await cancelCtrl.dryRun();
    assert.equal(cancelCtrl.state.status, 'preview');

    dispose = render(
      () =>
        DryRunDiffCard({
          controller: cancelCtrl,
          descriptor: toUiFormDescriptor(invoiceTool),
          diff: cancelCtrl.state.dryRunDiff,
          locale: 'en',
          onCancel: () => {
            cancelCbCalls += 1;
          },
        }),
      container
    );
    const cancelBtn = container.querySelector('[data-testid="diff-cancel-btn"]') as HTMLButtonElement | null;
    assert.equal(cancelBtn !== null, true);
    cancelBtn?.click();
    assert.equal(cancelCtrl.state.status, 'idle');
    assert.equal(cancelCtrl.state.dryRunDiff === null, true);
    assert.equal(cancelCbCalls, 1);
    dispose();
    dispose = undefined;

    // 2. Standalone DryRunDiffCard with BOTH controller and onConfirm
    const execCtrl = createToolFormController({
      tool: invoiceTool,
      runtime: trackedRuntime,
      initialValues: { invoiceId: 'INV-P2', discountPercent: 20, nationalId: '1000000890' },
    });
    await execCtrl.dryRun();

    dispose = render(
      () =>
        DryRunDiffCard({
          controller: execCtrl,
          descriptor: toUiFormDescriptor(invoiceTool),
          diff: execCtrl.state.dryRunDiff,
          locale: 'en',
          onConfirm: () => {
            confirmCbCalls += 1;
          },
        }),
      container
    );
    const confirmBtn = container.querySelector('[data-testid="diff-confirm-btn"]') as HTMLButtonElement | null;
    assert.equal(confirmBtn !== null, true);
    confirmBtn?.click();
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(executeCalls, 1);
    assert.equal(execCtrl.state.status, 'executed');
    assert.equal(confirmCbCalls, 1);
    dispose();
    dispose = undefined;

    // 3. Standalone ExecutionReceiptBar with BOTH controller and onUndo
    dispose = render(
      () =>
        ExecutionReceiptBar({
          controller: execCtrl,
          receipt: execCtrl.state.executionReceipt,
          locale: 'en',
          onUndo: () => {
            undoCbCalls += 1;
          },
        }),
      container
    );
    const undoBtn = container.querySelector('[data-testid="receipt-undo-btn"]') as HTMLButtonElement | null;
    assert.equal(undoBtn !== null, true);
    undoBtn?.click();
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(undoCalls, 1);
    assert.equal(execCtrl.state.status, 'undone');
    assert.equal(undoCbCalls, 1);
    dispose();
    dispose = undefined;

    // 4. Full mutating ToolActionFlow executes exactly once and invokes onComplete once
    const desc = toUiFormDescriptor(invoiceTool);
    const flowCtrl = createToolFormController({
      tool: invoiceTool,
      runtime: trackedRuntime,
      initialValues: { invoiceId: 'INV-P3', discountPercent: 20, nationalId: '1000000890' },
    });
    let completedUndoToken = '';
    let resetCalls = 0;
    dispose = render(
      () =>
        ToolActionFlow({
          controller: flowCtrl,
          descriptor: desc,
          locale: 'en',
          onComplete: (receipt) => {
            completedUndoToken = receipt.undoToken ?? '';
          },
          onReset: () => {
            resetCalls += 1;
          },
        }),
      container
    );

    const submitBtn = container.querySelector('[data-testid="form-submit-btn"]') as HTMLButtonElement | null;
    assert.equal(submitBtn !== null, true);
    submitBtn?.click();
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(flowCtrl.state.status, 'preview');

    const flowConfirmBtn = container.querySelector('[data-testid="diff-confirm-btn"]') as HTMLButtonElement | null;
    assert.equal(flowConfirmBtn !== null, true);
    flowConfirmBtn?.click();
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(executeCalls, 2);
    assert.equal(flowCtrl.state.status, 'executed');
    assert.equal(completedUndoToken, 'undo-parity-solid');

    const flowResetBtn = container.querySelector('[data-testid="flow-reset-btn"]') as HTMLButtonElement | null;
    assert.equal(flowResetBtn !== null, true);
    flowResetBtn?.click();
    assert.equal(resetCalls, 1);
    assert.equal(flowCtrl.state.status, 'idle');
  });

  test('Solid DryRunDiffCard does not invoke onConfirm when execute() returns null, and ExecutionReceiptBar mounts reactively from idle', async () => {
    let executeCalls = 0;
    let confirmCalls = 0;
    const reactiveRuntime = {
      dryRun: async (_toolId: string, input: Record<string, unknown>) => ({
        canExecute: true,
        preconditionStateHash: 'hash-reactive-solid',
        dryRunApprovalToken: 'approve-reactive-solid',
        riskLevel: 'low' as const,
        summary: `Apply ${String(input.discountPercent)}%`,
        diff: { before: { total: 100 }, after: { total: 90 } },
      }),
      execute: async (toolId: string) => {
        executeCalls += 1;
        return {
          tenantId: 't1',
          callerId: 'u1',
          toolId,
          idempotencyKey: 'idemp-reactive-solid',
          inputHash: 'sha256:in',
          outputHash: 'sha256:out',
          data: { newTotal: 90 },
          undoToken: 'undo-reactive-solid',
          executedAtUnixMs: Date.now(),
        };
      },
      undo: async () => ({ undone: true }),
    };

    // 1. Validation-failed execute() -> null must NOT invoke onConfirm
    const invalidCtrl = createToolFormController({
      tool: invoiceTool,
      runtime: reactiveRuntime,
      initialValues: { invoiceId: 'INV-S3', discountPercent: 10, nationalId: '1000000890' },
    });
    await invalidCtrl.dryRun();
    invalidCtrl.form.setFieldValue('discountPercent', 999);

    dispose = render(
      () =>
        DryRunDiffCard({
          controller: invalidCtrl,
          descriptor: toUiFormDescriptor(invoiceTool),
          diff: {
            canExecute: true,
            preconditionStateHash: 'hash-reactive-solid',
            dryRunApprovalToken: 'approve-reactive-solid',
            riskLevel: 'low',
            summary: 'Stale preview diff',
            diff: { before: { total: 100 }, after: { total: 90 } },
          },
          locale: 'en',
          onConfirm: () => {
            confirmCalls += 1;
          },
        }),
      container
    );
    const confirmBtn = container.querySelector('[data-testid="diff-confirm-btn"]') as HTMLButtonElement | null;
    assert.equal(confirmBtn !== null, true);
    confirmBtn?.click();
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(executeCalls, 0);
    assert.equal(confirmCalls, 0);
    assert.equal(invalidCtrl.state.status, 'error');
    dispose();
    dispose = undefined;

    // 2. ExecutionReceiptBar mounted in idle state renders null, then mounts & updates reactively on execute/undo/reset
    const receiptCtrl = createToolFormController({
      tool: invoiceTool,
      runtime: reactiveRuntime,
      initialValues: { invoiceId: 'INV-S4', discountPercent: 10, nationalId: '1000000890' },
    });

    dispose = render(
      () =>
        ExecutionReceiptBar({
          controller: receiptCtrl,
          locale: 'en',
        }),
      container
    );
    assert.equal(container.querySelector('[data-testid="execution-receipt-bar"]') === null, true);

    await receiptCtrl.execute();
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(executeCalls, 1);
    assert.equal(container.querySelector('[data-testid="execution-receipt-bar"]') !== null, true);
    assert.equal(
      container.querySelector('[data-testid="execution-status-badge"]')?.textContent,
      'Verified Execution'
    );
    const undoBtn = container.querySelector('[data-testid="receipt-undo-btn"]') as HTMLButtonElement | null;
    assert.equal(undoBtn !== null, true);
    assert.equal(undoBtn?.disabled, false);

    await receiptCtrl.undo();
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(
      container.querySelector('[data-testid="execution-status-badge"]')?.textContent,
      'Operation Reverted'
    );
    assert.equal(undoBtn?.disabled, true);

    receiptCtrl.reset();
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(container.querySelector('[data-testid="execution-receipt-bar"]') === null, true);
  });

  test('Solid DryRunDiffCard & ToolActionFlow render field-level changes (EN & AR RTL) and preserve edited draft values on Back to Edit', async () => {
    const desc = toUiFormDescriptor(invoiceTool);
    let returnedInvoiceId = '';
    let returnedDiscount = 0;

    const ctrl = createToolFormController({
      tool: invoiceTool,
      runtime: createMockRuntime(),
      initialValues: { invoiceId: 'INV-800', discountPercent: 10, nationalId: '1000000890' },
    });

    dispose = render(
      () =>
        ToolActionFlow({
          controller: ctrl,
          descriptor: desc,
          locale: 'ar',
          onReturnToEdit: (vals) => {
            returnedInvoiceId = String(vals.invoiceId ?? '');
            returnedDiscount = Number(vals.discountPercent ?? 0);
          },
        }),
      container
    );

    // Edit form values before preview
    ctrl.setFieldValue('invoiceId', 'INV-888');
    ctrl.setFieldValue('discountPercent', 30);

    const submitBtn = container.querySelector('[data-testid="form-submit-btn"]') as HTMLButtonElement | null;
    assert.equal(submitBtn !== null, true);
    submitBtn?.click();
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(ctrl.state.status, 'preview');

    // Field-level change rows must render with RTL-isolated code delta
    const fieldChangesBox = container.querySelector('[data-testid="diff-field-changes"]');
    assert.equal(fieldChangesBox !== null, true);
    const totalDelta = container.querySelector('[data-testid="diff-change-delta-total"]') as HTMLElement | null;
    assert.equal(totalDelta !== null, true);
    assert.equal(totalDelta?.textContent, '100 -> 85');
    assert.equal(totalDelta?.style.direction, 'ltr');
    assert.equal(totalDelta?.style.unicodeBidi, 'isolate');

    // Click Back to Edit -> returns to Step 1 WITH user-edited values intact!
    const cancelBtn = container.querySelector('[data-testid="diff-cancel-btn"]') as HTMLButtonElement | null;
    assert.equal(cancelBtn !== null, true);
    cancelBtn?.click();
    await new Promise((r) => setTimeout(r, 40));

    assert.equal(ctrl.state.status, 'idle');
    assert.equal(returnedInvoiceId, 'INV-888');
    assert.equal(returnedDiscount, 30);

    const restoredInvInput = container.querySelector('input[name="invoiceId"]') as HTMLInputElement | null;
    const restoredDiscInput = container.querySelector('input[name="discountPercent"]') as HTMLInputElement | null;
    assert.equal(restoredInvInput !== null, true);
    assert.equal(restoredInvInput?.value, 'INV-888');
    assert.equal(restoredDiscInput?.value, '30');
  });

  test('Solid DryRunDiffCard disables Confirm when canExecute is false while keeping Back to Edit active and resolves descriptor riskLevel', async () => {
    const highRiskTool = defineTool({
      id: 'treasury.wireTransfer',
      version: '1.0.0',
      summary: 'Approve treasury wire transfer',
      mutates: true,
      policy: { minRole: 'admin', riskLevel: 'high' },
      input: z.object({ reference: z.string().min(3) }),
      output: z.object({ ok: z.boolean() }),
      execute: async () => ({ data: { ok: true } }),
    });
    const desc = toUiFormDescriptor(highRiskTool);
    let executeCalls = 0;
    let cancelCalls = 0;

    const ctrl = createToolFormController({
      tool: highRiskTool,
      initialValues: { reference: 'WIRE-900' },
      runtime: {
        dryRun: async () => ({
          canExecute: false,
          preconditionStateHash: 'sha256:blocked-wire',
          summary: 'Dual-signature approval required before wire release',
          diff: { before: { status: 'PENDING' }, after: { status: 'RELEASED' } },
        }),
        execute: async (toolId) => {
          executeCalls += 1;
          return {
            tenantId: 't1',
            callerId: 'u1',
            toolId,
            idempotencyKey: 'k1',
            inputHash: 'h1',
            outputHash: 'h2',
            data: { ok: true },
            executedAtUnixMs: 1,
          };
        },
        undo: async () => ({ undone: true }),
      },
    });

    await ctrl.dryRun();
    dispose = render(
      () =>
        DryRunDiffCard({
          controller: ctrl,
          descriptor: desc,
          diff: ctrl.state.dryRunDiff!,
          locale: 'en',
          onCancel: () => {
            cancelCalls += 1;
          },
        }),
      container
    );

    const riskBadge = container.querySelector('[data-testid="risk-badge"]');
    assert.equal(riskBadge?.textContent, 'High Risk');

    const confirmBtn = container.querySelector('[data-testid="diff-confirm-btn"]') as HTMLButtonElement | null;
    const cancelBtn = container.querySelector('[data-testid="diff-cancel-btn"]') as HTMLButtonElement | null;
    assert.equal(confirmBtn !== null, true);
    assert.equal(confirmBtn?.disabled, true);
    assert.equal(cancelBtn !== null, true);
    assert.equal(cancelBtn?.disabled, false);

    confirmBtn?.click();
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(executeCalls, 0);

    cancelBtn?.click();
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(cancelCalls, 1);
    assert.equal(ctrl.state.status, 'idle');
    assert.equal(ctrl.state.values.reference, 'WIRE-900');
  });
});
