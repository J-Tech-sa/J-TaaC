/**
 * @j-tech-sa/taac-ui — React Parity Component Test Suite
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
import { z } from 'zod';
import { GlobalWindow } from 'happy-dom';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { defineTool, pii } from '@j-tech-sa/taac';
import { toUiFormDescriptor, createToolFormController } from '../dist/index.js';
import type { ToolRuntimeClient } from '../dist/types.js';
import {
  ToolActionForm,
  DryRunDiffCard,
  ExecutionReceiptBar,
  ToolActionFlow,
} from '../dist/react/index.js';

describe('React Parity 70/20/10 UI Components (@j-tech-sa/taac-ui/react)', () => {
  let win: GlobalWindow;
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    win = new GlobalWindow({ url: 'http://localhost:3000' });
    let obj: any = win;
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
    (globalThis as any).window = win;
    (globalThis as any).document = win.document;
    (globalThis as any).Element = win.Element;
    (globalThis as any).SVGElement = win.SVGElement;
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

    container = win.document.createElement('div') as any;
    win.document.body.appendChild(container as any);
    root = createRoot(container as any);
  });

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root.unmount();
      });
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
      affectedRecords: 1,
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

  test('ToolActionForm renders fields, bilingual labels, and PDPL masked placeholders', async () => {
    const desc = toUiFormDescriptor(invoiceTool);
    const ctrl = createToolFormController({
      tool: invoiceTool,
      runtime: createMockRuntime(),
      initialValues: { invoiceId: 'INV-101', discountPercent: 15 },
    });

    await act(async () => {
      root.render(React.createElement(ToolActionForm, { controller: ctrl, descriptor: desc, locale: 'en' }));
    });

    // Check rendered inputs
    const invoiceInput = container.querySelector('input[name="invoiceId"]') as HTMLInputElement;
    assert.ok(invoiceInput, 'invoiceId input must be rendered');
    assert.equal(invoiceInput.value, 'INV-101');

    const discountInput = container.querySelector('input[name="discountPercent"]') as HTMLInputElement;
    assert.ok(discountInput, 'discountPercent input must be rendered');
    assert.equal(discountInput.value, '15');

    // Check PDPL Masked placeholder
    const nationalIdInput = container.querySelector('input[name="nationalId"]') as HTMLInputElement;
    assert.ok(nationalIdInput, 'nationalId input must be rendered');
    assert.equal(nationalIdInput.placeholder, '1******890');

    // Check PDPL badge
    const pdplBadge = container.querySelector('[data-testid="pdpl-badge"]');
    assert.ok(pdplBadge, 'PDPL badge must be displayed');
    assert.equal(pdplBadge.textContent, 'PDPL Masked');

    // Check Single Focus Submit CTA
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

    await act(async () => {
      root.render(React.createElement(ToolActionForm, { controller: ctrl, descriptor: desc, locale: 'en' }));
    });

    const submitBtn = container.querySelector('[data-testid="form-submit-btn"]') as HTMLButtonElement;
    await act(async () => {
      submitBtn.click();
      await new Promise((r) => setTimeout(r, 60));
    });

    // Error messages should appear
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

    // Trigger dryRun to enter preview state
    await ctrl.dryRun();
    assert.equal(ctrl.state.status, 'preview');

    await act(async () => {
      root.render(React.createElement(DryRunDiffCard, { controller: ctrl, diff: ctrl.state.dryRunDiff, locale: 'en' }));
    });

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

    // Confirm mutation
    await act(async () => {
      confirmBtn.click();
    });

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

    await act(async () => {
      root.render(React.createElement(ExecutionReceiptBar, { controller: ctrl, receipt: ctrl.state.executionReceipt, locale: 'en' }));
    });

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

    // Click Undo
    await act(async () => {
      undoBtn.click();
    });

    assert.equal(ctrl.state.status, 'undone');
    assert.equal(undoBtn.textContent, 'Reverted');
    assert.equal(undoBtn.disabled, true);
  });

  test('ToolActionFlow orchestrates full 3-step lifecycle with single-focus steps', async () => {
    const desc = toUiFormDescriptor(invoiceTool);
    const ctrl = createToolFormController({
      tool: invoiceTool,
      runtime: createMockRuntime(),
      initialValues: { invoiceId: 'INV-104', discountPercent: 20, nationalId: '1000000890' },
    });

    await act(async () => {
      root.render(React.createElement(ToolActionFlow, { controller: ctrl, descriptor: desc, locale: 'en' }));
    });

    // Step 1: Input Form active
    assert.ok(container.querySelector('[data-testid="tool-action-form"]'));
    assert.ok(!container.querySelector('[data-testid="dry-run-diff-card"]'));
    assert.ok(!container.querySelector('[data-testid="execution-receipt-bar"]'));

    // Click Preview
    const submitBtn = container.querySelector('[data-testid="form-submit-btn"]') as HTMLButtonElement;
    await act(async () => {
      submitBtn.click();
    });

    // Step 2: Preview Diff Card active
    assert.ok(!container.querySelector('[data-testid="tool-action-form"]'));
    assert.ok(container.querySelector('[data-testid="dry-run-diff-card"]'));
    assert.ok(!container.querySelector('[data-testid="execution-receipt-bar"]'));

    // Click Confirm & Apply
    const confirmBtn = container.querySelector('[data-testid="diff-confirm-btn"]') as HTMLButtonElement;
    await act(async () => {
      confirmBtn.click();
    });

    // Step 3: Execution Receipt Bar active
    assert.ok(!container.querySelector('[data-testid="tool-action-form"]'));
    assert.ok(!container.querySelector('[data-testid="dry-run-diff-card"]'));
    assert.ok(container.querySelector('[data-testid="execution-receipt-bar"]'));

    // Click Undo
    const undoBtn = container.querySelector('[data-testid="receipt-undo-btn"]') as HTMLButtonElement;
    await act(async () => {
      undoBtn.click();
    });

    assert.equal(ctrl.state.status, 'undone');
  });

  test('Enforces Zero Keyboard Shortcuts, Single Focus, and Outcome-First Copy', async () => {
    const desc = toUiFormDescriptor(invoiceTool);
    const ctrl = createToolFormController({
      tool: invoiceTool,
      runtime: createMockRuntime(),
      initialValues: { invoiceId: 'INV-105', discountPercent: 10, nationalId: '1000000890' },
    });

    await act(async () => {
      root.render(React.createElement(ToolActionFlow, { controller: ctrl, descriptor: desc, locale: 'en' }));
    });

    // 1. Pointer-first interaction: 0 <kbd> tags
    assert.equal(container.querySelectorAll('kbd').length, 0, 'Must have zero <kbd> elements');

    // 2. Single-focus surface: Exactly 1 primary CTA
    const primaryBtns = container.querySelectorAll('button[type="submit"]');
    assert.equal(primaryBtns.length, 1, 'Exactly one primary CTA allowed');

    // 3. Outcome-First Copy: Zero banned jargon in rendered DOM
    const text = container.textContent || '';
    const bannedJargon = ['Zod', 'AST', 'DAG', 'Tarjan', 'DDL', 'Myers diff', 'QVAC', 'SIMD', 'Standard Schema'];
    for (const word of bannedJargon) {
      assert.ok(!text.includes(word), `Forbidden technical jargon "${word}" must not appear in UI`);
    }
  });

  test('Parity: DryRunDiffCard renders falsy diffs (0 / false), ToolActionForm exposes field-* ids/disabled/pattern, and ToolActionFlow invokes onComplete/onReset', async () => {
    // 1. Falsy diff states (`0` and `false`) must render verbatim instead of falling back to "No previous state"
    const falsyTool = defineTool({
      id: 'flag.toggle',
      version: '1.0.0',
      summary: 'Toggle numeric/boolean flags.',
      mutates: true,
      policy: { minRole: 'user', plane: 'plane-3' },
      input: z.object({
        code: z.string().regex(/^[A-Z]{3}$/),
        metadata: z.object({ tag: z.string() }),
      }),
      output: z.object({ enabled: z.boolean() }),
      dryRun: async () => ({
        canExecute: true,
        preconditionStateHash: 'hash-falsy',
        diff: { before: 0, after: false },
        reversible: true,
      }),
      execute: async () => ({ data: { enabled: false }, undoPayload: {} }),
      undo: async () => {},
      goldenTests: [
        {
          name: 'runs falsy toggle',
          input: { code: 'ABC', metadata: { tag: 'x' } },
          expectOutput: (out) => out.enabled === false,
        },
      ],
    });

    const desc = toUiFormDescriptor(falsyTool);
    const mockRt = createMockRuntime();
    mockRt.dryRun = async () => ({
      canExecute: true,
      preconditionStateHash: 'hash-falsy-123456',
      summary: 'Toggle falsy values',
      diff: { before: 0, after: false },
      reversible: true,
    });
    const ctrl = createToolFormController({
      tool: falsyTool,
      runtime: mockRt,
      initialValues: { code: 'ABC', metadata: { tag: 'ok' } },
    });

    // Render disabled form + check label[for="field-*"] + pattern
    await act(async () => {
      root.render(React.createElement(ToolActionForm, { controller: ctrl, descriptor: desc, locale: 'en', disabled: true }));
    });
    const codeInput = container.querySelector('#field-code') as HTMLInputElement | null;
    assert.equal(codeInput !== null, true);
    assert.equal(codeInput?.disabled, true);
    assert.equal(codeInput?.getAttribute('pattern'), '^[A-Z]{3}$');
    assert.equal(container.querySelector('label[for="field-code"]') !== null, true);

    // Render ToolActionFlow with onComplete + onReset
    let completedToolId = '';
    let resetCount = 0;
    const activeCtrl = createToolFormController({
      tool: falsyTool,
      runtime: mockRt,
      initialValues: { code: 'ABC', metadata: { tag: 'ok' } },
    });

    await act(async () => {
      root.render(
        React.createElement(ToolActionFlow, {
          controller: activeCtrl,
          descriptor: desc,
          locale: 'en',
          onComplete: (receipt) => {
            completedToolId = receipt.toolId;
          },
          onReset: () => {
            resetCount += 1;
          },
        })
      );
    });

    const submitBtn = container.querySelector('[data-testid="form-submit-btn"]') as HTMLButtonElement;
    await act(async () => {
      submitBtn.click();
    });

    assert.equal(container.querySelector('[data-testid="diff-before-content"]')?.textContent, '0');
    assert.equal(container.querySelector('[data-testid="diff-after-content"]')?.textContent, 'false');

    const confirmBtn = container.querySelector('[data-testid="diff-confirm-btn"]') as HTMLButtonElement;
    await act(async () => {
      confirmBtn.click();
    });
    assert.equal(completedToolId, 'flag.toggle');

    const resetBtn = container.querySelector('[data-testid="flow-reset-btn"]') as HTMLButtonElement;
    await act(async () => {
      resetBtn.click();
    });
    assert.equal(resetCount, 1);
  });

  test('Controller preserves preview on blur and ToolActionForm does not invoke onSubmit on invalid submit', async () => {
    const tool = defineTool({
      id: 'terms.acceptReact',
      version: '1.0.0',
      summary: 'Accept terms.',
      mutates: true,
      policy: { minRole: 'user', plane: 'plane-3' },
      input: z.object({
        accepted: z.boolean().describe('Accept Terms'),
        code: z.string().min(4),
      }),
      output: z.object({ ok: z.boolean() }),
      dryRun: async () => ({
        canExecute: true,
        preconditionStateHash: 'h-terms',
        diff: { before: { accepted: false }, after: { accepted: true } },
        reversible: true,
      }),
      execute: async () => ({ data: { ok: true }, undoPayload: {} }),
      undo: async () => {},
      goldenTests: [
        { name: 'valid', input: { accepted: true, code: '1234' }, expectOutput: (o) => o.ok === true },
      ],
    });

    const desc = toUiFormDescriptor(tool);
    const mockRt = createMockRuntime();
    const ctrl = createToolFormController({
      tool,
      runtime: mockRt,
      initialValues: { accepted: true, code: '' },
    });

    let submitCount = 0;
    await act(async () => {
      root.render(
        React.createElement(ToolActionForm, {
          controller: ctrl,
          descriptor: desc,
          locale: 'en',
          onSubmit: () => {
            submitCount += 1;
          },
        })
      );
    });

    // Submit with invalid `code: ''` must NOT fire `onSubmit`
    const formEl = container.querySelector('form[data-testid="tool-action-form"]') as HTMLFormElement | null;
    assert.equal(formEl !== null, true);
    await act(async () => {
      formEl?.dispatchEvent(new (win as any).Event('submit', { bubbles: true, cancelable: true }));
    });
    assert.equal(ctrl.state.status, 'error');
    assert.equal(submitCount, 0);

    // Fix field, generate dryRun preview, verify blur does NOT discard preview, and edit DOES invalidate preview
    ctrl.setFieldValue('code', '9999');
    await ctrl.dryRun();
    assert.equal(ctrl.state.status, 'preview');
    ctrl.form.setFieldMeta('code', (m) => ({ ...m, isBlurred: true }));
    assert.equal(ctrl.state.status, 'preview');
    assert.equal(ctrl.state.dryRunDiff !== null, true);
    ctrl.setFieldValue('code', '8888');
    assert.equal(ctrl.state.status, 'idle');
    assert.equal(ctrl.state.dryRunDiff === null, true);
  });

  test('Parity: React DryRunDiffCard & ExecutionReceiptBar execute controller actions before invoking callbacks', async () => {
    let executeCalls = 0;
    let undoCalls = 0;
    let confirmCbCalls = 0;
    let cancelCbCalls = 0;
    let undoCbCalls = 0;

    const trackedRuntime = {
      dryRun: async (_toolId: string, input: Record<string, unknown>) => ({
        canExecute: true,
        preconditionStateHash: 'hash-parity-react',
        dryRunApprovalToken: 'approve-parity-react',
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
          undoToken: 'undo-parity-react',
          executedAtUnixMs: Date.now(),
        };
      },
      undo: async (undoToken: string) => {
        undoCalls += 1;
        return { undone: true, undoToken };
      },
    };

    const cancelCtrl = createToolFormController({
      tool: invoiceTool,
      runtime: trackedRuntime,
      initialValues: { invoiceId: 'INV-R1', discountPercent: 20, nationalId: '1000000890' },
    });
    await cancelCtrl.dryRun();

    await act(async () => {
      root.render(
        React.createElement(DryRunDiffCard, {
          controller: cancelCtrl,
          descriptor: toUiFormDescriptor(invoiceTool),
          diff: cancelCtrl.state.dryRunDiff,
          locale: 'en',
          onCancel: () => {
            cancelCbCalls += 1;
          },
        })
      );
    });
    const cancelBtn = container.querySelector('[data-testid="diff-cancel-btn"]') as HTMLButtonElement | null;
    assert.equal(cancelBtn !== null, true);
    await act(async () => {
      cancelBtn?.click();
    });
    assert.equal(cancelCtrl.state.status, 'idle');
    assert.equal(cancelCbCalls, 1);

    const execCtrl = createToolFormController({
      tool: invoiceTool,
      runtime: trackedRuntime,
      initialValues: { invoiceId: 'INV-R2', discountPercent: 20, nationalId: '1000000890' },
    });
    await execCtrl.dryRun();

    await act(async () => {
      root.render(
        React.createElement(DryRunDiffCard, {
          controller: execCtrl,
          descriptor: toUiFormDescriptor(invoiceTool),
          diff: execCtrl.state.dryRunDiff,
          locale: 'en',
          onConfirm: () => {
            confirmCbCalls += 1;
          },
        })
      );
    });
    const confirmBtn = container.querySelector('[data-testid="diff-confirm-btn"]') as HTMLButtonElement | null;
    assert.equal(confirmBtn !== null, true);
    await act(async () => {
      confirmBtn?.click();
    });
    assert.equal(executeCalls, 1);
    assert.equal(execCtrl.state.status, 'executed');
    assert.equal(confirmCbCalls, 1);

    await act(async () => {
      root.render(
        React.createElement(ExecutionReceiptBar, {
          controller: execCtrl,
          receipt: execCtrl.state.executionReceipt,
          locale: 'en',
          onUndo: () => {
            undoCbCalls += 1;
          },
        })
      );
    });
    const undoBtn = container.querySelector('[data-testid="receipt-undo-btn"]') as HTMLButtonElement | null;
    assert.equal(undoBtn !== null, true);
    await act(async () => {
      undoBtn?.click();
    });
    assert.equal(undoCalls, 1);
    assert.equal(execCtrl.state.status, 'undone');
    assert.equal(undoCbCalls, 1);
  });

  test('React DryRunDiffCard does not invoke onConfirm when execute() returns null on validation failure, and ExecutionReceiptBar mounts reactively', async () => {
    let executeCalls = 0;
    let confirmCalls = 0;
    const reactiveRuntime = {
      dryRun: async (_toolId: string, input: Record<string, unknown>) => ({
        canExecute: true,
        preconditionStateHash: 'hash-reactive-react',
        dryRunApprovalToken: 'approve-reactive-react',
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
          idempotencyKey: 'idemp-reactive',
          inputHash: 'sha256:in',
          outputHash: 'sha256:out',
          data: { newTotal: 90 },
          undoToken: 'undo-reactive-react',
          executedAtUnixMs: Date.now(),
        };
      },
      undo: async () => ({ undone: true }),
    };

    // 1. Validation-failed execute() -> null must NOT invoke onConfirm
    const invalidCtrl = createToolFormController({
      tool: invoiceTool,
      runtime: reactiveRuntime,
      initialValues: { invoiceId: 'INV-R3', discountPercent: 10, nationalId: '1000000890' },
    });
    await invalidCtrl.dryRun();
    // Corrupt discountPercent outside allowed 1..50 bounds directly in form state
    invalidCtrl.form.setFieldValue('discountPercent', 999);

    await act(async () => {
      root.render(
        React.createElement(DryRunDiffCard, {
          controller: invalidCtrl,
          descriptor: toUiFormDescriptor(invoiceTool),
          diff: {
            canExecute: true,
            preconditionStateHash: 'hash-reactive-react',
            dryRunApprovalToken: 'approve-reactive-react',
            riskLevel: 'low',
            summary: 'Stale preview diff',
            diff: { before: { total: 100 }, after: { total: 90 } },
          },
          locale: 'en',
          onConfirm: () => {
            confirmCalls += 1;
          },
        })
      );
    });
    const confirmBtn = container.querySelector('[data-testid="diff-confirm-btn"]') as HTMLButtonElement | null;
    assert.equal(confirmBtn !== null, true);
    await act(async () => {
      confirmBtn?.click();
    });
    assert.equal(executeCalls, 0);
    assert.equal(confirmCalls, 0);
    assert.equal(invalidCtrl.state.status, 'error');

    // 2. ExecutionReceiptBar mounted in idle state renders null, then mounts & unmounts reactively
    const receiptCtrl = createToolFormController({
      tool: invoiceTool,
      runtime: reactiveRuntime,
      initialValues: { invoiceId: 'INV-R4', discountPercent: 10, nationalId: '1000000890' },
    });
    await act(async () => {
      root.render(
        React.createElement(ExecutionReceiptBar, {
          controller: receiptCtrl,
          locale: 'en',
        })
      );
    });
    assert.equal(container.querySelector('[data-testid="execution-receipt-bar"]') === null, true);

    await act(async () => {
      await receiptCtrl.execute();
    });
    assert.equal(executeCalls, 1);
    assert.equal(container.querySelector('[data-testid="execution-receipt-bar"]') !== null, true);
    assert.equal(
      container.querySelector('[data-testid="execution-status-badge"]')?.textContent,
      'Verified Execution'
    );

    await act(async () => {
      await receiptCtrl.undo();
    });
    assert.equal(
      container.querySelector('[data-testid="execution-status-badge"]')?.textContent,
      'Operation Reverted'
    );

    await act(async () => {
      receiptCtrl.reset();
    });
    assert.equal(container.querySelector('[data-testid="execution-receipt-bar"]') === null, true);
  });

  test('React DryRunDiffCard & ToolActionFlow render field-level changes (EN & AR RTL) and preserve edited draft values on Back to Edit', async () => {
    const desc = toUiFormDescriptor(invoiceTool);
    let returnedInvoiceId = '';
    let returnedDiscount = 0;

    const ctrl = createToolFormController({
      tool: invoiceTool,
      runtime: createMockRuntime(),
      initialValues: { invoiceId: 'INV-700', discountPercent: 10, nationalId: '1000000890' },
    });

    await act(async () => {
      root.render(
        React.createElement(ToolActionFlow, {
          controller: ctrl,
          descriptor: desc,
          locale: 'ar',
          onReturnToEdit: (vals) => {
            returnedInvoiceId = String(vals.invoiceId ?? '');
            returnedDiscount = Number(vals.discountPercent ?? 0);
          },
        })
      );
    });

    // Edit form values before preview
    await act(async () => {
      ctrl.setFieldValue('invoiceId', 'INV-777');
      ctrl.setFieldValue('discountPercent', 25);
    });

    const submitBtn = container.querySelector('[data-testid="form-submit-btn"]') as HTMLButtonElement | null;
    assert.equal(submitBtn !== null, true);
    await act(async () => {
      submitBtn?.click();
    });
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
    await act(async () => {
      cancelBtn?.click();
    });

    assert.equal(ctrl.state.status, 'idle');
    assert.equal(returnedInvoiceId, 'INV-777');
    assert.equal(returnedDiscount, 25);

    const restoredInvInput = container.querySelector('input[name="invoiceId"]') as HTMLInputElement | null;
    const restoredDiscInput = container.querySelector('input[name="discountPercent"]') as HTMLInputElement | null;
    assert.equal(restoredInvInput !== null, true);
    assert.equal(restoredInvInput?.value, 'INV-777');
    assert.equal(restoredDiscInput?.value, '25');
  });

  test('React DryRunDiffCard disables Confirm when canExecute is false while keeping Back to Edit active and resolves descriptor riskLevel', async () => {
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
    await act(async () => {
      root.render(
        React.createElement(DryRunDiffCard, {
          controller: ctrl,
          descriptor: desc,
          diff: ctrl.state.dryRunDiff,
          locale: 'en',
          onCancel: () => {
            cancelCalls += 1;
          },
        })
      );
    });

    const riskBadge = container.querySelector('[data-testid="risk-badge"]');
    assert.equal(riskBadge?.textContent, 'High Risk');

    const confirmBtn = container.querySelector('[data-testid="diff-confirm-btn"]') as HTMLButtonElement | null;
    const cancelBtn = container.querySelector('[data-testid="diff-cancel-btn"]') as HTMLButtonElement | null;
    assert.equal(confirmBtn !== null, true);
    assert.equal(confirmBtn?.disabled, true);
    assert.equal(cancelBtn !== null, true);
    assert.equal(cancelBtn?.disabled, false);

    await act(async () => {
      confirmBtn?.click();
    });
    assert.equal(executeCalls, 0);

    await act(async () => {
      cancelBtn?.click();
    });
    assert.equal(cancelCalls, 1);
    assert.equal(ctrl.state.status, 'idle');
    assert.equal(ctrl.state.values.reference, 'WIRE-900');
  });

  test('Batch 7 (R2-UI-02): ToolActionFlow forwards disabled={true} to Step 1 ToolActionForm', async () => {
    const desc = toUiFormDescriptor(invoiceTool);
    const ctrl = createToolFormController({
      tool: invoiceTool,
      runtime: createMockRuntime(),
      initialValues: { invoiceId: 'INV-DIS', discountPercent: 15, nationalId: '1000000890' },
    });

    await act(async () => {
      root.render(
        React.createElement(ToolActionFlow, {
          controller: ctrl,
          descriptor: desc,
          locale: 'en',
          disabled: true,
        })
      );
    });

    const invInput = container.querySelector('input[name="invoiceId"]') as HTMLInputElement | null;
    const submitBtn = container.querySelector('[data-testid="form-submit-btn"]') as HTMLButtonElement | null;
    assert.equal(invInput !== null, true);
    assert.equal(invInput?.disabled, true);
    assert.equal(submitBtn !== null, true);
    assert.equal(submitBtn?.disabled, true);
  });
});
