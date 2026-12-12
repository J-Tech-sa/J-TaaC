// SPDX-License-Identifier: Apache-2.0
/**
 * @j-tech-sa/taac-ui — Headless Form & Output Helpers
 *
 * Pure browser-safe helpers for repeating array items, nested object fields,
 * declarative `lookupToolId` async option loading, `BlobUploadPort` (`blob:sha256:`),
 * and `UiOutputDescriptor` (`table` | `kv` | `cards`) projection.
 *
 * 100% browser-bundler-safe. Zero node:* imports. Zero React/Solid imports.
 */

import {
  createInMemoryBlobUploadPort,
  toUiFormDescriptor,
  type BlobUploadPort,
  type ToolDefinition,
  type ToolIds,
  type ToolInputById,
  type ToolOutputById,
  type UiFieldDescriptor,
  type UiFormDescriptor,
  type UiOutputColumn,
  type UiOutputDescriptor,
  type UiSelectOption,
} from '@j-tech-sa/taac';
import { maskPii } from '../mask.ts';
import type { ToolFormControllerOptions, ToolRuntimeClient } from '../types.ts';
import { ToolFormController } from './controller.ts';

let sharedDefaultBlobPort: BlobUploadPort | null = null;

/** Returns the lazily created shared in-memory `BlobUploadPort` fallback for form file fields. */
export function getDefaultBlobUploadPort(): BlobUploadPort {
  if (!sharedDefaultBlobPort) {
    sharedDefaultBlobPort = createInMemoryBlobUploadPort();
  }
  return sharedDefaultBlobPort;
}

/** Creates an empty default value for a new repeating array item */
export function createEmptyArrayItem(itemField?: UiFieldDescriptor): unknown {
  if (!itemField) return '';
  if (itemField.defaultValue !== undefined) {
    return typeof itemField.defaultValue === 'object' && itemField.defaultValue !== null
      ? JSON.parse(JSON.stringify(itemField.defaultValue))
      : itemField.defaultValue;
  }
  switch (itemField.type) {
    case 'object': {
      const obj: Record<string, unknown> = {};
      for (const sub of itemField.fields ?? []) {
        if (sub.defaultValue !== undefined) {
          obj[sub.name] =
            typeof sub.defaultValue === 'object' && sub.defaultValue !== null
              ? JSON.parse(JSON.stringify(sub.defaultValue))
              : sub.defaultValue;
        } else {
          obj[sub.name] = createEmptyArrayItem(sub);
        }
      }
      return obj;
    }
    case 'number':
      return itemField.constraints?.min !== undefined && itemField.constraints.min > 0
        ? itemField.constraints.min
        : 0;
    case 'boolean':
      return false;
    case 'array':
      return [];
    case 'select':
      return itemField.options?.[0]?.value ?? '';
    default:
      return '';
  }
}

/** Resolves validation error messages for a top-level or nested path (`a.0.b`, `a[0].b`, or `/a/0/b`) */
export function getFieldErrors(
  errors: Record<string, string[]> | undefined,
  fieldPath: string
): string[] | undefined {
  if (!errors || !fieldPath) return undefined;
  const direct = errors[fieldPath];
  if (direct && direct.length > 0) return direct;
  const bracketPath = fieldPath.replace(/\.(\d+)(?=\.|$)/g, '[$1]');
  if (bracketPath !== fieldPath) {
    const byBracket = errors[bracketPath];
    if (byBracket && byBracket.length > 0) return byBracket;
  }
  const pointerPath = `/${fieldPath.replace(/\./g, '/')}`;
  const byPointer = errors[pointerPath];
  if (byPointer && byPointer.length > 0) return byPointer;
  return undefined;
}

