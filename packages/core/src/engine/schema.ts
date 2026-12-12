// SPDX-License-Identifier: Apache-2.0
/**
 * J-TaaC llama-server & Strict OpenAI Schema Compiler & Progressive Disclosure
 *
 * Compiles Zod v4 schemas into a strict draft-2020-12 JSON Schema subset
 * optimized for llama.cpp GBNF grammar parser (`json_schema_to_grammar`)
 * as well as optional OpenAI strict structured tool schemas (`strictOpenAiTools: true`).
 *
 * Enforces:
 * - Inlined definitions ($defs / definitions flattened)
 * - additionalProperties: false explicitly on all object schemas
 * - grammar_lazy: true with thought triggers (Reasoning, IFM/Jais-3, Gemma 4, Mistral)
 * - Zone A compact catalog index (<= 15 tokens/tool, hard fail-closed)
 * - Zone B active hydration schema (<= 850 tokens active budget, hard fail-closed)
 * - Optional strictOpenAiTools mode (`strict: true`, all keys in `required`, optional fields as `["...", "null"]`)
 *
 * 100% browser-bundler-safe. Zero node:* imports.
 */

import { z } from 'zod';
import { BLOB_HANDLE_REGEX, type ToolDefinition } from '../types.ts';
import { TaacError, TAAC_ERROR_CODES } from '../errors.ts';
import type { ToolRegistry } from './registry.ts';

/** Compiled function signature payload emitted inside `LlamaServerToolSchema`. */
export interface LlamaServerFunction {
  name: string;
  description: string;
  strict?: boolean | undefined;
  parameters: Record<string, unknown>;
}

/** Lazy-grammar tool definition formatted for `llama-server` and OpenAI-compatible function calling. */
export interface LlamaServerToolSchema {
  type: 'function';
  function: LlamaServerFunction;
  grammar_lazy: boolean;
  grammar_triggers: string[];
}

/** Options controlling JSON Schema compilation, strict OpenAI mode, and `pii_ref` widening. */
export interface SchemaCompilerOptions {
  thoughtTriggers?: string[] | undefined;
  strictAdditionalProperties?: boolean | undefined;
  /** Enforces OpenAI strict structured tool schema rules (strict: true, all properties required, optional fields nullable) */
  strictOpenAiTools?: boolean | undefined;
  /** Widens pii()-annotated string constraints to also accept `pii_ref:<16hex>` session handles in Zone B grammars */
  allowPiiRefHandles?: boolean | undefined;
}

const FORBIDDEN_PROTO_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/** Maximum Zone A compact index tokens allowed per tool (`15` tokens). */
export const MAX_ZONE_A_CATALOG_TOKENS = 15;
/** Maximum Zone B hydrated active schema tokens allowed per tool (`850` tokens). */
export const MAX_ZONE_B_HYDRATION_TOKENS = 850;

/** Default model reasoning delimiter triggers enabling lazy GBNF grammar activation. */
export const DEFAULT_THOUGHT_TRIGGERS = [
  '</think>',
  '<|thought|>',
  '<thought|>',
  '</thought>',
  '<channel|>',
  '<|ifm|think|>',
  '</ifm|think>',
  '<|thought>',
];

/**
 * Estimates token count using standard ~4 characters per token heuristic for LLM tokenizers.
 */
export function estimateTokenCount(text: string): number {
  if (!text || typeof text !== 'string') return 0;
  return Math.ceil(text.length / 4);
}

export function resolveLocalJsonPointer(
  root: Record<string, unknown>,
  defs: Record<string, unknown>,
  ref: string
): Record<string, unknown> | undefined {
  if (ref === '#') {
    const { $defs: _d, definitions: _defs, ...rootRest } = root;
    return rootRest;
  }
  const defsMatch = /^#\/(?:\$defs|definitions)\/(.+)$/.exec(ref);
  if (defsMatch) {
    const rawKey = defsMatch[1]!;
    const decodedKey = rawKey.replace(/~1/g, '/').replace(/~0/g, '~');
    const direct = defs[decodedKey] ?? defs[rawKey];
    if (direct && typeof direct === 'object' && !Array.isArray(direct)) {
      return direct as Record<string, unknown>;
    }
    const parts = rawKey.split('/').map((p) => p.replace(/~1/g, '/').replace(/~0/g, '~'));
    let cur: unknown = defs;
    for (const part of parts) {
      if (
        !FORBIDDEN_PROTO_KEYS.has(part) &&
        cur &&
        typeof cur === 'object' &&
        !Array.isArray(cur) &&
        Object.hasOwn(cur, part)
      ) {
        cur = (cur as Record<string, unknown>)[part];
      } else {
        cur = undefined;
        break;
      }
    }
    if (cur && typeof cur === 'object' && !Array.isArray(cur)) {
      return cur as Record<string, unknown>;
    }
  }
  if (ref.startsWith('#/')) {
    const parts = ref
      .slice(2)
      .split('/')
      .map((p) => p.replace(/~1/g, '/').replace(/~0/g, '~'));
    let cur: unknown = root;
    for (const part of parts) {
      if (
        !FORBIDDEN_PROTO_KEYS.has(part) &&
        cur &&
        typeof cur === 'object' &&
        !Array.isArray(cur) &&
        Object.hasOwn(cur, part)
      ) {
        cur = (cur as Record<string, unknown>)[part];
      } else {
        return undefined;
      }
    }
    if (cur && typeof cur === 'object' && !Array.isArray(cur)) {
      return cur as Record<string, unknown>;
    }
  }
  return undefined;
}

