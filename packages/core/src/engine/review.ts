// SPDX-License-Identifier: Apache-2.0
/**
 * J-TaaC Preview Diff Inspection & Human-in-the-Loop Revision Feedback Compiler
 *
 * Provides two pure, deterministic, 100% browser-bundler-safe primitives:
 * 1. `computeDryRunFieldChanges`: Projects object-shaped `{ before, after }` dry-run diffs
 *    into scannable field-level `added | modified | removed` deltas with bilingual labels
 *    and Saudi PDPL Article 29 privacy masking/tokenization.
 * 2. `compileDryRunFeedback`: Compiles human preview rejections and field-level adjustment
 *    requests into a PDPL-scrubbed (`0.0 B` raw PII leak), prompt-injection-hardened
 *    `DryRunRevisionFeedback` contract for MCP, J-Agent UDS, HTTP, and human workflows.
 *
 * Zero node:* imports. Zero external dependencies.
 */

import { canonicalizeJson } from '../jcs.ts';
import type { DryRunReceipt, RecipientSurface, ToolDefinition } from '../types.ts';
import type { UiFieldDescriptor, UiFormDescriptor } from './form.ts';
import {
  PiiSessionVault,
  extractPiiFieldPaths,
  scrubFreeTextPii,
  toAsciiDigits,
  type PiiCategory,
  type PiiFieldRule,
} from '../policy/pdpl.ts';
import {
  isCallerCredentialsPort,
  scrubCredentialsFromString,
  stripCallerCredentialsDeep,
  type CredentialScrubSource,
} from '../policy/credentials.ts';

export { scrubFreeTextPii };

/** Field-level delta classification emitted by `computeDryRunFieldChanges`. */
export type DryRunChangeType = 'added' | 'modified' | 'removed';

/** Single PDPL-scrubbed before/after field delta row for preview diff cards. */
export interface DryRunFieldChange {
  readonly field: string;
  readonly label: string;
  readonly labelAr?: string | undefined;
  readonly changeType: DryRunChangeType;
  readonly before: unknown;
  readonly after: unknown;
  readonly beforeFormatted: string;
  readonly afterFormatted: string;
  readonly isPii: boolean;
  readonly piiCategory?: PiiCategory | (string & {}) | undefined;
}

/** Options configuring label resolution, PII projection, and credential scrubbing in `computeDryRunFieldChanges`. */
export interface ComputeDryRunFieldChangesOptions {
  readonly descriptor?: Pick<UiFormDescriptor, 'fields'> | undefined;
  readonly tool?: Partial<Pick<ToolDefinition, 'input' | 'output'>> | undefined;
  readonly vault?: PiiSessionVault | undefined;
  readonly recipient?: RecipientSurface | undefined;
  readonly tenantId?: string | undefined;
  readonly callerCredentials?: CredentialScrubSource | undefined;
}

/** Reviewer action emitted when declining or requesting changes on a dry-run preview. */
export type DryRunFeedbackDecision = 'revise' | 'reject';

/** Requested per-field revision value or note submitted via `compileDryRunFeedback`. */
export interface DryRunFieldAdjustment {
  readonly field: string;
  readonly requestedValue?: unknown;
  readonly note?: string | undefined;
}

/** Input payload compiled into a PDPL-scrubbed `DryRunRevisionFeedback` object. */
export interface CompileDryRunFeedbackInput {
  readonly tool:
    | (Pick<ToolDefinition, 'id'> & Partial<Pick<ToolDefinition, 'input' | 'output'>>)
    | string;
  readonly receipt?:
    | Pick<DryRunReceipt, 'preconditionStateHash' | 'riskLevel' | 'summary'>
    | null
    | undefined;
  readonly decision?: DryRunFeedbackDecision | undefined;
  readonly reason?: string | undefined;
  readonly adjustments?: readonly DryRunFieldAdjustment[] | undefined;
  readonly recipient?: RecipientSurface | undefined;
  readonly vault?: PiiSessionVault | undefined;
  readonly tenantId?: string | undefined;
  readonly callerCredentials?: CredentialScrubSource | undefined;
}