/** Collects all fields (including arbitrarily nested object/array item fields) that declare `lookupToolId` */
export function collectLookupFields(
  fields: readonly UiFieldDescriptor[]
): { key: string; field: UiFieldDescriptor }[] {
  const result: { key: string; field: UiFieldDescriptor }[] = [];
  const visitItem = (itemPathKey: string, item: UiFieldDescriptor) => {
    if (item.lookupToolId) {
      result.push({ key: itemPathKey, field: item });
    }
    if (item.fields?.length) {
      visit(itemPathKey, item.fields);
    }
    if (item.items) {
      visitItem(`${itemPathKey}.*`, item.items);
    }
  };
  const visit = (prefix: string, list: readonly UiFieldDescriptor[]) => {
    for (const f of list) {
      const pathKey = prefix ? `${prefix}.${f.name}` : f.name;
      if (f.lookupToolId) {
        result.push({ key: pathKey, field: f });
      }
      if (f.fields?.length) {
        visit(pathKey, f.fields);
      }
      if (f.items) {
        visitItem(`${pathKey}.*`, f.items);
      }
    }
  };
  visit('', fields);
  return result;
}

/**
 * Loads foreign-key `<select>` options via the governed read tool (`lookupToolId`)
 * using `runtime.execute(..., { recipient: 'human' })` (`0` direct `fetch()` calls).
 */
export async function loadFieldLookupOptions(
  runtime: ToolRuntimeClient,
  field: UiFieldDescriptor
): Promise<UiSelectOption[]> {
  if (!field.lookupToolId) return [...(field.options ?? [])];
  const receipt = await runtime.execute(
    field.lookupToolId,
    (field.lookupInput ?? {}) as Record<string, unknown>,
    { recipient: 'human' }
  );
  const payload = receipt?.data as unknown;
  let records: unknown[] = [];
  if (Array.isArray(payload)) {
    records = payload;
  } else if (payload && typeof payload === 'object') {
    const obj = payload as Record<string, unknown>;
    const candidateKeys = ['items', 'records', 'results', 'options', 'rows', 'customers', 'data'];
    for (const k of candidateKeys) {
      if (Array.isArray(obj[k])) {
        records = obj[k] as unknown[];
        break;
      }
    }
    if (records.length === 0) {
      const firstArr = Object.values(obj).find((v) => Array.isArray(v));
      if (Array.isArray(firstArr)) records = firstArr;
    }
  }

  const valKey = field.lookupValueKey ?? 'id';
  const labelKey = field.lookupLabelKey ?? 'name';
  const labelArKey = field.lookupLabelArKey ?? 'nameAr';

  const loaded: UiSelectOption[] = [];
  for (const item of records) {
    if (item && typeof item === 'object') {
      const rec = item as Record<string, unknown>;
      const rawValue = rec[valKey] ?? rec.value ?? rec.code ?? rec.id;
      if (rawValue === undefined || rawValue === null) continue;
      const value = String(rawValue);
      const label = String(rec[labelKey] ?? rec.label ?? rec.title ?? value);
      const labelArRaw = rec[labelArKey] ?? rec.labelAr;
      loaded.push({
        value,
        label,
        ...(typeof labelArRaw === 'string' && labelArRaw.length > 0 ? { labelAr: labelArRaw } : {}),
      });
    } else if (typeof item === 'string' || typeof item === 'number') {
      loaded.push({ value: String(item), label: String(item) });
    }
  }

  // Merge static options + loaded options deduplicated by value
  const seen = new Set<string>();
  const merged: UiSelectOption[] = [];
  for (const opt of [...(field.options ?? []), ...loaded]) {
    const key = String(opt.value);
    if (!seen.has(key)) {
      seen.add(key);
      merged.push(opt);
    }
  }
  return merged;
}

/**
 * Sanitizes an untrusted client filename by stripping control characters, directory traversal,
 * path segments (`/` and `\`), and leading dots/whitespace. Returns `undefined` if empty or `.` / `..`.
 */
export function sanitizeBlobFilename(filename?: string): string | undefined {
  if (typeof filename !== 'string') return undefined;
  const noCtrl = filename.replace(/[\u0000-\u001F\u007F]/g, '');
  const segments = noCtrl.split(/[\\/]/);
  const base = (segments[segments.length - 1] ?? '').replace(/^[.\s]+/, '').trim();
  if (!base || base === '.' || base === '..') return undefined;
  return base;
}

