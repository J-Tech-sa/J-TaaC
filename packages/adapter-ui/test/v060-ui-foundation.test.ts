// SPDX-License-Identifier: Apache-2.0
/**
 * @j-tech-sa/taac-ui — v0.6.0 UI Foundation Alignment & --jt-* Inheritance Test Suite
 *
 * Pure behavioral verification against compiled `dist/` exports, React 19, SolidJS 1.9
 * (client Happy-DOM + pure Node SSR `renderToString`), and Shadow DOM:
 * 1. v0.5.0 Backwards Compatibility (NEUTRAL_THEME default, inline default, unlayered stylesheet, 6/6 slots, --jd-* fallback)
 * 2. --jt-* > --jd-* > --taac-* Precedence & Linear-Time Sanitization (< 50 ms on 50 KB ReDoS)
 * 3. Carbon Black / Paper White Presets & Component Contracts (0 purple, monochrome CTAs, #FFFFFF light inputs, 6px diff dots)
 * 4. Optional @layer Cascade Wrapping in toTaacUiStylesheet(theme, { includeVars, layer })
 * 5. Adaptive Sizing CSS (30px/32px/38px desktop + @media (max-width: 1023px), (pointer: coarse) 44px/48px touch)
 * 6. Direct --jt-* Host Integration (zero manual --jd- or --taac- shims, Dark/Light, EN LTR/AR RTL, CSP style-src-attr 'none', ShadowRoot)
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
import { defineTool, pii, createRegistry, createRuntime, InMemoryUndoLedger } from '@j-tech-sa/taac';
import type {
  TaacComponentSlots,
  TaacUiStylesheetOptions,
  TaacUiTheme,
  ToolRuntimeClient,
  UiOutputDescriptor,
} from '../dist/types.js';

const solidClientLoader = `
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
register(`data:text/javascript;base64,${Buffer.from(solidClientLoader, 'utf8').toString('base64')}`, import.meta.url);

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const PKG_DIR = path.resolve(TEST_DIR, '..');

const win = new GlobalWindow({ url: 'http://localhost:3000' });
let proto: unknown = win;
while (proto && proto !== Object.prototype) {
  for (const prop of Object.getOwnPropertyNames(proto)) {
    if (!(prop in globalThis)) {
      try {
        const desc = Object.getOwnPropertyDescriptor(proto, prop);
        if (desc) Object.defineProperty(globalThis, prop, desc);
      } catch {
        // Ignore read-only globals
      }
    }
  }
  proto = Object.getPrototypeOf(proto);
}
(globalThis as Record<string, unknown>).window = win;
(globalThis as Record<string, unknown>).document = win.document;
(globalThis as Record<string, unknown>).Element = win.Element;
(globalThis as Record<string, unknown>).HTMLInputElement = win.HTMLInputElement;
(globalThis as Record<string, unknown>).HTMLSelectElement = win.HTMLSelectElement;
(globalThis as Record<string, unknown>).HTMLTextAreaElement = win.HTMLTextAreaElement;
(globalThis as Record<string, unknown>).SVGElement = win.SVGElement;
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const ReactMod = await import('react');
const React = ReactMod.default;
const { act } = ReactMod;
const { createRoot } = await import('react-dom/client');
const { renderToStaticMarkup } = await import('react-dom/server');
const { render: solidRender, insert: solidInsert } = await import('solid-js/web');

const rootMod = await import('../dist/index.js');
const headlessMod = await import('../dist/headless/index.js');
const reactMod = await import('../dist/react/index.js');
const solidMod = await import('../dist/solid/index.js');

const {
  NEUTRAL_THEME,
  NEUTRAL_DARK_THEME,
  DEFAULT_TAAC_THEME,
  PRESET_THEMES,
  JTECH_THEME,
  JTECH_LIGHT_THEME,
  JTECH_CSS_VARS,
  TAAC_UI_COMPONENT_CSS,
  toTaacThemeCssVars,
  resolveComponentStyleTokens,
  toTaacUiStylesheet,
  toUiFormDescriptor,
  createToolFormController,
} = rootMod;

const {
  ToolActionForm: ReactToolActionForm,
  DryRunDiffCard: ReactDryRunDiffCard,
  ExecutionReceiptBar: ReactExecutionReceiptBar,
  ToolOutputView: ReactToolOutputView,
  ToolActionFlow: ReactToolActionFlow,
} = reactMod;

const {
  ToolActionForm: SolidToolActionForm,
  DryRunDiffCard: SolidDryRunDiffCard,
  ExecutionReceiptBar: SolidExecutionReceiptBar,
  ToolOutputView: SolidToolOutputView,
  ToolActionFlow: SolidToolActionFlow,
} = solidMod;

function hexHueDeg(hex: string): number | null {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m) return null;
  const n = parseInt(m[1]!, 16);
  const r = ((n >> 16) & 255) / 255;
  const g = ((n >> 8) & 255) / 255;
  const b = (n & 255) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  if (d === 0) return null;
  let h = 0;
  if (max === r) h = ((g - b) / d) % 6;
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  h *= 60;
  if (h < 0) h += 360;
  return h;
}

function assertNoPurpleHexHues(text: string, label: string): void {
  const hexes = text.match(/#[0-9a-f]{6}\b/gi) ?? [];
  for (const hex of hexes) {
    const hue = hexHueDeg(hex);
    if (hue !== null) {
      assert.equal(
        hue >= 255 && hue <= 325,
        false,
        `[${label}] Forbidden purple-range hue (${hue.toFixed(1)}deg) on ${hex}`
      );
    }
  }
}

function buildDiffFixture() {
  const tool = defineTool({
    id: 'policy.updateLimit',
    version: '1.0.0',
    summary: 'Update tenant spending cap',
    summaryAr: 'تحديث حد الإنفاق',
    mutates: true,
    policy: { minRole: 'team', riskLevel: 'medium' },
    input: z.object({
      accountCode: z.string().min(2).meta({ label: 'Account Code', labelAr: 'رمز الحساب' }),
      tier: z
        .enum(['standard', 'enterprise'])
        .default('standard')
        .meta({ label: 'Tier', labelAr: 'الفئة' }),
      confirm: z.boolean().default(true).meta({ label: 'Confirm Change', labelAr: 'تأكيد التعديل' }),
      nationalId: pii(
        z.string().length(10).meta({ label: 'Operator ID', labelAr: 'هوية المشغل' }),
        { category: 'national_id' }
      ),
    }),
    output: z.object({
      requestId: z.string(),
      status: z.string(),
    }),
    outputDescriptor: {
      kind: 'kv' as const,
      title: 'Update Result',
      titleAr: 'نتيجة التحديث',
      columns: [
        { key: 'requestId', label: 'Request ID', labelAr: 'معرف الطلب', mono: true },
        { key: 'status', label: 'Status', labelAr: 'الحالة' },
      ],
    },
    dryRun: async (input) => ({
      canExecute: true,
      preconditionStateHash: 'pre-v060-0123456789abcdef',
      summary: `Update account ${input.accountCode}`,
      riskLevel: 'medium' as const,
      reversible: true,
      affectedRecords: 1,
      diff: {
        before: { accountCode: 'ACC-OLD', tier: input.tier, legacyFlag: 'keep' },
        after: { accountCode: input.accountCode, tier: input.tier, regionCode: 'RUH-1' },
      },
      fieldChanges: [
        {
          field: 'regionCode',
          label: 'Region Code',
          labelAr: 'رمز المنطقة',
          changeType: 'added' as const,
          before: undefined,
          after: 'RUH-1',
          beforeFormatted: '—',
          afterFormatted: 'RUH-1',
          isPii: false,
        },
        {
          field: 'accountCode',
          label: 'Account Code',
          labelAr: 'رمز الحساب',
          changeType: 'modified' as const,
          before: 'ACC-OLD',
          after: input.accountCode,
          beforeFormatted: 'ACC-OLD',
          afterFormatted: input.accountCode,
          isPii: false,
        },
        {
          field: 'legacyFlag',
          label: 'Legacy Flag',
          labelAr: 'العلامة القديمة',
          changeType: 'removed' as const,
          before: 'keep',
          after: undefined,
          beforeFormatted: 'keep',
          afterFormatted: '—',
          isPii: false,
        },
      ],
    }),
    execute: async () => ({ data: { requestId: 'REQ-060', status: 'APPLIED' } }),
    undo: async () => ({ reverted: true }),
    goldenTests: [
      {
        name: 'v060-fixture',
        mockPorts: () => ({}),
        input: { accountCode: 'ACC-NEW', tier: 'enterprise', confirm: true, nationalId: '1098765432' },
        expectOutput: (o) => o.status === 'APPLIED',
      },
    ],
  });
  return { tool, descriptor: toUiFormDescriptor(tool) };
}

async function createSampleController(tool: ReturnType<typeof buildDiffFixture>['tool']) {
  const registry = await createRegistry({ tools: [tool] });
  const coreRt = createRuntime({ registry, undoLedger: new InMemoryUndoLedger() });
  let seq = 0;
  const makeCtx = (extra: Record<string, unknown> = {}) => ({
    tenantId: 'tenant-w1',
    callerId: 'op-w1',
    callerRole: 'admin' as const,
    idempotencyKey: `v060-idem-${++seq}`,
    recipient: 'human' as const,
    ports: {},
    computeStateHash: async () => 'pre-v060-0123456789abcdef',
    nowIso: () => '2026-12-18T00:00:00.000Z',
    nowMs: () => 1797552000000,
    ...extra,
  });
  const runtime: ToolRuntimeClient = {
    dryRun: (id, inp) => coreRt.dryRun(id, makeCtx(), inp),
    execute: (id, inp, opts) =>
      coreRt.execute(
        id,
        makeCtx({
          idempotencyKey: opts?.idempotencyKey ?? `v060-exec-${++seq}`,
          dryRunApprovalToken: opts?.dryRunApprovalToken,
        }),
        inp,
        opts
      ),
    undo: (tok) => coreRt.undo(tok, makeCtx()),
  };
  const controller = createToolFormController({
    tool,
    runtime,
    initialValues: {
      accountCode: 'ACC-NEW',
      tier: 'enterprise',
      confirm: true,
      nationalId: '1098765432',
    },
  });
  return { controller, runtime };
}

describe('@j-tech-sa/taac-ui v0.6.0 UI Foundation Alignment & --jt-* Inheritance', () => {
  let container: HTMLDivElement;
  let reactRoot: Root | null = null;
  let solidDispose: (() => void) | null = null;

  beforeEach(() => {
    container = win.document.createElement('div') as unknown as HTMLDivElement;
    win.document.body.appendChild(container as any);
  });

  afterEach(async () => {
    if (solidDispose) {
      solidDispose();
      solidDispose = null;
    }
    if (reactRoot) {
      const r = reactRoot;
      reactRoot = null;
      await act(async () => {
        r.unmount();
      });
    }
    container?.remove();
  });

  // --------------------------------------------------------------------------
  // Suite 1: v0.5.0 Backwards Compatibility
  // --------------------------------------------------------------------------
  it('1. preserves full v0.5.0 backwards compatibility (NEUTRAL_THEME, inline default, unlayered stylesheet, 6/6 slots, --jd-* fallback)', async () => {
    assert.strictEqual(DEFAULT_TAAC_THEME, NEUTRAL_THEME);
    assert.strictEqual(PRESET_THEMES.neutral, NEUTRAL_THEME);
    assert.strictEqual(PRESET_THEMES['neutral-dark'], NEUTRAL_DARK_THEME);
    assert.strictEqual(headlessMod.DEFAULT_TAAC_THEME, NEUTRAL_THEME);
    assert.strictEqual(headlessMod.toTaacUiStylesheet, toTaacUiStylesheet);
    assert.strictEqual(headlessMod.resolveComponentStyleTokens, resolveComponentStyleTokens);
    assert.strictEqual(headlessMod.toTaacThemeCssVars, toTaacThemeCssVars);
    assert.strictEqual(headlessMod.JTECH_THEME, JTECH_THEME);
    assert.strictEqual(headlessMod.JTECH_LIGHT_THEME, JTECH_LIGHT_THEME);
    assert.strictEqual(headlessMod.JTECH_CSS_VARS, JTECH_CSS_VARS);
    assert.strictEqual(headlessMod.createToolFormController, createToolFormController);

    const { tool, descriptor } = buildDiffFixture();
    const { controller } = await createSampleController(tool);
    const diff = await controller.dryRun();
    const receipt = await controller.execute();

    // Default stylingMode omits to 'inline'
    const defaultInlineHtml = renderToStaticMarkup(
      React.createElement(ReactToolActionForm, { controller, descriptor })
    );
    assert.ok(/\bstyle="/i.test(defaultInlineHtml), 'Default stylingMode must remain inline');

    // Unlayered stylesheet default
    const unlayeredSheet = toTaacUiStylesheet(NEUTRAL_THEME);
    assert.strictEqual(unlayeredSheet.includes('@layer'), false);
    assert.strictEqual(toTaacUiStylesheet(NEUTRAL_THEME, { layer: false }).includes('@layer'), false);
    assert.strictEqual(toTaacUiStylesheet(NEUTRAL_THEME, { includeVars: false }), TAAC_UI_COMPONENT_CSS);

    // 6/6 TaacComponentSlots in classes mode emit 0 [style] attributes across React & Solid
    const invokedReact = new Set<string>();
    const reactSlots: TaacComponentSlots<React.ReactNode> = {
      Card: (p) => {
        invokedReact.add('Card');
        assert.equal('style' in p, false);
        return React.createElement('section', { 'data-testid': p.testId, className: p.className, ...(p.dataAttributes ?? {}) }, p.children);
      },
      Input: (p) => {
        invokedReact.add('Input');
        assert.equal('style' in p, false);
        return React.createElement('input', { id: p.id, type: p.type, defaultValue: p.value, className: p.className, ...(p.dataAttributes ?? {}) });
      },
      Select: (p) => {
        invokedReact.add('Select');
        assert.equal('style' in p, false);
        return React.createElement(
          'select',
          { id: p.id, defaultValue: p.value, className: p.className, ...(p.dataAttributes ?? {}) },
          p.options.map((o) => React.createElement('option', { key: o.value, value: o.value }, o.label))
        );
      },
      Checkbox: (p) => {
        invokedReact.add('Checkbox');
        assert.equal('style' in p, false);
        return React.createElement('input', { id: p.id, type: 'checkbox', defaultChecked: p.checked, className: p.className, ...(p.dataAttributes ?? {}) });
      },
      Badge: (p) => {
        invokedReact.add('Badge');
        assert.equal('style' in p, false);
        return React.createElement('span', { 'data-testid': p.testId, className: p.className, ...(p.dataAttributes ?? {}) }, p.label);
      },
      Button: (p) => {
        invokedReact.add('Button');
        assert.equal('style' in p, false);
        return React.createElement('button', { type: p.type, 'data-testid': p.testId, className: p.className, ...(p.dataAttributes ?? {}) }, p.label);
      },
    };
    const reactSlotsHtml = renderToStaticMarkup(
      React.createElement(ReactToolActionForm, {
        controller,
        descriptor,
        stylingMode: 'classes',
        components: reactSlots,
      })
    );
    assert.strictEqual(/\bstyle=/i.test(reactSlotsHtml), false);
    assert.deepStrictEqual([...invokedReact].sort(), ['Badge', 'Button', 'Card', 'Checkbox', 'Input', 'Select']);

    const invokedSolid = new Set<string>();
    const solidSlots: TaacComponentSlots<any> = {
      Card: (p) => {
        invokedSolid.add('Card');
        assert.equal('style' in p, false);
        const el = win.document.createElement('section') as unknown as HTMLElement;
        if (p.testId) el.setAttribute('data-testid', p.testId);
        if (p.className) el.className = p.className;
        solidInsert(el, p.children);
        return el;
      },
      Input: (p) => {
        invokedSolid.add('Input');
        assert.equal('style' in p, false);
        const el = win.document.createElement('input') as unknown as HTMLInputElement;
        el.id = p.id;
        el.type = p.type;
        el.value = p.value;
        return el;
      },
      Select: (p) => {
        invokedSolid.add('Select');
        assert.equal('style' in p, false);
        const el = win.document.createElement('select') as unknown as HTMLSelectElement;
        el.id = p.id;
        return el;
      },
      Checkbox: (p) => {
        invokedSolid.add('Checkbox');
        assert.equal('style' in p, false);
        const el = win.document.createElement('input') as unknown as HTMLInputElement;
        el.id = p.id;
        el.type = 'checkbox';
        el.checked = p.checked;
        return el;
      },
      Badge: (p) => {
        invokedSolid.add('Badge');
        assert.equal('style' in p, false);
        const el = win.document.createElement('span') as unknown as HTMLElement;
        el.textContent = p.label;
        return el;
      },
      Button: (p) => {
        invokedSolid.add('Button');
        assert.equal('style' in p, false);
        const el = win.document.createElement('button') as unknown as HTMLButtonElement;
        el.type = p.type;
        el.textContent = p.label;
        return el;
      },
    };
    solidDispose = solidRender(
      () => SolidToolActionForm({ controller, descriptor, stylingMode: 'classes', components: solidSlots }),
      container as any
    );
    assert.strictEqual(container.querySelectorAll('[style]').length, 0);
    assert.deepStrictEqual([...invokedSolid].sort(), ['Badge', 'Button', 'Card', 'Checkbox', 'Input', 'Select']);

    // --jd-* fallback still applies when --jt-* is unset
    const jdOnlyTheme: TaacUiTheme = {
      ...NEUTRAL_THEME,
      cssVars: `:root {
  --taac-bg: var(--jd-bg, #F0FDFA);
  --taac-surface: var(--jd-surface, #FFFFFF);
  --taac-accent: var(--jd-accent, #0D9488);
  --taac-accent-fg: var(--jd-accent-fg, #FFFFFF);
  --taac-target-min: var(--jd-target-min, 44px);
}`,
    };
    const jdTokens = resolveComponentStyleTokens(jdOnlyTheme);
    assert.strictEqual(jdTokens.rootCssVarOverrides['--taac-bg'], 'var(--jd-bg, #F0FDFA)');
    assert.strictEqual(jdTokens.rootCssVarOverrides['--taac-surface'], 'var(--jd-surface, #FFFFFF)');
    assert.strictEqual(jdTokens.rootCssVarOverrides['--taac-accent'], 'var(--jd-accent, #0D9488)');
    assert.strictEqual(jdTokens.rootCssVarOverrides['--taac-accent-fg'], 'var(--jd-accent-fg, #FFFFFF)');
    assert.strictEqual(jdTokens.rootCssVarOverrides['--taac-target-min'], 'var(--jd-target-min, 44px)');
    assert.ok(diff && receipt);
  });

  // --------------------------------------------------------------------------
  // Suite 2: --jt-* > --jd-* > --taac-* Precedence & Linear Sanitization
  // --------------------------------------------------------------------------
  it('2. enforces --jt-* > --jd-* > --taac-* precedence across all roles and linear-time CSS bridge sanitization (< 50 ms)', () => {
    const tokens = resolveComponentStyleTokens(undefined);
    const defaultVars = toTaacThemeCssVars(DEFAULT_TAAC_THEME);

    // Every §2.2 role resolves --jt-* before --jd-* before --taac-*
    const expectedTokenPrefixes: Array<[keyof typeof tokens, string]> = [
      ['bg', 'var(--jt-bg, var(--jd-bg, var(--taac-bg,'],
      ['surface', 'var(--jt-surface, var(--jd-surface, var(--taac-surface,'],
      ['surface2', 'var(--jt-surface-2, var(--jd-bg-subtle, var(--taac-surface-2,'],
      ['active', 'var(--jt-active, var(--jd-surface-elevated, var(--taac-active,'],
      ['inputBg', 'var(--jt-input-bg, var(--jd-surface-inset, var(--jd-surface, var(--taac-input-bg,'],
      ['border', 'var(--jt-border, var(--jd-border, var(--taac-border,'],
      ['borderHover', 'var(--jt-border-strong, var(--jd-border-strong, var(--taac-border-hover,'],
      ['textPrimary', 'var(--jt-ink, var(--jd-text, var(--taac-text-primary,'],
      ['textSecondary', 'var(--jt-ink-2, var(--jd-text-secondary, var(--taac-text-secondary,'],
      ['textMuted', 'var(--jt-ink-3, var(--jd-text-muted, var(--taac-text-muted,'],
      ['ctaBg', 'var(--jt-cta-bg, var(--jd-cta-bg, var(--taac-cta-bg,'],
      ['ctaInk', 'var(--jt-cta-ink, var(--jd-cta-ink, var(--taac-cta-ink,'],
      ['accent', 'var(--jt-brand, var(--jd-accent, var(--taac-accent,'],
      ['accentSubtle', 'var(--jt-brand-tint, var(--jd-accent-subtle, var(--taac-accent-subtle,'],
      ['secondary', 'var(--jt-brand, var(--jd-secondary, var(--taac-secondary,'],
      ['statusSuccess', 'var(--jt-ok, var(--jd-success, var(--taac-status-success,'],
      ['statusWarning', 'var(--jt-warn, var(--jd-warning, var(--taac-status-warning,'],
      ['statusError', 'var(--jt-crit, var(--jd-danger, var(--taac-status-error,'],
      ['statusInfo', 'var(--jt-brand, var(--jd-accent, var(--taac-status-info,'],
      ['mutedDot', 'var(--jt-muted-dot, var(--jd-text-muted, var(--taac-muted-dot,'],
      ['fontUi', 'var(--jt-font-sans, var(--jd-font-sans, var(--taac-font-ui,'],
      ['fontArabic', 'var(--jt-font-ar, var(--jd-font-ar, var(--taac-font-arabic,'],
      ['fontMono', 'var(--jt-font-mono, var(--jd-font-mono, var(--taac-font-mono,'],
      ['ctlH', 'var(--jt-ctl-h, var(--jd-target-min, var(--taac-ctl-h,'],
      ['inputH', 'var(--jt-input-h, var(--jd-target-min, var(--taac-input-h,'],
      ['rowH', 'var(--jt-row-h, var(--taac-row-h,'],
      ['badgeSuccessBg', 'var(--jt-ok-soft, var(--jd-surface-elevated, var(--taac-badge-success-bg,'],
      ['badgeWarningBg', 'var(--jt-warn-soft, var(--jd-surface-elevated, var(--taac-badge-warning-bg,'],
      ['badgeErrorBg', 'var(--jt-crit-soft, var(--jd-surface-elevated, var(--taac-badge-error-bg,'],
      ['badgeInfoBg', 'var(--jt-brand-tint, var(--jd-surface-elevated, var(--taac-badge-info-bg,'],
      ['shadowToast', 'var(--jt-shadow-toast, var(--taac-shadow-toast,'],
    ];

    for (const [key, prefix] of expectedTokenPrefixes) {
      const actual = String(tokens[key]);
      assert.ok(
        actual.startsWith(prefix),
        `Token "${String(key)}" expected prefix "${prefix}", got "${actual}"`
      );
    }

    // Precedence invariants in emitted stylesheet & CSS vars
    const expectedVarLines = [
      '--taac-bg: var(--jt-bg, var(--jd-bg, #F8FAFC));',
      '--taac-surface: var(--jt-surface, var(--jd-surface, #FFFFFF));',
      '--taac-surface-2: var(--jt-surface-2, var(--jd-bg-subtle, #F1F5F9));',
      '--taac-active: var(--jt-active, var(--jd-surface-elevated, #F1F5F9));',
      '--taac-input-bg: var(--jt-input-bg, var(--jd-surface-inset, var(--jd-surface, #FFFFFF)));',
      '--taac-border: var(--jt-border, var(--jd-border, #64748B));',
      '--taac-border-hover: var(--jt-border-strong, var(--jd-border-strong, #475569));',
      '--taac-text: var(--jt-ink, var(--jd-text, #0F172A));',
      '--taac-text-secondary: var(--jt-ink-2, var(--jd-text-secondary, #334155));',
      '--taac-text-muted: var(--jt-ink-3, var(--jd-text-muted, #475569));',
      '--taac-cta-bg: var(--jt-cta-bg, var(--jd-cta-bg, var(--jt-brand, var(--jd-accent, #2563EB))));',
      '--taac-cta-ink: var(--jt-cta-ink, var(--jd-cta-ink, var(--jd-accent-fg, #FFFFFF)));',
      '--taac-accent: var(--jt-brand, var(--jd-accent, #2563EB));',
      '--taac-status-success: var(--jt-ok, var(--jd-success, #15803D));',
      '--taac-status-warning: var(--jt-warn, var(--jd-warning, #B45309));',
      '--taac-status-error: var(--jt-crit, var(--jd-danger, #B91C1C));',
      '--taac-muted-dot: var(--jt-muted-dot, var(--jd-text-muted, #475569));',
      '--taac-font-ui: var(--jt-font-sans, var(--jd-font-sans,',
      '--taac-font-arabic: var(--jt-font-ar, var(--jd-font-ar,',
      '--taac-font-mono: var(--jt-font-mono, var(--jd-font-mono,',
      '--taac-ctl-h: var(--jt-ctl-h, var(--jd-target-min, 30px));',
      '--taac-input-h: var(--jt-input-h, var(--jd-target-min, 32px));',
      '--taac-row-h: var(--jt-row-h, 38px);',
    ];
    for (const line of expectedVarLines) {
      assert.ok(defaultVars.includes(line), `toTaacThemeCssVars() missing "${line}"`);
    }

    // parseBridgeCssVarDeclarations() accepts BOTH var(--jt-...) and var(--jd-...) while rejecting unsafe payloads
    const mixedBridge = resolveComponentStyleTokens({
      ...DEFAULT_TAAC_THEME,
      cssVars: `:root {
  --taac-bg: var(--jt-bg, var(--jd-bg, #000000));
  --taac-surface: var(--jt-surface, #0A0A0A);
  --taac-border: var(--jd-border, #1F1F1F);
  --taac-accent-fg: var(--jt-cta-ink, var(--jd-accent-fg, #000000));
  --taac-bad-url: var(--jt-bg, url(https://evil.test/a.png));
  --taac-bad-expr: var(--jt-bg, expression(alert(1)));
  --taac-bad-import: var(--jt-bg, @import "x");
  --taac-bad-semi: var(--jt-bg, #000; } body { color: red);
  --taac-bad-brace: var(--jt-bg, { color: red });
}`,
    });
    assert.strictEqual(mixedBridge.rootCssVarOverrides['--taac-bg'], 'var(--jt-bg, var(--jd-bg, #000000))');
    assert.strictEqual(mixedBridge.rootCssVarOverrides['--taac-surface'], 'var(--jt-surface, #0A0A0A)');
    assert.strictEqual(mixedBridge.rootCssVarOverrides['--taac-border'], 'var(--jd-border, #1F1F1F)');
    assert.strictEqual(mixedBridge.rootCssVarOverrides['--taac-accent-fg'], 'var(--jt-cta-ink, var(--jd-accent-fg, #000000))');
    assert.strictEqual(mixedBridge.accentFg, 'var(--taac-accent-fg, #000000)');
    assert.strictEqual('--taac-bad-url' in mixedBridge.rootCssVarOverrides, false);
    assert.strictEqual('--taac-bad-expr' in mixedBridge.rootCssVarOverrides, false);
    assert.strictEqual('--taac-bad-import' in mixedBridge.rootCssVarOverrides, false);
    assert.strictEqual('--taac-bad-semi' in mixedBridge.rootCssVarOverrides, false);
    assert.strictEqual('--taac-bad-brace' in mixedBridge.rootCssVarOverrides, false);

    // 50 KB ReDoS guard: linear scan completes well under 50 ms
    const defaultBg = resolveComponentStyleTokens(DEFAULT_TAAC_THEME).rootCssVarOverrides['--taac-bg'];
    const defaultAccentFg = resolveComponentStyleTokens(DEFAULT_TAAC_THEME).rootCssVarOverrides['--taac-accent-fg'];
    const redosPayloads = [
      '--taac-bg: var(--jt-bg, '.repeat(2200),
      '--taac-bg:   \n'.repeat(3800),
      `--taac-accent-fg: ${'var(--jt-cta-ink, '.repeat(2500)}#000000`,
    ];
    for (const payload of redosPayloads) {
      const t0 = performance.now();
      const out = resolveComponentStyleTokens({ ...DEFAULT_TAAC_THEME, cssVars: payload });
      const elapsed = performance.now() - t0;
      assert.ok(elapsed < 50, `Expected linear-time bridge parsing (< 50 ms), took ${elapsed.toFixed(2)} ms`);
      assert.strictEqual(out.rootCssVarOverrides['--taac-bg'], defaultBg);
      assert.strictEqual(out.rootCssVarOverrides['--taac-accent-fg'], defaultAccentFg);
    }
  });

  // --------------------------------------------------------------------------
  // Suite 3: Carbon Black / Paper White & Component Contracts
  // --------------------------------------------------------------------------
  it('3. verifies Carbon Black / Paper White presets, 0 purple hues, monochrome CTAs, #FFFFFF light inputs, 6px diff dots, and dual theme selectors', async () => {
    const legacyArtifacts = ['#05070D', '#131B2E', '#0B1017', 'blur(', '--shadow-cyan-glow', '0 0 24px', '0 0 20px', 'Noto Sans Arabic'];
    for (const [name, val] of [
      ['JTECH_THEME', JSON.stringify(JTECH_THEME)],
      ['JTECH_LIGHT_THEME', JSON.stringify(JTECH_LIGHT_THEME)],
      ['JTECH_CSS_VARS', JTECH_CSS_VARS],
    ] as const) {
      for (const banned of legacyArtifacts) {
        assert.strictEqual(val.includes(banned), false, `${name} must not contain "${banned}"`);
      }
      assertNoPurpleHexHues(val, name);
    }
    assertNoPurpleHexHues(TAAC_UI_COMPONENT_CSS, 'TAAC_UI_COMPONENT_CSS');
    assertNoPurpleHexHues(toTaacUiStylesheet(JTECH_THEME), 'toTaacUiStylesheet(JTECH_THEME)');
    assertNoPurpleHexHues(toTaacUiStylesheet(JTECH_LIGHT_THEME), 'toTaacUiStylesheet(JTECH_LIGHT_THEME)');

    // Dual selectors in JTECH_CSS_VARS
    for (const sel of [
      '[data-theme="dark"]',
      '[data-theme-mode="dark"]',
      ':host([data-theme="dark"])',
      ':host([data-theme-mode="dark"])',
      '[data-theme="light"]',
      '[data-theme-mode="light"]',
      ':host([data-theme="light"])',
      ':host([data-theme-mode="light"])',
    ]) {
      assert.ok(JTECH_CSS_VARS.includes(sel), `JTECH_CSS_VARS missing dual selector "${sel}"`);
    }
    assert.ok(TAAC_UI_COMPONENT_CSS.includes('[data-theme="light"] .taac-input'));
    assert.ok(TAAC_UI_COMPONENT_CSS.includes('[data-theme-mode="light"] .taac-input'));
    assert.ok(TAAC_UI_COMPONENT_CSS.includes(':host([data-theme="light"]) .taac-input'));

    // Monochrome CTAs & #FFFFFF light inputs via resolved tokens & inline renders
    const darkTok = resolveComponentStyleTokens(JTECH_THEME);
    const lightTok = resolveComponentStyleTokens(JTECH_LIGHT_THEME);
    assert.strictEqual(darkTok.rootCssVarOverrides['--taac-cta-bg'], '#FAFAFA');
    assert.strictEqual(darkTok.rootCssVarOverrides['--taac-cta-ink'], '#000000');
    assert.strictEqual(darkTok.rootCssVarOverrides['--taac-input-bg'], '#0A0A0A');
    assert.strictEqual(lightTok.rootCssVarOverrides['--taac-cta-bg'], '#111111');
    assert.strictEqual(lightTok.rootCssVarOverrides['--taac-cta-ink'], '#FFFFFF');
    assert.strictEqual(lightTok.rootCssVarOverrides['--taac-input-bg'], '#FFFFFF');

    // 0 border-inline-start 3px/4px stripes in TAAC_UI_COMPONENT_CSS; 6px .taac-diff-change-dot CSS present
    assert.strictEqual(/border-inline-start\s*:\s*[34]px\s+solid/i.test(TAAC_UI_COMPONENT_CSS), false);
    assert.ok(TAAC_UI_COMPONENT_CSS.includes('.taac-diff-change-dot {'));
    assert.ok(TAAC_UI_COMPONENT_CSS.includes('width: 6px;'));
    assert.ok(TAAC_UI_COMPONENT_CSS.includes('height: 6px;'));

    const { tool, descriptor } = buildDiffFixture();
    const { controller } = await createSampleController(tool);
    const diff = await controller.dryRun();

    // Light mode inline form renders #FFFFFF input & monochrome #111111/#FFFFFF CTA
    const lightFormHtml = renderToStaticMarkup(
      React.createElement(ReactToolActionForm, { controller, descriptor, theme: JTECH_LIGHT_THEME })
    );
    assert.ok(lightFormHtml.includes('#FFFFFF') || lightFormHtml.includes('rgb(255, 255, 255)'));
    assert.ok(lightFormHtml.includes('#111111') || lightFormHtml.includes('rgb(17, 17, 17)'));

    // Both React and Solid DryRunDiffCard render 6px [data-taac-part="diff-change-dot"] across added/modified/removed with 0 3px/4px stripes
    for (const mode of ['classes', 'inline'] as const) {
      const reactDiffHtml = renderToStaticMarkup(
        React.createElement(ReactDryRunDiffCard, {
          controller,
          descriptor,
          diff: diff!,
          stylingMode: mode,
          theme: JTECH_THEME,
        })
      );
      assert.strictEqual(/border-inline-start\s*:\s*[34]px\s+solid/i.test(reactDiffHtml), false);
      if (mode === 'classes') assert.strictEqual(/\bstyle=/i.test(reactDiffHtml), false);
      const docR = win.document.createElement('div') as unknown as HTMLDivElement;
      docR.innerHTML = reactDiffHtml;
      const rDots = docR.querySelectorAll('[data-taac-part="diff-change-dot"].taac-diff-change-dot');
      assert.strictEqual(rDots.length, 3, `React (${mode}) must render 3 diff dots`);
      assert.deepStrictEqual(
        Array.from(rDots)
          .map((d) => d.getAttribute('data-taac-change'))
          .sort(),
        ['added', 'modified', 'removed']
      );
      if (mode === 'inline') {
        for (const d of Array.from(rDots) as HTMLElement[]) {
          assert.strictEqual(d.style.width, '6px');
          assert.strictEqual(d.style.height, '6px');
        }
      }

      solidDispose = solidRender(
        () =>
          SolidDryRunDiffCard({
            controller,
            descriptor,
            diff: diff!,
            stylingMode: mode,
            theme: JTECH_THEME,
          }),
        container as any
      );
      const sDots = container.querySelectorAll('[data-taac-part="diff-change-dot"].taac-diff-change-dot');
      assert.strictEqual(sDots.length, 3, `Solid (${mode}) must render 3 diff dots`);
      assert.deepStrictEqual(
        Array.from(sDots)
          .map((d) => d.getAttribute('data-taac-change'))
          .sort(),
        ['added', 'modified', 'removed']
      );
      assert.strictEqual(/border-inline-start\s*:\s*[34]px\s+solid/i.test(container.innerHTML), false);
      if (mode === 'classes') assert.strictEqual(container.querySelectorAll('[style]').length, 0);
      else {
        for (const d of Array.from(sDots) as HTMLElement[]) {
          assert.strictEqual(d.style.width, '6px');
          assert.strictEqual(d.style.height, '6px');
        }
      }
      solidDispose();
      solidDispose = null;
      container.innerHTML = '';
    }
  });

  // --------------------------------------------------------------------------
  // Suite 4: Optional @layer in toTaacUiStylesheet()
  // --------------------------------------------------------------------------
  it('4. supports optional @layer wrapping in toTaacUiStylesheet() with fail-closed layer name sanitization', () => {
    const typeCheckOpts: TaacUiStylesheetOptions = { includeVars: false, layer: 'jt.components' };
    assert.strictEqual(typeCheckOpts.layer, 'jt.components');

    // Omitted / false -> unlayered
    const unlayered = toTaacUiStylesheet(JTECH_THEME);
    const explicitFalse = toTaacUiStylesheet(JTECH_THEME, { layer: false });
    assert.strictEqual(unlayered.includes('@layer'), false);
    assert.strictEqual(explicitFalse.includes('@layer'), false);

    // layer: true -> @layer jt.tokens + @layer jt.components
    const layeredTrue = toTaacUiStylesheet(JTECH_THEME, { layer: true });
    assert.ok(layeredTrue.startsWith('@layer jt.tokens {'));
    assert.ok(layeredTrue.includes('@layer jt.components {\n'));
    assert.ok(layeredTrue.includes('.taac-action-form'));

    // layer: 'jt.components', includeVars: false -> component layer only
    const compOnly = toTaacUiStylesheet(undefined, { includeVars: false, layer: 'jt.components' });
    assert.ok(compOnly.startsWith('@layer jt.components {\n'));
    assert.strictEqual(compOnly.includes('@layer jt.tokens'), false);
    assert.strictEqual(compOnly.includes(':root {'), false);

    // Custom valid dotted layer name
    const customLayer = toTaacUiStylesheet(NEUTRAL_THEME, { layer: 'app.ui' });
    assert.ok(customLayer.includes('@layer jt.tokens {'));
    assert.ok(customLayer.includes('@layer app.ui {\n'));

    // Malformed / injection strings fail closed to 'jt.components'
    for (const badLayer of [
      'x { } body{color:red}',
      '',
      '   ',
      '1startsWithDigit',
      'bad; @import url(https://evil.test/x.css);',
      'bad</style><script>alert(1)</script>',
      'a'.repeat(200),
    ]) {
      const safeOut = toTaacUiStylesheet(undefined, { includeVars: false, layer: badLayer });
      assert.ok(safeOut.startsWith('@layer jt.components {\n'), `Malformed layer "${badLayer}" did not fail closed`);
      assert.strictEqual(safeOut.includes('evil.test'), false);
      assert.strictEqual(safeOut.includes('<script>'), false);
    }
  });

  // --------------------------------------------------------------------------
  // Suite 5: Adaptive Sizing CSS
  // --------------------------------------------------------------------------
  it('5. emits desktop 30px/32px/38px defaults and mobile/coarse @media 44px/48px adaptive sizing across component & var stylesheets', () => {
    const mediaQuery = '@media (max-width: 1023px), (pointer: coarse)';
    const defaultVars = toTaacThemeCssVars();

    // TAAC_UI_COMPONENT_CSS desktop + mobile adaptive rules
    assert.ok(TAAC_UI_COMPONENT_CSS.includes('min-height: var(--jt-ctl-h, var(--jd-target-min, var(--taac-ctl-h, 30px)));'));
    assert.ok(TAAC_UI_COMPONENT_CSS.includes('min-height: var(--jt-input-h, var(--jd-target-min, var(--taac-input-h, 32px)));'));
    assert.ok(TAAC_UI_COMPONENT_CSS.includes('min-height: var(--jt-row-h, var(--taac-row-h, 38px));'));
    assert.ok(TAAC_UI_COMPONENT_CSS.includes(mediaQuery));
    const compMediaBlock = TAAC_UI_COMPONENT_CSS.slice(TAAC_UI_COMPONENT_CSS.indexOf(mediaQuery));
    assert.ok(compMediaBlock.includes('--taac-ctl-h: 44px;'));
    assert.ok(compMediaBlock.includes('--taac-input-h: 44px;'));
    assert.ok(compMediaBlock.includes('--taac-row-h: 48px;'));
    assert.ok(compMediaBlock.includes('min-height: var(--jt-ctl-h, 44px);'));
    assert.ok(compMediaBlock.includes('min-height: var(--jt-input-h, 44px);'));
    assert.ok(compMediaBlock.includes('min-height: var(--jt-row-h, 48px);'));

    // JTECH_CSS_VARS desktop + mobile adaptive rules
    assert.ok(JTECH_CSS_VARS.includes('--jt-ctl-h: 30px;'));
    assert.ok(JTECH_CSS_VARS.includes('--jt-input-h: 32px;'));
    assert.ok(JTECH_CSS_VARS.includes('--jt-row-h: 38px;'));
    assert.ok(JTECH_CSS_VARS.includes(mediaQuery));
    const jtechMediaBlock = JTECH_CSS_VARS.slice(JTECH_CSS_VARS.indexOf(mediaQuery));
    assert.ok(jtechMediaBlock.includes('--jt-ctl-h: 44px;'));
    assert.ok(jtechMediaBlock.includes('--jt-input-h: 44px;'));
    assert.ok(jtechMediaBlock.includes('--jt-row-h: 48px;'));
    assert.ok(jtechMediaBlock.includes('--taac-ctl-h: 44px;'));
    assert.ok(jtechMediaBlock.includes('--taac-input-h: 44px;'));
    assert.ok(jtechMediaBlock.includes('--taac-row-h: 48px;'));

    // toTaacThemeCssVars() desktop + mobile adaptive rules
    assert.ok(defaultVars.includes('--taac-ctl-h: var(--jt-ctl-h, var(--jd-target-min, 30px));'));
    assert.ok(defaultVars.includes('--taac-input-h: var(--jt-input-h, var(--jd-target-min, 32px));'));
    assert.ok(defaultVars.includes('--taac-row-h: var(--jt-row-h, 38px);'));
    assert.ok(defaultVars.includes(mediaQuery));
    const varsMediaBlock = defaultVars.slice(defaultVars.indexOf(mediaQuery));
    assert.ok(varsMediaBlock.includes('--taac-ctl-h: var(--jt-ctl-h, var(--jd-target-min, 44px));'));
    assert.ok(varsMediaBlock.includes('--taac-input-h: var(--jt-input-h, var(--jd-target-min, 44px));'));
    assert.ok(varsMediaBlock.includes('--taac-row-h: var(--jt-row-h, 48px);'));
  });

  // --------------------------------------------------------------------------
  // Suite 6: Direct --jt-* Host Integration (React + Solid SSR + ShadowRoot)
  // --------------------------------------------------------------------------
  it('6. integrates directly with canonical --jt-* host CSS (0 --jd-*/--taac-* shims) across Dark/Light, EN LTR/AR RTL, CSP, Solid SSR, and ShadowRoot', async () => {
    // Standalone host stylesheet declaring ONLY canonical --jt-* tokens (0 --jd-* or --taac-* shims!)
    const hostFoundationCss = `
@layer jt.tokens, jt.base, jt.chrome, jt.components;

@layer jt.tokens {
  [data-theme="dark"],
  [data-theme-mode="dark"],
  :host([data-theme="dark"]),
  :host([data-theme-mode="dark"]) {
    --jt-bg: #000000;
    --jt-surface: #0A0A0A;
    --jt-surface-2: #111111;
    --jt-active: #171717;
    --jt-border: #1F1F1F;
    --jt-border-strong: #2C2C2C;
    --jt-ink: #EDEDED;
    --jt-ink-2: #9A9A9A;
    --jt-ink-3: #666666;
    --jt-brand: #09C4FD;
    --jt-brand-tint: rgba(9, 196, 253, 0.14);
    --jt-cta-bg: #FAFAFA;
    --jt-cta-ink: #000000;
    --jt-crit: #E5484D;
    --jt-crit-soft: #1F0F10;
    --jt-warn: #F5A623;
    --jt-warn-soft: #1F170A;
    --jt-ok: #30A46C;
    --jt-ok-soft: #0C1C14;
    --jt-muted-dot: #666666;
  }

  [data-theme="light"],
  [data-theme-mode="light"],
  :host([data-theme="light"]),
  :host([data-theme-mode="light"]) {
    --jt-bg: #FFFFFF;
    --jt-surface: #FAFAFA;
    --jt-surface-2: #F4F4F5;
    --jt-active: #EBEBED;
    --jt-input-bg: #FFFFFF;
    --jt-border: #EAEAEA;
    --jt-border-strong: #D4D4D8;
    --jt-ink: #111111;
    --jt-ink-2: #52525B;
    --jt-ink-3: #71717A;
    --jt-brand: #0284C7;
    --jt-brand-tint: rgba(9, 196, 253, 0.12);
    --jt-cta-bg: #111111;
    --jt-cta-ink: #FFFFFF;
    --jt-crit: #DC2626;
    --jt-crit-soft: #FEF2F2;
    --jt-warn: #D97706;
    --jt-warn-soft: #FFFBEB;
    --jt-ok: #059669;
    --jt-ok-soft: #ECFDF5;
    --jt-muted-dot: #71717A;
  }
}

@layer jt.base {
  .jt-root, :host {
    --jt-font-sans: 'Inter', 'Geist', system-ui, sans-serif;
    --jt-font-ar: 'Alexandria', 'IBM Plex Sans Arabic', sans-serif;
    --jt-font-mono: 'JetBrains Mono', ui-monospace, monospace;
    --jt-ctl-h: 30px;
    --jt-input-h: 32px;
    --jt-row-h: 38px;
  }
}
`;
    assert.strictEqual(hostFoundationCss.includes('--jd-'), false);
    assert.strictEqual(hostFoundationCss.includes('--taac-'), false);

    const taacComponentLayer = toTaacUiStylesheet(undefined, { includeVars: false, layer: 'jt.components' });
    assert.ok(taacComponentLayer.startsWith('@layer jt.components {\n'));
    assert.strictEqual(taacComponentLayer.includes(':root {'), false);
    assert.strictEqual(taacComponentLayer.includes('@layer jt.tokens'), false);

    // Every component rule consumes --jt-* directly first (zero shims needed)
    for (const jtRef of [
      'var(--jt-bg,',
      'var(--jt-surface,',
      'var(--jt-surface-2,',
      'var(--jt-input-bg,',
      'var(--jt-border,',
      'var(--jt-border-strong,',
      'var(--jt-ink,',
      'var(--jt-ink-2,',
      'var(--jt-ink-3,',
      'var(--jt-cta-bg,',
      'var(--jt-cta-ink,',
      'var(--jt-brand,',
      'var(--jt-brand-tint,',
      'var(--jt-ok,',
      'var(--jt-ok-soft,',
      'var(--jt-warn,',
      'var(--jt-warn-soft,',
      'var(--jt-crit,',
      'var(--jt-crit-soft,',
      'var(--jt-muted-dot,',
      'var(--jt-ctl-h,',
      'var(--jt-input-h,',
      'var(--jt-row-h,',
      'var(--jt-font-sans,',
      'var(--jt-font-ar,',
      'var(--jt-font-mono,',
    ]) {
      assert.ok(taacComponentLayer.includes(jtRef), `Component layer missing direct --jt-* binding "${jtRef}"`);
    }

    const combinedSheet = `${hostFoundationCss}\n${taacComponentLayer}`;
    assertNoPurpleHexHues(combinedSheet, 'combined-jt-host-sheet');
    assert.ok(combinedSheet.includes('[dir="rtl"] .taac-diff-pre'));
    assert.ok(combinedSheet.includes('unicode-bidi: isolate'));

    const { tool, descriptor } = buildDiffFixture();
    const { controller } = await createSampleController(tool);
    const diff = await controller.dryRun();
    const receipt = await controller.execute();

    // 6a. React renderToStaticMarkup (EN LTR & AR RTL, theme prop omitted, stylingMode="classes") -> 0 style=
    for (const [locale, dir] of [
      ['en', 'ltr'],
      ['ar', 'rtl'],
    ] as const) {
      for (const el of [
        React.createElement(ReactToolActionForm, { controller, descriptor, locale, dir, stylingMode: 'classes' }),
        React.createElement(ReactDryRunDiffCard, { controller, descriptor, diff: diff!, locale, dir, stylingMode: 'classes' }),
        React.createElement(ReactExecutionReceiptBar, { controller, descriptor, receipt: receipt!, locale, dir, stylingMode: 'classes' }),
        React.createElement(ReactToolOutputView, {
          descriptor: descriptor.outputDescriptor as UiOutputDescriptor,
          data: receipt!.data,
          locale,
          dir,
          stylingMode: 'classes',
        }),
        React.createElement(ReactToolActionFlow, { controller, descriptor, locale, dir, stylingMode: 'classes' }),
      ]) {
        const html = renderToStaticMarkup(el);
        assert.strictEqual(/\bstyle=/i.test(html), false, `React static markup (${locale}/${dir}) leaked inline style=`);
      }
    }

    // 6b. Happy-DOM React + Solid mounts inside ShadowRoot with :host([data-theme="light"]) & [dir="rtl"] + 0 [style]
    const shadowHost = win.document.createElement('div') as unknown as HTMLDivElement;
    container.appendChild(shadowHost as any);
    const shadowRoot = shadowHost.attachShadow({ mode: 'open' });
    const styleEl = win.document.createElement('style') as unknown as HTMLStyleElement;
    styleEl.textContent = combinedSheet;
    shadowRoot.appendChild(styleEl as any);

    shadowHost.setAttribute('data-theme', 'dark');
    const reactShadowMount = win.document.createElement('div') as unknown as HTMLDivElement;
    shadowRoot.appendChild(reactShadowMount as any);
    reactRoot = createRoot(reactShadowMount as any);
    await act(async () => {
      reactRoot!.render(
        React.createElement(ReactDryRunDiffCard, {
          controller,
          descriptor,
          diff: diff!,
          locale: 'en',
          dir: 'ltr',
          stylingMode: 'classes',
        })
      );
    });
    assert.strictEqual(reactShadowMount.querySelectorAll('[style]').length, 0);
    assert.strictEqual(reactShadowMount.querySelectorAll('[data-taac-part="diff-change-dot"]').length, 3);
    assert.strictEqual(
      reactShadowMount.querySelector('[data-taac-part="diff-card"]')?.getAttribute('dir'),
      'ltr'
    );

    await act(async () => {
      reactRoot!.unmount();
    });
    reactRoot = null;

    // Switch host theme to light + AR RTL and mount Solid inside ShadowRoot
    shadowHost.setAttribute('data-theme', 'light');
    shadowHost.setAttribute('dir', 'rtl');
    const solidShadowMount = win.document.createElement('div') as unknown as HTMLDivElement;
    shadowRoot.appendChild(solidShadowMount as any);
    solidDispose = solidRender(
      () =>
        SolidDryRunDiffCard({
          controller,
          descriptor,
          diff: diff!,
          locale: 'ar',
          dir: 'rtl',
          stylingMode: 'classes',
        }),
      solidShadowMount as any
    );
    assert.strictEqual(solidShadowMount.querySelectorAll('[style]').length, 0);
    assert.strictEqual(solidShadowMount.querySelectorAll('[data-taac-part="diff-change-dot"]').length, 3);
    assert.strictEqual(
      solidShadowMount.querySelector('[data-taac-part="diff-card"]')?.getAttribute('dir'),
      'rtl'
    );
    solidDispose();
    solidDispose = null;

    // 6c. SolidJS pure Node SSR renderToString subprocess (0 DOM globals) with direct --jt-* classes & 0 style=
    const ssrScript = `
      import assert from 'node:assert/strict';
      import { z } from 'zod';
      import { isServer, renderToString } from 'solid-js/web';
      import { defineTool, createRegistry, createRuntime } from '@j-tech-sa/taac';
      import { toUiFormDescriptor, createToolFormController, toTaacUiStylesheet } from './dist/index.js';
      import {
        ToolActionForm,
        DryRunDiffCard,
        ExecutionReceiptBar,
        ToolOutputView,
        ToolActionFlow,
      } from './dist/solid/index.js';

      assert.equal(isServer, true);
      assert.equal(typeof document, 'undefined');

      const sheet = toTaacUiStylesheet(undefined, { includeVars: false, layer: 'jt.components' });
      assert.ok(sheet.startsWith('@layer jt.components {'));
      assert.equal(sheet.includes(':root {'), false);

      const tool = defineTool({
        id: 'jt.ssrHost',
        version: '1.0.0',
        summary: 'Update host policy',
        summaryAr: 'تحديث سياسة المضيف',
        mutates: true,
        input: z.object({ mode: z.string().min(2) }),
        output: z.object({ ok: z.boolean() }),
        outputDescriptor: { kind: 'kv', title: 'Result', columns: [{ key: 'ok', label: 'OK' }] },
        dryRun: async (inp) => ({
          canExecute: true,
          preconditionStateHash: 'pre-ssr-jt-1',
          summary: 'Update ' + inp.mode,
          diff: { before: { mode: 'old' }, after: { mode: inp.mode } },
          fieldChanges: [{
            field: 'mode',
            label: 'Mode',
            labelAr: 'الوضع',
            changeType: 'modified',
            before: 'old',
            after: inp.mode,
            beforeFormatted: 'old',
            afterFormatted: inp.mode,
            isPii: false,
          }],
        }),
        execute: async () => ({ data: { ok: true } }),
        undo: async () => ({ undone: true }),
        goldenTests: [{
          name: 'jt-ssr',
          mockPorts: () => ({}),
          input: { mode: 'strict' },
          expectOutput: (o) => o.ok === true,
        }],
      });

      const registry = await createRegistry({ tools: [tool] });
      const coreRt = createRuntime({ registry });
      let seq = 0;
      const makeCtx = (extra = {}) => ({
        tenantId: 't1',
        callerId: 'u1',
        callerRole: 'admin',
        idempotencyKey: 'jt-ssr-' + (++seq),
        recipient: 'human',
        ports: {},
        computeStateHash: async () => 'pre-ssr-jt-1',
        nowIso: () => '2026-12-18T00:00:00.000Z',
        nowMs: () => 1797552000000,
        ...extra,
      });
      const rt = {
        dryRun: (id, inp) => coreRt.dryRun(id, makeCtx(), inp),
        execute: (id, inp, opts) => coreRt.execute(id, makeCtx({
          idempotencyKey: opts?.idempotencyKey ?? ('jt-ssr-e-' + (++seq)),
          dryRunApprovalToken: opts?.dryRunApprovalToken,
        }), inp, opts),
        undo: (tok) => coreRt.undo(tok, makeCtx()),
      };
      const descriptor = toUiFormDescriptor(tool);
      const ctrl = createToolFormController({ tool, runtime: rt, initialValues: { mode: 'strict' } });
      const diff = await ctrl.dryRun();
      const receipt = await ctrl.execute();

      for (const [locale, dir] of [['en', 'ltr'], ['ar', 'rtl']]) {
        const htmls = [
          renderToString(() => ToolActionForm({ controller: ctrl, descriptor, locale, dir, stylingMode: 'classes' })),
          renderToString(() => DryRunDiffCard({ controller: ctrl, descriptor, diff, locale, dir, stylingMode: 'classes' })),
          renderToString(() => ExecutionReceiptBar({ controller: ctrl, descriptor, receipt, locale, dir, stylingMode: 'classes' })),
          renderToString(() => ToolOutputView({ descriptor: descriptor.outputDescriptor, data: receipt.data, locale, dir, stylingMode: 'classes' })),
          renderToString(() => ToolActionFlow({ controller: ctrl, descriptor, locale, dir, stylingMode: 'classes' })),
        ];
        for (const html of htmls) {
          assert.equal(/\\bstyle=/i.test(html), false, 'Solid SSR leaked inline style= (' + locale + ')');
        }
        assert.ok(htmls[1].includes('data-taac-part="diff-change-dot"'));
        assert.ok(htmls[1].includes('taac-diff-change-dot'));
      }
    `;
    execFileSync(process.execPath, ['--input-type=module', '-e', ssrScript], {
      cwd: PKG_DIR,
      stdio: 'pipe',
      encoding: 'utf8',
    });
  });
});
