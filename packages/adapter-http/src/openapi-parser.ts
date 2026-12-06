// SPDX-License-Identifier: Apache-2.0
/**
 * @j-tech-sa/taac-http — Zero-Dependency OpenAPI 3.0 & 3.1 Tool Draft Parser
 *
 * Parses OpenAPI 3.0 / 3.1 JSON objects or strings into deterministic `OpenApiToolDraft[]`
 * contracts with:
 * - Safe local `#/...` `$ref` resolution with recursion cycle guard (0 network/file I/O)
 * - Deterministic path + method sorting
 * - Zone A compact budgets (`summary <= 25` chars & `"- <id>[ [mut]]: <summary>" <= 60` chars)
 * - Saudi PDPL Art. 29 PII category detection (`saudi_national_id`, `iqama`, `saudi_iban`,
 *   `phone`, `email`, `name`, `address`, `credit_card`, `secret`)
 * - Mutability, Tri-Plane, RBAC `minRole`, and `reversibility` (`needs_undo_handler` / `irreversible`)
 * - Automatic `UiOutputDescriptor` (`table` / `kv`) + `pathParams`, `queryParams`, `bodyFields`, `outputFields`
 *
 * 100% browser-bundler-safe. Zero node:* imports. Zero third-party dependencies.
 */

import {
  TaacError,
  type ExecutionPlane,
  type PiiCategory,
  type Role,
  type ToolReversibility,
  type UiOutputColumn,
  type UiOutputDescriptor,
} from '@j-tech-sa/taac';
import {
  isAlwaysBlockedSsrfHost,
  isHostAllowlisted,
  type HttpProxyMethod,
} from './proxy.ts';

const METHOD_ORDER: readonly HttpProxyMethod[] = [
  'GET',
  'HEAD',
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
];

const FORBIDDEN_PROTO_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_SUMMARY_CHARS = 25;
const MAX_CATALOG_ENTRY_CHARS = 60;
const DEFAULT_MAX_OPENAPI_SPEC_BYTES = 2 * 1024 * 1024;
const DEFAULT_MAX_OPENAPI_DEPTH = 32;
const DEFAULT_MAX_OPENAPI_EXPANDED_NODES = 4_096;
const CONTROL_CHAR_RE = /[\r\n\0]/;

const SINGLE_SUBSCHEMA_KEYWORDS = [
  'additionalProperties',
  'not',
  'if',
  'then',
  'else',
  'contains',
  'propertyNames',
  'unevaluatedProperties',
  'unevaluatedItems',
  'contentSchema',
] as const;

const SUBSCHEMA_MAP_KEYWORDS = [
  'patternProperties',
  'dependentSchemas',
  '$defs',
  'definitions',
] as const;

/** Parsed OpenAPI field descriptor extracted for tool input/output generation. */
export interface OpenApiDraftField {
  /** Disambiguated TypeScript/JSON field name. */
  readonly name: string;
  /** Original OpenAPI parameter or property name if disambiguated. */
  readonly originalName?: string | undefined;
  /** Normalized JSON Schema primitive/container type. */
  readonly type: 'string' | 'number' | 'integer' | 'boolean' | 'array' | 'object';
  /** Whether the field is required by the OpenAPI operation or schema. */
  readonly required: boolean;
  /** Optional JSON Schema `format` hint (e.g., `'email'`, `'uuid'`, `'date-time'`). */
  readonly format?: string | undefined;
  /** Optional field description from the OpenAPI specification. */
  readonly description?: string | undefined;
  /** Allowed enum literal values when specified in the OpenAPI schema. */
  readonly enumValues?: readonly (string | number)[] | undefined;
  /** Inferred Saudi PDPL Article 29 PII category when detected. */
  readonly piiCategory?: PiiCategory | undefined;
  /** Resolved local JSON Schema definition for this field. */
  readonly schema: Record<string, unknown>;
}

/** Deterministic tool contract draft extracted from an OpenAPI 3.0 or 3.1 operation. */
export interface OpenApiToolDraft {
  /** Deterministic, Zone A budget-bounded tool identifier. */
  readonly toolId: string;
  /** HTTP method of the OpenAPI operation. */
  readonly method: HttpProxyMethod;
  /** OpenAPI path template string. */
  readonly path: string;
  /** Original OpenAPI `operationId`, if present. */
  readonly operationId?: string | undefined;
  /** Concise Zone A-bounded summary (`<= 25` chars). */
  readonly summary: string;
  /** Optional full operation description. */
  readonly description?: string | undefined;
  /** Optional OpenAPI operation tags. */
  readonly tags?: readonly string[] | undefined;
  /** Whether the operation mutates state. */
  readonly mutates: boolean;
  /** Default J-TaaC Tri-Plane assignment (`'plane-2'` or `'plane-3'`). */
  readonly plane: ExecutionPlane;
  /** Default NCA ECC-2:2024 RBAC minimum role. */
  readonly minRole: Role;
  /** Reversibility classification (`'reversible'`, `'irreversible'`, or `'needs_undo_handler'`). */
  readonly reversibility: ToolReversibility;
  /** Explicit irreversibility explanation when `reversibility === 'irreversible'`. */
  readonly irreversibleReason?: string | undefined;
  /** Whether the generated mutating tool requires manual `undo()` handler completion. */
  readonly scaffolded: boolean;
  /** Extracted path parameter fields. */
  readonly pathParams: readonly OpenApiDraftField[];
  /** Extracted query parameter fields. */
  readonly queryParams: readonly OpenApiDraftField[];
  /** Extracted JSON request body fields. */
  readonly bodyFields: readonly OpenApiDraftField[];
  /** Extracted 2xx JSON response fields. */
  readonly outputFields: readonly OpenApiDraftField[];
  /** Auto-inferred UI presentation descriptor (`table` or `kv`), when response fields exist. */
  readonly outputDescriptor?: UiOutputDescriptor | undefined;
  /** Validated base server URL extracted from `options.baseUrl` or `servers[0].url`. */
  readonly baseUrl?: string | undefined;
}

