/**
 * @j-tech-sa/taac-ui — Unhandled Promise Rejections & Event Handler Resilience Test Suite
 *
 * Verifies ADV-02 / ADV-03:
 * When controller.undo(), controller.execute(), or controller.dryRun() throws an error,
 * UI event handlers in React and SolidJS gracefully catch the rejection,
 * ensuring process.on('unhandledRejection') receives 0 rejections, while
 * reactive state is properly transitioned to status: 'error'.
 *
 * Low-noise CPU: --test-concurrency=2. Zero GPU. Zero fixed ports.
 */

import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { z } from 'zod';
import { GlobalWindow } from 'happy-dom';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { defineTool } from '@j-tech-sa/taac';

// Setup module resolver for solid-js in RAM DOM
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

// Setup Happy-DOM in RAM
const win = new GlobalWindow({ url: 'http://localhost:3000' });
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

const { render } = await import('solid-js/web');
const {
  ToolActionForm: ReactForm,
  DryRunDiffCard: ReactDiff,
  ExecutionReceiptBar: ReactReceipt,
} = await import('../dist/react/index.js');
const {
  ToolActionForm: SolidForm,
  DryRunDiffCard: SolidDiff,
  ExecutionReceiptBar: SolidReceipt,
} = await import('../dist/solid/index.js');
const { createToolFormController, toUiFormDescriptor } = await import('../dist/index.js');