/**
 * Cycle-safely inlines `$ref` references from `$defs` / `definitions` (including root `$ref`
 * and nested `$defs` chains) and strips `$defs` / `definitions` from the returned schema.
 */
export function inlineJsonSchemaRefs(rawSchema: Record<string, unknown>): Record<string, unknown> {
  const defs = {
    ...(rawSchema.definitions && typeof rawSchema.definitions === 'object' && !Array.isArray(rawSchema.definitions)
      ? (rawSchema.definitions as Record<string, unknown>)
      : {}),
    ...(rawSchema.$defs && typeof rawSchema.$defs === 'object' && !Array.isArray(rawSchema.$defs)
      ? (rawSchema.$defs as Record<string, unknown>)
      : {}),
  };

  function walk(node: unknown, activeRefs: ReadonlySet<string>): unknown {
    if (Array.isArray(node)) {
      return node.map((item) => walk(item, activeRefs));
    }
    if (node && typeof node === 'object') {
      const src = node as Record<string, unknown>;
      const obj: Record<string, unknown> = { ...src };
      // Preserve non-enumerable symbol metadata if attached
      for (const sym of Object.getOwnPropertySymbols(src)) {
        (obj as Record<PropertyKey, unknown>)[sym] = (src as Record<PropertyKey, unknown>)[sym];
      }
      delete obj.$defs;
      delete obj.definitions;

      if (typeof obj.$ref === 'string') {
        const ref = obj.$ref;
        const target = resolveLocalJsonPointer(rawSchema, defs, ref);
        delete obj.$ref;
        const nextActive = new Set(activeRefs);
        if (target && !activeRefs.has(ref)) {
          nextActive.add(ref);
          const inlinedDef = walk(target, nextActive) as Record<string, unknown>;
          const walkedSiblings: Record<string, unknown> = {};
          for (const [k, v] of Object.entries(obj)) {
            if (FORBIDDEN_PROTO_KEYS.has(k)) continue;
            walkedSiblings[k] = walk(v, nextActive);
          }
          for (const sym of Object.getOwnPropertySymbols(obj)) {
            (walkedSiblings as Record<PropertyKey, unknown>)[sym] = (
              obj as Record<PropertyKey, unknown>
            )[sym];
          }
          const merged: Record<string, unknown> = {};
          for (const [k, v] of Object.entries(inlinedDef)) {
            if (!FORBIDDEN_PROTO_KEYS.has(k)) merged[k] = v;
          }
          for (const [k, v] of Object.entries(walkedSiblings)) {
            if (!FORBIDDEN_PROTO_KEYS.has(k)) merged[k] = v;
          }
          for (const sym of Object.getOwnPropertySymbols(inlinedDef)) {
            if (!(sym in merged)) {
              (merged as Record<PropertyKey, unknown>)[sym] = (
                inlinedDef as Record<PropertyKey, unknown>
              )[sym];
            }
          }
          return merged;
        }

        const walkedSiblings: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(obj)) {
          if (FORBIDDEN_PROTO_KEYS.has(k)) continue;
          walkedSiblings[k] = walk(v, nextActive);
        }
        for (const sym of Object.getOwnPropertySymbols(obj)) {
          (walkedSiblings as Record<PropertyKey, unknown>)[sym] = (
            obj as Record<PropertyKey, unknown>
          )[sym];
        }
        const fallbackType =
          typeof walkedSiblings.type === 'string' || Array.isArray(walkedSiblings.type)
            ? walkedSiblings.type
            : target && (typeof target.type === 'string' || Array.isArray(target.type))
              ? target.type
              : 'object';
        const cycleFallback: Record<string, unknown> = {
          type: fallbackType,
          ...(target && typeof target.description === 'string'
            ? { description: target.description }
            : {}),
          ...(target && target['x-taac-pii'] !== undefined
            ? { 'x-taac-pii': target['x-taac-pii'] }
            : {}),
          ...walkedSiblings,
        };
        if (target) {
          for (const sym of Object.getOwnPropertySymbols(target)) {
            if (!(sym in cycleFallback)) {
              (cycleFallback as Record<PropertyKey, unknown>)[sym] = (
                target as Record<PropertyKey, unknown>
              )[sym];
            }
          }
        }
        return cycleFallback;
      }

      for (const [key, val] of Object.entries(obj)) {
        if (FORBIDDEN_PROTO_KEYS.has(key)) continue;
        obj[key] = walk(val, activeRefs);
      }
      return obj;
    }
    return node;
  }

  return walk(rawSchema, new Set<string>()) as Record<string, unknown>;
}

/**
 * Extracts and inlines a JSON Schema from a `@standard-schema/spec` `StandardJSONSchemaV1`
 * object for either `'input'` or `'output'` direction.
 */