/** Options controlling {@link parseOpenApiToToolDrafts} parsing, depth limits, and server host validation. */
export interface ParseOpenApiOptions {
  /** Optional namespace prefix prepended to derived tool IDs. */
  readonly namespace?: string | undefined;
  /** Explicit base URL override applied to all parsed tool drafts. */
  readonly baseUrl?: string | undefined;
  /** Restrict parsed operations to a subset of HTTP methods. */
  readonly includeMethods?: readonly HttpProxyMethod[] | undefined;
  /** Maximum OpenAPI JSON input size in bytes (default: 2 MiB). */
  readonly maxSpecBytes?: number | undefined;
  /** Maximum nested `$ref` / composition schema depth (default: `32`). */
  readonly maxDepth?: number | undefined;
  /** Maximum expanded schema node budget guarding against amplification bombs (default: `4096`). */
  readonly maxExpandedNodes?: number | undefined;
  /** Trust `x-taac-*` / `x-irreversible-reason` vendor extensions in untrusted specs (default: `false`). */
  readonly trustVendorExtensions?: boolean | undefined;
  /** Allowlist of permitted server hostnames when reading `servers[0].url`. */
  readonly allowedServerHosts?: readonly string[] | undefined;
}

interface MemoizedSchemaEntry {
  readonly schema: Record<string, unknown>;
  readonly maxSubDepth: number;
}

interface ParseContext {
  depth: number;
  expandedNodes: number;
  readonly maxDepth: number;
  readonly maxExpandedNodes: number;
  readonly refMemo: Map<string, MemoizedSchemaEntry>;
  readonly objMemo: WeakMap<object, MemoizedSchemaEntry>;
}

function isPlainRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function copySafeProperties(
  target: Record<string, unknown>,
  source: Record<string, unknown>
): void {
  for (const [k, v] of Object.entries(source)) {
    if (FORBIDDEN_PROTO_KEYS.has(k)) continue;
    target[k] = v;
  }
}

function resolveJsonPointer(root: Record<string, unknown>, ref: string): unknown {
  if (!ref.startsWith('#')) {
    throw TaacError.inputValidationFailed(
      `External or non-local OpenAPI $ref '${ref}' is forbidden (local '#/' refs only)`
    );
  }
  if (ref === '#') return root;
  if (!ref.startsWith('#/')) {
    throw TaacError.inputValidationFailed(
      `Malformed local OpenAPI $ref '${ref}': JSON Pointer must start with '#/'`
    );
  }
  const segments = ref
    .slice(2)
    .split('/')
    .map((seg) => seg.replace(/~1/g, '/').replace(/~0/g, '~'));

  let current: unknown = root;
  for (const seg of segments) {
    if (FORBIDDEN_PROTO_KEYS.has(seg)) {
      throw TaacError.inputValidationFailed(
        `Forbidden prototype key '${seg}' in OpenAPI $ref '${ref}'`
      );
    }
    if (Array.isArray(current)) {
      const idx = /^(?:0|[1-9]\d*)$/.test(seg) ? Number(seg) : -1;
      if (idx < 0 || idx >= current.length) {
        throw TaacError.inputValidationFailed(
          `Unresolvable OpenAPI $ref '${ref}': segment '${seg}' out of bounds`
        );
      }
      current = current[idx];
    } else if (isPlainRecord(current)) {
      if (!Object.hasOwn(current, seg)) {
        throw TaacError.inputValidationFailed(
          `Unresolvable OpenAPI $ref '${ref}': target does not exist`
        );
      }
      current = current[seg];
    } else {
      throw TaacError.inputValidationFailed(
        `Unresolvable OpenAPI $ref '${ref}': target does not exist`
      );
    }
  }
  return current;
}

function enterParseExpansion(ctx: ParseContext, depth: number): void {
  if (depth > ctx.maxDepth) {
    throw TaacError.inputValidationFailed(
      `OpenAPI schema exceeds maximum nesting depth of ${ctx.maxDepth}`
    );
  }
  if (++ctx.expandedNodes > ctx.maxExpandedNodes) {
    throw TaacError.inputValidationFailed(
      `OpenAPI schema exceeds maximum expansion budget of ${ctx.maxExpandedNodes} nodes`
    );
  }
}

function resolveNode(
  node: unknown,
  root: Record<string, unknown>,
  ctx: ParseContext,
  activeRefs: ReadonlySet<string> = new Set(),
  refDepth = 0
): Record<string, unknown> | undefined {
  enterParseExpansion(ctx, refDepth);
  if (!isPlainRecord(node)) return undefined;

  if (typeof node.$ref === 'string') {
    const ref = node.$ref;
    if (activeRefs.has(ref)) {
      return {
        type: 'object',
        ...(typeof node.description === 'string' ? { description: node.description } : {}),
      };
    }
    const target = resolveJsonPointer(root, ref);
    if (!isPlainRecord(target)) {
      return { type: 'object' };
    }
    const nextRefs = new Set(activeRefs);
    nextRefs.add(ref);
    const resolvedTarget = resolveNode(target, root, ctx, nextRefs, refDepth + 1) ?? target;
    const out: Record<string, unknown> = {};
    copySafeProperties(out, resolvedTarget);
    for (const [k, v] of Object.entries(node)) {
      if (k === '$ref' || FORBIDDEN_PROTO_KEYS.has(k)) continue;
      out[k] = v;
    }
    return out;
  }

  return node;
}

interface ResolvedSchemaResult {
  readonly schema: Record<string, unknown>;
  readonly maxSubDepth: number;
  readonly hitCycle: boolean;
}

