/**
 * @j-tech-sa/taac-ui — Goal 1 Bridge, Parity & SolidJS Pure Node SSR Behavioral Tests
 *
 * Pure behavioral verification (0 fs.readFileSync source grepping):
 * 1. Pure Node SSR `renderToString` (`isServer === true`, 0 DOM globals) across all 5 SolidJS components
 * 2. SolidJS reactive `Input`/`Select`/`Checkbox` slot DOM sync without keystroke focus loss
 * 3. Zero double Card borders, zero slot style clobbering, and strictly 1 unique `data-testid` per slot
 * 4. `--jd-*` CSS custom-property bridge inheritance, `#0284C7` WCAG AA accent foreground, `compact` details, and controller error PII/stack scrubbing
 */

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { register } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { GlobalWindow } from 'happy-dom';
import type { Root } from 'react-dom/client';
import { defineTool, pii, createRegistry, createRuntime } from '@j-tech-sa/taac';
import type {
  TaacComponentSlots,
  TaacUiTheme,
  ToolRuntimeClient,
} from '../dist/types.js';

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

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const PKG_DIR = path.resolve(TEST_DIR, '..');

const win = new GlobalWindow({ url: 'http://localhost:3000' });
let proto: any = win;
while (proto && proto !== Object.prototype) {
  for (const p of Object.getOwnPropertyNames(proto)) {
    if (!(p in globalThis)) {
      try {
        const d = Object.getOwnPropertyDescriptor(proto, p);
        if (d) Object.defineProperty(globalThis, p, d);
      } catch {}
    }
  }
  proto = Object.getPrototypeOf(proto);
}
globalThis.window = win as any;
globalThis.document = win.document as any;
globalThis.Element = win.Element as any;
globalThis.HTMLInputElement = win.HTMLInputElement as any;
globalThis.HTMLSelectElement = win.HTMLSelectElement as any;
globalThis.HTMLTextAreaElement = win.HTMLTextAreaElement as any;
globalThis.SVGElement = win.SVGElement as any;
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const ReactMod = await import('react');
const React = ReactMod.default;
const { act } = ReactMod;
const { createRoot } = await import('react-dom/client');
const { render: solidRender, insert: solidInsert } = await import('solid-js/web');
const {
  DEFAULT_TAAC_THEME,
  JTECH_THEME,
  toTaacThemeCssVars,
  resolveComponentStyleTokens,
  toUiFormDescriptor,
  createToolFormController,
} = await import('../dist/index.js');
const { ToolActionFlow: ReactToolActionFlow } = await import('../dist/react/index.js');
const {
  ToolActionForm: SolidToolActionForm,
  ToolActionFlow: SolidToolActionFlow,
} = await import('../dist/solid/index.js');

async function waitForReact(predicate: () => boolean, timeoutMs = 1000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });
  }
}

async function waitForDom(predicate: () => boolean, timeoutMs = 1000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
}

