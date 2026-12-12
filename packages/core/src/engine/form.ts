// SPDX-License-Identifier: Apache-2.0
/**
 * J-TaaC Human Auto-UI Form Compiler & Zod v4 Introspection
 *
 * Compiles ToolDefinition input schemas into UiFormDescriptor metadata
 * for headless form controllers and 70/20/10 UI components.
 *
 * Enforces:
 * - Recursive Zod v4 schema introspection across objects, arrays, optionals, nullables, defaults, pipes/effects
 * - Field metadata extraction: name, type, label, labelAr, description, placeholder, defaultValue, required
 * - Constraint extraction: min, max, step, pattern (regex source)
 * - Select options extraction for z.enum and z.nativeEnum (ignoring reverse numeric mappings)
 * - Saudi PDPL Article 29 PII metadata extraction & deterministic maskedPlaceholders
 * - Form-level metadata: toolId, name, summary, mutates, minRole, riskLevel
 *
 * 100% browser-bundler-safe. Zero node:* imports.
 */

import { z } from 'zod';
import {
  BLOB_HANDLE_REGEX,
  type ToolDefinition,
  type ToolReversibility,
  type Role,
  type UiOutputDescriptor,
} from '../types.ts';
import { PII_METADATA_SYMBOL, PiiSessionVault, type PiiOptions } from '../policy/pdpl.ts';
import { generateCsprngHex } from '../crypto/web.ts';
import { extractStandardJsonSchema, inlineJsonSchemaRefs } from './schema.ts';

/** Supported Auto-UI input widget kinds derived from tool schemas. */
export type UiFieldType =
  | 'string'
  | 'number'
  | 'boolean'
  | 'select'
  | 'date'
  | 'object'
  | 'array'
  | 'blob';

/** Numeric and regex validation bounds extracted for an Auto-UI form field. */
export interface UiFieldConstraints {
  min?: number | undefined;
  max?: number | undefined;
  step?: number | undefined;
  pattern?: string | undefined;
}

/** Bilingual selectable option metadata extracted from enums or literals. */
export interface UiSelectOption {
  label: string;
  labelAr?: string | undefined;
  value: string | number;
}

/** Discriminated-union branch descriptor used by Auto-UI to render conditional subforms. */
export interface UiUnionBranchDescriptor {
  discriminatorValue?: string | number | boolean | undefined;
  label?: string | undefined;
  type: UiFieldType;
  fields?: UiFieldDescriptor[] | undefined;
  options?: UiSelectOption[] | undefined;
}

/** Complete framework-neutral UI descriptor for a single introspected form field. */
export interface UiFieldDescriptor {
  name: string;
  type: UiFieldType;
  label: string;
  labelAr?: string | undefined;
  description?: string | undefined;
  placeholder?: string | undefined;
  defaultValue?: unknown;
  required: boolean;
  constraints?: UiFieldConstraints | undefined;
  options?: UiSelectOption[] | undefined;
  isPii?: boolean | undefined;
  piiCategory?: string | undefined;
  maskedPlaceholder?: string | undefined;
  isBlobHandle?: boolean | undefined;
  accept?: string | undefined;
  maxBytes?: number | undefined;
  lookupToolId?: string | undefined;
  lookupValueKey?: string | undefined;
  lookupLabelKey?: string | undefined;
  lookupLabelArKey?: string | undefined;
  lookupInput?: Record<string, unknown> | undefined;
  fields?: UiFieldDescriptor[] | undefined;
  items?: UiFieldDescriptor | undefined;
  recordKey?: UiFieldDescriptor | undefined;
  recordValue?: UiFieldDescriptor | undefined;
  tupleItems?: UiFieldDescriptor[] | undefined;
  discriminator?: string | undefined;
  branches?: UiUnionBranchDescriptor[] | undefined;
}

/** Tool-level form header, RBAC, risk, and reversibility metadata for Auto-UI. */
export interface UiFormMetadata {
  toolId: string;
  name: string;
  summary: string;
  summaryAr?: string | undefined;
  tags?: readonly string[] | undefined;
  outputDescriptor?: UiOutputDescriptor | undefined;
  mutates: boolean;
  minRole: Role;
  riskLevel: 'low' | 'medium' | 'high' | 'critical';
  reversibility?: ToolReversibility | undefined;
  scaffolded?: boolean | undefined;
  irreversibleReason?: string | undefined;
  requiresStepUp?: boolean | undefined;
  stepUpReason?: string | undefined;
}

/** Complete compiled Auto-UI form descriptor produced by `toUiFormDescriptor`. */
export interface UiFormDescriptor extends UiFormMetadata {
  fields: UiFieldDescriptor[];
  discriminator?: string | undefined;
  branches?: UiUnionBranchDescriptor[] | undefined;
}

/* ========================================================================= */
/* Helper Functions                                                          */
/* ========================================================================= */

/**
 * Humanizes tool IDs (e.g. 'customer.register' -> 'Customer Register', 'invoice.issueZatca' -> 'Invoice Issue Zatca').
 */
export function humanizeIdentifier(id: string): string {
  if (!id) return '';
  return id
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[._-]+/g, ' ')
    .trim()
    .split(/\s+/)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}

/**
 * Humanizes field keys (e.g. 'firstName' -> 'First Name', 'subtotalHalalas' -> 'Subtotal Halalas').
 */
export function humanizeFieldName(name: string): string {
  if (!name) return '';
  return name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[._-]+/g, ' ')
    .trim()
    .split(/\s+/)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}

// Lazy module-level pure JS vault instance for generating standard masked placeholders
let sharedVault: PiiSessionVault | undefined;
function getSharedPlaceholderVault(): PiiSessionVault {
  if (!sharedVault) {
    sharedVault = new PiiSessionVault(generateCsprngHex(32));
  }
  return sharedVault;
}

/**
 * Generates standard deterministic Saudi PDPL Article 29 masked placeholders.
 */
export function generateMaskedPlaceholder(category: string): string {
  const vault = getSharedPlaceholderVault();
  const cat = (category || '').toLowerCase();
  switch (cat) {
    case 'saudi_national_id':
    case 'national_id':
      return vault.mask('1000000890', 'saudi_national_id');
    case 'iqama':
      return vault.mask('2000000890', 'iqama');
    case 'zatca_tin':
      return vault.mask('300000000000003', 'zatca_tin');
    case 'saudi_iban':
    case 'iban':
      return vault.mask('SA0380000000000000001234', 'saudi_iban');
    case 'phone':
    case 'mobile':
      return vault.mask('+966500001234', 'phone');
    case 'email':
      return vault.mask('user@example.com', 'email');
    case 'credit_card':
    case 'card_number':
      return vault.mask('4000000000001234', 'credit_card');
    case 'ipv4_public':
      return vault.mask('203.0.113.45', 'ipv4_public');
    case 'mac_address':
      return vault.mask('00:1A:2B:3C:4D:5E', 'mac_address');
    case 'aws_access_key':
      return vault.mask('AKIAIOSFODNN7EXAMPLE', 'aws_access_key');
    case 'jwt_bearer':
      return vault.mask('eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyIn0.signature12345678', 'jwt_bearer');
    case 'name':
      return vault.mask('First Last', 'name');
    case 'address':
      return vault.mask('Riyadh City', 'address');
    default:
      return '********';
  }
}

/**
 * Extracts attached PII metadata from a schema node.
 */
function extractPiiMeta(schema: unknown): PiiOptions | undefined {
  if (!schema || typeof schema !== 'object') return undefined;
  const s = schema as any;
  if (s[PII_METADATA_SYMBOL]) return s[PII_METADATA_SYMBOL];
  if (s['x-taac-pii'] && typeof s['x-taac-pii'] === 'object') return s['x-taac-pii'];
  if (typeof s.meta === 'function') {
    const m = s.meta();
    if (m && typeof m === 'object') {
      if (m.pii) return m.pii;
      if (m['x-taac-pii']) return m['x-taac-pii'];
    }
  }
  const def = s._zod?.def ?? s.def ?? s._def;
  if (def?.meta?.pii) return def.meta.pii;
  if (def?.meta?.['x-taac-pii']) return def.meta['x-taac-pii'];
  return undefined;
}

function readNormalizedMeta(schema: unknown): Record<string, any> | undefined {
  if (!schema || typeof schema !== 'object') return undefined;
  const s = schema as any;
  const raw =
    typeof s.meta === 'function'
      ? s.meta()
      : (s.meta ?? s.def?.meta ?? s._def?.meta);
  if (!raw || typeof raw !== 'object') return undefined;
  const norm: Record<string, any> = { ...raw };
  if (norm.pii === undefined && norm['x-taac-pii'] !== undefined) norm.pii = norm['x-taac-pii'];
  if (norm.label === undefined && norm['x-taac-label'] !== undefined) norm.label = norm['x-taac-label'];
  if (norm.labelAr === undefined && norm['x-taac-labelAr'] !== undefined) {
    norm.labelAr = norm['x-taac-labelAr'];
  }
  if (norm.placeholder === undefined && norm['x-taac-placeholder'] !== undefined) {
    norm.placeholder = norm['x-taac-placeholder'];
  }
  if (norm.fieldType === undefined && norm['x-taac-fieldType'] !== undefined) {
    norm.fieldType = norm['x-taac-fieldType'];
  }
  if (norm.lookupToolId === undefined && norm['x-taac-lookupToolId'] !== undefined) {
    norm.lookupToolId = norm['x-taac-lookupToolId'];
  }
  return norm;
}

