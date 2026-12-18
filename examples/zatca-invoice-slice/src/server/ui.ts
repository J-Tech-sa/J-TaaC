/**
 * J-Tech Tools-as-a-Core (J-TaaC) — ZATCA Invoice Slice
 * 70/20/10 Human Auto-UI Dashboard
 *
 * Visual Token Contract: 70/20/10 Visual Tokens, 0 external CDN calls.
 * Pointer-First Interaction: Zero Keyboard Shortcuts (0 <kbd>, 0 shortcut badges, 0 keydown listeners).
 * Single-Focus Surface: 1 primary CTA per form, 0 undo on read-only tools.
 * Plain-Language UI Copy: Outcome-first copy (0 forbidden jargon: AST, Zod, Tarjan, Myers diff, QVAC, SIMD, DDL).
 * English Latin brand names: J-Tech, J-Agent, J-Star, J-TaaC.
 */

import { Hono } from 'hono';
import type { Runtime, ToolDefinition } from '@j-tech-sa/taac';
import {
  DEFAULT_TAAC_THEME,
  toTaacThemeCssVars,
  type TaacUiTheme,
  toUiFormDescriptor,
  type UiFormDescriptor,
  type UiFieldDescriptor,
} from '@j-tech-sa/taac-ui';
import { ZATCA_DOMAIN_TOOLS } from '../registry.ts';

export interface ZatcaUiServerOptions {
  basePath?: string;
  title?: string;
  apiUrl?: string;
  theme?: TaacUiTheme | undefined;
  dir?: 'ltr' | 'rtl' | undefined;
  lang?: string | undefined;
}

function getToolCtaLabel(toolId: string): string {
  switch (toolId) {
    case 'customer.register':
      return 'Preview & Register Customer';
    case 'customer.lookup':
      return 'Find Customer Record';
    case 'invoice.issueZatca':
      return 'Preview & Issue Tax Invoice';
    case 'invoice.applyDiscount':
      return 'Preview & Apply Discount';
    case 'ledger.exportAuditSummary':
      return 'Generate Audit Summary';
    default:
      return 'Execute Action';
  }
}

function stripTrailingSlashes(value: string): string {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === 0x2f) {
    end--;
  }
  return end === value.length ? value : value.slice(0, end);
}

function isHtmlTagWs(code: number): boolean {
  return code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d || code === 0x0c;
}

function isAsciiAlphaNum(code: number): boolean {
  return (
    (code >= 0x41 && code <= 0x5a) || // A-Z
    (code >= 0x61 && code <= 0x7a) || // a-z
    (code >= 0x30 && code <= 0x39) // 0-9
  );
}

function toLowerAscii(code: number): number {
  return code >= 0x41 && code <= 0x5a ? code + 0x20 : code;
}

function toLowerAsciiString(input: string): string {
  let out = '';
  let changed = false;
  let last = 0;
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i);
    if (code >= 0x41 && code <= 0x5a) {
      changed = true;
      out += input.slice(last, i) + String.fromCharCode(code + 0x20);
      last = i + 1;
    }
  }
  return changed ? out + input.slice(last) : input;
}

function isCssWsChar(ch: string): boolean {
  const code = ch.charCodeAt(0);
  if (code === 0x20 || code === 0x09 || code === 0x0d || code === 0x0a || code === 0x0b || code === 0x0c) {
    return true;
  }
  if (code < 0x80) return false;
  return ch.trim().length === 0;
}

function matchTagNameAt(input: string, pos: number, lowerTag: 'script' | 'style'): number {
  const tagLen = lowerTag.length;
  if (pos + tagLen > input.length) return -1;
  for (let i = 0; i < tagLen; i++) {
    if (toLowerAscii(input.charCodeAt(pos + i)) !== lowerTag.charCodeAt(i)) {
      return -1;
    }
  }
  const nextPos = pos + tagLen;
  if (nextPos < input.length && isAsciiAlphaNum(input.charCodeAt(nextPos))) {
    return -1;
  }
  return nextPos;
}

/**
 * Finds the end index (exclusive) of the next closing `</script...>` tag (including malformed
 * variants such as `</script\t\n bar>`), or returns `input.length` if unclosed.
 */
function findClosingScriptTagEnd(input: string, from: number): number {
  const len = input.length;
  let scan = from;
  while (scan < len) {
    const lt = input.indexOf('<', scan);
    if (lt === -1) return len;
    let p = lt + 1;
    while (p < len && isHtmlTagWs(input.charCodeAt(p))) p++;
    if (p < len && input.charCodeAt(p) === 0x2f) {
      p++;
      while (p < len && isHtmlTagWs(input.charCodeAt(p))) p++;
      const afterName = matchTagNameAt(input, p, 'script');
      if (afterName !== -1) {
        const gt = input.indexOf('>', afterName);
        return gt === -1 ? len : gt + 1;
      }
    }
    scan = lt + 1;
  }
  return len;
}

interface TagCandidate {
  readonly outIdx: number;
  stage: 0 | 1 | 2;
  isClosing: boolean;
  prefix: string;
}

/**
 * Single-pass, strictly linear O(N) stack-backed stripper removing `<script...>...</script...>`
 * spans (including `</script\t\n bar>` variants) and `<style...>` / `</style...>` / stray
 * `</script...>` tags across arbitrary nesting depths.
 */