/** Normalizes checkbox boolean values so `'false'` and `'0'` evaluate to `false`. */
export function parseCheckboxBoolean(raw: unknown): boolean {
  if (
    raw === false ||
    raw === 'false' ||
    raw === '0' ||
    raw === 0 ||
    raw === '' ||
    raw === null ||
    raw === undefined
  ) {
    return false;
  }
  if (typeof raw === 'string') {
    const normalized = raw.trim().toLowerCase();
    if (normalized === 'false' || normalized === '0') return false;
  }
  return Boolean(raw);
}

/** Reads a browser File / Blob / Uint8Array / ArrayBuffer into raw bytes (`0` Base64) */
export async function readFileLikeToBytes(
  fileLike: unknown
): Promise<{ bytes: Uint8Array; filename?: string; mimeType?: string } | null> {
  if (!fileLike) return null;
  if (fileLike instanceof Uint8Array) {
    return { bytes: fileLike };
  }
  if (fileLike instanceof ArrayBuffer) {
    return { bytes: new Uint8Array(fileLike) };
  }
  if (typeof fileLike === 'object') {
    const f = fileLike as {
      name?: unknown;
      type?: unknown;
      bytes?: unknown;
      arrayBuffer?: (() => Promise<ArrayBuffer>) | undefined;
      text?: (() => Promise<string>) | undefined;
    };
    const filename = typeof f.name === 'string' ? sanitizeBlobFilename(f.name) : undefined;
    const mimeType = typeof f.type === 'string' && f.type.length > 0 ? f.type : undefined;
    if (f.bytes instanceof Uint8Array) {
      return {
        bytes: f.bytes,
        ...(filename ? { filename } : {}),
        ...(mimeType ? { mimeType } : {}),
      };
    }
    if (typeof f.arrayBuffer === 'function') {
      const buf = await f.arrayBuffer();
      return {
        bytes: new Uint8Array(buf),
        ...(filename ? { filename } : {}),
        ...(mimeType ? { mimeType } : {}),
      };
    }
    if (typeof f.text === 'function') {
      const txt = await f.text();
      return {
        bytes: new TextEncoder().encode(txt),
        ...(filename ? { filename } : {}),
        ...(mimeType ? { mimeType } : {}),
      };
    }
  }
  return null;
}

const BLOB_HANDLE_RE = /^blob:sha256:[0-9a-f]{64}$/;
const DEFAULT_MAX_FIELD_BLOB_BYTES = 10 * 1024 * 1024;

const EXT_TO_MIME: Readonly<Record<string, string>> = {
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.csv': 'text/csv',
  '.json': 'application/json',
  '.txt': 'text/plain',
  '.xml': 'application/xml',
};

function matchesFieldAccept(
  accept: string,
  mimeType: string | undefined,
  filename: string | undefined
): boolean {
  const tokens = accept
    .split(',')
    .map((t) => t.trim().toLowerCase())
    .filter(Boolean);
  if (tokens.length === 0 || tokens.includes('*/*') || tokens.includes('*')) return true;

  const cleanMime = mimeType ? mimeType.split(';')[0]!.trim().toLowerCase() : undefined;
  const cleanName = sanitizeBlobFilename(filename)?.toLowerCase();

  for (const token of tokens) {
    if (token.startsWith('.')) {
      if (!cleanName || !cleanName.endsWith(token)) continue;
      if (!cleanMime) return true;
      const mappedMime = token === '.svg' ? 'image/svg+xml' : EXT_TO_MIME[token];
      if (
        (mappedMime && cleanMime === mappedMime) ||
        cleanMime === 'application/octet-stream' ||
        (token === '.csv' && (cleanMime === 'text/plain' || cleanMime === 'application/vnd.ms-excel'))
      ) {
        return true;
      }
    } else if (token.endsWith('/*')) {
      const prefix = token.slice(0, -1);
      if (cleanMime) {
        if (cleanMime === 'image/svg+xml') continue;
        if (cleanMime.startsWith(prefix)) return true;
      } else if (cleanName) {
        const extIdx = cleanName.lastIndexOf('.');
        const ext = extIdx >= 0 ? cleanName.slice(extIdx) : '';
        const inferredMime = EXT_TO_MIME[ext];
        if (inferredMime && inferredMime.startsWith(prefix)) return true;
      }
    } else {
      if (cleanMime) {
        if (cleanMime === token) return true;
      } else if (cleanName) {
        const extIdx = cleanName.lastIndexOf('.');
        const ext = extIdx >= 0 ? cleanName.slice(extIdx) : '';
        const inferredMime =
          ext === '.svg' && token === 'image/svg+xml' ? 'image/svg+xml' : EXT_TO_MIME[ext];
        if (inferredMime && inferredMime === token) return true;
      }
    }
  }
  return false;
}