function getSchemaDef(schema: unknown): any {
  if (!schema || typeof schema !== 'object') return undefined;
  const s = schema as any;
  return s._zod?.def ?? s.def ?? s._def;
}

function getSchemaType(schema: unknown): string | undefined {
  if (!schema || typeof schema !== 'object') return undefined;
  const s = schema as any;
  const def = getSchemaDef(s);
  return def?.type ?? s.type;
}

const WRAPPER_TYPES = new Set([
  'optional',
  'exactOptional',
  'nullable',
  'nullish',
  'default',
  'readonly',
  'catch',
  'prefault',
  'nonoptional',
  'pipe',
  'transform',
  'effects',
  'custom',
  'lazy',
  'promise',
]);

const MAX_FORM_INTROSPECTION_DEPTH = 12;

interface FormIntrospectionContext {
  activeAncestors: ReadonlySet<object>;
  depth: number;
}

const DEFAULT_FORM_CTX: FormIntrospectionContext = {
  activeAncestors: new Set<object>(),
  depth: 0,
};

interface UnwrappedFieldState {
  underlying: any;
  isOptional: boolean;
  isNullable: boolean;
  hasExplicitDefault: boolean;
  defaultValue?: unknown;
  meta: Record<string, any>;
  piiMeta?: PiiOptions | undefined;
  extraCheckNodes: any[];
  visitedNodes: object[];
  hitCycle: boolean;
}

function collectPipeOutState(
  outNode: any,
  visited = new WeakSet<object>()
): {
  metas: Record<string, any>[];
  piiMeta?: PiiOptions | undefined;
  nodes: any[];
  underlying?: any;
} {
  const metas: Record<string, any>[] = [];
  const nodes: any[] = [];
  let piiMeta: PiiOptions | undefined;
  let curr = outNode;

  while (curr && typeof curr === 'object' && !visited.has(curr)) {
    visited.add(curr);
    nodes.push(curr);

    const pii = extractPiiMeta(curr);
    if (pii && !piiMeta) {
      piiMeta = pii;
    }

    const meta = readNormalizedMeta(curr);
    if (meta) {
      metas.push(meta);
      if (meta.pii && !piiMeta) {
        piiMeta = meta.pii;
      }
    }

    const def = getSchemaDef(curr);
    const type = def?.type ?? curr.type;
    if (type === 'pipe') {
      const nestedOut = collectPipeOutState(def?.out, visited);
      metas.push(...nestedOut.metas);
      nodes.push(...nestedOut.nodes);
      if (!piiMeta && nestedOut.piiMeta) {
        piiMeta = nestedOut.piiMeta;
      }
      curr = def?.in;
      continue;
    }

    if (!WRAPPER_TYPES.has(type)) {
      break;
    }

    let inner: any;
    if (type === 'lazy') {
      inner = typeof def?.getter === 'function' ? def.getter() : undefined;
    } else if (typeof curr.unwrap === 'function') {
      try {
        inner = curr.unwrap();
      } catch {
        inner = undefined;
      }
    }
    inner ??= def?.innerType ?? def?.schema;
    if (inner && inner !== curr) {
      curr = inner;
    } else {
      break;
    }
  }

  return { metas, piiMeta, nodes, underlying: curr };
}

function shallowUnwrapType(node: any): UiFieldType {
  let curr = node;
  const seen = new WeakSet<object>();
  while (curr && typeof curr === 'object' && !seen.has(curr)) {
    seen.add(curr);
    const def = getSchemaDef(curr);
    const type = def?.type ?? curr.type;
    if (type === 'lazy') {
      curr = typeof def?.getter === 'function' ? def.getter() : undefined;
      continue;
    }
    if (type === 'pipe') {
      const inType = getSchemaType(def?.in);
      curr = inType === 'transform' ? def?.out : def?.in;
      continue;
    }
    if (WRAPPER_TYPES.has(type)) {
      curr = def?.innerType ?? def?.schema;
      continue;
    }
    break;
  }
  return resolveFieldType(curr);
}

/**
 * Recursively unwraps modifiers (optional, default, nullable, readonly, catch, prefault, nonoptional, transform/pipe, lazy, nullish unions),
 * accumulating metadata, default value, and optionality while preserving container schemas.
 */
function unwrapFieldSchema(
  schema: any,
  activeAncestors: ReadonlySet<object> = DEFAULT_FORM_CTX.activeAncestors
): UnwrappedFieldState {
  let curr = schema;
  let isOptional = false;
  let isNullable = false;
  let sawNonOptional = false;
  let hasExplicitDefault = false;
  let defaultValue: unknown = undefined;
  const metas: Record<string, any>[] = [];
  let piiMeta: PiiOptions | undefined = undefined;
  const extraCheckNodes: any[] = [];
  const visitedNodes: object[] = [];
  const seenLocal = new WeakSet<object>();
  let hitCycle = false;

  while (curr && typeof curr === 'object') {
    if (activeAncestors.has(curr) || seenLocal.has(curr)) {
      hitCycle = true;
      break;
    }
    seenLocal.add(curr);
    visitedNodes.push(curr);

    const pii = extractPiiMeta(curr);
    if (pii && !piiMeta) {
      piiMeta = pii;
    }

    const meta = readNormalizedMeta(curr);
    if (meta) {
      metas.push(meta);
      if (meta.pii && !piiMeta) {
        piiMeta = meta.pii;
      }
    }

    const def = getSchemaDef(curr);
    const type = def?.type ?? curr.type;

    if (type === 'nonoptional') {
      sawNonOptional = true;
    }
    const safeCheckOptOrNull =
      type !== 'lazy' &&
      type !== 'pipe' &&
      type !== 'union' &&
      type !== 'intersection' &&
      type !== 'transform';
    if (
      type === 'optional' ||
      type === 'exactOptional' ||
      (safeCheckOptOrNull &&
        typeof curr.isOptional === 'function' &&
        (() => {
          try {
            return Boolean(curr.isOptional());
          } catch {
            return false;
          }
        })())
    ) {
      isOptional = true;
    }
    if (
      type === 'nullable' ||
      (safeCheckOptOrNull &&
        typeof curr.isNullable === 'function' &&
        (() => {
          try {
            return Boolean(curr.isNullable());
          } catch {
            return false;
          }
        })())
    ) {
      isNullable = true;
    }
    if (type === 'default' || type === 'prefault') {
      isOptional = true;
      hasExplicitDefault = true;
      if (defaultValue === undefined && def && 'defaultValue' in def) {
        defaultValue = typeof def.defaultValue === 'function' ? def.defaultValue() : def.defaultValue;
      }
    }
    if (type === 'catch') {
      hasExplicitDefault = true;
      if (defaultValue === undefined && def && 'catchValue' in def) {
        defaultValue =
          typeof def.catchValue === 'function' ? def.catchValue({ issues: [] }) : def.catchValue;
      }
    }

    // Unwrap nullable / optional unions with a single non-nullish branch (e.g. z.union([T, z.null()]))
    if (type === 'union' && !def?.discriminator && Array.isArray(def?.options)) {
      let sawNull = false;
      let sawUndefined = false;
      const nonNullish: any[] = [];
      for (const opt of def.options) {
        const optType = getSchemaType(opt);
        if (optType === 'null') {
          sawNull = true;
        } else if (optType === 'undefined' || optType === 'void') {
          sawUndefined = true;
        } else {
          nonNullish.push(opt);
        }
      }
      if (sawNull) isNullable = true;
      if (sawUndefined) isOptional = true;
      if (nonNullish.length === 1 && nonNullish[0] && nonNullish[0] !== curr) {
        curr = nonNullish[0];
        continue;
      }
      break;
    }

    // Unwrap pipe (.pipe() / .transform() / z.preprocess()), inspecting BOTH def.in AND def.out
    if (type === 'pipe') {
      const inNode = def?.in ?? curr.in;
      const outNode = def?.out ?? curr.out;
      const inType = getSchemaType(inNode);
      const outType = getSchemaType(outNode);
      const outState = collectPipeOutState(outNode);

      if (!piiMeta && outState.piiMeta) {
        piiMeta = outState.piiMeta;
      }
      metas.push(...outState.metas);

      if (
        inType === 'transform' ||
        ((inType === 'any' || inType === 'unknown') && outNode && outType !== 'transform')
      ) {
        if (outNode && outNode !== curr) {
          curr = outNode;
          continue;
        }
      } else {
        for (const n of outState.nodes) {
          extraCheckNodes.push(n);
        }
        if (inNode && inNode !== curr) {
          curr = inNode;
          continue;
        }
      }
      break;
    }

    if (type === 'lazy') {
      let inner: any;
      if (typeof def?.getter === 'function') {
        inner = def.getter();
      } else if (typeof curr.unwrap === 'function') {
        try {
          inner = curr.unwrap();
        } catch {
          inner = undefined;
        }
      }
      if (inner && inner !== curr) {
        curr = inner;
        continue;
      }
      break;
    }

    // Legacy ZodEffects
    if (def?.typeName === 'ZodEffects' && def?.schema && def.schema !== curr) {
      curr = def.schema;
      continue;
    }

    // Do NOT unwrap arrays or objects (ZodArray.unwrap() unboxes element, which breaks array type)
    if (!WRAPPER_TYPES.has(type)) {
      break;
    }

    let inner: any = undefined;
    if (typeof curr.unwrap === 'function') {
      try {
        inner = curr.unwrap();
      } catch {
        // Fall back to def inspection
      }
    }
    if (!inner) {
      inner = def?.innerType ?? def?.schema ?? def?.in;
    }

    if (inner && inner !== curr) {
      curr = inner;
    } else {
      break;
    }
  }

  if (sawNonOptional) {
    isOptional = false;
  }

  // Merge metadata: inner layers first, outer layers override
  const mergedMeta = Object.assign({}, ...metas.reverse());

  return {
    underlying: curr,
    isOptional,
    isNullable,
    hasExplicitDefault,
    defaultValue,
    meta: mergedMeta,
    piiMeta,
    extraCheckNodes,
    visitedNodes,
    hitCycle,
  };
}

