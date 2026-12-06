// SPDX-License-Identifier: Apache-2.0
/**
 * @j-tech-sa/taac-ui — Stage 4.1 Wave 4 UI Hardening Verification Suite
 *
 * Pure behavioral verification (0 fs.readFileSync source grepping)
 * covering JTAC-27, JTAC-28, JTAC-29, JTAC-40, JTAC-61, and JTAC-62 across
 * React, SolidJS (client DOM + pure Node SSR), headless controller/helpers,
 * theme presets, and PDPL masking.
 */

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { register } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { GlobalWindow } from 'happy-dom';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import * as taacCore from '@j-tech-sa/taac';
import { defineTool, pii } from '@j-tech-sa/taac';
import type { TaacComponentSlots, TaacUiTheme, ToolRuntimeClient } from '../dist/types.js';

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
(globalThis as Record<string, unknown>).window = win;
(globalThis as Record<string, unknown>).document = win.document;
(globalThis as Record<string, unknown>).Element = win.Element;
(globalThis as Record<string, unknown>).HTMLInputElement = win.HTMLInputElement;
(globalThis as Record<string, unknown>).HTMLSelectElement = win.HTMLSelectElement;
(globalThis as Record<string, unknown>).HTMLTextAreaElement = win.HTMLTextAreaElement;
(globalThis as Record<string, unknown>).SVGElement = win.SVGElement;
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const { createSignal } = await import('solid-js');
const { render: solidRender } = await import('solid-js/web');
const {
  NEUTRAL_THEME,
  NEUTRAL_DARK_THEME,
  JTECH_THEME,
  JTECH_LIGHT_THEME,
  JTECH_CSS_VARS,
  PRESET_THEMES,
  sanitizeCssTokenValue,
  toTaacThemeCssVars,
  resolveComponentStyleTokens,
  maskPii,
  maskFreeTextForUi,
  formatOutputCell,
  parseCheckboxBoolean,
  sanitizeBlobFilename,
  uploadFieldBlob,
  toUiFormDescriptor,
  createToolFormController,
} = await import('../dist/index.js');
const {
  ToolActionForm: ReactToolActionForm,
  ExecutionReceiptBar: ReactExecutionReceiptBar,
  ToolOutputView: ReactToolOutputView,
  ToolActionFlow: ReactToolActionFlow,
} = await import('../dist/react/index.js');
const {
  ToolActionForm: SolidToolActionForm,
  ExecutionReceiptBar: SolidExecutionReceiptBar,
  ToolOutputView: SolidToolOutputView,
  ToolActionFlow: SolidToolActionFlow,
} = await import('../dist/solid/index.js');
const { jsx: solidJsx, h: solidH } = await import('../dist/solid/jsx-runtime.js');

function parseColor(raw: string): { rgb: [number, number, number]; alpha: number } {
  const s = raw.trim();
  const hex = /^#([0-9a-f]{6})$/i.exec(s);
  if (hex) {
    const n = parseInt(hex[1]!, 16);
    return { rgb: [(n >> 16) & 255, (n >> 8) & 255, n & 255], alpha: 1 };
  }
  const rgba = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([0-9.]+)\s*)?\)$/i.exec(s);
  if (rgba) {
    return {
      rgb: [Number(rgba[1]), Number(rgba[2]), Number(rgba[3])],
      alpha: rgba[4] !== undefined ? Number(rgba[4]) : 1,
    };
  }
  throw new Error(`Unsupported color format: ${raw}`);
}

function compositeRgb(fg: [number, number, number], alpha: number, bg: [number, number, number]): [number, number, number] {
  return [
    fg[0] * alpha + bg[0] * (1 - alpha),
    fg[1] * alpha + bg[1] * (1 - alpha),
    fg[2] * alpha + bg[2] * (1 - alpha),
  ];
}