function resolveSchemaFullyInternal(
  rawSchema: unknown,
  root: Record<string, unknown>,
  ctx: ParseContext,
  activeRefs: ReadonlySet<string>,
  activeNodes: ReadonlySet<object>,
  depth: number,
  refDepth: number
): ResolvedSchemaResult {
  enterParseExpansion(ctx, Math.max(depth, refDepth));

  if (!isPlainRecord(rawSchema)) {
    return { schema: { type: 'object' }, maxSubDepth: 0, hitCycle: false };
  }

  if (activeNodes.has(rawSchema)) {
    return { schema: { type: 'object' }, maxSubDepth: 0, hitCycle: true };
  }

  if (typeof rawSchema.$ref === 'string') {
    const ref = rawSchema.$ref;
    if (activeRefs.has(ref)) {
      return {
        schema: {
          type: 'object',
          ...(typeof rawSchema.description === 'string'
            ? { description: rawSchema.description }
            : {}),
        },
        maxSubDepth: 0,
        hitCycle: true,
      };
    }

    let resolvedTarget: Record<string, unknown>;
    let targetMaxSubDepth = 0;
    let targetHitCycle = false;

    const memoized = ctx.refMemo.get(ref);
    if (memoized) {
      if (depth + memoized.maxSubDepth > ctx.maxDepth) {
        throw TaacError.inputValidationFailed(
          `OpenAPI schema exceeds maximum nesting depth of ${ctx.maxDepth}`
        );
      }
      resolvedTarget = memoized.schema;
      targetMaxSubDepth = memoized.maxSubDepth;
    } else {
      const target = resolveJsonPointer(root, ref);
      if (!isPlainRecord(target)) {
        resolvedTarget = { type: 'object' };
      } else {
        const nextRefs = new Set(activeRefs);
        nextRefs.add(ref);
        const nextNodes = new Set(activeNodes);
        nextNodes.add(rawSchema);
        const targetRes = resolveSchemaFullyInternal(
          target,
          root,
          ctx,
          nextRefs,
          nextNodes,
          depth,
          refDepth + 1
        );
        resolvedTarget = targetRes.schema;
        targetMaxSubDepth = targetRes.maxSubDepth;
        targetHitCycle = targetRes.hitCycle;
        if (!targetHitCycle) {
          ctx.refMemo.set(ref, {
            schema: resolvedTarget,
            maxSubDepth: targetMaxSubDepth,
          });
        }
      }
    }

    const siblingKeys = Object.keys(rawSchema).filter(
      (k) => k !== '$ref' && !FORBIDDEN_PROTO_KEYS.has(k)
    );
    if (siblingKeys.length === 0) {
      return {
        schema: resolvedTarget,
        maxSubDepth: targetMaxSubDepth,
        hitCycle: targetHitCycle,
      };
    }

    const siblingRecord: Record<string, unknown> = {};
    for (const k of siblingKeys) {
      siblingRecord[k] = rawSchema[k];
    }
    const nextRefs = new Set(activeRefs);
    nextRefs.add(ref);
    const nextNodes = new Set(activeNodes);
    nextNodes.add(rawSchema);
    const sibRes = resolveSchemaFullyInternal(
      siblingRecord,
      root,
      ctx,
      nextRefs,
      nextNodes,
      depth,
      refDepth + 1
    );
    const merged: Record<string, unknown> = {};
    copySafeProperties(merged, resolvedTarget);
    copySafeProperties(merged, sibRes.schema);
    return {
      schema: merged,
      maxSubDepth: Math.max(targetMaxSubDepth, sibRes.maxSubDepth),
      hitCycle: targetHitCycle || sibRes.hitCycle,
    };
  }

  const objMemoized = ctx.objMemo.get(rawSchema);
  if (objMemoized) {
    if (depth + objMemoized.maxSubDepth > ctx.maxDepth) {
      throw TaacError.inputValidationFailed(
        `OpenAPI schema exceeds maximum nesting depth of ${ctx.maxDepth}`
      );
    }
    return {
      schema: objMemoized.schema,
      maxSubDepth: objMemoized.maxSubDepth,
      hitCycle: false,
    };
  }

  const nextNodes = new Set(activeNodes);
  nextNodes.add(rawSchema);

  let node: Record<string, unknown> = {};
  copySafeProperties(node, rawSchema);

  let maxSubDepth = 0;
  let hitCycle = false;

  const mergeSubResult = (sub: ResolvedSchemaResult): Record<string, unknown> => {
    if (1 + sub.maxSubDepth > maxSubDepth) {
      maxSubDepth = 1 + sub.maxSubDepth;
    }
    if (sub.hitCycle) {
      hitCycle = true;
    }
    return sub.schema;
  };

  // Handle OpenAPI 3.0 / 3.1 allOf composition
  if (Array.isArray(node.allOf) && node.allOf.length > 0) {
    const mergedProps: Record<string, unknown> = {};
    const mergedRequired = new Set<string>(
      Array.isArray(node.required)
        ? node.required.filter((r): r is string => typeof r === 'string')
        : []
    );
    const mergedMeta: Record<string, unknown> = {};
    for (const branch of node.allOf) {
      const resolvedBranch = mergeSubResult(
        resolveSchemaFullyInternal(branch, root, ctx, activeRefs, nextNodes, depth + 1, refDepth)
      );
      for (const [k, v] of Object.entries(resolvedBranch)) {
        if (k === 'properties' || k === 'required' || k === 'allOf' || FORBIDDEN_PROTO_KEYS.has(k)) {
          continue;
        }
        mergedMeta[k] = v;
      }
      if (isPlainRecord(resolvedBranch.properties)) {
        copySafeProperties(mergedProps, resolvedBranch.properties);
      }
      if (Array.isArray(resolvedBranch.required)) {
        for (const r of resolvedBranch.required) {
          if (typeof r === 'string') mergedRequired.add(r);
        }
      }
    }
    const ownProps = node.properties;
    if (isPlainRecord(ownProps)) {
      copySafeProperties(mergedProps, ownProps);
    }
    const nextNode: Record<string, unknown> = {};
    copySafeProperties(nextNode, mergedMeta);
    for (const [k, v] of Object.entries(node)) {
      if (k === 'properties' || k === 'required' || k === 'allOf' || FORBIDDEN_PROTO_KEYS.has(k)) {
        continue;
      }
      nextNode[k] = v;
    }
    if (Object.keys(mergedProps).length > 0) {
      nextNode.properties = mergedProps;
    }
    if (mergedRequired.size > 0) {
      nextNode.required = Array.from(mergedRequired);
    }
    node = nextNode;
  }

  // Handle OpenAPI 3.1 / 3.0 single non-null branch in anyOf / oneOf while validating all branches
  for (const combKey of ['anyOf', 'oneOf'] as const) {
    const branches: unknown = node[combKey];
    if (Array.isArray(branches) && branches.length > 0) {
      const resolvedBranches: Record<string, unknown>[] = branches.map((b) =>
        mergeSubResult(
          resolveSchemaFullyInternal(b, root, ctx, activeRefs, nextNodes, depth + 1, refDepth)
        )
      );
      const nonNull = resolvedBranches.filter((b) => b.type !== 'null');
      if (nonNull.length === 1) {
        const nextNode: Record<string, unknown> = {};
        copySafeProperties(nextNode, nonNull[0]!);
        for (const [k, v] of Object.entries(node)) {
          if (k === combKey || FORBIDDEN_PROTO_KEYS.has(k)) continue;
          nextNode[k] = v;
        }
        node = nextNode;
      } else {
        node = { ...node, [combKey]: resolvedBranches };
      }
    }
  }

  // Recursively traverse & validate nested child schemas
  if (isPlainRecord(node.properties)) {
    const resolvedProps: Record<string, unknown> = {};
    for (const [propKey, propVal] of Object.entries(node.properties)) {
      if (FORBIDDEN_PROTO_KEYS.has(propKey)) continue;
      resolvedProps[propKey] = mergeSubResult(
        resolveSchemaFullyInternal(propVal, root, ctx, activeRefs, nextNodes, depth + 1, refDepth)
      );
    }
    node = { ...node, properties: resolvedProps };
  }

  if (node.items !== undefined) {
    if (Array.isArray(node.items)) {
      node = {
        ...node,
        items: node.items.map((item) =>
          mergeSubResult(
            resolveSchemaFullyInternal(item, root, ctx, activeRefs, nextNodes, depth + 1, refDepth)
          )
        ),
      };
    } else if (isPlainRecord(node.items)) {
      node = {
        ...node,
        items: mergeSubResult(
          resolveSchemaFullyInternal(node.items, root, ctx, activeRefs, nextNodes, depth + 1, refDepth)
        ),
      };
    }
  }

  if (Array.isArray(node.prefixItems)) {
    node = {
      ...node,
      prefixItems: node.prefixItems.map((item) =>
        mergeSubResult(
          resolveSchemaFullyInternal(item, root, ctx, activeRefs, nextNodes, depth + 1, refDepth)
        )
      ),
    };
  }

  for (const kw of SINGLE_SUBSCHEMA_KEYWORDS) {
    if (isPlainRecord(node[kw])) {
      node = {
        ...node,
        [kw]: mergeSubResult(
          resolveSchemaFullyInternal(node[kw], root, ctx, activeRefs, nextNodes, depth + 1, refDepth)
        ),
      };
    }
  }

  for (const mapKw of SUBSCHEMA_MAP_KEYWORDS) {
    const rawMap = node[mapKw];
    if (isPlainRecord(rawMap)) {
      const resolvedMap: Record<string, unknown> = {};
      for (const [entryKey, entryVal] of Object.entries(rawMap)) {
        if (FORBIDDEN_PROTO_KEYS.has(entryKey)) continue;
        resolvedMap[entryKey] = isPlainRecord(entryVal)
          ? mergeSubResult(
              resolveSchemaFullyInternal(
                entryVal,
                root,
                ctx,
                activeRefs,
                nextNodes,
                depth + 1,
                refDepth
              )
            )
          : entryVal;
      }
      node = { ...node, [mapKw]: resolvedMap };
    }
  }

  if (!hitCycle) {
    ctx.objMemo.set(rawSchema, { schema: node, maxSubDepth });
  }

  return { schema: node, maxSubDepth, hitCycle };
}

