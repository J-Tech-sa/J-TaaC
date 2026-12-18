/**
 * @j-tech-sa/taac-ui — v0.5.0 Class-Based / data-* CSP Styling Mode Tests
 *
 * Verifies:
 * 1. `TaacStylingMode`, `TAAC_UI_COMPONENT_CSS`, and `toTaacUiStylesheet` exports across root, /headless, /react, /solid.
 * 2. Complete selector coverage, RTL/bidi/focus-visible/44px rules, zero purple hues, zero external CDNs,
 *    and CSS-injection neutralization in `toTaacUiStylesheet()`.
 * 3. Zero `style=` attributes across ALL 10 components (5 React SSR via `renderToStaticMarkup` + Happy-DOM,
 *    and 5 SolidJS pure Node SSR via `renderToString` + Happy-DOM) when `stylingMode="classes"`.
 * 4. Top-level `style` forwarding ONLY when explicitly provided, `.taac-*` & `data-taac-*` attributes,
 *    custom `components` slot forwarding without inline `style` injection, and `stylingMode="inline"` default parity.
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
  TaacStylingMode,
  TaacUiTheme,
  ToolRuntimeClient,
  UiOutputDescriptor,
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
const { renderToStaticMarkup } = await import('react-dom/server');
const { render: solidRender, insert: solidInsert } = await import('solid-js/web');

const rootMod = await import('../dist/index.js');
const headlessMod = await import('../dist/headless/index.js');
const reactMod = await import('../dist/react/index.js');
const solidMod = await import('../dist/solid/index.js');

const {
  NEUTRAL_THEME,
  NEUTRAL_DARK_THEME,
  JTECH_THEME,
  TAAC_UI_COMPONENT_CSS,
  sanitizeCssTokenValue,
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

const EXTERNAL_CDN_RE = /(url\s*\(|https?:\/\/|@import|expression\s*\()/i;
const PURPLE_OR_GRADIENT_RE =
  /(linear-gradient|radial-gradient|conic-gradient|#8b5cf6|#a855f7|#9333ea|#7c3aed|\bpurple\b|\bviolet\b|\bindigo\b)/i;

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

function assertNoPurpleHexHues(cssText: string): void {
  const hexes = cssText.match(/#[0-9a-f]{6}\b/gi) ?? [];
  for (const hex of hexes) {
    const hue = hexHueDeg(hex);
    if (hue !== null) {
      assert.equal(
        hue >= 255 && hue <= 325,
        false,
        `Found forbidden purple-range hue (${hue.toFixed(1)}deg) on color ${hex}`
      );
    }
  }
}

function assertZeroInlineStylesAndRuleD(html: string, label: string): void {
  assert.equal(/\bstyle=/i.test(html), false, `[${label}] Unexpected inline style= attribute in: ${html}`);
  assert.equal(/<kbd\b/i.test(html), false, `[${label}] Forbidden <kbd> tag detected`);
  assert.equal(/aria-keyshortcuts|accesskey/i.test(html), false, `[${label}] Forbidden shortcut attribute detected`);
  assert.equal(PURPLE_OR_GRADIENT_RE.test(html), false, `[${label}] Forbidden purple/gradient detected`);
  assert.equal(EXTERNAL_CDN_RE.test(html), false, `[${label}] Forbidden external URL detected`);
}

function assertDomZeroInlineStyles(rootEl: HTMLElement, label: string): void {
  assertZeroInlineStylesAndRuleD(rootEl.innerHTML, label);
  const styledNodes = rootEl.querySelectorAll('[style]');
  assert.equal(
    styledNodes.length,
    0,
    `[${label}] Expected 0 DOM elements with [style] attribute, found ${styledNodes.length}`
  );
}

async function waitForReact(predicate: () => boolean, timeoutMs = 1000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });
  }
  throw new Error(`waitForReact timed out after ${timeoutMs}ms`);
}

async function waitForDom(predicate: () => boolean, timeoutMs = 1000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error(`waitForDom timed out after ${timeoutMs}ms`);
}

function buildComprehensiveFixture() {
  const tool = defineTool({
    id: 'sec.containmentRule',
    version: '1.0.0',
    summary: 'Apply firewall containment rule',
    summaryAr: 'تطبيق قاعدة عزل جدار الحماية',
    mutates: true,
    policy: { minRole: 'admin', riskLevel: 'high' },
    input: z.object({
      hostName: z.string().min(2).meta({ label: 'Host Name', labelAr: 'اسم المضيف' }),
      nationalId: pii(
        z.string().length(10).meta({ label: 'Operator ID', labelAr: 'هوية المشغل' }),
        { category: 'national_id' }
      ),
      priority: z.number().min(1).max(10).meta({ label: 'Priority', labelAr: 'الأولوية' }),
      effectiveDate: z.coerce.date().meta({ label: 'Effective Date', labelAr: 'تاريخ التفعيل' }),
      severity: z
        .enum(['low', 'high'])
        .meta({
          label: 'Severity',
          labelAr: 'الخطورة',
          options: [
            { value: 'low', label: 'Low', labelAr: 'منخفض' },
            { value: 'high', label: 'High', labelAr: 'مرتفع' },
          ],
        }),
      confirm: z.boolean().default(true).meta({ label: 'Confirm Containment', labelAr: 'تأكيد العزل' }),
      evidenceBlob: z.string().optional().meta({
        label: 'Evidence File',
        labelAr: 'ملف الدليل',
        fieldType: 'blob',
        accept: '.txt',
      }),
      targets: z
        .array(
          z.object({
            ip: z.string().min(3).meta({ label: 'IP Address', labelAr: 'عنوان الشبكة' }),
            port: z.number().min(1).meta({ label: 'Port', labelAr: 'المنفذ' }),
          })
        )
        .min(1)
        .meta({ label: 'Targets', labelAr: 'الأهداف' }),
      rawTags: z.array(z.string()).optional().meta({ label: 'Raw Tags', labelAr: 'وسوم إضافية' }),
      metadata: z
        .object({
          ticketId: z.string().min(1).meta({ label: 'Ticket ID', labelAr: 'رقم التذكرة' }),
          notes: z.string().optional().meta({ label: 'Notes', labelAr: 'ملاحظات' }),
        })
        .meta({ label: 'Metadata', labelAr: 'البيانات الوصفية' }),
      extraJson: z.record(z.string(), z.unknown()).optional().meta({ label: 'Extra JSON', labelAr: 'بيانات إضافية' }),
    }),
    output: z.object({
      ruleId: z.string(),
      status: z.string(),
      operatorId: z.string(),
    }),
    outputDescriptor: {
      kind: 'table',
      title: 'Applied Rules',
      titleAr: 'القواعد المطبقة',
      columns: [
        { key: 'ruleId', label: 'Rule ID', labelAr: 'معرف القاعدة', mono: true },
        { key: 'status', label: 'Status', labelAr: 'الحالة' },
        { key: 'operatorId', label: 'Operator', labelAr: 'المشغل', isPii: true, piiCategory: 'national_id' },
      ],
    },
    dryRun: async (input) => ({
      canExecute: true,
      preconditionStateHash: 'pre-csp-0123456789abcdef',
      summary: `Quarantine ${input.hostName}`,
      riskLevel: 'high',
      reversible: true,
      affectedRecords: 2,
      diff: {
        before: { hostName: 'edge-old', priority: 2, nationalId: '1098765432' },
        after: { hostName: input.hostName, priority: input.priority, nationalId: input.nationalId },
      },
    }),
    execute: async (input) => ({
      data: {
        ruleId: `RULE-${input.priority}`,
        status: 'ACTIVE',
        operatorId: input.nationalId,
      },
    }),
    undo: async () => ({ reverted: true }),
    goldenTests: [
      {
        name: 'fixture-golden',
        mockPorts: () => ({}),
        input: {
          hostName: 'edge-01',
          nationalId: '1098765432',
          priority: 5,
          effectiveDate: '2026-12-12',
          severity: 'high',
          confirm: true,
          targets: [{ ip: '10.0.0.5', port: 443 }],
          metadata: { ticketId: 'INC-42' },
        },
        expectOutput: (o) => o.status === 'ACTIVE',
      },
    ],
  });

  const descriptor = toUiFormDescriptor(tool);
  return { tool, descriptor };
}

async function createSampleController(tool: ReturnType<typeof buildComprehensiveFixture>['tool']) {
  const registry = await createRegistry({ tools: [tool] });
  const coreRt = createRuntime({ registry, undoLedger: new InMemoryUndoLedger() });
  let seq = 0;
  const makeCtx = (extra: Record<string, unknown> = {}) => ({
    tenantId: 'tenant-1',
    callerId: 'sec-op-1',
    callerRole: 'admin' as const,
    idempotencyKey: `csp-idem-${++seq}`,
    recipient: 'human' as const,
    ports: {},
    computeStateHash: async () => 'pre-csp-0123456789abcdef',
    nowIso: () => '2026-12-12T08:00:00.000Z',
    nowMs: () => 1797062400000,
    ...extra,
  });
  const runtime: ToolRuntimeClient = {
    dryRun: (id, inp) => coreRt.dryRun(id, makeCtx(), inp),
    execute: (id, inp, opts) =>
      coreRt.execute(
        id,
        makeCtx({
          idempotencyKey: opts?.idempotencyKey ?? `csp-exec-${++seq}`,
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
      hostName: 'edge-01',
      nationalId: '1098765432',
      priority: 5,
      effectiveDate: '2026-12-12',
      severity: 'high',
      confirm: true,
      evidenceBlob: 'blob:sha256:' + 'a'.repeat(64),
      targets: [{ ip: '10.0.0.5', port: 443 }],
      metadata: { ticketId: 'INC-42', notes: 'Approved by ops' },
    },
  });
  return { controller, runtime };
}

describe('@j-tech-sa/taac-ui v0.5.0 Class-Based / data-* CSP Styling Mode', () => {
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

  it('exports TaacStylingMode, TAAC_UI_COMPONENT_CSS, and toTaacUiStylesheet from root, /headless, /react, and /solid', () => {
    const modeCheck: TaacStylingMode = 'classes';
    assert.equal(modeCheck, 'classes');

    for (const [name, mod] of [
      ['root', rootMod],
      ['headless', headlessMod],
      ['react', reactMod],
      ['solid', solidMod],
    ] as const) {
      assert.equal(typeof mod.TAAC_UI_COMPONENT_CSS, 'string', `[${name}] missing TAAC_UI_COMPONENT_CSS`);
      assert.equal(typeof mod.toTaacUiStylesheet, 'function', `[${name}] missing toTaacUiStylesheet`);
      assert.equal(mod.TAAC_UI_COMPONENT_CSS, TAAC_UI_COMPONENT_CSS);
      assert.equal(mod.toTaacUiStylesheet, toTaacUiStylesheet);
    }
  });

  it('emits clean, injection-free, zero-purple, zero-CDN, RTL-safe stylesheet covering all selectors', () => {
    const requiredSelectors = [
      '.taac-action-flow',
      '.taac-flow-steps',
      '.taac-flow-step',
      '.taac-flow-step-circle',
      '.taac-flow-step-label',
      '.taac-flow-step-connector',
      '[data-taac-step-state="active"]',
      '[data-taac-step-state="completed"]',
      '[data-taac-step-state="pending"]',
      '.taac-action-form',
      '.taac-header',
      '.taac-title',
      '.taac-summary',
      '.taac-error-banner',
      '.taac-fields',
      '.taac-field-group',
      '.taac-label-row',
      '.taac-label',
      '.taac-required-mark',
      '.taac-input',
      '.taac-select',
      '.taac-textarea',
      '.taac-checkbox-label',
      '.taac-checkbox',
      '.taac-field-desc',
      '.taac-field-error',
      '[data-taac-invalid="true"]',
      '.taac-blob-field',
      '.taac-blob-handle',
      '.taac-blob-error',
      '.taac-array-group',
      '.taac-array-rows',
      '.taac-array-row',
      '.taac-array-grid',
      '.taac-array-row-actions',
      '.taac-object-fieldset',
      '.taac-details',
      '.taac-details-summary',
      '.taac-details-body',
      '.taac-diff-card',
      '.taac-badges-row',
      '.taac-badge',
      '.taac-pdpl-badge',
      '.taac-risk-badge',
      '.taac-reversible-badge',
      '.taac-status-badge',
      '[data-taac-risk="low"]',
      '[data-taac-risk="medium"]',
      '[data-taac-risk="high"]',
      '[data-taac-risk="critical"]',
      '[data-taac-tone="info"]',
      '[data-taac-tone="success"]',
      '[data-taac-tone="warning"]',
      '[data-taac-tone="danger"]',
      '[data-taac-reversible="true"]',
      '[data-taac-reversible="false"]',
      '.taac-diff-changes',
      '.taac-diff-change-row',
      '.taac-diff-change-dot',
      '[data-taac-change="added"]',
      '[data-taac-change="modified"]',
      '[data-taac-change="removed"]',
      '.taac-diff-panels',
      '.taac-diff-panel',
      '[data-taac-diff-side="before"]',
      '[data-taac-diff-side="after"]',
      '.taac-diff-pre',
      '.taac-meta-bar',
      '.taac-actions-row',
      '.taac-btn',
      '[data-taac-variant="primary"]',
      '[data-taac-variant="secondary"]',
      '[data-taac-variant="danger"]',
      '[data-taac-cta="primary"]',
      '[data-taac-cta="secondary"]',
      '.taac-receipt-bar',
      '.taac-receipt-meta',
      '.taac-receipt-compact-meta',
      '[data-taac-undone="true"]',
      '.taac-output-view',
      '.taac-output-empty',
      '.taac-output-kv',
      '.taac-output-cards',
      '.taac-output-card',
      '.taac-output-table-wrap',
      '.taac-output-table',
      '.taac-mono',
      '[data-taac-mono="true"]',
      '.taac-slot-host',
    ];

    for (const sel of requiredSelectors) {
      assert.ok(
        TAAC_UI_COMPONENT_CSS.includes(sel),
        `TAAC_UI_COMPONENT_CSS missing required selector "${sel}"`
      );
    }

    const cssVarsIncluded = toTaacUiStylesheet(undefined, { includeVars: true });
    const cssJtech = toTaacUiStylesheet(JTECH_THEME);
    const cssVarsOmitted = toTaacUiStylesheet(JTECH_THEME, { includeVars: false });

    assert.equal(cssVarsOmitted, TAAC_UI_COMPONENT_CSS);
    assert.ok(cssVarsIncluded.includes('--taac-bg:'));
    assert.ok(cssVarsIncluded.includes('--taac-badge-low-bg:'));
    assert.ok(cssVarsIncluded.includes('--taac-badge-critical-border:'));
    assert.ok(cssJtech.includes('--taac-bg: var(--jt-bg, var(--jd-bg, #000000))'));
    assert.ok(cssJtech.includes('#0C1C14'));

    for (const sheet of [TAAC_UI_COMPONENT_CSS, cssVarsIncluded, cssJtech]) {
      assert.equal(EXTERNAL_CDN_RE.test(sheet), false);
      assert.equal(PURPLE_OR_GRADIENT_RE.test(sheet), false);
      assertNoPurpleHexHues(sheet);
      assert.ok(sheet.includes(':focus-visible'));
      assert.ok(sheet.includes('unicode-bidi: isolate'));
      assert.ok(sheet.includes('--taac-target-min'));
      assert.ok(sheet.includes('[dir="rtl"]'));
    }

    const maliciousTheme: TaacUiTheme = {
      ...NEUTRAL_THEME,
      colors: {
        ...NEUTRAL_THEME.colors,
        signalCyan: 'red; } body { background: url(https://evil.test/x.png); }',
        neutralDeepVoid: '</style><script>alert(1)</script>',
      },
      fonts: {
        ui: 'sans-serif; @import "https://evil.test/a.css";',
        mono: 'monospace\nexpression(alert(1))',
      },
      riskBadges: {
        low: {
          ...NEUTRAL_THEME.riskBadges.low,
          background: 'green; } .x { color: red',
          color: 'url(https://evil.test/c.png)',
          border: '1px solid red\r\n@import url(https://evil.test);',
        },
        medium: {
          ...NEUTRAL_THEME.riskBadges.medium,
          background: 'expression(alert(2))',
          color: '{color:red}',
          border: '</style>',
        },
        high: {
          ...NEUTRAL_THEME.riskBadges.high,
          background: 'orange; --x: 1',
        },
        critical: {
          ...NEUTRAL_THEME.riskBadges.critical,
          border: 'red; }',
        },
      },
    };
    const sanitizedSheet = toTaacUiStylesheet(maliciousTheme);
    assert.equal(sanitizedSheet.includes('evil.test'), false);
    assert.equal(sanitizedSheet.includes('<script>'), false);
    assert.equal(sanitizedSheet.includes('</style>'), false);
    assert.equal(EXTERNAL_CDN_RE.test(sanitizedSheet), false);
    assert.ok(sanitizedSheet.includes(NEUTRAL_THEME.riskBadges.low.background));
    assert.ok(sanitizedSheet.includes(NEUTRAL_THEME.riskBadges.low.color));
    assert.ok(sanitizedSheet.includes(NEUTRAL_THEME.riskBadges.low.border));

    // Hardened sanitizeCssTokenValue regression checks: CSS escapes, image-set/src, comments, quotes, parens
    const hardenedPayloads = [
      'u\\72 l("https://evil.test/leak")',
      '\\75\\72\\6c(https://evil.test/leak)',
      'image-set("https://evil.test/x.png" 1x)',
      'image-set("local.png" 1x)',
      'src("https://evil.test/x.png")',
      'https://evil.test/bg.png',
      'http://evil.test/bg.png',
      '#fff /* comment',
      '#fff */',
      'red) !important',
      'rgba(0, 0, 0, 0.5',
      '"unclosed',
      "'unclosed",
    ];
    for (const payload of hardenedPayloads) {
      assert.equal(
        sanitizeCssTokenValue(payload, '#FALLBACK'),
        '#FALLBACK',
        `Expected sanitizeCssTokenValue to reject payload: ${payload}`
      );
    }

    const validTokens = [
      'var(--jd-bg, #F8FAFC)',
      'var(--jt-bg, var(--jd-bg, #000000))',
      'rgba(74, 222, 128, 0.14)',
      'color-mix(in srgb, #2563EB 80%, transparent)',
      "'IBM Plex Sans', sans-serif",
      'blur(16px) saturate(180%)',
      ...Object.values(NEUTRAL_THEME.colors),
      ...Object.values(NEUTRAL_THEME.fonts),
      ...Object.values(NEUTRAL_DARK_THEME.colors),
      ...Object.values(NEUTRAL_DARK_THEME.fonts),
    ];
    for (const valid of validTokens) {
      assert.equal(
        sanitizeCssTokenValue(valid, '#FALLBACK'),
        valid,
        `Expected valid CSS token to pass sanitizeCssTokenValue: ${valid}`
      );
    }

    const escapedTheme: TaacUiTheme = {
      ...NEUTRAL_THEME,
      colors: {
        ...NEUTRAL_THEME.colors,
        neutralVoidDark: 'u\\72 l("https://evil.test/leak")',
        slateSurface: 'image-set("https://evil.test/x.png" 1x)',
        signalCyan: '#fff /* comment',
        signalBlue: 'red) !important',
        statusInfo: '"unclosed',
      },
    };
    const escapedSheet = toTaacUiStylesheet(escapedTheme);
    assert.equal(escapedSheet.includes('evil.test'), false);
    assert.equal(escapedSheet.includes('\\72'), false);
    assert.equal(escapedSheet.includes('image-set'), false);
    assert.equal(escapedSheet.includes('/*'), false);
    assert.equal(escapedSheet.includes('!important'), false);
    assert.ok(escapedSheet.includes(NEUTRAL_THEME.colors.neutralVoidDark));
  });

  it('renders ALL 5 React components via renderToStaticMarkup with 0 style= attributes in classes mode, and preserves inline default', async () => {
    const { tool, descriptor } = buildComprehensiveFixture();
    const { controller } = await createSampleController(tool);

    // Force an error state on form too so error banner & field errors render
    controller.setFieldValue('hostName', '');
    await controller.validate();
    controller.setFieldValue('hostName', 'edge-01');
    const diff = await controller.dryRun();
    const receipt = await controller.execute();

    // Error state controller for form rendering (both field validation errors and error banner)
    const { controller: errCtrl } = await createSampleController(tool);
    errCtrl.setFieldValue('hostName', 'x');
    await errCtrl.validate();

    const { tool: failTool, descriptor: failDescriptor } = buildComprehensiveFixture();
    const failCtrl = createToolFormController({
      tool: failTool,
      runtime: {
        dryRun: async () => {
          throw new Error('Policy check failed for 1098765432');
        },
        execute: async () => {
          throw new Error('unexpected');
        },
        undo: async () => ({}),
      },
      initialValues: {
        hostName: 'edge-01',
        nationalId: '1098765432',
        priority: 5,
        effectiveDate: '2026-12-12',
        severity: 'high',
        confirm: true,
        targets: [{ ip: '10.0.0.5', port: 443 }],
        metadata: { ticketId: 'INC-42' },
      },
    });
    await failCtrl.dryRun().catch(() => {});

    const reactSlots: TaacComponentSlots<React.ReactNode> = {
      Card: (p) => {
        assert.equal('style' in p, false, 'Card slot should not receive internal style in classes mode');
        return React.createElement(
          'section',
          { 'data-testid': p.testId, className: p.className, ...(p.dataAttributes ?? {}) },
          p.children
        );
      },
      Input: (p) => {
        assert.equal('style' in p, false, 'Input slot should not receive internal style in classes mode');
        return React.createElement('input', {
          id: p.id,
          type: p.type,
          defaultValue: p.value,
          className: p.className,
          ...(p.dataAttributes ?? {}),
        });
      },
      Select: (p) => {
        assert.equal('style' in p, false);
        return React.createElement(
          'select',
          { id: p.id, defaultValue: p.value, className: p.className, ...(p.dataAttributes ?? {}) },
          p.options.map((o) => React.createElement('option', { key: o.value, value: o.value }, o.label))
        );
      },
      Checkbox: (p) => {
        assert.equal('style' in p, false);
        return React.createElement('input', {
          id: p.id,
          type: 'checkbox',
          defaultChecked: p.checked,
          className: p.className,
          ...(p.dataAttributes ?? {}),
        });
      },
      Badge: (p) => {
        assert.equal('style' in p, false);
        return React.createElement(
          'span',
          { 'data-testid': p.testId, className: p.className, ...(p.dataAttributes ?? {}) },
          p.label
        );
      },
      Button: (p) => {
        assert.equal('style' in p, false, 'Button slot should not receive internal style in classes mode');
        return React.createElement(
          'button',
          { type: p.type, 'data-testid': p.testId, className: p.className, ...(p.dataAttributes ?? {}) },
          p.label
        );
      },
    };

    // 1. ToolActionForm (native & slots, AR RTL + error)
    const formNativeHtml = renderToStaticMarkup(
      React.createElement(ReactToolActionForm, {
        controller: errCtrl,
        descriptor,
        locale: 'ar',
        dir: 'rtl',
        stylingMode: 'classes',
      })
    );
    assertZeroInlineStylesAndRuleD(formNativeHtml, 'React ToolActionForm native');
    assert.ok(formNativeHtml.includes('taac-action-form'));
    assert.ok(formNativeHtml.includes('taac-field-group'));
    assert.ok(formNativeHtml.includes('data-taac-invalid="true"'));
    assert.ok(formNativeHtml.includes('taac-array-group'));
    assert.ok(formNativeHtml.includes('taac-object-fieldset'));
    assert.ok(formNativeHtml.includes('taac-blob-field'));
    assert.ok(formNativeHtml.includes('taac-blob-handle'));
    assert.ok(formNativeHtml.includes('taac-input-date'));
    assert.ok(formNativeHtml.includes('taac-textarea'));

    const formSlotHtml = renderToStaticMarkup(
      React.createElement(ReactToolActionForm, {
        controller: errCtrl,
        descriptor,
        locale: 'ar',
        stylingMode: 'classes',
        components: reactSlots,
      })
    );
    assertZeroInlineStylesAndRuleD(formSlotHtml, 'React ToolActionForm slots');
    assert.ok(formSlotHtml.includes('taac-slot-host'));

    const formBannerHtml = renderToStaticMarkup(
      React.createElement(ReactToolActionForm, {
        controller: failCtrl,
        descriptor: failDescriptor,
        stylingMode: 'classes',
      })
    );
    assertZeroInlineStylesAndRuleD(formBannerHtml, 'React ToolActionForm error banner');
    assert.ok(formBannerHtml.includes('taac-error-banner'));
    assert.ok(formBannerHtml.includes('data-taac-tone="danger"'));

    // 2. DryRunDiffCard (standard, compact, slots, irreversible)
    const diffHtml = renderToStaticMarkup(
      React.createElement(ReactDryRunDiffCard, {
        descriptor,
        diff: { ...diff!, reversible: false },
        locale: 'ar',
        compact: true,
        stylingMode: 'classes',
      })
    );
    assertZeroInlineStylesAndRuleD(diffHtml, 'React DryRunDiffCard compact');
    assert.ok(diffHtml.includes('taac-diff-card'));
    assert.ok(diffHtml.includes('data-taac-risk="high"'));
    assert.ok(diffHtml.includes('data-taac-reversible="false"'));
    assert.ok(diffHtml.includes('taac-diff-changes'));
    assert.ok(diffHtml.includes('taac-details'));

    const diffSlotHtml = renderToStaticMarkup(
      React.createElement(ReactDryRunDiffCard, {
        descriptor,
        diff,
        stylingMode: 'classes',
        components: reactSlots,
      })
    );
    assertZeroInlineStylesAndRuleD(diffSlotHtml, 'React DryRunDiffCard slots');

    // 3. ExecutionReceiptBar (compact, undone, onDismiss, slots)
    const receiptHtml = renderToStaticMarkup(
      React.createElement(ReactExecutionReceiptBar, {
        descriptor,
        receipt,
        locale: 'ar',
        compact: true,
        undone: true,
        onDismiss: () => {},
        stylingMode: 'classes',
      })
    );
    assertZeroInlineStylesAndRuleD(receiptHtml, 'React ExecutionReceiptBar compact+undone');
    assert.ok(receiptHtml.includes('taac-receipt-bar'));
    assert.ok(receiptHtml.includes('data-taac-undone="true"'));
    assert.ok(receiptHtml.includes('taac-receipt-compact-meta'));
    assert.ok(receiptHtml.includes('taac-receipt-meta'));

    const receiptSlotHtml = renderToStaticMarkup(
      React.createElement(ReactExecutionReceiptBar, {
        descriptor,
        receipt,
        onDismiss: () => {},
        stylingMode: 'classes',
        components: reactSlots,
      })
    );
    assertZeroInlineStylesAndRuleD(receiptSlotHtml, 'React ExecutionReceiptBar slots');

    // 4. ToolOutputView (table, kv, cards, empty, slots)
    const kvDesc: UiOutputDescriptor = {
      kind: 'kv',
      title: 'Summary',
      columns: [
        { key: 'ruleId', label: 'Rule', mono: true },
        { key: 'operatorId', label: 'Op', isPii: true, piiCategory: 'national_id' },
      ],
    };
    const cardsDesc: UiOutputDescriptor = { ...kvDesc, kind: 'cards' };
    for (const [label, desc, payload, slots] of [
      ['table', descriptor.outputDescriptor!, [receipt!.data], undefined],
      ['kv', kvDesc, receipt!.data, undefined],
      ['cards', cardsDesc, [receipt!.data], undefined],
      ['empty', descriptor.outputDescriptor!, [], undefined],
      ['kv-slots', kvDesc, receipt!.data, reactSlots],
      ['cards-slots', cardsDesc, [receipt!.data], reactSlots],
    ] as const) {
      const outHtml = renderToStaticMarkup(
        React.createElement(ReactToolOutputView, {
          descriptor: desc,
          data: payload,
          locale: 'ar',
          stylingMode: 'classes',
          components: slots,
        })
      );
      assertZeroInlineStylesAndRuleD(outHtml, `React ToolOutputView ${label}`);
      assert.ok(outHtml.includes('taac-output-view'));
    }

    // 5. ToolActionFlow (step 3 with receipt + output + reset)
    const flowHtml = renderToStaticMarkup(
      React.createElement(ReactToolActionFlow, {
        controller,
        descriptor,
        locale: 'ar',
        compact: true,
        stylingMode: 'classes',
      })
    );
    assertZeroInlineStylesAndRuleD(flowHtml, 'React ToolActionFlow step 3');
    assert.ok(flowHtml.includes('taac-action-flow'));
    assert.ok(flowHtml.includes('data-taac-step-state="completed"'));
    assert.ok(flowHtml.includes('data-taac-step-state="active"'));

    // Top-level style forwarding works ONLY on root when caller explicitly passes style
    const withTopStyle = renderToStaticMarkup(
      React.createElement(ReactToolActionFlow, {
        controller,
        descriptor,
        stylingMode: 'classes',
        style: { maxWidth: '540px' },
      })
    );
    const styleMatches = withTopStyle.match(/\bstyle="/gi) ?? [];
    assert.equal(styleMatches.length, 1, 'Expected exactly 1 root style attribute when caller passes top-level style');
    assert.ok(withTopStyle.includes('max-width:540px'));

    // Default stylingMode="inline" preserves inline style emission
    const defaultInlineHtml = renderToStaticMarkup(
      React.createElement(ReactExecutionReceiptBar, { descriptor, receipt })
    );
    assert.equal(/\bstyle=/i.test(defaultInlineHtml), true);
  });

  it('renders ALL 5 SolidJS components via pure Node renderToString (isServer=true, 0 DOM globals) with 0 style= attributes in classes mode', () => {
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
        id: 'sec.solidSsr',
        version: '1.0.0',
        summary: 'Apply rule',
        summaryAr: 'تطبيق القاعدة',
        mutates: true,
        policy: { minRole: 'admin', riskLevel: 'critical' },
        input: z.object({
          host: z.string().min(2),
          nationalId: pii(z.string().length(10), { category: 'national_id' }),
          priority: z.number().min(1),
          dateVal: z.coerce.date(),
          level: z.enum(['a', 'b']),
          confirm: z.boolean().default(true),
          file: z.string().optional().meta({ fieldType: 'blob', accept: '.txt' }),
          rows: z.array(z.object({ cidr: z.string().min(3) })).min(1),
          meta: z.object({ reason: z.string().min(1) }),
        }),
        output: z.object({ ruleId: z.string(), opId: z.string() }),
        outputDescriptor: {
          kind: 'table',
          title: 'Rules',
          columns: [
            { key: 'ruleId', label: 'Rule', mono: true },
            { key: 'opId', label: 'Operator', isPii: true, piiCategory: 'national_id' },
          ],
        },
        dryRun: async (input) => ({
          canExecute: true,
          preconditionStateHash: 'pre-solid-ssr-1234',
          summary: 'Update ' + input.host,
          riskLevel: 'critical',
          reversible: false,
          affectedRecords: 3,
          diff: { before: { host: 'old' }, after: { host: input.host } },
        }),
        execute: async (input) => ({ data: { ruleId: 'R-9', opId: input.nationalId } }),
        undo: async () => ({ reverted: true }),
        goldenTests: [{
          name: 'g',
          mockPorts: () => ({}),
          input: { host: 'edge-1', nationalId: '1098765432', priority: 1, dateVal: '2026-12-12', level: 'a', confirm: true, rows: [{ cidr: '10.0.0.0/24' }], meta: { reason: 'ok' } },
          expectOutput: (o) => o.ruleId === 'R-9',
        }],
      });

      const registry = await createRegistry({ tools: [tool] });
      const coreRt = createRuntime({ registry });
      let seq = 0;
      const makeCtx = (extra = {}) => ({
        tenantId: 't1',
        callerId: 'u1',
        callerRole: 'admin',
        idempotencyKey: 'solid-ssr-' + (++seq),
        recipient: 'human',
        ports: {},
        computeStateHash: async () => 'pre-solid-ssr-1234',
        nowIso: () => '2026-12-12T00:00:00.000Z',
        nowMs: () => 1797062400000,
        ...extra,
      });
      const rt = {
        dryRun: (id, inp) => coreRt.dryRun(id, makeCtx(), inp),
        execute: (id, inp, opts) => coreRt.execute(id, makeCtx({
          idempotencyKey: opts?.idempotencyKey ?? ('solid-ssr-exec-' + (++seq)),
          dryRunApprovalToken: opts?.dryRunApprovalToken,
        }), inp, opts),
        undo: (tok) => coreRt.undo(tok, makeCtx()),
      };
      const descriptor = toUiFormDescriptor(tool);
      const ctrl = createToolFormController({
        tool,
        runtime: rt,
        initialValues: {
          host: 'edge-1',
          nationalId: '1098765432',
          priority: 1,
          dateVal: '2026-12-12',
          level: 'a',
          confirm: true,
          file: 'blob:sha256:' + 'b'.repeat(64),
          rows: [{ cidr: '10.0.0.0/24' }],
          meta: { reason: 'ok' },
        },
      });
      await ctrl.dryRun();
      const diff = ctrl.state.dryRunDiff;
      await ctrl.execute();
      const receipt = ctrl.state.executionReceipt;

      const ssrSlots = {
        Card: (p) => {
          assert.equal('style' in p, false, 'Card slot must not get style');
          return jsx('section', { 'data-testid': p.testId, class: p.className, ...(p.dataAttributes ?? {}), children: p.children });
        },
        Input: (p) => {
          assert.equal('style' in p, false, 'Input slot must not get style');
          return jsx('input', { id: p.id, type: p.type, value: p.value, class: p.className, ...(p.dataAttributes ?? {}) });
        },
        Select: (p) => {
          assert.equal('style' in p, false, 'Select slot must not get style');
          return jsx('select', { id: p.id, value: p.value, class: p.className, ...(p.dataAttributes ?? {}) });
        },
        Checkbox: (p) => {
          assert.equal('style' in p, false, 'Checkbox slot must not get style');
          return jsx('input', { id: p.id, type: 'checkbox', checked: p.checked, class: p.className, ...(p.dataAttributes ?? {}) });
        },
        Badge: (p) => {
          assert.equal('style' in p, false, 'Badge slot must not get style');
          return jsx('span', { 'data-testid': p.testId, class: p.className, ...(p.dataAttributes ?? {}), children: p.label });
        },
        Button: (p) => {
          assert.equal('style' in p, false, 'Button slot must not get style');
          return jsx('button', { type: p.type, 'data-testid': p.testId, class: p.className, ...(p.dataAttributes ?? {}), children: p.label });
        },
      };

      const errCtrl = createToolFormController({ tool, runtime: rt, initialValues: { host: 'x', rows: [{ cidr: '1' }], meta: { reason: '' } } });
      await errCtrl.validate();

      const cases = [
        ['form-native', renderToString(() => ToolActionForm({ controller: errCtrl, descriptor, locale: 'ar', dir: 'rtl', stylingMode: 'classes' }))],
        ['form-slots', renderToString(() => ToolActionForm({ controller: errCtrl, descriptor, locale: 'ar', stylingMode: 'classes', components: ssrSlots }))],
        ['diff-compact', renderToString(() => DryRunDiffCard({ descriptor, diff, locale: 'ar', compact: true, stylingMode: 'classes' }))],
        ['diff-slots', renderToString(() => DryRunDiffCard({ descriptor, diff, stylingMode: 'classes', components: ssrSlots }))],
        ['receipt-undone', renderToString(() => ExecutionReceiptBar({ descriptor, receipt, locale: 'ar', compact: true, undone: true, onDismiss: () => {}, stylingMode: 'classes' }))],
        ['receipt-slots', renderToString(() => ExecutionReceiptBar({ descriptor, receipt, onDismiss: () => {}, stylingMode: 'classes', components: ssrSlots }))],
        ['output-table', renderToString(() => ToolOutputView({ descriptor: descriptor.outputDescriptor, data: [receipt.data], locale: 'ar', stylingMode: 'classes' }))],
        ['output-kv', renderToString(() => ToolOutputView({ descriptor: { ...descriptor.outputDescriptor, kind: 'kv' }, data: receipt.data, stylingMode: 'classes', components: ssrSlots }))],
        ['output-cards', renderToString(() => ToolOutputView({ descriptor: { ...descriptor.outputDescriptor, kind: 'cards' }, data: [receipt.data], stylingMode: 'classes', components: ssrSlots }))],
        ['output-empty', renderToString(() => ToolOutputView({ descriptor: descriptor.outputDescriptor, data: [], stylingMode: 'classes' }))],
        ['flow-step3', renderToString(() => ToolActionFlow({ descriptor, controller: ctrl, locale: 'ar', dir: 'rtl', compact: true, stylingMode: 'classes' }))],
      ];

      for (const [label, html] of cases) {
        assert.equal(/\\bstyle=/i.test(html), false, '[' + label + '] Emitted unexpected style= in SSR: ' + html);
        assert.equal(/<kbd\\b/i.test(html), false, '[' + label + '] Forbidden <kbd> tag');
      }
      const formNativeSsr = cases[0][1];
      assert.ok(formNativeSsr.includes('taac-blob-field'));
      assert.ok(formNativeSsr.includes('taac-input-date'));
      assert.ok(formNativeSsr.includes('taac-object-fieldset'));
      assert.ok(formNativeSsr.includes('taac-array-group'));
      assert.ok(formNativeSsr.includes('data-taac-invalid="true"'));

      const withTopStyle = renderToString(() => ToolActionFlow({
        descriptor,
        controller: ctrl,
        stylingMode: 'classes',
        style: { 'max-width': '520px' },
      }));
      const styleCount = (withTopStyle.match(/\\bstyle="/gi) ?? []).length;
      assert.equal(styleCount, 1, 'Expected exactly 1 root style= when top-level style is passed');
      assert.ok(withTopStyle.includes('max-width:520px'));
    `;

    execFileSync(process.execPath, ['--input-type=module', '-e', ssrScript], {
      cwd: PKG_DIR,
      stdio: 'pipe',
      encoding: 'utf8',
    });
  });

  it('mounts ALL 5 React & 5 SolidJS components in Happy-DOM across full interactive 3-step + Undo flow with 0 [style] elements in classes mode', async () => {
    const { tool, descriptor } = buildComprehensiveFixture();

    // --- React Happy-DOM interactive 3-step lifecycle ---
    const { controller: reactCtrl } = await createSampleController(tool);
    reactRoot = createRoot(container);
    await act(async () => {
      reactRoot!.render(
        React.createElement(ReactToolActionFlow, {
          controller: reactCtrl,
          descriptor,
          locale: 'en',
          stylingMode: 'classes',
        })
      );
    });
    assertDomZeroInlineStyles(container, 'React Client Step 1');
    assert.ok(container.querySelector('.taac-action-flow'));
    assert.ok(container.querySelector('.taac-action-form'));
    assert.equal(
      container.querySelector('[data-testid="step-1"]')?.getAttribute('data-taac-step-state'),
      'active'
    );

    // Step 1 -> Step 2
    await act(async () => {
      (container.querySelector('[data-testid="form-submit-btn"]') as HTMLButtonElement).click();
    });
    await waitForReact(() => container.querySelector('[data-testid="dry-run-diff-card"]') !== null);
    assertDomZeroInlineStyles(container, 'React Client Step 2');
    assert.equal(
      container.querySelector('[data-testid="risk-badge"]')?.getAttribute('data-taac-risk'),
      'high'
    );

    // Step 2 -> Step 3
    await act(async () => {
      (container.querySelector('[data-testid="diff-confirm-btn"]') as HTMLButtonElement).click();
    });
    await waitForReact(() => container.querySelector('[data-testid="execution-receipt-bar"]') !== null);
    assertDomZeroInlineStyles(container, 'React Client Step 3');
    assert.ok(container.querySelector('.taac-output-view'));

    // Undo in Step 3
    await act(async () => {
      (container.querySelector('[data-testid="receipt-undo-btn"]') as HTMLButtonElement).click();
    });
    await waitForReact(
      () => container.querySelector('[data-testid="execution-receipt-bar"]')?.getAttribute('data-taac-undone') === 'true'
    );
    assertDomZeroInlineStyles(container, 'React Client Step 3 Undone');

    await act(async () => {
      reactRoot!.unmount();
    });
    reactRoot = null;
    container.innerHTML = '';

    // --- SolidJS Happy-DOM interactive 3-step lifecycle + standalone ExecutionReceiptBar effect ---
    const { controller: solidCtrl } = await createSampleController(tool);
    solidDispose = solidRender(
      () =>
        SolidToolActionFlow({
          controller: solidCtrl,
          descriptor,
          locale: 'ar',
          dir: 'rtl',
          stylingMode: 'classes',
        }),
      container
    );
    await waitForDom(() => container.querySelector('[data-testid="tool-action-form"]') !== null);
    assertDomZeroInlineStyles(container, 'Solid Client Step 1');
    assert.ok(container.querySelector('.taac-action-flow'));
    assert.ok(container.querySelector('.taac-action-form'));

    // Step 1 -> Step 2
    (container.querySelector('[data-testid="form-submit-btn"]') as HTMLButtonElement).click();
    await waitForDom(() => container.querySelector('[data-testid="dry-run-diff-card"]') !== null);
    assertDomZeroInlineStyles(container, 'Solid Client Step 2');
    assert.equal(
      container.querySelector('[data-testid="risk-badge"]')?.getAttribute('data-taac-risk'),
      'high'
    );

    // Step 2 -> Step 3
    (container.querySelector('[data-testid="diff-confirm-btn"]') as HTMLButtonElement).click();
    await waitForDom(() => container.querySelector('[data-testid="execution-receipt-bar"]') !== null);
    assertDomZeroInlineStyles(container, 'Solid Client Step 3');
    assert.ok(container.querySelector('.taac-output-view'));

    // Undo in Step 3: verify Solid createEffect updates data-taac-undone & text WITHOUT touching .style
    (container.querySelector('[data-testid="receipt-undo-btn"]') as HTMLButtonElement).click();
    await waitForDom(
      () => container.querySelector('[data-testid="execution-receipt-bar"]')?.getAttribute('data-taac-undone') === 'true'
    );
    assertDomZeroInlineStyles(container, 'Solid Client Step 3 Undone');
    assert.equal(
      container.querySelector('[data-testid="execution-status-badge"]')?.getAttribute('data-taac-tone'),
      'info'
    );
    assert.equal(
      (container.querySelector('[data-testid="receipt-undo-btn"]') as HTMLButtonElement).disabled,
      true
    );

    solidDispose();
    solidDispose = null;
    container.innerHTML = '';

    // Verify top-level style forwarding on Happy-DOM client root ONLY
    const { controller: topStyleCtrl } = await createSampleController(tool);
    solidDispose = solidRender(
      () =>
        SolidToolActionForm({
          controller: topStyleCtrl,
          descriptor,
          stylingMode: 'classes',
          style: { 'max-width': '480px' },
        }),
      container
    );
    await waitForDom(() => container.querySelector('[data-testid="tool-action-form"]') !== null);
    const styled = container.querySelectorAll('[style]');
    assert.equal(styled.length, 1);
    assert.equal(styled[0], container.querySelector('[data-testid="tool-action-form"]'));
    assert.equal((styled[0] as HTMLElement).style.maxWidth, '480px');

    solidDispose();
    solidDispose = null;
    container.innerHTML = '';

    // Verify Happy-DOM client mount with custom slots in classes mode emits 0 [style] attributes
    const { controller: slotClientCtrl } = await createSampleController(tool);
    const makeDomSlots = (framework: 'react' | 'solid'): TaacComponentSlots<any> => {
      if (framework === 'react') {
        return {
          Card: (p) => {
            assert.equal('style' in p, false);
            return React.createElement('section', { 'data-testid': p.testId, className: p.className, ...(p.dataAttributes ?? {}) }, p.children);
          },
          Input: (p) => {
            assert.equal('style' in p, false);
            return React.createElement('input', { id: p.id, type: p.type, value: p.value, className: p.className, ...(p.dataAttributes ?? {}), onChange: (e: any) => p.onChange(e.target.value) });
          },
          Select: (p) => {
            assert.equal('style' in p, false);
            return React.createElement('select', { id: p.id, value: p.value, className: p.className, ...(p.dataAttributes ?? {}), onChange: (e: any) => p.onChange(e.target.value) }, p.options.map((o) => React.createElement('option', { key: o.value, value: o.value }, o.label)));
          },
          Checkbox: (p) => {
            assert.equal('style' in p, false);
            return React.createElement('input', { id: p.id, type: 'checkbox', checked: p.checked, className: p.className, ...(p.dataAttributes ?? {}), onChange: (e: any) => p.onChange(e.target.checked) });
          },
          Badge: (p) => {
            assert.equal('style' in p, false);
            return React.createElement('span', { 'data-testid': p.testId, className: p.className, ...(p.dataAttributes ?? {}) }, p.label);
          },
          Button: (p) => {
            assert.equal('style' in p, false);
            return React.createElement('button', { type: p.type, 'data-testid': p.testId, className: p.className, ...(p.dataAttributes ?? {}), onClick: p.onClick }, p.label);
          },
        };
      }
      return {
        Card: (p) => {
          assert.equal('style' in p, false);
          const el = win.document.createElement('section') as unknown as HTMLElement;
          if (p.testId) el.setAttribute('data-testid', p.testId);
          if (p.className) el.className = p.className;
          for (const [k, v] of Object.entries(p.dataAttributes ?? {})) {
            if (v !== undefined) el.setAttribute(k, v);
          }
          if (p.children) solidInsert(el, p.children);
          return el;
        },
        Input: (p) => {
          assert.equal('style' in p, false);
          const el = win.document.createElement('input') as unknown as HTMLInputElement;
          el.id = p.id;
          el.type = p.type;
          el.value = p.value;
          if (p.className) el.className = p.className;
          return el;
        },
        Select: (p) => {
          assert.equal('style' in p, false);
          const el = win.document.createElement('select') as unknown as HTMLSelectElement;
          el.id = p.id;
          if (p.className) el.className = p.className;
          return el;
        },
        Checkbox: (p) => {
          assert.equal('style' in p, false);
          const el = win.document.createElement('input') as unknown as HTMLInputElement;
          el.id = p.id;
          el.type = 'checkbox';
          el.checked = p.checked;
          if (p.className) el.className = p.className;
          return el;
        },
        Badge: (p) => {
          assert.equal('style' in p, false);
          const el = win.document.createElement('span') as unknown as HTMLElement;
          if (p.testId) el.setAttribute('data-testid', p.testId);
          if (p.className) el.className = p.className;
          el.textContent = p.label;
          return el;
        },
        Button: (p) => {
          assert.equal('style' in p, false);
          const el = win.document.createElement('button') as unknown as HTMLButtonElement;
          el.type = p.type;
          if (p.testId) el.setAttribute('data-testid', p.testId);
          if (p.className) el.className = p.className;
          el.textContent = p.label;
          return el;
        },
      };
    };

    reactRoot = createRoot(container);
    await act(async () => {
      reactRoot!.render(
        React.createElement(ReactToolActionFlow, {
          controller: slotClientCtrl,
          descriptor,
          stylingMode: 'classes',
          components: makeDomSlots('react'),
        })
      );
    });
    assertDomZeroInlineStyles(container, 'React Client Slots Step 1');
    await act(async () => {
      reactRoot!.unmount();
    });
    reactRoot = null;
    container.innerHTML = '';

    solidDispose = solidRender(
      () =>
        SolidToolActionFlow({
          controller: slotClientCtrl,
          descriptor,
          stylingMode: 'classes',
          components: makeDomSlots('solid'),
        }),
      container
    );
    await waitForDom(() => container.querySelector('[data-testid="tool-action-form"]') !== null);
    assertDomZeroInlineStyles(container, 'Solid Client Slots Step 1');
  });
});
