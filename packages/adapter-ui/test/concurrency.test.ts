/**
 * @j-tech-sa/taac-ui — Concurrency, Idempotency & Reactivity Test Suite
 *
 * Verifies:
 * 1. React DryRunDiffCard: 10 rapid clicks on Confirm debounced to 1 backend execute call.
 * 2. SolidJS DryRunDiffCard: 10 rapid clicks on Confirm debounced to 1 backend execute call.
 * 3. React ExecutionReceiptBar: 10 rapid clicks on Undo debounced to 1 backend undo call.
 * 4. SolidJS ExecutionReceiptBar: 10 rapid clicks on Undo debounced to 1 backend undo call.
 * 5. Standalone SolidJS ExecutionReceiptBar fine-grained reactivity when ctrl.undo() completes.
 * 6. Concurrent programmatic Promise.all calls on execute() deduplicate to 1 in-flight promise.
 * 7. Concurrent programmatic Promise.all calls on undo() deduplicate to 1 in-flight promise.
 *
 * Low-noise CPU: --test-concurrency=2. Zero GPU. Zero fixed ports.
 */

import { test, describe } from 'node:test';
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
  DryRunDiffCard: ReactDiff,
  ExecutionReceiptBar: ReactReceipt,
} = await import('../dist/react/index.js');
const {
  DryRunDiffCard: SolidDiff,
  ExecutionReceiptBar: SolidReceipt,
} = await import('../dist/solid/index.js');
const { createToolFormController, toUiFormDescriptor } = await import('../dist/index.js');