function resolveSchemaFully(
  rawSchema: unknown,
  root: Record<string, unknown>,
  ctx: ParseContext
): Record<string, unknown> {
  return resolveSchemaFullyInternal(
    rawSchema,
    root,
    ctx,
    new Set(),
    new Set(),
    ctx.depth,
    0
  ).schema;
}

function normalizeSchemaType(
  schema: Record<string, unknown>
): 'string' | 'number' | 'integer' | 'boolean' | 'array' | 'object' {
  const rawType = Array.isArray(schema.type)
    ? schema.type.find((t) => typeof t === 'string' && t !== 'null')
    : schema.type;
  switch (rawType) {
    case 'integer':
      return 'integer';
    case 'number':
      return 'number';
    case 'boolean':
      return 'boolean';
    case 'array':
      return 'array';
    case 'object':
      return 'object';
    case 'string':
      return 'string';
    default:
      if (isPlainRecord(schema.properties)) return 'object';
      if (schema.items !== undefined) return 'array';
      return 'string';
  }
}

function toSnakeCaseLower(name: string): string {
  return name
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/[\s.-]+/g, '_')
    .toLowerCase();
}

function normalizeExplicitPiiCategory(raw: string): PiiCategory {
  const clean = toSnakeCaseLower(raw);
  if (clean === 'national_id' || clean === 'saudi_national_id') return 'saudi_national_id';
  if (clean === 'iban' || clean === 'saudi_iban') return 'saudi_iban';
  return clean as PiiCategory;
}

/**
 * Infers Saudi PDPL Article 29 PII category from field name and OpenAPI schema hints.
 */
export function inferOpenApiPiiCategory(
  fieldName: string,
  schema?: Record<string, unknown>
): PiiCategory | undefined {
  const explicitMeta =
    (isPlainRecord(schema?.['x-taac-pii']) ? schema?.['x-taac-pii'] : undefined) ??
    (isPlainRecord(schema?.['x-pii']) ? schema?.['x-pii'] : undefined);
  if (explicitMeta && typeof explicitMeta.category === 'string' && explicitMeta.category.trim()) {
    return normalizeExplicitPiiCategory(explicitMeta.category.trim());
  }

  const format = typeof schema?.format === 'string' ? schema.format.toLowerCase().trim() : '';
  const snake = toSnakeCaseLower(fieldName);

  if (
    /^(?:saudi_?)?national_?id$/.test(snake) ||
    /^(?:citizen|civil)_?id$/.test(snake) ||
    snake === 'nin' ||
    snake.includes('national_id')
  ) {
    return 'saudi_national_id';
  }
  if (/iqama/.test(snake) || /^(?:resident|residence|border)_?(?:id|number)$/.test(snake)) {
    return 'iqama';
  }
  if (/iban/.test(snake)) {
    return 'saudi_iban';
  }
  if (format === 'email' || format === 'idn-email' || /(?:^|_)(?:e_?mail)(?:_|$)/.test(snake)) {
    return 'email';
  }
  if (format === 'phone' || /(?:^|_)(?:phone|mobile|cell|msisdn|tel|telephone)(?:_|$)/.test(snake)) {
    return 'phone';
  }
  if (/(?:^|_)(?:credit_?card|card_?number|card_?no|cc_?number|cvv|cvc)(?:_|$)/.test(snake)) {
    return 'credit_card';
  }
  if (
    format === 'password' ||
    /(?:^|_)(?:password|passwd|secret|api_?key|api_?token|access_?token|refresh_?token|auth_?token|bearer_?token|private_?key|client_?secret|otp|pin)(?:_|$)/.test(
      snake
    )
  ) {
    return 'secret';
  }
  if (
    /(?:^|_)(?:address|street|street_?address|mailing_?address|billing_?address|shipping_?address|home_?address|postal_?address|national_?address)(?:_|$)/.test(
      snake
    )
  ) {
    return 'address';
  }
  if (
    /^(?:(?:full|first|last|middle|given|family|sur|customer|client|citizen|beneficiary|employee|applicant|patient|person|display|holder|owner)_?name|name)$/.test(
      snake
    )
  ) {
    return 'name';
  }
  return undefined;
}