/**
 * Resolves the UI field type from an underlying schema node.
 */
function resolveFieldType(underlying: any): UiFieldType {
  const def = getSchemaDef(underlying);
  const type = def?.type ?? underlying?.type;

  if (type === 'string') return 'string';
  if (type === 'number') return 'number';
  if (type === 'bigint') return 'string';
  if (type === 'boolean') return 'boolean';
  if (type === 'date') return 'date';
  if (type === 'enum') return 'select';
  if (type === 'literal') {
    const vals = Array.isArray(def?.values) ? def.values : [];
    if (vals.length === 1 && typeof vals[0] === 'boolean') return 'boolean';
    if (vals.some((v: unknown) => typeof v === 'string' || typeof v === 'number')) return 'select';
    return 'string';
  }
  if (
    type === 'object' ||
    type === 'record' ||
    (underlying && typeof underlying.shape === 'object') ||
    (underlying && typeof underlying.shape === 'function')
  ) {
    return 'object';
  }
  if (type === 'array' || type === 'tuple' || underlying?.element || def?.element) {
    return 'array';
  }

  const cname = underlying?.constructor?.name;
  if (cname === 'ZodString' || cname === 'ZodBigInt') return 'string';
  if (cname === 'ZodNumber') return 'number';
  if (cname === 'ZodBoolean') return 'boolean';
  if (cname === 'ZodDate') return 'date';
  if (cname === 'ZodEnum' || cname === 'ZodNativeEnum' || cname === 'ZodLiteral') return 'select';
  if (cname === 'ZodObject' || cname === 'ZodRecord') return 'object';
  if (cname === 'ZodArray' || cname === 'ZodTuple') return 'array';

  return 'string';
}

function toSafeNumberBound(val: unknown): number | undefined {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'bigint') {
    if (val >= BigInt(Number.MIN_SAFE_INTEGER) && val <= BigInt(Number.MAX_SAFE_INTEGER)) {
      return Number(val);
    }
  }
  return undefined;
}

/**
 * Extracts constraints (min, max, step, pattern) from Zod checks and metadata.
 */
function extractConstraints(
  schema: any,
  underlying: any,
  meta: any,
  extraNodes: any[] = []
): UiFieldConstraints | undefined {
  const constraints: UiFieldConstraints = {};
  const underlyingType = getSchemaType(underlying);
  const matchingExtras = extraNodes.filter((n) => {
    const nt = getSchemaType(n);
    return nt !== undefined && nt === underlyingType;
  });

  const checksList: any[] = [];
  for (const sourceNode of [schema, underlying, ...matchingExtras]) {
    const sDef = getSchemaDef(sourceNode);
    if (Array.isArray(sDef?.checks)) {
      checksList.push(...sDef.checks);
    }
  }

  for (const c of checksList) {
    const def = c._zod?.def ?? c.def ?? c;
    const kind = def.check ?? def.kind;

    if (kind === 'min_length') {
      const bound = toSafeNumberBound(def.minimum ?? def.value);
      if (bound !== undefined) constraints.min = bound;
    } else if (kind === 'greater_than') {
      if (def.value instanceof Date) {
        constraints.min = def.value.getTime();
      } else {
        const bound = toSafeNumberBound(def.value);
        if (bound !== undefined) constraints.min = bound;
      }
    } else if (kind === 'min') {
      if (def.value instanceof Date) {
        constraints.min = def.value.getTime();
      } else {
        const bound = toSafeNumberBound(def.value ?? def.minimum);
        if (bound !== undefined) constraints.min = bound;
      }
    }

    if (kind === 'max_length') {
      const bound = toSafeNumberBound(def.maximum ?? def.value);
      if (bound !== undefined) constraints.max = bound;
    } else if (kind === 'less_than') {
      if (def.value instanceof Date) {
        constraints.max = def.value.getTime();
      } else {
        const bound = toSafeNumberBound(def.value);
        if (bound !== undefined) constraints.max = bound;
      }
    } else if (kind === 'max') {
      if (def.value instanceof Date) {
        constraints.max = def.value.getTime();
      } else {
        const bound = toSafeNumberBound(def.value ?? def.maximum);
        if (bound !== undefined) constraints.max = bound;
      }
    }

    if (kind === 'multiple_of' || kind === 'multipleOf') {
      const bound = toSafeNumberBound(def.value);
      if (bound !== undefined) constraints.step = bound;
    }

    if (kind === 'string_format' && def.format === 'regex' && def.pattern instanceof RegExp) {
      constraints.pattern = def.pattern.source;
    } else if (kind === 'regex') {
      const regex = def.pattern ?? def.regex;
      if (regex instanceof RegExp) constraints.pattern = regex.source;
      else if (typeof regex === 'string') constraints.pattern = regex;
    }
  }

  // Developer metadata explicit overrides
  if (meta?.min !== undefined && constraints.min === undefined) constraints.min = Number(meta.min);
  if (meta?.max !== undefined && constraints.max === undefined) constraints.max = Number(meta.max);
  if (meta?.step !== undefined && constraints.step === undefined) constraints.step = Number(meta.step);
  if (meta?.pattern !== undefined && constraints.pattern === undefined) {
    constraints.pattern = String(meta.pattern);
  }

  if (
    (underlyingType === 'bigint' || underlying?.constructor?.name === 'ZodBigInt') &&
    constraints.pattern === undefined
  ) {
    constraints.pattern = '^-?\\d+$';
  }

  return Object.keys(constraints).length > 0 ? constraints : undefined;
}

/**
 * Extracts select options for ZodEnum, ZodNativeEnum, and ZodLiteral, filtering out reverse numeric mapping entries.
 */
function extractSelectOptions(underlying: any, meta: any): UiSelectOption[] | undefined {
  if (Array.isArray(meta?.options)) {
    return meta.options;
  }

  const def = getSchemaDef(underlying);
  const type = def?.type ?? underlying?.type;

  if (type === 'literal' || underlying?.constructor?.name === 'ZodLiteral') {
    const vals = Array.isArray(def?.values)
      ? def.values
      : def?.value !== undefined
        ? [def.value]
        : [];
    const opts = vals
      .filter((v: unknown) => typeof v === 'string' || typeof v === 'number')
      .map((v: string | number) => ({ label: String(v), value: v }));
    return opts.length > 0 ? opts : undefined;
  }

  if (def?.entries && typeof def.entries === 'object') {
    const opts: UiSelectOption[] = [];
    for (const [key, val] of Object.entries(def.entries)) {
      // In TypeScript numeric enums, reverse mappings have numeric keys (e.g. '1': 'Low')
      if (!isNaN(Number(key))) continue;
      opts.push({ label: key, value: val as string | number });
    }
    return opts;
  }

  if (Array.isArray(underlying?.options)) {
    return underlying.options.map((opt: unknown) => ({
      label: String(opt),
      value: opt as string | number,
    }));
  }

  return undefined;
}

function dedupeSelectOptions(options: UiSelectOption[]): UiSelectOption[] {
  const deduped: UiSelectOption[] = [];
  const seen = new Set<string>();
  for (const opt of options) {
    const key = `${typeof opt.value}:${String(opt.value)}`;
    if (!seen.has(key)) {
      seen.add(key);
      deduped.push(opt);
    }
  }
  return deduped;
}