/** Sanitized human-in-the-loop revision feedback envelope safe for AI, MCP, HTTP, and UDS surfaces. */
export interface DryRunRevisionFeedback {
  readonly decision: DryRunFeedbackDecision;
  readonly toolId: string;
  readonly preconditionStateHash?: string | undefined;
  readonly reason?: string | undefined;
  readonly adjustments: readonly DryRunFieldAdjustment[];
  readonly piiScrubbed: true;
  readonly agentPrompt: string;
}

const FORBIDDEN_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const PII_HANDLE_EXACT_RE = /^pii_ref:[a-f0-9]{16}$/;
const MAX_FEEDBACK_REASON_CHARS = 500;
const MAX_FEEDBACK_NOTE_CHARS = 240;
const MAX_FEEDBACK_FIELD_CHARS = 120;
const MAX_FEEDBACK_ADJUSTMENTS = 32;

const SPAN_JOINER_STRIP_RE =
  /[\u200B-\u200F\u202A-\u202E\u2060\u2066-\u2069\uFEFF\u061C\u00AD]/g;

const NUMERIC_OR_IBAN_CATEGORIES = new Set<string>([
  'national_id',
  'saudi_national_id',
  'iqama',
  'zatca_tin',
  'saudi_iban',
  'iban',
  'phone',
  'credit_card',
]);

function parseFieldPathSegments(field: string): string[] {
  return field
    .replace(/\[(\d+|\*)\]/g, '.$1')
    .split('.')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

function segmentsMatchPiiRule(
  rulePath: readonly string[],
  segments: readonly string[]
): boolean {
  if (rulePath.length !== segments.length) return false;
  for (let i = 0; i < rulePath.length; i++) {
    const rp = rulePath[i]!;
    const sp = segments[i]!;
    if (rp === sp || rp === '*') continue;
    return false;
  }
  return true;
}

function findPiiRuleForSegments(
  rules: readonly PiiFieldRule[],
  segments: readonly string[]
): PiiFieldRule | undefined {
  if (rules.length === 0 || segments.length === 0) return undefined;
  return rules.find((r) => segmentsMatchPiiRule(r.path, segments));
}

function collectSchemaPiiRules(
  tool?: Partial<Pick<ToolDefinition, 'input' | 'output'>> | undefined
): PiiFieldRule[] {
  if (!tool) return [];
  const inputSchema = (tool as any)?.inputSchema ?? tool.input;
  const outputSchema = (tool as any)?.outputSchema ?? tool.output;
  const merged: PiiFieldRule[] = [];
  const seen = new Set<string>();
  for (const schema of [inputSchema, outputSchema]) {
    if (schema) {
      for (const rule of extractPiiFieldPaths(schema)) {
        if (!seen.has(rule.pathStr)) {
          seen.add(rule.pathStr);
          merged.push(rule);
        }
      }
    }
  }
  return merged;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function humanizeFieldName(name: string): string {
  const spaced = name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_.-]+/g, ' ')
    .trim();
  if (!spaced) return name;
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

function areDiffValuesEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (typeof a !== 'object') return false;
  try {
    return canonicalizeJson(a) === canonicalizeJson(b);
  } catch {
    try {
      return JSON.stringify(a) === JSON.stringify(b);
    } catch {
      return false;
    }
  }
}

function collapseInlineText(text: string, maxChars: number): string {
  const cleaned = text.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (cleaned.length <= maxChars) return cleaned;
  return `${cleaned.slice(0, maxChars - 3).trimEnd()}...`;
}