/** Uploads raw bytes via `BlobUploadPort` and returns a `blob:sha256:<64hex>` handle (`0` Base64) */
export async function uploadFieldBlob(
  port: BlobUploadPort | undefined,
  fileLike: unknown,
  field: UiFieldDescriptor
): Promise<string> {
  const extracted = await readFileLikeToBytes(fileLike);
  if (!extracted) {
    throw new Error(`Unable to read selected file for "${field.label}"`);
  }
  const safeFilename = sanitizeBlobFilename(extracted.filename);
  if (
    field.accept &&
    field.accept.trim().length > 0 &&
    !matchesFieldAccept(field.accept, extracted.mimeType, safeFilename)
  ) {
    throw new Error(
      `File type "${extracted.mimeType ?? safeFilename ?? 'unknown'}" is not accepted for "${field.label}" (allowed: ${field.accept})`
    );
  }
  const effectiveMaxBytes = field.maxBytes ?? DEFAULT_MAX_FIELD_BLOB_BYTES;
  if (!Number.isFinite(effectiveMaxBytes) || effectiveMaxBytes <= 0) {
    throw new RangeError(`Invalid maxBytes configuration for "${field.label}"`);
  }
  if (extracted.bytes.byteLength > effectiveMaxBytes) {
    throw new Error(
      `File exceeds maximum size (${extracted.bytes.byteLength} > ${effectiveMaxBytes} bytes)`
    );
  }
  const uploader = port ?? getDefaultBlobUploadPort();
  const res = await uploader.upload(extracted.bytes, {
    ...(safeFilename ? { filename: safeFilename } : {}),
    ...(extracted.mimeType ? { mimeType: extracted.mimeType } : {}),
    fieldName: field.name,
  });
  if (!BLOB_HANDLE_RE.test(res.handle)) {
    throw new Error(`Invalid blob handle returned by upload port for "${field.label}"`);
  }
  return res.handle;
}

/** Populates initial form values from Zod `.default()` field metadata when omitted by caller */
export function seedDefaultFormValues<TValues extends Record<string, unknown>>(
  tool: ToolDefinition<any, any, any, any> | undefined,
  initialValues?: Partial<TValues> | undefined
): TValues {
  const base: Record<string, unknown> = { ...(initialValues ?? {}) };
  if (!tool) return base as TValues;
  let descriptor: UiFormDescriptor | null = null;
  try {
    descriptor = toUiFormDescriptor(tool);
  } catch {
    return base as TValues;
  }
  const applyFields = (
    target: Record<string, unknown>,
    fields: readonly UiFieldDescriptor[]
  ): void => {
    for (const f of fields) {
      if (target[f.name] === undefined && f.defaultValue !== undefined) {
        target[f.name] =
          typeof f.defaultValue === 'object' && f.defaultValue !== null
            ? JSON.parse(JSON.stringify(f.defaultValue))
            : f.defaultValue;
      } else if (f.type === 'object' && f.fields && f.fields.length > 0) {
        const hasNestedDefault = f.fields.some((sf) => sf.defaultValue !== undefined);
        if (target[f.name] !== undefined && typeof target[f.name] === 'object' && target[f.name] !== null) {
          const copy = { ...(target[f.name] as Record<string, unknown>) };
          applyFields(copy, f.fields);
          target[f.name] = copy;
        } else if (target[f.name] === undefined && hasNestedDefault) {
          const sub: Record<string, unknown> = {};
          applyFields(sub, f.fields);
          target[f.name] = sub;
        }
      }
    }
  };
  applyFields(base, descriptor.fields);
  return base as TValues;
}