function mergeBranchFieldLists(
  branchFieldLists: UiFieldDescriptor[][],
  isUnion: boolean
): UiFieldDescriptor[] {
  const totalBranches = branchFieldLists.length;
  if (totalBranches === 0) return [];

  const grouped = new Map<string, { list: UiFieldDescriptor[]; count: number }>();
  for (const fields of branchFieldLists) {
    const seenInBranch = new Set<string>();
    for (const field of fields) {
      let entry = grouped.get(field.name);
      if (!entry) {
        entry = { list: [], count: 0 };
        grouped.set(field.name, entry);
      }
      entry.list.push(field);
      if (!seenInBranch.has(field.name)) {
        seenInBranch.add(field.name);
        entry.count += 1;
      }
    }
  }

  const merged: UiFieldDescriptor[] = [];
  for (const { list, count } of grouped.values()) {
    const first = { ...list[0]! };
    if (list.length === 1) {
      if (isUnion && count < totalBranches) {
        first.required = false;
      }
      merged.push(first);
      continue;
    }

    let required = isUnion ? count === totalBranches && list.every((f) => f.required) : list.some((f) => f.required);
    let combinedType = first.type;
    const allOptions = list.flatMap((f) => f.options ?? []);
    const mergedOptions = allOptions.length > 0 ? dedupeSelectOptions(allOptions) : undefined;
    if (mergedOptions && mergedOptions.length > 1) {
      combinedType = 'select';
    }

    const mergedConstraints = list.reduce<UiFieldConstraints | undefined>((acc, f) => {
      if (!f.constraints) return acc;
      return { ...(acc ?? {}), ...f.constraints };
    }, undefined);

    const piiSource = list.find((f) => f.isPii);
    const labelAr = list.find((f) => f.labelAr)?.labelAr;
    const description = list.find((f) => f.description)?.description;
    const placeholder = list.find((f) => f.placeholder)?.placeholder;
    const lookupSource = list.find((f) => f.lookupToolId);

    const allNestedObjectFields = list.filter((f) => f.fields && f.fields.length > 0).map((f) => f.fields!);
    const mergedNestedFields =
      allNestedObjectFields.length > 0 ? mergeBranchFieldLists(allNestedObjectFields, isUnion) : undefined;

    const defaults = list.map((f) => f.defaultValue).filter((v) => v !== undefined);
    const sameDefault =
      defaults.length === list.length &&
      defaults.every((v) => JSON.stringify(v) === JSON.stringify(defaults[0]));

    const out: UiFieldDescriptor = {
      name: first.name,
      type: combinedType,
      label: first.label,
      required,
    };
    if (labelAr !== undefined) out.labelAr = labelAr;
    if (description !== undefined) out.description = description;
    if (placeholder !== undefined) out.placeholder = placeholder;
    if (sameDefault && defaults[0] !== undefined) out.defaultValue = defaults[0];
    if (mergedConstraints && Object.keys(mergedConstraints).length > 0) {
      out.constraints = mergedConstraints;
    }
    if (mergedOptions && mergedOptions.length > 0) out.options = mergedOptions;
    if (piiSource?.isPii) {
      out.isPii = true;
      if (piiSource.piiCategory) out.piiCategory = piiSource.piiCategory;
      if (piiSource.maskedPlaceholder) out.maskedPlaceholder = piiSource.maskedPlaceholder;
    }
    if (first.isBlobHandle || list.some((f) => f.isBlobHandle)) out.isBlobHandle = true;
    if (lookupSource?.lookupToolId) {
      out.lookupToolId = lookupSource.lookupToolId;
      if (lookupSource.lookupValueKey) out.lookupValueKey = lookupSource.lookupValueKey;
      if (lookupSource.lookupLabelKey) out.lookupLabelKey = lookupSource.lookupLabelKey;
      if (lookupSource.lookupLabelArKey) out.lookupLabelArKey = lookupSource.lookupLabelArKey;
      if (lookupSource.lookupInput) out.lookupInput = lookupSource.lookupInput;
    }
    if (mergedNestedFields && mergedNestedFields.length > 0) out.fields = mergedNestedFields;
    if (first.items) out.items = first.items;
    if (first.recordKey) out.recordKey = first.recordKey;
    if (first.recordValue) out.recordValue = first.recordValue;
    if (first.tupleItems) out.tupleItems = first.tupleItems;
    if (first.discriminator) out.discriminator = first.discriminator;
    if (first.branches) out.branches = first.branches;

    merged.push(out);
  }

  return merged;
}

function enrichFieldFromPeer(base: UiFieldDescriptor, peer: UiFieldDescriptor): UiFieldDescriptor {
  const out: UiFieldDescriptor = { ...base };
  if (!out.labelAr && peer.labelAr) out.labelAr = peer.labelAr;
  if (!out.description && peer.description) out.description = peer.description;
  if (!out.placeholder && peer.placeholder) out.placeholder = peer.placeholder;
  if (!out.isPii && peer.isPii) {
    out.isPii = true;
    out.piiCategory = peer.piiCategory;
    out.maskedPlaceholder = peer.maskedPlaceholder;
    if (!out.placeholder && peer.maskedPlaceholder) out.placeholder = peer.maskedPlaceholder;
  }
  if (!out.lookupToolId && peer.lookupToolId) {
    out.lookupToolId = peer.lookupToolId;
    if (peer.lookupValueKey) out.lookupValueKey = peer.lookupValueKey;
    if (peer.lookupLabelKey) out.lookupLabelKey = peer.lookupLabelKey;
    if (peer.lookupLabelArKey) out.lookupLabelArKey = peer.lookupLabelArKey;
    if (peer.lookupInput) out.lookupInput = peer.lookupInput;
  }
  if (out.fields && peer.fields) {
    const peerMap = new Map(peer.fields.map((f) => [f.name, f]));
    out.fields = out.fields.map((f) => (peerMap.has(f.name) ? enrichFieldFromPeer(f, peerMap.get(f.name)!) : f));
  }
  if (out.items && peer.items) {
    out.items = enrichFieldFromPeer(out.items, peer.items);
  }
  return out;
}

function applyFieldMetadataOverrides(
  descriptor: UiFieldDescriptor,
  meta: Record<string, any>,
  piiMeta: PiiOptions | undefined,
  schema: any,
  underlying: any
): void {
  if (meta?.fieldType === 'blob') descriptor.type = 'blob';
  else if (typeof meta?.lookupToolId === 'string' && meta.lookupToolId.trim().length > 0) {
    descriptor.type = 'select';
  }
  if (meta?.label !== undefined) descriptor.label = meta.label;
  if (meta?.labelAr !== undefined) descriptor.labelAr = meta.labelAr;
  const desc = meta?.description ?? schema?.description ?? underlying?.description;
  if (desc !== undefined && descriptor.description === undefined) descriptor.description = desc;

  if (piiMeta) {
    descriptor.isPii = true;
    descriptor.piiCategory = piiMeta.category;
    descriptor.maskedPlaceholder = meta?.maskedPlaceholder ?? generateMaskedPlaceholder(piiMeta.category);
    if (!descriptor.placeholder) {
      descriptor.placeholder = descriptor.maskedPlaceholder;
    }
  }
  if (meta?.placeholder !== undefined) descriptor.placeholder = meta.placeholder;
  if (meta?.required !== undefined) descriptor.required = Boolean(meta.required);
}