function stripScriptAndStyleSpans(input: string): string {
  const len = input.length;
  const out: string[] = [];
  const ltStack: TagCandidate[] = [];
  let cursor = 0;

  while (cursor < len) {
    if (ltStack.length === 0) {
      const lt = input.indexOf('<', cursor);
      if (lt === -1) {
        out.push(input.slice(cursor));
        break;
      }
      if (lt > cursor) {
        out.push(input.slice(cursor, lt));
      }
      ltStack.push({ outIdx: out.length, stage: 0, isClosing: false, prefix: '' });
      out.push('<');
      cursor = lt + 1;
      continue;
    }

    const chCode = input.charCodeAt(cursor);
    const top = ltStack[ltStack.length - 1]!;

    if (top.stage === 2 && (top.prefix === 'script' || top.prefix === 'style')) {
      if (isAsciiAlphaNum(chCode)) {
        ltStack.length = 0;
        out.push(input[cursor]!);
        cursor++;
        continue;
      }
      out.length = top.outIdx;
      ltStack.pop();
      if (top.prefix === 'script' && !top.isClosing) {
        const openGt = input.indexOf('>', cursor);
        if (openGt === -1) {
          cursor = len;
          break;
        }
        cursor = findClosingScriptTagEnd(input, openGt + 1);
      } else {
        const gt = input.indexOf('>', cursor);
        cursor = gt === -1 ? len : gt + 1;
      }
      continue;
    }

    if (chCode === 0x3c /* < */) {
      ltStack.push({ outIdx: out.length, stage: 0, isClosing: false, prefix: '' });
      out.push('<');
      cursor++;
      continue;
    }

    if (top.stage === 0) {
      if (isHtmlTagWs(chCode)) {
        out.push(input[cursor]!);
        cursor++;
        continue;
      }
      if (chCode === 0x2f /* / */) {
        top.stage = 1;
        top.isClosing = true;
        out.push('/');
        cursor++;
        continue;
      }
      if (toLowerAscii(chCode) === 0x73 /* s */) {
        top.stage = 2;
        top.prefix = 's';
        out.push(input[cursor]!);
        cursor++;
        continue;
      }
      ltStack.length = 0;
      out.push(input[cursor]!);
      cursor++;
      continue;
    }

    if (top.stage === 1) {
      if (isHtmlTagWs(chCode)) {
        out.push(input[cursor]!);
        cursor++;
        continue;
      }
      if (toLowerAscii(chCode) === 0x73 /* s */) {
        top.stage = 2;
        top.prefix = 's';
        out.push(input[cursor]!);
        cursor++;
        continue;
      }
      ltStack.length = 0;
      out.push(input[cursor]!);
      cursor++;
      continue;
    }

    const nextPrefix = top.prefix + String.fromCharCode(toLowerAscii(chCode));
    if ('script'.startsWith(nextPrefix) || 'style'.startsWith(nextPrefix)) {
      top.prefix = nextPrefix;
      out.push(input[cursor]!);
      cursor++;
    } else {
      ltStack.length = 0;
      out.push(input[cursor]!);
      cursor++;
    }
  }

  while (ltStack.length > 0) {
    const top = ltStack[ltStack.length - 1]!;
    if (top.stage === 2 && (top.prefix === 'script' || top.prefix === 'style')) {
      out.length = top.outIdx;
      ltStack.pop();
    } else {
      break;
    }
  }

  return out.join('');
}

/**
 * Linear O(N) replacement for `<fnLower>\s*\([^)]*\)` (e.g. `url(...)`, `expression(...)`)
 * avoiding quadratic rescanning on repeated unclosed `(` sequences.
 */
function stripCssCallLinear(input: string, fnLower: string, replacement: string): string {
  const lastClose = input.lastIndexOf(')');
  if (lastClose === -1) return input;
  const lower = toLowerAsciiString(input);
  const fnLen = fnLower.length;
  const len = input.length;
  let out = '';
  let cursor = 0;

  while (cursor < len) {
    const idx = lower.indexOf(fnLower, cursor);
    if (idx === -1 || idx >= lastClose) {
      out += input.slice(cursor);
      break;
    }
    let p = idx + fnLen;
    while (p < len && isCssWsChar(input[p]!)) {
      p++;
    }
    if (p < lastClose && input.charCodeAt(p) === 0x28 /* ( */) {
      const close = input.indexOf(')', p + 1);
      if (close !== -1) {
        out += input.slice(cursor, idx) + replacement;
        cursor = close + 1;
        continue;
      }
    }
    out += input.slice(cursor, p);
    cursor = p;
  }

  return out;
}

function sanitizeEmbeddedCss(css: string): string {
  let out = String(css ?? '').replace(/\u0000/g, '');
  let prev: string;
  do {
    prev = out;
    out = stripScriptAndStyleSpans(out);
    out = out.replace(/@import\b[^;\n]*;?/gi, ' ');
    out = stripCssCallLinear(out, 'url', 'none');
    out = stripCssCallLinear(out, 'expression', 'none');
    out = out.replace(/[<>]/g, '');
  } while (out !== prev);
  return out;
}