function isUiWhitespaceChar(ch: string): boolean {
  const code = ch.charCodeAt(0);
  if (code === 0x20 || code === 0x09 || code === 0x0d || code === 0x0a || code === 0x0b || code === 0x0c) {
    return true;
  }
  if (code < 0x80) {
    return false;
  }
  return ch.trim().length === 0;
}

/**
 * Linear O(N) removal of inline JS stack frames (`\s+at\s+\S+\s+\([^)]+\).*$`).
 * Guarantees linear worst-case runtime on adversarial whitespace or repeated `' at ! ('` inputs.
 */
function stripInlineStackFrame(line: string): string {
  const len = line.length;
  let searchFrom = 0;
  while (searchFrom < len) {
    const atIdx = line.indexOf('at', searchFrom);
    if (atIdx === -1) {
      break;
    }
    searchFrom = atIdx + 2;
    if (atIdx === 0 || !isUiWhitespaceChar(line[atIdx - 1]!)) {
      continue;
    }

    let ws2End = atIdx + 2;
    while (ws2End < len && isUiWhitespaceChar(line[ws2End]!)) {
      ws2End++;
    }
    if (ws2End === atIdx + 2 || ws2End >= len) {
      continue;
    }

    let fnEnd = ws2End;
    while (fnEnd < len && !isUiWhitespaceChar(line[fnEnd]!)) {
      fnEnd++;
    }
    if (fnEnd === ws2End || fnEnd >= len) {
      continue;
    }

    let ws3End = fnEnd;
    while (ws3End < len && isUiWhitespaceChar(line[ws3End]!)) {
      ws3End++;
    }
    if (ws3End === fnEnd || ws3End >= len || line.charCodeAt(ws3End) !== 0x28) {
      continue;
    }
    if (ws3End + 1 >= len) {
      break;
    }
    // Empty `()` does not match `[^)]+`; skip in O(1)
    if (line.charCodeAt(ws3End + 1) === 0x29) {
      continue;
    }

    const closeIdx = line.indexOf(')', ws3End + 1);
    if (closeIdx === -1) {
      // No closing `)` exists anywhere in the remainder of the line
      break;
    }

    let start = atIdx - 1;
    while (start > 0 && isUiWhitespaceChar(line[start - 1]!)) {
      start--;
    }
    return line.slice(0, start);
  }
  return line;
}

/** Sanitizes runtime error messages to single-line PDPL-masked strings with zero stack frames */
export function sanitizeUiErrorMessage(err: unknown): string {
  const raw =
    err instanceof Error
      ? err.message
      : typeof err === 'object' && err !== null && 'message' in err
      ? String((err as { message?: unknown }).message ?? '')
      : String(err ?? '');
  const nlIdx = raw.indexOf('\n');
  const firstRawLine =
    nlIdx === -1
      ? raw
      : raw.slice(0, nlIdx > 0 && raw.charCodeAt(nlIdx - 1) === 0x0d ? nlIdx - 1 : nlIdx);
  const firstLine = stripInlineStackFrame(firstRawLine).trim();
  return maskFreeTextForUi(firstLine || 'Request failed');
}

/** Joins non-empty CSS class names into a single space-separated string, or `undefined` when empty. */
export function joinTaacClasses(
  ...classes: readonly (string | false | null | undefined)[]
): string | undefined {
  const joined = classes
    .filter((c): c is string => typeof c === 'string' && c.trim().length > 0)
    .map((c) => c.trim())
    .join(' ');
  return joined.length > 0 ? joined : undefined;
}