export function extractStandardJsonSchema(
  schema: unknown,
  direction: 'input' | 'output' = 'input'
): Record<string, unknown> | undefined {
  if (!schema || typeof schema !== 'object') return undefined;
  const stdJson = (
    schema as {
      '~standard'?: {
        jsonSchema?: {
          input?: (opts: { target: string }) => Record<string, unknown>;
          output?: (opts: { target: string }) => Record<string, unknown>;
        };
      };
    }
  )['~standard']?.jsonSchema;
  if (!stdJson || typeof stdJson !== 'object') return undefined;

  const primary = direction === 'output' ? stdJson.output : stdJson.input;
  const fallback = direction === 'output' ? stdJson.input : stdJson.output;
  const converters = [primary, fallback].filter(
    (fn): fn is (opts: { target: string }) => Record<string, unknown> => typeof fn === 'function'
  );
  const targets = ['draft-2020-12', 'draft-07', 'openapi-3.0'];

  for (const convert of converters) {
    for (const target of targets) {
      try {
        const raw = convert({ target });
        if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
          return inlineJsonSchemaRefs(raw);
        }
      } catch {
        // Fall through to next target
      }
    }
  }
  return undefined;
}

/**
 * Converts an optional JSON Schema property node into a nullable union representation
 * compliant with OpenAI strict structured outputs (`type: ["...", "null"]` or `anyOf` + `{ type: "null" }`).
 */
function makeSchemaNodeNullable(node: Record<string, unknown>): Record<string, unknown> {
  const out = { ...node };

  if (typeof out.type === 'string') {
    if (out.type !== 'null') {
      out.type = [out.type, 'null'];
    }
    if (Array.isArray(out.enum) && !out.enum.includes(null)) {
      out.enum = [...out.enum, null];
    }
    return out;
  }

  if (Array.isArray(out.type)) {
    if (!out.type.includes('null')) {
      out.type = [...out.type, 'null'];
    }
    if (Array.isArray(out.enum) && !out.enum.includes(null)) {
      out.enum = [...out.enum, null];
    }
    return out;
  }

  if (Array.isArray(out.oneOf)) {
    const branches = out.oneOf;
    delete out.oneOf;
    out.anyOf = Array.isArray(out.anyOf) ? [...out.anyOf, ...branches] : branches;
  }

  if (Array.isArray(out.anyOf)) {
    const hasNull = out.anyOf.some(
      (branch: any) =>
        branch &&
        typeof branch === 'object' &&
        (branch.type === 'null' || (Array.isArray(branch.type) && branch.type.includes('null')))
    );
    if (!hasNull) {
      out.anyOf = [...out.anyOf, { type: 'null' }];
    }
    return out;
  }

  if (Array.isArray(out.allOf)) {
    const { description, ...allOfBranch } = out;
    return {
      ...(description !== undefined ? { description } : {}),
      anyOf: [allOfBranch, { type: 'null' }],
    };
  }

  if ('const' in out && out.const !== null) {
    const { description, ...constBranch } = out;
    return {
      ...(description !== undefined ? { description } : {}),
      anyOf: [constBranch, { type: 'null' }],
    };
  }

  if (Array.isArray(out.enum)) {
    const baseEnum = out.enum.filter((v: unknown) => v !== null);
    out.enum = [...baseEnum, null];
    if (out.type === undefined) {
      return {
        ...out,
        anyOf: [{ enum: baseEnum }, { type: 'null' }],
      };
    }
    return out;
  }

  // Fallback for unconstrained `{}` (`z.any()` / `z.unknown()`) or other composite nodes
  const { description, $schema: _s, ...rest } = out;
  if (Object.keys(rest).length === 0) {
    return {
      ...(description !== undefined ? { description } : {}),
      anyOf: [
        { type: 'string' },
        { type: 'number' },
        { type: 'boolean' },
        { type: 'null' },
      ],
    };
  }

  return {
    ...(description !== undefined ? { description } : {}),
    anyOf: [rest, { type: 'null' }],
  };
}

const PII_METADATA_SYM = Symbol.for('@j-tech-sa/taac.pii');

const INTERNAL_META_KEYS = [
  'pii',
  'x-taac-pii',
  'fieldType',
  'x-taac-fieldType',
  'accept',
  'maxBytes',
  'label',
  'labelAr',
  'x-taac-label',
  'x-taac-labelAr',
  'placeholder',
  'x-taac-placeholder',
  'maskedPlaceholder',
  'lookupToolId',
  'x-taac-lookupToolId',
  'lookupValueKey',
  'lookupLabelKey',
  'lookupLabelArKey',
  'lookupInput',
  'isBlobHandle',
] as const;

const UNSUPPORTED_OPENAI_STRICT_KEYS = [
  '$schema',
  'default',
  'format',
  'pattern',
  'minLength',
  'maxLength',
  'minimum',
  'maximum',
  'exclusiveMinimum',
  'exclusiveMaximum',
  'multipleOf',
  'propertyNames',
  'prefixItems',
  'minItems',
  'maxItems',
  'uniqueItems',
  'patternProperties',
  'examples',
] as const;

function isStandardSchemaObject(schema: unknown): boolean {
  return Boolean(schema && typeof schema === 'object' && '~standard' in schema);
}

