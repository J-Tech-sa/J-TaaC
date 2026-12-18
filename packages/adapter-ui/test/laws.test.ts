/**
 * @j-tech-sa/taac-ui — UI Surface Guardrails Behavioral DOM Verification Suite
 *
 * Enforces (strictly via rendered DOM trees & runtime behavior):
 * 1. Visual Token Contract: 70/20/10 palette, Alexandria & JetBrains Mono typography,
 *    0 external CDN links/requests (`0.0 B` WAN egress), 0 purple gradients, English Latin brands.
 * 2. Pointer-First Interaction: 0 global/element `keydown`/`keyup`/`keypress` listeners,
 *    0 `<kbd>` tags, 0 shortcut badges, 0 roving `tabindex` loops across SolidJS & React.
 * 3. Single-Focus Action Surface: Layouts terminate cleanly (`0` footers, `0` sticky/fixed banners),
 *    1 primary CTA per active step, and `0` Undo buttons on read-only tools.
 * 4. Plain-Language Copy: 0 technical plumbing jargon (`AST`, `DAG`, `DDL`, `SIMD`,
 *    `JCS`, `HMAC-SHA256`, `Precondition Hash`, `IdempKey`, `Cryptographic Digest`, `JSON Schema`,
 *    `Idempotency`, `Dry Run`, etc.) in rendered SolidJS & React DOM across `en` and `ar` locales.
 * 5. Challenger 2 Advisory Findings: ADV-01 (upfront validation in execute) & ADV-02 (undo error boundary).
 * 6. Root Barrel Export & Framework Parity.
 *
 * Zero fixed ports. Zero GPU. Low-noise CPU (--test-concurrency=2).
 */

import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { GlobalWindow } from 'happy-dom';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { z } from 'zod';
import { defineTool, pii } from '@j-tech-sa/taac';

// Ensure solid-js & solid-js/web resolve to client DOM bundles in Happy-DOM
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
register(
  `data:text/javascript;base64,${Buffer.from(solidClientLoader, 'utf8').toString('base64')}`,
  import.meta.url
);

// Global DOM setup in RAM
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
(globalThis as Record<string, unknown>).SVGElement = win.SVGElement;
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const { render: solidRender } = await import('solid-js/web');
const rootExports = await import('../dist/index.js');
const {
  NEUTRAL_THEME,
  NEUTRAL_DARK_THEME,
  DEFAULT_TAAC_THEME,
  PRESET_THEMES,
  DEFAULT_TAAC_CSS_VARS,
  toTaacThemeCssVars,
  JTECH_THEME,
  JTECH_LIGHT_THEME,
  JTECH_CSS_VARS,
  resolveComponentStyleTokens,
  createToolFormController,
  toUiFormDescriptor,
  maskPii,
} = rootExports;
const {
  ToolActionForm: SolidToolActionForm,
  DryRunDiffCard: SolidDryRunDiffCard,
  ExecutionReceiptBar: SolidExecutionReceiptBar,
  ToolOutputView: SolidToolOutputView,
  ToolActionFlow: SolidToolActionFlow,
} = await import('../dist/solid/index.js');
const {
  ToolActionForm: ReactToolActionForm,
  DryRunDiffCard: ReactDryRunDiffCard,
  ExecutionReceiptBar: ReactExecutionReceiptBar,
  ToolOutputView: ReactToolOutputView,
  ToolActionFlow: ReactToolActionFlow,
} = await import('../dist/react/index.js');

// Sample Reversible Tool (includes English Latin brand references & PDPL field)
const invoiceTool = defineTool({
  id: 'invoice.applyDiscount',
  version: '1.0.0',
  summary: 'Apply percentage discount via J-TaaC for J-Tech & J-Agent workflows',
  mutates: true,
  policy: { minRole: 'team', requireDryRunBeforeExecute: true },
  input: z.object({
    invoiceId: z.string().min(3, 'Invoice ID required').describe('Customer invoice reference'),
    discountPercent: z.number().min(1).max(50).describe('Discount percentage (1 to 50)'),
    nationalId: pii(
      z.string().regex(/^[12]\d{9}$/).describe('10-digit Saudi National ID'),
      { category: 'national_id' }
    ),
    note: z.string().optional().describe('Optional commercial note'),
  }),
  output: z.object({ success: z.boolean(), newTotal: z.number() }),
  execute: async () => ({ data: { success: true, newTotal: 90 } }),
});

// Sample Read-Only Tool
const queryTool = defineTool({
  id: 'customer.lookup',
  version: '1.0.0',
  summary: 'Look up customer account details in J-Star directory',
  mutates: false,
  policy: { minRole: 'user' },
  input: z.object({
    customerId: z.string().min(3).describe('Customer identifier'),
  }),
  output: z.object({ id: z.string(), name: z.string() }),
  execute: async () => ({ data: { id: 'CUST-1', name: 'Al-Farabi' } }),
});

const createMockRuntime = () => ({
  dryRun: async () => ({
    canExecute: true,
    preconditionStateHash: 'a1b2c3d4e5f60718293a4b5c6d7e8f90',
    dryRunApprovalToken: 'approval-xyz',
    riskLevel: 'medium' as const,
    summary: 'Apply 10% discount to customer invoice',
    diff: { before: { total: 100 }, after: { total: 90 } },
    affectedRecords: 1,
    reversible: true,
  }),
  execute: async () => ({
    tenantId: 'default',
    callerId: 'user-1',
    toolId: 'invoice.applyDiscount',
    idempotencyKey: 'ref-2026-0001',
    inputHash: '11223344556677889900aabbccddeeff',
    outputHash: 'ffeeddccbbaa00998877665544332211',
    data: { success: true, newTotal: 90 },
    undoToken: 'undo-xyz',
    executedAtUnixMs: 1_762_600_000_000,
  }),
  undo: async () => ({ undone: true, undoToken: 'undo-xyz' }),
});

const BANNED_JARGON_REGEX =
  /\b(AST|DAG|DDL|SIMD|JCS|HMAC-SHA256|HMAC|Cryptographic\s+Digest|Precondition\s+Hash|JSON\s*Schema|Idempotency|IdempKey|Zod|Tarjan|Myers\s+diff|RFC\s*8785|QVAC|TOCTOU|RBAC|CvRDT|CRDT|UDS|NDJSON|Dry\s+Run)\b/i;

const SHORTCUT_TEXT_REGEX =
  /(⌘|Ctrl\s*\+|Alt\s*\+|Shift\s*\+|⌘K|Ctrl\s*K|\bEsc\b|\? for shortcuts)/i;

const EXTERNAL_CDN_REGEX =
  /https?:\/\/(fonts\.googleapis\.com|fonts\.gstatic\.com|cdn\.|cdnjs\.|unpkg\.com|jsdelivr\.net|ajax\.googleapis\.com)/i;