function relativeLuminance(rgb: [number, number, number]): number {
  const [r, g, b] = rgb.map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

function contrastRatio(fgRaw: string, bgRaw: string): number {
  const bgParsed = parseColor(bgRaw);
  const fgParsed = parseColor(fgRaw);
  const fgRgb = fgParsed.alpha < 1 ? compositeRgb(fgParsed.rgb, fgParsed.alpha, bgParsed.rgb) : fgParsed.rgb;
  const l1 = relativeLuminance(fgRgb);
  const l2 = relativeLuminance(bgParsed.rgb);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

async function waitForDom(predicate: () => boolean, timeoutMs = 1000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
}

describe('Stage 4.1 Wave 4 UI Hardening (JTAC-27, 28, 29, 40, 61, 62)', () => {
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

  it('JTAC-62 (adapter-ui): hardens sanitizeBlobFilename, MIME/extension accept matching, SVG blocking under image/*, and maxBytes caps', async () => {
    assert.equal(sanitizeBlobFilename('../../etc/passwd.pdf'), 'passwd.pdf');
    assert.equal(sanitizeBlobFilename('C:\\fakepath\\..\\report\r\nX-Evil: 1.pdf'), 'reportX-Evil: 1.pdf');
    assert.equal(sanitizeBlobFilename('..hidden.csv'), 'hidden.csv');
    assert.equal(sanitizeBlobFilename('dir/'), undefined);
    assert.equal(sanitizeBlobFilename('..'), undefined);
    assert.equal(sanitizeBlobFilename('.'), undefined);
    assert.equal(sanitizeBlobFilename('\u0000\r\n  '), undefined);

    const recordedUploads: Array<{ bytes: number; filename?: string; mimeType?: string }> = [];
    const mockPort = {
      async upload(bytes: Uint8Array, meta?: { filename?: string; mimeType?: string }) {
        recordedUploads.push({
          bytes: bytes.byteLength,
          ...(meta?.filename !== undefined ? { filename: meta.filename } : {}),
          ...(meta?.mimeType !== undefined ? { mimeType: meta.mimeType } : {}),
        });
        return {
          handle: `blob:sha256:${'a'.repeat(64)}`,
          sizeBytes: bytes.byteLength,
          ...(meta?.filename !== undefined ? { filename: meta.filename } : {}),
          ...(meta?.mimeType !== undefined ? { mimeType: meta.mimeType } : {}),
        };
      },
    };

    const strictField = {
      name: 'doc',
      label: 'Document',
      type: 'blob' as const,
      required: true,
      accept: 'application/pdf,image/*,.csv',
    };

    // Spoofed MIME with .pdf extension MUST fail
    await assert.rejects(
      () =>
        uploadFieldBlob(
          mockPort,
          { name: '../../etc/passwd.pdf', type: 'text/html', bytes: new Uint8Array([1, 2]) },
          strictField
        ),
      /not accepted/
    );

    // SVG MUST be rejected under image/* (both with explicit image/svg+xml and absent MIME)
    await assert.rejects(
      () =>
        uploadFieldBlob(
          mockPort,
          { name: 'xss.svg', type: 'image/svg+xml', bytes: new Uint8Array([1, 2]) },
          strictField
        ),
      /not accepted/
    );
    await assert.rejects(
      () =>
        uploadFieldBlob(
          mockPort,
          { name: 'xss.svg', bytes: new Uint8Array([1, 2]) },
          { ...strictField, accept: 'image/*' }
        ),
      /not accepted/
    );

    // .csv rejects text/html, application/javascript, image/svg+xml, application/x-msdownload
    for (const badMime of ['text/html', 'application/javascript', 'image/svg+xml', 'application/x-msdownload']) {
      await assert.rejects(
        () =>
          uploadFieldBlob(
            mockPort,
            { name: 'data.csv', type: badMime, bytes: new Uint8Array([1, 2]) },
            strictField
          ),
        /not accepted/
      );
    }

    // Explicit SVG accept allows SVG (and still rejects text/html)
    await assert.rejects(
      () =>
        uploadFieldBlob(
          mockPort,
          { name: 'icon.svg', type: 'text/html', bytes: new Uint8Array([1]) },
          { ...strictField, accept: '.svg' }
        ),
      /not accepted/
    );
    const svgHandle = await uploadFieldBlob(
      mockPort,
      { name: 'icon.svg', type: 'image/svg+xml', bytes: new Uint8Array([1]) },
      { ...strictField, accept: 'image/svg+xml' }
    );
    assert.match(svgHandle, /^blob:sha256:[0-9a-f]{64}$/);

    // Traversal + CRLF in filename is sanitized before reaching uploader.upload
    await uploadFieldBlob(
      mockPort,
      { name: '../../dir/invoice\r\n.pdf', type: 'application/pdf', bytes: new Uint8Array([1, 2, 3]) },
      strictField
    );
    assert.equal(recordedUploads[recordedUploads.length - 1]?.filename, 'invoice.pdf');

    // maxBytes enforced BEFORE calling uploader.upload (both explicit maxBytes and default 10 MiB)
    const countBeforeOversize = recordedUploads.length;
    await assert.rejects(
      () =>
        uploadFieldBlob(
          mockPort,
          { name: 'big.pdf', type: 'application/pdf', bytes: new Uint8Array(16) },
          { ...strictField, maxBytes: 8 }
        ),
      /exceeds maximum size/
    );
    await assert.rejects(
      () =>
        uploadFieldBlob(
          mockPort,
          { name: 'huge.pdf', type: 'application/pdf', bytes: new Uint8Array(10 * 1024 * 1024 + 1) },
          strictField
        ),
      /exceeds maximum size/
    );
    assert.equal(recordedUploads.length, countBeforeOversize);
  });

  it('JTAC-62 (core): createInMemoryBlobUploadPort enforces maxBytes, maxTotalBytes, and filename sanitization via @j-tech-sa/taac', async () => {
    const coreAny = taacCore as Record<string, unknown>;
    assert.equal(coreAny.DEFAULT_MAX_BLOB_BYTES, 10 * 1024 * 1024);
    assert.equal(coreAny.DEFAULT_MAX_TOTAL_BLOB_BYTES, 50 * 1024 * 1024);

    const createPort = taacCore.createInMemoryBlobUploadPort as unknown as (
      crypto?: unknown,
      options?: { maxBytes?: number; maxTotalBytes?: number }
    ) => ReturnType<typeof taacCore.createInMemoryBlobUploadPort>;

    assert.throws(() => createPort(undefined, { maxBytes: 0 }), RangeError);
    assert.throws(() => createPort(undefined, { maxBytes: -1 }), RangeError);
    assert.throws(() => createPort(undefined, { maxTotalBytes: Number.NaN }), RangeError);

    const port = createPort(undefined, { maxBytes: 8, maxTotalBytes: 12 });
    const ok = await port.upload(new Uint8Array([1, 2, 3, 4, 5, 6]), {
      filename: '../../etc/passwd\r\n.pdf',
      mimeType: 'application/pdf',
    });
    assert.equal(ok.filename, 'passwd.pdf');
    assert.equal(port.getMetadata(ok.handle)?.filename, 'passwd.pdf');

    const emptyName = await port.upload(new Uint8Array([7, 8]), { filename: '../..' });
    assert.equal('filename' in emptyName, false);
    assert.equal(port.getMetadata(emptyName.handle)?.filename, undefined);

    // Per-blob maxBytes limit
    await assert.rejects(() => port.upload(new Uint8Array(9)), RangeError);
    // Cumulative maxTotalBytes limit (currently 6 + 2 = 8 bytes stored; +5 = 13 > 12)
    await assert.rejects(() => port.upload(new Uint8Array([10, 11, 12, 13, 14])), RangeError);
  });

  it('JTAC-27: neutralizes CSS/bridge injections, masks object/symbol/00966/spaced IBAN/output cells, preserves PII placeholders, and parses "false" checkboxes', async () => {
    assert.equal(sanitizeCssTokenValue('#09C4FD', '#2563EB'), '#09C4FD');
    assert.equal(sanitizeCssTokenValue('red; } body { background: url(https://evil); }', '#2563EB'), '#2563EB');
    assert.equal(sanitizeCssTokenValue('red\r\n</style><script>alert(1)</script>', '#2563EB'), '#2563EB');
    assert.equal(sanitizeCssTokenValue('expression(alert(1))', '#2563EB'), '#2563EB');
    assert.equal(sanitizeCssTokenValue('@import "https://evil/x.css"', '#2563EB'), '#2563EB');

    const evilTheme: TaacUiTheme = {
      ...NEUTRAL_THEME,
      colors: {
        ...NEUTRAL_THEME.colors,
        signalCyan: '#2563EB; } </style><script>alert(1)</script>',
        neutralVoidDark: 'url(https://evil.example)',
      },
      fonts: {
        ui: 'sans-serif; @import url(https://evil);',
        mono: 'monospace\nexpression(alert(1))',
      },
      cssVars: `:root { --taac-bg: var(--jd-bg, #fff\r\n</style>); --taac-accent: var(--jd-accent, #1D4ED8); }`,
    };

    const emittedCss = toTaacThemeCssVars(evilTheme);
    assert.equal(emittedCss.includes('</style>'), false);
    assert.equal(emittedCss.includes('<script>'), false);
    assert.equal(emittedCss.includes('url('), false);
    assert.equal(emittedCss.includes('@import'), false);
    assert.equal(emittedCss.includes('expression('), false);

    const resolvedTok = resolveComponentStyleTokens(evilTheme);
    assert.equal(resolvedTok.rootCssVarOverrides['--taac-bg'], NEUTRAL_THEME.colors.neutralVoidDark);
    assert.equal(resolvedTok.rootCssVarOverrides['--taac-accent'], 'var(--jd-accent, #1D4ED8)');
    assert.equal(resolvedTok.rootCssVarOverrides['--taac-font-ui'], NEUTRAL_THEME.fonts.ui);
    assert.equal(resolvedTok.rootCssVarOverrides['--taac-font-mono'], NEUTRAL_THEME.fonts.mono);

    // Masking fixes
    assert.equal(maskPii({}, 'name'), '********');
    assert.equal(maskPii(Symbol('secret'), 'email'), '********');
    assert.equal(maskPii('00966501234567', 'phone'), '+966-5****-4567');
    assert.equal(maskPii('SA03-8000-0000-6080-1016-7519', 'saudi_iban'), 'SA******************7519');

    const maskedText = maskFreeTextForUi(
      'IBAN SA03 8000 0000 6080 1016 7519 and SA03-8000-0000-6080-1016-7519 tel 00966501234567 id 1098765432 mail user@j-tech.sa'
    );
    assert.equal(maskedText.includes('6080 1016'), false);
    assert.equal(maskedText.includes('6080-1016'), false);
    assert.equal(maskedText.includes('00966501234567'), false);
    assert.equal(maskedText.includes('1098765432'), false);
    assert.equal(maskedText.includes('user@j-tech.sa'), false);

    assert.equal(formatOutputCell('', { key: 'nid', label: 'ID', isPii: true, piiCategory: 'national_id' }), '••••••••');
    assert.equal(formatOutputCell('   ', { key: 'nid', label: 'ID', isPii: true }), '••••••••');
    assert.equal(
      formatOutputCell('Call 00966501234567 now', { key: 'notes', label: 'Notes' }).includes('00966501234567'),
      false
    );

    // Checkbox boolean parsing
    assert.equal(parseCheckboxBoolean('false'), false);
    assert.equal(parseCheckboxBoolean('FALSE'), false);
    assert.equal(parseCheckboxBoolean('0'), false);
    assert.equal(parseCheckboxBoolean(0), false);
    assert.equal(parseCheckboxBoolean(''), false);
    assert.equal(parseCheckboxBoolean(false), false);
    assert.equal(parseCheckboxBoolean(true), true);
    assert.equal(parseCheckboxBoolean('true'), true);

    // React & Solid PII placeholder + 'false' checkbox parity
    const piiBoolTool = defineTool({
      id: 'pii.bool.check',
      version: '1.0.0',
      summary: 'Check PII placeholder and false checkbox',
      mutates: false,
      input: z.object({
        nationalId: pii(z.string().min(10), { category: 'national_id' }),
        confirm: z.boolean(),
      }),
      output: z.object({ ok: z.boolean() }),
      execute: async () => ({ data: { ok: true } }),
      goldenTests: [],
    });
    const desc = toUiFormDescriptor(piiBoolTool);
    // Force empty maskedPlaceholder to test runtime fallback '••••••••'
    const modDesc = {
      ...desc,
      fields: desc.fields.map((f: any) => (f.isPii ? { ...f, maskedPlaceholder: '' } : f)),
    };
    const dummyRt: ToolRuntimeClient = {
      dryRun: async () => ({ canExecute: true, preconditionStateHash: 'h', diff: null }),
      execute: async (id) => ({
        tenantId: 't',
        callerId: 'u',
        toolId: id,
        idempotencyKey: 'k',
        inputHash: 'ih',
        outputHash: 'oh',
        data: { ok: true },
        executedAtUnixMs: 1,
      }),
      undo: async () => ({}),
    };

    const rCtrl = createToolFormController({
      tool: piiBoolTool,
      runtime: dummyRt,
      initialValues: { nationalId: '', confirm: 'false' as unknown as boolean },
    });
    let slotCheckedReact: boolean | null = null;
    reactRoot = createRoot(container);
    await act(async () => {
      reactRoot!.render(
        React.createElement(ReactToolActionForm, {
          controller: rCtrl,
          descriptor: modDesc,
          components: {
            Checkbox: (p) => {
              slotCheckedReact = p.checked;
              return React.createElement('input', {
                id: p.id,
                type: 'checkbox',
                checked: p.checked,
                onChange: (e: React.ChangeEvent<HTMLInputElement>) => p.onChange(e.target.checked),
              });
            },
          },
        })
      );
    });
    assert.equal((container.querySelector('#field-nationalId') as HTMLInputElement).placeholder, '••••••••');
    assert.equal((container.querySelector('#field-confirm') as HTMLInputElement).checked, false);
    assert.equal(slotCheckedReact, false);

    act(() => {
      reactRoot!.unmount();
    });
    reactRoot = null;
    container.innerHTML = '';

    const sCtrl = createToolFormController({
      tool: piiBoolTool,
      runtime: dummyRt,
      initialValues: { nationalId: '', confirm: 'false' as unknown as boolean },
    });
    let slotCheckedSolid: boolean | null = null;
    solidDispose = solidRender(
      () =>
        SolidToolActionForm({
          controller: sCtrl,
          descriptor: modDesc,
          components: {
            Checkbox: (p) => {
              slotCheckedSolid = p.checked;
              const el = win.document.createElement('input') as unknown as HTMLInputElement;
              el.id = p.id;
              el.type = 'checkbox';
              el.checked = p.checked;
              return el;
            },
          },
        }),
      container
    );
    await waitForDom(() => container.querySelector('#field-nationalId') !== null);
    assert.equal((container.querySelector('#field-nationalId') as HTMLInputElement).placeholder, '••••••••');
    assert.equal((container.querySelector('#field-confirm') as HTMLInputElement).checked, false);
    assert.equal(slotCheckedSolid, false);
  });

  it('JTAC-28: guarantees WCAG 2.1 AA contrast across all 4 theme presets and valid ARIA wiring across React & Solid', async () => {
    for (const [id, t] of Object.entries(PRESET_THEMES)) {
      const bgs = [t.colors.neutralVoidDark, t.colors.neutralDeepVoid, t.colors.slateSurface];
      if (id === 'jtech') bgs.push('#131B2E');

      const textFgKeys = [
        'slateTextPrimary',
        'slateTextSecondary',
        'slateTextMuted',
        'signalCyan',
        'signalBlue',
        'statusSuccess',
        'statusWarning',
        'statusError',
        'statusInfo',
      ] as const;
      for (const bg of bgs) {
        for (const k of textFgKeys) {
          assert.ok(
            contrastRatio(t.colors[k], bg) >= 4.5,
            `${id}.${k} (${t.colors[k]}) on ${bg} failed AA >= 4.5:1 (got ${contrastRatio(t.colors[k], bg).toFixed(2)})`
          );
        }
        assert.ok(
          contrastRatio(t.colors.slateBorder, bg) >= 3.0,
          `${id}.slateBorder on ${bg} failed >= 3.0:1`
        );
        assert.ok(
          contrastRatio(t.colors.slateBorderHover, bg) >= 3.0,
          `${id}.slateBorderHover on ${bg} failed >= 3.0:1`
        );
      }

      const cardBg = id === 'jtech' ? '#131B2E' : t.colors.slateSurface;
      for (const level of ['low', 'medium', 'high', 'critical'] as const) {
        const b = t.riskBadges[level];
        const parsedBg = parseColor(b.background);
        const cardRgb = parseColor(cardBg).rgb;
        const compBg =
          parsedBg.alpha < 1 ? compositeRgb(parsedBg.rgb, parsedBg.alpha, cardRgb) : parsedBg.rgb;
        const fgLum = relativeLuminance(parseColor(b.color).rgb);
        const bgLum = relativeLuminance(compBg);
        const badgeCr = (Math.max(fgLum, bgLum) + 0.05) / (Math.min(fgLum, bgLum) + 0.05);
        assert.ok(badgeCr >= 4.5, `${id}.riskBadges.${level} fg/bg failed >= 4.5:1 (${badgeCr.toFixed(2)})`);
      }
    }

    assert.ok(JTECH_CSS_VARS.includes('--taac-border: #64748B;'));
    assert.ok(JTECH_CSS_VARS.includes('--taac-border-hover: #7E90A4;'));
    assert.ok(JTECH_CSS_VARS.includes('--taac-status-success: #46B890;'));
    assert.ok(JTECH_CSS_VARS.includes('--taac-status-error: #F47070;'));
    assert.ok(JTECH_CSS_VARS.includes('--taac-status-info: #22A7E0;'));

    // ARIA wiring: array/object labels, descriptions, blob aria-describedby + aria-invalid, Solid Input/Select slot aria-invalid
    const ariaTool = defineTool({
      id: 'aria.verify',
      version: '1.0.0',
      summary: 'Verify ARIA references',
      mutates: false,
      input: z.object({
        items: z
          .array(
            z.object({
              qty: z.number().min(1).describe('Enter line item quantity'),
            })
          )
          .min(1),
        meta: z.object({
          code: z.string().min(3).describe('Enter short code'),
        }),
        tags: z.array(z.string().min(2).describe('Tag name')).min(1),
        attachment: z.string().min(1).describe('Upload PDF receipt'),
        tier: z.enum(['a', 'b']),
      }),
      output: z.object({ ok: z.boolean() }),
      execute: async () => ({ data: { ok: true } }),
      goldenTests: [],
    });
    const desc = toUiFormDescriptor(ariaTool);
    // Mark attachment as blob + accept
    const ariaDesc = {
      ...desc,
      fields: desc.fields.map((f: any) =>
        f.name === 'attachment' ? { ...f, type: 'blob', accept: 'application/pdf' } : f
      ),
    };
    const rt: ToolRuntimeClient = {
      dryRun: async () => ({ canExecute: true, preconditionStateHash: 'h', diff: null }),
      execute: async (id) => ({
        tenantId: 't',
        callerId: 'u',
        toolId: id,
        idempotencyKey: 'k',
        inputHash: 'ih',
        outputHash: 'oh',
        data: { ok: true },
        executedAtUnixMs: 1,
      }),
      undo: async () => ({}),
    };

    const checkAriaDom = (root: HTMLElement) => {
      // Every aria-describedby target exists in root
      for (const el of Array.from(root.querySelectorAll('[aria-describedby]'))) {
        const ids = (el.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(Boolean);
        for (const id of ids) {
          assert.ok(root.querySelector(`[id="${id}"]`), `Dangling aria-describedby target #${id}`);
        }
      }
      // Every label[for] points to an existing control
      for (const lbl of Array.from(root.querySelectorAll('label[for]'))) {
        const targetId = lbl.getAttribute('for')!;
        assert.ok(root.querySelector(`[id="${targetId}"]`), `Orphaned <label for="${targetId}">`);
      }
      // Structured groups have role="group" + aria-labelledby resolving to existing label span
      for (const grp of Array.from(root.querySelectorAll('[role="group"][aria-labelledby]'))) {
        const lid = grp.getAttribute('aria-labelledby')!;
        assert.ok(root.querySelector(`[id="${lid}"]`), `Missing group label #${lid}`);
      }
    };

    // React ARIA
    const rCtrl = createToolFormController({
      tool: ariaTool,
      runtime: rt,
      initialValues: { items: [{ qty: 2 }], meta: { code: 'OK1' }, tags: ['t1'], attachment: '', tier: 'a' },
    });
    reactRoot = createRoot(container);
    await act(async () => {
      reactRoot!.render(React.createElement(ReactToolActionForm, { controller: rCtrl, descriptor: ariaDesc }));
    });
    checkAriaDom(container);
    const rFile = container.querySelector('#field-attachment') as HTMLInputElement;
    assert.equal(rFile.getAttribute('aria-describedby'), 'field-attachment-desc');
    await act(async () => {
      await rCtrl.validate();
    });
    assert.equal(rFile.getAttribute('aria-invalid'), 'true');
    checkAriaDom(container);

    act(() => {
      reactRoot!.unmount();
    });
    reactRoot = null;
    container.innerHTML = '';

    // Solid ARIA + slot aria-invalid syncing
    const sCtrl = createToolFormController({
      tool: ariaTool,
      runtime: rt,
      initialValues: { items: [{ qty: 2 }], meta: { code: 'OK1' }, tags: ['t1'], attachment: '', tier: 'a' },
    });
    const solidSlots: TaacComponentSlots<any> = {
      Input: (p) => {
        const el = win.document.createElement('input') as unknown as HTMLInputElement;
        el.id = p.id;
        el.type = p.type;
        el.value = p.value;
        el.addEventListener('input', () => p.onChange(el.value));
        return el;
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
        return sel;
      },
    };
    solidDispose = solidRender(
      () => SolidToolActionForm({ controller: sCtrl, descriptor: ariaDesc, components: solidSlots }),
      container
    );
    await waitForDom(() => container.querySelector('#field-attachment') !== null);
    checkAriaDom(container);

    sCtrl.setFieldValue('meta', { code: 'x' } as any);
    await sCtrl.validate();
    await waitForDom(() => container.querySelector('#field-meta\\.code')?.getAttribute('aria-invalid') === 'true');
    assert.equal(container.querySelector('#field-meta\\.code')?.getAttribute('aria-invalid'), 'true');
    assert.equal(container.querySelector('#field-attachment')?.getAttribute('aria-invalid'), 'true');
    checkAriaDom(container);
  });

  it('JTAC-29 & JTAC-40: verifies Solid zero-remount flow stability, 12-row re-indexing, compact Action ID, OutputView Card syncSlotTestId, camelCase style & SSR callbacks, end align, and receipt descriptor/onDismiss', async () => {
    // 1. Solid ToolActionFlow zero-remount across typing, preview->executing, and executed->undone + text-align: end
    let resolveExec!: (v: any) => void;
    const flowTool = defineTool({
      id: 'flow.stability',
      version: '1.0.0',
      summary: 'Flow stability check',
      mutates: true,
      input: z.object({ note: z.string().min(2) }),
      output: z.object({ status: z.string() }),
      execute: async () => ({ data: { status: 'OK' } }),
      goldenTests: [],
    });
    const flowDesc = toUiFormDescriptor(flowTool);
    const flowCtrl = createToolFormController({
      tool: flowTool,
      runtime: {
        dryRun: async () => ({
          canExecute: true,
          preconditionStateHash: 'pre-flow',
          dryRunApprovalToken: 'app-flow',
          summary: 'Ready',
          diff: { before: { note: 'old' }, after: { note: 'new' } },
        }),
        execute: () =>
          new Promise((res) => {
            resolveExec = res;
          }),
        undo: async () => ({ undone: true }),
      },
      initialValues: { note: 'ab' },
    });

    solidDispose = solidRender(
      () => SolidToolActionFlow({ controller: flowCtrl, descriptor: flowDesc, locale: 'ar', dir: 'rtl' }),
      container
    );
    await waitForDom(() => container.querySelector('#field-note') !== null);
    const step1Input = container.querySelector('#field-note') as HTMLInputElement;
    step1Input.focus();
    flowCtrl.setFieldValue('note', 'abc');
    await new Promise((r) => setTimeout(r, 20));
    assert.equal((container.querySelector('#field-note') as unknown) === step1Input, true, 'input node must not remount');
    assert.equal((win.document.activeElement as unknown) === step1Input, true, 'input must retain focus');

    await flowCtrl.dryRun();
    await waitForDom(() => container.querySelector('[data-testid="dry-run-diff-card"]') !== null);
    const diffCardNode = container.querySelector('[data-testid="dry-run-diff-card"]')!;
    const confirmBtnNode = container.querySelector('[data-testid="diff-confirm-btn"]') as HTMLButtonElement;
    const execPromise = flowCtrl.execute();
    await waitForDom(() => confirmBtnNode.textContent === 'جاري التطبيق...');
    assert.equal(container.querySelector('[data-testid="dry-run-diff-card"]') === diffCardNode, true, 'diff card must not remount on execute');
    assert.equal(container.querySelector('[data-testid="diff-confirm-btn"]') === confirmBtnNode, true, 'confirm button must not remount on execute');

    resolveExec({
      tenantId: 't1',
      callerId: 'u1',
      toolId: 'flow.stability',
      idempotencyKey: 'k1',
      inputHash: 'ih',
      outputHash: 'oh',
      data: { status: 'OK' },
      undoToken: 'undo-1',
      executedAtUnixMs: 1700000000000,
    });
    await execPromise;
    await waitForDom(() => container.querySelector('[data-testid="execution-receipt-bar"]') !== null);
    const receiptBarNode = container.querySelector('[data-testid="execution-receipt-bar"]')!;
    const resetWrapper = container.querySelector('[data-testid="flow-reset-btn"]')?.closest('div') as HTMLElement;
    assert.equal(resetWrapper.style.textAlign, 'end');
    assert.equal(container.querySelector('[data-testid="receipt-dismiss-btn"]') === null, true);

    await flowCtrl.undo();
    await waitForDom(() => flowCtrl.state.status === 'undone');
    assert.equal(container.querySelector('[data-testid="execution-receipt-bar"]') === receiptBarNode, true, 'receipt bar must not remount on undo');

    solidDispose();
    solidDispose = null;
    container.innerHTML = '';

    // 2. Solid 12-row re-indexing without items.1 vs items.10 collision
    const rowsTool = defineTool({
      id: 'rows.twelve',
      version: '1.0.0',
      summary: '12 rows check',
      mutates: false,
      input: z.object({
        items: z.array(z.object({ qty: z.number().min(1) })),
      }),
      output: z.object({ ok: z.boolean() }),
      execute: async () => ({ data: { ok: true } }),
      goldenTests: [],
    });
    const rowsCtrl = createToolFormController({
      tool: rowsTool,
      runtime: {
        dryRun: async () => ({ canExecute: true, preconditionStateHash: 'h', diff: null }),
        execute: async (id) => ({
          tenantId: 't',
          callerId: 'u',
          toolId: id,
          idempotencyKey: 'k',
          inputHash: 'i',
          outputHash: 'o',
          data: { ok: true },
          executedAtUnixMs: 1,
        }),
        undo: async () => ({}),
      },
      initialValues: {
        items: Array.from({ length: 12 }, (_, idx) => ({ qty: idx + 100 })),
      },
    });
    solidDispose = solidRender(
      () => SolidToolActionForm({ controller: rowsCtrl, descriptor: toUiFormDescriptor(rowsTool) }),
      container
    );
    await waitForDom(() => container.querySelector('[data-testid="array-row-items-11"]') !== null);
    (container.querySelector('[data-testid="array-remove-items-1"]') as HTMLButtonElement).click();
    await waitForDom(() => container.querySelector('[data-testid="array-row-items-11"]') === null);

    assert.equal(container.querySelectorAll('[data-testid^="array-row-items-"]').length, 11);
    assert.equal(container.querySelector('[data-testid="array-row-items-9"]') !== null, true);
    assert.equal(container.querySelector('[data-testid="array-row-items-10"]') !== null, true);
    assert.equal(container.querySelector('[id="field-items.00.qty"]') === null, true);
    const row9Qty = container.querySelector('[id="field-items.9.qty"]') as HTMLInputElement;
    assert.equal(row9Qty?.value, '110');
    const row10Qty = container.querySelector('[id="field-items.10.qty"]') as HTMLInputElement;
    assert.equal(row10Qty?.value, '111');
    row9Qty.value = '999';
    row9Qty.dispatchEvent(new win.Event('input', { bubbles: true }) as any);
    assert.equal((rowsCtrl.state.values.items as any[])[9].qty, 999);

    solidDispose();
    solidDispose = null;
    container.innerHTML = '';

    // 3. Solid ExecutionReceiptBar compact Action ID + descriptor fallback + onDismiss (EN/AR) + ToolOutputView Card slot syncSlotTestId
    let solidDismissCount = 0;
    const roDesc = toUiFormDescriptor(
      defineTool({
        id: 'audit.view',
        version: '1.0.0',
        summary: 'Read-only audit',
        mutates: false,
        input: z.object({}),
        output: z.object({ ok: z.boolean() }),
        execute: async () => ({ data: { ok: true } }),
        goldenTests: [],
      })
    );
    const receiptWithoutToolId = {
      tenantId: 't1',
      callerId: 'u1',
      toolId: '',
      idempotencyKey: 'ref-compact-1',
      inputHash: '112233445566778899',
      outputHash: '998877665544332211',
      data: { ok: true },
      undoToken: 'spurious-token',
      executedAtUnixMs: 1700000000000,
    };
    const noTestIdCardSlots: TaacComponentSlots<any> = {
      Card: (p) => {
        const div = win.document.createElement('div') as unknown as HTMLDivElement;
        div.setAttribute('data-custom-card', '1');
        if (typeof p.children === 'function') div.appendChild(p.children());
        else if (p.children) div.appendChild(p.children);
        return div;
      },
    };
    solidDispose = solidRender(
      () =>
        solidJsx(SolidExecutionReceiptBar, {
          descriptor: roDesc,
          receipt: receiptWithoutToolId as any,
          compact: true,
          locale: 'en',
          onDismiss: () => {
            solidDismissCount += 1;
          },
        }),
      container
    );
    await waitForDom(() => container.querySelector('[data-testid="receipt-dismiss-btn"]') !== null);
    assert.equal(solidDismissCount, 0, 'JSX 0-arg onDismiss must NOT fire on render');
    assert.equal(container.querySelector('[data-testid="receipt-undo-btn"]') === null, true);
    assert.ok(container.textContent?.includes('Action ID:'));
    assert.ok(container.textContent?.includes(roDesc.name));
    (container.querySelector('[data-testid="receipt-dismiss-btn"]') as HTMLButtonElement).click();
    assert.equal(solidDismissCount, 1);

    solidDispose();
    solidDispose = null;
    container.innerHTML = '';

    // React ExecutionReceiptBar descriptor + onDismiss + ToolOutputView Card slot syncSlotTestId
    let reactDismissCount = 0;
    reactRoot = createRoot(container);
    await act(async () => {
      reactRoot!.render(
        React.createElement(
          'div',
          null,
          React.createElement(ReactExecutionReceiptBar, {
            descriptor: roDesc,
            receipt: receiptWithoutToolId as any,
            compact: true,
            locale: 'ar',
            onDismiss: () => {
              reactDismissCount += 1;
            },
          }),
          React.createElement(ReactToolOutputView, {
            descriptor: { kind: 'kv', columns: [{ key: 'ok', label: 'OK' }] },
            data: { ok: true },
            components: {
              Card: (p) => React.createElement('section', { 'data-slot-card': 'react' }, p.children),
            },
          })
        )
      );
    });
    assert.equal(container.querySelector('[data-testid="receipt-undo-btn"]') === null, true);
    assert.equal(container.querySelector('[data-testid="receipt-dismiss-btn"]')?.textContent, 'إغلاق');
    (container.querySelector('[data-testid="receipt-dismiss-btn"]') as HTMLButtonElement).click();
    assert.equal(reactDismissCount, 1);
    assert.equal(container.querySelectorAll('[data-testid="tool-output-view"]').length, 1);
    assert.equal(
      container.querySelector('[data-testid="tool-output-view"]')?.getAttribute('data-slot-card'),
      'react'
    );

    act(() => {
      reactRoot!.unmount();
    });
    reactRoot = null;
    container.innerHTML = '';

    // Solid ToolOutputView syncSlotTestId with Card omitting testId
    solidDispose = solidRender(
      () =>
        SolidToolOutputView({
          descriptor: { kind: 'kv', columns: [{ key: 'ok', label: 'OK' }] },
          data: { ok: true },
          components: noTestIdCardSlots,
        }),
      container
    );
    await waitForDom(() => container.querySelector('[data-testid="tool-output-view"]') !== null);
    assert.equal(container.querySelectorAll('[data-testid="tool-output-view"]').length, 1);

    solidDispose();
    solidDispose = null;
    container.innerHTML = '';

    // 4. Solid jsx-runtime camelCase style normalization on client (static, reactive, h()) + SSR 0-arg callbacks
    const [bgSig, setBgSig] = createSignal('rgb(10, 20, 30)');
    solidDispose = solidRender(
      () => [
        solidJsx('div', {
          id: 'camel-jsx',
          style: { backgroundColor: 'rgb(1, 2, 3)', '--taac-custom': '8px' },
        }),
        solidJsx('div', {
          id: 'camel-reactive',
          style: () => ({ borderColor: bgSig() }),
        }),
        solidH('div', {
          id: 'camel-h',
          style: { fontSize: '15px' },
        }),
      ],
      container
    );
    const el1 = container.querySelector('#camel-jsx') as HTMLElement;
    const el2 = container.querySelector('#camel-reactive') as HTMLElement;
    const el3 = container.querySelector('#camel-h') as HTMLElement;
    assert.equal(el1.style.getPropertyValue('background-color'), 'rgb(1, 2, 3)');
    assert.equal(el1.style.getPropertyValue('--taac-custom'), '8px');
    assert.equal(el2.style.getPropertyValue('border-color'), 'rgb(10, 20, 30)');
    setBgSig('rgb(40, 50, 60)');
    assert.equal(el2.style.getPropertyValue('border-color'), 'rgb(40, 50, 60)');
    assert.equal(el3.style.getPropertyValue('font-size'), '15px');

    const ssrCallbackScript = `
      import assert from 'node:assert/strict';
      import { renderToString } from 'solid-js/web';
      import { jsx } from './dist/solid/jsx-runtime.js';

      let invokedOnRender = 0;
      function Probe(props) {
        assert.equal(typeof props.reset, 'function');
        assert.equal(typeof props.getLabel, 'function');
        assert.equal(typeof props.onDismiss, 'function');
        assert.equal(invokedOnRender, 0);
        return jsx('div', { 'data-lbl': props.getLabel(), children: props.children });
      }
      const html = renderToString(() =>
        jsx(Probe, {
          reset: () => { invokedOnRender += 1; },
          onDismiss: () => { invokedOnRender += 1; },
          getLabel: () => { invokedOnRender += 1; return 'ok'; },
          children: jsx('span', { children: 'hello' }),
        })
      );
      assert.equal(invokedOnRender, 1);
      assert.ok(html.includes('data-lbl="ok"'));
      assert.ok(html.includes('<span>hello</span>') || html.includes('<span >hello</span>'));
    `;
    execFileSync(process.execPath, ['--input-type=module', '-e', ssrCallbackScript], {
      cwd: PKG_DIR,
      stdio: 'pipe',
      encoding: 'utf8',
    });
  });

  it('JTAC-61: prevents interleaved dryRun -> execute -> dryRun2 wedging and clears lookupOptionsMap on descriptor swap', async () => {
    const toolA = defineTool({
      id: 'tool.alpha',
      version: '1.0.0',
      summary: 'Alpha tool',
      mutates: true,
      input: z.object({ customerId: z.string().min(1) }),
      output: z.object({ ok: z.boolean() }),
      execute: async () => ({ data: { ok: true } }),
      goldenTests: [],
    });
    const toolB = defineTool({
      id: 'tool.beta',
      version: '1.0.0',
      summary: 'Beta tool',
      mutates: false,
      input: z.object({ customerId: z.string().min(1) }),
      output: z.object({ ok: z.boolean() }),
      execute: async () => ({ data: { ok: true } }),
      goldenTests: [],
    });

    let dryRunCalls = 0;
    let releaseFirstDryRun!: (v: any) => void;
    const ctrl = createToolFormController({
      tool: toolA,
      initialValues: { customerId: 'C1' },
      runtime: {
        dryRun: () => {
          dryRunCalls += 1;
          if (dryRunCalls === 1) {
            return new Promise((res) => {
              releaseFirstDryRun = res;
            });
          }
          return Promise.resolve({
            canExecute: true,
            preconditionStateHash: 'pre-2',
            dryRunApprovalToken: 'tok-2',
            diff: null,
          });
        },
        execute: async (id) => ({
          tenantId: 't1',
          callerId: 'u1',
          toolId: id,
          idempotencyKey: 'k',
          inputHash: 'ih',
          outputHash: 'oh',
          data: { ok: true },
          executedAtUnixMs: 1,
        }),
        undo: async () => ({}),
      },
    });

    // Interleaved dryRun1 -> execute -> await dryRun1 -> dryRun2 MUST NOT wedge inFlightDryRun
    const p1 = ctrl.dryRun();
    await waitForDom(() => dryRunCalls === 1);
    const execRes = await ctrl.execute();
    assert.ok(execRes);
    releaseFirstDryRun({
      canExecute: true,
      preconditionStateHash: 'pre-1',
      diff: null,
    });
    assert.equal(await p1, null);
    ctrl.returnToEdit();
    const p2 = await ctrl.dryRun();
    assert.equal(dryRunCalls, 2);
    assert.equal(p2?.preconditionStateHash, 'pre-2');

    // React lookupOptionsMap reset when swapping from Tool A (with lookupToolId) to Tool B (without lookupToolId)
    const descA = {
      ...toUiFormDescriptor(toolA),
      fields: [{ ...toUiFormDescriptor(toolA).fields[0]!, type: 'select' as const, lookupToolId: 'cust.list' }],
    };
    const descB = {
      ...toUiFormDescriptor(toolB),
      fields: [{ ...toUiFormDescriptor(toolB).fields[0]!, type: 'select' as const, options: [{ value: 'B1', label: 'Beta One' }] }],
    };
    const lookupRt: ToolRuntimeClient = {
      dryRun: async () => ({ canExecute: true, preconditionStateHash: 'h', diff: null }),
      execute: async (id) => ({
        tenantId: 't',
        callerId: 'u',
        toolId: id,
        idempotencyKey: 'k',
        inputHash: 'i',
        outputHash: 'o',
        data: [{ id: 'A1', name: 'Alpha One' }],
        executedAtUnixMs: 1,
      }),
      undo: async () => ({}),
    };

    const ctrlA = createToolFormController({ tool: toolA, runtime: lookupRt });
    const ctrlB = createToolFormController({ tool: toolB, runtime: lookupRt });
    reactRoot = createRoot(container);
    await act(async () => {
      reactRoot!.render(React.createElement(ReactToolActionForm, { controller: ctrlA, descriptor: descA }));
      await new Promise((r) => setTimeout(r, 20));
    });
    assert.ok(container.querySelector('#field-customerId')?.innerHTML.includes('Alpha One'));

    await act(async () => {
      reactRoot!.render(React.createElement(ReactToolActionForm, { controller: ctrlB, descriptor: descB }));
      await new Promise((r) => setTimeout(r, 20));
    });
    const selBHtml = container.querySelector('#field-customerId')?.innerHTML ?? '';
    assert.equal(selBHtml.includes('Alpha One'), false);
    assert.equal(selBHtml.includes('Beta One'), true);

    act(() => {
      reactRoot!.unmount();
    });
    reactRoot = null;
    container.innerHTML = '';

    // Solid lookupOptionsMap reset when descriptor/controller signals change
    const [activeDesc, setActiveDesc] = createSignal<any>(descA);
    const [activeCtrl, setActiveCtrl] = createSignal<any>(ctrlA);
    solidDispose = solidRender(
      () =>
        SolidToolActionForm({
          get descriptor() {
            return activeDesc();
          },
          get controller() {
            return activeCtrl();
          },
        } as any),
      container
    );
    await waitForDom(() => (container.querySelector('#field-customerId')?.innerHTML ?? '').includes('Alpha One'));
    setActiveCtrl(ctrlB);
    setActiveDesc(descB);
    await waitForDom(() => !(container.querySelector('#field-customerId')?.innerHTML ?? '').includes('Alpha One'));
    assert.equal((container.querySelector('#field-customerId')?.innerHTML ?? '').includes('Alpha One'), false);
    assert.equal((container.querySelector('#field-customerId')?.innerHTML ?? '').includes('Beta One'), true);
  });
});