function extractZodPiiMetadata(node: unknown, seen = new WeakSet<object>()): unknown {
  if (!node || typeof node !== 'object' || seen.has(node)) {
    return undefined;
  }
  seen.add(node);
  const s = node as any;
  if (s[PII_METADATA_SYM] !== undefined) return s[PII_METADATA_SYM];
  if (s['x-taac-pii'] !== undefined) return s['x-taac-pii'];
  if (typeof s.meta === 'function') {
    const m = s.meta();
    if (m && typeof m === 'object') {
      if (m.pii !== undefined) return m.pii;
      if (m['x-taac-pii'] !== undefined) return m['x-taac-pii'];
    }
  }
  const def = s._zod?.def ?? s.def ?? s._def;
  if (def?.meta && typeof def.meta === 'object') {
    if (def.meta.pii !== undefined) return def.meta.pii;
    if (def.meta['x-taac-pii'] !== undefined) return def.meta['x-taac-pii'];
  }
  const inner = def?.innerType ?? def?.schema;
  if (inner) {
    const found = extractZodPiiMetadata(inner, seen);
    if (found !== undefined) return found;
  }
  if (def?.type === 'pipe') {
    return extractZodPiiMetadata(def.out, seen) ?? extractZodPiiMetadata(def.in, seen);
  }
  return undefined;
}

function compileZodToJsonSchema(
  zodSchema: unknown,
  io: 'input' | 'output'
): Record<string, unknown> | undefined {
  if (typeof (z as any).toJSONSchema !== 'function') {
    return undefined;
  }
  return (z as any).toJSONSchema(zodSchema, {
    target: 'draft-2020-12',
    unrepresentable: 'any',
    io,
    override(ctx: {
      zodSchema?: any;
      jsonSchema: Record<string, unknown>;
      path?: (string | number)[];
    }) {
      const zs = ctx.zodSchema;
      const def = zs?._zod?.def ?? zs?.def ?? zs?._def;
      const defType = def?.type ?? zs?.type;
      if (defType === 'date') {
        Object.assign(ctx.jsonSchema, { type: 'string', format: 'date-time' });
      } else if (defType === 'bigint') {
        Object.assign(ctx.jsonSchema, { type: 'string', pattern: '^-?\\d+$' });
      } else if (defType === 'pipe') {
        if (ctx.jsonSchema.pii === undefined && ctx.jsonSchema['x-taac-pii'] === undefined) {
          const peer = io === 'input' ? def?.out : def?.in;
          const peerPii = extractZodPiiMetadata(peer);
          if (peerPii !== undefined) {
            ctx.jsonSchema.pii = peerPii;
          }
        }
      }
    },
  }) as Record<string, unknown>;
}

/**
 * Recursively enforces OpenAI strict structured tool schema invariants:
 * - Every object sets `additionalProperties: false`
 * - Every object lists ALL keys from `properties` in `required`
 * - Previously optional properties are converted to nullable unions (`["...", "null"]`)
 * - Converts `oneOf` to `anyOf` (OpenAI strict grammar requirement)
 * - Converts `z.record` nodes to strict arrays of `{ key, value }` entries
 * - Converts `prefixItems` tuples to strict `items`
 * - Converts `const` to `enum: [value]` and strips unsupported strict keywords
 */