describe('Goal 1 Bridge, Slot Parity, Sanitization & SolidJS SSR', () => {
  let container: HTMLDivElement;
  let reactRoot: Root | null = null;
  let solidDispose: (() => void) | null = null;

  beforeEach(() => {
    container = win.document.createElement('div') as unknown as HTMLDivElement;
    win.document.body.appendChild(container as any);
  });

  afterEach(() => {
    if (reactRoot) {
      act(() => {
        reactRoot!.unmount();
      });
      reactRoot = null;
    }
    if (solidDispose) {
      solidDispose();
      solidDispose = null;
    }
    container?.remove();
  });

  it('renders all 5 SolidJS components via pure Node renderToString with zero DOM globals', () => {
    const ssrScript = `
      import assert from 'node:assert/strict';
      import { z } from 'zod';
      import { isServer, renderToString } from 'solid-js/web';
      import { defineTool, pii, createRegistry, createRuntime } from '@j-tech-sa/taac';
      import { toUiFormDescriptor, createToolFormController } from './dist/index.js';
      import {
        ToolActionForm,
        DryRunDiffCard,
        ExecutionReceiptBar,
        ToolOutputView,
        ToolActionFlow,
      } from './dist/solid/index.js';
      import { jsx } from './dist/solid/jsx-runtime.js';

      assert.equal(isServer, true);
      assert.equal(typeof document, 'undefined');

      const tool = defineTool({
        id: 'ssr.invoice',
        version: '1.0.0',
        summary: 'Issue invoice',
        summaryAr: 'إصدار فاتورة',
        mutates: true,
        input: z.object({
          customer: z.string().min(2),
          nationalId: pii(z.string().length(10), { category: 'national_id' }),
          confirm: z.boolean().default(true),
        }),
        output: z.object({ invoiceNo: z.string(), status: z.string() }),
        outputDescriptor: { kind: 'kv', title: 'Invoice' },
        dryRun: async (input) => ({
          canExecute: true,
          preconditionStateHash: 'pre-ssr-1234',
          summary: 'Preview for ' + input.customer,
          diff: { before: { status: 'draft' }, after: { status: 'issued', customer: input.customer } },
          affectedRecords: 1,
        }),
        execute: async (input) => ({ data: { invoiceNo: 'INV-900', status: 'issued' } }),
        undo: async () => ({ reverted: true }),
        goldenTests: [{
          name: 'ssr-golden',
          mockPorts: () => ({}),
          input: { customer: 'Acme', nationalId: '1098765432', confirm: true },
          expectOutput: (o) => o.invoiceNo === 'INV-900',
        }],
      });

      const registry = await createRegistry({ tools: [tool] });
      const coreRt = createRuntime({ registry });
      let ssrSeq = 0;
      const makeCtx = (extra = {}) => ({
        tenantId: 't1',
        callerId: 'u1',
        callerRole: 'admin',
        idempotencyKey: 'ssr-' + (++ssrSeq),
        recipient: 'human',
        ports: {},
        computeStateHash: async () => 'pre-ssr-1234',
        nowIso: () => '2026-11-18T00:00:00.000Z',
        nowMs: () => 1795000000000,
        ...extra,
      });
      const rt = {
        dryRun: (id, inp) => coreRt.dryRun(id, makeCtx(), inp),
        execute: (id, inp, opts) => coreRt.execute(id, makeCtx({
          idempotencyKey: opts?.idempotencyKey ?? ('ssr-exec-' + (++ssrSeq)),
          dryRunApprovalToken: opts?.dryRunApprovalToken,
        }), inp, opts),
        undo: (tok) => coreRt.undo(tok, makeCtx()),
      };
      const descriptor = toUiFormDescriptor(tool);
      const ctrl = createToolFormController({ tool, runtime: rt });
      ctrl.setFieldValue('customer', 'Saudi Cloud Co');
      ctrl.setFieldValue('nationalId', '1098765432');
      await ctrl.dryRun();
      const diff = ctrl.state.dryRunDiff;
      await ctrl.execute();
      const receipt = ctrl.state.executionReceipt;

      const ssrSlots = {
        Card: (p) => jsx('div', { 'data-slot-card': '1', 'data-testid': p.testId, children: p.children }),
        Input: (p) => jsx('input', { id: p.id, value: p.value, type: p.type }),
        Checkbox: (p) => jsx('input', { id: p.id, type: 'checkbox', checked: p.checked }),
        Badge: (p) => jsx('span', { 'data-testid': p.testId, children: p.label }),
        Button: (p) => jsx('button', { type: p.type, 'data-testid': p.testId, children: p.label }),
      };

      const formHtml = renderToString(() => ToolActionForm({ controller: ctrl, descriptor, components: ssrSlots }));
      assert.ok(formHtml.includes('data-testid="tool-action-form"'));
      assert.ok(formHtml.includes('data-slot-card="1"'));
      assert.ok(formHtml.includes('data-testid="pdpl-badge"'));

      const diffHtml = renderToString(() => DryRunDiffCard({ descriptor, diff, compact: true, components: ssrSlots }));
      assert.ok(diffHtml.includes('data-testid="dry-run-diff-card"'));
      assert.ok(diffHtml.includes('data-testid="diff-technical-details"'));
      assert.ok(diffHtml.includes('data-testid="diff-confirm-btn"'));

      const receiptHtml = renderToString(() => ExecutionReceiptBar({ descriptor, receipt, compact: true, components: ssrSlots }));
      assert.ok(receiptHtml.includes('data-testid="execution-receipt-bar"'));
      assert.ok(receiptHtml.includes('data-testid="receipt-technical-details"'));

      const outHtml = renderToString(() => ToolOutputView({ descriptor: descriptor.outputDescriptor, data: receipt.data, locale: 'ar', dir: 'rtl', components: ssrSlots }));
      assert.ok(outHtml.includes('data-testid="tool-output-view"'));
      assert.ok(outHtml.includes('INV-900'));

      const flowHtml = renderToString(() => ToolActionFlow({ descriptor, controller: ctrl, locale: 'ar', dir: 'rtl', compact: true, components: ssrSlots }));
      assert.ok(flowHtml.includes('data-testid="tool-action-flow"'));
      assert.ok(flowHtml.includes('data-testid="flow-reset-btn"'));
    `;
    execFileSync(process.execPath, ['--input-type=module', '-e', ssrScript], {
      cwd: PKG_DIR,
      stdio: 'pipe',
      encoding: 'utf8',
    });
  });

  it('computes WCAG AA contrast for #0284C7 accentFg, preserves live var(--jd-*) bridge refs, and supports dark-safe badges', () => {
    const bridgeTheme: TaacUiTheme = {
      ...DEFAULT_TAAC_THEME,
      colors: {
        ...DEFAULT_TAAC_THEME.colors,
        neutralVoidDark: '#FFFFFF',
        signalCyan: '#0284C7',
      },
    };
    const tokensExplicit = resolveComponentStyleTokens(bridgeTheme);
    assert.strictEqual(tokensExplicit.rootCssVarOverrides['--taac-accent-fg'], '#0F172A');
    const cssVarsOut = toTaacThemeCssVars(bridgeTheme);
    assert.ok(cssVarsOut.includes('--taac-accent-fg: var(--jd-accent-fg, #0F172A);'));

    const darkCss = resolveComponentStyleTokens(undefined);
    assert.ok(darkCss.surfaceCard.startsWith('var(--jt-surface, var(--jd-surface-elevated, var(--taac-surface-card,'));
    assert.ok(darkCss.targetMin.startsWith('var(--jt-ctl-h, var(--jd-target-min, var(--taac-target-min,'));
    assert.ok(darkCss.badgeErrorBg.startsWith('var(--jt-crit-soft, var(--jd-surface-elevated, var(--taac-badge-error-bg,'));

    // Backwards-compatible --jd-* fallback when --jt-* is unset
    const liveBridgeTheme: TaacUiTheme = {
      ...JTECH_THEME,
      cssVars: `:root {
  --taac-bg: var(--jd-bg, #05070D);
  --taac-surface: var(--jd-surface, #0B1017);
  --taac-accent: var(--jd-accent, #09C4FD);
  --taac-accent-fg: var(--jd-accent-fg, #04222E);
  --taac-target-min: var(--jd-target-min, 44px);
}`,
    };
    const liveTokens = resolveComponentStyleTokens(liveBridgeTheme);
    assert.strictEqual(liveTokens.rootCssVarOverrides['--taac-bg'], 'var(--jd-bg, #05070D)');
    assert.strictEqual(liveTokens.rootCssVarOverrides['--taac-accent-fg'], 'var(--jd-accent-fg, #04222E)');
    assert.strictEqual(liveTokens.rootCssVarOverrides['--taac-target-min'], 'var(--jd-target-min, 44px)');

    // Canonical --jt-* -> --jd-* bridge override in liveBridgeTheme
    const liveJtBridgeTheme: TaacUiTheme = {
      ...JTECH_THEME,
      cssVars: `:root {
  --taac-bg: var(--jt-bg, var(--jd-bg, #000000));
  --taac-surface: var(--jt-surface, var(--jd-surface, #0A0A0A));
  --taac-accent: var(--jt-brand, var(--jd-accent, #09C4FD));
  --taac-accent-fg: var(--jd-accent-fg, #000000);
  --taac-cta-bg: var(--jt-cta-bg, var(--jd-cta-bg, #FAFAFA));
  --taac-cta-ink: var(--jt-cta-ink, var(--jd-cta-ink, #000000));
  --taac-target-min: var(--jt-ctl-h, var(--jd-target-min, 44px));
}`,
    };
    const liveJtTokens = resolveComponentStyleTokens(liveJtBridgeTheme);
    assert.strictEqual(liveJtTokens.rootCssVarOverrides['--taac-bg'], 'var(--jt-bg, var(--jd-bg, #000000))');
    assert.strictEqual(liveJtTokens.rootCssVarOverrides['--taac-surface'], 'var(--jt-surface, var(--jd-surface, #0A0A0A))');
    assert.strictEqual(liveJtTokens.rootCssVarOverrides['--taac-accent'], 'var(--jt-brand, var(--jd-accent, #09C4FD))');
    assert.strictEqual(liveJtTokens.rootCssVarOverrides['--taac-accent-fg'], 'var(--jd-accent-fg, #000000)');
    assert.strictEqual(liveJtTokens.rootCssVarOverrides['--taac-cta-bg'], 'var(--jt-cta-bg, var(--jd-cta-bg, #FAFAFA))');
    assert.strictEqual(liveJtTokens.rootCssVarOverrides['--taac-cta-ink'], 'var(--jt-cta-ink, var(--jd-cta-ink, #000000))');
    assert.strictEqual(liveJtTokens.rootCssVarOverrides['--taac-target-min'], 'var(--jt-ctl-h, var(--jd-target-min, 44px))');
  });

  it('scrubs Saudi PII and strips stack traces in single-line controller & UI error banners across React & Solid', async () => {
    const errTool = defineTool({
      id: 'err.sanitize',
      version: '1.0.0',
      summary: 'Error test tool',
      mutates: false,
      input: z.object({ note: z.string().min(1) }),
      output: z.object({ ok: z.boolean() }),
      execute: async () => {
        throw new Error(
          'Failure on 1098765432 and SA0380000000608010167519 at 0551234567\n    at internalSecret (/srv/app/secret.ts:44:9)'
        );
      },
      goldenTests: [],
    });

    const rt = {
      dryRun: async () => {
        throw new Error('Not used');
      },
      execute: async () => {
        throw new Error(
          'Failure on 1098765432 and SA0380000000608010167519 for user@example.com\n    at internalSecret (/srv/app/secret.ts:44:9)'
        );
      },
      undo: async () => ({ reverted: true }),
    };

    const descriptor = toUiFormDescriptor(errTool);
    const reactCtrl = createToolFormController({ tool: errTool, runtime: rt, initialValues: { note: 'hi' } });
    await act(async () => {
      reactRoot = createRoot(container);
      reactRoot.render(React.createElement(ReactToolActionFlow, { descriptor, controller: reactCtrl }));
    });
    await act(async () => {
      (container.querySelector('[data-testid="form-submit-btn"]') as HTMLButtonElement).click();
    });
    await waitForReact(() => (container.querySelector('[data-testid="form-error-banner"]')?.textContent ?? '').length > 0);

    const reactBanner = container.querySelector('[data-testid="form-error-banner"]')?.textContent ?? '';
    assert.ok(reactBanner.length > 0);
    assert.ok(!reactBanner.includes('1098765432'));
    assert.ok(!reactBanner.includes('SA0380000000608010167519'));
    assert.ok(!reactBanner.includes('user@example.com'));
    assert.ok(!reactBanner.includes('at internalSecret'));
    assert.ok(!reactBanner.includes('\n'));

    act(() => {
      reactRoot!.unmount();
    });
    reactRoot = null;

    const solidCtrl = createToolFormController({ tool: errTool, runtime: rt, initialValues: { note: 'hi' } });
    solidDispose = solidRender(
      () => SolidToolActionFlow({ descriptor, controller: solidCtrl }),
      container
    );
    await waitForDom(() => container.querySelector('[data-testid="form-submit-btn"]') !== null);
    (container.querySelector('[data-testid="form-submit-btn"]') as HTMLButtonElement).click();
    await waitForDom(() => (container.querySelector('[data-testid="form-error-banner"]')?.textContent ?? '').length > 0);

    const solidBanner = container.querySelector('[data-testid="form-error-banner"]')?.textContent ?? '';
    assert.ok(solidBanner.length > 0);
    assert.ok(!solidBanner.includes('1098765432'));
    assert.ok(!solidBanner.includes('SA0380000000608010167519'));
    assert.ok(!solidBanner.includes('at internalSecret'));
  });

  it('elides double borders, deduplicates data-testids, preserves SolidJS focus while syncing values, and collapses compact details', async () => {
    const flowTool = defineTool({
      id: 'slot.parity',
      version: '1.0.0',
      summary: 'Parity check tool',
      mutates: true,
      input: z.object({
        customerName: z.string().min(2),
        tier: z.enum(['standard', 'enterprise']).default('standard'),
        nationalId: pii(z.string().length(10), { category: 'national_id' }),
        agree: z.boolean().default(false),
      }),
      output: z.object({ recordId: z.string() }),
      outputDescriptor: { kind: 'kv', title: 'Result' },
      dryRun: async (input) => ({
        canExecute: true,
        preconditionStateHash: 'pre-hash-goal1',
        summary: `Update ${input.customerName}`,
        diff: { before: { customerName: 'Old Corp', tier: 'standard' }, after: input },
        fieldChanges: [
          {
            field: 'customerName',
            label: 'Customer Name',
            changeType: 'modified',
            before: 'Old Corp',
            after: input.customerName,
            beforeFormatted: 'Old Corp',
            afterFormatted: input.customerName,
            isPii: false,
          },
        ],
        affectedRecords: 1,
      }),
      execute: async () => ({ data: { recordId: 'REC-01' } }),
      undo: async () => ({ reverted: true }),
      goldenTests: [
        {
          name: 'parity-golden',
          mockPorts: () => ({}),
          input: { customerName: 'Beta', tier: 'standard', nationalId: '1098765432', agree: true },
          expectOutput: (o) => o.recordId === 'REC-01',
        },
      ],
    });

    const descriptor = toUiFormDescriptor(flowTool);
    const registry = await createRegistry({ tools: [flowTool] });
    const coreRt = createRuntime({ registry });
    let paritySeq = 0;
    const makeCtx = (opts?: {
      idempotencyKey?: string | undefined;
      dryRunApprovalToken?: string | undefined;
    }) => ({
      tenantId: 't1',
      callerId: 'u1',
      callerRole: 'admin' as const,
      idempotencyKey: opts?.idempotencyKey ?? `goal1-${++paritySeq}`,
      ...(opts?.dryRunApprovalToken !== undefined ? { dryRunApprovalToken: opts.dryRunApprovalToken } : {}),
      recipient: 'human' as const,
      ports: {},
      computeStateHash: async () => 'pre-hash-goal1',
      nowIso: () => '2026-11-18T00:00:00.000Z',
      nowMs: () => 1795000000000,
    });
    const rt: ToolRuntimeClient = {
      dryRun: (id, inp) => coreRt.dryRun(id, makeCtx(), inp),
      execute: (id, inp, opts) => coreRt.execute(id, makeCtx(opts), inp, opts),
      undo: (tok) => coreRt.undo(tok, makeCtx()),
    };

    const observedCardStyles: Array<Record<string, unknown> | undefined> = [];
    const observedInputStyles: Array<Record<string, unknown> | undefined> = [];

    const buildReactSlots = (): TaacComponentSlots<React.ReactNode> => ({
      Card: (p) => {
        observedCardStyles.push(p.style);
        return React.createElement(
          'div',
          { 'data-slot': 'card', 'data-testid': p.testId, style: { border: '1px solid blue', padding: '16px' } },
          p.children
        );
      },
      Input: (p) => {
        observedInputStyles.push(p.style);
        return React.createElement('input', {
          id: p.id,
          name: p.name,
          type: p.type,
          value: p.value,
          disabled: p.disabled,
          'aria-describedby': p.ariaDescribedBy,
          'aria-invalid': p.hasError ? 'true' : undefined,
          onChange: (e: React.ChangeEvent<HTMLInputElement>) => p.onChange(e.target.value),
        });
      },
      Select: (p) =>
        React.createElement(
          'select',
          {
            id: p.id,
            name: p.name,
            value: p.value,
            disabled: p.disabled,
            'aria-describedby': p.ariaDescribedBy,
            onChange: (e: React.ChangeEvent<HTMLSelectElement>) => p.onChange(e.target.value),
          },
          p.options.map((o) => React.createElement('option', { key: o.value, value: o.value }, o.label))
        ),
      Checkbox: (p) =>
        React.createElement('input', {
          id: p.id,
          name: p.name,
          type: 'checkbox',
          checked: p.checked,
          disabled: p.disabled,
          'aria-describedby': p.ariaDescribedBy,
          'aria-invalid': p.hasError ? 'true' : undefined,
          onChange: (e: React.ChangeEvent<HTMLInputElement>) => p.onChange(e.target.checked),
        }),
      // Badge intentionally omits p.testId to test syncSlotTestId fallback without duplicates
      Badge: (p) => React.createElement('span', { className: 'slot-badge' }, p.label),
      Button: (p) =>
        React.createElement(
          'button',
          { type: p.type, disabled: p.disabled, 'data-testid': p.testId, onClick: p.onClick },
          p.label
        ),
    });

    const reactCtrl = createToolFormController({
      tool: flowTool,
      runtime: rt,
      initialValues: { customerName: 'Alpha Co', tier: 'enterprise', nationalId: '1098765432', agree: true },
    });

    await act(async () => {
      reactRoot = createRoot(container);
      reactRoot.render(
        React.createElement(ReactToolActionFlow, {
          descriptor,
          controller: reactCtrl,
          components: buildReactSlots(),
          compact: true,
        })
      );
    });

    const formEl = container.querySelector('[data-testid="tool-action-form"]') as HTMLFormElement;
    assert.strictEqual(formEl.style.borderStyle, 'none');
    assert.strictEqual(formEl.style.padding, '0px');
    assert.strictEqual(container.querySelectorAll('[data-testid="pdpl-badge"]').length, 1);
    assert.strictEqual(container.querySelectorAll('[data-testid="form-submit-btn"]').length, 1);
    assert.ok(observedInputStyles.every((s) => !s || (!('background' in s) && !('border' in s))));
    assert.ok(observedCardStyles.every((s) => !s || (!('background' in s) && !('border' in s))));

    await act(async () => {
      (container.querySelector('[data-testid="form-submit-btn"]') as HTMLButtonElement).click();
    });
    await waitForReact(() => container.querySelectorAll('[data-testid="risk-badge"]').length === 1);
    assert.strictEqual(container.querySelectorAll('[data-testid="risk-badge"]').length, 1);
    assert.strictEqual(container.querySelectorAll('[data-testid="reversibility-badge"]').length, 1);
    assert.strictEqual(container.querySelectorAll('[data-testid="diff-cancel-btn"]').length, 1);
    assert.strictEqual(container.querySelectorAll('[data-testid="diff-confirm-btn"]').length, 1);
    const diffDetails = container.querySelector('[data-testid="diff-technical-details"]') as HTMLDetailsElement;
    assert.ok(diffDetails);
    assert.strictEqual(diffDetails.open, false);

    await act(async () => {
      (container.querySelector('[data-testid="diff-confirm-btn"]') as HTMLButtonElement).click();
    });
    await waitForReact(() => container.querySelectorAll('[data-testid="execution-status-badge"]').length === 1);
    assert.strictEqual(container.querySelectorAll('[data-testid="execution-status-badge"]').length, 1);
    assert.strictEqual(container.querySelectorAll('[data-testid="receipt-undo-btn"]').length, 1);
    assert.strictEqual(container.querySelectorAll('[data-testid="flow-reset-btn"]').length, 1);
    const receiptDetails = container.querySelector('[data-testid="receipt-technical-details"]') as HTMLDetailsElement;
    assert.ok(receiptDetails);
    assert.strictEqual(receiptDetails.open, false);

    act(() => {
      reactRoot!.unmount();
    });
    reactRoot = null;

    // Now test SolidJS 1.9 slot parity, DOM sync, focus preservation & disabled flow-reset-btn
    const solidCtrl = createToolFormController({
      tool: flowTool,
      runtime: rt,
      initialValues: { customerName: 'Alpha Co', tier: 'enterprise', nationalId: '1098765432', agree: true },
    });

    const solidSlots: TaacComponentSlots<any> = {
      Card: (p) => {
        const div = win.document.createElement('div') as unknown as HTMLDivElement;
        div.setAttribute('data-slot', 'card');
        if (p.testId) div.setAttribute('data-testid', p.testId);
        solidInsert(div as any, p.children);
        return div;
      },
      Input: (p) => {
        const inp = win.document.createElement('input') as unknown as HTMLInputElement;
        inp.id = p.id;
        inp.value = p.value;
        inp.addEventListener('input', () => p.onChange(inp.value));
        return inp;
      },
      Select: (p) => {
        const sel = win.document.createElement('select') as unknown as HTMLSelectElement;
        sel.id = p.id;
        for (const o of p.options) {
          const opt = win.document.createElement('option') as unknown as HTMLOptionElement;
          opt.value = o.value;
          opt.textContent = o.label;
          sel.appendChild(opt);
        }
        sel.value = p.value;
        sel.addEventListener('change', () => p.onChange(sel.value));
        return sel;
      },
      Checkbox: (p) => {
        const cb = win.document.createElement('input') as unknown as HTMLInputElement;
        cb.type = 'checkbox';
        cb.id = p.id;
        cb.checked = p.checked;
        cb.addEventListener('change', () => p.onChange(cb.checked));
        return cb;
      },
      // Omit testId on Badge to exercise syncSlotTestId
      Badge: (p) => {
        const sp = win.document.createElement('span') as unknown as HTMLSpanElement;
        sp.textContent = p.label;
        return sp;
      },
      Button: (p) => {
        const btn = win.document.createElement('button') as unknown as HTMLButtonElement;
        btn.type = p.type;
        btn.textContent = p.label;
        if (p.disabled) btn.disabled = true;
        if (p.testId) btn.setAttribute('data-testid', p.testId);
        if (p.onClick) btn.addEventListener('click', (e) => p.onClick!(e));
        return btn;
      },
    };

    solidDispose = solidRender(
      () =>
        SolidToolActionForm({
          descriptor,
          controller: solidCtrl,
          components: solidSlots,
        }),
      container
    );
    await waitForDom(
      () =>
        container.querySelector('[data-testid="tool-action-form"]') !== null &&
        container.querySelectorAll('[data-testid="pdpl-badge"]').length === 1
    );

    const solidForm = container.querySelector('[data-testid="tool-action-form"]') as HTMLFormElement;
    assert.strictEqual(solidForm.style.borderStyle, 'none');
    assert.strictEqual(container.querySelectorAll('[data-testid="pdpl-badge"]').length, 1);

    const custInput = container.querySelector('#field-customerName') as HTMLInputElement;
    custInput.focus();
    custInput.value = 'Typed Name';
    custInput.dispatchEvent(new win.Event('input', { bubbles: true }) as any);
    assert.strictEqual(win.document.activeElement, custInput);
    assert.strictEqual(solidCtrl.state.values.customerName, 'Typed Name');

    // Programmatic setFieldValue & reset must sync plain DOM slot inputs/checkboxes/selects
    solidCtrl.setFieldValue('customerName', 'Synced Name');
    solidCtrl.setFieldValue('agree', false);
    solidCtrl.setFieldValue('tier', 'standard');
    await waitForDom(() => (container.querySelector('#field-customerName') as HTMLInputElement)?.value === 'Synced Name');
    assert.strictEqual((container.querySelector('#field-customerName') as HTMLInputElement).value, 'Synced Name');
    assert.strictEqual((container.querySelector('#field-agree') as HTMLInputElement).checked, false);
    assert.strictEqual((container.querySelector('#field-tier') as HTMLSelectElement).value, 'standard');

    solidCtrl.reset();
    await waitForDom(() => (container.querySelector('#field-customerName') as HTMLInputElement)?.value === 'Alpha Co');
    assert.strictEqual((container.querySelector('#field-customerName') as HTMLInputElement).value, 'Alpha Co');

    solidDispose();
    solidDispose = null;

    // Verify Step 3 disabled flow-reset-btn in Solid ToolActionFlow
    await solidCtrl.dryRun();
    await solidCtrl.execute();
    solidDispose = solidRender(
      () =>
        SolidToolActionFlow({
          descriptor,
          controller: solidCtrl,
          components: solidSlots,
          compact: true,
          disabled: true,
        }),
      container
    );
    await waitForDom(() => container.querySelectorAll('[data-testid="flow-reset-btn"]').length === 1);
    assert.strictEqual(container.querySelectorAll('[data-testid="flow-reset-btn"]').length, 1);
    const resetBtn = container.querySelector('[data-testid="flow-reset-btn"]') as HTMLButtonElement;
    assert.strictEqual(resetBtn.disabled, true);
    resetBtn.click();
    assert.strictEqual(solidCtrl.state.status, 'executed');
  });
});