/** Filters undefined values out of a `data-taac-*` attribute record for clean slot forwarding. */
export function compactTaacDataAttributes(
  attrs: Readonly<Record<string, string | undefined>>
): Readonly<Record<string, string>> | undefined {
  const out: Record<string, string> = {};
  let count = 0;
  for (const [k, v] of Object.entries(attrs)) {
    if (v !== undefined) {
      out[k] = v;
      count += 1;
    }
  }
  return count > 0 ? out : undefined;
}

/** Deduplicates slot wrapper vs inner primitive data-testid while supporting third-party slots */
export function syncSlotTestId(wrapper: any, testId: string): void {
  if (!wrapper || typeof wrapper.querySelectorAll !== 'function') return;
  const selfAttr = wrapper.getAttribute?.('data-testid');
  const existingChild = Array.from(wrapper.querySelectorAll('[data-testid]') as Iterable<any>).find(
    (node) => node !== wrapper && node.getAttribute?.('data-testid') === testId
  );
  if (existingChild) {
    if (selfAttr === testId) wrapper.removeAttribute?.('data-testid');
    return;
  }
  const child = wrapper.firstElementChild;
  if (child && typeof child.setAttribute === 'function' && !child.getAttribute?.('data-testid')) {
    child.setAttribute('data-testid', testId);
    if (selfAttr === testId) wrapper.removeAttribute?.('data-testid');
  } else if (selfAttr !== testId) {
    wrapper.setAttribute?.('data-testid', testId);
  }
}

/** Scrubs free-text strings for Saudi National IDs, Iqamas, IBANs, phones, and emails via `maskPii` */
export function maskFreeTextForUi(text: string): string {
  if (!text) return text;
  return text
    .replace(/\bSA\d{2}(?:[\s-]?[0-9A-Z]){20}\b/gi, (m) => maskPii(m, 'saudi_iban'))
    .replace(/(?:(?<!\d)(?:\+|00)966[\s-]?5\d{8}|\b05\d{8}\b)/g, (m) => maskPii(m, 'phone'))
    .replace(/\b[12]\d{9}\b/g, (m) => maskPii(m, 'national_id'))
    .replace(
      /(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]+@(?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,}/g,
      (m) => maskPii(m, 'email')
    );
}

function inferFieldPiiCategory(key: string, fieldMap: ReadonlyMap<string, string>): string | undefined {
  const mapped = fieldMap.get(key);
  if (mapped) return mapped;
  const k = key.toLowerCase();
  if (k === 'nationalid' || k === 'national_id' || k === 'saudi_national_id') return 'national_id';
  if (k === 'iqama' || k === 'iqamaid' || k === 'iqama_id') return 'iqama';
  if (k === 'iban' || k === 'saudiiban' || k === 'saudi_iban') return 'saudi_iban';
  if (k === 'phone' || k === 'mobile' || k === 'phonenumber' || k === 'phone_number') return 'phone';
  if (k === 'email' || k === 'emailaddress' || k === 'email_address') return 'email';
  if (k === 'creditcard' || k === 'credit_card' || k === 'cardnumber' || k === 'card_number') return 'credit_card';
  if (k === 'secret' || k === 'password' || k === 'apikey' || k === 'api_key') return 'secret';
  return undefined;
}

/** Recursively masks PII values inside raw diff payloads before `<pre>` JSON fallback rendering */
export function maskDiffPayloadForDisplay(
  payload: unknown,
  descriptor?: UiFormDescriptor
): unknown {
  const fieldMap = new Map<string, string>();
  const collect = (fields?: readonly UiFieldDescriptor[]) => {
    for (const f of fields ?? []) {
      if (f.isPii) {
        fieldMap.set(f.name, f.piiCategory ?? 'secret');
      }
      if (f.fields) collect(f.fields);
      if (f.items?.fields) collect(f.items.fields);
    }
  };
  collect(descriptor?.fields);

  const walk = (val: unknown, currentKey?: string): unknown => {
    if (val === null || val === undefined) return val;
    if (typeof val === 'string') {
      const cat = currentKey ? inferFieldPiiCategory(currentKey, fieldMap) : undefined;
      if (cat) return maskPii(val, cat);
      return maskFreeTextForUi(val);
    }
    if (typeof val === 'number') {
      const cat = currentKey ? inferFieldPiiCategory(currentKey, fieldMap) : undefined;
      if (cat) return maskPii(String(val), cat);
      return val;
    }
    if (Array.isArray(val)) {
      return val.map((item) => walk(item, currentKey));
    }
    if (typeof val === 'object') {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
        out[k] = walk(v, k);
      }
      return out;
    }
    return val;
  };
  return walk(payload);
}