function buildDraftField(
  name: string,
  rawSchema: unknown,
  required: boolean,
  root: Record<string, unknown>,
  ctx: ParseContext,
  descriptionOverride?: string
): OpenApiDraftField {
  const schema = resolveSchemaFully(rawSchema, root, ctx);
  const type = normalizeSchemaType(schema);
  const format = typeof schema.format === 'string' ? schema.format : undefined;
  const description =
    descriptionOverride ?? (typeof schema.description === 'string' ? schema.description : undefined);
  const enumValues = Array.isArray(schema.enum)
    ? schema.enum.filter((v): v is string | number => typeof v === 'string' || typeof v === 'number')
    : undefined;
  const piiCategory = inferOpenApiPiiCategory(name, schema);

  return {
    name,
    type,
    required,
    ...(format !== undefined ? { format } : {}),
    ...(description !== undefined ? { description } : {}),
    ...(enumValues !== undefined && enumValues.length > 0 ? { enumValues } : {}),
    ...(piiCategory !== undefined ? { piiCategory } : {}),
    schema,
  };
}

function truncateSummary(raw: string, maxLen = MAX_SUMMARY_CHARS): string {
  const cleaned = raw.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (cleaned.length <= maxLen) return cleaned;
  const slice = cleaned.slice(0, maxLen - 3).trimEnd();
  return slice.length > 0 ? `${slice}...` : cleaned.slice(0, maxLen);
}

function isIdentifierEdgeChar(code: number): boolean {
  return code === 0x2e || code === 0x5f || code === 0x2d; // . _ -
}

function trimEdgeIdentifierChars(value: string): string {
  let start = 0;
  let end = value.length;
  while (start < end && isIdentifierEdgeChar(value.charCodeAt(start))) {
    start++;
  }
  while (end > start && isIdentifierEdgeChar(value.charCodeAt(end - 1))) {
    end--;
  }
  return start === 0 && end === value.length ? value : value.slice(start, end);
}

function trimTrailingIdentifierChars(value: string): string {
  let end = value.length;
  while (end > 0 && isIdentifierEdgeChar(value.charCodeAt(end - 1))) {
    end--;
  }
  return end === value.length ? value : value.slice(0, end);
}

function sanitizeIdentifier(raw: string): string {
  const replaced = raw.trim().replace(/[^A-Za-z0-9._-]+/g, '_');
  const trimmed = trimEdgeIdentifierChars(replaced);
  const cleaned = trimmed.replace(/_{2,}/g, '_');
  return cleaned || 'op';
}

function unwrapBraceParamsLinear(input: string): string {
  const lastClose = input.lastIndexOf('}');
  if (lastClose === -1) return input;
  let out = '';
  let cursor = 0;
  while (cursor < input.length) {
    const open = input.indexOf('{', cursor);
    if (open === -1 || open >= lastClose) {
      out += input.slice(cursor);
      break;
    }
    const close = input.indexOf('}', open + 1);
    if (close === -1) {
      out += input.slice(cursor);
      break;
    }
    if (close === open + 1) {
      // Empty `{}` does not match `/\{([^}]+)\}/g`
      out += input.slice(cursor, close + 1);
      cursor = close + 1;
      continue;
    }
    out += input.slice(cursor, open) + input.slice(open + 1, close);
    cursor = close + 1;
  }
  return out;
}

function deriveToolId(
  method: HttpProxyMethod,
  path: string,
  operation: Record<string, unknown>,
  summary: string,
  mutates: boolean,
  usedIds: Set<string>,
  namespace?: string
): string {
  const rawOpId = typeof operation.operationId === 'string' ? operation.operationId.trim() : '';
  const pathSlug = unwrapBraceParamsLinear(path)
    .split('/')
    .filter(Boolean)
    .join('_');
  const baseName = rawOpId
    ? sanitizeIdentifier(rawOpId)
    : sanitizeIdentifier(`${method.toLowerCase()}_${pathSlug || 'root'}`);

  const nsPrefix = namespace && namespace.trim() ? `${sanitizeIdentifier(namespace)}.` : '';
  const overhead = (mutates ? 10 : 4) + summary.length; // "- <id>[ [mut]]: <summary>"
  const maxIdLen = Math.max(4, MAX_CATALOG_ENTRY_CHARS - overhead);

  let candidate = `${nsPrefix}${baseName}`;
  if (candidate.length > maxIdLen) {
    const sliced = candidate.slice(0, maxIdLen);
    candidate = trimTrailingIdentifierChars(sliced) || sliced;
  }

  let finalId = candidate;
  let suffix = 2;
  while (usedIds.has(finalId)) {
    const tag = `_${suffix++}`;
    const stemMax = Math.max(1, maxIdLen - tag.length);
    finalId = `${candidate.slice(0, stemMax)}${tag}`;
  }
  usedIds.add(finalId);
  return finalId;
}

function humanizeFieldLabel(name: string): string {
  return name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[._-]+/g, ' ')
    .trim()
    .split(/\s+/)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}