function enforceStrictOpenAiNode(node: unknown, allowPiiRefHandles = false): unknown {
  if (Array.isArray(node)) {
    return node.map((item) => enforceStrictOpenAiNode(item, allowPiiRefHandles));
  }

  if (!node || typeof node !== 'object') {
    return node;
  }

  const obj = { ...(node as Record<string, unknown>) };

  if (
    allowPiiRefHandles &&
    typeof obj.pattern === 'string' &&
    obj.pattern.includes('pii_ref') &&
    !(typeof obj.description === 'string' && obj.description.includes('pii_ref'))
  ) {
    const hint = '(accepts pii_ref:<16hex> handle)';
    obj.description =
      typeof obj.description === 'string' && obj.description.trim().length > 0
        ? `${obj.description.trim()} ${hint}`
        : hint;
  }

  if ('const' in obj) {
    if (obj.enum === undefined) {
      obj.enum = [obj.const];
    }
    delete obj.const;
  }

  const hasSchemaAdditionalProps =
    obj.additionalProperties !== undefined &&
    typeof obj.additionalProperties === 'object' &&
    obj.additionalProperties !== null &&
    !Array.isArray(obj.additionalProperties);
  const propCount =
    obj.properties && typeof obj.properties === 'object' && !Array.isArray(obj.properties)
      ? Object.keys(obj.properties as Record<string, unknown>).length
      : 0;
  const isRecordNode =
    (obj.type === 'object' || obj.type === undefined) &&
    propCount === 0 &&
    (hasSchemaAdditionalProps || obj.propertyNames !== undefined);

  if (isRecordNode) {
    const strictValueSchema = hasSchemaAdditionalProps
      ? enforceStrictOpenAiNode(obj.additionalProperties, allowPiiRefHandles)
      : { type: 'string' };
    return {
      ...(typeof obj.description === 'string' ? { description: obj.description } : {}),
      type: 'array',
      items: {
        type: 'object',
        properties: {
          key: { type: 'string' },
          value: strictValueSchema,
        },
        required: ['key', 'value'],
        additionalProperties: false,
      },
    };
  }

  if (Array.isArray(obj.prefixItems)) {
    const candidates = obj.prefixItems.map((item) =>
      enforceStrictOpenAiNode(item, allowPiiRefHandles)
    );
    if (obj.items && typeof obj.items === 'object' && !Array.isArray(obj.items)) {
      candidates.push(enforceStrictOpenAiNode(obj.items, allowPiiRefHandles));
    }
    const deduped: unknown[] = [];
    const seen = new Set<string>();
    for (const candidate of candidates) {
      const key = JSON.stringify(candidate);
      if (!seen.has(key)) {
        seen.add(key);
        deduped.push(candidate);
      }
    }
    if (deduped.length === 0) {
      obj.items = {};
    } else if (deduped.length === 1) {
      obj.items = deduped[0];
    } else {
      obj.items = { anyOf: deduped };
    }
    obj.type = 'array';
    delete obj.prefixItems;
    delete obj.minItems;
    delete obj.maxItems;
  } else if (obj.items !== undefined) {
    if (obj.items === false) {
      delete obj.items;
    } else {
      obj.items = enforceStrictOpenAiNode(obj.items, allowPiiRefHandles);
    }
  }

  const isObjectNode =
    obj.type === 'object' ||
    (Array.isArray(obj.type) && obj.type.includes('object')) ||
    (obj.properties !== undefined &&
      typeof obj.properties === 'object' &&
      obj.properties !== null &&
      !Array.isArray(obj.properties));

  if (isObjectNode) {
    if (obj.type === undefined) {
      obj.type = 'object';
    }
    const rawProps =
      obj.properties && typeof obj.properties === 'object' && !Array.isArray(obj.properties)
        ? (obj.properties as Record<string, unknown>)
        : {};
    const originalRequired = new Set<string>(
      Array.isArray(obj.required) ? (obj.required as string[]) : []
    );

    const strictProps: Record<string, unknown> = {};
    const propKeys = Object.keys(rawProps).filter((key) => !FORBIDDEN_PROTO_KEYS.has(key));
    for (const key of propKeys) {
      let child = enforceStrictOpenAiNode(rawProps[key], allowPiiRefHandles);
      if (!originalRequired.has(key) && child && typeof child === 'object' && !Array.isArray(child)) {
        child = makeSchemaNodeNullable(child as Record<string, unknown>);
      }
      strictProps[key] = child;
    }

    obj.properties = strictProps;
    obj.required = propKeys;
    obj.additionalProperties = false;
  }

  if (Array.isArray(obj.oneOf)) {
    const convertedOneOf = obj.oneOf.map((branch) =>
      enforceStrictOpenAiNode(branch, allowPiiRefHandles)
    );
    obj.anyOf = Array.isArray(obj.anyOf)
      ? [
          ...obj.anyOf.map((branch) => enforceStrictOpenAiNode(branch, allowPiiRefHandles)),
          ...convertedOneOf,
        ]
      : convertedOneOf;
    delete obj.oneOf;
  } else if (Array.isArray(obj.anyOf)) {
    obj.anyOf = obj.anyOf.map((branch) => enforceStrictOpenAiNode(branch, allowPiiRefHandles));
  }

  if (Array.isArray(obj.allOf)) {
    const mappedAllOf = obj.allOf
      .map((branch) => enforceStrictOpenAiNode(branch, allowPiiRefHandles))
      .filter(
        (branch) =>
          branch && typeof branch === 'object' && Object.keys(branch as Record<string, unknown>).length > 0
      );
    if (mappedAllOf.length > 0) {
      obj.allOf = mappedAllOf;
    } else {
      delete obj.allOf;
    }
  }

  for (const key of UNSUPPORTED_OPENAI_STRICT_KEYS) {
    delete obj[key];
  }

  return obj;
}

function flattenUnionBranches(branches: unknown[]): Record<string, unknown>[] {
  const flat: Record<string, unknown>[] = [];
  for (const branch of branches) {
    if (!branch || typeof branch !== 'object' || Array.isArray(branch)) continue;
    const b = branch as Record<string, unknown>;
    if (Array.isArray(b.anyOf) && b.type === undefined && !b.properties) {
      flat.push(...flattenUnionBranches(b.anyOf));
    } else {
      flat.push(b);
    }
  }
  return flat;
}