function introspectFieldWithContext(
  name: string,
  schema: any,
  ctx: FormIntrospectionContext
): UiFieldDescriptor {
  const {
    underlying,
    isOptional,
    hasExplicitDefault,
    defaultValue: unwrappedDefault,
    meta,
    piiMeta,
    extraCheckNodes,
    visitedNodes,
    hitCycle,
  } = unwrapFieldSchema(schema, ctx.activeAncestors);

  const label = meta?.label ?? humanizeFieldName(name);
  const labelAr = meta?.labelAr ?? undefined;
  const description =
    meta?.description ?? schema?.description ?? underlying?.description ?? undefined;
  const required =
    meta?.required !== undefined
      ? Boolean(meta.required)
      : !isOptional && !hasExplicitDefault;

  if (hitCycle || ctx.depth >= MAX_FORM_INTROSPECTION_DEPTH) {
    const cycleType = shallowUnwrapType(underlying);
    const cycleDesc: UiFieldDescriptor = {
      name,
      type: cycleType,
      label,
      required,
    };
    if (labelAr !== undefined) cycleDesc.labelAr = labelAr;
    if (description !== undefined) cycleDesc.description = description;
    applyFieldMetadataOverrides(cycleDesc, meta, piiMeta, schema, underlying);
    return cycleDesc;
  }

  const nextAncestors = new Set<object>(ctx.activeAncestors);
  for (const vn of visitedNodes) {
    nextAncestors.add(vn);
  }
  if (underlying && typeof underlying === 'object') {
    nextAncestors.add(underlying);
  }
  const nextCtx: FormIntrospectionContext = {
    activeAncestors: nextAncestors,
    depth: ctx.depth + 1,
  };

  const def = getSchemaDef(underlying);
  const defType = def?.type ?? underlying?.type;

  // Handle Zod intersection (merge left + right object fields or combine non-object constraints)
  if (defType === 'intersection' || underlying?.constructor?.name === 'ZodIntersection') {
    const leftNode = def?.left ?? underlying.left;
    const rightNode = def?.right ?? underlying.right;
    const leftDesc = introspectFieldWithContext(name, leftNode, nextCtx);
    const rightDesc = introspectFieldWithContext(name, rightNode, nextCtx);

    const hasObjFields = Boolean(leftDesc.fields?.length || rightDesc.fields?.length);
    const mergedFields = hasObjFields
      ? mergeBranchFieldLists([leftDesc.fields ?? [], rightDesc.fields ?? []], false)
      : undefined;

    const mergedType: UiFieldType = hasObjFields
      ? 'object'
      : leftDesc.type !== 'string'
        ? leftDesc.type
        : rightDesc.type;

    const combinedConstraints: UiFieldConstraints | undefined = (() => {
      const c = { ...(leftDesc.constraints ?? {}), ...(rightDesc.constraints ?? {}) };
      return Object.keys(c).length > 0 ? c : undefined;
    })();

    const descriptor: UiFieldDescriptor = {
      name,
      type: mergedType,
      label,
      required:
        meta?.required !== undefined
          ? Boolean(meta.required)
          : !isOptional && !hasExplicitDefault && (leftDesc.required || rightDesc.required),
    };
    if (combinedConstraints) descriptor.constraints = combinedConstraints;
    if (mergedFields) descriptor.fields = mergedFields;
    if (leftDesc.options || rightDesc.options) {
      descriptor.options = dedupeSelectOptions([...(leftDesc.options ?? []), ...(rightDesc.options ?? [])]);
    }
    const branchPii = piiMeta ?? (leftDesc.isPii ? { category: leftDesc.piiCategory ?? 'custom' } : rightDesc.isPii ? { category: rightDesc.piiCategory ?? 'custom' } : undefined);
    applyFieldMetadataOverrides(descriptor, meta, branchPii, schema, underlying);
    if (unwrappedDefault !== undefined) descriptor.defaultValue = unwrappedDefault;
    return descriptor;
  }

  // Handle Zod union & discriminatedUnion (with null/undefined already filtered)
  if (
    defType === 'union' ||
    defType === 'discriminatedUnion' ||
    underlying?.constructor?.name === 'ZodUnion' ||
    underlying?.constructor?.name === 'ZodDiscriminatedUnion'
  ) {
    const rawOpts: any[] = Array.isArray(def?.options ?? underlying?.options)
      ? (def?.options ?? underlying.options)
      : [];
    let unionOptional = isOptional;
    const nonNullish: any[] = [];
    for (const opt of rawOpts) {
      const ot = getSchemaType(opt);
      if (ot === 'null') continue;
      if (ot === 'undefined' || ot === 'void') {
        unionOptional = true;
        continue;
      }
      nonNullish.push(opt);
    }

    const branchDescs = nonNullish.map((opt) => introspectFieldWithContext(name, opt, nextCtx));
    const discriminator = typeof def?.discriminator === 'string' ? def.discriminator : undefined;

    const uiBranches: UiUnionBranchDescriptor[] = branchDescs.map((b) => {
      const discVal =
        discriminator && b.fields
          ? (b.fields.find((f) => f.name === discriminator)?.defaultValue as
              | string
              | number
              | boolean
              | undefined)
          : undefined;
      return {
        ...(discVal !== undefined ? { discriminatorValue: discVal } : {}),
        type: b.type,
        ...(b.fields ? { fields: b.fields } : {}),
        ...(b.options ? { options: b.options } : {}),
      };
    });

    const allSelectOptions =
      branchDescs.length > 0 &&
      branchDescs.every((b) => b.type === 'select' && Array.isArray(b.options) && b.options.length > 0)
        ? dedupeSelectOptions(branchDescs.flatMap((b) => b.options!))
        : undefined;

    const objectBranches = branchDescs.filter((b) => b.type === 'object' && Array.isArray(b.fields));
    const hasObjectUnion = Boolean(discriminator) || objectBranches.length > 0;

    let resolvedType: UiFieldType = 'string';
    if (allSelectOptions && allSelectOptions.length > 0 && !hasObjectUnion) {
      resolvedType = 'select';
    } else if (hasObjectUnion) {
      resolvedType = 'object';
    } else if (branchDescs.length > 0 && branchDescs.every((b) => b.type === branchDescs[0]!.type)) {
      resolvedType = branchDescs[0]!.type;
    }

    const descriptor: UiFieldDescriptor = {
      name,
      type: resolvedType,
      label,
      required:
        meta?.required !== undefined
          ? Boolean(meta.required)
          : !unionOptional && !hasExplicitDefault,
    };

    if (allSelectOptions && allSelectOptions.length > 0 && !hasObjectUnion) {
      descriptor.options = allSelectOptions;
    }
    if (hasObjectUnion && objectBranches.length > 0) {
      descriptor.fields = mergeBranchFieldLists(
        objectBranches.map((b) => b.fields!),
        true
      );
    }
    if (discriminator !== undefined) {
      descriptor.discriminator = discriminator;
    }
    if (uiBranches.length > 0) {
      descriptor.branches = uiBranches;
    }
    if (unwrappedDefault !== undefined) {
      descriptor.defaultValue = unwrappedDefault;
    }

    const piiFromBranch = branchDescs.find((b) => b.isPii);
    const resolvedPii =
      piiMeta ??
      (piiFromBranch?.isPii ? { category: piiFromBranch.piiCategory ?? 'custom' } : undefined);
    applyFieldMetadataOverrides(descriptor, meta, resolvedPii, schema, underlying);
    return descriptor;
  }

  let type = resolveFieldType(underlying);
  if (meta?.fieldType === 'blob') {
    type = 'blob';
  } else if (typeof meta?.lookupToolId === 'string' && meta.lookupToolId.trim().length > 0) {
    type = 'select';
  }

  let defaultValue = unwrappedDefault;
  if (
    defaultValue === undefined &&
    !isOptional &&
    (defType === 'literal' || underlying?.constructor?.name === 'ZodLiteral')
  ) {
    const vals = Array.isArray(def?.values)
      ? def.values
      : def?.value !== undefined
        ? [def.value]
        : [];
    if (vals.length === 1 && vals[0] !== undefined) {
      defaultValue = vals[0];
    }
  }

  let placeholder = meta?.placeholder ?? undefined;
  let maskedPlaceholder: string | undefined = undefined;
  let isPii: boolean | undefined = undefined;
  let piiCategory: string | undefined = undefined;

  if (piiMeta) {
    isPii = true;
    piiCategory = piiMeta.category;
    maskedPlaceholder = meta?.maskedPlaceholder ?? generateMaskedPlaceholder(piiMeta.category);
    if (!placeholder) {
      placeholder = maskedPlaceholder;
    }
  }

  let constraints = extractConstraints(schema, underlying, meta, extraCheckNodes);
  const options = type === 'select' ? extractSelectOptions(underlying, meta) : undefined;
  const isBlobHandle =
    type === 'blob' ||
    meta?.isBlobHandle === true ||
    constraints?.pattern === BLOB_HANDLE_REGEX.source
      ? true
      : undefined;

  const descriptor: UiFieldDescriptor = {
    name,
    type,
    label,
    required,
  };

  if (labelAr !== undefined) descriptor.labelAr = labelAr;
  if (description !== undefined) descriptor.description = description;
  if (placeholder !== undefined) descriptor.placeholder = placeholder;
  if (defaultValue !== undefined) descriptor.defaultValue = defaultValue;
  if (options !== undefined) descriptor.options = options;
  if (isPii !== undefined) descriptor.isPii = isPii;
  if (piiCategory !== undefined) descriptor.piiCategory = piiCategory;
  if (maskedPlaceholder !== undefined) descriptor.maskedPlaceholder = maskedPlaceholder;
  if (isBlobHandle !== undefined) descriptor.isBlobHandle = isBlobHandle;
  if (typeof meta?.accept === 'string') descriptor.accept = meta.accept;
  if (typeof meta?.maxBytes === 'number' && Number.isFinite(meta.maxBytes)) {
    descriptor.maxBytes = meta.maxBytes;
  }
  if (typeof meta?.lookupToolId === 'string' && meta.lookupToolId.trim().length > 0) {
    descriptor.lookupToolId = meta.lookupToolId.trim();
    if (typeof meta.lookupValueKey === 'string') descriptor.lookupValueKey = meta.lookupValueKey;
    if (typeof meta.lookupLabelKey === 'string') descriptor.lookupLabelKey = meta.lookupLabelKey;
    if (typeof meta.lookupLabelArKey === 'string') {
      descriptor.lookupLabelArKey = meta.lookupLabelArKey;
    }
    if (meta.lookupInput && typeof meta.lookupInput === 'object') {
      descriptor.lookupInput = meta.lookupInput as Record<string, unknown>;
    }
  }

  // Record introspection (z.record(keyType, valueType))
  if (type === 'object' && (defType === 'record' || underlying?.constructor?.name === 'ZodRecord')) {
    const keySchema = def?.keyType ?? underlying?.keyType ?? def?.keySchema;
    const valSchema = def?.valueType ?? underlying?.valueType ?? def?.valueSchema;
    const keyDesc = keySchema ? introspectFieldWithContext('key', keySchema, nextCtx) : undefined;
    const valDesc = valSchema ? introspectFieldWithContext('value', valSchema, nextCtx) : undefined;
    if (keyDesc) descriptor.recordKey = keyDesc;
    if (valDesc) descriptor.recordValue = valDesc;
    if (keyDesc && valDesc) {
      descriptor.items = {
        name: 'entry',
        type: 'object',
        label: 'Entry',
        required: true,
        fields: [keyDesc, valDesc],
      };
      if (keyDesc.options && keyDesc.options.length > 0 && valSchema) {
        descriptor.fields = keyDesc.options.map((opt) =>
          introspectFieldWithContext(String(opt.value), valSchema, nextCtx)
        );
      }
    }
  } else if (type === 'object') {
    const childShape =
      typeof underlying?.shape === 'function' ? underlying.shape() : underlying?.shape;
    if (childShape && typeof childShape === 'object') {
      descriptor.fields = Object.entries(childShape).map(([k, s]) =>
        introspectFieldWithContext(k, s, nextCtx)
      );
    }
  }

  // Tuple introspection (z.tuple([items], rest))
  if (type === 'array' && (defType === 'tuple' || underlying?.constructor?.name === 'ZodTuple')) {
    const rawItems: any[] = Array.isArray(def?.items)
      ? def.items
      : Array.isArray(underlying?.items)
        ? underlying.items
        : [];
    const rawRest = def?.rest !== undefined ? def.rest : underlying?.rest;
    const restSchema = rawRest && typeof rawRest === 'object' ? rawRest : undefined;
    const positional = rawItems.map((itemSchema, idx) =>
      introspectFieldWithContext(String(idx), itemSchema, nextCtx)
    );
    const restDesc = restSchema ? introspectFieldWithContext('rest', restSchema, nextCtx) : undefined;
    if (positional.length > 0) {
      descriptor.tupleItems = positional;
      descriptor.fields = positional;
      const allPositional = restDesc ? [...positional, restDesc] : positional;
      const distinctTypes = new Set(allPositional.map((p) => p.type));
      if (positional.length === 1 && !restDesc) {
        descriptor.items = introspectFieldWithContext('item', rawItems[0], nextCtx);
      } else if (distinctTypes.size === 1 && !restDesc) {
        descriptor.items = { ...positional[0]!, name: 'item', label: 'Item' };
      } else {
        descriptor.items = {
          name: 'item',
          type: positional[0]!.type,
          label: 'Item',
          required: true,
          branches: allPositional.map((p) => ({
            label: p.label,
            type: p.type,
            ...(p.fields ? { fields: p.fields } : {}),
            ...(p.options ? { options: p.options } : {}),
          })),
        };
      }
    } else if (restDesc) {
      descriptor.items = { ...restDesc, name: 'item', label: 'Item' };
    }

    if (rawItems.length > 0) {
      let requiredPrefixCount = 0;
      for (const p of positional) {
        if (p.required) requiredPrefixCount += 1;
        else break;
      }
      constraints = {
        ...(constraints ?? {}),
        ...(constraints?.min === undefined && requiredPrefixCount > 0
          ? { min: requiredPrefixCount }
          : {}),
        ...(constraints?.max === undefined && !restSchema ? { max: rawItems.length } : {}),
      };
    }
  } else if (type === 'array') {
    const el = underlying?.element ?? def?.element;
    if (el) {
      descriptor.items = introspectFieldWithContext('item', el, nextCtx);
    }
  }

  if (constraints !== undefined && Object.keys(constraints).length > 0) {
    descriptor.constraints = constraints;
  }

  return descriptor;
}