function toOutputColumn(field: OpenApiDraftField): UiOutputColumn {
  const isMono =
    field.type === 'integer' ||
    field.type === 'number' ||
    field.piiCategory === 'saudi_national_id' ||
    field.piiCategory === 'iqama' ||
    field.piiCategory === 'saudi_iban' ||
    field.format === 'uuid' ||
    field.format === 'date' ||
    field.format === 'date-time' ||
    /(?:^|_)(?:id|code|ref|hash|date|at)$/i.test(field.name);

  return {
    key: field.name,
    label: humanizeFieldLabel(field.name),
    ...(field.piiCategory !== undefined
      ? { isPii: true, piiCategory: field.piiCategory }
      : {}),
    ...(isMono ? { mono: true } : {}),
  };
}

function extractObjectFieldsFromSchema(
  schema: Record<string, unknown>,
  root: Record<string, unknown>,
  ctx: ParseContext
): OpenApiDraftField[] {
  if (!isPlainRecord(schema.properties)) return [];
  const reqSet = new Set<string>(
    Array.isArray(schema.required) ? schema.required.filter((r): r is string => typeof r === 'string') : []
  );
  const fields: OpenApiDraftField[] = [];
  for (const [propName, propSchema] of Object.entries(schema.properties)) {
    if (FORBIDDEN_PROTO_KEYS.has(propName)) continue;
    fields.push(buildDraftField(propName, propSchema, reqSet.has(propName), root, ctx));
  }
  return fields;
}

function extractOutputContract(
  operation: Record<string, unknown>,
  title: string,
  root: Record<string, unknown>,
  ctx: ParseContext
): { outputFields: OpenApiDraftField[]; outputDescriptor?: UiOutputDescriptor | undefined } {
  const responses = isPlainRecord(operation.responses) ? operation.responses : undefined;
  if (!responses) return { outputFields: [] };

  const preferredCodes = ['200', '201', '202', '203', '206'];
  let chosenRawResp: unknown;
  for (const code of preferredCodes) {
    if (responses[code] !== undefined) {
      chosenRawResp = responses[code];
      break;
    }
  }
  if (!chosenRawResp) {
    const twoXxKey = Object.keys(responses)
      .sort()
      .find((k) => /^2\d\d$/.test(k));
    chosenRawResp = twoXxKey ? responses[twoXxKey] : responses.default;
  }
  if (!chosenRawResp) return { outputFields: [] };

  const resolvedResp = resolveNode(chosenRawResp, root, ctx);
  if (!resolvedResp || !isPlainRecord(resolvedResp.content)) return { outputFields: [] };

  const jsonMedia =
    (isPlainRecord(resolvedResp.content['application/json'])
      ? resolvedResp.content['application/json']
      : undefined) ??
    Object.entries(resolvedResp.content).find(([mt]) => mt.toLowerCase().includes('json'))?.[1];

  if (!isPlainRecord(jsonMedia) || jsonMedia.schema === undefined) {
    return { outputFields: [] };
  }

  const resolvedSchema = resolveSchemaFully(jsonMedia.schema, root, ctx);
  const rootType = normalizeSchemaType(resolvedSchema);

  if (rootType === 'array' && resolvedSchema.items !== undefined) {
    const itemSchema = resolveSchemaFully(resolvedSchema.items, root, ctx);
    const itemFields = extractObjectFieldsFromSchema(itemSchema, root, ctx);
    return {
      outputFields: itemFields,
      ...(itemFields.length > 0
        ? {
            outputDescriptor: {
              kind: 'table',
              title,
              columns: itemFields.map(toOutputColumn),
            },
          }
        : {}),
    };
  }

  const topFields = extractObjectFieldsFromSchema(resolvedSchema, root, ctx);
  if (topFields.length === 0) {
    return { outputFields: [] };
  }

  const listKeys = ['items', 'data', 'results', 'records', 'rows', 'entries', 'list'];
  const listField =
    topFields.find(
      (f) =>
        listKeys.includes(f.name) &&
        f.type === 'array' &&
        f.schema.items !== undefined
    ) ??
    topFields.find(
      (f) =>
        f.type === 'array' &&
        f.schema.items !== undefined &&
        normalizeSchemaType(resolveSchemaFully(f.schema.items, root, ctx)) === 'object'
    );

  if (listField && listField.schema.items !== undefined) {
    const itemSchema = resolveSchemaFully(listField.schema.items, root, ctx);
    const itemFields = extractObjectFieldsFromSchema(itemSchema, root, ctx);
    if (itemFields.length > 0) {
      return {
        outputFields: itemFields,
        outputDescriptor: {
          kind: 'table',
          title,
          itemsPath: listField.name,
          columns: itemFields.map(toOutputColumn),
        },
      };
    }
  }

  return {
    outputFields: topFields,
    outputDescriptor: {
      kind: 'kv',
      title,
      columns: topFields.map(toOutputColumn),
    },
  };
}

function validateOpenApiServerUrl(
  rawServerUrl: string,
  allowedServerHosts?: readonly string[]
): string | undefined {
  if (CONTROL_CHAR_RE.test(rawServerUrl)) {
    throw TaacError.inputValidationFailed(
      'Unsafe OpenAPI server URL: control characters are forbidden'
    );
  }
  const trimmed = rawServerUrl.trim();
  if (!trimmed) return undefined;

  if (
    trimmed.includes('\\') ||
    trimmed.includes('{') ||
    trimmed.includes('}')
  ) {
    throw TaacError.inputValidationFailed(
      `Unsafe OpenAPI server URL '${trimmed}': templates, backslashes, and control characters are forbidden`
    );
  }

  if (trimmed.startsWith('//')) {
    throw TaacError.inputValidationFailed(
      `Protocol-relative OpenAPI server URL '${trimmed}' is forbidden`
    );
  }

  if (trimmed.startsWith('/')) {
    if (trimmed.includes('?') || trimmed.includes('#') || /(?:^|\/)\.\.?(?:\/|$)/.test(trimmed)) {
      throw TaacError.inputValidationFailed(
        `Unsafe relative OpenAPI server URL '${trimmed}'`
      );
    }
    return undefined;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw TaacError.inputValidationFailed(`Malformed OpenAPI server URL '${trimmed}'`);
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw TaacError.inputValidationFailed(
      `Unsupported OpenAPI server URL scheme '${parsed.protocol}': only http: and https: are allowed`
    );
  }

  if (parsed.username !== '' || parsed.password !== '') {
    throw TaacError.inputValidationFailed(
      'Embedded credentials are forbidden in OpenAPI server URL'
    );
  }

  if (isAlwaysBlockedSsrfHost(parsed.hostname)) {
    throw TaacError.inputValidationFailed(
      `OpenAPI server URL targets forbidden metadata, unspecified, link-local, or reserved host '${parsed.hostname}'`
    );
  }

  if (allowedServerHosts !== undefined && !isHostAllowlisted(parsed, allowedServerHosts)) {
    throw TaacError.inputValidationFailed(
      `OpenAPI server host '${parsed.hostname}' is not in allowedServerHosts`
    );
  }

  return trimmed;
}

