// SPDX-License-Identifier: Apache-2.0
/**
 * @j-tech-sa/taac — Shared Wire-Surface Claim, Receipt Scrubbing & Undo Authorization Helpers
 *
 * Isomorphic, zero-dependency helpers shared across @j-tech-sa/taac-http, @j-tech-sa/taac-mcp,
 * and @j-tech-sa/taac-j-agent. 100% browser-bundler-safe (0 node:* imports).
 */

import { TaacError } from '../errors.ts';
import type { DryRunReceipt, RecipientSurface, Role, ToolDefinition } from '../types.ts';
import { checkRbac } from './rbac.ts';
import {
  projectOutboundForRecipient,
  scrubForLedger,
  scrubFreeTextPii,
  type PiiSessionVault,
} from './pdpl.ts';
import { toToolJsonSchema } from '../engine/schema.ts';
import {
  TRANSACTION_GROUP_TOOL_ID,
  isTransactionGroupUndoPayload,
} from '../engine/transaction.ts';
import { captureMonotonicStart, observeBlockedExecution } from '../engine/telemetry.ts';
import type { ExtendedToolContext, Runtime } from '../engine/execution.ts';

/** Canonical set of recognized 4-tier RBAC roles. */
export const VALID_ROLES: ReadonlySet<Role> = new Set<Role>([
  'admin',
  'team',
  'user',
  'auditor',
]);
/** Canonical set of valid outbound privacy recipient surfaces. */
export const VALID_RECIPIENTS: ReadonlySet<RecipientSurface> = new Set<RecipientSurface>([
  'ai',
  'human',
  'mcp',
  'uds',
]);
/** Identity claim field names inspected and stripped across adapter envelopes. */
export const CLAIM_KEYS = ['callerRole', 'tenantId', 'callerId', 'recipient'] as const;
/** Explicit confirmation attestation keys checked across adapter invocations. */
export const ATTESTATION_KEYS = [
  'stepUpConfirmed',
  'irreversibleConfirmed',
  'attestedIrreversible',
] as const;
/** Reserved identity and credential claim keys stripped from untrusted tool inputs. */
export const STRIPPED_CLAIM_KEYS = [...CLAIM_KEYS, ...ATTESTATION_KEYS, 'callerCredentials'] as const;
/** Full set of adapter transport envelope keys stripped before passing tool inputs. */
export const ENVELOPE_KEYS = [
  ...CLAIM_KEYS,
  ...ATTESTATION_KEYS,
  'callerCredentials',
  'dryRunApprovalToken',
  'idempotencyKey',
  'sessionId',
  'stateHash',
] as const;

/** Union of identity claim key names in `CLAIM_KEYS`. */
export type ClaimKey = (typeof CLAIM_KEYS)[number];
/** Union of attestation claim key names in `ATTESTATION_KEYS`. */
export type AttestationKey = (typeof ATTESTATION_KEYS)[number];

const EMPTY_KEYS: ReadonlySet<string> = new Set();

interface CsprngLike {
  randomUUID?: () => string;
  getRandomValues?: (arr: Uint8Array) => Uint8Array;
}
type BuiltinProcess = {
  getBuiltinModule?: (id: string) => { webcrypto?: CsprngLike } | undefined;
};