/**
 * Introspects a single field schema into a UiFieldDescriptor.
 */
export function introspectField(name: string, schema: any): UiFieldDescriptor {
  return introspectFieldWithContext(name, schema, DEFAULT_FORM_CTX);
}

function mergeJsonSchemaAllOf(rawNode: Record<string, any>): Record<string, any> {
  if (!rawNode || !Array.isArray(rawNode.allOf) || rawNode.allOf.length === 0) {
    return rawNode;
  }
  const mergedProps: Record<string, any> = {};
  const mergedReq = new Set<string>(Array.isArray(rawNode.required) ? rawNode.required : []);
  let mergedBase: Record<string, any> = {};

  for (const branch of rawNode.allOf) {
    if (!branch || typeof branch !== 'object') continue;
    const flatBranch = mergeJsonSchemaAllOf(branch as Record<string, any>);
    const { properties: bProps, required: bReq, allOf: _bAllOf, ...bRest } = flatBranch;
    mergedBase = { ...mergedBase, ...bRest };
    if (bProps && typeof bProps === 'object') {
      Object.assign(mergedProps, bProps);
    }
    if (Array.isArray(bReq)) {
      for (const r of bReq) mergedReq.add(r);
    }
  }

  const { properties: ownProps, required: _ownReq, allOf: _ownAllOf, ...ownRest } = rawNode;
  if (ownProps && typeof ownProps === 'object') {
    Object.assign(mergedProps, ownProps);
  }
  return {
    ...mergedBase,
    ...ownRest,
    ...(Object.keys(mergedProps).length > 0 ? { properties: mergedProps } : {}),
    ...(mergedReq.size > 0 ? { required: [...mergedReq] } : {}),
  };
}

function extractJsonSchemaBranches(node: Record<string, any>): Record<string, any>[] {
  const raw = Array.isArray(node.anyOf) ? node.anyOf : Array.isArray(node.oneOf) ? node.oneOf : [];
  return raw.filter((b: any) => b && typeof b === 'object' && b.type !== 'null');
}

/**
 * Introspects a JSON Schema property node (e.g., from @standard-schema/spec StandardJSONSchemaV1)
 * into a UiFieldDescriptor with full constraints, nested objects/arrays, and PDPL masking metadata.
 */