describe('Concurrency, Rapid Multi-Click & Reactivity (DEF-01 / DEF-02 / DEF-03)', () => {
  const mutationTool = defineTool({
    id: 'account.transferFunds',
    version: '1.0.0',
    summary: 'Transfer funds between sovereign accounts',
    mutates: true,
    policy: { minRole: 'team', requireDryRunBeforeExecute: true },
    input: z.object({
      targetAccount: z.string().min(3),
      amount: z.number().min(1),
    }),
    output: z.object({ success: z.boolean(), transferId: z.string() }),
    execute: async () => ({ data: { success: true, transferId: 'TX-100' } }),
  });

  const descriptor = toUiFormDescriptor(mutationTool);

  test('DEF-01: React Confirm button: 10 rapid clicks debounced to exactly 1 backend execute call', async () => {
    let executeCalls = 0;
    const ctrl = createToolFormController({
      tool: mutationTool,
      runtime: {
        dryRun: async () => ({ canExecute: true, diff: { before: { bal: 100 }, after: { bal: 50 } } }),
        execute: async () => {
          executeCalls++;
          await new Promise((r) => setTimeout(r, 30));
          return {
            tenantId: 'default',
            callerId: 'user-1',
            toolId: 'account.transferFunds',
            idempotencyKey: 'idemp-1',
            inputHash: 'hash-in',
            outputHash: 'hash-out',
            data: { success: true, transferId: 'TX-100' },
            undoToken: 'undo-tok-1',
            executedAtUnixMs: Date.now(),
          };
        },
        undo: async () => ({ undone: true }),
      },
      initialValues: { targetAccount: 'ACC-123', amount: 50 },
    });

    await ctrl.dryRun();
    assert.equal(ctrl.state.status, 'preview');

    const container = win.document.createElement('div') as any;
    win.document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(React.createElement(ReactDiff, {
        controller: ctrl,
        descriptor,
        diff: ctrl.state.dryRunDiff!,
      }));
    });

    const confirmBtn = container.querySelector('[data-testid="diff-confirm-btn"]') as HTMLButtonElement;
    assert.ok(confirmBtn, 'Confirm button must be rendered');

    // Fire 10 rapid clicks synchronously
    await act(async () => {
      for (let i = 0; i < 10; i++) {
        confirmBtn.click();
      }
    });

    await new Promise((r) => setTimeout(r, 60));
    assert.equal(executeCalls, 1, 'Backend execute must be called exactly once despite 10 rapid clicks in React');
    assert.equal(ctrl.state.status, 'executed');

    root.unmount();
    container.remove();
  });

  test('DEF-01: SolidJS Confirm button: 10 rapid clicks debounced to exactly 1 backend execute call', async () => {
    let executeCalls = 0;
    const ctrl = createToolFormController({
      tool: mutationTool,
      runtime: {
        dryRun: async () => ({ canExecute: true, diff: { before: { bal: 100 }, after: { bal: 50 } } }),
        execute: async () => {
          executeCalls++;
          await new Promise((r) => setTimeout(r, 30));
          return {
            tenantId: 'default',
            callerId: 'user-1',
            toolId: 'account.transferFunds',
            idempotencyKey: 'idemp-1',
            inputHash: 'hash-in',
            outputHash: 'hash-out',
            data: { success: true, transferId: 'TX-100' },
            undoToken: 'undo-tok-1',
            executedAtUnixMs: Date.now(),
          };
        },
        undo: async () => ({ undone: true }),
      },
      initialValues: { targetAccount: 'ACC-123', amount: 50 },
    });

    await ctrl.dryRun();
    assert.equal(ctrl.state.status, 'preview');

    const container = win.document.createElement('div') as any;
    win.document.body.appendChild(container);

    const dispose = render(
      () => SolidDiff({ controller: ctrl, descriptor, diff: ctrl.state.dryRunDiff! }),
      container
    );

    const confirmBtn = container.querySelector('[data-testid="diff-confirm-btn"]') as HTMLButtonElement;
    assert.ok(confirmBtn, 'Confirm button must be rendered');

    // Fire 10 rapid clicks synchronously
    for (let i = 0; i < 10; i++) {
      confirmBtn.click();
    }

    await new Promise((r) => setTimeout(r, 60));
    assert.equal(executeCalls, 1, 'Backend execute must be called exactly once despite 10 rapid clicks in SolidJS');
    assert.equal(ctrl.state.status, 'executed');

    dispose();
    container.remove();
  });

  test('DEF-02: React Undo button: 10 rapid clicks debounced to exactly 1 backend undo call', async () => {
    let undoCalls = 0;
    const ctrl = createToolFormController({
      tool: mutationTool,
      runtime: {
        dryRun: async () => ({ canExecute: true, diff: {} }),
        execute: async () => ({
          tenantId: 'default',
          callerId: 'user-1',
          toolId: 'account.transferFunds',
          idempotencyKey: 'idemp-1',
          inputHash: 'in',
          outputHash: 'out',
          data: { success: true },
          undoToken: 'undo-tok-2',
          executedAtUnixMs: Date.now(),
        }),
        undo: async () => {
          undoCalls++;
          await new Promise((r) => setTimeout(r, 30));
          return { undone: true };
        },
      },
      initialValues: { targetAccount: 'ACC-123', amount: 50 },
    });

    await ctrl.execute();
    assert.equal(ctrl.state.status, 'executed');

    const container = win.document.createElement('div') as any;
    win.document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(React.createElement(ReactReceipt, {
        controller: ctrl,
        descriptor,
      }));
    });

    const undoBtn = container.querySelector('[data-testid="receipt-undo-btn"]') as HTMLButtonElement;
    assert.ok(undoBtn, 'Undo button must be rendered');

    // Fire 10 rapid clicks synchronously
    await act(async () => {
      for (let i = 0; i < 10; i++) {
        undoBtn.click();
      }
    });

    await new Promise((r) => setTimeout(r, 60));
    assert.equal(undoCalls, 1, 'Backend undo must be called exactly once despite 10 rapid clicks in React');
    assert.equal(ctrl.state.status, 'undone');

    root.unmount();
    container.remove();
  });

  test('DEF-02: SolidJS Undo button: 10 rapid clicks debounced to exactly 1 backend undo call', async () => {
    let undoCalls = 0;
    const ctrl = createToolFormController({
      tool: mutationTool,
      runtime: {
        dryRun: async () => ({ canExecute: true, diff: {} }),
        execute: async () => ({
          tenantId: 'default',
          callerId: 'user-1',
          toolId: 'account.transferFunds',
          idempotencyKey: 'idemp-1',
          inputHash: 'in',
          outputHash: 'out',
          data: { success: true },
          undoToken: 'undo-tok-2',
          executedAtUnixMs: Date.now(),
        }),
        undo: async () => {
          undoCalls++;
          await new Promise((r) => setTimeout(r, 30));
          return { undone: true };
        },
      },
      initialValues: { targetAccount: 'ACC-123', amount: 50 },
    });

    await ctrl.execute();
    assert.equal(ctrl.state.status, 'executed');

    const container = win.document.createElement('div') as any;
    win.document.body.appendChild(container);

    const dispose = render(
      () => SolidReceipt({ controller: ctrl, descriptor }),
      container
    );

    const undoBtn = container.querySelector('[data-testid="receipt-undo-btn"]') as HTMLButtonElement;
    assert.ok(undoBtn, 'Undo button must be rendered');

    // Fire 10 rapid clicks synchronously
    for (let i = 0; i < 10; i++) {
      undoBtn.click();
    }

    await new Promise((r) => setTimeout(r, 60));
    assert.equal(undoCalls, 1, 'Backend undo must be called exactly once despite 10 rapid clicks in SolidJS');
    assert.equal(ctrl.state.status, 'undone');

    dispose();
    container.remove();
  });

  test('DEF-03: Standalone SolidJS ExecutionReceiptBar fine-grained reactivity upon undo', async () => {
    const ctrl = createToolFormController({
      tool: mutationTool,
      runtime: {
        dryRun: async () => ({ canExecute: true, diff: {} }),
        execute: async () => ({
          tenantId: 'default',
          callerId: 'user-1',
          toolId: 'account.transferFunds',
          idempotencyKey: 'idemp-1',
          inputHash: 'in',
          outputHash: 'out',
          data: { success: true },
          undoToken: 'undo-tok-3',
          executedAtUnixMs: Date.now(),
        }),
        undo: async () => {
          await new Promise((r) => setTimeout(r, 20));
          return { undone: true };
        },
      },
      initialValues: { targetAccount: 'ACC-123', amount: 50 },
    });

    await ctrl.execute();
    assert.equal(ctrl.state.status, 'executed');

    const container = win.document.createElement('div') as any;
    win.document.body.appendChild(container);

    const dispose = render(
      () => SolidReceipt({ controller: ctrl, descriptor }),
      container
    );

    const statusBadge = container.querySelector('[data-testid="execution-status-badge"]') as HTMLElement;
    const undoBtn = container.querySelector('[data-testid="receipt-undo-btn"]') as HTMLButtonElement;

    assert.ok(statusBadge, 'Status badge must exist');
    assert.ok(undoBtn, 'Undo button must exist');
    assert.ok(statusBadge.textContent?.includes('Verified Execution'), 'Initially shows Verified Execution');
    assert.equal(undoBtn.disabled, false, 'Initially button is enabled');

    // Trigger undo on controller
    await ctrl.undo();
    await new Promise((r) => setTimeout(r, 40));

    assert.ok(statusBadge.textContent?.includes('Operation Reverted'), 'Badge text must update reactively to Operation Reverted');
    assert.equal(undoBtn.disabled, true, 'Undo button must reactively become disabled');

    dispose();
    container.remove();
  });

  test('Concurrent programmatic Promise.all calls on execute() deduplicate to 1 execution', async () => {
    let executeCalls = 0;
    const ctrl = createToolFormController({
      tool: mutationTool,
      runtime: {
        dryRun: async () => ({ canExecute: true, diff: {} }),
        execute: async () => {
          executeCalls++;
          await new Promise((r) => setTimeout(r, 30));
          return {
            tenantId: 'default',
            callerId: 'user-1',
            toolId: 'account.transferFunds',
            idempotencyKey: 'idemp-concurrent',
            inputHash: 'in',
            outputHash: 'out',
            data: { success: true },
            undoToken: 'undo-tok-concurrent',
            executedAtUnixMs: Date.now(),
          };
        },
        undo: async () => ({ undone: true }),
      },
      initialValues: { targetAccount: 'ACC-123', amount: 50 },
    });

    const [r1, r2, r3] = await Promise.all([
      ctrl.execute(),
      ctrl.execute(),
      ctrl.execute(),
    ]);

    assert.equal(executeCalls, 1, 'Runtime execute must be called only once');
    assert.ok(r1, 'Receipt 1 must exist');
    assert.equal(r1, r2, 'Receipts must be identical');
    assert.equal(r2, r3, 'Receipts must be identical');
    assert.equal(ctrl.state.status, 'executed');
  });

  test('Concurrent programmatic Promise.all calls on undo() deduplicate to 1 undo call', async () => {
    let undoCalls = 0;
    const ctrl = createToolFormController({
      tool: mutationTool,
      runtime: {
        dryRun: async () => ({ canExecute: true, diff: {} }),
        execute: async () => ({
          tenantId: 'default',
          callerId: 'user-1',
          toolId: 'account.transferFunds',
          idempotencyKey: 'idemp-1',
          inputHash: 'in',
          outputHash: 'out',
          data: { success: true },
          undoToken: 'undo-tok-concurrent-undo',
          executedAtUnixMs: Date.now(),
        }),
        undo: async () => {
          undoCalls++;
          await new Promise((r) => setTimeout(r, 30));
          return { undone: true };
        },
      },
      initialValues: { targetAccount: 'ACC-123', amount: 50 },
    });

    await ctrl.execute();

    const [u1, u2] = await Promise.all([
      ctrl.undo(),
      ctrl.undo(),
    ]);

    assert.equal(undoCalls, 1, 'Runtime undo must be called only once');
    assert.equal(ctrl.state.status, 'undone');
  });

  test('DEF-04: Pre-execution undo() error does not poison inFlightUndo or deadlock future undo()', async () => {
    let undoCalls = 0;
    const ctrl = createToolFormController({
      tool: mutationTool,
      runtime: {
        dryRun: async () => ({ canExecute: true, diff: {} }),
        execute: async () => ({
          tenantId: 'default',
          callerId: 'user-1',
          toolId: 'account.transferFunds',
          idempotencyKey: 'idemp-def04-1',
          inputHash: 'in',
          outputHash: 'out',
          data: { success: true },
          undoToken: 'undo-tok-def04-1',
          executedAtUnixMs: Date.now(),
        }),
        undo: async () => {
          undoCalls++;
          await new Promise((r) => setTimeout(r, 20));
          return { reverted: true };
        },
      },
      initialValues: { targetAccount: 'ACC-123', amount: 50 },
    });

    // Step 1: Pre-execution undo() call must reject and NOT poison inFlightUndo
    let threw = false;
    try {
      await ctrl.undo();
    } catch (err: any) {
      threw = true;
      assert.match(err.message, /missing undoToken/);
    }
    assert.equal(threw, true, 'Pre-execution undo() must throw');
    assert.equal((ctrl as any).inFlightUndo, null, 'inFlightUndo must be null after pre-execution rejection');

    // Step 2: Execute tool to completion
    await ctrl.execute();
    assert.equal(ctrl.state.status, 'executed');
    assert.equal(ctrl.state.executionReceipt?.undoToken, 'undo-tok-def04-1');

    // Step 3: Legitimate post-execution undo() must succeed
    const undoRes = await ctrl.undo();
    assert.deepEqual(undoRes, { reverted: true });
    assert.equal(undoCalls, 1, 'Runtime undo must be called exactly once');
    assert.equal(ctrl.state.status, 'undone');
    assert.equal((ctrl as any).inFlightUndo, null, 'inFlightUndo must be null after successful undo');
  });

  test('DEF-04: Simultaneous Promise.all([execute(), undo()]) does not deadlock subsequent undo()', async () => {
    let undoCalls = 0;
    const ctrl = createToolFormController({
      tool: mutationTool,
      runtime: {
        dryRun: async () => ({ canExecute: true, diff: {} }),
        execute: async () => {
          await new Promise((r) => setTimeout(r, 25));
          return {
            tenantId: 'default',
            callerId: 'user-1',
            toolId: 'account.transferFunds',
            idempotencyKey: 'idemp-def04-2',
            inputHash: 'in',
            outputHash: 'out',
            data: { success: true },
            undoToken: 'undo-tok-def04-2',
            executedAtUnixMs: Date.now(),
          };
        },
        undo: async () => {
          undoCalls++;
          await new Promise((r) => setTimeout(r, 20));
          return { reverted: true };
        },
      },
      initialValues: { targetAccount: 'ACC-123', amount: 50 },
    });

    // Race execute() and undo() concurrently
    const [execRes, undoErr] = await Promise.all([
      ctrl.execute(),
      ctrl.undo().catch((err: any) => err),
    ]);

    assert.ok(execRes, 'Execute must succeed');
    assert.match((undoErr as any)?.message ?? '', /missing undoToken/, 'Simultaneous pre-execution undo must reject');
    assert.equal(ctrl.state.status, 'executed');
    assert.equal((ctrl as any).inFlightUndo, null, 'inFlightUndo must be null');

    // Now invoke undo legitimately
    const undoRes = await ctrl.undo();
    assert.deepEqual(undoRes, { reverted: true });
    assert.equal(undoCalls, 1, 'Backend undo must be called exactly once');
    assert.equal(ctrl.state.status, 'undone');
  });
});