function isPlainRecord(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/** Generates a CSPRNG UUID or prefixed 128-bit hex identifier, failing closed if CSPRNG is absent. */
export function generateCsprngId(prefix = 'idemp'): string {
  const g = globalThis as unknown as { crypto?: CsprngLike; process?: BuiltinProcess };
  const wc: CsprngLike | undefined =
    g.crypto ?? g.process?.getBuiltinModule?.('node:crypto')?.webcrypto;
  if (typeof wc?.randomUUID === 'function') return wc.randomUUID();
  if (typeof wc?.getRandomValues === 'function') {
    const bytes = new Uint8Array(16);
    wc.getRandomValues(bytes);
    let hex = '';
    for (const b of bytes) hex += b.toString(16).padStart(2, '0');
    return `${prefix}-${hex}`;
  }
  throw TaacError.rbacDenied('Cryptographically secure PRNG is unavailable');
}

function collectDeclaredObjectKeys(
  schema: unknown,
  keys: Set<string>,
  seen: WeakSet<object>
): boolean {
  if (!schema || typeof schema !== 'object') {
    return false;
  }
  if (seen.has(schema)) {
    return true;
  }
  seen.add(schema);

  const s = schema as any;
  const def = s._zod?.def ?? s.def ?? s._def;
  const type = def?.type ?? s.type;
  const typeName = def?.typeName;

  const shape =
    typeof s.shape === 'function'
      ? s.shape()
      : (s.shape ?? (typeof def?.shape === 'function' ? def.shape() : def?.shape));
  if (shape && typeof shape === 'object') {
    for (const key of Object.keys(shape)) {
      keys.add(key);
    }
    return true;
  }

  // Legacy ZodEffects
  if (
    typeName === 'ZodEffects' ||
    (type === undefined && def?.schema && typeof def.schema === 'object')
  ) {
    return collectDeclaredObjectKeys(def.schema, keys, seen);
  }

  // Zod v4 pipe (.pipe(), .transform(), and z.preprocess())
  if (type === 'pipe') {
    const inSchema = def?.in ?? s.in;
    const outSchema = def?.out ?? s.out;
    const inDef = inSchema?._zod?.def ?? inSchema?.def ?? inSchema?._def;
    const inType = inDef?.type ?? inSchema?.type;
    const hasCatchall = Boolean(inDef?.catchall);

    const beforeCount = keys.size;
    let handledIn = false;
    if (inSchema && inType !== 'transform' && inType !== 'any' && inType !== 'unknown') {
      handledIn = collectDeclaredObjectKeys(inSchema, keys, seen);
    }
    const addedFromIn = keys.size > beforeCount;
    if (outSchema && (!handledIn || !addedFromIn || hasCatchall)) {
      const handledOut = collectDeclaredObjectKeys(outSchema, keys, seen);
      return handledIn || handledOut;
    }
    return handledIn;
  }

  // Single-child wrappers
  if (
    type === 'optional' ||
    type === 'exactOptional' ||
    type === 'nullable' ||
    type === 'readonly' ||
    type === 'default' ||
    type === 'prefault' ||
    type === 'catch' ||
    type === 'nonoptional' ||
    type === 'promise'
  ) {
    let inner: unknown;
    if (typeof s.unwrap === 'function') {
      try {
        inner = s.unwrap();
      } catch {
        inner = undefined;
      }
    }
    inner ??= def?.innerType ?? def?.schema;
    return collectDeclaredObjectKeys(inner, keys, seen);
  }

  // Lazy
  if (type === 'lazy') {
    const inner =
      typeof def?.getter === 'function'
        ? def.getter()
        : typeof s.unwrap === 'function'
          ? s.unwrap()
          : undefined;
    return collectDeclaredObjectKeys(inner, keys, seen);
  }

  // Intersection
  if (type === 'intersection') {
    const leftHandled = collectDeclaredObjectKeys(def?.left ?? s.left, keys, seen);
    const rightHandled = collectDeclaredObjectKeys(def?.right ?? s.right, keys, seen);
    return leftHandled || rightHandled;
  }

  // Union / DiscriminatedUnion
  if (
    type === 'union' ||
    type === 'discriminatedUnion' ||
    Array.isArray(def?.options ?? s.options)
  ) {
    const opts = def?.options ?? s.options;
    let anyHandled = false;
    if (Array.isArray(opts)) {
      for (const opt of opts) {
        if (collectDeclaredObjectKeys(opt, keys, seen)) {
          anyHandled = true;
        }
      }
    }
    return anyHandled;
  }

  return false;
}

/** Returns the set of top-level input property names explicitly declared by a `ToolDefinition`. */
export function getDeclaredInputKeys(tool?: ToolDefinition): ReadonlySet<string> {
  if (!tool) return EMPTY_KEYS;
  const inputSchema = (tool as { inputSchema?: unknown }).inputSchema ?? tool.input;
  const collected = new Set<string>();
  const handledZod = collectDeclaredObjectKeys(inputSchema, collected, new WeakSet());
  if (handledZod && collected.size > 0) {
    return collected;
  }
  const params = toToolJsonSchema(tool).function?.parameters as
    | {
        properties?: Record<string, unknown>;
        anyOf?: unknown[];
        oneOf?: unknown[];
        allOf?: unknown[];
      }
    | undefined;
  if (params?.properties && typeof params.properties === 'object') {
    for (const k of Object.keys(params.properties)) {
      collected.add(k);
    }
  }
  for (const branchKey of ['anyOf', 'oneOf', 'allOf'] as const) {
    const branches = params?.[branchKey];
    if (Array.isArray(branches)) {
      for (const b of branches) {
        if (
          b &&
          typeof b === 'object' &&
          'properties' in b &&
          b.properties &&
          typeof b.properties === 'object'
        ) {
          for (const k of Object.keys(b.properties as Record<string, unknown>)) {
            collected.add(k);
          }
        }
      }
    }
  }
  return collected.size > 0 ? collected : EMPTY_KEYS;
}

/** Removes undeclared identity, attestation, and envelope keys from untrusted tool input objects. */
export function stripUnverifiedClaimKeys(
  rawInput: unknown,
  tool?: ToolDefinition,
  stripEnvelope = false
): unknown {
  if (!isPlainRecord(rawInput)) return rawInput;
  const declared = getDeclaredInputKeys(tool);
  const keysToStrip = stripEnvelope ? ENVELOPE_KEYS : STRIPPED_CLAIM_KEYS;
  let copy: Record<string, unknown> | undefined;
  for (const k of keysToStrip) {
    if (!declared.has(k) && k in rawInput) {
      copy ??= { ...rawInput };
      delete copy[k];
    }
  }
  return copy ?? rawInput;
}

/** Parses an array of string claim values, failing closed on empty or conflicting entries. */
export function parseSingleClaim(
  rawClaims: unknown[],
  label: string,
  lower = false,
  sourceLabel = 'request'
): string | undefined {
  if (rawClaims.length === 0) return undefined;
  let agreed: string | undefined;
  for (const raw of rawClaims) {
    if (typeof raw !== 'string' || raw.trim().length === 0) {
      throw TaacError.rbacDenied(`Invalid ${label} claim: must be a non-empty string`);
    }
    const val = lower ? raw.trim().toLowerCase() : raw.trim();
    if (agreed !== undefined && agreed !== val) {
      throw TaacError.rbacDenied(`Conflicting untrusted ${label} claims in ${sourceLabel}`);
    }
    agreed = val;
  }
  return agreed;
}

/** Enforces that an untrusted string claim matches the authoritative context unless dev mode is enabled. */
export function enforceClaim(
  claimed: string | undefined,
  auth: string | undefined,
  allowDev: boolean,
  label: string
): void {
  if (claimed === undefined) return;
  if (auth !== undefined) {
    if (claimed !== auth) {
      throw TaacError.rbacDenied(
        `Untrusted ${label} claim conflicts with authoritative contextFactory`
      );
    }
  } else if (!allowDev) {
    throw TaacError.rbacDenied(
      `Unverified ${label} claim denied: configure contextFactory or allowUnverifiedClaimsForDev`
    );
  }
}

/** Parses an array of boolean or `'true'`/`'false'` claim values, rejecting conflicting entries. */
export function parseBooleanClaim(
  rawClaims: unknown[],
  label: string,
  sourceLabel = 'request'
): boolean | undefined {
  if (rawClaims.length === 0) return undefined;
  let agreed: boolean | undefined;
  for (const raw of rawClaims) {
    let val: boolean;
    if (typeof raw === 'boolean') {
      val = raw;
    } else if (
      typeof raw === 'string' &&
      (raw.trim().toLowerCase() === 'true' || raw.trim().toLowerCase() === 'false')
    ) {
      val = raw.trim().toLowerCase() === 'true';
    } else {
      throw TaacError.rbacDenied(`Invalid ${label} claim: must be a boolean`);
    }
    if (agreed !== undefined && agreed !== val) {
      throw TaacError.rbacDenied(`Conflicting untrusted ${label} claims in ${sourceLabel}`);
    }
    agreed = val;
  }
  return agreed;
}

/** Enforces that an untrusted boolean claim matches the authoritative context unless dev mode is enabled. */
export function enforceBooleanClaim(
  claimed: boolean | undefined,
  auth: boolean | undefined,
  allowDev: boolean,
  label: string
): void {
  if (claimed === undefined) return;
  if (auth !== undefined) {
    if (claimed !== auth) {
      throw TaacError.rbacDenied(
        `Untrusted ${label} claim conflicts with authoritative contextFactory`
      );
    }
  } else if (!allowDev) {
    throw TaacError.rbacDenied(
      `Unverified ${label} claim denied: configure contextFactory or allowUnverifiedClaimsForDev`
    );
  }
}

/** Scrubs `summary` and `diff` fields on a `DryRunReceipt` for Saudi PDPL recipient projection. */
export function scrubDryRunReceipt<TRecipient extends RecipientSurface = RecipientSurface>(
  receipt: DryRunReceipt,
  vault: PiiSessionVault,
  recipient: TRecipient,
  tool?: ToolDefinition,
  tenantId?: string
): DryRunReceipt {
  const inSchema = (tool as { inputSchema?: unknown } | undefined)?.inputSchema ?? tool?.input;
  const outSchema = (tool as { outputSchema?: unknown } | undefined)?.outputSchema ?? tool?.output;
  const scrub = (val: unknown): unknown => {
    const s1 = scrubForLedger(val, vault, inSchema as never, tenantId);
    const s2 = scrubForLedger(s1, vault, outSchema as never, tenantId);
    return recipient === 'human'
      ? projectOutboundForRecipient(s2, vault, recipient, undefined, tenantId)
      : projectOutboundForRecipient(s2, vault, recipient, outSchema as never, tenantId);
  };

  let nextDiff = receipt.diff;
  if (isPlainRecord(receipt.diff)) {
    const rawDiff = receipt.diff;
    const scrubbedBefore = 'before' in rawDiff ? scrub(rawDiff.before) : undefined;
    const scrubbedAfter = 'after' in rawDiff ? scrub(rawDiff.after) : undefined;
    const baseDiff = scrub(rawDiff);
    const cleanedDiff: Record<string, unknown> = isPlainRecord(baseDiff) ? { ...baseDiff } : {};
    if ('before' in rawDiff) cleanedDiff.before = scrubbedBefore;
    if ('after' in rawDiff) cleanedDiff.after = scrubbedAfter;
    nextDiff = cleanedDiff as DryRunReceipt['diff'];
  } else if (receipt.diff !== null && receipt.diff !== undefined) {
    nextDiff = scrub(receipt.diff) as DryRunReceipt['diff'];
  }

  const scrubbedBlastRadius =
    receipt.blastRadius !== undefined
      ? {
          ...receipt.blastRadius,
          ...(typeof receipt.blastRadius.summary === 'string'
            ? {
                summary: scrubFreeTextPii(
                  scrub(receipt.blastRadius.summary) as string,
                  vault,
                  recipient,
                  tenantId
                ),
              }
            : {}),
        }
      : undefined;

  return {
    ...receipt,
    ...(typeof receipt.summary === 'string' ? { summary: scrub(receipt.summary) as string } : {}),
    ...(scrubbedBlastRadius !== undefined ? { blastRadius: scrubbedBlastRadius } : {}),
    ...(nextDiff !== undefined ? { diff: nextDiff } : {}),
  };
}

/** Pre-authorizes adapter undo requests by verifying non-auditor role, tenant isolation, and tool RBAC. */
export async function authorizeAdapterUndo(
  runtime: Runtime<any>,
  undoToken: string,
  context: ExtendedToolContext
): Promise<void> {
  const isObserving = Boolean(runtime?.telemetry || runtime?.onExecutionEvent);
  const startMonotonicMs = isObserving ? captureMonotonicStart() : undefined;
  const record = undoToken ? await runtime.undoLedger?.getUndoRecord(undoToken) : null;
  const isGroup = Boolean(
    record &&
      (record.toolId === TRANSACTION_GROUP_TOOL_ID || isTransactionGroupUndoPayload(record.undoData))
  );
  const phase = isGroup ? 'undo.group' : 'undo';
  const toolId = isGroup ? TRANSACTION_GROUP_TOOL_ID : (record?.toolId ?? 'unknown');
  const emitDenied = (error: unknown): never => {
    observeBlockedExecution(runtime, {
      phase,
      toolId,
      context,
      error,
      undoStatus: record?.status ?? null,
      ...(startMonotonicMs !== undefined ? { startMonotonicMs } : {}),
    });
    throw error;
  };

  if (context.callerRole === 'auditor') {
    emitDenied(
      TaacError.forbidden('Auditors are strictly read-only and cannot invoke undo mutations')
    );
  }
  if (typeof context.tenantId !== 'string' || context.tenantId.length === 0) {
    emitDenied(
      TaacError.forbidden('Cross-tenant undo forbidden: caller tenantId must be a non-empty string')
    );
  }
  if (record) {
    if (record.tenantId !== context.tenantId) {
      emitDenied(
        TaacError.forbidden(
          `Cross-tenant undo forbidden: context tenant '${context.tenantId}' does not match record tenant '${record.tenantId}'`
        )
      );
    }
    if (isTransactionGroupUndoPayload(record.undoData)) {
      for (const step of record.undoData.steps) {
        const childTool = runtime.registry?.getTool(step.toolId);
        if (childTool) {
          try {
            checkRbac(context.callerRole, childTool);
          } catch (err) {
            emitDenied(err);
          }
        }
      }
      return;
    }
    const targetTool = runtime.registry?.getTool(record.toolId);
    if (targetTool) {
      try {
        checkRbac(context.callerRole, targetTool);
      } catch (err) {
        emitDenied(err);
      }
    }
  }
}