export function introspectJsonSchemaField(
  name: string,
  rawNode: Record<string, any>,
  isRequired: boolean
): UiFieldDescriptor {
  const inlinedRaw =
    rawNode && (rawNode.$defs || rawNode.definitions || typeof rawNode.$ref === 'string')
      ? inlineJsonSchemaRefs(rawNode)
      : (rawNode ?? {});
  let node = mergeJsonSchemaAllOf(inlinedRaw as Record<string, any>);
  let nullableOrOptional = !isRequired;

  let multiBranches: Record<string, any>[] = [];
  if (Array.isArray(node.anyOf) || Array.isArray(node.oneOf)) {
    const branches = (node.anyOf ?? node.oneOf) as Record<string, any>[];
    const nonNull = branches.filter((b) => b && b.type !== 'null');
    if (nonNull.length < branches.length) {
      nullableOrOptional = true;
    }
    if (nonNull.length === 1) {
      node = mergeJsonSchemaAllOf({ ...nonNull[0], ...node, anyOf: undefined, oneOf: undefined });
    } else if (nonNull.length > 1) {
      multiBranches = nonNull;
    }
  }

  const rawType = Array.isArray(node.type)
    ? node.type.find((t: string) => t !== 'null')
    : node.type;
  if (Array.isArray(node.type) && node.type.includes('null')) {
    nullableOrOptional = true;
  }

  const lookupToolId =
    typeof (node['x-taac-lookupToolId'] ?? node.lookupToolId) === 'string'
      ? String(node['x-taac-lookupToolId'] ?? node.lookupToolId).trim()
      : undefined;

  let type: UiFieldType = 'string';
  if ((node['x-taac-fieldType'] ?? node.fieldType) === 'blob') {
    type = 'blob';
  } else if (lookupToolId) {
    type = 'select';
  } else if (Array.isArray(node.enum) || ('const' in node && (typeof node.const === 'string' || typeof node.const === 'number'))) {
    type = 'select';
  } else if ('const' in node && typeof node.const === 'boolean') {
    type = 'boolean';
  } else if (rawType === 'number' || rawType === 'integer') {
    type = 'number';
  } else if (rawType === 'boolean') {
    type = 'boolean';
  } else if (rawType === 'array') {
    type = 'array';
  } else if (
    rawType === 'object' ||
    (node.properties && typeof node.properties === 'object') ||
    (node.additionalProperties && typeof node.additionalProperties === 'object')
  ) {
    type = 'object';
  } else if (node.format === 'date' || node.format === 'date-time') {
    type = 'date';
  }

  const label = String(node['x-taac-label'] ?? node.label ?? node.title ?? humanizeFieldName(name));
  const labelAr =
    typeof (node['x-taac-labelAr'] ?? node.labelAr) === 'string'
      ? String(node['x-taac-labelAr'] ?? node.labelAr)
      : undefined;
  const description = typeof node.description === 'string' ? node.description : undefined;
  const defaultValue =
    node.default !== undefined
      ? node.default
      : 'const' in node && !nullableOrOptional
        ? node.const
        : undefined;

  const piiMeta = ((node as Record<PropertyKey, unknown>)[PII_METADATA_SYMBOL] ??
    node['x-taac-pii'] ??
    node.pii) as PiiOptions | undefined;
  let placeholder =
    typeof (node['x-taac-placeholder'] ?? node.placeholder) === 'string'
      ? String(node['x-taac-placeholder'] ?? node.placeholder)
      : undefined;
  let maskedPlaceholder: string | undefined;
  let isPii: boolean | undefined;
  let piiCategory: string | undefined;

  if (piiMeta && typeof piiMeta === 'object' && piiMeta.category) {
    isPii = true;
    piiCategory = piiMeta.category;
    maskedPlaceholder = generateMaskedPlaceholder(piiMeta.category);
    if (!placeholder) {
      placeholder = maskedPlaceholder;
    }
  }

  const constraints: UiFieldConstraints = {};
  const minVal = node.minimum ?? node.minLength ?? node.minItems;
  const maxVal = node.maximum ?? node.maxLength ?? node.maxItems;
  if (typeof minVal === 'number') constraints.min = minVal;
  if (typeof maxVal === 'number') constraints.max = maxVal;
  if (typeof node.multipleOf === 'number') constraints.step = node.multipleOf;
  if (typeof node.pattern === 'string') constraints.pattern = node.pattern;

  let options =
    type === 'select' && Array.isArray(node.enum)
      ? node.enum
          .filter((v: unknown) => v !== null && (typeof v === 'string' || typeof v === 'number'))
          .map((v: string | number) => ({ label: String(v), value: v }))
      : type === 'select' && 'const' in node && (typeof node.const === 'string' || typeof node.const === 'number')
        ? [{ label: String(node.const), value: node.const }]
        : undefined;

  const isBlobHandle =
    type === 'blob' || constraints.pattern === BLOB_HANDLE_REGEX.source ? true : undefined;

  const descriptor: UiFieldDescriptor = {
    name,
    type,
    label,
    required: !nullableOrOptional && node.default === undefined,
  };

  if (labelAr !== undefined) descriptor.labelAr = labelAr;
  if (description !== undefined) descriptor.description = description;
  if (placeholder !== undefined) descriptor.placeholder = placeholder;
  if (defaultValue !== undefined) descriptor.defaultValue = defaultValue;
  if (Object.keys(constraints).length > 0) descriptor.constraints = constraints;
  if (options !== undefined) descriptor.options = options;
  if (isPii !== undefined) descriptor.isPii = isPii;
  if (piiCategory !== undefined) descriptor.piiCategory = piiCategory;
  if (maskedPlaceholder !== undefined) descriptor.maskedPlaceholder = maskedPlaceholder;
  if (isBlobHandle !== undefined) descriptor.isBlobHandle = isBlobHandle;
  if (typeof node.accept === 'string') descriptor.accept = node.accept;
  if (typeof node.maxBytes === 'number') descriptor.maxBytes = node.maxBytes;
  if (lookupToolId) {
    descriptor.lookupToolId = lookupToolId;
    if (typeof node.lookupValueKey === 'string') descriptor.lookupValueKey = node.lookupValueKey;
    if (typeof node.lookupLabelKey === 'string') descriptor.lookupLabelKey = node.lookupLabelKey;
    if (typeof node.lookupLabelArKey === 'string') descriptor.lookupLabelArKey = node.lookupLabelArKey;
    if (node.lookupInput && typeof node.lookupInput === 'object') {
      descriptor.lookupInput = node.lookupInput as Record<string, unknown>;
    }
  }

  if (multiBranches.length > 1) {
    const branchDescs = multiBranches.map((b) => introspectJsonSchemaField(name, b, true));
    const allSelectOpts = branchDescs.every((b) => b.type === 'select' && b.options?.length)
      ? dedupeSelectOptions(branchDescs.flatMap((b) => b.options!))
      : undefined;
    const objBranches = branchDescs.filter((b) => b.type === 'object' && b.fields?.length);
    if (allSelectOpts && allSelectOpts.length > 0 && objBranches.length === 0) {
      descriptor.type = 'select';
      descriptor.options = allSelectOpts;
    } else if (objBranches.length > 0) {
      descriptor.type = 'object';
      descriptor.fields = mergeBranchFieldLists(
        objBranches.map((b) => b.fields!),
        true
      );
    }
    descriptor.branches = branchDescs.map((b) => ({
      type: b.type,
      ...(b.fields ? { fields: b.fields } : {}),
      ...(b.options ? { options: b.options } : {}),
    }));
  }

  if (type === 'object' && node.properties && typeof node.properties === 'object') {
    const childReq = new Set<string>(Array.isArray(node.required) ? node.required : []);
    descriptor.fields = Object.entries(node.properties as Record<string, any>).map(([k, child]) =>
      introspectJsonSchemaField(k, child, childReq.has(k))
    );
  } else if (
    type === 'object' &&
    !node.properties &&
    node.additionalProperties &&
    typeof node.additionalProperties === 'object' &&
    !Array.isArray(node.additionalProperties)
  ) {
    const keyDesc =
      node.propertyNames && typeof node.propertyNames === 'object'
        ? introspectJsonSchemaField('key', node.propertyNames, true)
        : introspectJsonSchemaField('key', { type: 'string' }, true);
    const valDesc = introspectJsonSchemaField(
      'value',
      node.additionalProperties as Record<string, any>,
      true
    );
    descriptor.recordKey = keyDesc;
    descriptor.recordValue = valDesc;
    descriptor.items = {
      name: 'entry',
      type: 'object',
      label: 'Entry',
      required: true,
      fields: [keyDesc, valDesc],
    };
  }

  if (type === 'array' && Array.isArray(node.prefixItems)) {
    const positional = (node.prefixItems as Record<string, any>[]).map((it, idx) =>
      introspectJsonSchemaField(String(idx), it, true)
    );
    if (positional.length > 0) {
      descriptor.tupleItems = positional;
      descriptor.fields = positional;
      descriptor.items = { ...positional[0]!, name: 'item', label: 'Item' };
    }
  } else if (type === 'array' && node.items && typeof node.items === 'object' && !Array.isArray(node.items)) {
    descriptor.items = introspectJsonSchemaField('item', node.items as Record<string, any>, true);
  }

  return descriptor;
}

interface RootZodExtractionResult {
  handled: boolean;
  fields: UiFieldDescriptor[];
  discriminator?: string | undefined;
  branches?: UiUnionBranchDescriptor[] | undefined;
}