function escapePromptSafe(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function scrubUnknownValue(
  value: unknown,
  vault: PiiSessionVault,
  recipient: RecipientSurface,
  currentSegments: readonly string[] = [],
  allRules: readonly PiiFieldRule[] = [],
  explicitRule?: PiiFieldRule,
  explicitCategory?: PiiCategory,
  tenantId?: string,
  callerCredentials?: CredentialScrubSource,
  activeVisited: WeakSet<object> = new WeakSet<object>()
): unknown {
  if (value === null || value === undefined) return value;
  if (isCallerCredentialsPort(value)) {
    return '[REDACTED]';
  }

  const rule = explicitRule ?? findPiiRuleForSegments(allRules, currentSegments);

  if (rule?.options.redaction === 'omit') {
    return '[REDACTED]';
  }

  const category = rule?.options.category ?? explicitCategory;
  if (category !== undefined) {
    let rawStr = '';
    if (typeof value === 'string') {
      rawStr = value;
    } else {
      try {
        rawStr = JSON.stringify(value) ?? '';
      } catch {
        rawStr = '[Circular]';
      }
    }
    if (PII_HANDLE_EXACT_RE.test(rawStr)) {
      if (recipient === 'human') {
        const resolved = vault.detokenize(rawStr, tenantId);
        const masked =
          resolved !== undefined
            ? vault.mask(resolved, category)
            : vault.fallbackCategoryMask(category);
        return scrubCredentialsFromString(masked, callerCredentials);
      }
      vault.detokenize(rawStr, tenantId);
      return rawStr;
    }
    const strVal =
      !rawStr.includes('*') && NUMERIC_OR_IBAN_CATEGORIES.has(category.toLowerCase())
        ? toAsciiDigits(rawStr.replace(SPAN_JOINER_STRIP_RE, ''))
        : rawStr;
    if (recipient === 'human') {
      return scrubCredentialsFromString(vault.mask(strVal, category), callerCredentials);
    }
    return vault.tokenize(strVal, category, tenantId);
  }

  if (typeof value === 'string') {
    if (PII_HANDLE_EXACT_RE.test(value)) {
      if (recipient === 'human') {
        const resolved = vault.detokenizeWithCategory(value, tenantId);
        const masked = resolved ? vault.mask(resolved.rawValue, resolved.category) : '********';
        return scrubCredentialsFromString(masked, callerCredentials);
      }
      vault.detokenize(value, tenantId);
      return value;
    }
    return scrubCredentialsFromString(
      scrubFreeTextPii(value, vault, recipient, tenantId),
      callerCredentials
    );
  }

  if (Array.isArray(value)) {
    if (activeVisited.has(value)) return '[Circular]';
    activeVisited.add(value);
    try {
      return value.map((item, idx) =>
        scrubUnknownValue(
          item,
          vault,
          recipient,
          [...currentSegments, String(idx)],
          allRules,
          undefined,
          undefined,
          tenantId,
          callerCredentials,
          activeVisited
        )
      );
    } finally {
      activeVisited.delete(value);
    }
  }

  if (isPlainRecord(value)) {
    if (activeVisited.has(value)) return '[Circular]';
    activeVisited.add(value);
    try {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(value)) {
        if (FORBIDDEN_OBJECT_KEYS.has(k) || k === 'callerCredentials' || isCallerCredentialsPort(v)) {
          continue;
        }
        out[k] = scrubUnknownValue(
          v,
          vault,
          recipient,
          [...currentSegments, k],
          allRules,
          undefined,
          undefined,
          tenantId,
          callerCredentials,
          activeVisited
        );
      }
      return out;
    } finally {
      activeVisited.delete(value);
    }
  }

  return stripCallerCredentialsDeep(value, callerCredentials);
}