const PURPLE_OR_RAINBOW_REGEX =
  /(linear-gradient|radial-gradient|conic-gradient|#8b5cf6|#a855f7|#9333ea|#7c3aed|\bpurple\b|\bviolet\b)/i;

function assertDomObeysConstitutionalLaws(rootEl: HTMLElement, stepLabel: string): void {
  const html = rootEl.innerHTML;
  const text = rootEl.textContent ?? '';

  // Pointer-first interaction: Zero <kbd>, zero shortcut attributes, zero roving tabindex, zero shortcut copy
  assert.equal(
    rootEl.querySelectorAll('kbd').length,
    0,
    `[${stepLabel}] Zero <kbd> elements allowed`
  );
  assert.equal(
    rootEl.querySelectorAll('[aria-keyshortcuts], [accesskey]').length,
    0,
    `[${stepLabel}] Zero aria-keyshortcuts or accesskey attributes allowed`
  );
  assert.equal(
    rootEl.querySelectorAll('[tabindex="-1"]').length,
    0,
    `[${stepLabel}] Zero roving tabindex="-1" loops allowed`
  );
  assert.equal(
    SHORTCUT_TEXT_REGEX.test(text),
    false,
    `[${stepLabel}] Shortcut hint detected in rendered text: ${text}`
  );

  // Single-focus surface: Clean layout termination (0 sticky/fixed banners, 0 footers, <= 1 primary CTA)
  assert.equal(
    rootEl.querySelectorAll('footer').length,
    0,
    `[${stepLabel}] Zero redundant footers allowed inside component flow`
  );
  assert.equal(
    /position\s*:\s*(sticky|fixed)/i.test(html),
    false,
    `[${stepLabel}] Zero sticky or fixed banners allowed`
  );
  const primaryCtas = rootEl.querySelectorAll('[data-taac-cta="primary"]');
  assert.ok(
    primaryCtas.length <= 1,
    `[${stepLabel}] Single-focus surface violated: expected at most 1 primary CTA, found ${primaryCtas.length}`
  );

  // Plain-language copy: Zero technical plumbing jargon in visible text or accessible attributes
  const jargonMatch = text.match(BANNED_JARGON_REGEX);
  assert.equal(
    jargonMatch,
    null,
    `[${stepLabel}] Forbidden jargon "${jargonMatch?.[0] ?? ''}" found in rendered text: ${text}`
  );
  for (const el of Array.from(rootEl.querySelectorAll('*'))) {
    for (const attrName of ['placeholder', 'title', 'aria-label']) {
      const val = el.getAttribute(attrName);
      if (val) {
        const attrMatch = val.match(BANNED_JARGON_REGEX);
        assert.equal(
          attrMatch,
          null,
          `[${stepLabel}] Forbidden jargon "${attrMatch?.[0] ?? ''}" in ${attrName}="${val}"`
        );
      }
    }
  }

  // Visual token contract: Zero external CDN URLs, zero external stylesheet/script/font tags, zero purple gradients
  assert.equal(
    EXTERNAL_CDN_REGEX.test(html),
    false,
    `[${stepLabel}] External CDN URL detected in rendered HTML`
  );
  assert.equal(
    rootEl.querySelectorAll('link[href^="http"], script[src^="http"], img[src^="http"]').length,
    0,
    `[${stepLabel}] Zero external resource elements permitted`
  );
  assert.equal(
    PURPLE_OR_RAINBOW_REGEX.test(html),
    false,
    `[${stepLabel}] Banned purple gradient or neon color detected in rendered HTML`
  );
}

describe('UI Surface Guardrails Behavioral Verification Suite', () => {
  let container: HTMLDivElement;
  let solidDispose: (() => void) | null = null;
  let reactRoot: Root | null = null;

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
    if (container?.parentNode) {
      container.parentNode.removeChild(container as any);
    }
  });

  // --------------------------------------------------------------------------
  // 1. Visual Token Contract (Tokens, Rendered Styles & Zero WAN)
  // --------------------------------------------------------------------------
  describe('Visual Token Contract (Brand-Neutral Default, 70/20/10, Zero CDN & --jt-*/--jd-* CSS Bridge)', () => {
    test('default theme is brand-neutral NEUTRAL_THEME with --jt-*/--jd-* CSS bridge, 0 CDN URLs, and opt-in JTECH_THEME preserved', () => {
      assert.equal(DEFAULT_TAAC_THEME, NEUTRAL_THEME);
      assert.equal(PRESET_THEMES.neutral, NEUTRAL_THEME);
      assert.equal(PRESET_THEMES['neutral-dark'], NEUTRAL_DARK_THEME);
      assert.equal(PRESET_THEMES.jtech, JTECH_THEME);

      // Brand-neutral default light palette: 0 Void Dark, 0 Quantum Cyan
      assert.equal(NEUTRAL_THEME.colors.neutralVoidDark, '#F8FAFC');
      assert.equal(NEUTRAL_THEME.colors.slateSurface, '#FFFFFF');
      assert.equal(NEUTRAL_THEME.colors.signalCyan, '#2563EB');
      assert.equal(JSON.stringify(NEUTRAL_THEME).includes('#05070D'), false);
      assert.equal(JSON.stringify(NEUTRAL_THEME).includes('#09C4FD'), false);

      // DEFAULT_TAAC_CSS_VARS & toTaacThemeCssVars() emit --jt-* -> --jd-* inheritance hooks
      assert.ok(DEFAULT_TAAC_CSS_VARS.includes('--taac-bg: var(--jt-bg, var(--jd-bg, #F8FAFC))'));
      assert.ok(DEFAULT_TAAC_CSS_VARS.includes('--taac-surface: var(--jt-surface, var(--jd-surface, #FFFFFF))'));
      assert.ok(DEFAULT_TAAC_CSS_VARS.includes('--taac-accent: var(--jt-brand, var(--jd-accent, #2563EB))'));
      assert.ok(DEFAULT_TAAC_CSS_VARS.includes('--taac-radius: var(--jd-radius, 8px)'));
      assert.ok(DEFAULT_TAAC_CSS_VARS.includes('--taac-font-ui: var(--jt-font-sans, var(--jd-font-sans,'));
      assert.ok(DEFAULT_TAAC_CSS_VARS.includes('--taac-font-mono: var(--jt-font-mono, var(--jd-font-mono,'));
      assert.ok(DEFAULT_TAAC_CSS_VARS.includes('--taac-bg-void-dark: var(--taac-bg)'));
      assert.equal(DEFAULT_TAAC_CSS_VARS.includes('#05070D'), false);
      assert.equal(DEFAULT_TAAC_CSS_VARS.includes('#09C4FD'), false);
      assert.equal(EXTERNAL_CDN_REGEX.test(DEFAULT_TAAC_CSS_VARS), false);
      assert.equal(/@import/i.test(DEFAULT_TAAC_CSS_VARS), false);
      assert.equal(/url\(\s*['"]?https?:/i.test(DEFAULT_TAAC_CSS_VARS), false);
      assert.equal(PURPLE_OR_RAINBOW_REGEX.test(DEFAULT_TAAC_CSS_VARS), false);

      // Opt-in JTECH_THEME & JTECH_CSS_VARS align with Carbon Black / Paper White J-Tech UI Foundation
      assert.equal(PRESET_THEMES['jtech-light'], JTECH_LIGHT_THEME);
      assert.equal(JTECH_THEME.colors.neutralVoidDark, '#000000');
      assert.equal(JTECH_THEME.colors.neutralDeepVoid, '#111111');
      assert.equal(JTECH_THEME.colors.slateSurface, '#0A0A0A');
      assert.equal(JTECH_THEME.colors.slateBorder, '#737373');
      assert.equal(JTECH_THEME.colors.slateBorderHover, '#8A8A8A');
      assert.equal(JTECH_THEME.colors.slateTextMuted, '#9A9A9A');
      assert.equal(JTECH_THEME.colors.slateTextSecondary, '#9A9A9A');
      assert.equal(JTECH_THEME.colors.slateTextPrimary, '#EDEDED');
      assert.equal(JTECH_THEME.colors.signalCyan, '#09C4FD');
      assert.equal(JTECH_THEME.colors.signalBlue, '#09C4FD');
      assert.equal(JTECH_THEME.colors.statusSuccess, '#30A46C');
      assert.equal(JTECH_THEME.colors.statusWarning, '#F5A623');
      assert.equal(JTECH_THEME.colors.statusError, '#E5484D');
      assert.equal(JTECH_THEME.colors.statusInfo, '#09C4FD');
      assert.ok(JTECH_THEME.fonts.ui.includes("'Inter'"));
      assert.equal(JTECH_THEME.fonts.ui.includes('Noto Sans Arabic'), false);
      assert.equal(JTECH_THEME.fonts.ui.includes('DM Sans'), false);
      assert.ok(JTECH_THEME.fonts.mono.includes('JetBrains Mono'));
      assert.equal(JTECH_THEME.fonts.mono.includes('Noto Sans Arabic'), false);
      assert.equal(JTECH_LIGHT_THEME.colors.neutralVoidDark, '#FFFFFF');
      assert.equal(JTECH_LIGHT_THEME.colors.neutralDeepVoid, '#F4F4F5');
      assert.equal(JTECH_LIGHT_THEME.colors.slateSurface, '#FAFAFA');
      assert.equal(JTECH_LIGHT_THEME.colors.signalCyan, '#0369A1');
      assert.equal(JTECH_LIGHT_THEME.colors.signalBlue, '#0369A1');
      assert.ok(JTECH_LIGHT_THEME.fonts.ui.includes("'Inter'"));
      assert.equal(JTECH_LIGHT_THEME.fonts.ui.includes('Noto Sans Arabic'), false);
      assert.ok(JTECH_LIGHT_THEME.fonts.mono.includes('JetBrains Mono'));
      assert.equal(JTECH_LIGHT_THEME.fonts.mono.includes('Noto Sans Arabic'), false);
      assert.ok(JTECH_CSS_VARS.includes('--taac-font-ui'));
      assert.ok(JTECH_CSS_VARS.includes('--taac-font-mono'));
      assert.ok(JTECH_CSS_VARS.includes("'Inter'"));
      assert.ok(JTECH_CSS_VARS.includes("'JetBrains Mono'"));
      assert.ok(JTECH_CSS_VARS.includes("'Alexandria'"));
      assert.equal(JTECH_CSS_VARS.includes('Noto Sans Arabic'), false);
      assert.equal(JTECH_CSS_VARS.includes('DM Sans'), false);
      assert.equal(JTECH_CSS_VARS.includes('#05070D'), false);
      assert.equal(JTECH_CSS_VARS.includes('#131B2E'), false);
      assert.equal(JTECH_CSS_VARS.includes('blur('), false);
      assert.equal(JTECH_CSS_VARS.includes('--shadow-cyan-glow'), false);
      assert.equal(JTECH_CSS_VARS.includes('0 0 24px'), false);
      assert.equal(JTECH_CSS_VARS.includes('0 0 20px'), false);
      assert.ok(JTECH_CSS_VARS.includes('--jt-bg: #000000'));
      assert.ok(JTECH_CSS_VARS.includes('--jt-surface: #0A0A0A'));
      assert.ok(JTECH_CSS_VARS.includes('--jt-cta-bg: #FAFAFA'));
      assert.ok(JTECH_CSS_VARS.includes('--jt-cta-ink: #000000'));
      assert.ok(JTECH_CSS_VARS.includes('--taac-backdrop-filter: none'));
      assert.ok(JTECH_CSS_VARS.includes('--taac-glow-cyan: none'));
      assert.ok(JTECH_CSS_VARS.includes('[data-theme="light"]'));
      assert.ok(JTECH_CSS_VARS.includes('[data-theme-mode="light"]'));
      assert.ok(JTECH_CSS_VARS.includes(':host([data-theme="light"])'));
      assert.ok(JTECH_CSS_VARS.includes('@media (max-width: 1023px), (pointer: coarse)'));
      assert.ok(JTECH_CSS_VARS.includes(':focus-visible'));
      assert.ok(JTECH_CSS_VARS.includes('[dir="rtl"] pre'));
      assert.equal(EXTERNAL_CDN_REGEX.test(JTECH_CSS_VARS), false);
      assert.equal(/@import/i.test(JTECH_CSS_VARS), false);
      assert.equal(/url\(\s*['"]?https?:/i.test(JTECH_CSS_VARS), false);
      assert.equal(PURPLE_OR_RAINBOW_REGEX.test(JTECH_CSS_VARS), false);
      const jtechVars = toTaacThemeCssVars(JTECH_THEME);
      assert.ok(jtechVars.includes('var(--jt-bg, var(--jd-bg, #000000))'));
      assert.ok(jtechVars.includes('var(--jt-surface-2, var(--jd-bg-subtle, #111111))'));
      assert.ok(jtechVars.includes('var(--jt-surface, var(--jd-surface, #0A0A0A))'));
      assert.ok(jtechVars.includes('var(--jd-accent-fg, #000000)'));
      assert.ok(jtechVars.includes('--taac-cta-bg: var(--jt-cta-bg, var(--jd-cta-bg, #FAFAFA))'));
      assert.ok(jtechVars.includes('--taac-cta-ink: var(--jt-cta-ink, var(--jd-cta-ink, #000000))'));
      assert.ok(jtechVars.includes('var(--jt-ctl-h, var(--jd-target-min, 44px))'));
      assert.ok(jtechVars.includes('--taac-surface-card: var(--jt-surface, var(--jd-surface-elevated, #111111))'));
      assert.ok(jtechVars.includes('--taac-backdrop-filter: var(--jd-backdrop, none)'));

      // Light mode parity (Paper White: monochrome #111111/#FFFFFF CTA, #FFFFFF inputs, #FFFFFF Ink-on-Cyan)
      const jtechLightTokens = resolveComponentStyleTokens(JTECH_LIGHT_THEME);
      assert.equal(jtechLightTokens.accentFg, 'var(--taac-accent-fg, #FFFFFF)');
      assert.equal(jtechLightTokens.rootCssVarOverrides['--taac-accent-fg'], '#FFFFFF');
      const jtechLightVars = toTaacThemeCssVars(JTECH_LIGHT_THEME);
      assert.ok(jtechLightVars.includes('var(--jd-accent-fg, #FFFFFF)'));
      assert.ok(jtechLightVars.includes('--taac-surface-card: var(--jt-surface, var(--jd-surface-elevated, #FFFFFF))'));
      assert.ok(jtechLightVars.includes('--taac-cta-bg: var(--jt-cta-bg, var(--jd-cta-bg, #111111))'));
      assert.ok(jtechLightVars.includes('--taac-cta-ink: var(--jt-cta-ink, var(--jd-cta-ink, #FFFFFF))'));
      assert.ok(jtechLightVars.includes('--taac-input-bg: var(--jt-input-bg, var(--jd-surface-inset, var(--jd-surface, #FFFFFF)))'));
      const lightCssBlock = JTECH_CSS_VARS.slice(JTECH_CSS_VARS.indexOf(':root[data-theme="light"]'));
      assert.ok(lightCssBlock.includes('--jt-input-bg: #FFFFFF'));
      assert.ok(lightCssBlock.includes('--jt-cta-bg: #111111'));
      assert.ok(lightCssBlock.includes('--jt-cta-ink: #FFFFFF'));
      assert.ok(lightCssBlock.includes('--taac-accent-fg: #FFFFFF'));
      assert.equal(lightCssBlock.includes('--taac-accent-fg: #0F172A'), false);
      assert.ok(lightCssBlock.includes('--jt-bg: #FFFFFF'));
      assert.ok(lightCssBlock.includes('--taac-backdrop-filter: none'));
      assert.ok(lightCssBlock.includes('--taac-glow-cyan: none'));
    });

    test('rendered SolidJS and React components default to NEUTRAL_THEME, support opt-in JTECH_THEME & --jt-*/--jd-* CSS/theme bridge, make 0 fetches, and preserve English Latin brands in Arabic RTL', async () => {
      let networkCalls = 0;
      const origFetch = globalThis.fetch;
      (globalThis as Record<string, unknown>).fetch = async () => {
        networkCalls++;
        throw new Error('Unexpected external network fetch from UI component');
      };

      try {
        const desc = toUiFormDescriptor(invoiceTool);

        // 1. Default zero-prop SolidJS in Arabic RTL (uses NEUTRAL_THEME + var(--jd-*, ...), 0 #05070D / #09C4FD)
        const solidCtrl = createToolFormController({
          tool: invoiceTool,
          runtime: createMockRuntime(),
          initialValues: { invoiceId: 'INV-101', discountPercent: 10, nationalId: '1000000890' },
        });
        solidDispose = solidRender(
          () => SolidToolActionFlow({ controller: solidCtrl, descriptor: desc, locale: 'ar' }),
          container as any
        );

        const solidFlow = container.querySelector('[data-testid="tool-action-flow"]') as HTMLElement;
        const solidForm = container.querySelector('[data-testid="tool-action-form"]') as HTMLElement;
        const solidBtn = container.querySelector('[data-testid="form-submit-btn"]') as HTMLElement;
        assert.ok(solidFlow && solidForm && solidBtn);
        assert.equal(solidFlow.getAttribute('dir'), 'rtl');
        assert.equal(solidFlow.style.direction, 'rtl');
        assert.ok(
          solidFlow.style.background.includes('var(--jd-bg') ||
            solidFlow.style.background.includes('#F8FAFC') ||
            solidFlow.style.background.includes('#f8fafc')
        );
        assert.ok(
          solidForm.style.background.includes('var(--jd-surface') ||
            solidForm.style.background.includes('#FFFFFF') ||
            solidForm.style.background.includes('#ffffff')
        );
        assert.ok(
          solidBtn.style.background.includes('var(--jd-accent') ||
            solidBtn.style.background.includes('#2563EB') ||
            solidBtn.style.background.includes('#2563eb')
        );
        assert.equal(container.innerHTML.includes('#05070D'), false);
        assert.equal(container.innerHTML.includes('#09C4FD'), false);
        assert.equal(container.innerHTML.includes('rgba(9, 196, 253'), false);
        // English Latin Brand Spelling preserved even in Arabic locale
        assert.ok(container.textContent?.includes('J-TaaC'));
        assert.ok(container.textContent?.includes('J-Tech'));
        assert.ok(container.textContent?.includes('J-Agent'));
        assertDomObeysConstitutionalLaws(container, 'SolidJS-AR-Step1');

        solidDispose();
        solidDispose = null;
        container.innerHTML = '';

        // 2. Default zero-prop React in Arabic RTL + explicit JTECH_THEME opt-in
        const reactCtrl = createToolFormController({
          tool: invoiceTool,
          runtime: createMockRuntime(),
          initialValues: { invoiceId: 'INV-101', discountPercent: 10, nationalId: '1000000890' },
        });
        reactRoot = createRoot(container as any);
        await act(async () => {
          reactRoot!.render(
            React.createElement(ReactToolActionFlow, {
              controller: reactCtrl,
              descriptor: desc,
              locale: 'ar',
            })
          );
        });

        const reactFlow = container.querySelector('[data-testid="tool-action-flow"]') as HTMLElement;
        assert.ok(reactFlow);
        assert.equal(reactFlow.getAttribute('dir'), 'rtl');
        assert.equal(reactFlow.style.direction, 'rtl');
        assert.equal(container.innerHTML.includes('#05070D'), false);
        assert.equal(container.innerHTML.includes('#09C4FD'), false);
        assert.equal(container.innerHTML.includes('rgba(9, 196, 253'), false);
        assert.ok(container.textContent?.includes('J-TaaC'));
        assert.ok(container.textContent?.includes('J-Tech'));
        assert.ok(container.textContent?.includes('J-Agent'));
        assertDomObeysConstitutionalLaws(container, 'React-AR-Step1');

        // 3. Opt-in JTECH_THEME applies Carbon Black (#000000 / #0A0A0A) + monochrome CTA (#FAFAFA / #000000) on React & Solid
        await act(async () => {
          reactRoot!.render(
            React.createElement(ReactToolActionFlow, {
              controller: reactCtrl,
              descriptor: desc,
              locale: 'en',
              theme: JTECH_THEME,
            })
          );
        });
        const jtechFlow = container.querySelector('[data-testid="tool-action-flow"]') as HTMLElement;
        const jtechForm = container.querySelector('[data-testid="tool-action-form"]') as HTMLElement;
        const jtechBtn = container.querySelector('[data-testid="form-submit-btn"]') as HTMLElement;
        assert.equal(jtechFlow.getAttribute('dir'), 'ltr');
        assert.ok(
          jtechFlow.style.background.includes('#000000') ||
            jtechFlow.style.background.includes('rgb(0, 0, 0)')
        );
        assert.ok(
          jtechForm.style.background.includes('#0a0a0a') ||
            jtechForm.style.background.includes('#0A0A0A') ||
            jtechForm.style.background.includes('rgb(10, 10, 10)')
        );
        assert.ok(
          jtechBtn.style.background.includes('#fafafa') ||
            jtechBtn.style.background.includes('#FAFAFA') ||
            jtechBtn.style.background.includes('rgb(250, 250, 250)')
        );
        assert.ok(
          jtechBtn.style.color.includes('#000000') ||
            jtechBtn.style.color.includes('rgb(0, 0, 0)')
        );
        assert.ok(jtechBtn.style.minHeight.includes('44px'));
        const jtechInput = container.querySelector('input') as HTMLInputElement | null;
        if (jtechInput) {
          assert.notEqual(jtechInput.style.outline, 'none');
          assert.ok(jtechInput.style.minHeight.includes('44px'));
        }

        await act(async () => {
          reactRoot?.unmount();
        });
        reactRoot = null;
        container.innerHTML = '';

        // 4. Zero-coupling host CSS bridge compatibility: ancestor --jt-* / --jd-* CSS vars & toTaacUiTheme-shaped object + dir override
        const designHostTheme = {
          colors: {
            neutralVoidDark: '#F0FDFA',
            neutralDeepVoid: '#CCFBF1',
            slateSurface: '#FFFFFF',
            slateBorder: '#0F766E',
            slateBorderHover: '#115E59',
            slateTextMuted: '#115E59',
            slateTextSecondary: '#134E4A',
            slateTextPrimary: '#042F2E',
            signalCyan: '#0D9488',
            signalBlue: '#0F766E',
            statusSuccess: '#15803D',
            statusWarning: '#B45309',
            statusError: '#B91C1C',
            statusInfo: '#0D9488',
          },
          fonts: {
            ui: "'Inter', system-ui, sans-serif",
            mono: "'Fira Code', monospace",
          },
          riskBadges: NEUTRAL_THEME.riskBadges,
          cssVars: '--jd-bg: #F0FDFA; --jd-surface: #FFFFFF; --jd-accent: #0D9488; --jd-radius: 10px;',
        };

        // 4a. SolidJS inside ancestor setting --jd-* + opt-in JTECH_THEME check
        solidDispose = solidRender(
          () => SolidToolActionFlow({ controller: solidCtrl, descriptor: desc, locale: 'en', theme: designHostTheme, dir: 'rtl' }),
          container as any
        );
        const bridgedSolidFlow = container.querySelector('[data-testid="tool-action-flow"]') as HTMLElement;
        const bridgedSolidBtn = container.querySelector('[data-testid="form-submit-btn"]') as HTMLElement;
        assert.equal(bridgedSolidFlow.getAttribute('dir'), 'rtl');
        assert.equal(bridgedSolidFlow.style.direction, 'rtl');
        assert.ok(
          bridgedSolidBtn.style.background.includes('#0d9488') ||
            bridgedSolidBtn.style.background.includes('#0D9488') ||
            bridgedSolidBtn.style.background.includes('rgb(13, 148, 136)')
        );
        solidDispose();
        solidDispose = null;
        container.innerHTML = '';

        // 4b. React inside ancestor setting --jd-* CSS custom properties with zero props on ToolActionForm
        container.setAttribute('style', '--jd-bg: #F0FDFA; --jd-surface: #FFFFFF; --jd-accent: #0D9488; --jd-font-sans: system-ui, sans-serif; --jd-radius: 12px;');
        reactRoot = createRoot(container as any);
        await act(async () => {
          reactRoot!.render(
            React.createElement(ReactToolActionForm, {
              controller: reactCtrl,
              descriptor: desc,
              dir: 'rtl',
            })
          );
        });
        const inheritedForm = container.querySelector('[data-testid="tool-action-form"]') as HTMLElement;
        assert.equal(inheritedForm.getAttribute('dir'), 'rtl');
        assert.ok(inheritedForm.style.background.includes('var(--jd-surface'));
        assert.ok(inheritedForm.style.borderRadius.includes('var(--jd-radius'));
        container.removeAttribute('style');
        await act(async () => {
          reactRoot?.unmount();
        });
        reactRoot = null;
        container.innerHTML = '';

        // 4c. RTL code/pre isolation & 44px touch targets on DryRunDiffCard (React & SolidJS) with JTECH_THEME
        await reactCtrl.dryRun();
        reactRoot = createRoot(container as any);
        await act(async () => {
          reactRoot!.render(
            React.createElement(ReactDryRunDiffCard, {
              controller: reactCtrl,
              descriptor: desc,
              diff: reactCtrl.state.dryRunDiff!,
              locale: 'ar',
              dir: 'rtl',
              theme: JTECH_THEME,
            })
          );
        });
        const reactPreBefore = container.querySelector('[data-testid="diff-before-content"]') as HTMLElement;
        const reactCodeHash = container.querySelector('[data-testid="precondition-hash"] code') as HTMLElement;
        const reactConfirmBtn = container.querySelector('[data-testid="diff-confirm-btn"]') as HTMLElement;
        const reactCancelBtn = container.querySelector('[data-testid="diff-cancel-btn"]') as HTMLElement;
        assert.equal(reactPreBefore.style.direction, 'ltr');
        assert.equal(reactPreBefore.style.unicodeBidi, 'isolate');
        assert.equal(reactPreBefore.style.textAlign, 'left');
        assert.equal(reactCodeHash.style.direction, 'ltr');
        assert.equal(reactCodeHash.style.unicodeBidi, 'isolate');
        assert.ok(reactConfirmBtn.style.minHeight.includes('44px'));
        assert.ok(reactCancelBtn.style.minHeight.includes('44px'));
        await act(async () => {
          reactRoot?.unmount();
        });
        reactRoot = null;
        container.innerHTML = '';

        await solidCtrl.dryRun();
        solidDispose = solidRender(
          () =>
            SolidDryRunDiffCard({
              controller: solidCtrl,
              descriptor: desc,
              diff: solidCtrl.state.dryRunDiff!,
              locale: 'ar',
              dir: 'rtl',
              theme: JTECH_THEME,
            }),
          container as any
        );
        const solidPreBefore = container.querySelector('[data-testid="diff-before-content"]') as HTMLElement;
        const solidCodeHash = container.querySelector('[data-testid="precondition-hash"] code') as HTMLElement;
        const solidConfirmBtn = container.querySelector('[data-testid="diff-confirm-btn"]') as HTMLElement;
        const solidCancelBtn = container.querySelector('[data-testid="diff-cancel-btn"]') as HTMLElement;
        assert.equal(solidPreBefore.style.direction, 'ltr');
        assert.equal(solidPreBefore.style.unicodeBidi, 'isolate');
        assert.equal(solidPreBefore.style.textAlign, 'left');
        assert.equal(solidCodeHash.style.direction, 'ltr');
        assert.equal(solidCodeHash.style.unicodeBidi, 'isolate');
        assert.ok(solidConfirmBtn.style.minHeight.includes('44px'));
        assert.ok(solidCancelBtn.style.minHeight.includes('44px'));
        solidDispose();
        solidDispose = null;
        container.innerHTML = '';

        // 4d. React & Solid parity: 44px boolean target, Solid monospace number/PII, DryRunDiffCard minWidth:0, ExecutionReceiptBar RTL isolation
        const boolTool = defineTool({
          id: 'policy.toggleFlag',
          version: '1.0.0',
          summary: 'Toggle policy flag in J-TaaC',
          mutates: true,
          policy: { minRole: 'team' },
          input: z.object({
            enabled: z.boolean().describe('Enable mode'),
            limit: z.number().describe('Limit'),
            nationalId: pii(z.string().describe('National ID'), { category: 'national_id' }),
          }),
          output: z.object({ ok: z.boolean() }),
          execute: async () => ({ data: { ok: true } }),
        });
        const boolDesc = toUiFormDescriptor(boolTool);
        const boolCtrl = createToolFormController({
          tool: boolTool,
          runtime: createMockRuntime(),
          initialValues: { enabled: true, limit: 10, nationalId: '1000000890' },
        });
        reactRoot = createRoot(container as any);
        await act(async () => {
          reactRoot!.render(
            React.createElement(ReactToolActionForm, {
              controller: boolCtrl,
              descriptor: boolDesc,
              locale: 'ar',
              dir: 'rtl',
              theme: JTECH_THEME,
            })
          );
        });
        const reactCheckboxLabel = (container.querySelector('#field-enabled') as HTMLElement).closest('label') as HTMLElement;
        assert.ok(reactCheckboxLabel.style.minHeight.includes('44px'));
        await act(async () => {
          reactRoot?.unmount();
        });
        reactRoot = null;
        container.innerHTML = '';

        solidDispose = solidRender(
          () =>
            SolidToolActionForm({
              controller: boolCtrl,
              descriptor: boolDesc,
              locale: 'ar',
              dir: 'rtl',
              theme: JTECH_THEME,
            }),
          container as any
        );
        const solidCheckboxLabel = (container.querySelector('#field-enabled') as HTMLElement).closest('label') as HTMLElement;
        const solidNumInput = container.querySelector('#field-limit') as HTMLInputElement;
        const solidPiiInput = container.querySelector('#field-nationalId') as HTMLInputElement;
        assert.ok(solidCheckboxLabel.style.minHeight.includes('44px'));
        assert.ok(solidNumInput.style.fontFamily.includes('--taac-font-mono'));
        assert.ok(solidPiiInput.style.fontFamily.includes('--taac-font-mono'));
        solidDispose();
        solidDispose = null;
        container.innerHTML = '';

        // React DryRunDiffCard minWidth:0 & ExecutionReceiptBar RTL hash isolation (React + Solid)
        reactRoot = createRoot(container as any);
        await act(async () => {
          reactRoot!.render(
            React.createElement(ReactDryRunDiffCard, {
              controller: reactCtrl,
              descriptor: desc,
              diff: reactCtrl.state.dryRunDiff!,
              locale: 'ar',
              dir: 'rtl',
              theme: JTECH_THEME,
            })
          );
        });
        const beforePanel = container.querySelector('[data-testid="diff-before-panel"]') as HTMLElement;
        const afterPanel = container.querySelector('[data-testid="diff-after-panel"]') as HTMLElement;
        assert.ok(beforePanel.style.minWidth === '0' || beforePanel.style.minWidth === '0px');
        assert.ok(afterPanel.style.minWidth === '0' || afterPanel.style.minWidth === '0px');
        await act(async () => {
          reactRoot?.unmount();
        });
        reactRoot = null;
        container.innerHTML = '';

        await reactCtrl.execute();
        reactRoot = createRoot(container as any);
        await act(async () => {
          reactRoot!.render(
            React.createElement(ReactExecutionReceiptBar, {
              controller: reactCtrl,
              descriptor: desc,
              receipt: reactCtrl.state.executionReceipt!,
              locale: 'ar',
              dir: 'rtl',
              theme: JTECH_THEME,
            })
          );
        });
        const reactInputHash = container.querySelector('[data-testid="receipt-input-hash"]') as HTMLElement;
        const reactOutputHash = container.querySelector('[data-testid="receipt-output-hash"]') as HTMLElement;
        assert.equal(reactInputHash.style.direction, 'ltr');
        assert.equal(reactInputHash.style.unicodeBidi, 'isolate');
        assert.equal(reactOutputHash.style.direction, 'ltr');
        assert.equal(reactOutputHash.style.unicodeBidi, 'isolate');
        await act(async () => {
          reactRoot?.unmount();
        });
        reactRoot = null;
        container.innerHTML = '';

        await solidCtrl.execute();
        solidDispose = solidRender(
          () =>
            SolidExecutionReceiptBar({
              controller: solidCtrl,
              descriptor: desc,
              receipt: solidCtrl.state.executionReceipt!,
              locale: 'ar',
              dir: 'rtl',
              theme: JTECH_THEME,
            }),
          container as any
        );
        const solidInputHash = container.querySelector('[data-testid="receipt-input-hash"]') as HTMLElement;
        const solidOutputHash = container.querySelector('[data-testid="receipt-output-hash"]') as HTMLElement;
        assert.equal(solidInputHash.style.direction, 'ltr');
        assert.equal(solidInputHash.style.unicodeBidi, 'isolate');
        assert.equal(solidOutputHash.style.direction, 'ltr');
        assert.equal(solidOutputHash.style.unicodeBidi, 'isolate');
        solidDispose();
        solidDispose = null;
        container.innerHTML = '';

        assert.equal(networkCalls, 0, 'UI components must emit 0.0 B external network requests');
      } finally {
        (globalThis as Record<string, unknown>).fetch = origFetch;
      }
    });
  });

  // --------------------------------------------------------------------------
  // 2. Pointer-First, Single-Focus & Plain-Language Full Lifecycle DOM Verification (SolidJS & React)
  // --------------------------------------------------------------------------
  describe('Pointer-First, Single-Focus & Plain-Language DOM Guards across SolidJS & React', () => {
    test('SolidJS ToolActionFlow full 3-step + undo lifecycle obeys UI surface guards in EN & AR', async () => {
      const keyboardEventsRegistered: string[] = [];
      const origWinAdd = win.addEventListener.bind(win);
      const origDocAdd = win.document.addEventListener.bind(win.document);
      const origElAdd = win.Element.prototype.addEventListener;

      const recordKeyHook = (targetName: string, type: string) => {
        if (type === 'keydown' || type === 'keyup' || type === 'keypress') {
          keyboardEventsRegistered.push(`${targetName}:${type}`);
        }
      };

      win.addEventListener = (type: string, listener: any, options?: any) => {
        recordKeyHook('window', type);
        return origWinAdd(type, listener, options);
      };
      win.document.addEventListener = (type: string, listener: any, options?: any) => {
        recordKeyHook('document', type);
        return origDocAdd(type, listener, options);
      };
      win.Element.prototype.addEventListener = function (type: string, listener: any, options?: any) {
        recordKeyHook('Element', type);
        return origElAdd.call(this, type, listener, options);
      };

      try {
        for (const locale of ['en', 'ar'] as const) {
          const desc = toUiFormDescriptor(invoiceTool);
          const ctrl = createToolFormController({
            tool: invoiceTool,
            runtime: createMockRuntime(),
            initialValues: { invoiceId: 'INV-200', discountPercent: 10, nationalId: '1000000890' },
          });

          solidDispose = solidRender(
            () => SolidToolActionFlow({ controller: ctrl, descriptor: desc, locale }),
            container as any
          );

          // Step 1: Idle Form
          assertDomObeysConstitutionalLaws(container, `Solid-${locale}-Idle`);
          const primaryStep1 = container.querySelectorAll('[data-taac-cta="primary"]');
          assert.equal(primaryStep1.length, 1);
          assert.equal(
            primaryStep1[0]?.textContent,
            locale === 'ar' ? 'معاينة التغييرات' : 'Preview Changes'
          );

          // Advance to Step 2: Preview Diff Card
          (primaryStep1[0] as HTMLButtonElement).click();
          await new Promise((r) => setTimeout(r, 40));

          assert.equal(ctrl.state.status, 'preview');
          assertDomObeysConstitutionalLaws(container, `Solid-${locale}-Preview`);
          const primaryStep2 = container.querySelectorAll('[data-taac-cta="primary"]');
          assert.equal(primaryStep2.length, 1);
          assert.equal(
            primaryStep2[0]?.textContent,
            locale === 'ar' ? 'تأكيد وتطبيق' : 'Confirm & Apply'
          );
          const precondEl = container.querySelector('[data-testid="precondition-hash"]');
          assert.ok(
            precondEl?.textContent?.includes(locale === 'ar' ? 'فحص الحالة' : 'State Check'),
            'Plain-language State Check label must render instead of Precondition Hash'
          );

          // Advance to Step 3: Verified Receipt
          (primaryStep2[0] as HTMLButtonElement).click();
          await new Promise((r) => setTimeout(r, 40));

          assert.equal(ctrl.state.status, 'executed');
          assertDomObeysConstitutionalLaws(container, `Solid-${locale}-Executed`);
          const primaryStep3 = container.querySelectorAll('[data-taac-cta="primary"]');
          assert.equal(primaryStep3.length, 1);
          assert.ok(
            container.textContent?.includes(locale === 'ar' ? 'الرقم المرجعي' : 'Reference ID'),
            'Plain-language Reference ID label must render instead of IdempKey'
          );

          // Trigger Undo
          (primaryStep3[0] as HTMLButtonElement).click();
          await new Promise((r) => setTimeout(r, 40));
          assert.equal(ctrl.state.status, 'undone');
          assertDomObeysConstitutionalLaws(container, `Solid-${locale}-Undone`);

          solidDispose();
          solidDispose = null;
          container.innerHTML = '';
        }

        assert.deepEqual(
          keyboardEventsRegistered,
          [],
          `Zero keyboard listeners permitted; saw: ${keyboardEventsRegistered.join(', ')}`
        );
      } finally {
        win.addEventListener = origWinAdd;
        win.document.addEventListener = origDocAdd;
        win.Element.prototype.addEventListener = origElAdd;
      }
    });

    test('React ToolActionFlow full 3-step + undo lifecycle obeys pointer-first, single-focus, and outcome-first UI invariants in EN & AR', async () => {
      const keyboardEventsRegistered: string[] = [];
      const origWinAdd = win.addEventListener.bind(win);
      const origDocAdd = win.document.addEventListener.bind(win.document);
      const origElAdd = win.Element.prototype.addEventListener;

      const recordKeyHook = (targetName: string, type: string) => {
        if (type === 'keydown' || type === 'keyup' || type === 'keypress') {
          keyboardEventsRegistered.push(`${targetName}:${type}`);
        }
      };

      win.addEventListener = (type: string, listener: any, options?: any) => {
        recordKeyHook('window', type);
        return origWinAdd(type, listener, options);
      };
      win.document.addEventListener = (type: string, listener: any, options?: any) => {
        recordKeyHook('document', type);
        return origDocAdd(type, listener, options);
      };
      win.Element.prototype.addEventListener = function (type: string, listener: any, options?: any) {
        // Ignore React 19 createRoot's synthetic event delegator on the root mount container itself
        if ((this as unknown) !== container) {
          recordKeyHook('Element', type);
        }
        return origElAdd.call(this, type, listener, options);
      };

      try {
        for (const locale of ['en', 'ar'] as const) {
          const desc = toUiFormDescriptor(invoiceTool);
          const ctrl = createToolFormController({
            tool: invoiceTool,
            runtime: createMockRuntime(),
            initialValues: { invoiceId: 'INV-300', discountPercent: 15, nationalId: '1000000890' },
          });

          reactRoot = createRoot(container as any);
          await act(async () => {
            reactRoot!.render(
              React.createElement(ReactToolActionFlow, { controller: ctrl, descriptor: desc, locale })
            );
          });

          // Step 1: Idle Form — verify dispatching Cmd+K / Ctrl+K / Escape triggers 0 shortcut actions
          container.dispatchEvent(
            new (win as any).KeyboardEvent('keydown', {
              key: 'k',
              ctrlKey: true,
              metaKey: true,
              bubbles: true,
            }) as any
          );
          assert.equal(ctrl.state.status, 'idle');
          assertDomObeysConstitutionalLaws(container, `React-${locale}-Idle`);
          const primaryStep1 = container.querySelectorAll('[data-taac-cta="primary"]');
          assert.equal(primaryStep1.length, 1);
          assert.equal(
            primaryStep1[0]?.textContent,
            locale === 'ar' ? 'معاينة التغييرات' : 'Preview Changes'
          );

          // Advance to Step 2: Preview Diff Card
          await act(async () => {
            (primaryStep1[0] as HTMLButtonElement).click();
          });
          assert.equal(ctrl.state.status, 'preview');
          // Dispatching Escape in preview must NOT cancel or trigger hidden keyboard shortcuts
          container.dispatchEvent(
            new (win as any).KeyboardEvent('keydown', { key: 'Escape', bubbles: true }) as any
          );
          assert.equal(ctrl.state.status, 'preview');
          assertDomObeysConstitutionalLaws(container, `React-${locale}-Preview`);
          const primaryStep2 = container.querySelectorAll('[data-taac-cta="primary"]');
          assert.equal(primaryStep2.length, 1);
          assert.equal(
            primaryStep2[0]?.textContent,
            locale === 'ar' ? 'تأكيد وتطبيق' : 'Confirm & Apply'
          );
          const precondEl = container.querySelector('[data-testid="precondition-hash"]');
          assert.ok(
            precondEl?.textContent?.includes(locale === 'ar' ? 'فحص الحالة' : 'State Check'),
            'Plain-language State Check label must render instead of Precondition Hash'
          );

          // Advance to Step 3: Verified Receipt
          await act(async () => {
            (primaryStep2[0] as HTMLButtonElement).click();
          });
          assert.equal(ctrl.state.status, 'executed');
          assertDomObeysConstitutionalLaws(container, `React-${locale}-Executed`);
          const primaryStep3 = container.querySelectorAll('[data-taac-cta="primary"]');
          assert.equal(primaryStep3.length, 1);
          assert.ok(
            container.textContent?.includes(locale === 'ar' ? 'الرقم المرجعي' : 'Reference ID'),
            'Plain-language Reference ID label must render instead of IdempKey'
          );

          // Trigger Undo
          await act(async () => {
            (primaryStep3[0] as HTMLButtonElement).click();
          });
          assert.equal(ctrl.state.status, 'undone');
          assertDomObeysConstitutionalLaws(container, `React-${locale}-Undone`);

          await act(async () => {
            reactRoot!.unmount();
          });
          reactRoot = null;
          container.innerHTML = '';
        }

        assert.deepEqual(
          keyboardEventsRegistered,
          [],
          `Zero keyboard listeners permitted; saw: ${keyboardEventsRegistered.join(', ')}`
        );
      } finally {
        win.addEventListener = origWinAdd;
        win.document.addEventListener = origDocAdd;
        win.Element.prototype.addEventListener = origElAdd;
      }
    });

    test('read-only tool renders Run Query CTA and 0 Undo buttons in both SolidJS and React', async () => {
      const desc = toUiFormDescriptor(queryTool);
      const readOnlyRuntime = {
        ...createMockRuntime(),
        execute: async () => ({
          tenantId: 'default',
          callerId: 'user-1',
          toolId: 'customer.lookup',
          idempotencyKey: 'ref-ro-1',
          inputHash: '11223344556677889900',
          outputHash: '00998877665544332211',
          data: { id: 'CUST-1', name: 'Al-Farabi' },
          undoToken: undefined,
          executedAtUnixMs: 1_762_600_000_000,
        }),
      };

      // SolidJS read-only flow
      const solidCtrl = createToolFormController({
        tool: queryTool,
        runtime: readOnlyRuntime,
        initialValues: { customerId: 'CUST-1' },
      });
      solidDispose = solidRender(
        () => SolidToolActionFlow({ controller: solidCtrl, descriptor: desc, locale: 'en' }),
        container as any
      );
      const solidSubmit = container.querySelector('[data-testid="form-submit-btn"]') as HTMLButtonElement;
      assert.equal(solidSubmit.textContent, 'Run Query');
      assert.ok(container.textContent?.includes('J-Star'));
      assertDomObeysConstitutionalLaws(container, 'Solid-ReadOnly-Idle');
      solidSubmit.click();
      await new Promise((r) => setTimeout(r, 40));

      assert.equal(solidCtrl.state.status, 'executed');
      assert.equal(container.querySelector('[data-testid="receipt-undo-btn"]') === null, true);
      assertDomObeysConstitutionalLaws(container, 'Solid-ReadOnly-Executed');

      solidDispose();
      solidDispose = null;
      container.innerHTML = '';

      // React read-only flow
      const reactCtrl = createToolFormController({
        tool: queryTool,
        runtime: readOnlyRuntime,
        initialValues: { customerId: 'CUST-1' },
      });
      reactRoot = createRoot(container as any);
      await act(async () => {
        reactRoot!.render(
          React.createElement(ReactToolActionFlow, {
            controller: reactCtrl,
            descriptor: desc,
            locale: 'en',
          })
        );
      });
      const reactSubmit = container.querySelector('[data-testid="form-submit-btn"]') as HTMLButtonElement;
      assert.equal(reactSubmit.textContent, 'Run Query');
      await act(async () => {
        reactSubmit.click();
      });

      assert.equal(reactCtrl.state.status, 'executed');
      assert.equal(container.querySelector('[data-testid="receipt-undo-btn"]') === null, true);
      assertDomObeysConstitutionalLaws(container, 'React-ReadOnly-Executed');
    });
  });

  // --------------------------------------------------------------------------
  // 3. Challenger 2 Advisory Findings Compliance
  // --------------------------------------------------------------------------
  describe('Challenger 2 Advisory Findings (ADV-01 & ADV-02)', () => {
    test('ADV-01: unvalidated execute() fails closed on client side', async () => {
      let runtimeExecuted = false;
      const ctrl = createToolFormController({
        tool: invoiceTool,
        runtime: {
          ...createMockRuntime(),
          execute: async () => {
            runtimeExecuted = true;
            return {} as any;
          },
        },
        initialValues: { invoiceId: 'I', discountPercent: 999, nationalId: 'bad' },
      });

      const receipt = await ctrl.execute();
      assert.equal(receipt, null, 'execute() must return null on validation failure');
      assert.equal(ctrl.state.status, 'error');
      assert.equal(runtimeExecuted, false, 'Runtime must not be called with invalid values');
    });

    test('ADV-02: undo() on missing undoToken updates status to error and calls onError', async () => {
      let errorReported: Error | null = null;
      const ctrl = createToolFormController({
        tool: queryTool,
        runtime: createMockRuntime(),
        onError: (err) => {
          errorReported = err;
        },
      });

      await assert.rejects(async () => {
        await ctrl.undo();
      }, /missing undoToken/);
      assert.equal(ctrl.state.status, 'error');
      assert.ok(ctrl.state.errorMessage?.includes('undoToken'));
      assert.ok(errorReported);
    });
  });

  // --------------------------------------------------------------------------
  // 4. Root Barrel Export & Framework Parity
  // --------------------------------------------------------------------------
  describe('Root Barrel Export & Framework Parity', () => {
    test('root export exposes framework-neutral headless, theme, and mask modules without React or Solid', () => {
      assert.ok(typeof createToolFormController === 'function');
      assert.ok(typeof toUiFormDescriptor === 'function');
      assert.ok(typeof maskPii === 'function');
      assert.ok(JTECH_THEME.colors.neutralVoidDark);
      assert.equal('solid' in rootExports, false);
      assert.equal('react' in rootExports, false);
      assert.equal('SolidToolActionForm' in rootExports, false);
      assert.equal('ReactToolActionForm' in rootExports, false);
      assert.equal('SolidDryRunDiffCard' in rootExports, false);
      assert.equal('ReactDryRunDiffCard' in rootExports, false);
      assert.equal('SolidExecutionReceiptBar' in rootExports, false);
      assert.equal('ReactExecutionReceiptBar' in rootExports, false);
      assert.equal('SolidToolOutputView' in rootExports, false);
      assert.equal('ReactToolOutputView' in rootExports, false);
      assert.equal('SolidToolActionFlow' in rootExports, false);
      assert.equal('ReactToolActionFlow' in rootExports, false);
    });

    test('subpath component exports match across SolidJS and React frameworks', () => {
      assert.ok(typeof SolidToolActionForm === 'function');
      assert.ok(typeof ReactToolActionForm === 'function');
      assert.ok(typeof SolidDryRunDiffCard === 'function');
      assert.ok(typeof ReactDryRunDiffCard === 'function');
      assert.ok(typeof SolidExecutionReceiptBar === 'function');
      assert.ok(typeof ReactExecutionReceiptBar === 'function');
      assert.ok(typeof SolidToolOutputView === 'function');
      assert.ok(typeof ReactToolOutputView === 'function');
      assert.ok(typeof SolidToolActionFlow === 'function');
      assert.ok(typeof ReactToolActionFlow === 'function');
    });
  });
});