function extractRootFieldsFromZod(
  schema: any,
  ctx: FormIntrospectionContext = DEFAULT_FORM_CTX
): RootZodExtractionResult {
  const { underlying, isOptional, visitedNodes, hitCycle } = unwrapFieldSchema(
    schema,
    ctx.activeAncestors
  );

  if (hitCycle || ctx.depth >= MAX_FORM_INTROSPECTION_DEPTH || !underlying || typeof underlying !== 'object') {
    return { handled: false, fields: [] };
  }

  const nextAncestors = new Set<object>(ctx.activeAncestors);
  for (const vn of visitedNodes) nextAncestors.add(vn);
  nextAncestors.add(underlying);
  const nextCtx: FormIntrospectionContext = {
    activeAncestors: nextAncestors,
    depth: ctx.depth + 1,
  };

  const def = getSchemaDef(underlying);
  const defType = def?.type ?? underlying?.type;

  // Direct object shape (also check if outer schema had pipe to merge def.out field metadata)
  const shape = typeof underlying.shape === 'function' ? underlying.shape() : underlying.shape;
  if (shape && typeof shape === 'object') {
    let fields = Object.entries(shape).map(([k, s]) =>
      introspectFieldWithContext(k, s, nextCtx)
    );
    if (isOptional) {
      fields = fields.map((f) => ({ ...f, required: false }));
    }
    // Check if any visited node in wrapper chain was a pipe with object def.out metadata
    for (const vn of visitedNodes) {
      const vDef = getSchemaDef(vn);
      if (vDef?.type === 'pipe' && vDef.out && vDef.out !== underlying) {
        const outType = getSchemaType(vDef.out);
        if (outType !== 'transform') {
          const outRes = extractRootFieldsFromZod(vDef.out, nextCtx);
          if (outRes.handled && outRes.fields.length > 0) {
            const peerMap = new Map(outRes.fields.map((pf) => [pf.name, pf]));
            fields = fields.map((f) =>
              peerMap.has(f.name) ? enrichFieldFromPeer(f, peerMap.get(f.name)!) : f
            );
          }
        }
      }
    }
    return { handled: true, fields };
  }

  // Root intersection: merge left + right object fields
  if (defType === 'intersection' || underlying?.constructor?.name === 'ZodIntersection') {
    const leftRes = extractRootFieldsFromZod(def?.left ?? underlying.left, nextCtx);
    const rightRes = extractRootFieldsFromZod(def?.right ?? underlying.right, nextCtx);
    if (leftRes.handled || rightRes.handled) {
      let fields = mergeBranchFieldLists([leftRes.fields, rightRes.fields], false);
      if (isOptional) fields = fields.map((f) => ({ ...f, required: false }));
      return { handled: true, fields };
    }
    return { handled: false, fields: [] };
  }

  // Root union / discriminatedUnion: extract merged/discriminated fields + branch metadata
  if (
    defType === 'union' ||
    defType === 'discriminatedUnion' ||
    underlying?.constructor?.name === 'ZodUnion' ||
    underlying?.constructor?.name === 'ZodDiscriminatedUnion'
  ) {
    const rawOpts: any[] = Array.isArray(def?.options ?? underlying?.options)
      ? (def?.options ?? underlying.options)
      : [];
    let unionOptional = isOptional;
    const nonNullish: any[] = [];
    for (const opt of rawOpts) {
      const ot = getSchemaType(opt);
      if (ot === 'null') continue;
      if (ot === 'undefined' || ot === 'void') {
        unionOptional = true;
        continue;
      }
      nonNullish.push(opt);
    }

    const discriminator = typeof def?.discriminator === 'string' ? def.discriminator : undefined;
    const branchResults = nonNullish.map((opt) => extractRootFieldsFromZod(opt, nextCtx));
    const objectBranchFieldLists = branchResults
      .filter((r) => r.handled && r.fields.length > 0)
      .map((r) => r.fields);

    const uiBranches: UiUnionBranchDescriptor[] = nonNullish.map((opt, idx) => {
      const r = branchResults[idx]!;
      if (r.handled) {
        const discVal =
          discriminator !== undefined
            ? (r.fields.find((f) => f.name === discriminator)?.defaultValue as
                | string
                | number
                | boolean
                | undefined)
            : undefined;
        return {
          ...(discVal !== undefined ? { discriminatorValue: discVal } : {}),
          type: 'object',
          fields: r.fields,
        };
      }
      const valDesc = introspectFieldWithContext('value', opt, nextCtx);
      return {
        type: valDesc.type,
        ...(valDesc.fields ? { fields: valDesc.fields } : {}),
        ...(valDesc.options ? { options: valDesc.options } : {}),
      };
    });

    if (objectBranchFieldLists.length > 0) {
      let fields = mergeBranchFieldLists(objectBranchFieldLists, true);
      if (unionOptional) {
        fields = fields.map((f) => ({ ...f, required: false }));
      }
      return {
        handled: true,
        fields,
        ...(discriminator !== undefined ? { discriminator } : {}),
        ...(uiBranches.length > 0 ? { branches: uiBranches } : {}),
      };
    }

    if (nonNullish.length > 0) {
      const fallbackField = introspectFieldWithContext('value', underlying, ctx);
      return {
        handled: true,
        fields: [fallbackField],
        ...(discriminator !== undefined ? { discriminator } : {}),
        ...(uiBranches.length > 0 ? { branches: uiBranches } : {}),
      };
    }
    return { handled: false, fields: [] };
  }

  // Root record or tuple
  if (defType === 'record' || underlying?.constructor?.name === 'ZodRecord') {
    return {
      handled: true,
      fields: [introspectFieldWithContext('entries', underlying, ctx)],
    };
  }
  if (defType === 'tuple' || underlying?.constructor?.name === 'ZodTuple') {
    return {
      handled: true,
      fields: [introspectFieldWithContext('items', underlying, ctx)],
    };
  }

  return { handled: false, fields: [] };
}

/**
 * Introspects a tool's input schema and produces the complete UiFormDescriptor.
 */
export function toUiFormDescriptor(tool: ToolDefinition): UiFormDescriptor {
  const inputSchema = (tool as any).inputSchema ?? tool.input;
  let fields: UiFieldDescriptor[] = [];
  let rootDiscriminator: string | undefined;
  let rootBranches: UiUnionBranchDescriptor[] | undefined;

  if (inputSchema) {
    const zodRoot = extractRootFieldsFromZod(inputSchema);
    if (zodRoot.handled) {
      fields = zodRoot.fields;
      rootDiscriminator = zodRoot.discriminator;
      rootBranches = zodRoot.branches;
    } else {
      let jsonRoot: Record<string, any> | undefined = extractStandardJsonSchema(inputSchema, 'input');
      if (!jsonRoot && typeof inputSchema === 'object' && !('~standard' in inputSchema)) {
        jsonRoot = inlineJsonSchemaRefs(inputSchema as Record<string, unknown>);
      }
      if (jsonRoot) {
        delete jsonRoot['~standard'];
        jsonRoot = mergeJsonSchemaAllOf(jsonRoot);
      }

      if (jsonRoot && jsonRoot.properties && typeof jsonRoot.properties === 'object') {
        const reqSet = new Set<string>(Array.isArray(jsonRoot.required) ? jsonRoot.required : []);
        for (const [k, propNode] of Object.entries(jsonRoot.properties as Record<string, any>)) {
          fields.push(introspectJsonSchemaField(k, propNode, reqSet.has(k)));
        }
      } else if (jsonRoot && (Array.isArray(jsonRoot.anyOf) || Array.isArray(jsonRoot.oneOf))) {
        const jsonBranches = extractJsonSchemaBranches(jsonRoot);
        const branchFieldLists: UiFieldDescriptor[][] = [];
        const uiBranches: UiUnionBranchDescriptor[] = [];
        for (const jb of jsonBranches) {
          const flatBranch = mergeJsonSchemaAllOf(jb);
          if (flatBranch.properties && typeof flatBranch.properties === 'object') {
            const reqSet = new Set<string>(
              Array.isArray(flatBranch.required) ? flatBranch.required : []
            );
            const bf = Object.entries(flatBranch.properties as Record<string, any>).map(
              ([k, propNode]) => introspectJsonSchemaField(k, propNode, reqSet.has(k))
            );
            branchFieldLists.push(bf);
            uiBranches.push({ type: 'object', fields: bf });
          }
        }
        if (branchFieldLists.length > 0) {
          fields = mergeBranchFieldLists(branchFieldLists, true);
          rootBranches = uiBranches;
        }
      }
    }
  }

  const minRole = ((tool as any).requiredRole ?? tool.policy?.minRole ?? (tool as any).minRole ?? 'user') as Role;
  const riskLevel = (tool as any).riskLevel ??
    (tool.policy as any)?.riskLevel ??
    (tool.mutates ? (minRole === 'admin' ? 'high' : 'medium') : 'low');
  const rawIrreversibleReason = tool.policy?.irreversibleReason ?? tool.irreversibleReason;
  const irreversibleReason =
    typeof rawIrreversibleReason === 'string' && rawIrreversibleReason.trim().length > 0
      ? rawIrreversibleReason.trim()
      : undefined;
  const rawRequiresStepUp = tool.policy?.requiresStepUp ?? (tool as any).requiresStepUp;
  const requiresStepUp =
    rawRequiresStepUp === true || typeof rawRequiresStepUp === 'function'
      ? true
      : rawRequiresStepUp === false
        ? false
        : undefined;
  const rawStepUpReason = tool.policy?.stepUpReason ?? (tool as any).stepUpReason;
  const stepUpReason =
    typeof rawStepUpReason === 'string' && rawStepUpReason.trim().length > 0
      ? rawStepUpReason.trim()
      : undefined;
  const summaryAr =
    typeof tool.summaryAr === 'string' && tool.summaryAr.trim().length > 0
      ? tool.summaryAr.trim()
      : undefined;
  const tags = Array.isArray(tool.tags) && tool.tags.length > 0 ? tool.tags : undefined;
  const reversibility = tool.policy?.reversibility ?? tool.reversibility;
  const rawScaffolded = tool.policy?.scaffolded ?? tool.scaffolded;
  const scaffolded = typeof rawScaffolded === 'boolean' ? rawScaffolded : undefined;

  return {
    toolId: tool.id,
    name: (tool as any).name ?? humanizeIdentifier(tool.id),
    summary: tool.summary ?? '',
    ...(summaryAr !== undefined ? { summaryAr } : {}),
    ...(tags !== undefined ? { tags } : {}),
    ...(tool.outputDescriptor !== undefined ? { outputDescriptor: tool.outputDescriptor } : {}),
    mutates: Boolean(tool.mutates),
    minRole,
    riskLevel,
    ...(reversibility !== undefined ? { reversibility } : {}),
    ...(scaffolded !== undefined ? { scaffolded } : {}),
    ...(irreversibleReason !== undefined ? { irreversibleReason } : {}),
    ...(requiresStepUp !== undefined ? { requiresStepUp } : {}),
    ...(stepUpReason !== undefined ? { stepUpReason } : {}),
    ...(rootDiscriminator !== undefined ? { discriminator: rootDiscriminator } : {}),
    ...(rootBranches !== undefined ? { branches: rootBranches } : {}),
    fields,
  };
}