function mergeStrictPropertySchemas(schemas: Record<string, unknown>[]): Record<string, unknown> {
  const deduped: Record<string, unknown>[] = [];
  const seen = new Set<string>();
  for (const s of schemas) {
    const key = JSON.stringify(s);
    if (!seen.has(key)) {
      seen.add(key);
      deduped.push(s);
    }
  }
  if (deduped.length === 1) {
    return deduped[0]!;
  }

  // Merge pure single-primitive-type enums cleanly (e.g. discriminatedUnion discriminator literals)
  const firstType = Array.isArray(deduped[0]?.type)
    ? deduped[0]!.type.find((t: unknown) => t !== 'null')
    : deduped[0]?.type;
  const allCompatibleEnums =
    typeof firstType === 'string' &&
    deduped.every((s) => {
      const sType = Array.isArray(s.type) ? s.type.find((t: unknown) => t !== 'null') : s.type;
      return sType === firstType && Array.isArray(s.enum) && s.properties === undefined && s.items === undefined;
    });
  if (allCompatibleEnums) {
    const anyNullable = deduped.some((s) => Array.isArray(s.type) && s.type.includes('null'));
    const mergedEnum: unknown[] = [];
    const enumSeen = new Set<string>();
    for (const s of deduped) {
      for (const val of s.enum as unknown[]) {
        if (val === null) continue;
        const ek = `${typeof val}:${String(val)}`;
        if (!enumSeen.has(ek)) {
          enumSeen.add(ek);
          mergedEnum.push(val);
        }
      }
    }
    const base: Record<string, unknown> = {
      type: firstType,
      enum: mergedEnum,
    };
    return anyNullable ? makeSchemaNodeNullable(base) : base;
  }

  // Flatten inner anyOf branches to avoid nested anyOf bloat
  const flatBranches: Record<string, unknown>[] = [];
  const branchSeen = new Set<string>();
  for (const s of deduped) {
    if (Array.isArray(s.anyOf) && Object.keys(s).every((k) => k === 'anyOf' || k === 'description')) {
      for (const inner of s.anyOf) {
        if (inner && typeof inner === 'object' && !Array.isArray(inner)) {
          const ik = JSON.stringify(inner);
          if (!branchSeen.has(ik)) {
            branchSeen.add(ik);
            flatBranches.push(inner as Record<string, unknown>);
          }
        }
      }
    } else {
      const sk = JSON.stringify(s);
      if (!branchSeen.has(sk)) {
        branchSeen.add(sk);
        flatBranches.push(s);
      }
    }
  }
  return { anyOf: flatBranches };
}

function normalizeStrictOpenAiRootUnion(root: Record<string, unknown>): Record<string, unknown> {
  if (!Array.isArray(root.anyOf) || root.type === 'object' || root.properties !== undefined) {
    return root;
  }

  const rawBranches = flattenUnionBranches(root.anyOf);
  const hasNullRoot = rawBranches.some((b) => b.type === 'null');
  const nonNullBranches = rawBranches.filter((b) => b.type !== 'null');

  const allObjectBranches =
    nonNullBranches.length > 0 &&
    nonNullBranches.every(
      (b) => b.type === 'object' && b.properties && typeof b.properties === 'object' && !Array.isArray(b.properties)
    );

  if (allObjectBranches) {
    const propMap = new Map<string, { schemas: Record<string, unknown>[]; count: number }>();
    for (const branch of nonNullBranches) {
      const props = branch.properties as Record<string, Record<string, unknown>>;
      for (const [key, propSchema] of Object.entries(props)) {
        let entry = propMap.get(key);
        if (!entry) {
          entry = { schemas: [], count: 0 };
          propMap.set(key, entry);
        }
        if (propSchema && typeof propSchema === 'object') {
          entry.schemas.push(propSchema);
        }
        entry.count += 1;
      }
    }

    const mergedProps: Record<string, unknown> = {};
    for (const [key, entry] of propMap.entries()) {
      let merged = mergeStrictPropertySchemas(entry.schemas);
      if (hasNullRoot || entry.count < nonNullBranches.length) {
        merged = makeSchemaNodeNullable(merged);
      }
      mergedProps[key] = merged;
    }

    return {
      ...(typeof root.description === 'string' ? { description: root.description } : {}),
      type: 'object',
      properties: mergedProps,
      required: Object.keys(mergedProps),
      additionalProperties: false,
    };
  }

  return {
    ...(typeof root.description === 'string' ? { description: root.description } : {}),
    type: 'object',
    properties: {
      value: {
        anyOf: rawBranches,
      },
    },
    required: ['value'],
    additionalProperties: false,
  };
}

/**
 * Sanitizes a raw JSON Schema into strict draft-2020-12 subset for llama-server
 * (and optional strict OpenAI structured outputs mode):
 * - Inlines $defs / definitions
 * - Enforces additionalProperties: false on all object nodes
 * - Strips internal UI/PII metadata keys and unsupported GBNF keywords
 */