function escapeHtml(str: unknown): string {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

function renderArrayRowHtml(field: UiFieldDescriptor): string {
  const itemField = field.items;
  if (itemField?.type === 'object' && itemField.fields && itemField.fields.length > 0) {
    const subInputsHtml = itemField.fields
      .map((sub) => {
        const subName = escapeHtml(sub.name);
        const subLabel = escapeHtml(sub.label);
        const reqMark = sub.required ? '<span class="taac-required-marker">*</span>' : '';
        const reqAttr = sub.required ? 'required' : '';
        const piiAttr = sub.isPii ? 'data-pii="true"' : '';
        const placeholder = escapeHtml(sub.maskedPlaceholder || sub.placeholder || '');
        const defVal = sub.defaultValue !== undefined ? escapeHtml(sub.defaultValue) : '';

        let controlHtml: string;
        if (sub.type === 'number') {
          const minAttr = sub.constraints?.min !== undefined ? `min="${sub.constraints.min}"` : '';
          const maxAttr = sub.constraints?.max !== undefined ? `max="${sub.constraints.max}"` : '';
          const stepAttr = sub.constraints?.step !== undefined ? `step="${sub.constraints.step}"` : '';
          controlHtml = `<input type="number" class="taac-input" data-sub-field="${subName}" data-sub-type="number" ${piiAttr} placeholder="${placeholder}" value="${defVal}" ${minAttr} ${maxAttr} ${stepAttr} ${reqAttr} />`;
        } else if (sub.type === 'boolean') {
          const isSubChecked = sub.defaultValue === true || sub.defaultValue === 'true';
          controlHtml = `<label class="taac-checkbox-label"><input type="checkbox" class="taac-checkbox" data-sub-field="${subName}" data-sub-type="boolean" ${isSubChecked ? 'checked' : ''} /><span class="taac-checkbox-text">${subLabel}</span></label>`;
        } else if (sub.type === 'select' && sub.options && sub.options.length > 0) {
          const opts = sub.options
            .map((opt) => `<option value="${escapeHtml(opt.value)}">${escapeHtml(opt.label)}</option>`)
            .join('');
          controlHtml = `<select class="taac-select" data-sub-field="${subName}" data-sub-type="select" ${reqAttr}>${opts}</select>`;
        } else {
          controlHtml = `<input type="text" class="taac-input" data-sub-field="${subName}" data-sub-type="string" ${piiAttr} placeholder="${placeholder}" value="${defVal}" ${reqAttr} />`;
        }

        return `<div class="taac-array-cell"><span class="taac-sub-label">${subLabel} ${reqMark}</span>${controlHtml}</div>`;
      })
      .join('');

    return `<div class="taac-array-row">${subInputsHtml}<div class="taac-array-row-actions"><button type="button" class="taac-btn taac-btn-secondary taac-array-remove-btn" data-array-remove="true">Remove</button></div></div>`;
  }

  const primType = itemField?.type === 'number' ? 'number' : 'text';
  const primPlaceholder = escapeHtml(itemField?.placeholder || field.placeholder || '');
  return `<div class="taac-array-row"><div class="taac-array-cell"><input type="${primType}" class="taac-input" data-array-item-input="true" data-sub-type="${primType}" placeholder="${primPlaceholder}" /></div><div class="taac-array-row-actions"><button type="button" class="taac-btn taac-btn-secondary taac-array-remove-btn" data-array-remove="true">Remove</button></div></div>`;
}

function renderFieldInput(field: UiFieldDescriptor): string {
  const name = escapeHtml(field.name);
  const placeholder = escapeHtml(field.maskedPlaceholder || field.placeholder || '');
  const isRequired = field.required ? 'required' : '';
  const piiAttr = field.isPii ? 'data-pii="true"' : '';
  const defaultValue = field.defaultValue !== undefined ? escapeHtml(field.defaultValue) : '';

  if (field.type === 'array') {
    const itemType = escapeHtml(field.items?.type ?? 'string');
    const rowHtml = renderArrayRowHtml(field);
    const initialRowHtml = field.required ? rowHtml : '';
    return `
      <div class="taac-array-container" id="array-${name}" role="group" aria-labelledby="label-${name}" data-array-field="${name}" data-item-type="${itemType}" data-required="${field.required}" data-row-template="${escapeHtml(rowHtml)}">
        <input type="hidden" id="field-${name}" name="${name}" data-array-fallback="${name}" value="" />
        <div class="taac-array-rows" id="array-rows-${name}">${initialRowHtml}</div>
        <div class="taac-array-controls">
          <button type="button" class="taac-btn taac-btn-secondary taac-array-add-btn" data-array-add="${name}">+ Add Item</button>
        </div>
      </div>
    `;
  }

  if (field.type === 'number') {
    const minAttr = field.constraints?.min !== undefined ? `min="${field.constraints.min}"` : '';
    const maxAttr = field.constraints?.max !== undefined ? `max="${field.constraints.max}"` : '';
    const stepAttr = field.constraints?.step !== undefined ? `step="${field.constraints.step}"` : '';
    return `<input type="number" class="taac-input" id="field-${name}" name="${name}" ${piiAttr} placeholder="${placeholder}" value="${defaultValue}" ${minAttr} ${maxAttr} ${stepAttr} ${isRequired} />`;
  }

  if (field.type === 'boolean') {
    const isChecked = field.defaultValue === true || field.defaultValue === 'true';
    return `
      <label class="taac-checkbox-label">
        <input type="checkbox" class="taac-checkbox" id="field-${name}" name="${name}" ${isChecked ? 'checked' : ''} />
        <span class="taac-checkbox-text">${escapeHtml(field.label)}</span>
      </label>
    `;
  }

  if (field.type === 'select' && field.options && field.options.length > 0) {
    const optionsHtml = field.options
      .map(
        (opt) =>
          `<option value="${escapeHtml(opt.value)}">${escapeHtml(opt.label)}</option>`
      )
      .join('');
    return `<select class="taac-select" id="field-${name}" name="${name}" ${isRequired}>${optionsHtml}</select>`;
  }

  return `<input type="text" class="taac-input" id="field-${name}" name="${name}" ${piiAttr} placeholder="${placeholder}" value="${defaultValue}" ${isRequired} />`;
}

function renderFieldGroup(field: UiFieldDescriptor): string {
  const name = escapeHtml(field.name);
  const label = escapeHtml(field.label);
  const requiredMarker = field.required ? '<span class="taac-required-marker">*</span>' : '';
  const piiBadge = field.isPii
    ? `<span class="taac-pii-badge">Saudi PDPL Protected</span>`
    : '';
  const description = field.description
    ? `<div class="taac-field-desc">${escapeHtml(field.description)}</div>`
    : '';
  const groupSpanClass = field.type === 'array' ? ' taac-form-group-full' : '';
  const labelHtml =
    field.type === 'array'
      ? `<span class="taac-label" id="label-${name}">${label} ${requiredMarker}</span>`
      : `<label class="taac-label" for="field-${name}">${label} ${requiredMarker}</label>`;

  return `
    <div class="taac-form-group${groupSpanClass}" id="group-${name}">
      <div class="taac-label-row">
        ${labelHtml}
        ${piiBadge}
      </div>
      ${renderFieldInput(field)}
      ${description}
    </div>
  `;
}

function renderToolForm(descriptor: UiFormDescriptor, index: number): string {
  const toolId = escapeHtml(descriptor.toolId);
  const name = escapeHtml(descriptor.name);
  const summary = escapeHtml(descriptor.summary);
  const ctaLabel = escapeHtml(getToolCtaLabel(descriptor.toolId));
  const activeClass = index === 0 ? 'taac-tab-pane-active' : '';
  const hiddenAttr = index === 0 ? '' : ' hidden';

  const riskBadgeClass = `taac-risk-${descriptor.riskLevel}`;
  const riskBadgeLabel =
    descriptor.riskLevel.charAt(0).toUpperCase() + descriptor.riskLevel.slice(1) + ' Risk';

  const fieldsHtml = descriptor.fields.map(renderFieldGroup).join('\n');

  return `
    <section class="taac-tab-pane ${activeClass}" id="pane-${toolId}" role="tabpanel" aria-labelledby="tab-${toolId}"${hiddenAttr}>
      <div class="taac-pane-header">
        <div class="taac-title-wrap">
          <h2 class="taac-pane-title">${name}</h2>
          <div class="taac-badges-row">
            <span class="taac-badge ${riskBadgeClass}">${riskBadgeLabel}</span>
            <span class="taac-badge taac-role-badge">Role: ${escapeHtml(descriptor.minRole)}</span>
            ${descriptor.mutates ? '<span class="taac-badge taac-mutate-badge">Reversible Action</span>' : '<span class="taac-badge taac-readonly-badge">Read-Only</span>'}
          </div>
        </div>
        <p class="taac-pane-summary">${summary}</p>
      </div>

      <form class="taac-tool-form" id="form-${toolId}" data-tool-id="${toolId}" data-mutates="${descriptor.mutates}">
        <div class="taac-fields-grid">
          ${fieldsHtml}
        </div>

        <div class="taac-form-actions">
          <button type="submit" class="taac-btn taac-btn-primary" id="btn-submit-${toolId}">
            ${ctaLabel}
          </button>
        </div>
      </form>

      <div class="taac-feedback-container" id="feedback-${toolId}">
        <!-- Dynamic Preview Card (Mutating tools) -->
        <div class="taac-diff-card" id="diff-${toolId}" hidden>
          <div class="taac-card-header">
            <div class="taac-card-title-group">
              <span class="taac-dot taac-dot-brand" aria-hidden="true"></span>
              <h3 class="taac-card-title">Review Proposed Changes</h3>
            </div>
            <span class="taac-badge taac-badge-preview">Preview Verified</span>
          </div>
          <div class="taac-card-body" id="diff-content-${toolId}"></div>
          <div class="taac-card-actions">
            <button type="button" class="taac-btn taac-btn-secondary" id="btn-cancel-${toolId}">
              Back to Edit
            </button>
            <button type="button" class="taac-btn taac-btn-primary" id="btn-confirm-${toolId}">
              Confirm &amp; Apply
            </button>
          </div>
        </div>

        <!-- Verified Receipt -->
        <div class="taac-receipt-card" id="receipt-${toolId}" hidden>
          <div class="taac-card-header">
            <div class="taac-card-title-group">
              <span class="taac-dot taac-dot-ok" aria-hidden="true"></span>
              <h3 class="taac-card-title">Verified Receipt</h3>
            </div>
            <span class="taac-badge taac-badge-success" id="receipt-status-${toolId}">Completed</span>
          </div>
          <div class="taac-card-body" id="receipt-content-${toolId}"></div>
          ${
            descriptor.mutates
              ? `<div class="taac-card-actions">
                  <button type="button" class="taac-btn taac-btn-undo" id="btn-undo-${toolId}">
                    Undo Action
                  </button>
                </div>`
              : ''
          }
        </div>

        <!-- Error Card -->
        <div class="taac-error-card" id="error-${toolId}" hidden>
          <div class="taac-card-header">
            <div class="taac-card-title-group">
              <span class="taac-dot taac-dot-crit" aria-hidden="true"></span>
              <h3 class="taac-card-title">Action Unsuccessful</h3>
            </div>
            <span class="taac-badge taac-badge-error">Error</span>
          </div>
          <div class="taac-card-body" id="error-content-${toolId}"></div>
        </div>
      </div>
    </section>
  `;
}

/**
 * Generates the complete, zero-dependency 70/20/10 HTML dashboard.
 */
export function generateDashboardHtml(
  runtime?: Runtime<any>,
  options?: ZatcaUiServerOptions
): string {
  const tools = (runtime?.registry?.listTools() ?? ZATCA_DOMAIN_TOOLS) as ToolDefinition[];
  const descriptors = tools.map((tool) => toUiFormDescriptor(tool));

  const activeTheme = options?.theme ?? DEFAULT_TAAC_THEME;
  const docDir = options?.dir === 'rtl' ? 'rtl' : 'ltr';
  const docLang = escapeHtml(options?.lang ?? (docDir === 'rtl' ? 'ar' : 'en'));
  const themeCssVars = sanitizeEmbeddedCss(activeTheme.cssVars ?? toTaacThemeCssVars(activeTheme));
  const pageTitle = options?.title ?? 'J-Tech Saudi ZATCA Phase-2 Invoicing Dashboard';
  const apiBase = stripTrailingSlashes(options?.apiUrl ?? options?.basePath ?? '/taac');
  const safeApiBaseJs = JSON.stringify(apiBase)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');

  const tabsNavHtml = descriptors
    .map((desc, i) => {
      const toolId = escapeHtml(desc.toolId);
      const activeClass = i === 0 ? 'taac-tab-btn-active' : '';
      const ariaSelected = i === 0 ? 'true' : 'false';
      const marker = desc.mutates ? 'mut' : 'view';
      const pillLabel = desc.mutates ? 'Action' : 'View';
      return `
        <button type="button" role="tab" id="tab-${toolId}" aria-selected="${ariaSelected}" aria-controls="pane-${toolId}" class="taac-tab-btn ${activeClass}" data-tab="pane-${toolId}">
          <span class="taac-tab-name">${escapeHtml(desc.name)}</span>
          <span class="taac-tab-pill taac-tab-pill-${marker}">${pillLabel}</span>
        </button>
      `;
    })
    .join('\n');

  const panesHtml = descriptors.map((desc, i) => renderToolForm(desc, i)).join('\n');

  return `<!DOCTYPE html>
<html lang="${docLang}" dir="${docDir}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(pageTitle)}</title>
  <style>
    ${themeCssVars}

    * {
      box-sizing: border-box;
      margin: 0;
      padding: 0;
    }

    html, body {
      overflow-x: hidden;
    }

    body {
      background-color: var(--jt-bg, var(--jd-bg, var(--taac-bg-void-dark)));
      color: var(--jt-ink, var(--jd-text, var(--taac-text-primary)));
      font-family: var(--jt-font-sans, var(--jd-font-sans, var(--taac-font-ui)));
      font-size: 15px;
      line-height: 1.5;
      min-height: 100vh;
      display: flex;
      flex-direction: column;
    }

    [dir="rtl"] body {
      font-family: var(--jt-font-ar, var(--jd-font-ar, var(--taac-font-arabic, var(--taac-font-ui))));
    }

    [hidden],
    .taac-btn[hidden],
    .taac-tab-pane[hidden],
    .taac-diff-card[hidden],
    .taac-receipt-card[hidden],
    .taac-error-card[hidden] {
      display: none;
    }

    /* Container */
    .taac-app-container {
      max-width: 1140px;
      margin: 0 auto;
      padding: 32px 24px 64px;
      width: 100%;
    }

    /* Header */
    .taac-header {
      border-bottom: 1px solid var(--jt-border, var(--jd-border, var(--taac-border-slate)));
      padding-bottom: 24px;
      margin-bottom: 32px;
    }

    .taac-brand-badge {
      display: inline-block;
      font-size: 11px;
      font-weight: 700;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      color: var(--jt-brand, var(--jd-accent, var(--taac-accent)));
      background: var(--jt-brand-tint, var(--jd-accent-subtle, var(--taac-bg-subtle)));
      border: 1px solid var(--jt-border, var(--jd-border, var(--taac-border)));
      border-radius: 4px;
      padding: 3px 8px;
      margin-bottom: 12px;
    }

    .taac-main-title {
      font-size: 26px;
      font-weight: 700;
      color: var(--jt-ink, var(--jd-text, var(--taac-text-primary)));
      letter-spacing: -0.02em;
      margin-bottom: 8px;
    }

    .taac-main-subtitle {
      color: var(--jt-ink-2, var(--jd-text-secondary, var(--taac-text-secondary)));
      font-size: 14px;
      max-width: 760px;
    }

    [dir="rtl"] .taac-brand-badge,
    [dir="rtl"] .taac-main-title {
      letter-spacing: normal;
    }

    [dir="rtl"] pre,
    [dir="rtl"] code,
    [dir="rtl"] .taac-card-body {
      direction: ltr;
      unicode-bidi: isolate;
      text-align: left;
    }

    :focus-visible {
      outline: 2px solid var(--jt-brand, var(--jd-accent, var(--taac-accent)));
      outline-offset: 2px;
    }

    /* Tabs Bar */
    .taac-tabs-bar {
      display: flex;
      gap: 8px;
      border-bottom: 1px solid var(--jt-border, var(--jd-border, var(--taac-border-slate)));
      padding-bottom: 8px;
      margin-bottom: 24px;
      overflow-x: auto;
    }

    .taac-tab-btn {
      background: transparent;
      border: 1px solid transparent;
      color: var(--jt-ink-2, var(--jd-text-secondary, var(--taac-text-secondary)));
      font-family: inherit;
      font-size: 13px;
      font-weight: 600;
      padding: 6px 14px;
      min-height: var(--jt-tab-h, var(--jd-target-min, 36px));
      border-radius: 6px;
      cursor: pointer;
      display: flex;
      align-items: center;
      gap: 8px;
      white-space: nowrap;
      transition: all 0.15s ease;
    }

    .taac-tab-btn:hover {
      background: var(--jt-surface-2, var(--jd-bg-subtle, var(--taac-surface-slate)));
      color: var(--jt-ink, var(--jd-text, var(--taac-text-primary)));
    }

    .taac-tab-btn-active {
      background: var(--jt-active, var(--jd-surface-elevated, var(--taac-surface-slate)));
      border-color: var(--jt-brand, var(--jd-accent, var(--taac-signal-cyan)));
      color: var(--jt-ink, var(--jd-text, var(--taac-signal-cyan)));
    }

    .taac-tab-pill {
      font-family: var(--jt-font-mono, var(--jd-font-mono, var(--taac-font-mono)));
      font-size: 11px;
      padding: 1px 6px;
      border-radius: 3px;
    }

    .taac-tab-pill-mut {
      background: var(--jt-warn-soft, color-mix(in srgb, var(--taac-status-warning) 15%, transparent));
      color: var(--jt-warn, var(--jd-warning, var(--taac-status-warning)));
    }

    .taac-tab-pill-view {
      background: var(--jt-brand-tint, var(--jd-accent-subtle, var(--taac-bg-subtle)));
      color: var(--jt-brand, var(--jd-accent, var(--taac-accent)));
      border: 1px solid var(--jt-border, var(--jd-border, var(--taac-border)));
    }

    /* Tab Panes */
    .taac-tab-pane {
      display: none;
      background: var(--jt-surface, var(--jd-surface, var(--taac-surface, var(--taac-bg-deep-void))));
      border: 1px solid var(--jt-border, var(--jd-border, var(--taac-border-slate)));
      border-radius: 8px;
      padding: 28px;
    }

    .taac-tab-pane-active {
      display: block;
    }

    .taac-pane-header {
      border-bottom: 1px solid var(--jt-border, var(--jd-border, var(--taac-border-slate)));
      padding-bottom: 20px;
      margin-bottom: 24px;
    }

    .taac-title-wrap {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 16px;
      flex-wrap: wrap;
      margin-bottom: 8px;
    }

    .taac-pane-title {
      font-size: 20px;
      font-weight: 700;
      color: var(--jt-ink, var(--jd-text, var(--taac-text-primary)));
    }

    .taac-pane-summary {
      font-size: 14px;
      color: var(--jt-ink-2, var(--jd-text-secondary, var(--taac-text-secondary)));
    }

    /* Badges */
    .taac-badges-row {
      display: flex;
      align-items: center;
      gap: 8px;
    }

    .taac-badge {
      font-size: 11px;
      font-weight: 600;
      padding: 3px 8px;
      border-radius: 4px;
      display: inline-flex;
      align-items: center;
    }

    .taac-risk-low {
      background: var(--jt-ok-soft, color-mix(in srgb, var(--taac-status-success) 12%, transparent));
      color: var(--jt-ok, var(--jd-success, var(--taac-status-success)));
      border: 1px solid color-mix(in srgb, var(--taac-status-success) 28%, transparent);
    }

    .taac-risk-medium {
      background: var(--jt-warn-soft, color-mix(in srgb, var(--taac-status-warning) 12%, transparent));
      color: var(--jt-warn, var(--jd-warning, var(--taac-status-warning)));
      border: 1px solid color-mix(in srgb, var(--taac-status-warning) 28%, transparent);
    }

    .taac-risk-high, .taac-risk-critical {
      background: var(--jt-crit-soft, color-mix(in srgb, var(--taac-status-error) 12%, transparent));
      color: var(--jt-crit, var(--jd-danger, var(--taac-status-error)));
      border: 1px solid color-mix(in srgb, var(--taac-status-error) 28%, transparent);
    }

    .taac-role-badge {
      background: var(--jt-surface-2, var(--jd-bg-subtle, var(--taac-surface-slate)));
      color: var(--jt-ink-2, var(--jd-text-secondary, var(--taac-text-secondary)));
      border: 1px solid var(--jt-border, var(--jd-border, var(--taac-border-slate)));
    }

    .taac-mutate-badge {
      background: var(--jt-warn-soft, color-mix(in srgb, var(--taac-status-warning) 12%, transparent));
      color: var(--jt-warn, var(--jd-warning, var(--taac-status-warning)));
      border: 1px solid color-mix(in srgb, var(--taac-status-warning) 28%, transparent);
    }

    .taac-readonly-badge {
      background: var(--jt-brand-tint, var(--jd-accent-subtle, var(--taac-bg-subtle)));
      color: var(--jt-brand, var(--jd-accent, var(--taac-accent)));
      border: 1px solid var(--jt-border, var(--jd-border, var(--taac-border)));
    }

    .taac-pii-badge {
      font-size: 10px;
      font-weight: 600;
      background: var(--jt-brand-tint, var(--jd-accent-subtle, var(--taac-bg-subtle)));
      color: var(--jt-brand, var(--jd-accent, var(--taac-accent)));
      border: 1px solid var(--jt-border, var(--jd-border, var(--taac-border)));
      border-radius: 3px;
      padding: 1px 6px;
    }

    .taac-required-marker {
      color: var(--jt-crit, var(--jd-danger, var(--taac-status-error)));
      margin-inline-start: 2px;
    }

    /* Form Grid */
    .taac-fields-grid {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(min(100%, 260px), 1fr));
      gap: 20px;
      margin-bottom: 24px;
    }

    .taac-form-group {
      display: flex;
      flex-direction: column;
      gap: 6px;
      min-width: 0;
    }

    .taac-form-group-full {
      grid-column: 1 / -1;
    }

    .taac-array-container {
      display: flex;
      flex-direction: column;
      gap: 10px;
      background: var(--jt-surface-2, var(--jd-bg-subtle, var(--taac-bg-subtle)));
      border: 1px solid var(--jt-border, var(--jd-border, var(--taac-border-slate)));
      border-radius: 6px;
      padding: 12px;
    }

    .taac-array-rows {
      display: flex;
      flex-direction: column;
      gap: 10px;
    }

    .taac-array-row {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(min(100%, 180px), 1fr)) auto;
      gap: 10px;
      align-items: end;
      background: var(--jt-surface, var(--jd-surface, var(--taac-surface-slate)));
      border: 1px solid var(--jt-border, var(--jd-border, var(--taac-border-slate)));
      border-radius: 6px;
      padding: 10px;
    }

    .taac-array-cell {
      display: flex;
      flex-direction: column;
      gap: 4px;
      min-width: 0;
    }

    .taac-sub-label {
      font-size: 12px;
      font-weight: 600;
      color: var(--jt-ink-2, var(--jd-text-secondary, var(--taac-text-secondary)));
    }

    .taac-array-row-actions,
    .taac-array-controls {
      display: flex;
      align-items: center;
      justify-content: flex-start;
    }

    .taac-label-row {
      display: flex;
      justify-content: space-between;
      align-items: center;
    }

    .taac-label {
      font-size: 13px;
      font-weight: 600;
      color: var(--jt-ink, var(--jd-text, var(--taac-text-primary)));
    }

    .taac-field-desc {
      font-size: 12px;
      color: var(--jt-ink-3, var(--jd-text-muted, var(--taac-text-muted)));
    }

    /* Inputs */
    .taac-input, .taac-select {
      background: var(--jt-input-bg, var(--jd-surface-inset, var(--taac-input-bg, #FFFFFF)));
      border: 1px solid var(--jt-border-strong, var(--jd-border-strong, var(--taac-border-slate)));
      border-radius: 6px;
      color: var(--jt-ink, var(--jd-text, var(--taac-text-primary)));
      font-family: inherit;
      font-size: 13px;
      padding: 0 12px;
      min-height: var(--jt-input-h, var(--jd-target-min, var(--taac-input-h, 32px)));
      width: 100%;
      transition: border-color 0.15s ease;
    }

    .taac-input:focus, .taac-select:focus {
      border-color: var(--jt-brand, var(--jd-accent, var(--taac-signal-cyan)));
    }

    .taac-input[type="number"], .taac-input[data-pii="true"] {
      font-family: var(--jt-font-mono, var(--jd-font-mono, var(--taac-font-mono)));
    }

    .taac-input::placeholder {
      color: var(--jt-ink-3, var(--jd-text-muted, var(--taac-text-muted)));
    }

    .taac-checkbox-label {
      display: flex;
      align-items: center;
      gap: 8px;
      cursor: pointer;
      padding: 4px 0;
      min-height: var(--jt-input-h, var(--jd-target-min, var(--taac-input-h, 32px)));
    }

    .taac-checkbox {
      accent-color: var(--jt-brand, var(--jd-accent, var(--taac-signal-cyan)));
      width: 16px;
      height: 16px;
    }

    .taac-checkbox-text {
      font-size: 13px;
      color: var(--jt-ink, var(--jd-text, var(--taac-text-primary)));
    }

    /* Buttons */
    .taac-form-actions {
      display: flex;
      justify-content: flex-start;
      margin-top: 8px;
    }

    .taac-btn {
      font-family: inherit;
      font-size: 13px;
      font-weight: 600;
      padding: 6px 14px;
      min-height: var(--jt-ctl-h, var(--jd-target-min, var(--taac-ctl-h, 30px)));
      border-radius: 6px;
      cursor: pointer;
      border: 1px solid transparent;
      transition: all 0.15s ease;
      display: inline-flex;
      align-items: center;
      justify-content: center;
    }

    .taac-btn-primary {
      background: var(--jt-cta-bg, var(--jd-cta-bg, var(--taac-cta-bg, var(--taac-accent))));
      color: var(--jt-cta-ink, var(--jd-cta-ink, var(--taac-cta-ink, var(--taac-accent-fg))));
    }

    .taac-btn-primary:hover {
      opacity: 0.9;
    }

    .taac-btn-secondary {
      background: var(--jt-surface, var(--jd-surface, transparent));
      color: var(--jt-ink, var(--jd-text-secondary, var(--taac-text-secondary)));
      border-color: var(--jt-border-strong, var(--jd-border-strong, var(--taac-border-slate)));
    }

    .taac-btn-secondary:hover {
      background: var(--jt-surface-2, var(--jd-bg-subtle, var(--taac-surface-slate)));
      color: var(--jt-ink, var(--jd-text, var(--taac-text-primary)));
    }

    .taac-btn:disabled {
      cursor: not-allowed;
      opacity: 0.65;
    }

    .taac-btn-undo {
      background: var(--jt-warn-soft, transparent);
      color: var(--jt-warn, var(--jd-warning, var(--taac-status-warning)));
      border-color: var(--jt-border-strong, var(--jd-warning, var(--taac-status-warning)));
    }

    .taac-btn-undo:hover {
      border-color: var(--jt-warn, var(--jd-warning, var(--taac-status-warning)));
    }

    /* Feedback Cards */
    .taac-feedback-container {
      margin-top: 24px;
      display: flex;
      flex-direction: column;
      gap: 16px;
    }

    .taac-diff-card, .taac-receipt-card, .taac-error-card {
      background: var(--jt-surface, var(--jd-surface-elevated, var(--taac-surface-card, var(--taac-surface-slate))));
      border: 1px solid var(--jt-border, var(--jd-border, var(--taac-border-slate)));
      border-radius: 6px;
      padding: 20px;
    }

    .taac-card-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 12px;
      margin-bottom: 12px;
    }

    .taac-card-title-group {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      min-width: 0;
    }

    .taac-dot {
      display: inline-block;
      width: 6px;
      height: 6px;
      border-radius: 9999px;
      flex-shrink: 0;
    }

    .taac-dot-brand {
      background-color: var(--jt-brand, var(--jd-accent, var(--taac-signal-cyan)));
    }

    .taac-dot-ok {
      background-color: var(--jt-ok, var(--jd-success, var(--taac-status-success)));
    }

    .taac-dot-crit {
      background-color: var(--jt-crit, var(--jd-danger, var(--taac-status-error)));
    }

    .taac-card-title {
      font-size: 15px;
      font-weight: 700;
      color: var(--jt-ink, var(--jd-text, var(--taac-text-primary)));
    }

    .taac-badge-preview {
      background: var(--jt-brand-tint, var(--jd-accent-subtle, var(--taac-bg-subtle)));
      color: var(--jt-brand, var(--jd-accent, var(--taac-accent)));
      border: 1px solid var(--jt-border, var(--jd-border, var(--taac-border)));
    }

    .taac-badge-success {
      background: var(--jt-ok-soft, color-mix(in srgb, var(--taac-status-success) 15%, transparent));
      color: var(--jt-ok, var(--jd-success, var(--taac-status-success)));
    }

    .taac-badge-error {
      background: var(--jt-crit-soft, color-mix(in srgb, var(--taac-status-error) 15%, transparent));
      color: var(--jt-crit, var(--jd-danger, var(--taac-status-error)));
    }

    .taac-card-body {
      font-family: var(--jt-font-mono, var(--jd-font-mono, var(--taac-font-mono)));
      font-size: 13px;
      color: var(--jt-ink-2, var(--jd-text-secondary, var(--taac-text-secondary)));
      background: var(--jt-bg, var(--jd-bg, var(--taac-bg-void-dark)));
      border: 1px solid var(--jt-border, var(--jd-border, var(--taac-border-slate)));
      border-radius: 4px;
      padding: 12px;
      white-space: pre-wrap;
      word-break: break-all;
      max-height: 320px;
      overflow-y: auto;
    }

    .taac-card-actions {
      margin-top: 14px;
      display: flex;
      justify-content: flex-end;
      gap: 10px;
    }

    @media (max-width: 1023px), (pointer: coarse) {
      .taac-btn,
      .taac-input,
      .taac-select,
      .taac-tab-btn,
      .taac-checkbox-label {
        min-height: 44px;
      }
    }
  </style>
</head>
<body>
  <div class="taac-app-container">
    <header class="taac-header">
      <span class="taac-brand-badge">J-Tech Sovereign Architecture</span>
      <h1 class="taac-main-title">${escapeHtml(pageTitle)}</h1>
      <p class="taac-main-subtitle">
        Sovereign e-invoicing operations with instant change previews, automated privacy protection, and one-click undo. Powered by J-TaaC.
      </p>
    </header>

    <nav class="taac-tabs-bar" role="tablist">
      ${tabsNavHtml}
    </nav>

    <main class="taac-content-area">
      ${panesHtml}
    </main>
  </div>

  <script>
    (function () {
      const API_BASE = ${safeApiBaseJs};

      // Store in-flight approval and undo tokens per tool
      const toolState = {};

      // Tab switching by click or tap
      const tabButtons = document.querySelectorAll('.taac-tab-btn');
      const tabPanes = document.querySelectorAll('.taac-tab-pane');

      tabButtons.forEach(function (btn) {
        btn.addEventListener('click', function () {
          const targetPaneId = btn.getAttribute('data-tab');
          tabButtons.forEach(function (b) {
            b.classList.remove('taac-tab-btn-active');
            b.setAttribute('aria-selected', 'false');
          });
          tabPanes.forEach(function (p) {
            p.classList.remove('taac-tab-pane-active');
            p.setAttribute('hidden', '');
          });

          btn.classList.add('taac-tab-btn-active');
          btn.setAttribute('aria-selected', 'true');
          const targetPane = document.getElementById(targetPaneId);
          if (targetPane) {
            targetPane.classList.add('taac-tab-pane-active');
            targetPane.removeAttribute('hidden');
          }
        });
      });

      // Repeating array item controls (+ Add Item / Remove)
      function wireRemoveButtons(scope) {
        const removeBtns = scope.querySelectorAll('[data-array-remove]');
        removeBtns.forEach(function (remBtn) {
          remBtn.addEventListener('click', function () {
            const row = remBtn.closest('.taac-array-row');
            if (row) row.remove();
          });
        });
      }
      wireRemoveButtons(document);

      const arrayAddButtons = document.querySelectorAll('[data-array-add]');
      arrayAddButtons.forEach(function (addBtn) {
        addBtn.addEventListener('click', function () {
          const fieldName = addBtn.getAttribute('data-array-add');
          const container =
            addBtn.closest('.taac-array-container') ||
            document.getElementById('array-' + fieldName);
          if (!container) return;
          const rowsHost = container.querySelector('.taac-array-rows');
          const tpl = container.getAttribute('data-row-template') || '';
          if (!rowsHost || !tpl) return;
          const wrapper = document.createElement('div');
          wrapper.innerHTML = tpl.trim();
          const rowEl = wrapper.firstElementChild;
          if (rowEl) {
            wireRemoveButtons(rowEl);
            rowsHost.appendChild(rowEl);
          }
        });
      });

      // Form submission handling
      const forms = document.querySelectorAll('.taac-tool-form');
      forms.forEach(function (form) {
        form.addEventListener('submit', async function (e) {
          e.preventDefault();
          const toolId = form.getAttribute('data-tool-id');
          const mutates = form.getAttribute('data-mutates') === 'true';

          // Reset feedback displays
          const diffCard = document.getElementById('diff-' + toolId);
          const receiptCard = document.getElementById('receipt-' + toolId);
          const errorCard = document.getElementById('error-' + toolId);
          if (diffCard) diffCard.setAttribute('hidden', '');
          if (receiptCard) receiptCard.setAttribute('hidden', '');
          if (errorCard) errorCard.setAttribute('hidden', '');

          // Collect repeating array field names so FormData loop skips their hidden fallback inputs
          const arrayContainers = form.querySelectorAll('[data-array-field]');
          const arrayFieldSet = {};
          arrayContainers.forEach(function (c) {
            const n = c.getAttribute('data-array-field');
            if (n) arrayFieldSet[n] = true;
          });

          // Extract scalar form values
          const formData = new FormData(form);
          const payload = {};
          formData.forEach(function (val, key) {
            if (arrayFieldSet[key]) return;
            let inputEl = null;
            for (let ei = 0; ei < form.elements.length; ei++) {
              const cand = form.elements[ei];
              if (cand && cand.name === key) {
                inputEl = cand;
                break;
              }
            }
            if (inputEl && inputEl.type === 'number') {
              payload[key] = val !== '' ? Number(val) : undefined;
            } else if (inputEl && inputEl.type === 'checkbox') {
              payload[key] = inputEl.checked;
            } else if (val !== '' || (inputEl && inputEl.required)) {
              payload[key] = val;
            }
          });
          // Capture unchecked checkboxes omitted by FormData
          const checkboxInputs = form.querySelectorAll('input[type="checkbox"][name]');
          checkboxInputs.forEach(function (cb) {
            const cbName = cb.getAttribute('name');
            if (!cbName || arrayFieldSet[cbName]) return;
            payload[cbName] = Boolean(cb.checked);
          });

          // Extract structured array rows (or parse explicit list fallback value if provided)
          let arrayParseError = null;
          arrayContainers.forEach(function (container) {
            if (arrayParseError) return;
            const arrName = container.getAttribute('data-array-field');
            if (!arrName) return;
            const itemType = container.getAttribute('data-item-type') || 'string';
            const isRequired = container.getAttribute('data-required') === 'true';
            const rows = container.querySelectorAll('.taac-array-row');
            const fallbackEl = container.querySelector('[data-array-fallback]');

            if (rows.length > 0) {
              const items = [];
              rows.forEach(function (rowEl) {
                if (itemType === 'object') {
                  const obj = {};
                  const subInputs = rowEl.querySelectorAll('[data-sub-field]');
                  subInputs.forEach(function (subEl) {
                    const subKey = subEl.getAttribute('data-sub-field');
                    const subType = subEl.getAttribute('data-sub-type');
                    if (!subKey) return;
                    if (subType === 'number') {
                      if (subEl.value !== '') obj[subKey] = Number(subEl.value);
                    } else if (subType === 'boolean') {
                      obj[subKey] = Boolean(subEl.checked);
                    } else if (subEl.value !== '' || subEl.required) {
                      obj[subKey] = subEl.value;
                    }
                  });
                  items.push(obj);
                } else {
                  const primEl = rowEl.querySelector('[data-array-item-input]');
                  if (primEl && primEl.value !== '') {
                    items.push(itemType === 'number' ? Number(primEl.value) : primEl.value);
                  }
                }
              });
              payload[arrName] = items;
            } else if (fallbackEl && fallbackEl.value && fallbackEl.value.trim() !== '') {
              const rawText = fallbackEl.value.trim();
              try {
                if (rawText.charAt(0) === '[' || itemType === 'object') {
                  const parsed = JSON.parse(rawText);
                  if (!Array.isArray(parsed)) {
                    throw new Error('Expected a list of items for ' + arrName);
                  }
                  payload[arrName] = parsed;
                } else {
                  payload[arrName] = rawText
                    .split(',')
                    .map(function (part) {
                      const t = part.trim();
                      return itemType === 'number' ? Number(t) : t;
                    })
                    .filter(function (v) {
                      return v !== '' && !Number.isNaN(v);
                    });
                }
              } catch (_err) {
                arrayParseError = 'Invalid item list format for ' + arrName;
              }
            } else if (isRequired) {
              payload[arrName] = [];
            }
          });

          if (arrayParseError) {
            showError(toolId, arrayParseError);
            return;
          }

          const submitBtn = form.querySelector('button[type="submit"]');
          if (submitBtn && submitBtn.disabled) return;
          if (submitBtn) submitBtn.disabled = true;

          try {
            if (mutates) {
              // Preview proposed changes before applying
              try {
                const res = await fetch(API_BASE + '/tools/' + toolId + '/dry-run', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify(payload),
                });
                const data = await res.json();

                if (!res.ok) {
                  showError(toolId, data.error ? data.error.message : 'Preview check failed');
                  return;
                }

                toolState[toolId] = {
                  payload: payload,
                  approvalToken: data.dryRunApprovalToken,
                  canExecute: data.canExecute !== false,
                };

                const confirmBtnEl = document.getElementById('btn-confirm-' + toolId);
                if (confirmBtnEl) {
                  confirmBtnEl.disabled = data.canExecute === false;
                }

                const diffContent = document.getElementById('diff-content-' + toolId);
                if (diffContent) {
                  diffContent.textContent = JSON.stringify(data.diff || data.previewDiff || data, null, 2);
                }
                if (diffCard) diffCard.removeAttribute('hidden');
              } catch (err) {
                showError(toolId, err.message);
              }
            } else {
              // Direct read-only query execution
              try {
                const res = await fetch(API_BASE + '/tools/' + toolId + '/execute', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify(payload),
                });
                const data = await res.json();

                if (!res.ok) {
                  showError(toolId, data.error ? data.error.message : 'Query failed');
                  return;
                }

                const receiptContent = document.getElementById('receipt-content-' + toolId);
                if (receiptContent) {
                  receiptContent.textContent = JSON.stringify(data.data || data.output || data, null, 2);
                }
                if (receiptCard) receiptCard.removeAttribute('hidden');
              } catch (err) {
                showError(toolId, err.message);
              }
            }
          } finally {
            if (submitBtn) submitBtn.disabled = false;
          }
        });
      });

      // Back to Edit button for mutating tools (preserves form inputs without resetting)
      const cancelButtons = document.querySelectorAll('[id^="btn-cancel-"]');
      cancelButtons.forEach(function (btn) {
        btn.addEventListener('click', function () {
          const toolId = btn.id.replace('btn-cancel-', '');
          if (toolState[toolId]) {
            toolState[toolId].approvalToken = null;
          }
          const diffCard = document.getElementById('diff-' + toolId);
          if (diffCard) diffCard.setAttribute('hidden', '');
        });
      });

      // Confirm & Apply button for mutating tools
      const confirmButtons = document.querySelectorAll('[id^="btn-confirm-"]');
      confirmButtons.forEach(function (btn) {
        btn.addEventListener('click', async function () {
          if (btn.disabled) return;
          const toolId = btn.id.replace('btn-confirm-', '');
          const state = toolState[toolId];
          if (!state || state.canExecute === false) return;
          btn.disabled = true;

          try {
            const res = await fetch(API_BASE + '/tools/' + toolId + '/execute', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(
                Object.assign({}, state.payload, { dryRunApprovalToken: state.approvalToken })
              ),
            });
            const data = await res.json();

            if (!res.ok) {
              showError(toolId, data.error ? data.error.message : 'Action failed');
              return;
            }

            toolState[toolId].undoToken = data.undoToken;

            // Hide preview, show verified receipt
            const diffCard = document.getElementById('diff-' + toolId);
            const receiptCard = document.getElementById('receipt-' + toolId);
            if (diffCard) diffCard.setAttribute('hidden', '');

            const receiptStatus = document.getElementById('receipt-status-' + toolId);
            if (receiptStatus) {
              receiptStatus.textContent = 'Verified';
              receiptStatus.className = 'taac-badge taac-badge-success';
            }

            const receiptContent = document.getElementById('receipt-content-' + toolId);
            if (receiptContent) {
              receiptContent.textContent = JSON.stringify(data.data || data.output || data, null, 2);
            }
            const undoBtn = document.getElementById('btn-undo-' + toolId);
            if (undoBtn) undoBtn.removeAttribute('hidden');
            if (receiptCard) receiptCard.removeAttribute('hidden');
          } catch (err) {
            showError(toolId, err.message);
          } finally {
            btn.disabled = false;
          }
        });
      });

      // Undo button for mutating tools
      const undoButtons = document.querySelectorAll('[id^="btn-undo-"]');
      undoButtons.forEach(function (btn) {
        btn.addEventListener('click', async function () {
          if (btn.disabled) return;
          const toolId = btn.id.replace('btn-undo-', '');
          const state = toolState[toolId];
          if (!state || !state.undoToken) return;
          btn.disabled = true;

          try {
            const res = await fetch(API_BASE + '/tools/' + toolId + '/undo', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ undoToken: state.undoToken }),
            });
            const data = await res.json();

            if (!res.ok) {
              showError(toolId, data.error ? data.error.message : 'Undo failed');
              return;
            }

            const receiptStatus = document.getElementById('receipt-status-' + toolId);
            if (receiptStatus) {
              receiptStatus.textContent = 'Action Reverted';
              receiptStatus.className = 'taac-badge taac-badge-preview';
            }

            const receiptContent = document.getElementById('receipt-content-' + toolId);
            if (receiptContent) {
              receiptContent.textContent = JSON.stringify(data, null, 2);
            }
            btn.setAttribute('hidden', '');
          } catch (err) {
            showError(toolId, err.message);
          } finally {
            btn.disabled = false;
          }
        });
      });

      function showError(toolId, message) {
        const errorCard = document.getElementById('error-' + toolId);
        const errorContent = document.getElementById('error-content-' + toolId);
        if (errorContent) errorContent.textContent = message;
        if (errorCard) errorCard.removeAttribute('hidden');
      }
    })();
  </script>
</body>
</html>`;
}

/**
 * Mounts UI dashboard routes on a Hono application.
 */
export function mountUiRoutes(
  app: Hono,
  runtime: Runtime<any>,
  options?: ZatcaUiServerOptions
): void {
  const html = generateDashboardHtml(runtime, options);
  app.get('/', (c) => c.html(html));
  app.get('/ui', (c) => c.html(html));
  app.get('/dashboard', (c) => c.html(html));
}

/**
 * Creates a standalone Hono app serving the 70/20/10 Human Auto-UI dashboard.
 */
export function createZatcaUiApp(
  runtime: Runtime<any>,
  options?: ZatcaUiServerOptions
): Hono {
  const app = new Hono();
  mountUiRoutes(app, runtime, options);
  return app;
}