function formatDiffScalarOrJson(value: unknown): string {
  if (value === undefined) return '—';
  if (value === null) return 'null';
  if (typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function extractDiffPair(
  receiptOrDiff:
    | Pick<DryRunReceipt, 'diff'>
    | { readonly before?: unknown; readonly after?: unknown }
    | null
    | undefined
): { before: unknown; after: unknown } | null {
  if (!receiptOrDiff || typeof receiptOrDiff !== 'object') return null;
  if ('diff' in receiptOrDiff) {
    const inner = receiptOrDiff.diff;
    if (!inner || typeof inner !== 'object' || Array.isArray(inner)) return null;
    return {
      before: (inner as { before?: unknown }).before,
      after: (inner as { after?: unknown }).after,
    };
  }
  if ('before' in receiptOrDiff || 'after' in receiptOrDiff) {
    return {
      before: (receiptOrDiff as { before?: unknown }).before,
      after: (receiptOrDiff as { after?: unknown }).after,
    };
  }
  return null;
}

/**
 * Computes deterministic field-level `added | modified | removed` deltas from a
 * `DryRunReceipt` (or `{ before, after }` diff pair) when the diff represents record fields.
 *
 * Automatically resolves bilingual labels (`label`, `labelAr`) from `UiFormDescriptor`
 * and applies Saudi PDPL Article 29 masking/tokenization (`recipient` defaults to `'human'`).
 */
export function computeDryRunFieldChanges(
  receiptOrDiff:
    | Pick<DryRunReceipt, 'diff'>
    | { readonly before?: unknown; readonly after?: unknown }
    | null
    | undefined,
  options?: ComputeDryRunFieldChangesOptions
): DryRunFieldChange[] {
  const pair = extractDiffPair(receiptOrDiff);
  if (!pair) return [];

  const { before, after } = pair;
  const beforeIsRecord = isPlainRecord(before);
  const afterIsRecord = isPlainRecord(after);
  const beforeNullish = before === null || before === undefined;
  const afterNullish = after === null || after === undefined;

  if ((!beforeIsRecord && !beforeNullish) || (!afterIsRecord && !afterNullish)) {
    return [];
  }
  if (!beforeIsRecord && !afterIsRecord) {
    return [];
  }

  const beforeObj: Record<string, unknown> = beforeIsRecord
    ? stripCallerCredentialsDeep(before, options?.callerCredentials)
    : {};
  const afterObj: Record<string, unknown> = afterIsRecord
    ? stripCallerCredentialsDeep(after, options?.callerCredentials)
    : {};

  const fieldMap = new Map<string, UiFieldDescriptor>();
  if (options?.descriptor?.fields) {
    for (const f of options.descriptor.fields) {
      fieldMap.set(f.name, f);
    }
  }

  const schemaRules = collectSchemaPiiRules(options?.tool);

  const recipient: RecipientSurface = options?.recipient ?? 'human';
  const activeVault = options?.vault ?? new PiiSessionVault();

  const orderedKeys: string[] = [];
  const seenKeys = new Set<string>();
  for (const key of Object.keys(beforeObj)) {
    if (FORBIDDEN_OBJECT_KEYS.has(key)) continue;
    seenKeys.add(key);
    orderedKeys.push(key);
  }
  for (const key of Object.keys(afterObj)) {
    if (FORBIDDEN_OBJECT_KEYS.has(key) || seenKeys.has(key)) continue;
    seenKeys.add(key);
    orderedKeys.push(key);
  }

  const changes: DryRunFieldChange[] = [];

  for (const key of orderedKeys) {
    const inBefore = Object.prototype.hasOwnProperty.call(beforeObj, key) && beforeObj[key] !== undefined;
    const inAfter = Object.prototype.hasOwnProperty.call(afterObj, key) && afterObj[key] !== undefined;
    if (!inBefore && !inAfter) continue;

    const rawBefore = inBefore ? beforeObj[key] : undefined;
    const rawAfter = inAfter ? afterObj[key] : undefined;

    if (inBefore && inAfter && areDiffValuesEqual(rawBefore, rawAfter)) {
      continue;
    }

    const changeType: DryRunChangeType = !inBefore
      ? 'added'
      : !inAfter
        ? 'removed'
        : 'modified';

    const keySegments = parseFieldPathSegments(key);
    const uiField = fieldMap.get(key);
    const schemaRule = findPiiRuleForSegments(schemaRules, keySegments);
    const hasNestedPiiRule = schemaRules.some(
      (r) => r.path.length > keySegments.length && segmentsMatchPiiRule(r.path.slice(0, keySegments.length), keySegments)
    );
    const piiCategory = (schemaRule?.options.category ?? uiField?.piiCategory) as
      | PiiCategory
      | undefined;
    const isPii = Boolean(schemaRule || hasNestedPiiRule || uiField?.isPii || piiCategory);

    const safeBefore = inBefore
      ? stripCallerCredentialsDeep(
          scrubUnknownValue(
            rawBefore,
            activeVault,
            recipient,
            keySegments,
            schemaRules,
            schemaRule,
            piiCategory,
            options?.tenantId,
            options?.callerCredentials
          ),
          options?.callerCredentials
        )
      : undefined;
    const safeAfter = inAfter
      ? stripCallerCredentialsDeep(
          scrubUnknownValue(
            rawAfter,
            activeVault,
            recipient,
            keySegments,
            schemaRules,
            schemaRule,
            piiCategory,
            options?.tenantId,
            options?.callerCredentials
          ),
          options?.callerCredentials
        )
      : undefined;

    changes.push({
      field: key,
      label: uiField?.label || humanizeFieldName(key),
      ...(uiField?.labelAr !== undefined ? { labelAr: uiField.labelAr } : {}),
      changeType,
      before: safeBefore,
      after: safeAfter,
      beforeFormatted: scrubCredentialsFromString(
        formatDiffScalarOrJson(safeBefore),
        options?.callerCredentials
      ),
      afterFormatted: scrubCredentialsFromString(
        formatDiffScalarOrJson(safeAfter),
        options?.callerCredentials
      ),
      isPii,
      ...(piiCategory !== undefined ? { piiCategory } : {}),
    });
  }

  return changes;
}

/**
 * Compiles human-in-the-loop preview rejection or field-level adjustment notes into a
 * Saudi PDPL Art. 29 privacy-scrubbed (`0.0 B` raw PII leak) `DryRunRevisionFeedback`
 * payload and concise `agentPrompt` suitable for MCP, Mode 0660 UDS, HTTP, or UI flows.
 */
export function compileDryRunFeedback(
  input: CompileDryRunFeedbackInput
): DryRunRevisionFeedback {
  const recipient: RecipientSurface = input.recipient ?? 'ai';
  const activeVault = input.vault ?? new PiiSessionVault();

  const toolObj = typeof input.tool === 'object' && input.tool !== null ? input.tool : undefined;
  const rawToolId = typeof input.tool === 'string' ? input.tool : toolObj?.id ?? 'unknown.tool';
  const toolId =
    collapseInlineText(
      scrubCredentialsFromString(rawToolId, input.callerCredentials),
      MAX_FEEDBACK_FIELD_CHARS
    ) || 'unknown.tool';

  const schemaRules = collectSchemaPiiRules(toolObj);

  const rawAdjustments = Array.isArray(input.adjustments)
    ? input.adjustments.slice(0, MAX_FEEDBACK_ADJUSTMENTS)
    : [];

  const scrubbedAdjustments: DryRunFieldAdjustment[] = [];
  for (const adj of rawAdjustments) {
    if (!adj || typeof adj.field !== 'string') continue;
    const cleanField = collapseInlineText(
      scrubCredentialsFromString(adj.field, input.callerCredentials),
      MAX_FEEDBACK_FIELD_CHARS
    );
    if (!cleanField || FORBIDDEN_OBJECT_KEYS.has(cleanField)) continue;
    const fieldSegments = parseFieldPathSegments(cleanField);
    if (fieldSegments.length === 0 || fieldSegments.some((seg) => FORBIDDEN_OBJECT_KEYS.has(seg))) {
      continue;
    }

    const matchedRule = findPiiRuleForSegments(schemaRules, fieldSegments);
    const hasRequestedValue =
      Object.prototype.hasOwnProperty.call(adj, 'requestedValue') &&
      adj.requestedValue !== undefined;
    let safeRequestedValue: unknown = undefined;

    if (hasRequestedValue) {
      const scrubbedVal = scrubUnknownValue(
        adj.requestedValue,
        activeVault,
        recipient,
        fieldSegments,
        schemaRules,
        matchedRule,
        undefined,
        input.tenantId,
        input.callerCredentials
      );
      safeRequestedValue = isCallerCredentialsPort(adj.requestedValue)
        ? scrubbedVal
        : stripCallerCredentialsDeep(scrubbedVal, input.callerCredentials);
    }

    const cleanNote =
      typeof adj.note === 'string' && adj.note.trim().length > 0
        ? collapseInlineText(
            scrubCredentialsFromString(
              scrubFreeTextPii(adj.note, activeVault, recipient, input.tenantId),
              input.callerCredentials
            ),
            MAX_FEEDBACK_NOTE_CHARS
          )
        : undefined;

    const frozenAdj: DryRunFieldAdjustment = Object.freeze({
      field: cleanField,
      ...(hasRequestedValue ? { requestedValue: safeRequestedValue } : {}),
      ...(cleanNote !== undefined ? { note: cleanNote } : {}),
    });
    scrubbedAdjustments.push(frozenAdj);
  }

  const scrubbedReason =
    typeof input.reason === 'string' && input.reason.trim().length > 0
      ? collapseInlineText(
          scrubCredentialsFromString(
            scrubFreeTextPii(input.reason, activeVault, recipient, input.tenantId),
            input.callerCredentials
          ),
          MAX_FEEDBACK_REASON_CHARS
        )
      : undefined;

  const decision: DryRunFeedbackDecision =
    input.decision ?? (scrubbedAdjustments.length > 0 ? 'revise' : 'reject');

  const preconditionStateHash =
    typeof input.receipt?.preconditionStateHash === 'string' &&
    input.receipt.preconditionStateHash.trim().length > 0
      ? collapseInlineText(
          scrubCredentialsFromString(input.receipt.preconditionStateHash, input.callerCredentials),
          128
        )
      : undefined;

  // Build concise, prompt-injection-escaped directive (`<= 120` tok typical)
  const safeToolAttr = escapePromptSafe(toolId).replace(/"/g, "'");
  const stateAttr = preconditionStateHash
    ? ` state="${escapePromptSafe(preconditionStateHash).replace(/"/g, "'")}"`
    : '';
  const headerTag = decision === 'revise' ? 'REVISION_REQUESTED' : 'PREVIEW_REJECTED';

  const lines: string[] = [`[${headerTag} tool="${safeToolAttr}"${stateAttr}]`];
  if (scrubbedReason) {
    lines.push(`Reason: ${escapePromptSafe(scrubbedReason)}`);
  }
  if (scrubbedAdjustments.length > 0) {
    lines.push('Adjustments:');
    scrubbedAdjustments.forEach((adj, idx) => {
      const fieldPart = escapePromptSafe(adj.field);
      const valPart =
        adj.requestedValue !== undefined
          ? ` -> ${escapePromptSafe(
              scrubCredentialsFromString(
                formatDiffScalarOrJson(adj.requestedValue),
                input.callerCredentials
              )
            )}`
          : '';
      const notePart = adj.note ? ` (${escapePromptSafe(adj.note)})` : '';
      lines.push(`${idx + 1}. ${fieldPart}${valPart}${notePart}`);
    });
  }
  lines.push(
    decision === 'revise'
      ? 'Next step: Re-run dryRun with updated inputs before execute.'
      : 'Next step: Do not execute this action unless the user provides new instructions.'
  );

  const agentPrompt = scrubCredentialsFromString(lines.join('\n'), input.callerCredentials);

  return Object.freeze({
    decision,
    toolId,
    ...(preconditionStateHash !== undefined ? { preconditionStateHash } : {}),
    ...(scrubbedReason !== undefined ? { reason: scrubbedReason } : {}),
    adjustments: Object.freeze(scrubbedAdjustments),
    piiScrubbed: true as const,
    agentPrompt,
  });
}