export function sanitizeJsonSchema(
  rawSchema: Record<string, unknown>,
  options?: SchemaCompilerOptions
): Record<string, unknown> {
  const schema = inlineJsonSchemaRefs(rawSchema);

  delete schema.$defs;
  delete schema.definitions;
  delete schema.patternProperties;
  delete schema['~standard'];

  const enforceAdditionalProps =
    options?.strictOpenAiTools ? true : (options?.strictAdditionalProperties ?? true);

  function deepSanitize(
    node: unknown,
    inheritedPii?: Record<string, unknown>,
    inPropertyMap = false
  ): unknown {
    if (Array.isArray(node)) {
      return node.map((item) => deepSanitize(item, inheritedPii, false));
    }

    if (node && typeof node === 'object') {
      const src = node as Record<string, unknown>;
      if (inPropertyMap) {
        const propOut: Record<string, unknown> = {};
        for (const [propKey, propVal] of Object.entries(src)) {
          if (FORBIDDEN_PROTO_KEYS.has(propKey)) continue;
          propOut[propKey] = deepSanitize(propVal, undefined, false);
        }
        return propOut;
      }

      const obj = { ...src };

      delete obj.patternProperties;
      delete obj['~standard'];

      // Handle object type
      if (obj.type === 'object' || (obj.properties && typeof obj.properties === 'object' && !Array.isArray(obj.properties))) {
        if (obj.type === undefined) {
          obj.type = 'object';
        }
        if (enforceAdditionalProps && obj.additionalProperties === undefined) {
          obj.additionalProperties = false;
        }
      }

      const symPii = (src as Record<PropertyKey, unknown>)[PII_METADATA_SYM];
      const ownPii =
        obj.pii !== undefined && typeof obj.pii === 'object' && obj.pii !== null
          ? (obj.pii as Record<string, unknown>)
          : obj['x-taac-pii'] !== undefined &&
              typeof obj['x-taac-pii'] === 'object' &&
              obj['x-taac-pii'] !== null
            ? (obj['x-taac-pii'] as Record<string, unknown>)
            : symPii !== undefined && typeof symPii === 'object' && symPii !== null
              ? (symPii as Record<string, unknown>)
              : undefined;
      const activePii = ownPii ?? inheritedPii;

      const isStringNode =
        obj.type === 'string' || (Array.isArray(obj.type) && obj.type.includes('string'));

      if (options?.allowPiiRefHandles === true && isStringNode) {
        if (activePii !== undefined) {
          if (typeof obj.pattern === 'string' && !obj.pattern.includes('pii_ref:')) {
            const inner = obj.pattern.replace(/^\^/, '').replace(/\$$/, '');
            obj.pattern = `^(?:${inner}|pii_ref:[a-f0-9]{16})$`;
          } else if (typeof obj.format === 'string') {
            obj.pattern =
              obj.format === 'email'
                ? '^(?:[^@\\s]+@[^@\\s]+\\.[^@\\s]+|pii_ref:[a-f0-9]{16})$'
                : '^(?:.+|pii_ref:[a-f0-9]{16})$';
          }
          if (typeof obj.format === 'string') {
            delete obj.format;
          }
          if (typeof obj.minLength === 'number' && obj.minLength > 24) {
            obj.minLength = 24;
          }
          if (typeof obj.maxLength === 'number' && obj.maxLength < 24) {
            obj.maxLength = 24;
          }
        }
        if (
          options?.strictOpenAiTools === true &&
          (activePii !== undefined || (typeof obj.pattern === 'string' && obj.pattern.includes('pii_ref')))
        ) {
          const hint = '(accepts pii_ref:<16hex> handle)';
          if (typeof obj.description === 'string' && obj.description.trim().length > 0) {
            if (!obj.description.includes('pii_ref')) {
              obj.description = `${obj.description.trim()} ${hint}`;
            }
          } else {
            obj.description = hint;
          }
        }
      }

      for (const metaKey of INTERNAL_META_KEYS) {
        delete obj[metaKey];
      }

      for (const [key, value] of Object.entries(obj)) {
        if (FORBIDDEN_PROTO_KEYS.has(key)) continue;
        if (key === 'properties' || key === '$defs' || key === 'definitions') {
          obj[key] = deepSanitize(value, undefined, true);
        } else {
          const passPiiToChild =
            key === 'anyOf' || key === 'oneOf' || key === 'allOf' ? activePii : undefined;
          obj[key] = deepSanitize(value, passPiiToChild, false);
        }
      }

      return obj;
    }

    return node;
  }

  let result = deepSanitize(schema) as Record<string, unknown>;

  if (options?.strictOpenAiTools) {
    result = enforceStrictOpenAiNode(result, options.allowPiiRefHandles === true) as Record<
      string,
      unknown
    >;
    result = normalizeStrictOpenAiRootUnion(result);
  }

  // Ensure $schema is draft-2020-12 (omitted in strictOpenAiTools mode)
  if (!options?.strictOpenAiTools && !result.$schema) {
    result.$schema = 'https://json-schema.org/draft/2020-12/schema';
  }

  return result;
}

/**
 * Compiles a ToolDefinition into a strict draft-2020-12 tool schema for llama-server
 * (or OpenAI strict structured tool schema when `options.strictOpenAiTools === true`).
 * Configures grammar_lazy: true with thought triggers for reasoning models.
 */
export function toToolJsonSchema(
  tool: ToolDefinition,
  options?: SchemaCompilerOptions
): LlamaServerToolSchema {
  const inputSchema = (tool as any).inputSchema ?? tool.input;

  let rawJsonSchema: Record<string, unknown>;

  if (inputSchema && typeof (inputSchema as any).safeParse === 'function') {
    // Zod v4 schema
    rawJsonSchema =
      compileZodToJsonSchema(inputSchema, 'input') ?? {
        type: 'object',
        properties: {},
        additionalProperties: false,
      };
  } else if (isStandardSchemaObject(inputSchema)) {
    rawJsonSchema =
      extractStandardJsonSchema(inputSchema, 'input') ?? {
        type: 'object',
        properties: {},
        additionalProperties: false,
      };
  } else if (inputSchema && typeof inputSchema === 'object') {
    rawJsonSchema = { ...inputSchema };
  } else {
    rawJsonSchema = { type: 'object', properties: {}, additionalProperties: false };
  }

  const parameters = sanitizeJsonSchema(rawJsonSchema, options);

  return {
    type: 'function',
    function: {
      name: tool.id,
      description: tool.summary,
      ...(options?.strictOpenAiTools ? { strict: true } : {}),
      parameters,
    },
    grammar_lazy: true,
    grammar_triggers: options?.thoughtTriggers ?? DEFAULT_THOUGHT_TRIGGERS,
  };
}