/** Formats receipt unix millisecond timestamps according to `locale` (`ar-SA` vs `en-US`) */
export function formatReceiptTimestamp(unixMs: number, locale: 'en' | 'ar' = 'en'): string {
  try {
    return new Date(unixMs).toLocaleTimeString(locale === 'ar' ? 'ar-SA' : 'en-US');
  } catch {
    return new Date(unixMs).toISOString();
  }
}

/** Formats an output cell with PDPL masking when `col.isPii` is true */
export function formatOutputCell(value: unknown, col?: UiOutputColumn): string {
  if (value === undefined || value === null) return '—';
  const str =
    typeof value === 'object' ? JSON.stringify(value) : String(value);
  if (col?.isPii) {
    if (!str.trim()) return '••••••••';
    return col.piiCategory ? maskPii(str, col.piiCategory) || '••••••••' : '••••••••';
  }
  return maskFreeTextForUi(str);
}

/** Extracts normalized row objects from tool output data according to `UiOutputDescriptor` */
export function extractOutputRows(
  data: unknown,
  descriptor: UiOutputDescriptor
): Record<string, unknown>[] {
  let target: unknown = data;
  if (descriptor.itemsPath && data && typeof data === 'object' && !Array.isArray(data)) {
    target = (data as Record<string, unknown>)[descriptor.itemsPath];
  } else if (!Array.isArray(data) && data && typeof data === 'object') {
    const obj = data as Record<string, unknown>;
    if (descriptor.kind === 'kv') {
      return [obj];
    }
    const candidate = ['items', 'rows', 'records', 'results'].find((k) => Array.isArray(obj[k]));
    if (candidate) {
      target = obj[candidate];
    } else {
      return [obj];
    }
  }
  if (Array.isArray(target)) {
    return target.map((item) =>
      item && typeof item === 'object' && !Array.isArray(item)
        ? (item as Record<string, unknown>)
        : { value: item }
    );
  }
  if (target && typeof target === 'object') {
    return [target as Record<string, unknown>];
  }
  if (target !== undefined && target !== null) {
    return [{ value: target }];
  }
  return [];
}

/** Resolves explicit or auto-inferred output columns from `UiOutputDescriptor` + sample rows */
export function resolveOutputColumns(
  rows: readonly Record<string, unknown>[],
  descriptor: UiOutputDescriptor
): UiOutputColumn[] {
  if (descriptor.columns && descriptor.columns.length > 0) {
    return [...descriptor.columns];
  }
  const first = rows[0];
  if (!first) return [];
  return Object.keys(first).map((key) => ({
    key,
    label: key
      .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
      .replace(/[_-]+/g, ' ')
      .replace(/\b\w/g, (c) => c.toUpperCase()),
  }));
}

/** Zero-runtime-byte `InferToolMap` form controller factory accepting Runtime, Registry, Tool tuple, or ToolMap */
export function createTypedToolFormController<TTools, K extends ToolIds<TTools>>(
  options: Omit<
    ToolFormControllerOptions<
      ToolInputById<TTools, K> & Record<string, unknown>,
      ToolOutputById<TTools, K>
    >,
    'tool'
  > & {
    tool: ToolDefinition<ToolInputById<TTools, K>, ToolOutputById<TTools, K>, any, any> & { id: K };
  }
): ToolFormController<
  ToolInputById<TTools, K> & Record<string, unknown>,
  ToolOutputById<TTools, K>
> {
  return new ToolFormController<
    ToolInputById<TTools, K> & Record<string, unknown>,
    ToolOutputById<TTools, K>
  >(options);
}
