/**
 * J-Tech Tools-as-a-Core (J-TaaC) — ZATCA Invoice Slice
 * Surface 3: 70/20/10 Human Auto-UI Test Suite
 *
 * Enforces UI Surface Guardrails:
 * 1. Visual Token Contract: 70/20/10 palette, typography tokens, 0 external CDN calls (0.0 B WAN egress).
 * 2. Zero Keyboard Shortcuts: 0 <kbd> tags, 0 shortcut badges, 0 keydown event listeners.
 * 3. Single Focus: Exactly 1 primary CTA per form, 0 Undo buttons on read-only tools.
 * 4. Outcome-First UI Copy: Zero forbidden technical jargon (Zod, AST, Tarjan, Myers diff, QVAC, SIMD, DDL).
 * 5. English Latin Brand Naming: J-Tech, J-Agent, J-Star, J-TaaC across all languages.
 * 6. Headless Form Engine: createToolFormController lifecycle (validate, dry-run, execute, undo, reset).
 * 7. Saudi PDPL Article 29 Human Masking: Client-side deterministic privacy masking for display.
 *
 * Low-noise CPU (--test-concurrency=2), RAM-only Happy-DOM, zero fixed ports.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { GlobalWindow, Window } from 'happy-dom';
import { PiiSessionVault } from '@j-tech-sa/taac';
import {
  NEUTRAL_THEME,
  DEFAULT_TAAC_THEME,
  DEFAULT_TAAC_CSS_VARS,
  JTECH_THEME,
  JTECH_CSS_VARS,
  toUiFormDescriptor,
  createToolFormController,
  computeDryRunFieldChanges,
  maskSaudiNationalId,
  maskSaudiIban,
  maskPhone,
  maskEmail,
} from '@j-tech-sa/taac-ui';
import {
  generateDashboardHtml,
  createZatcaUiApp,
  mountUiRoutes,
} from '../src/server/ui.ts';
import {
  createMockPorts,
  createZatcaRuntime,
  startZatcaUnifiedServer,
  ZATCA_DOMAIN_TOOLS,
  customerRegisterTool,
  customerLookupTool,
  invoiceIssueTool,
  invoiceDiscountTool,
  ledgerAuditTool,
} from '../src/index.ts';

// Global DOM setup in RAM
const win = new GlobalWindow({ url: 'http://localhost:3000' });
let obj: any = win;
while (obj && obj !== Object.prototype) {
  for (const prop of Object.getOwnPropertyNames(obj)) {
    if (!(prop in globalThis)) {
      try {
        const desc = Object.getOwnPropertyDescriptor(obj, prop);
        if (desc) Object.defineProperty(globalThis, prop, desc);
      } catch {}
    }
  }
  obj = Object.getPrototypeOf(obj);
}
(globalThis as any).window = win;
(globalThis as any).document = win.document;
(globalThis as any).Element = win.Element;

describe('ZATCA Invoice Slice — 70/20/10 Human Auto-UI Surface', () => {
  it('1. verifies Visual Token Contract: brand-neutral default, opt-in JTECH_THEME & 0 CDN calls', async () => {
    const runtime = await createZatcaRuntime();
    const defaultHtml = generateDashboardHtml(runtime);
    const jtechHtml = generateDashboardHtml(runtime, { theme: JTECH_THEME, dir: 'rtl' });

    // 1.1 Default dashboard HTML uses NEUTRAL_THEME + --jt-*/--jd-* inheritance with 0 Void Dark or Quantum Cyan
    assert.strictEqual(DEFAULT_TAAC_THEME, NEUTRAL_THEME);
    assert.strictEqual(NEUTRAL_THEME.colors.neutralVoidDark, '#F8FAFC');
    assert.strictEqual(NEUTRAL_THEME.colors.slateSurface, '#FFFFFF');
    assert.strictEqual(NEUTRAL_THEME.colors.signalCyan, '#2563EB');
    assert.ok(defaultHtml.includes('<html lang="en" dir="ltr">'));
    assert.ok(defaultHtml.includes('--taac-bg: var(--jt-bg, var(--jd-bg, #F8FAFC))'));
    assert.ok(defaultHtml.includes('--taac-surface: var(--jt-surface, var(--jd-surface, #FFFFFF))'));
    assert.ok(defaultHtml.includes('--taac-accent: var(--jt-brand, var(--jd-accent, #2563EB))'));
    assert.ok(defaultHtml.includes('--taac-font-ui: var(--jt-font-sans, var(--jd-font-sans,'));
    assert.ok(defaultHtml.includes('--taac-font-mono: var(--jt-font-mono, var(--jd-font-mono,'));
    assert.strictEqual(defaultHtml.includes('#05070D'), false);
    assert.strictEqual(defaultHtml.includes('#09C4FD'), false);
    assert.strictEqual(defaultHtml.includes('rgba(9, 196, 253'), false);
    assert.ok(DEFAULT_TAAC_CSS_VARS.includes('--taac-bg: var(--jt-bg, var(--jd-bg, #F8FAFC))'));

    // 1.2 Opt-in JTECH_THEME + JTECH_CSS_VARS match Carbon Black J-Tech UI Foundation & RTL support
    assert.strictEqual(JTECH_THEME.colors.neutralVoidDark, '#000000');
    assert.strictEqual(JTECH_THEME.colors.neutralDeepVoid, '#111111');
    assert.strictEqual(JTECH_THEME.colors.slateSurface, '#0A0A0A');
    assert.strictEqual(JTECH_THEME.colors.slateBorder, '#737373');
    assert.strictEqual(JTECH_THEME.colors.slateBorderHover, '#8A8A8A');
    assert.strictEqual(JTECH_THEME.colors.slateTextMuted, '#9A9A9A');
    assert.strictEqual(JTECH_THEME.colors.slateTextSecondary, '#9A9A9A');
    assert.strictEqual(JTECH_THEME.colors.slateTextPrimary, '#EDEDED');
    assert.strictEqual(JTECH_THEME.colors.signalCyan, '#09C4FD');
    assert.strictEqual(JTECH_THEME.colors.signalBlue, '#09C4FD');
    assert.strictEqual(JTECH_THEME.colors.statusSuccess, '#30A46C');
    assert.strictEqual(JTECH_THEME.colors.statusWarning, '#F5A623');
    assert.strictEqual(JTECH_THEME.colors.statusError, '#E5484D');
    assert.strictEqual(JTECH_THEME.colors.statusInfo, '#09C4FD');

    assert.ok(jtechHtml.includes('<html lang="ar" dir="rtl">'));
    assert.ok(jtechHtml.includes('--taac-bg: var(--jt-bg, var(--jd-bg, #000000))'));
    assert.ok(jtechHtml.includes('--taac-bg-subtle: var(--jt-surface-2, var(--jd-bg-subtle, #111111))'));
    assert.ok(jtechHtml.includes('--taac-surface: var(--jt-surface, var(--jd-surface, #0A0A0A))'));
    assert.ok(jtechHtml.includes('--taac-border: var(--jt-border, var(--jd-border, #737373))'));
    assert.ok(jtechHtml.includes('--taac-accent: var(--jt-brand, var(--jd-accent, #09C4FD))'));
    assert.ok(jtechHtml.includes('--taac-cta-bg: var(--jt-cta-bg, var(--jd-cta-bg, #FAFAFA))'));
    assert.ok(jtechHtml.includes('--taac-cta-ink: var(--jt-cta-ink, var(--jd-cta-ink, #000000))'));
    assert.ok(jtechHtml.includes('--taac-accent-fg: var(--jd-accent-fg, #000000)'));
    assert.ok(jtechHtml.includes('--taac-target-min: var(--jt-ctl-h, var(--jd-target-min, 44px))'));
    assert.ok(jtechHtml.includes('--taac-surface-card: var(--jt-surface, var(--jd-surface-elevated, #111111))'));
    assert.ok(jtechHtml.includes('--taac-backdrop-filter: var(--jd-backdrop, none)'));
    assert.ok(jtechHtml.includes("'Inter'"));
    assert.ok(jtechHtml.includes("'Alexandria'"));
    assert.strictEqual(jtechHtml.includes('Noto Sans Arabic'), false);
    assert.strictEqual(jtechHtml.includes('DM Sans'), false);
    assert.ok(jtechHtml.includes('JetBrains Mono'));
    assert.ok(jtechHtml.includes('[dir="rtl"] .taac-brand-badge'));
    assert.ok(jtechHtml.includes('unicode-bidi: isolate'));
    assert.ok(jtechHtml.includes(':focus-visible'));
    assert.strictEqual(jtechHtml.includes('outline: none'), false);
    assert.ok(jtechHtml.includes('overflow-x: hidden'));
    assert.ok(jtechHtml.includes('margin-inline-start: 2px'));
    assert.strictEqual(jtechHtml.includes('border-inline-start: 4px solid'), false);
    assert.ok(jtechHtml.includes('.taac-dot'));
    assert.ok(jtechHtml.includes('[hidden]'));
    assert.strictEqual(defaultHtml.includes('style="display: none;"'), false);
    assert.ok(jtechHtml.includes('minmax(min(100%, 260px), 1fr)'));
    assert.strictEqual(jtechHtml.includes('rgba(16, 185, 129'), false);
    assert.strictEqual(jtechHtml.includes('rgba(245, 158, 11'), false);
    assert.strictEqual(jtechHtml.includes('rgba(239, 68, 68'), false);
    assert.ok(jtechHtml.includes('color-mix(in srgb, var(--taac-status-success)'));
    assert.ok(jtechHtml.includes('data-pii="true"'));
    assert.ok(JTECH_CSS_VARS.includes('--taac-bg-void-dark: #000000'));
    assert.ok(JTECH_CSS_VARS.includes('--jt-cta-ink: #000000'));

    // 1.3 Absolute Zero External CDN Calls (0.0 B WAN egress)
    const cdnRegex = /https?:\/\/(fonts\.googleapis\.com|cdn\.|cdnjs\.|unpkg\.com|ajax\.googleapis\.com)/i;
    assert.strictEqual(
      cdnRegex.test(defaultHtml),
      false,
      'Default dashboard HTML must contain 0 external CDN links (0.0 B WAN egress)'
    );
    assert.strictEqual(
      cdnRegex.test(jtechHtml),
      false,
      'JTECH dashboard HTML must contain 0 external CDN links (0.0 B WAN egress)'
    );
  });

  it('2. verifies Zero Keyboard Shortcuts: 0 <kbd>, 0 shortcut badges, 0 keydown listeners', async () => {
    const runtime = await createZatcaRuntime();
    const html = generateDashboardHtml(runtime);

    win.document.body.innerHTML = html;

    // 2.1 Zero <kbd> elements in rendered DOM
    const kbdTags = win.document.querySelectorAll('kbd');
    assert.strictEqual(kbdTags.length, 0, 'Zero <kbd> tags permitted in UI');

    // 2.2 Zero shortcut badges or text hints in HTML
    const shortcutPattern = /(⌘|Ctrl\s*\+|Alt\s*\+|Shift\s*\+|⌘K|Ctrl\s*K|\? for shortcuts)/i;
    assert.strictEqual(
      shortcutPattern.test(html),
      false,
      'No keyboard shortcut badges or hints permitted'
    );

    // 2.3 Zero global keydown / keyup / keypress listeners in client script
    let keyListenerCount = 0;
    const origAddEvent = win.addEventListener.bind(win);
    win.addEventListener = (type: string, listener: any, options: any) => {
      if (type === 'keydown' || type === 'keyup' || type === 'keypress') {
        keyListenerCount++;
      }
      return origAddEvent(type, listener, options);
    };

    try {
      // Execute inline script or verify controller
      const ctrl = createToolFormController({
        tool: customerRegisterTool as any,
        runtime: {
          dryRun: async () => ({
            canExecute: true,
            preconditionStateHash: 'test-hash',
            diff: { before: null, after: {} },
          }),
          execute: async () => ({
            tenantId: 'tenant-test',
            callerId: 'user-test',
            toolId: 'customer.register',
            idempotencyKey: 'idemp-test',
            inputHash: 'in-hash',
            outputHash: 'out-hash',
            executedAtUnixMs: Date.now(),
            data: {},
            piiScrubbed: true,
            plane: 'plane-2',
          }),
          undo: async () => {},
        },
      });
      assert.ok(ctrl);
      assert.strictEqual(keyListenerCount, 0, 'Zero keyboard listeners allowed');
    } finally {
      win.addEventListener = origAddEvent;
    }
  });

  it('3. verifies Single Focus: exactly 1 primary CTA per form and 0 undo on read-only tools', async () => {
    const runtime = await createZatcaRuntime();
    const html = generateDashboardHtml(runtime);

    win.document.body.innerHTML = html;

    // 3.1 Every form contains exactly 1 primary submit CTA
    const tools = [
      { id: 'customer.register', expectedCta: 'Preview & Register Customer' },
      { id: 'customer.lookup', expectedCta: 'Find Customer Record' },
      { id: 'invoice.issueZatca', expectedCta: 'Preview & Issue Tax Invoice' },
      { id: 'invoice.applyDiscount', expectedCta: 'Preview & Apply Discount' },
      { id: 'ledger.exportAuditSummary', expectedCta: 'Generate Audit Summary' },
    ];

    for (const tool of tools) {
      const form = win.document.querySelector(`#form-${tool.id.replace(/\./g, '\\.')}`);
      assert.ok(form, `Form for ${tool.id} must exist in DOM`);

      const submitBtns = form.querySelectorAll('button[type="submit"]');
      assert.strictEqual(
        submitBtns.length,
        1,
        `Form ${tool.id} must have exactly 1 primary submit button`
      );
      assert.strictEqual(submitBtns[0]?.textContent?.trim(), tool.expectedCta);
    }

    // 3.2 Read-only tools have 0 undo buttons in their receipt feedback cards
    const readOnlyTools = ['customer.lookup', 'ledger.exportAuditSummary'];
    for (const toolId of readOnlyTools) {
      const pane = win.document.querySelector(`#pane-${toolId.replace(/\./g, '\\.')}`);
      assert.ok(pane, `Pane for ${toolId} must exist`);

      const undoBtn = pane.querySelector(`button[id="btn-undo-${toolId}"]`);
      assert.strictEqual(
        undoBtn === null,
        true,
        `Read-only tool ${toolId} must have ZERO undo buttons`
      );
    }

    // 3.3 Mutating tools provide both diff preview and undo actions
    const mutatingTools = ['customer.register', 'invoice.issueZatca', 'invoice.applyDiscount'];
    for (const toolId of mutatingTools) {
      const pane = win.document.querySelector(`#pane-${toolId.replace(/\./g, '\\.')}`);
      assert.ok(pane, `Pane for ${toolId} must exist`);

      const undoBtn = pane.querySelector(`button[id="btn-undo-${toolId}"]`);
      assert.ok(undoBtn, `Mutating tool ${toolId} must have an undo button in receipt card`);

      const confirmBtn = pane.querySelector(`button[id="btn-confirm-${toolId}"]`);
      assert.ok(confirmBtn, `Mutating tool ${toolId} must have a confirm button in preview card`);
    }
  });

  it('4. verifies Outcome-First UI Copy & clean layout termination in rendered DOM', async () => {
    const runtime = await createZatcaRuntime();
    const html = generateDashboardHtml(runtime);
    const localWin = new GlobalWindow({ url: 'http://127.0.0.1:0/ui' });
    localWin.document.write(html);
    localWin.document.close();

    // Extract visible rendered copy (excluding <script> and <style> elements)
    const clone = localWin.document.body.cloneNode(true) as any;
    for (const el of clone.querySelectorAll('script, style')) {
      el.remove();
    }
    const visibleText: string = clone.textContent ?? '';

    // Supreme Anti-Jargon Mandate: zero technical plumbing terms in user-facing UI copy
    const forbiddenJargon = [
      /\bAST\b/i,
      /\bDAG\b/i,
      /\bDDL\b/i,
      /\bSIMD\b/i,
      /\bJCS\b/i,
      /\bHMAC-SHA256\b/i,
      /\bHMAC\b/i,
      /Cryptographic\s+Digest/i,
      /Precondition\s+Hash/i,
      /JSON\s+Schema/i,
      /\bIdempotency\b/i,
      /\bIdempKey\b/i,
      /\bDry\s+Run\b/i,
      /Reversible\s+Mutation/i,
      /\[mut\]/i,
      /\bZod\b/i,
      /\bTarjan\b/i,
      /Myers\s+diff/i,
      /\bQVAC\b/i,
      /\bNDJSON\b/i,
      /\bCvRDT\b/i,
      /RFC\s*8785/i,
      /\bTOCTOU\b/i,
    ];
    for (const pattern of forbiddenJargon) {
      assert.strictEqual(
        pattern.test(visibleText),
        false,
        `Forbidden technical jargon matched ${pattern} in rendered UI text`
      );
    }

    // Positive outcome-first copy verification in rendered DOM
    assert.ok(visibleText.includes('Reversible Action'));
    assert.ok(visibleText.includes('Read-Only'));
    assert.ok(visibleText.includes('Review Proposed Changes'));
    assert.ok(visibleText.includes('Preview Verified'));
    assert.ok(visibleText.includes('Confirm & Apply'));
    assert.ok(visibleText.includes('Verified Receipt'));
    assert.ok(visibleText.includes('Undo Action'));

    // Single focus: Clean layout termination after <main> (zero <footer>, zero sticky/fixed banners)
    assert.strictEqual(localWin.document.querySelectorAll('footer').length, 0);
    const shell = localWin.document.querySelector('.taac-app-container');
    assert.ok(shell);
    assert.strictEqual(shell.lastElementChild?.tagName.toLowerCase(), 'main');
    const styleText = Array.from(localWin.document.querySelectorAll('style'))
      .map((s: any) => s.textContent ?? '')
      .join('\n');
    assert.strictEqual(/position\s*:\s*(sticky|fixed)/i.test(styleText), false);
    assert.strictEqual(/(#8b5cf6|#a855f7|purple|violet)/i.test(styleText), false);

    // Zero shortcuts: Zero [accesskey], [aria-keyshortcuts], or roving [tabindex="-1"]
    assert.strictEqual(localWin.document.querySelectorAll('[accesskey], [aria-keyshortcuts]').length, 0);
    assert.strictEqual(localWin.document.querySelectorAll('[tabindex="-1"]').length, 0);

    // Brand naming: Brand names written strictly in English Latin letters & 0 external resource elements
    assert.ok(visibleText.includes('J-Tech'));
    assert.ok(visibleText.includes('J-TaaC'));
    assert.strictEqual(
      localWin.document.querySelectorAll('link[href^="http"], script[src^="http"], img[src^="http"]').length,
      0
    );

    await localWin.happyDOM.close();
  });

  it('5. validates toUiFormDescriptor for all 5 domain tools', () => {
    // 5.1 customer.register descriptor
    const regDesc = toUiFormDescriptor(customerRegisterTool as any);
    assert.strictEqual(regDesc.toolId, 'customer.register');
    assert.strictEqual(regDesc.mutates, true);
    assert.strictEqual(regDesc.minRole, 'team');
    assert.strictEqual(regDesc.riskLevel, 'medium');
    const regFieldNames = regDesc.fields.map((f) => f.name);
    assert.ok(regFieldNames.includes('name'));
    assert.ok(regFieldNames.includes('nationalId'));
    assert.ok(regFieldNames.includes('iban'));
    assert.ok(regFieldNames.includes('phone'));
    assert.ok(regFieldNames.includes('email'));
    const natIdField = regDesc.fields.find((f) => f.name === 'nationalId');
    assert.strictEqual(natIdField?.required, true);
    assert.strictEqual(natIdField?.isPii, true);
    assert.strictEqual(natIdField?.piiCategory, 'national_id');

    // 5.2 customer.lookup descriptor
    const lookupDesc = toUiFormDescriptor(customerLookupTool as any);
    assert.strictEqual(lookupDesc.toolId, 'customer.lookup');
    assert.strictEqual(lookupDesc.mutates, false);
    assert.strictEqual(lookupDesc.minRole, 'auditor');
    const lookupFieldNames = lookupDesc.fields.map((f) => f.name);
    assert.ok(lookupFieldNames.includes('id'));
    assert.ok(lookupFieldNames.includes('nationalId'));

    // 5.3 invoice.issueZatca descriptor
    const issueDesc = toUiFormDescriptor(invoiceIssueTool as any);
    assert.strictEqual(issueDesc.toolId, 'invoice.issueZatca');
    assert.strictEqual(issueDesc.mutates, true);
    assert.strictEqual(issueDesc.riskLevel, 'medium');
    const issueFields = issueDesc.fields.map((f) => f.name);
    assert.ok(issueFields.includes('sellerName'));
    assert.ok(issueFields.includes('vatNumber'));
    assert.ok(issueFields.includes('customerId'));
    assert.ok(issueFields.includes('subtotalHalalas'));
    const subtotalField = issueDesc.fields.find((f) => f.name === 'subtotalHalalas');
    assert.strictEqual(subtotalField?.type, 'number');
    assert.strictEqual(subtotalField?.required, true);

    // 5.4 invoice.applyDiscount descriptor
    const discDesc = toUiFormDescriptor(invoiceDiscountTool as any);
    assert.strictEqual(discDesc.toolId, 'invoice.applyDiscount');
    assert.strictEqual(discDesc.mutates, true);
    assert.strictEqual(discDesc.riskLevel, 'medium');
    const discFields = discDesc.fields.map((f) => f.name);
    assert.ok(discFields.includes('invoiceId'));
    assert.ok(discFields.includes('discountHalalas'));
    assert.ok(discFields.includes('reason'));

    // 5.5 ledger.exportAuditSummary descriptor
    const auditDesc = toUiFormDescriptor(ledgerAuditTool as any);
    assert.strictEqual(auditDesc.toolId, 'ledger.exportAuditSummary');
    assert.strictEqual(auditDesc.mutates, false);
    assert.strictEqual(auditDesc.minRole, 'auditor');
  });

  it('6. executes complete headless ToolFormController lifecycle (validate -> dryRun -> execute -> undo -> reset)', async () => {
    let balanceState = 'ACTIVE';

    const mockRuntime = {
      dryRun: async (toolId: string, input: any) => ({
        canExecute: true,
        dryRunApprovalToken: 'approval-tok-123',
        preconditionStateHash: 'hash-pre-001',
        riskLevel: 'low' as const,
        summary: 'Register customer preview',
        diff: {
          before: null,
          after: { ...input, status: 'ACTIVE' },
        },
      }),
      execute: async (toolId: string, input: any) => {
        balanceState = 'ACTIVE';
        return {
          tenantId: 'tenant-sa-01',
          callerId: 'user-001',
          toolId,
          idempotencyKey: 'idemp-001',
          inputHash: 'in-hash',
          outputHash: 'out-hash',
          data: { customerId: 'cust-head-01', status: 'ACTIVE' },
          undoToken: 'undo-tok-head-01',
          executedAtUnixMs: Date.now(),
        };
      },
      undo: async (_undoToken: string) => {
        balanceState = 'DELETED';
      },
    };

    const ctrl = createToolFormController({
      tool: customerRegisterTool as any,
      runtime: mockRuntime as any,
      initialValues: {
        name: 'Customer Alpha',
        nationalId: '1077777777',
        iban: 'SA0380000000608010167519',
        phone: '0507777777',
        email: 'customer.alpha@example.sa',
      },
    });

    // 6.1 Initial state is idle
    assert.strictEqual(ctrl.state.status as string, 'idle');
    assert.strictEqual(ctrl.state.dryRunDiff as unknown, null);
    assert.strictEqual(ctrl.state.executionReceipt as unknown, null);

    // 6.2 ADV-01 client-side validation check
    ctrl.setFieldValue('nationalId', 'invalid-id'); // Invalid 10-digit Saudi national ID
    const invalidReceipt = await ctrl.execute();
    assert.strictEqual(invalidReceipt, null, 'Unvalidated execute() must fail closed');
    assert.strictEqual(ctrl.state.status as string, 'error');

    // Restore valid national ID
    ctrl.setFieldValue('nationalId', '1077777777');

    // 6.3 dryRun preview
    const dryRunResult = await ctrl.dryRun();
    assert.ok(dryRunResult);
    assert.strictEqual(ctrl.state.status as string, 'preview');
    assert.strictEqual(ctrl.state.dryRunDiff?.dryRunApprovalToken, 'approval-tok-123');

    // 6.4 execute
    const execReceipt = await ctrl.execute();
    assert.ok(execReceipt);
    assert.strictEqual(ctrl.state.status as string, 'executed');
    assert.strictEqual(ctrl.state.executionReceipt?.undoToken, 'undo-tok-head-01');
    assert.strictEqual(balanceState, 'ACTIVE');

    // 6.5 undo
    await ctrl.undo();
    assert.strictEqual(ctrl.state.status as string, 'undone');
    assert.strictEqual(balanceState, 'DELETED');

    // 6.6 reset
    ctrl.reset();
    assert.strictEqual(ctrl.state.status as string, 'idle');
    assert.strictEqual(ctrl.state.dryRunDiff as unknown, null);
    assert.strictEqual(ctrl.state.executionReceipt as unknown, null);
  });

  it('7. verifies Saudi PDPL Article 29 Human UI Masking Utilities', () => {
    // 7.1 National ID & Iqama: 10 digits starting with 1 or 2 -> 1******890 / 2******890
    assert.strictEqual(maskSaudiNationalId('1022334455'), '1******455');
    assert.strictEqual(maskSaudiNationalId('2033445566'), '2******566');

    // 7.2 Saudi IBAN: 24 alphanumeric characters starting with SA -> SA******************1234
    assert.strictEqual(
      maskSaudiIban('SA0380000000608010167519'),
      'SA******************7519'
    );

    // 7.3 Saudi mobile phone: 05... or +9665... -> 05****-1234 / +966-5****-1234
    assert.strictEqual(maskPhone('0502233445'), '05****-3445');
    assert.strictEqual(maskPhone('+966502233445'), '+966-5****-3445');

    // 7.4 Email address: username masked -> u***@domain.com
    assert.strictEqual(maskEmail('user@example.sa'), 'u***@example.sa');
    assert.strictEqual(maskEmail('ceo@company.com'), 'c***@company.com');
  });

  it('8. verifies Hono UI App mount routes and response headers', async () => {
    const runtime = await createZatcaRuntime();
    const app = createZatcaUiApp(runtime, { basePath: '/ui' });

    // 8.1 GET / returns 200 HTML
    const resHome = await app.request('/');
    assert.strictEqual(resHome.status, 200);
    assert.ok(resHome.headers.get('content-type')?.includes('text/html'));
    const textHome = await resHome.text();
    assert.ok(textHome.includes('<!DOCTYPE html>'));
    assert.ok(textHome.includes('J-Tech'));

    // 8.2 GET /ui returns 200 HTML
    const resUi = await app.request('/ui');
    assert.strictEqual(resUi.status, 200);

    // 8.3 GET /dashboard returns 200 HTML
    const resDash = await app.request('/dashboard');
    assert.strictEqual(resDash.status, 200);
  });

  it('9. executes end-to-end Happy-DOM browser workflow against live hardened unified server (preview -> confirm -> undo & read-only query)', async () => {
    const unified = await startZatcaUnifiedServer({
      port: 0,
      host: '127.0.0.1',
      dbPath: ':memory:',
      defaultTenantId: 'tenant-sa-01',
      defaultCallerRole: 'team',
      systemSecret: crypto.randomBytes(32).toString('hex'),
      // allowUnverifiedClaimsForDev intentionally omitted (false) — proves UI sends 0 spoofed headers!
    });

    const browserWin = new Window({
      url: `${unified.url}/ui`,
      settings: {
        enableJavaScriptEvaluation: true,
        suppressInsecureJavaScriptEnvironmentWarning: true,
      },
    });
    const keyListeners: string[] = [];
    const origWinAdd = browserWin.addEventListener.bind(browserWin);
    const origDocAdd = browserWin.document.addEventListener.bind(browserWin.document);
    const origElemAdd = browserWin.Element.prototype.addEventListener;

    browserWin.addEventListener = function (type: string, listener: any, opts?: any) {
      if (type === 'keydown' || type === 'keyup' || type === 'keypress') keyListeners.push(`window:${type}`);
      return origWinAdd(type, listener, opts);
    };
    browserWin.document.addEventListener = function (type: string, listener: any, opts?: any) {
      if (type === 'keydown' || type === 'keyup' || type === 'keypress') keyListeners.push(`document:${type}`);
      return origDocAdd(type, listener, opts);
    };
    browserWin.Element.prototype.addEventListener = function (type: string, listener: any, opts?: any) {
      if (type === 'keydown' || type === 'keyup' || type === 'keypress') keyListeners.push(`element:${type}`);
      return origElemAdd.call(this, type, listener, opts);
    };

    // Route relative fetch('/taac/...') calls inside Happy-DOM to the live ephemeral server
    (browserWin as any).fetch = (input: string | URL | Request, init?: RequestInit) => {
      const target = typeof input === 'string' && input.startsWith('/') ? `${unified.url}${input}` : input;
      return fetch(target as any, init);
    };

    try {
      const uiRes = await fetch(unified.uiUrl);
      assert.strictEqual(uiRes.status, 200);
      const html = await uiRes.text();

      browserWin.document.write(html);
      browserWin.document.close();

      // Inline dashboard script registered 0 keyboard listeners
      assert.deepStrictEqual(keyListeners, []);

      // Dispatch Cmd+K / Escape keyboard events — must be completely inert
      browserWin.document.dispatchEvent(
        new browserWin.KeyboardEvent('keydown', { key: 'k', metaKey: true, ctrlKey: true, bubbles: true })
      );
      browserWin.document.dispatchEvent(
        new browserWin.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
      );
      assert.strictEqual(
        browserWin.document.querySelectorAll('.taac-tab-pane.taac-tab-pane-active').length,
        1
      );

      // Populate customer.register form inputs and submit -> Preview card opens
      const regForm = browserWin.document.getElementById('form-customer.register') as any;
      assert.ok(regForm, 'Missing form #form-customer.register');
      const setVal = (name: string, val: string) => {
        const inputEl = regForm.querySelector(`[name="${name}"]`) as any;
        assert.ok(inputEl, `Missing input [name="${name}"]`);
        inputEl.value = val;
      };
      setVal('name', 'Customer Beta');
      setVal('nationalId', '1088776655');
      setVal('iban', 'SA0380000000608010167519');
      setVal('phone', '0508877665');
      setVal('email', 'customer.beta@example.sa');

      regForm.dispatchEvent(new browserWin.Event('submit', { bubbles: true, cancelable: true }));

      // Wait for async fetch('/taac/tools/customer.register/dry-run') to resolve
      for (let i = 0; i < 40; i++) {
        const previewCard = browserWin.document.getElementById('diff-customer.register') as any;
        if (previewCard && !previewCard.hasAttribute('hidden')) break;
        await new Promise((r) => setTimeout(r, 15));
      }

      const previewCard = browserWin.document.getElementById('diff-customer.register') as any;
      const errText = browserWin.document.getElementById('error-content-customer.register')?.textContent;
      assert.strictEqual(
        previewCard.hasAttribute('hidden'),
        false,
        `Preview card must open after dry-run (error: ${errText ?? 'none'})`
      );

      // Click Back to Edit -> Preview card closes while typed inputs remain intact!
      const cancelBtn = browserWin.document.getElementById('btn-cancel-customer.register') as any;
      assert.strictEqual(cancelBtn !== null, true);
      assert.strictEqual(cancelBtn.textContent?.trim(), 'Back to Edit');
      cancelBtn.click();
      assert.strictEqual(previewCard.hasAttribute('hidden'), true);
      assert.strictEqual(
        (regForm.querySelector('[name="name"]') as any)?.value,
        'Customer Beta'
      );

      // Re-submit preview so operator can confirm with preserved values
      regForm.dispatchEvent(new browserWin.Event('submit', { bubbles: true, cancelable: true }));
      for (let i = 0; i < 40; i++) {
        if (!previewCard?.hasAttribute('hidden')) break;
        await new Promise((r) => setTimeout(r, 15));
      }
      assert.strictEqual(previewCard.hasAttribute('hidden'), false);

      // Click Confirm & Apply -> Receipt card opens
      const confirmBtn = browserWin.document.getElementById('btn-confirm-customer.register') as any;
      assert.strictEqual(confirmBtn.textContent?.trim(), 'Confirm & Apply');
      confirmBtn.click();

      for (let i = 0; i < 40; i++) {
        const receiptCard = browserWin.document.getElementById('receipt-customer.register') as any;
        if (receiptCard && !receiptCard.hasAttribute('hidden')) break;
        await new Promise((r) => setTimeout(r, 15));
      }

      const receiptCard = browserWin.document.getElementById('receipt-customer.register') as any;
      assert.strictEqual(receiptCard.hasAttribute('hidden'), false, 'Receipt card must open after execute');

      // Click Undo Action -> Customer reversed cleanly
      const undoBtn = browserWin.document.getElementById('btn-undo-customer.register') as any;
      assert.strictEqual(undoBtn.textContent?.trim(), 'Undo Action');
      undoBtn.click();

      for (let i = 0; i < 40; i++) {
        if (undoBtn.hasAttribute('hidden')) break;
        await new Promise((r) => setTimeout(r, 15));
      }
      assert.strictEqual(undoBtn.hasAttribute('hidden'), true, 'Undo button hides after successful reversal');
      assert.strictEqual(
        browserWin.document.getElementById('receipt-status-customer.register')?.textContent?.trim(),
        'Action Reverted'
      );

      // Switch to read-only ledger.exportAuditSummary tab and submit -> hits /execute directly!
      const auditTab = browserWin.document.querySelector(
        '.taac-tab-btn[data-tab="pane-ledger.exportAuditSummary"]'
      ) as any;
      assert.ok(auditTab);
      auditTab.click();
      assert.strictEqual(auditTab.classList.contains('taac-tab-btn-active'), true);
      assert.strictEqual(
        browserWin.document.querySelectorAll('.taac-tab-pane.taac-tab-pane-active').length,
        1
      );

      const auditForm = browserWin.document.getElementById('form-ledger.exportAuditSummary') as any;
      auditForm.dispatchEvent(new browserWin.Event('submit', { bubbles: true, cancelable: true }));

      for (let i = 0; i < 40; i++) {
        const auditReceipt = browserWin.document.getElementById('receipt-ledger.exportAuditSummary') as any;
        if (auditReceipt && !auditReceipt.hasAttribute('hidden')) break;
        await new Promise((r) => setTimeout(r, 15));
      }
      const auditReceipt = browserWin.document.getElementById('receipt-ledger.exportAuditSummary') as any;
      assert.strictEqual(auditReceipt.hasAttribute('hidden'), false, 'Read-only receipt must open');
    } finally {
      browserWin.Element.prototype.addEventListener = origElemAdd;
      await browserWin.happyDOM.close();
      await unified.close();
    }
  });

  it('10. verifies affectedRecords, field-level diff inspection, non-destructive returnToEdit(), and PDPL-scrubbed rejectPreview() on ZATCA slice', async () => {
    const ports = createMockPorts();
    const piiVault = new PiiSessionVault({ sessionSecret: 'zatca-ui-review-secret-32bytes!!' });
    const runtime = await createZatcaRuntime({ ports, piiVault });

    const ctx = {
      tenantId: 'tenant-ksa-zatca',
      callerId: 'finance-reviewer-01',
      callerRole: 'team' as const,
      idempotencyKey: 'idemp-zatca-review-01',
      ports,
      computeStateHash: async (v: unknown) => `sha256:${JSON.stringify(v).length}`,
      nowIso: () => '2026-11-14T09:00:00.000Z',
      nowMs: () => 1794646800000,
    };

    const ctrl = createToolFormController({
      tool: customerRegisterTool as any,
      runtime: {
        dryRun: (toolId, input) => runtime.dryRun(toolId, { ...ctx, recipient: 'human' }, input),
        execute: (toolId, input, opts) =>
          runtime.execute(toolId, { ...ctx, recipient: 'human' }, input, {
            dryRunApprovalToken: opts?.dryRunApprovalToken,
          }),
        undo: (undoToken) => runtime.undo(undoToken, { context: { ...ctx, recipient: 'human' } }),
      },
      initialValues: {
        name: 'Al-Noor Trading Co.',
        nationalId: '1044556677',
        iban: 'SA4420000001234567891234',
        phone: '+966501112233',
        email: 'billing@alnoor.sa',
      },
    });

    ctrl.setFieldValue('name', 'Al-Noor Sovereign Holdings');
    const preview = await ctrl.dryRun();
    assert.strictEqual(preview?.affectedRecords, 1);
    assert.strictEqual(ctrl.state.status as string, 'preview');

    // Field-level diff inspector resolves added fields with PDPL human masking
    const changes = computeDryRunFieldChanges(preview, {
      descriptor: toUiFormDescriptor(customerRegisterTool as any),
      tool: customerRegisterTool as any,
      recipient: 'human',
    });
    assert.strictEqual(changes.length > 0, true);
    assert.strictEqual(JSON.stringify(changes).includes('1044556677'), false);
    assert.strictEqual(JSON.stringify(changes).includes('SA4420000001234567891234'), false);

    // Non-destructive Back to Edit preserves operator edits
    ctrl.returnToEdit();
    assert.strictEqual(ctrl.state.status as string, 'idle');
    assert.strictEqual(ctrl.state.values.name, 'Al-Noor Sovereign Holdings');
    assert.strictEqual(ctrl.state.isDirty, true);

    // Re-preview and emit PDPL-scrubbed structured revision feedback for MCP/J-Agent
    await ctrl.dryRun();
    const feedback = ctrl.rejectPreview({
      recipient: 'mcp',
      vault: piiVault,
      reason: 'Update contact mobile from +966559998877 before registering',
      adjustments: [{ field: 'iban', requestedValue: 'SA44 8000 0009 8765 4321 0000' }],
    });

    assert.strictEqual(feedback.decision, 'revise');
    assert.strictEqual(feedback.piiScrubbed, true);
    assert.strictEqual(JSON.stringify(feedback).includes('966559998877'), false);
    assert.strictEqual(JSON.stringify(feedback).includes('SA4480000009876543210000'), false);
    assert.strictEqual(ctrl.state.status as string, 'idle');
    assert.strictEqual(ctrl.state.values.name, 'Al-Noor Sovereign Holdings');
  });

  it('11. submits structured repeating lineItems rows (+ Add Item / Remove) and JSON fallback on invoice.issueZatca against live server', async () => {
    const unified = await startZatcaUnifiedServer({
      port: 0,
      host: '127.0.0.1',
      dbPath: ':memory:',
      defaultTenantId: 'tenant-sa-array',
      defaultCallerRole: 'team',
      systemSecret: crypto.randomBytes(32).toString('hex'),
    });

    const browserWin = new Window({
      url: `${unified.url}/ui`,
      settings: {
        enableJavaScriptEvaluation: true,
        suppressInsecureJavaScriptEnvironmentWarning: true,
      },
    });
    (browserWin as any).fetch = (input: string | URL | Request, init?: RequestInit) => {
      const target = typeof input === 'string' && input.startsWith('/') ? `${unified.url}${input}` : input;
      return fetch(target as any, init);
    };

    try {
      // Seed a customer over HTTP so invoice.issueZatca has a valid customerId
      const seedCustomer = {
        id: 'cust-array-01',
        name: 'Riyadh Industrial Co.',
        nationalId: '1033445566',
        iban: 'SA0380000000608010167519',
        phone: '0503344556',
        email: 'ap@riyadh-ind.sa',
      };
      const regDry = await fetch(`${unified.url}/taac/tools/customer.register/dry-run`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(seedCustomer),
      });
      assert.strictEqual(regDry.status, 200);
      const regDryJson = (await regDry.json()) as { dryRunApprovalToken: string };
      const regExec = await fetch(`${unified.url}/taac/tools/customer.register/execute`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          input: seedCustomer,
          dryRunApprovalToken: regDryJson.dryRunApprovalToken,
        }),
      });
      assert.strictEqual(regExec.status, 200);

      const uiRes = await fetch(unified.uiUrl);
      const html = await uiRes.text();
      browserWin.document.write(html);
      browserWin.document.close();

      const issueTab = browserWin.document.querySelector(
        '.taac-tab-btn[data-tab="pane-invoice.issueZatca"]'
      ) as any;
      assert.strictEqual(issueTab !== null, true);
      issueTab.click();

      const issueForm = browserWin.document.getElementById('form-invoice.issueZatca') as any;
      assert.strictEqual(issueForm !== null, true);

      // Verify single-focus CTA invariant holds with array controls (+ Add Item is type="button", only 1 submit button)
      assert.strictEqual(issueForm.querySelectorAll('button[type="submit"]').length, 1);

      const addItemBtn = issueForm.querySelector('[data-array-add="lineItems"]') as any;
      assert.strictEqual(addItemBtn !== null, true);
      addItemBtn.click();
      addItemBtn.click();

      let rows = issueForm.querySelectorAll('#array-rows-lineItems .taac-array-row') as any;
      assert.strictEqual(rows.length, 2);

      // Populate Row 0 (2 * 5000 = 10000 Halalas) and Row 1, then Remove Row 1
      (rows[0].querySelector('[data-sub-field="description"]') as any).value = 'Sovereign Gateway';
      (rows[0].querySelector('[data-sub-field="quantity"]') as any).value = '2';
      (rows[0].querySelector('[data-sub-field="unitPriceHalalas"]') as any).value = '5000';

      (rows[1].querySelector('[data-sub-field="description"]') as any).value = 'Removed Item';
      (rows[1].querySelector('[data-sub-field="quantity"]') as any).value = '1';
      (rows[1].querySelector('[data-sub-field="unitPriceHalalas"]') as any).value = '9999';
      (rows[1].querySelector('[data-array-remove]') as any).click();

      rows = issueForm.querySelectorAll('#array-rows-lineItems .taac-array-row') as any;
      assert.strictEqual(rows.length, 1);

      (issueForm.querySelector('[name="sellerName"]') as any).value = 'J-Tech Systems';
      (issueForm.querySelector('[name="vatNumber"]') as any).value = '310122393500003';
      (issueForm.querySelector('[name="customerId"]') as any).value = 'cust-array-01';
      (issueForm.querySelector('[name="subtotalHalalas"]') as any).value = '10000';

      issueForm.dispatchEvent(new browserWin.Event('submit', { bubbles: true, cancelable: true }));

      const diffCard = browserWin.document.getElementById('diff-invoice.issueZatca') as any;
      for (let i = 0; i < 40; i++) {
        if (diffCard && !diffCard.hasAttribute('hidden')) break;
        await new Promise((r) => setTimeout(r, 15));
      }
      const errMsg = browserWin.document.getElementById('error-content-invoice.issueZatca')?.textContent;
      assert.strictEqual(
        diffCard?.hasAttribute('hidden'),
        false,
        `Expected invoice preview with structured lineItems (err: ${errMsg ?? 'none'})`
      );

      const confirmBtn = browserWin.document.getElementById('btn-confirm-invoice.issueZatca') as any;
      confirmBtn.click();
      const receiptCard = browserWin.document.getElementById('receipt-invoice.issueZatca') as any;
      for (let i = 0; i < 40; i++) {
        if (receiptCard && !receiptCard.hasAttribute('hidden')) break;
        await new Promise((r) => setTimeout(r, 15));
      }
      assert.strictEqual(receiptCard?.hasAttribute('hidden'), false);
      assert.strictEqual(
        String(receiptCard?.textContent ?? '').includes('Sovereign Gateway') ||
          String(receiptCard?.textContent ?? '').includes('blob:sha256:'),
        true
      );

      // Undo issued invoice cleanly
      const undoBtn = browserWin.document.getElementById('btn-undo-invoice.issueZatca') as any;
      undoBtn.click();
      for (let i = 0; i < 40; i++) {
        if (undoBtn?.hasAttribute('hidden')) break;
        await new Promise((r) => setTimeout(r, 15));
      }
      assert.strictEqual(undoBtn?.hasAttribute('hidden'), true);

      // Also verify JSON array fallback when 0 structured rows are present and [name="lineItems"] is non-empty
      (rows[0].querySelector('[data-array-remove]') as any).click();
      assert.strictEqual(issueForm.querySelectorAll('#array-rows-lineItems .taac-array-row').length, 0);
      (issueForm.querySelector('[name="lineItems"]') as any).value = JSON.stringify([
        { description: 'Annual Support', quantity: 1, unitPriceHalalas: 10000 },
      ]);
      issueForm.dispatchEvent(new browserWin.Event('submit', { bubbles: true, cancelable: true }));
      for (let i = 0; i < 40; i++) {
        if (diffCard && !diffCard.hasAttribute('hidden')) break;
        await new Promise((r) => setTimeout(r, 15));
      }
      assert.strictEqual(diffCard?.hasAttribute('hidden'), false);
    } finally {
      await browserWin.happyDOM.close();
      await unified.close();
    }
  });

  it('12. verifies JTAC-27 & JTAC-28 hardening in ZATCA UI (ARIA tablist, dynamic lang, CSS/script sanitization, safe API_BASE, false checkbox, no orphaned label on array)', async () => {
    const runtime = await createZatcaRuntime();

    // Dynamic lang + RTL + ARIA tablist + no orphaned <label for="field-lineItems">
    const rtlHtml = generateDashboardHtml(runtime, {
      dir: 'rtl',
      apiUrl: '</script><script>window.__xss=1</script>',
      theme: {
        ...JTECH_THEME,
        cssVars: ':root { --taac-bg: #05070D; }\n</style><script>window.__cssXss=1</script>\n@import url(https://evil.test/x.css);',
      },
    });
    assert.ok(rtlHtml.includes('<html lang="ar" dir="rtl">'));
    assert.equal(rtlHtml.includes('window.__cssXss'), false);
    assert.equal(rtlHtml.includes('https://evil.test'), false);
    assert.equal(rtlHtml.includes("const API_BASE = '</script>"), false);

    const customLangHtml = generateDashboardHtml(runtime, { dir: 'rtl', lang: 'en-SA' });
    assert.ok(customLangHtml.includes('<html lang="en-SA" dir="rtl">'));

    const domWin = new Window({
      url: 'http://127.0.0.1:3000/ui',
      settings: {
        enableJavaScriptEvaluation: true,
        suppressInsecureJavaScriptEnvironmentWarning: true,
      },
    });
    domWin.document.write(rtlHtml);
    domWin.document.close();

    try {
      assert.strictEqual((domWin as any).__xss, undefined);
      assert.strictEqual((domWin as any).__cssXss, undefined);

      // No orphaned <label for="field-lineItems"> pointing to hidden input
      assert.strictEqual(domWin.document.querySelector('label[for="field-lineItems"]'), null);
      const arrGroup = domWin.document.getElementById('array-lineItems');
      assert.ok(arrGroup);
      assert.strictEqual(arrGroup.getAttribute('role'), 'group');
      const arrLabelId = arrGroup.getAttribute('aria-labelledby');
      assert.ok(arrLabelId && domWin.document.getElementById(arrLabelId));

      // ARIA tablist wiring & click synchronization
      const tabs = Array.from(domWin.document.querySelectorAll('[role="tab"]'));
      const panes = Array.from(domWin.document.querySelectorAll('[role="tabpanel"]'));
      assert.ok(tabs.length >= 2 && tabs.length === panes.length);
      assert.strictEqual(tabs[0]?.getAttribute('aria-selected'), 'true');
      assert.strictEqual(tabs[1]?.getAttribute('aria-selected'), 'false');
      assert.strictEqual(panes[0]?.hasAttribute('hidden'), false);
      assert.strictEqual(panes[1]?.hasAttribute('hidden'), true);
      assert.strictEqual(tabs[0]?.getAttribute('aria-controls'), panes[0]?.id);
      assert.strictEqual(panes[0]?.getAttribute('aria-labelledby'), tabs[0]?.id);

      (tabs[1] as any).click();
      assert.strictEqual(tabs[0]?.getAttribute('aria-selected'), 'false');
      assert.strictEqual(tabs[1]?.getAttribute('aria-selected'), 'true');
      assert.strictEqual(panes[0]?.hasAttribute('hidden'), true);
      assert.strictEqual(panes[1]?.hasAttribute('hidden'), false);
    } finally {
      await domWin.happyDOM.close();
    }

    // Verify array sub-field boolean defaultValue 'false' does NOT render checked attribute
    const { defineTool, createRegistry, createRuntime } = await import('@j-tech-sa/taac');
    const { z } = await import('zod');
    const boolSubTool = defineTool({
      id: 'slice.boolsub',
      version: '1.0.0',
      summary: 'Boolean array subfield default check',
      mutates: false,
      input: z.object({
        rows: z.array(z.object({ active: z.boolean().default(false) })).min(1),
      }),
      output: z.object({ ok: z.boolean() }),
      execute: async () => ({ data: { ok: true } }),
      goldenTests: [
        {
          name: 'default-false-row',
          mockPorts: () => ({}),
          input: { rows: [{ active: false }] },
          expectOutput: (o: { ok: boolean }) => o.ok === true,
        },
      ],
    });
    const reg = await createRegistry({ tools: [boolSubTool] });
    const rt = createRuntime({ registry: reg });
    const subHtml = generateDashboardHtml(rt);
    const subWin = new GlobalWindow({ url: 'http://127.0.0.1:0/ui' });
    subWin.document.write(subHtml);
    subWin.document.close();
    try {
      const subCb = subWin.document.querySelector('[data-sub-field="active"]') as unknown as HTMLInputElement;
      assert.ok(subCb);
      assert.strictEqual(subCb.checked, false);
    } finally {
      await subWin.happyDOM.close();
    }
  });

  it('13. sanitizes malformed </script\\t\\n bar>, deep nested CSS script spans, 50 KB url()/expression(), and 50 KB trailing slashes in linear time', async () => {
    const runtime = await createZatcaRuntime();

    const deepNestedScript =
      '<scr' +
      '<st'.repeat(50) +
      '<style>' +
      'yle>'.repeat(50) +
      'ipt>window.__deepNestXss=1</script\t\n deep>';

    const maliciousCss = [
      ':root { --taac-bg: #05070D; }',
      '</style><script>window.__tabXss=1</script\t\n bar>',
      '</style\t\n baz><scr<script></script>ipt>window.__nestedXss=1</script\t\n qux>',
      deepNestedScript,
      '@import url(https://evil.test/y.css);',
      '@imp@import url(https://evil.test/z1.css);ort url(https://evil.test/z2.css);',
      '/* \u0130 */ body { background: URL(https://evil.test/bg.png); width: expression(alert(1)); }',
      ':root { --taac-survived-marker: #123456; }',
      '<script type="text/javascript">window.__unclosedXss=1',
    ].join('\n');

    const longSlashes = '/'.repeat(50_000);
    const t0 = performance.now();
    const html = generateDashboardHtml(runtime, {
      apiUrl: `/taac${longSlashes}`,
      theme: {
        ...JTECH_THEME,
        cssVars: maliciousCss,
      },
    });
    const elapsedMs = performance.now() - t0;

    assert.ok(elapsedMs < 100, `Expected linear-time dashboard render (< 100 ms), took ${elapsedMs.toFixed(2)} ms`);
    assert.ok(html.includes('--taac-bg: #05070D;'));
    assert.ok(html.includes('--taac-survived-marker: #123456;'));
    assert.strictEqual(html.includes('window.__tabXss'), false);
    assert.strictEqual(html.includes('window.__nestedXss'), false);
    assert.strictEqual(html.includes('window.__deepNestXss'), false);
    assert.strictEqual(html.includes('window.__unclosedXss'), false);
    assert.strictEqual(html.includes('https://evil.test'), false);
    assert.strictEqual(html.includes('expression('), false);
    assert.ok(html.includes('const API_BASE = "/taac";'));

    // Verify 50 KB unclosed `url(` and `expression(` CSS strings run in linear time (< 50 ms)
    for (const adversarialCss of ['url('.repeat(12_500), 'expression('.repeat(4_500)]) {
      const tCss = performance.now();
      generateDashboardHtml(runtime, {
        theme: {
          ...JTECH_THEME,
          cssVars: adversarialCss,
        },
      });
      const cssMs = performance.now() - tCss;
      assert.ok(
        cssMs < 50,
        `Expected linear-time CSS call sanitization (< 50 ms) for len=${adversarialCss.length}, took ${cssMs.toFixed(2)} ms`
      );
    }

    const domWin = new Window({
      url: 'http://127.0.0.1:3000/ui',
      settings: {
        enableJavaScriptEvaluation: true,
        suppressInsecureJavaScriptEnvironmentWarning: true,
      },
    });
    domWin.document.write(html);
    domWin.document.close();
    try {
      assert.strictEqual((domWin as any).__tabXss, undefined);
      assert.strictEqual((domWin as any).__nestedXss, undefined);
      assert.strictEqual((domWin as any).__deepNestXss, undefined);
      assert.strictEqual((domWin as any).__unclosedXss, undefined);
    } finally {
      await domWin.happyDOM.close();
    }
  });

  it('14. verifies Wave 1 UI Foundation parity in demo HTML/DOM (0 inline style=, [hidden] toggles, 6px dots, monochrome CTA, #FFFFFF inputs, adaptive @media, --jt-* -> --jd-* -> --taac-*)', async () => {
    const unified = await startZatcaUnifiedServer({
      port: 0,
      host: '127.0.0.1',
      dbPath: ':memory:',
      defaultTenantId: 'tenant-sa-w1',
      defaultCallerRole: 'team',
      systemSecret: crypto.randomBytes(32).toString('hex'),
    });

    const browserWin = new Window({
      url: `${unified.url}/ui`,
      settings: {
        enableJavaScriptEvaluation: true,
        suppressInsecureJavaScriptEnvironmentWarning: true,
      },
    });
    (browserWin as any).fetch = (input: string | URL | Request, init?: RequestInit) => {
      const target = typeof input === 'string' && input.startsWith('/') ? `${unified.url}${input}` : input;
      return fetch(target as any, init);
    };

    try {
      const res = await fetch(unified.uiUrl);
      assert.strictEqual(res.status, 200);
      const html = await res.text();

      // 1. Zero inline style= attributes anywhere in demo HTML or DOM
      assert.strictEqual(/\bstyle\s*=/i.test(html), false, 'Demo HTML must emit 0 inline style= attributes');
      assert.strictEqual(html.includes('style="display: none;"'), false);
      assert.strictEqual(html.includes('.style.display'), false, 'Demo script must toggle [hidden], not .style.display');

      // 2. [hidden] CSS rule + 6px .taac-dot + 1px hairlines (0 4px stripes)
      assert.ok(html.includes('[hidden]'));
      assert.ok(html.includes('.taac-diff-card[hidden]'));
      assert.ok(html.includes('.taac-receipt-card[hidden]'));
      assert.ok(html.includes('.taac-error-card[hidden]'));
      assert.strictEqual(html.includes('border-inline-start: 4px solid'), false);
      assert.ok(html.includes('.taac-dot {'));
      assert.ok(html.includes('width: 6px;'));
      assert.ok(html.includes('height: 6px;'));
      assert.ok(html.includes('border: 1px solid var(--jt-border, var(--jd-border, var(--taac-border-slate)));'));

      // 3. Monochrome CTA, #FFFFFF light inputs, adaptive @media, and --jt-* -> --jd-* -> --taac-* chain
      assert.ok(html.includes('var(--jt-cta-bg, var(--jd-cta-bg, var(--taac-cta-bg, var(--taac-accent))))'));
      assert.ok(html.includes('var(--jt-cta-ink, var(--jd-cta-ink, var(--taac-cta-ink, var(--taac-accent-fg))))'));
      assert.ok(html.includes('var(--jt-input-bg, var(--jd-surface-inset, var(--taac-input-bg, #FFFFFF)))'));
      assert.ok(html.includes('var(--jt-ctl-h, var(--jd-target-min, var(--taac-ctl-h, 30px)))'));
      assert.ok(html.includes('var(--jt-input-h, var(--jd-target-min, var(--taac-input-h, 32px)))'));
      assert.ok(html.includes('@media (max-width: 1023px), (pointer: coarse)'));
      assert.ok(html.includes('--taac-bg: var(--jt-bg, var(--jd-bg, #F8FAFC))'));

      browserWin.document.write(html);
      browserWin.document.close();

      assert.strictEqual(browserWin.document.querySelectorAll('[style]').length, 0);
      assert.strictEqual(browserWin.document.querySelectorAll('.taac-dot').length >= 12, true);
      assert.ok(browserWin.document.querySelector('#diff-customer\\.register .taac-dot-brand'));
      assert.ok(browserWin.document.querySelector('#receipt-customer\\.register .taac-dot-ok'));
      assert.ok(browserWin.document.querySelector('#error-customer\\.register .taac-dot-crit'));

      // Feedback cards start hidden via boolean [hidden] attribute and open on validation/error or dry-run
      const diffEl = browserWin.document.getElementById('diff-customer.register')!;
      const errEl = browserWin.document.getElementById('error-customer.register')!;
      assert.strictEqual(diffEl.hasAttribute('hidden'), true);
      assert.strictEqual(errEl.hasAttribute('hidden'), true);

      // Submit invalid customer.register form -> server rejects 400 and client removes [hidden] on error card
      const regForm = browserWin.document.getElementById('form-customer.register') as any;
      (regForm.querySelector('[name="name"]') as any).value = 'X';
      (regForm.querySelector('[name="nationalId"]') as any).value = '1088776655';
      (regForm.querySelector('[name="iban"]') as any).value = 'SA0380000000608010167519';
      (regForm.querySelector('[name="phone"]') as any).value = '0508877665';
      (regForm.querySelector('[name="email"]') as any).value = 'x@example.sa';
      regForm.dispatchEvent(new browserWin.Event('submit', { bubbles: true, cancelable: true }));

      for (let i = 0; i < 40; i++) {
        if (!errEl.hasAttribute('hidden')) break;
        await new Promise((r) => setTimeout(r, 15));
      }
      assert.strictEqual(errEl.hasAttribute('hidden'), false, 'Error card must open by removing [hidden]');
      assert.strictEqual(browserWin.document.querySelectorAll('[style]').length, 0);
    } finally {
      await browserWin.happyDOM.close();
      await unified.close();
    }
  });
});