/**
 * Compiles a ToolDefinition's output schema (Zod v4, Standard JSON Schema v1 `~standard.jsonSchema.output`,
 * or raw JSON Schema with `$defs`/`$ref`) into a sanitized draft-2020-12 JSON Schema object.
 */
export function toOutputJsonSchema(
  tool: ToolDefinition,
  options?: SchemaCompilerOptions
): Record<string, unknown> | undefined {
  const outputSchema = (tool as any).outputSchema ?? tool.output;
  if (!outputSchema) return undefined;

  let rawJsonSchema: Record<string, unknown> | undefined;
  if (typeof (outputSchema as any).safeParse === 'function') {
    try {
      rawJsonSchema = compileZodToJsonSchema(outputSchema, 'output');
    } catch {
      rawJsonSchema = undefined;
    }
  } else if (isStandardSchemaObject(outputSchema)) {
    rawJsonSchema = extractStandardJsonSchema(outputSchema, 'output');
  } else if (typeof outputSchema === 'object') {
    rawJsonSchema = { ...outputSchema };
  }

  return rawJsonSchema ? sanitizeJsonSchema(rawJsonSchema, options) : undefined;
}

/**
 * Convenience helper to compile a ToolDefinition directly in `strictOpenAiTools: true` mode.
 */
export function toStrictOpenAiToolSchema(
  tool: ToolDefinition,
  options?: Omit<SchemaCompilerOptions, 'strictOpenAiTools'>
): LlamaServerToolSchema {
  return toToolJsonSchema(tool, { ...options, strictOpenAiTools: true });
}

/**
 * Formats a single tool into a compact Zone A catalog descriptor.
 * Strict token budget: <= 15 tokens per tool. Fails closed with HTTP 400 if budget exceeded.
 */
export function toCompactCatalogEntry(tool: ToolDefinition): string {
  const mut = tool.mutates ? ' [mut]' : '';
  const entry = `- ${tool.id}${mut}: ${tool.summary}`;
  const tokens = estimateTokenCount(entry);
  if (tokens > MAX_ZONE_A_CATALOG_TOKENS) {
    throw new TaacError(
      TAAC_ERROR_CODES.ERR_INPUT_VALIDATION_FAILED,
      `Tool '${tool.id}' compact catalog entry exceeds Zone A budget: ${tokens} tokens > ${MAX_ZONE_A_CATALOG_TOKENS} token ceiling (entry: "${entry}")`,
      400,
      { toolId: tool.id, tokens, maxTokens: MAX_ZONE_A_CATALOG_TOKENS, entry }
    );
  }
  return entry;
}

/**
 * Zod validator for content-addressed SHA-256 blob handles.
 */
export const blobHandleSchema = /*#__PURE__*/ (() =>
  z
    .string()
    .regex(BLOB_HANDLE_REGEX, 'Invalid blob handle format; expected blob:sha256:<64hex>')
)();

/**
 * Helper to create a content-addressed SHA-256 blob upload field schema (`0` Base64)
 * with UI metadata (`fieldType: 'blob'`, `accept`, `maxBytes`).
 */
export function blobField(options?: {
  accept?: string | undefined;
  maxBytes?: number | undefined;
  label?: string | undefined;
  labelAr?: string | undefined;
  description?: string | undefined;
}) {
  return blobHandleSchema.meta({
    fieldType: 'blob',
    ...(options?.accept !== undefined ? { accept: options.accept } : {}),
    ...(options?.maxBytes !== undefined ? { maxBytes: options.maxBytes } : {}),
    ...(options?.label !== undefined ? { label: options.label } : {}),
    ...(options?.labelAr !== undefined ? { labelAr: options.labelAr } : {}),
    ...(options?.description !== undefined ? { description: options.description } : {}),
  });
}

/**
 * Generates the compact Zone A tool catalog index for system prompts.
 * SLA: <= 15 tokens per tool (50 tools <= 750 tokens total).
 */
export function toCompactCatalog(tools: ToolRegistry | ToolDefinition[]): string {
  const toolList = Array.isArray(tools) ? tools : tools.listTools();
  return toolList.map(toCompactCatalogEntry).join('\n');
}

/**
 * Hydrates an active tool into Zone B on-demand schema.
 * Hard SLA: <= 850 tokens per active tool schema. Fails closed with HTTP 400 ERR_INPUT_VALIDATION_FAILED if exceeded.
 */
export function toZoneBHydrationSchema(
  tool: ToolDefinition,
  options?: SchemaCompilerOptions
): LlamaServerToolSchema {
  const compiled = toToolJsonSchema(tool, {
    ...options,
    allowPiiRefHandles: options?.allowPiiRefHandles ?? true,
  });
  const serialized = JSON.stringify(compiled);
  const tokens = estimateTokenCount(serialized);
  if (tokens > MAX_ZONE_B_HYDRATION_TOKENS) {
    throw new TaacError(
      TAAC_ERROR_CODES.ERR_INPUT_VALIDATION_FAILED,
      `Tool '${tool.id}' Zone B hydration schema exceeds active budget: ${tokens} tokens > ${MAX_ZONE_B_HYDRATION_TOKENS} token ceiling`,
      400,
      { toolId: tool.id, tokens, maxTokens: MAX_ZONE_B_HYDRATION_TOKENS }
    );
  }
  return compiled;
}