function pickUniqueFieldName(
  baseCandidate: string,
  usedNames: Set<string>,
  reservedOriginals: Set<string>
): string {
  if (!usedNames.has(baseCandidate) && !reservedOriginals.has(baseCandidate)) {
    usedNames.add(baseCandidate);
    return baseCandidate;
  }
  let idx = 2;
  while (true) {
    const next = `${baseCandidate}_${idx++}`;
    if (!usedNames.has(next) && !reservedOriginals.has(next)) {
      usedNames.add(next);
      return next;
    }
  }
}

/**
 * Parses an OpenAPI 3.0 or 3.1 specification (JSON string or parsed object) into
 * deterministic `OpenApiToolDraft` descriptors ready for `defineHttpProxyTool()`.
 */
export function parseOpenApiToToolDrafts(
  specOrJson: string | Record<string, unknown>,
  options: ParseOpenApiOptions = {}
): OpenApiToolDraft[] {
  const maxSpecBytes =
    typeof options.maxSpecBytes === 'number' &&
    Number.isFinite(options.maxSpecBytes) &&
    options.maxSpecBytes > 0
      ? options.maxSpecBytes
      : DEFAULT_MAX_OPENAPI_SPEC_BYTES;

  let rootRaw: unknown = specOrJson;
  if (typeof specOrJson === 'string') {
    if (
      specOrJson.length > maxSpecBytes ||
      new TextEncoder().encode(specOrJson).byteLength > maxSpecBytes
    ) {
      throw TaacError.inputValidationFailed(
        `OpenAPI specification exceeds maximum allowed size of ${maxSpecBytes} bytes`
      );
    }
    try {
      rootRaw = JSON.parse(specOrJson);
    } catch (err) {
      throw TaacError.inputValidationFailed('Invalid JSON in OpenAPI specification', err);
    }
  }

  if (!isPlainRecord(rootRaw)) {
    throw TaacError.inputValidationFailed('OpenAPI specification must be a JSON object');
  }
  const root = rootRaw;

  if (typeof root.swagger === 'string') {
    throw TaacError.inputValidationFailed(
      'Swagger 2.0 is not supported; provide OpenAPI 3.0.x or 3.1.x'
    );
  }

  const openapiVer = typeof root.openapi === 'string' ? root.openapi.trim() : '';
  if (openapiVer && !/^3\.(0|1)\b/.test(openapiVer)) {
    throw TaacError.inputValidationFailed(
      `Unsupported OpenAPI version '${openapiVer}': expected OpenAPI 3.0.x or 3.1.x`
    );
  }
  if (!openapiVer && !isPlainRecord(root.paths)) {
    throw TaacError.inputValidationFailed(
      'Invalid OpenAPI specification: missing openapi version or paths object'
    );
  }

  const maxDepth =
    typeof options.maxDepth === 'number' &&
    Number.isFinite(options.maxDepth) &&
    options.maxDepth >= 0
      ? options.maxDepth
      : DEFAULT_MAX_OPENAPI_DEPTH;
  const maxExpandedNodes =
    typeof options.maxExpandedNodes === 'number' &&
    Number.isFinite(options.maxExpandedNodes) &&
    options.maxExpandedNodes > 0
      ? options.maxExpandedNodes
      : DEFAULT_MAX_OPENAPI_EXPANDED_NODES;

  const ctx: ParseContext = {
    depth: 0,
    expandedNodes: 0,
    maxDepth,
    maxExpandedNodes,
    refMemo: new Map(),
    objMemo: new WeakMap(),
  };

  const pathsObj = isPlainRecord(root.paths) ? root.paths : {};
  const sortedPaths = Object.keys(pathsObj).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  const rawServerUrl =
    Array.isArray(root.servers) &&
    isPlainRecord(root.servers[0]) &&
    typeof root.servers[0].url === 'string'
      ? root.servers[0].url
      : undefined;

  const serverUrl =
    options.baseUrl !== undefined
      ? options.baseUrl
      : rawServerUrl !== undefined
        ? validateOpenApiServerUrl(rawServerUrl, options.allowedServerHosts)
        : undefined;

  const trustExt = options.trustVendorExtensions === true;

  const methodFilter = options.includeMethods
    ? new Set(options.includeMethods.map((m) => m.toUpperCase() as HttpProxyMethod))
    : undefined;

  const usedIds = new Set<string>();
  const drafts: OpenApiToolDraft[] = [];

  for (const pathKey of sortedPaths) {
    if (FORBIDDEN_PROTO_KEYS.has(pathKey)) continue;
    const rawPathItem = pathsObj[pathKey];
    const pathItem = resolveNode(rawPathItem, root, ctx);
    if (!pathItem) continue;

    const pathLevelParams = Array.isArray(pathItem.parameters) ? pathItem.parameters : [];

    for (const method of METHOD_ORDER) {
      if (methodFilter && !methodFilter.has(method)) continue;
      const lowerMethod = method.toLowerCase();
      const rawOperation = pathItem[lowerMethod];
      const operation = resolveNode(rawOperation, root, ctx);
      if (!operation) continue;

      const mutates =
        trustExt && typeof operation['x-taac-mutates'] === 'boolean'
          ? operation['x-taac-mutates']
          : method !== 'GET' && method !== 'HEAD';

      const rawSummary =
        (typeof operation.summary === 'string' && operation.summary.trim()) ||
        (typeof operation.description === 'string' && operation.description.trim()) ||
        `${method} ${pathKey}`;
      const summary = truncateSummary(rawSummary, MAX_SUMMARY_CHARS);
      const toolId = deriveToolId(
        method,
        pathKey,
        operation,
        summary,
        mutates,
        usedIds,
        options.namespace
      );

      const rawMinRole = trustExt ? operation['x-taac-min-role'] : undefined;
      const minRole: Role =
        rawMinRole === 'admin' ||
        rawMinRole === 'team' ||
        rawMinRole === 'user' ||
        rawMinRole === 'auditor'
          ? rawMinRole
          : mutates
            ? method === 'DELETE'
              ? 'admin'
              : 'team'
            : 'user';

      const rawPlane = trustExt ? operation['x-taac-plane'] : undefined;
      const plane: ExecutionPlane =
        rawPlane === 'plane-2' || rawPlane === 'plane-3'
          ? rawPlane
          : minRole === 'user' || minRole === 'auditor'
            ? 'plane-3'
            : 'plane-2';

      const rawIrrevReason = trustExt
        ? (operation['x-irreversible-reason'] ?? operation['x-taac-irreversible-reason'])
        : undefined;
      const explicitIrrevReason =
        typeof rawIrrevReason === 'string' && rawIrrevReason.trim().length > 0
          ? rawIrrevReason.trim()
          : undefined;

      let reversibility: ToolReversibility;
      let irreversibleReason: string | undefined;
      if (!mutates) {
        reversibility = 'reversible';
      } else if (explicitIrrevReason) {
        reversibility = 'irreversible';
        irreversibleReason = explicitIrrevReason;
      } else if (method === 'DELETE') {
        reversibility = 'irreversible';
        irreversibleReason = 'HTTP DELETE resource removal cannot be reversed automatically';
      } else {
        reversibility = 'needs_undo_handler';
      }

      const scaffolded = mutates && reversibility === 'needs_undo_handler';

      // Merge path-level and operation-level parameters (operation overrides path-level)
      const mergedParamMap = new Map<string, Record<string, unknown>>();
      const opParams = Array.isArray(operation.parameters) ? operation.parameters : [];
      for (const rawParam of [...pathLevelParams, ...opParams]) {
        const resolvedParam = resolveNode(rawParam, root, ctx);
        if (!resolvedParam) continue;
        const pName = typeof resolvedParam.name === 'string' ? resolvedParam.name : '';
        const pIn = typeof resolvedParam.in === 'string' ? resolvedParam.in : '';
        if (!pName || !pIn || FORBIDDEN_PROTO_KEYS.has(pName)) continue;
        mergedParamMap.set(`${pIn}:${pName}`, resolvedParam);
      }

      const pathParams: OpenApiDraftField[] = [];
      const rawQueryParams: OpenApiDraftField[] = [];
      for (const param of mergedParamMap.values()) {
        const pName = String(param.name);
        if (FORBIDDEN_PROTO_KEYS.has(pName)) continue;
        const pIn = String(param.in);
        const pReq = pIn === 'path' ? true : param.required === true;
        const pDesc = typeof param.description === 'string' ? param.description : undefined;
        const pSchema = param.schema ?? { type: 'string' };
        if (pIn === 'path') {
          pathParams.push(buildDraftField(pName, pSchema, pReq, root, ctx, pDesc));
        } else if (pIn === 'query') {
          rawQueryParams.push(buildDraftField(pName, pSchema, pReq, root, ctx, pDesc));
        }
      }

      // Extract requestBody properties
      let rawBodyFields: OpenApiDraftField[] = [];
      if (operation.requestBody !== undefined) {
        const resolvedReqBody = resolveNode(operation.requestBody, root, ctx);
        if (resolvedReqBody && isPlainRecord(resolvedReqBody.content)) {
          const mediaObj =
            (isPlainRecord(resolvedReqBody.content['application/json'])
              ? resolvedRespMedia(resolvedReqBody.content['application/json'])
              : undefined) ??
            Object.entries(resolvedReqBody.content).find(([mt]) =>
              mt.toLowerCase().includes('json')
            )?.[1];
          if (isPlainRecord(mediaObj) && mediaObj.schema !== undefined) {
            const bodySchema = resolveSchemaFully(mediaObj.schema, root, ctx);
            rawBodyFields = extractObjectFieldsFromSchema(bodySchema, root, ctx);
          }
        }
      }

      const usedFieldNames = new Set<string>(pathParams.map((f) => f.name));
      const allQueryNames = new Set<string>(rawQueryParams.map((f) => f.name));
      const queryParams: OpenApiDraftField[] = rawQueryParams.map((field) => {
        if (!usedFieldNames.has(field.name)) {
          usedFieldNames.add(field.name);
          return field;
        }
        const unique = pickUniqueFieldName(`query_${field.name}`, usedFieldNames, allQueryNames);
        return { ...field, name: unique, originalName: field.name };
      });
      const allBodyNames = new Set<string>(rawBodyFields.map((f) => f.name));
      const bodyFields: OpenApiDraftField[] = rawBodyFields.map((field) => {
        if (!usedFieldNames.has(field.name)) {
          usedFieldNames.add(field.name);
          return field;
        }
        const unique = pickUniqueFieldName(`body_${field.name}`, usedFieldNames, allBodyNames);
        return { ...field, name: unique, originalName: field.name };
      });

      const { outputFields, outputDescriptor } = extractOutputContract(operation, summary, root, ctx);

      const tags = Array.isArray(operation.tags)
        ? operation.tags.filter((t): t is string => typeof t === 'string' && t.trim().length > 0)
        : undefined;

      drafts.push({
        toolId,
        method,
        path: pathKey,
        ...(typeof operation.operationId === 'string' ? { operationId: operation.operationId } : {}),
        summary,
        ...(typeof operation.description === 'string' ? { description: operation.description } : {}),
        ...(tags && tags.length > 0 ? { tags } : {}),
        mutates,
        plane,
        minRole,
        reversibility,
        ...(irreversibleReason !== undefined ? { irreversibleReason } : {}),
        scaffolded,
        pathParams,
        queryParams,
        bodyFields,
        outputFields,
        ...(outputDescriptor !== undefined ? { outputDescriptor } : {}),
        ...(serverUrl !== undefined ? { baseUrl: serverUrl } : {}),
      });
    }
  }

  return drafts;
}

function resolvedRespMedia(v: unknown): Record<string, unknown> | undefined {
  return isPlainRecord(v) ? v : undefined;
}