describe('UI Event Handler Resilience & Zero Unhandled Rejections (ADV-02 / ADV-03)', () => {
  let unhandledRejections: unknown[] = [];
  let onUnhandledRejection: (reason: unknown) => void;

  beforeEach(() => {
    unhandledRejections = [];
    onUnhandledRejection = (reason) => {
      unhandledRejections.push(reason);
    };
    process.on('unhandledRejection', onUnhandledRejection);
  });

  afterEach(() => {
    process.removeListener('unhandledRejection', onUnhandledRejection);
  });

  const testTool = defineTool({
    id: 'invoice.applyDiscount',
    version: '1.0.0',
    summary: 'Apply percentage discount to customer invoice',
    mutates: true,
    policy: { minRole: 'team', requireDryRunBeforeExecute: true },
    input: z.object({
      invoiceId: z.string().min(3),
      discountPercent: z.number().min(1).max(50),
    }),
    output: z.object({ success: z.boolean(), newTotal: z.number() }),
    execute: async () => ({ data: { success: true, newTotal: 85 } }),
  });

  const descriptor = toUiFormDescriptor(testTool);

  test('React ExecutionReceiptBar: clicking Undo on expired token produces 0 unhandled rejections', async () => {
    const ctrl = createToolFormController({
      tool: testTool,
      runtime: {
        dryRun: async () => ({}),
        execute: async () => ({}),
        undo: async () => {
          throw new Error('409 ERR_UNDO_EXPIRED: Token expired');
        },
      },
    });

    (ctrl as any).store.setState((s: any) => ({
      ...s,
      status: 'executed',
      executionReceipt: {
        tenantId: 'default',
        callerId: 'user-1',
        toolId: 'invoice.applyDiscount',
        idempotencyKey: 'k-1',
        inputHash: 'h1',
        outputHash: 'h2',
        data: { success: true },
        undoToken: 'expired-token-123',
        executedAtUnixMs: Date.now(),
      },
    }));

    const container = win.document.createElement('div') as any;
    win.document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(React.createElement(ReactReceipt, { controller: ctrl, descriptor }));
    });

    const undoBtn = container.querySelector('[data-testid="receipt-undo-btn"]') as HTMLButtonElement;
    assert.ok(undoBtn, 'Undo button must be rendered');

    await act(async () => {
      undoBtn.click();
    });
    await new Promise((r) => setTimeout(r, 50));

    assert.equal(ctrl.state.status, 'error');
    assert.ok(ctrl.state.errorMessage?.includes('409 ERR_UNDO_EXPIRED'));
    assert.equal(unhandledRejections.length, 0, 'Must produce 0 unhandled promise rejections on failed undo in React');

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  test('Solid ExecutionReceiptBar: clicking Undo on expired token produces 0 unhandled rejections', async () => {
    const ctrl = createToolFormController({
      tool: testTool,
      runtime: {
        dryRun: async () => ({}),
        execute: async () => ({}),
        undo: async () => {
          throw new Error('409 ERR_UNDO_EXPIRED: Token expired');
        },
      },
    });

    (ctrl as any).store.setState((s: any) => ({
      ...s,
      status: 'executed',
      executionReceipt: {
        tenantId: 'default',
        callerId: 'user-1',
        toolId: 'invoice.applyDiscount',
        idempotencyKey: 'k-1',
        inputHash: 'h1',
        outputHash: 'h2',
        data: { success: true },
        undoToken: 'expired-token-123',
        executedAtUnixMs: Date.now(),
      },
    }));

    const container = win.document.createElement('div') as any;
    win.document.body.appendChild(container);
    const dispose = render(() => SolidReceipt({ controller: ctrl, descriptor }), container);

    const undoBtn = container.querySelector('[data-testid="receipt-undo-btn"]') as HTMLButtonElement;
    assert.ok(undoBtn, 'Undo button must be rendered');

    undoBtn.click();
    await new Promise((r) => setTimeout(r, 50));

    assert.equal(ctrl.state.status, 'error');
    assert.ok(ctrl.state.errorMessage?.includes('409 ERR_UNDO_EXPIRED'));
    assert.equal(unhandledRejections.length, 0, 'Must produce 0 unhandled promise rejections on failed undo in SolidJS');

    dispose();
    container.remove();
  });

  test('React & Solid DryRunDiffCard: clicking Confirm on failing execute produces 0 unhandled rejections', async () => {
    const ctrl = createToolFormController({
      tool: testTool,
      runtime: {
        dryRun: async () => ({}),
        execute: async () => {
          throw new Error('409 ERR_DRYRUN_STATE_DRIFT: State drifted');
        },
        undo: async () => ({}),
      },
      initialValues: { invoiceId: 'INV-101', discountPercent: 10 },
    });

    (ctrl as any).store.setState((s: any) => ({
      ...s,
      status: 'preview',
      dryRunDiff: {
        canExecute: true,
        preconditionStateHash: 'sha256:pre',
        dryRunApprovalToken: 'tok-1',
        summary: 'Preview',
        diff: { before: {}, after: {} },
        reversible: true,
      },
    }));

    // React test
    const reactContainer = win.document.createElement('div') as any;
    win.document.body.appendChild(reactContainer);
    const root = createRoot(reactContainer);

    await act(async () => {
      root.render(React.createElement(ReactDiff, { controller: ctrl, descriptor, diff: ctrl.state.dryRunDiff }));
    });

    const reactConfirmBtn = reactContainer.querySelector('[data-testid="diff-confirm-btn"]') as HTMLButtonElement;
    assert.ok(reactConfirmBtn);

    await act(async () => {
      reactConfirmBtn.click();
    });
    await new Promise((r) => setTimeout(r, 50));

    assert.equal(ctrl.state.status, 'error');
    assert.ok(ctrl.state.errorMessage?.includes('409 ERR_DRYRUN_STATE_DRIFT'));
    assert.equal(unhandledRejections.length, 0, 'Must produce 0 unhandled promise rejections on failed execute in React');

    await act(async () => {
      root.unmount();
    });
    reactContainer.remove();

    // Solid test
    (ctrl as any).store.setState((s: any) => ({
      ...s,
      status: 'preview',
      errorMessage: null,
    }));

    const solidContainer = win.document.createElement('div') as any;
    win.document.body.appendChild(solidContainer);
    const dispose = render(() => SolidDiff({ controller: ctrl, descriptor, diff: ctrl.state.dryRunDiff! }), solidContainer);

    const solidConfirmBtn = solidContainer.querySelector('[data-testid="diff-confirm-btn"]') as HTMLButtonElement;
    assert.ok(solidConfirmBtn);

    solidConfirmBtn.click();
    await new Promise((r) => setTimeout(r, 50));

    assert.equal(ctrl.state.status, 'error');
    assert.ok(ctrl.state.errorMessage?.includes('409 ERR_DRYRUN_STATE_DRIFT'));
    assert.equal(unhandledRejections.length, 0, 'Must produce 0 unhandled promise rejections on failed execute in SolidJS');

    dispose();
    solidContainer.remove();
  });

  test('React & Solid ToolActionForm: submitting on failing dryRun produces 0 unhandled rejections', async () => {
    const ctrl = createToolFormController({
      tool: testTool,
      runtime: {
        dryRun: async () => {
          throw new Error('500 ERR_INTERNAL_SERVER_ERROR: Downstream service unavailable');
        },
        execute: async () => ({}),
        undo: async () => ({}),
      },
      initialValues: { invoiceId: 'INV-101', discountPercent: 10 },
    });

    // React test
    const reactContainer = win.document.createElement('div') as any;
    win.document.body.appendChild(reactContainer);
    const root = createRoot(reactContainer);

    await act(async () => {
      root.render(React.createElement(ReactForm, { controller: ctrl, descriptor }));
    });

    const reactFormEl = reactContainer.querySelector('form') as HTMLFormElement;
    assert.ok(reactFormEl);

    await act(async () => {
      reactFormEl.dispatchEvent(new win.Event('submit', { bubbles: true, cancelable: true }) as any);
    });
    await new Promise((r) => setTimeout(r, 50));

    assert.equal(ctrl.state.status, 'error');
    assert.ok(ctrl.state.errorMessage?.includes('500 ERR_INTERNAL_SERVER_ERROR'));
    assert.equal(unhandledRejections.length, 0, 'Must produce 0 unhandled promise rejections on failed dryRun in React');

    await act(async () => {
      root.unmount();
    });
    reactContainer.remove();

    // Solid test
    (ctrl as any).store.setState((s: any) => ({
      ...s,
      status: 'idle',
      errorMessage: null,
    }));

    const solidContainer = win.document.createElement('div') as any;
    win.document.body.appendChild(solidContainer);
    const dispose = render(() => SolidForm({ controller: ctrl, descriptor }), solidContainer);

    const solidFormEl = solidContainer.querySelector('form') as HTMLFormElement;
    assert.ok(solidFormEl);

    solidFormEl.dispatchEvent(new win.Event('submit', { bubbles: true, cancelable: true }) as any);
    await new Promise((r) => setTimeout(r, 50));

    assert.equal(ctrl.state.status, 'error');
    assert.ok(ctrl.state.errorMessage?.includes('500 ERR_INTERNAL_SERVER_ERROR'));
    assert.equal(unhandledRejections.length, 0, 'Must produce 0 unhandled promise rejections on failed dryRun in SolidJS');

    dispose();
    solidContainer.remove();
  });
});
