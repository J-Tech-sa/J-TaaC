// SPDX-License-Identifier: Apache-2.0
/**
 * Saudi PDPL Article 29 PII Vault & Policy Scrubber
 *
 * Enforces Saudi Personal Data Protection Law (PDPL Art. 29) sovereign constraints:
 * - 0.0 B citizen PII ever leaks into external AI model context or prompts.
 * - Outbound: Replaces raw PII with session-scoped deterministic handles (pii_ref:<hmac_id>)
 *   for AI/MCP/UDS callers, and formatted masked strings for Human UI view surfaces.
 * - Inbound: Detokenizes pii_ref handles back to authentic raw values in RAM before Zod validation.
 *
 * 100% browser-bundler-safe. Zero node:* imports.
 */

import { z } from 'zod';
import type { RecipientSurface } from '../types.ts';
import { TaacError, TAAC_ERROR_CODES } from '../errors.ts';
import { generateCsprngBytes } from '../crypto/web.ts';
import { resolveLocalJsonPointer } from '../engine/schema.ts';

const FORBIDDEN_PROTO_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/** Symbol key storing Saudi PDPL Article 29 metadata (`PiiOptions`) on schema nodes. */
export const PII_METADATA_SYMBOL = Symbol.for('@j-tech-sa/taac.pii');

/** Saudi PDPL Article 29 and cyber security personally identifiable information category identifiers. */
export type PiiCategory =
  | 'national_id'
  | 'saudi_national_id'
  | 'iqama'
  | 'zatca_tin'
  | 'iban'
  | 'saudi_iban'
  | 'phone'
  | 'email'
  | 'name'
  | 'address'
  | 'credit_card'
  | 'ipv4_public'
  | 'mac_address'
  | 'aws_access_key'
  | 'jwt_bearer'
  | 'custom'
  | 'secret'
  | (string & {});

/** Outbound redaction strategy applied to a `pii()`-annotated field (`mask`, `tokenize`, or `omit`). */
export type PiiRedaction = 'mask' | 'tokenize' | 'omit';

/** Configuration options attached to a schema node by `pii()`. */
export interface PiiOptions {
  category: PiiCategory;
  redaction?: PiiRedaction | undefined;
  maskFormat?: string | undefined;
  [key: string]: unknown;
}

/** Cyclic path prefix/segment descriptor extracted from recursive schemas during PII traversal. */
export interface PiiPathCycle {
  readonly prefix: readonly string[];
  readonly segment: readonly string[];
}

/** Extracted PII field path rule associating a dot/wildcard path with its `PiiOptions`. */
export interface PiiFieldRule {
  path: string[];
  pathStr: string;
  options: PiiOptions;
  cycles?: readonly PiiPathCycle[] | undefined;
}

/**
 * Attaches Saudi PDPL Article 29 metadata to a Zod or Standard Schema v1 schema.
 * Supports both Symbol-based property attachment and Zod v4 .meta({ pii: ... }).
 */
export function pii<T extends object = z.ZodTypeAny>(schema: T, options?: PiiOptions): T {
  const opts: PiiOptions = options ?? { category: 'custom', redaction: 'mask' };

  let target: any = schema;
  if (typeof (schema as any).meta === 'function') {
    target = (schema as any).meta({ pii: opts });
  }

  Object.defineProperty(target, PII_METADATA_SYMBOL, {
    value: opts,
    writable: false,
    enumerable: false,
    configurable: true,
  });

  return target as T;
}

/* ========================================================================= */
/* Pure JS SHA-256 and HMAC-SHA256 (100% browser-safe, 0 node:* imports)     */
/* ========================================================================= */

const K256 = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

function sha256Pure(bytes: Uint8Array): Uint8Array {
  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const len = bytes.length;
  const bitLenHi = Math.floor(len / 0x20000000);
  const bitLenLo = (len << 3) >>> 0;

  const padLen = ((len + 8) & ~63) + 64;
  const padded = new Uint8Array(padLen);
  padded.set(bytes);
  padded[len] = 0x80;

  const view = new DataView(padded.buffer);
  view.setUint32(padLen - 8, bitLenHi, false);
  view.setUint32(padLen - 4, bitLenLo, false);

  const W = new Uint32Array(64);

  for (let offset = 0; offset < padLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      W[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const w15 = W[i - 15]!;
      const s0 = ((w15 >>> 7) | (w15 << 25)) ^ ((w15 >>> 18) | (w15 << 14)) ^ (w15 >>> 3);
      const w2 = W[i - 2]!;
      const s1 = ((w2 >>> 17) | (w2 << 15)) ^ ((w2 >>> 19) | (w2 << 13)) ^ (w2 >>> 10);
      W[i] = (W[i - 16]! + s0 + W[i - 7]! + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + K256[i]! + W[i]!) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  outView.setUint32(0, h0, false);
  outView.setUint32(4, h1, false);
  outView.setUint32(8, h2, false);
  outView.setUint32(12, h3, false);
  outView.setUint32(16, h4, false);
  outView.setUint32(20, h5, false);
  outView.setUint32(24, h6, false);
  outView.setUint32(28, h7, false);
  return out;
}

function hmacSha256Pure(keyBytes: Uint8Array, msgBytes: Uint8Array): Uint8Array {
  let key = keyBytes;
  if (key.length > 64) {
    key = sha256Pure(key);
  }
  const paddedKey = new Uint8Array(64);
  paddedKey.set(key);

  const oKeyPad = new Uint8Array(64);
  const iKeyPad = new Uint8Array(64);
  for (let i = 0; i < 64; i++) {
    oKeyPad[i] = paddedKey[i]! ^ 0x5c;
    iKeyPad[i] = paddedKey[i]! ^ 0x36;
  }

  const innerMsg = new Uint8Array(64 + msgBytes.length);
  innerMsg.set(iKeyPad, 0);
  innerMsg.set(msgBytes, 64);
  const innerHash = sha256Pure(innerMsg);

  const outerMsg = new Uint8Array(64 + 32);
  outerMsg.set(oKeyPad, 0);
  outerMsg.set(innerHash, 64);
  return sha256Pure(outerMsg);
}

/* ========================================================================= */
/* PiiSessionVault Implementation (Bounded LRU + TTL, CSPRNG Secret)         */
/* ========================================================================= */

/** Default maximum live PII entries retained in `PiiSessionVault` (`10_000`). */
export const DEFAULT_PII_VAULT_MAX_ENTRIES = 10_000;
/** Default handle time-to-live in `PiiSessionVault` (`3_600_000` ms = 1 hour). */
export const DEFAULT_PII_VAULT_TTL_MS = 3_600_000;

/** Persisted entry shape stored by `PiiVaultStorePort` backends. */
export interface PiiVaultStoreEntry {
  rawValue: string;
  category: string;
  tenantId?: string | undefined;
  expiresAtMs?: number | undefined;
}

/**
 * Optional async backing store port (e.g., encrypted SQLite, Redis, or enterprise KMS)
 * allowing multi-worker horizontal scale-out and cross-restart `pii_ref:<16hex>` survival.
 */
export interface PiiVaultStorePort {
  get(handle: string): Promise<PiiVaultStoreEntry | null | undefined>;
  set(handle: string, entry: PiiVaultStoreEntry): Promise<void>;
  delete?(handle: string): Promise<void>;
  clear?(): Promise<void>;
}

/**
 * Creates a deterministic in-memory `PiiVaultStorePort` for testing and goldenTests.
 */
export function createInMemoryPiiVaultStore(): PiiVaultStorePort & {
  readonly entries: Map<string, PiiVaultStoreEntry>;
} {
  const entries = new Map<string, PiiVaultStoreEntry>();
  return {
    entries,
    async get(handle: string): Promise<PiiVaultStoreEntry | undefined> {
      const found = entries.get(handle);
      return found ? { ...found } : undefined;
    },
    async set(handle: string, entry: PiiVaultStoreEntry): Promise<void> {
      entries.set(handle, { ...entry });
    },
    async delete(handle: string): Promise<void> {
      entries.delete(handle);
    },
    async clear(): Promise<void> {
      entries.clear();
    },
  };
}

/** Configuration options for `PiiSessionVault` (secret, LRU capacity, TTL, clock, and external store). */
export interface PiiSessionVaultOptions {
  /** Session HMAC secret (32-byte CSPRNG generated if omitted) */
  sessionSecret?: string | Uint8Array | undefined;
  /** Alias for sessionSecret for caller compatibility */
  secret?: string | Uint8Array | undefined;
  /** Maximum live PII handles retained before LRU eviction (default: 10_000) */
  maxEntries?: number | undefined;
  /** Handle time-to-live in milliseconds (default: 3_600_000 = 1 hour) */
  ttlMs?: number | undefined;
  /** Injectable clock returning current epoch milliseconds (default: () => Date.now()) */
  nowMs?: (() => number) | undefined;
  /** Optional external store port for multi-worker / cross-restart session token persistence */
  store?: PiiVaultStorePort | undefined;
  /** Opt-in scrubbing of cyber network indicators (`ipv4_public`, `mac_address`) in `scrubFreeTextPii` (default: `false`) */
  includeCyberIndicators?: boolean | undefined;
}

interface VaultEntry {
  handle: string;
  rawValue: string;
  category: string;
  tenantId?: string | undefined;
  cacheKey: string;
  rawLookupKey: string;
  expiresAtMs: number;
}

function buildVaultCacheKey(category: string, value: string, tenantId?: string): string {
  return tenantId !== undefined ? `${tenantId}\0${category}:${value}` : `${category}:${value}`;
}

function buildVaultRawLookupKey(value: string, tenantId?: string): string {
  return tenantId !== undefined ? `${tenantId}\0${value}` : value;
}

function isTenantAuthorizedForEntry(
  entryTenantId: string | undefined,
  callerTenantId: string | undefined
): boolean {
  if (entryTenantId === undefined) return true;
  return callerTenantId !== undefined && entryTenantId === callerTenantId;
}

function isVaultOptionsObject(
  val: unknown
): val is PiiSessionVaultOptions {
  return (
    typeof val === 'object' &&
    val !== null &&
    !(val instanceof Uint8Array) &&
    !ArrayBuffer.isView(val)
  );
}

/** Bounded, tenant-partitioned, HMAC-backed Saudi PDPL PII tokenization vault. */
export class PiiSessionVault {
  public readonly maxEntries: number;
  public readonly ttlMs: number;
  public readonly includeCyberIndicators: boolean;
  private readonly sessionSecret: Uint8Array;
  private readonly nowMs: () => number;
  private readonly store: PiiVaultStorePort | undefined;
  private readonly pendingWrites = new Set<Promise<unknown>>();
  private readonly pendingWriteErrors: unknown[] = [];
  private readonly pinnedHandles = new Map<string, number>();
  private readonly pinsByOwner = new Map<string, Set<string>>();
  // Insertion-ordered Map: head is Least-Recently-Used (LRU), tail is Most-Recently-Used (MRU)
  private readonly entries = new Map<string, VaultEntry>();
  private readonly cacheKeyToHandle = new Map<string, string>();
  private readonly rawValueToHandle = new Map<string, string>();

  constructor(
    secretOrOptions?: string | Uint8Array | PiiSessionVaultOptions,
    options?: PiiSessionVaultOptions
  ) {
    let resolvedOptions: PiiSessionVaultOptions | undefined = options;
    let rawSecret: string | Uint8Array | undefined;

    if (isVaultOptionsObject(secretOrOptions)) {
      resolvedOptions = secretOrOptions;
      rawSecret = secretOrOptions.sessionSecret ?? secretOrOptions.secret;
    } else {
      rawSecret = secretOrOptions;
    }

    if (rawSecret !== undefined) {
      if (
        (typeof rawSecret === 'string' && rawSecret.length === 0) ||
        (rawSecret instanceof Uint8Array && rawSecret.byteLength === 0)
      ) {
        throw TaacError.cryptoInvalidKey('PiiSessionVault sessionSecret must not be empty');
      }
      this.sessionSecret =
        typeof rawSecret === 'string'
          ? new TextEncoder().encode(rawSecret)
          : new Uint8Array(rawSecret);
    } else {
      this.sessionSecret = generateCsprngBytes(32);
    }

    const maxEntries = resolvedOptions?.maxEntries ?? DEFAULT_PII_VAULT_MAX_ENTRIES;
    if (!Number.isInteger(maxEntries) || maxEntries <= 0) {
      throw TaacError.inputValidationFailed(
        `PiiSessionVault maxEntries must be a positive integer, received: ${String(maxEntries)}`
      );
    }

    const ttlMs = resolvedOptions?.ttlMs ?? DEFAULT_PII_VAULT_TTL_MS;
    if (typeof ttlMs !== 'number' || !Number.isFinite(ttlMs) || ttlMs <= 0) {
      throw TaacError.inputValidationFailed(
        `PiiSessionVault ttlMs must be a positive finite number, received: ${String(ttlMs)}`
      );
    }

    this.maxEntries = maxEntries;
    this.ttlMs = ttlMs;
    this.includeCyberIndicators = resolvedOptions?.includeCyberIndicators === true;
    this.nowMs = resolvedOptions?.nowMs ?? (() => Date.now());
    this.store = resolvedOptions?.store;
  }

  /**
   * Returns true if an external `PiiVaultStorePort` is attached to this vault.
   */
  get hasStore(): boolean {
    return this.store !== undefined;
  }

  private trackStoreWrite(op: Promise<unknown>): void {
    const tracked = op
      .then(
        () => undefined,
        (err: unknown) => {
          this.pendingWriteErrors.push(err);
        }
      )
      .finally(() => {
        this.pendingWrites.delete(tracked);
      });
    this.pendingWrites.add(tracked);
  }

  /**
   * Awaits all in-flight asynchronous `PiiVaultStorePort` write/delete operations
   * and rethrows the first retained background write failure, if any.
   */
  async flush(): Promise<void> {
    if (this.pendingWrites.size > 0) {
      await Promise.all(Array.from(this.pendingWrites));
    }
    if (this.pendingWriteErrors.length > 0) {
      const firstErr = this.pendingWriteErrors[0];
      this.pendingWriteErrors.length = 0;
      throw firstErr;
    }
  }

  /**
   * Pins handles in RAM so bounded LRU eviction skips them while an active
   * multi-step transaction or execution is still in progress.
   */
  pinHandles(handles: Iterable<string>, pinId: string): void {
    let owned = this.pinsByOwner.get(pinId);
    if (!owned) {
      owned = new Set<string>();
      this.pinsByOwner.set(pinId, owned);
    }
    for (const handle of handles) {
      if (typeof handle !== 'string' || !handle) continue;
      if (!owned.has(handle)) {
        owned.add(handle);
        this.pinnedHandles.set(handle, (this.pinnedHandles.get(handle) ?? 0) + 1);
      }
    }
  }

  /**
   * Releases all handle pins associated with `pinId`.
   */
  unpin(pinId: string): void {
    const owned = this.pinsByOwner.get(pinId);
    if (!owned) return;
    this.pinsByOwner.delete(pinId);
    for (const handle of owned) {
      const next = (this.pinnedHandles.get(handle) ?? 0) - 1;
      if (next <= 0) {
        this.pinnedHandles.delete(handle);
      } else {
        this.pinnedHandles.set(handle, next);
      }
    }
  }

  private evictFromRam(entry: VaultEntry): void {
    this.entries.delete(entry.handle);
    if (this.cacheKeyToHandle.get(entry.cacheKey) === entry.handle) {
      this.cacheKeyToHandle.delete(entry.cacheKey);
    }
    if (this.rawValueToHandle.get(entry.rawLookupKey) === entry.handle) {
      this.rawValueToHandle.delete(entry.rawLookupKey);
    }
    if (this.rawValueToHandle.get(entry.rawValue) === entry.handle) {
      this.rawValueToHandle.delete(entry.rawValue);
    }
  }

  private ensureRamCapacity(now: number, incomingHandle?: string): void {
    if (incomingHandle !== undefined && this.entries.has(incomingHandle)) {
      return;
    }
    if (this.entries.size >= this.maxEntries) {
      for (const candidate of this.entries.values()) {
        if (!this.pinnedHandles.has(candidate.handle) && now >= candidate.expiresAtMs) {
          this.evictFromRam(candidate);
        }
        if (this.entries.size < this.maxEntries) {
          break;
        }
      }
    }
    while (this.entries.size >= this.maxEntries) {
      let evictCandidate: VaultEntry | undefined;
      for (const [handle, candidate] of this.entries.entries()) {
        if (!this.pinnedHandles.has(handle)) {
          evictCandidate = candidate;
          break;
        }
      }
      if (!evictCandidate) {
        break;
      }
      this.evictFromRam(evictCandidate);
    }
  }

  private hydrateEntryInRam(
    handle: string,
    storeEntry: PiiVaultStoreEntry,
    now: number
  ): VaultEntry | undefined {
    const expiresAtMs = storeEntry.expiresAtMs ?? now + this.ttlMs;
    if (now >= expiresAtMs) {
      const stale = this.entries.get(handle);
      if (stale) {
        this.evictFromRam(stale);
      }
      return undefined;
    }
    this.ensureRamCapacity(now, handle);

    const cacheKey = buildVaultCacheKey(
      storeEntry.category,
      storeEntry.rawValue,
      storeEntry.tenantId
    );
    const rawLookupKey = buildVaultRawLookupKey(storeEntry.rawValue, storeEntry.tenantId);
    const entry: VaultEntry = {
      handle,
      rawValue: storeEntry.rawValue,
      category: storeEntry.category,
      ...(storeEntry.tenantId !== undefined ? { tenantId: storeEntry.tenantId } : {}),
      cacheKey,
      rawLookupKey,
      expiresAtMs,
    };
    this.entries.set(handle, entry);
    this.cacheKeyToHandle.set(cacheKey, handle);
    if (storeEntry.rawValue.length >= 4) {
      this.rawValueToHandle.set(rawLookupKey, handle);
    }
    return entry;
  }

  /**
   * Resolves a `pii_ref:<hmac_id>` handle from RAM or falls back to the configured `PiiVaultStorePort`.
   */
  async detokenizeAsync(handle: string, tenantId?: string): Promise<string | undefined> {
    const ramEntry = this.getLiveEntry(handle, true);
    if (ramEntry !== undefined) {
      if (!isTenantAuthorizedForEntry(ramEntry.tenantId, tenantId)) {
        return undefined;
      }
      return ramEntry.rawValue;
    }
    if (!this.store) {
      return undefined;
    }
    const stored = await this.store.get(handle);
    if (!stored) return undefined;
    if (!isTenantAuthorizedForEntry(stored.tenantId, tenantId)) {
      return undefined;
    }
    const entry = this.hydrateEntryInRam(handle, stored, this.nowMs());
    if (!entry) return undefined;
    return entry.rawValue;
  }

  /**
   * Scans an inbound or undo payload for `pii_ref:<16hex>` handles not yet cached in RAM
   * and hydrates authorized entries from `PiiVaultStorePort` before synchronous validation/detokenization runs.
   */
  async hydrateTokensFromValue(payload: unknown, tenantId?: string): Promise<void> {
    if (!this.store || payload === null || payload === undefined) {
      return;
    }
    const missingHandles = new Set<string>();
    const visited = new WeakSet<object>();
    const collect = (val: unknown): void => {
      if (typeof val === 'string') {
        if (val.includes('pii_ref:')) {
          const handleScanRe = createPiiHandleGlobalRegex();
          let m: RegExpExecArray | null;
          while ((m = handleScanRe.exec(val)) !== null) {
            const h = m[0];
            if (!this.has(h, tenantId)) {
              missingHandles.add(h);
            }
          }
        }
        return;
      }
      if (!val || typeof val !== 'object') {
        return;
      }
      if (visited.has(val)) {
        return;
      }
      visited.add(val);
      if (Array.isArray(val)) {
        for (const item of val) collect(item);
        return;
      }
      for (const v of Object.values(val as Record<string, unknown>)) {
        collect(v);
      }
    };
    collect(payload);
    if (missingHandles.size === 0) return;
    const now = this.nowMs();
    await Promise.all(
      Array.from(missingHandles).map(async (handle) => {
        const stored = await this.store!.get(handle);
        if (stored && isTenantAuthorizedForEntry(stored.tenantId, tenantId)) {
          this.hydrateEntryInRam(handle, stored, now);
        }
      })
    );
  }

  private getLiveEntry(handle: string, refreshLru: boolean): VaultEntry | undefined {
    const entry = this.entries.get(handle);
    if (!entry) {
      return undefined;
    }

    const now = this.nowMs();
    if (now >= entry.expiresAtMs) {
      this.evictFromRam(entry);
      return undefined;
    }

    if (refreshLru) {
      this.entries.delete(handle);
      this.entries.set(handle, entry);
    }

    return entry;
  }

  /**
   * Generates a deterministic session-scoped handle for the given PII value.
   * Refreshes LRU recency and TTL on repeat tokenization of an active handle.
   * Partitions cache keys and HMAC derivation by `tenantId` when provided.
   * Returns format: `pii_ref:<hmac_id>`
   */
  tokenize(value: string, category: string, tenantId?: string): string {
    const now = this.nowMs();
    const cacheKey = buildVaultCacheKey(category, value, tenantId);
    const rawLookupKey = buildVaultRawLookupKey(value, tenantId);
    const existingHandle = this.cacheKeyToHandle.get(cacheKey);

    if (existingHandle !== undefined) {
      const existingEntry = this.entries.get(existingHandle);
      if (existingEntry && now < existingEntry.expiresAtMs) {
        existingEntry.expiresAtMs = now + this.ttlMs;
        this.entries.delete(existingHandle);
        this.entries.set(existingHandle, existingEntry);
        if (value.length >= 4) {
          this.rawValueToHandle.set(existingEntry.rawLookupKey, existingHandle);
        }
        if (this.store) {
          this.trackStoreWrite(
            this.store.set(existingHandle, {
              rawValue: existingEntry.rawValue,
              category: existingEntry.category,
              ...(existingEntry.tenantId !== undefined ? { tenantId: existingEntry.tenantId } : {}),
              expiresAtMs: existingEntry.expiresAtMs,
            })
          );
        }
        return existingHandle;
      }
      if (existingEntry) {
        this.evictFromRam(existingEntry);
      } else {
        this.cacheKeyToHandle.delete(cacheKey);
      }
    }

    const valBytes = new TextEncoder().encode(cacheKey);
    const hmacBytes = hmacSha256Pure(this.sessionSecret, valBytes);

    let hex = '';
    for (let i = 0; i < 8; i++) {
      hex += hmacBytes[i]!.toString(16).padStart(2, '0');
    }

    const handle = `pii_ref:${hex}`;
    const colliding = this.entries.get(handle);
    if (colliding) {
      this.evictFromRam(colliding);
    }

    this.ensureRamCapacity(now, handle);

    const entry: VaultEntry = {
      handle,
      rawValue: value,
      category,
      ...(tenantId !== undefined ? { tenantId } : {}),
      cacheKey,
      rawLookupKey,
      expiresAtMs: now + this.ttlMs,
    };

    this.entries.set(handle, entry);
    this.cacheKeyToHandle.set(cacheKey, handle);
    if (value.length >= 4) {
      this.rawValueToHandle.set(rawLookupKey, handle);
    }
    if (this.store) {
      this.trackStoreWrite(
        this.store.set(handle, {
          rawValue: entry.rawValue,
          category: entry.category,
          ...(entry.tenantId !== undefined ? { tenantId: entry.tenantId } : {}),
          expiresAtMs: entry.expiresAtMs,
        })
      );
    }

    return handle;
  }

  /**
   * Resolves a `pii_ref:<hmac_id>` handle back to the raw value and refreshes LRU recency.
   * Returns undefined if handle is unknown, evicted, expired, or belongs to a different tenant.
   */
  detokenize(
    handle: string,
    tenantIdOrOptions?: string | { strict?: boolean | undefined; tenantId?: string | undefined }
  ): string | undefined {
    const tenantId =
      typeof tenantIdOrOptions === 'string'
        ? tenantIdOrOptions
        : tenantIdOrOptions?.tenantId;
    const strict =
      typeof tenantIdOrOptions === 'object' && tenantIdOrOptions !== null
        ? Boolean(tenantIdOrOptions.strict)
        : false;
    const entry = this.getLiveEntry(handle, true);
    if (!entry || !isTenantAuthorizedForEntry(entry.tenantId, tenantId)) {
      if (strict) {
        throw new TaacError(
          TAAC_ERROR_CODES.ERR_UNKNOWN_PII_REF,
          `Unknown or expired PII reference handle: ${handle}`,
          400
        );
      }
      return undefined;
    }
    return entry.rawValue;
  }

  /**
   * Resolves a `pii_ref:<hmac_id>` handle to its raw value and category, refreshing LRU recency.
   */
  detokenizeWithCategory(
    handle: string,
    tenantId?: string
  ): { rawValue: string; category: string; tenantId?: string | undefined } | undefined {
    const entry = this.getLiveEntry(handle, true);
    if (!entry || !isTenantAuthorizedForEntry(entry.tenantId, tenantId)) {
      return undefined;
    }
    return {
      rawValue: entry.rawValue,
      category: entry.category,
      ...(entry.tenantId !== undefined ? { tenantId: entry.tenantId } : {}),
    };
  }

  /**
   * Returns whether any raw PII values (>= 4 chars) are indexed in this vault (optionally scoped by tenantId).
   */
  hasKnownRawValues(tenantId?: string): boolean {
    if (this.rawValueToHandle.size === 0) return false;
    for (const entry of this.entries.values()) {
      if (entry.rawValue.length >= 4 && isTenantAuthorizedForEntry(entry.tenantId, tenantId)) {
        return true;
      }
    }
    return false;
  }

  /**
   * Scrubs any raw PII values already registered in this vault from an unannotated string.
   */
  scrubKnownRawString(
    text: string,
    recipient: 'ai' | 'human' | 'mcp' | 'uds',
    tenantId?: string
  ): string {
    if (
      text.length < 4 ||
      this.rawValueToHandle.size === 0 ||
      /^pii_ref:[a-f0-9]{16}$/.test(text)
    ) {
      return text;
    }

    const scopedExactHandle =
      tenantId !== undefined
        ? this.rawValueToHandle.get(buildVaultRawLookupKey(text, tenantId))
        : undefined;
    const exactHandle = scopedExactHandle ?? this.rawValueToHandle.get(text);
    if (exactHandle !== undefined) {
      const entry = this.getLiveEntry(exactHandle, true);
      if (entry && isTenantAuthorizedForEntry(entry.tenantId, tenantId)) {
        return recipient === 'human'
          ? this.mask(entry.rawValue, entry.category)
          : entry.handle;
      }
    }

    let candidates: Array<{ rawVal: string; replacement: string }> | null = null;
    const seenRawVals = new Set<string>();
    for (const entry of this.entries.values()) {
      if (entry.rawValue.length < 4) continue;
      if (!isTenantAuthorizedForEntry(entry.tenantId, tenantId)) {
        continue;
      }
      if (seenRawVals.has(entry.rawValue)) continue;
      if (text.includes(entry.rawValue)) {
        const live = this.getLiveEntry(entry.handle, true);
        if (live) {
          seenRawVals.add(live.rawValue);
          if (candidates === null) {
            candidates = [];
          }
          candidates.push({
            rawVal: live.rawValue,
            replacement:
              recipient === 'human'
                ? this.mask(live.rawValue, live.category)
                : live.handle,
          });
        }
      }
    }

    if (candidates === null) {
      return text;
    }

    if (candidates.length === 1 && !text.includes('pii_ref:')) {
      const only = candidates[0]!;
      return text.replaceAll(only.rawVal, only.replacement);
    }

    // Match longest raw PII values first so short substrings never shadow longer values.
    if (candidates.length > 1) {
      candidates.sort(
        (a, b) => b.rawVal.length - a.rawVal.length || (a.rawVal < b.rawVal ? -1 : a.rawVal > b.rawVal ? 1 : 0)
      );
    }

    let out = '';
    let lastCopy = 0;
    let i = 0;
    const len = text.length;
    const refSticky = /pii_ref:[a-f0-9]{16}/y;

    while (i < len) {
      // Preserve existing pii_ref:<hex> handles untouched during raw-value scanning
      if (text.charCodeAt(i) === 112 /* 'p' */ && text.startsWith('pii_ref:', i)) {
        refSticky.lastIndex = i;
        const refMatch = refSticky.exec(text);
        if (refMatch) {
          i += refMatch[0].length;
          continue;
        }
      }

      let matched = false;
      for (let c = 0; c < candidates.length; c++) {
        const cand = candidates[c]!;
        if (text.startsWith(cand.rawVal, i)) {
          if (i > lastCopy) {
            out += text.slice(lastCopy, i);
          }
          out += cand.replacement;
          i += cand.rawVal.length;
          lastCopy = i;
          matched = true;
          break;
        }
      }

      if (!matched) {
        i += 1;
      }
    }

    if (lastCopy === 0) {
      return text;
    }
    if (lastCopy < len) {
      out += text.slice(lastCopy);
    }
    return out;
  }

  /**
   * Deterministic category-shaped masked fallback when projecting a historical/evicted handle for human UI.
   */
  fallbackCategoryMask(category: string): string {
    const cat = (category || '').toLowerCase();
    switch (cat) {
      case 'saudi_national_id':
      case 'national_id':
        return '1******000';
      case 'iqama':
        return '2******000';
      case 'zatca_tin':
        return '3***********000';
      case 'saudi_iban':
      case 'iban':
        return 'SA******************0000';
      case 'phone':
        return '+966-5****-0000';
      case 'email':
        return '*@***';
      case 'credit_card':
        return '************0000';
      case 'ipv4_public':
        return '***.***.***.***';
      case 'mac_address':
        return '**:**:**:**:**:**';
      case 'aws_access_key':
        return 'AKIA************0000';
      case 'jwt_bearer':
        return 'eyJ***.***.***0000';
      default:
        return '********';
    }
  }

  /**
   * Returns whether a live, non-expired handle is registered in this vault.
   */
  has(handle: string, tenantId?: string): boolean {
    const entry = this.getLiveEntry(handle, false);
    if (!entry) return false;
    return isTenantAuthorizedForEntry(entry.tenantId, tenantId);
  }

  /**
   * Number of live (non-expired) tokens in this session vault.
   */
  get size(): number {
    const now = this.nowMs();
    for (const entry of this.entries.values()) {
      if (now >= entry.expiresAtMs) {
        this.evictFromRam(entry);
      }
    }
    return this.entries.size;
  }

  /**
   * Clears all session tokens from memory.
   */
  clear(): void {
    this.entries.clear();
    this.cacheKeyToHandle.clear();
    this.rawValueToHandle.clear();
    this.pinnedHandles.clear();
    this.pinsByOwner.clear();
    if (this.store?.clear) {
      this.trackStoreWrite(this.store.clear());
    }
  }

  /**
   * Formats a raw PII string into a privacy-safe masked representation for human UI display.
   * Examples:
   * - national_id: 1******890
   * - email: i***@domain.com
   * - iban: SA******************1234
   * - phone: +966-5****-1234
   */
  mask(value: string, category: string): string {
    if (!value || typeof value !== 'string') {
      return '********';
    }

    const cat = category.toLowerCase();

    // 1. National ID & Resident ID (Saudi National ID 10 digits starting with 1, Iqama with 2)
    if (cat === 'national_id' || cat === 'saudi_national_id' || cat === 'iqama') {
      if (value.length === 10) {
        return `${value[0]}******${value.slice(-3)}`;
      }
      if (value.length > 4) {
        return `${value[0]}${'*'.repeat(value.length - 4)}${value.slice(-3)}`;
      }
      return '*'.repeat(value.length);
    }

    // 2. Email Address
    if (cat === 'email') {
      const atIndex = value.indexOf('@');
      if (atIndex > 0) {
        const local = value.slice(0, atIndex);
        const domain = value.slice(atIndex + 1);
        return `${local[0]}***@${domain}`;
      }
      return value.length > 1 ? `${value[0]}***` : '***';
    }

    // 3. IBAN (Saudi IBAN 24 characters starting with SA)
    if (cat === 'iban' || cat === 'saudi_iban') {
      const prefix = value.slice(0, 2).toUpperCase();
      if (value.length === 24) {
        // SA + 18 asterisks + last 4 digits
        return `${prefix}${'*'.repeat(18)}${value.slice(-4)}`;
      }
      if (value.length > 6) {
        return `${prefix}${'*'.repeat(value.length - 6)}${value.slice(-4)}`;
      }
      return `${prefix}${'*'.repeat(Math.max(0, value.length - 2))}`;
    }

    // 4. Phone Number (Saudi mobile +966-5... or 05...)
    if (cat === 'phone') {
      // e.g. +966-50123-1234 or +966-501231234 or +966501231234
      if (/^\+?966[- ]?5/i.test(value)) {
        return `+966-5****-${value.slice(-4)}`;
      }
      // e.g. 0501231234
      if (/^05/.test(value) && value.length >= 7) {
        return `05****-${value.slice(-4)}`;
      }
      // Generic international / local phone
      if (value.length >= 8) {
        return `${value.slice(0, 3)}****${value.slice(-4)}`;
      }
      return '****';
    }

    // 5. Full Name
    if (cat === 'name') {
      const parts = value.trim().split(/\s+/);
      if (parts.length > 1) {
        return parts.map((p) => (p.length > 0 ? `${p[0]}***` : '***')).join(' ');
      }
      return value.length > 0 ? `${value[0]}***` : '***';
    }

    // 6. ZATCA Tax Identification Number (15 digits starting and ending with 3)
    if (cat === 'zatca_tin') {
      if (/^[3*]?\*{4,}\d{3}$/.test(value)) {
        return value;
      }
      const compact = toAsciiDigits(value).replace(/[\s-]+/g, '');
      if (compact.length === 0) {
        return '********';
      }
      if (compact.length === 15) {
        return `${compact[0]}***********${compact.slice(-3)}`;
      }
      if (compact.length > 4) {
        return `${compact[0]}${'*'.repeat(compact.length - 4)}${compact.slice(-3)}`;
      }
      return '*'.repeat(compact.length);
    }

    // 7. Credit Card
    if (cat === 'credit_card') {
      if (/^\*{4,}\d{4}$/.test(value)) {
        return value;
      }
      const digits = toAsciiDigits(value).replace(/\D/g, '');
      if (digits.length >= 8) {
        return `${'*'.repeat(digits.length - 4)}${digits.slice(-4)}`;
      }
      return '****';
    }

    // 8. Public IPv4 Address
    if (cat === 'ipv4_public') {
      const parts = value.trim().split('.');
      if (parts.length === 4) {
        if (parts[1] === '***' && parts[2] === '***') {
          return value.trim();
        }
        return `${parts[0]}.***.***.${parts[3]}`;
      }
      return '***.***.***.***';
    }

    // 9. IEEE 802 MAC Address
    if (cat === 'mac_address') {
      const trimmed = value.trim();
      const sep = trimmed.includes('-') ? '-' : ':';
      const pairs = trimmed.split(/[:-]/);
      if (pairs.length === 6) {
        if (pairs[1] === '**' && pairs[2] === '**' && pairs[3] === '**' && pairs[4] === '**') {
          return trimmed;
        }
        return `${pairs[0]}${sep}**${sep}**${sep}**${sep}**${sep}${pairs[5]}`;
      }
      return '**:**:**:**:**:**';
    }

    // 10. AWS Access Key ID
    if (cat === 'aws_access_key') {
      const trimmed = value.trim();
      if (/^[A-Z0-9]{4}\*{4,}[A-Z0-9]{4}$/.test(trimmed)) {
        return trimmed;
      }
      if (trimmed.length >= 12) {
        return `${trimmed.slice(0, 4)}${'*'.repeat(trimmed.length - 8)}${trimmed.slice(-4)}`;
      }
      if (trimmed.length > 4) {
        return `${trimmed.slice(0, 4)}${'*'.repeat(trimmed.length - 4)}`;
      }
      return '********';
    }

    // 11. JWT Bearer Token
    if (cat === 'jwt_bearer') {
      const trimmed = value.trim();
      if (/^eyJ\*\*\*\.\*\*\*\.\*\*\*/.test(trimmed)) {
        return trimmed;
      }
      if (trimmed.includes('.') && trimmed.length >= 16) {
        return `eyJ***.***.***${trimmed.slice(-4)}`;
      }
      return 'eyJ***.***.***';
    }

    // 12. Address
    if (cat === 'address') {
      if (value === '***' || (value.length === 6 && value.endsWith('***'))) {
        return value;
      }
      if (value.length > 6) {
        return `${value.slice(0, 3)}***`;
      }
      return '***';
    }

    // 13. Default fallback for custom or secret
    return '********';
  }
}

/* ========================================================================= */
/* Recursive Zod v4 Traversal                                                */
/* ========================================================================= */

function getPiiMeta(schema: unknown): PiiOptions | undefined {
  if (!schema || typeof schema !== 'object') {
    return undefined;
  }
  const s = schema as any;
  if (s[PII_METADATA_SYMBOL]) {
    return s[PII_METADATA_SYMBOL];
  }
  if (typeof s.meta === 'function') {
    const m = s.meta();
    if (m && typeof m === 'object' && m.pii) {
      return m.pii;
    }
  }
  if (s.def?.meta?.pii) {
    return s.def.meta.pii;
  }
  if (s._def?.meta?.pii) {
    return s._def.meta.pii;
  }
  if (s['x-taac-pii'] && typeof s['x-taac-pii'] === 'object') {
    return s['x-taac-pii'] as PiiOptions;
  }
  if (s.pii && typeof s.pii === 'object' && typeof s.pii.category === 'string') {
    return s.pii as PiiOptions;
  }
  return undefined;
}

function resolveStandardJsonSchemaNodes(schema: any): Record<string, unknown>[] {
  const stdJson = schema?.['~standard']?.jsonSchema;
  if (!stdJson || typeof stdJson !== 'object') return [];

  const resolved: Record<string, unknown>[] = [];
  const targets = ['draft-2020-12', 'draft-07', 'openapi-3.0'];

  for (const fn of [stdJson.input, stdJson.output]) {
    if (typeof fn !== 'function') continue;
    for (const target of targets) {
      try {
        const raw = fn.call(stdJson, { target });
        if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
          resolved.push(raw as Record<string, unknown>);
          break;
        }
      } catch {
        // Try next target
      }
    }
  }
  return resolved;
}

function dedupeCycles(cycles: PiiPathCycle[]): PiiPathCycle[] {
  if (cycles.length <= 1) return cycles;
  const seen = new Set<string>();
  const out: PiiPathCycle[] = [];
  for (const c of cycles) {
    const key = `${c.prefix.join('\0')}=>${c.segment.join('\0')}`;
    if (!seen.has(key)) {
      seen.add(key);
      out.push(c);
    }
  }
  return out;
}

function dedupePiiRules(rules: PiiFieldRule[], cycles?: readonly PiiPathCycle[]): PiiFieldRule[] {
  const attachedCycles = cycles && cycles.length > 0 ? cycles : undefined;
  const seen = new Set<string>();
  const out: PiiFieldRule[] = [];
  for (const r of rules) {
    const key = `${r.pathStr}::${r.options.category}`;
    if (!seen.has(key)) {
      seen.add(key);
      out.push(attachedCycles ? { ...r, cycles: attachedCycles } : r);
    }
  }
  return out;
}

interface PiiTraversalContext {
  readonly jsonRoot?: Record<string, unknown> | undefined;
  readonly jsonDefs?: Record<string, unknown> | undefined;
  readonly activeJsonRefs: ReadonlyMap<string, string[]>;
  readonly activeSchemaNodes: ReadonlyMap<object, string[]>;
  readonly discoveredCycles: PiiPathCycle[];
}

const PII_RULES_CACHE = new WeakMap<object, PiiFieldRule[]>();

function extractPiiFieldPathsInternal(
  schema: unknown,
  currentPath: string[],
  ctx: PiiTraversalContext
): PiiFieldRule[] {
  if (!schema) {
    return [];
  }

  if (typeof schema === 'object' && schema !== null) {
    const prevNodePath = ctx.activeSchemaNodes.get(schema);
    if (prevNodePath !== undefined) {
      if (currentPath.length > prevNodePath.length) {
        ctx.discoveredCycles.push({
          prefix: prevNodePath,
          segment: currentPath.slice(prevNodePath.length),
        });
      }
      return [];
    }
  }

  const nextNodes = new Map(ctx.activeSchemaNodes);
  if (typeof schema === 'object' && schema !== null) {
    nextNodes.set(schema, currentPath);
  }
  const nextCtx: PiiTraversalContext = {
    ...ctx,
    activeSchemaNodes: nextNodes,
  };

  const rules: PiiFieldRule[] = [];

  // Check direct PII annotation on the current schema node
  const meta = getPiiMeta(schema);
  if (meta) {
    rules.push({
      path: currentPath,
      pathStr: currentPath.join('.') || '*',
      options: meta,
    });
  }

  const s = schema as any;
  const def = s.def ?? s._def;
  const type = def?.type ?? s.type;

  // Handle z.lazy recursive schemas
  if (def && type === 'lazy') {
    const inner =
      typeof s.unwrap === 'function'
        ? s.unwrap()
        : typeof def.getter === 'function'
          ? def.getter()
          : undefined;
    if (inner) {
      rules.push(...extractPiiFieldPathsInternal(inner, currentPath, nextCtx));
    }
    return rules;
  }

  // Handle z.object
  if ((def && type === 'object') || typeof s.shape === 'object' || typeof s.shape === 'function') {
    const shape = typeof s.shape === 'function' ? s.shape() : (s.shape ?? def?.shape);
    if (shape && typeof shape === 'object') {
      for (const [key, childSchema] of Object.entries(shape)) {
        rules.push(...extractPiiFieldPathsInternal(childSchema, [...currentPath, key], nextCtx));
      }
    }
    return rules;
  }

  // Handle non-Zod Standard JSON Schema v1 or raw JSON Schema object/array/combinator/$ref nodes
  if (!def && typeof s.safeParse !== 'function') {
    const stdNodes = resolveStandardJsonSchemaNodes(s);
    if (stdNodes.length > 0) {
      for (const stdNode of stdNodes) {
        const subCtx: PiiTraversalContext = {
          jsonRoot: stdNode,
          jsonDefs: undefined,
          activeJsonRefs: new Map(),
          activeSchemaNodes: new Map(),
          discoveredCycles: ctx.discoveredCycles,
        };
        rules.push(...extractPiiFieldPathsInternal(stdNode, currentPath, subCtx));
      }
      return rules;
    }

    if (typeof s === 'object' && s !== null) {
      const rootJson = nextCtx.jsonRoot ?? (s as Record<string, unknown>);
      const localDefs: Record<string, unknown> = {
        ...(nextCtx.jsonDefs ?? {}),
        ...(s.definitions && typeof s.definitions === 'object' && !Array.isArray(s.definitions)
          ? (s.definitions as Record<string, unknown>)
          : {}),
        ...(s.$defs && typeof s.$defs === 'object' && !Array.isArray(s.$defs)
          ? (s.$defs as Record<string, unknown>)
          : {}),
      };
      const jsonCtx: PiiTraversalContext = {
        ...nextCtx,
        jsonRoot: rootJson,
        jsonDefs: localDefs,
      };

      if (typeof s.$ref === 'string') {
        const ref = s.$ref;
        const { $ref: _ref, $defs: _d, definitions: _defs, ...siblings } = s as Record<string, unknown>;
        const prevRefPath = jsonCtx.activeJsonRefs.get(ref);
        if (prevRefPath !== undefined) {
          if (currentPath.length > prevRefPath.length) {
            jsonCtx.discoveredCycles.push({
              prefix: prevRefPath,
              segment: currentPath.slice(prevRefPath.length),
            });
          }
          if (Object.keys(siblings).length > 0) {
            rules.push(...extractPiiFieldPathsInternal(siblings, currentPath, jsonCtx));
          }
          return rules;
        }

        const target = resolveLocalJsonPointer(rootJson, localDefs, ref);
        const nextRefs = new Map(jsonCtx.activeJsonRefs);
        nextRefs.set(ref, currentPath);
        const refCtx: PiiTraversalContext = {
          ...jsonCtx,
          activeJsonRefs: nextRefs,
          // Clear activeSchemaNodes on fresh $ref target entry so distinct non-recursive $ref sites can expand
          activeSchemaNodes: new Map(),
        };
        if (target) {
          rules.push(...extractPiiFieldPathsInternal(target, currentPath, refCtx));
        }
        if (Object.keys(siblings).length > 0) {
          rules.push(...extractPiiFieldPathsInternal(siblings, currentPath, refCtx));
        }
        return rules;
      }

      if (s.properties && typeof s.properties === 'object') {
        for (const [key, propNode] of Object.entries(s.properties as Record<string, unknown>)) {
          rules.push(...extractPiiFieldPathsInternal(propNode, [...currentPath, key], jsonCtx));
        }
      }
      if (
        s.additionalProperties &&
        typeof s.additionalProperties === 'object' &&
        !Array.isArray(s.additionalProperties)
      ) {
        rules.push(
          ...extractPiiFieldPathsInternal(s.additionalProperties, [...currentPath, '*'], jsonCtx)
        );
      }
      if (s.items) {
        if (Array.isArray(s.items)) {
          for (const itemNode of s.items) {
            rules.push(...extractPiiFieldPathsInternal(itemNode, [...currentPath, '*'], jsonCtx));
          }
        } else if (typeof s.items === 'object') {
          rules.push(...extractPiiFieldPathsInternal(s.items, [...currentPath, '*'], jsonCtx));
        }
      }
      if (Array.isArray(s.prefixItems)) {
        for (let idx = 0; idx < s.prefixItems.length; idx++) {
          rules.push(
            ...extractPiiFieldPathsInternal(
              s.prefixItems[idx],
              [...currentPath, String(idx)],
              jsonCtx
            )
          );
        }
      }
      for (const combKey of ['anyOf', 'oneOf', 'allOf'] as const) {
        if (Array.isArray(s[combKey])) {
          for (const branch of s[combKey]) {
            if (branch && typeof branch === 'object') {
              rules.push(...extractPiiFieldPathsInternal(branch, currentPath, jsonCtx));
            }
          }
        }
      }

      return rules;
    }
  }

  // Handle z.record
  if (type === 'record' || s.valueType || def?.valueType) {
    const keySchema = s.keyType ?? def?.keyType ?? def?.keySchema;
    const valSchema = s.valueType ?? def?.valueType ?? def?.valueSchema;
    if (keySchema) {
      rules.push(...extractPiiFieldPathsInternal(keySchema, [...currentPath, '*'], nextCtx));
    }
    if (valSchema) {
      rules.push(...extractPiiFieldPathsInternal(valSchema, [...currentPath, '*'], nextCtx));
    }
    return rules;
  }

  // Handle z.tuple
  if (type === 'tuple' || Array.isArray(def?.items)) {
    const items = def?.items ?? s.items;
    if (Array.isArray(items)) {
      for (let idx = 0; idx < items.length; idx++) {
        rules.push(
          ...extractPiiFieldPathsInternal(items[idx], [...currentPath, String(idx)], nextCtx)
        );
      }
    }
    const rest = def?.rest ?? s.rest;
    if (rest) {
      rules.push(...extractPiiFieldPathsInternal(rest, [...currentPath, '*'], nextCtx));
    }
    return rules;
  }

  // Handle z.array
  if (type === 'array' || s.element) {
    const element = s.element ?? def?.element;
    if (element) {
      rules.push(...extractPiiFieldPathsInternal(element as z.ZodTypeAny, [...currentPath, '*'], nextCtx));
    }
    return rules;
  }

  // Handle z.optional / z.nullable / z.exactOptional / z.default / z.readonly / z.catch / z.prefault / z.nonoptional
  if (
    type === 'optional' ||
    type === 'nullable' ||
    type === 'exactOptional' ||
    type === 'default' ||
    type === 'readonly' ||
    type === 'catch' ||
    type === 'prefault' ||
    type === 'nonoptional'
  ) {
    const inner = typeof s.unwrap === 'function' ? s.unwrap() : (def?.innerType ?? def?.schema);
    if (inner) {
      rules.push(...extractPiiFieldPathsInternal(inner, currentPath, nextCtx));
    }
    return rules;
  }

  // Handle z.union / z.discriminatedUnion
  if (type === 'union' || type === 'discriminatedUnion' || Array.isArray(s.options)) {
    const options = s.options ?? def?.options;
    if (Array.isArray(options)) {
      for (const opt of options) {
        rules.push(...extractPiiFieldPathsInternal(opt, currentPath, nextCtx));
      }
    }
    return rules;
  }

  // Handle z.intersection
  if (type === 'intersection') {
    const left = def?.left ?? s.left;
    const right = def?.right ?? s.right;
    if (left) rules.push(...extractPiiFieldPathsInternal(left, currentPath, nextCtx));
    if (right) rules.push(...extractPiiFieldPathsInternal(right, currentPath, nextCtx));
    return rules;
  }

  // Handle z.pipe / z.transform / effects
  if (type === 'pipe') {
    const inSchema = def?.in ?? s.in;
    const outSchema = def?.out ?? s.out;
    if (inSchema) rules.push(...extractPiiFieldPathsInternal(inSchema, currentPath, nextCtx));
    if (outSchema) rules.push(...extractPiiFieldPathsInternal(outSchema, currentPath, nextCtx));
    return rules;
  }

  return rules;
}

/**
 * Recursively inspects a Zod or Standard JSON Schema v1 schema to discover all field paths governed by PII policies.
 * Supports z.object, z.array, z.union, z.discriminatedUnion, z.optional, z.nullable, z.intersection, z.pipe, z.lazy,
 * and @standard-schema/spec JSON Schema (`input` + `output`, recursive `$defs`/`$ref`, `anyOf`/`oneOf`/`allOf`).
 */
export function extractPiiFieldPaths(schema: unknown, currentPath: string[] = []): PiiFieldRule[] {
  if (!schema) {
    return [];
  }

  const isRoot = currentPath.length === 0 && typeof schema === 'object' && schema !== null;
  if (isRoot) {
    const cached = PII_RULES_CACHE.get(schema as object);
    if (cached) {
      return cached;
    }
  }

  const discoveredCycles: PiiPathCycle[] = [];
  const rawRules = extractPiiFieldPathsInternal(schema, currentPath, {
    activeJsonRefs: new Map(),
    activeSchemaNodes: new Map(),
    discoveredCycles,
  });
  const deduped = dedupePiiRules(rawRules, dedupeCycles(discoveredCycles));
  if (isRoot) {
    PII_RULES_CACHE.set(schema as object, deduped);
  }
  return deduped;
}

/**
 * Alias for extractPiiFieldPaths.
 */
export const extractPiiPaths = extractPiiFieldPaths;

/* ========================================================================= */
/* Path Matching Helper                                                      */
/* ========================================================================= */

function pathMatches(rulePath: string[], currentPath: string[]): boolean {
  if (rulePath.length !== currentPath.length) {
    return false;
  }
  for (let i = 0; i < rulePath.length; i++) {
    if (rulePath[i] !== '*' && rulePath[i] !== currentPath[i]) {
      return false;
    }
  }
  return true;
}

function segmentSliceMatches(
  pattern: readonly string[],
  actual: readonly string[],
  offset: number
): boolean {
  if (offset + pattern.length > actual.length) {
    return false;
  }
  for (let i = 0; i < pattern.length; i++) {
    if (pattern[i] !== '*' && pattern[i] !== actual[offset + i]) {
      return false;
    }
  }
  return true;
}

function pathMatchesRule(rule: PiiFieldRule, currentPath: string[]): boolean {
  if (pathMatches(rule.path, currentPath)) {
    return true;
  }
  const cycles = rule.cycles;
  if (!cycles || cycles.length === 0 || currentPath.length <= rule.path.length) {
    return false;
  }

  const queue: string[][] = [currentPath];
  const visited = new Set<string>([currentPath.join('\0')]);
  let steps = 0;
  const maxSteps = 128;

  while (queue.length > 0 && steps < maxSteps) {
    steps++;
    const candidate = queue.shift()!;
    if (pathMatches(rule.path, candidate)) {
      return true;
    }
    if (candidate.length <= rule.path.length) {
      continue;
    }
    for (const cyc of cycles) {
      if (
        cyc.segment.length > 0 &&
        candidate.length - cyc.segment.length >= rule.path.length &&
        segmentSliceMatches(cyc.prefix, candidate, 0) &&
        segmentSliceMatches(cyc.segment, candidate, cyc.prefix.length)
      ) {
        const reduced = [
          ...candidate.slice(0, cyc.prefix.length),
          ...candidate.slice(cyc.prefix.length + cyc.segment.length),
        ];
        if (pathMatches(rule.path, reduced)) {
          return true;
        }
        const key = reduced.join('\0');
        if (!visited.has(key)) {
          visited.add(key);
          queue.push(reduced);
        }
      }
    }
  }
  return false;
}

function findMatchingRule(rules: PiiFieldRule[], currentPath: string[]): PiiFieldRule | undefined {
  return rules.find((r) => pathMatchesRule(r, currentPath));
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) {
    return false;
  }
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

/* ========================================================================= */
/* Inbound RAM Detokenization & PII Registration                             */
/* ========================================================================= */

const PII_HANDLE_REGEX = /^pii_ref:[a-f0-9]{16}$/;
const createPiiHandleGlobalRegex = (): RegExp => /pii_ref:[a-f0-9]{16}/g;

/**
 * Collects all `pii_ref:<16hex>` handles referenced inside a nested payload safely.
 */
export function collectPiiHandlesFromValue(
  value: unknown,
  out: Set<string> = new Set<string>(),
  visited: WeakSet<object> = new WeakSet<object>()
): Set<string> {
  if (typeof value === 'string') {
    if (value.includes('pii_ref:')) {
      const piiHandleRegex = createPiiHandleGlobalRegex();
      let match: RegExpExecArray | null;
      while ((match = piiHandleRegex.exec(value)) !== null) {
        out.add(match[0]);
      }
    }
    return out;
  }
  if (!value || typeof value !== 'object') {
    return out;
  }
  if (visited.has(value)) {
    return out;
  }
  visited.add(value);
  if (Array.isArray(value)) {
    for (const item of value) {
      collectPiiHandlesFromValue(item, out, visited);
    }
    return out;
  }
  if (isPlainObject(value)) {
    for (const v of Object.values(value)) {
      collectPiiHandlesFromValue(v, out, visited);
    }
  }
  return out;
}

const STATELESS_INVISIBLE_CHECK_RE =
  /[\u200B\u200E\u200F\u202A-\u202E\u2060\u2066-\u2069\uFEFF\u061C\u00AD]/;
const STATELESS_INVISIBLE_STRIP_RE =
  /[\u200B\u200E\u200F\u202A-\u202E\u2060\u2066-\u2069\uFEFF\u061C\u00AD]/g;
const SPAN_JOINER_STRIP_RE =
  /[\u200B-\u200F\u202A-\u202E\u2060\u2066-\u2069\uFEFF\u061C\u00AD]/g;

const DIGIT_RE_SRC = '[0-9\\u0660-\\u0669\\u06F0-\\u06F9]';
const ALNUM_RE_SRC = '[A-Za-z0-9\\u0660-\\u0669\\u06F0-\\u06F9]';
const JOINER_RE_SRC = '[\\u200C\\u200D]*';
const FIRST_CARD_DIGIT_RE_SRC = '[2-69\\u0662-\\u0666\\u0669\\u06F2-\\u06F6\\u06F9]';
const THREE_DIGIT_RE_SRC = '[3\\u0663\\u06F3]';
const AMEX_SECOND_DIGIT_RE_SRC = '[47\\u0664\\u0667\\u06F4\\u06F7]';

/**
 * Normalizes Eastern Arabic-Indic (`\u0660-\u0669`) and Extended Arabic-Indic
 * (`\u06F0-\u06F9`) digits in a string to ASCII digits (`0-9`).
 */
export function toAsciiDigits(input: string): string {
  let out = '';
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i);
    if (code >= 0x0660 && code <= 0x0669) {
      out += String.fromCharCode(48 + (code - 0x0660));
    } else if (code >= 0x06f0 && code <= 0x06f9) {
      out += String.fromCharCode(48 + (code - 0x06f0));
    } else {
      out += input[i]!;
    }
  }
  return out;
}

/** Pattern specification used by free-text PII and cyber indicator scrubbers. */
export interface FreeTextPiiPattern {
  readonly regex: RegExp;
  readonly category: PiiCategory;
  readonly normalize?: ((raw: string) => string) | undefined;
  readonly validate?: ((raw: string) => boolean) | undefined;
}

/** Options controlling optional pattern families inside `scrubFreeTextPii`. */
export interface ScrubFreeTextPiiOptions {
  readonly includeCyberIndicators?: boolean | undefined;
}

function isPublicIpv4(candidate: string): boolean {
  const parts = candidate.split('.');
  if (parts.length !== 4) return false;
  const octets: number[] = [];
  for (const part of parts) {
    if (part.length === 0 || (part.length > 1 && part.startsWith('0'))) return false;
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) return false;
    octets.push(n);
  }
  const a = octets[0]!;
  const b = octets[1]!;
  // Exclude 0.0.0.0/8, 10.0.0.0/8, 100.64.0.0/10, 127.0.0.0/8,
  // 169.254.0.0/16, 172.16.0.0/12, 192.168.0.0/16, and >= 224.0.0.0
  if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
  if (a === 100 && b >= 64 && b <= 127) return false;
  if (a === 169 && b === 254) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 168) return false;
  return true;
}

const FREE_TEXT_PII_PATTERNS: ReadonlyArray<FreeTextPiiPattern> = [
  // JWT bearer tokens (ordered before numeric patterns so digits inside base64url segments are never split)
  {
    regex: /(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{16,}(?![A-Za-z0-9_-])/g,
    category: 'jwt_bearer',
  },
  // AWS access key IDs (AKIA / ASIA / ABIA / ACCA + 16 uppercase alphanumerics)
  {
    regex: /(?<![A-Z0-9])(?:AKIA|ASIA|ABIA|ACCA)[0-9A-Z]{16}(?![A-Z0-9])/g,
    category: 'aws_access_key',
  },
  // Saudi IBAN (compact SA + 22 alphanumerics or 4-char space/hyphen grouped, ASCII + Arabic-Indic digits)
  {
    regex: new RegExp(
      `(?<!${ALNUM_RE_SRC})S${JOINER_RE_SRC}A(?:${JOINER_RE_SRC}${DIGIT_RE_SRC}){2}(?:(?:${JOINER_RE_SRC}${ALNUM_RE_SRC}){20}|(?:(?:\\s+|-)(?:${JOINER_RE_SRC}${ALNUM_RE_SRC}){4}){5})(?!${ALNUM_RE_SRC})`,
      'gi'
    ),
    category: 'saudi_iban',
    normalize: (raw) =>
      toAsciiDigits(raw.replace(SPAN_JOINER_STRIP_RE, '')).replace(/[\s-]+/g, '').toUpperCase(),
  },
  // Email addresses (linear-time anchored local part + non-overlapping domain labels)
  {
    regex: /(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]+@(?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,}/g,
    category: 'email',
  },
  // Saudi mobile numbers (+966..., 00966..., 966..., 05..., ASCII + Arabic-Indic digits)
  {
    regex: new RegExp(
      `(?:(?:\\+|(?<!${ALNUM_RE_SRC})(?:[0\\u0660\\u06F0]${JOINER_RE_SRC}[0\\u0660\\u06F0]${JOINER_RE_SRC})?)[9\\u0669\\u06F9]${JOINER_RE_SRC}[6\\u0666\\u06F6]${JOINER_RE_SRC}[6\\u0666\\u06F6][\\s-]?${JOINER_RE_SRC}[5\\u0665\\u06F5](?:[\\s-]?${JOINER_RE_SRC}${DIGIT_RE_SRC}){8}|(?<!${ALNUM_RE_SRC})[0\\u0660\\u06F0]${JOINER_RE_SRC}[5\\u0665\\u06F5](?:[\\s-]?${JOINER_RE_SRC}${DIGIT_RE_SRC}){8})(?!${ALNUM_RE_SRC})`,
      'g'
    ),
    category: 'phone',
    normalize: (raw) => {
      const compact = toAsciiDigits(raw.replace(SPAN_JOINER_STRIP_RE, '')).replace(/[\s-]+/g, '');
      return compact.startsWith('00966') ? `+${compact.slice(2)}` : compact;
    },
  },
  // Saudi Citizen National ID (10 digits starting with 1, ASCII + Arabic-Indic digits)
  {
    regex: new RegExp(
      `(?<!${ALNUM_RE_SRC})[1\\u0661\\u06F1](?:${JOINER_RE_SRC}${DIGIT_RE_SRC}){9}(?!${ALNUM_RE_SRC})`,
      'g'
    ),
    category: 'national_id',
    normalize: (raw) => toAsciiDigits(raw.replace(SPAN_JOINER_STRIP_RE, '')),
  },
  // Saudi Resident Iqama ID (10 digits starting with 2, ASCII + Arabic-Indic digits)
  {
    regex: new RegExp(
      `(?<!${ALNUM_RE_SRC})[2\\u0662\\u06F2](?:${JOINER_RE_SRC}${DIGIT_RE_SRC}){9}(?!${ALNUM_RE_SRC})`,
      'g'
    ),
    category: 'iqama',
    normalize: (raw) => toAsciiDigits(raw.replace(SPAN_JOINER_STRIP_RE, '')),
  },
  // Saudi ZATCA TIN / VAT registration number (15 digits starting and ending with 3, ordered before credit_card)
  {
    regex: new RegExp(
      `(?<!${ALNUM_RE_SRC}|pii_ref:)${THREE_DIGIT_RE_SRC}(?:${JOINER_RE_SRC}${DIGIT_RE_SRC}){13}${JOINER_RE_SRC}${THREE_DIGIT_RE_SRC}(?!${ALNUM_RE_SRC})`,
      'g'
    ),
    category: 'zatca_tin',
    normalize: (raw) => toAsciiDigits(raw.replace(SPAN_JOINER_STRIP_RE, '')),
  },
  // Payment cards (4-4-4-4 grouped, Amex 4-6-5 grouped, compact 16-digit, compact 15-digit Amex; linear-time)
  {
    regex: new RegExp(
      `(?<!${ALNUM_RE_SRC}|${ALNUM_RE_SRC}-|${DIGIT_RE_SRC}{4} |pii_ref:)(?:${FIRST_CARD_DIGIT_RE_SRC}(?:${JOINER_RE_SRC}${DIGIT_RE_SRC}){3}(?:[ -]${JOINER_RE_SRC}${DIGIT_RE_SRC}(?:${JOINER_RE_SRC}${DIGIT_RE_SRC}){3}){3}|${THREE_DIGIT_RE_SRC}${JOINER_RE_SRC}${AMEX_SECOND_DIGIT_RE_SRC}(?:${JOINER_RE_SRC}${DIGIT_RE_SRC}){2}[ -]${JOINER_RE_SRC}${DIGIT_RE_SRC}(?:${JOINER_RE_SRC}${DIGIT_RE_SRC}){5}[ -]${JOINER_RE_SRC}${DIGIT_RE_SRC}(?:${JOINER_RE_SRC}${DIGIT_RE_SRC}){4}|${FIRST_CARD_DIGIT_RE_SRC}(?:${JOINER_RE_SRC}${DIGIT_RE_SRC}){15}|${THREE_DIGIT_RE_SRC}${JOINER_RE_SRC}${AMEX_SECOND_DIGIT_RE_SRC}(?:${JOINER_RE_SRC}${DIGIT_RE_SRC}){13})(?!${ALNUM_RE_SRC}|-${ALNUM_RE_SRC}| ${DIGIT_RE_SRC}{4})`,
      'g'
    ),
    category: 'credit_card',
    normalize: (raw) =>
      toAsciiDigits(raw.replace(SPAN_JOINER_STRIP_RE, '')).replace(/[\s-]+/g, ''),
  },
];

/** Opt-in cyber indicator free-text PII patterns (`ipv4_public`, `mac_address`). */
export const CYBER_INDICATOR_PII_PATTERNS: ReadonlyArray<FreeTextPiiPattern> = Object.freeze([
  {
    regex:
      /(?<![0-9A-Za-z.])(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?:\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}(?![0-9A-Za-z]|\.[0-9A-Za-z])/g,
    category: 'ipv4_public',
    validate: isPublicIpv4,
  },
  {
    regex: /(?<![0-9A-Fa-f:-])(?:[0-9A-Fa-f]{2}[:-]){5}[0-9A-Fa-f]{2}(?![0-9A-Fa-f:-])/g,
    category: 'mac_address',
  },
]);

/**
 * Scrubs both vault-registered PII values and Saudi PDPL / credential free-text patterns
 * (National ID, Iqama, ZATCA TIN, Saudi IBAN, Saudi mobile phone, email, credit card, AWS access key, JWT bearer),
 * plus opt-in `CYBER_INDICATOR_PII_PATTERNS` (`ipv4_public`, `mac_address`) when `options.includeCyberIndicators`
 * or `vault.includeCyberIndicators` is enabled.
 * Existing `pii_ref:<hex>` tokens are preserved for machine surfaces (refreshing vault LRU)
 * or masked for `'human'` surfaces.
 */
export function scrubFreeTextPii(
  text: string,
  vault: PiiSessionVault,
  recipient: RecipientSurface,
  tenantId?: string,
  options?: ScrubFreeTextPiiOptions
): string {
  if (!text) return text;

  // 0. Strip stateless invisible Unicode formatting marks (ZWSP, LRM/RLM, bidi overrides, BOM, ALM, soft hyphen)
  // while preserving ZWNJ/ZWJ outside PII spans so compound scripts & emoji sequences stay intact.
  const preCleaned = STATELESS_INVISIBLE_CHECK_RE.test(text)
    ? text.replace(STATELESS_INVISIBLE_STRIP_RE, '')
    : text;

  // 1. Scrub any raw PII values already registered in the session vault
  let current = vault.hasKnownRawValues(tenantId)
    ? vault.scrubKnownRawString(preCleaned, recipient, tenantId)
    : preCleaned;

  const includeCyberIndicators = options?.includeCyberIndicators ?? vault.includeCyberIndicators;
  const activePatterns = includeCyberIndicators
    ? [...FREE_TEXT_PII_PATTERNS, ...CYBER_INDICATOR_PII_PATTERNS]
    : FREE_TEXT_PII_PATTERNS;

  // 2. Scan non-handle segments for PII patterns so existing pii_ref:<hex> tokens stay untouched
  const applyPatternScan = (segment: string): string => {
    let out = segment;
    for (const pat of activePatterns) {
      const patternRegex = new RegExp(pat.regex.source, pat.regex.flags);
      const replaceChunk = (chunk: string): string =>
        chunk.replace(patternRegex, (match) => {
          if (pat.validate && !pat.validate(match)) {
            return match;
          }
          const cleanVal = pat.normalize ? pat.normalize(match) : match;
          return recipient === 'human'
            ? vault.mask(cleanVal, pat.category)
            : vault.tokenize(cleanVal, pat.category, tenantId);
        });
      if (out.includes('pii_ref:')) {
        let rebuilt = '';
        let lastIdx = 0;
        const innerHandleRegex = createPiiHandleGlobalRegex();
        let m: RegExpExecArray | null;
        while ((m = innerHandleRegex.exec(out)) !== null) {
          if (m.index > lastIdx) {
            rebuilt += replaceChunk(out.slice(lastIdx, m.index));
          }
          rebuilt += m[0];
          lastIdx = m.index + m[0].length;
        }
        if (lastIdx < out.length) {
          rebuilt += replaceChunk(out.slice(lastIdx));
        }
        out = rebuilt;
      } else {
        out = replaceChunk(out);
      }
    }
    return out;
  };

  if (current.includes('pii_ref:')) {
    let rebuilt = '';
    let lastIdx = 0;
    const outerHandleRegex = createPiiHandleGlobalRegex();
    let m: RegExpExecArray | null;
    while ((m = outerHandleRegex.exec(current)) !== null) {
      if (m.index > lastIdx) {
        rebuilt += applyPatternScan(current.slice(lastIdx, m.index));
      }
      const handle = m[0];
      if (recipient === 'human') {
        const resolved = vault.detokenizeWithCategory(handle, tenantId);
        rebuilt += resolved ? vault.mask(resolved.rawValue, resolved.category) : '********';
      } else {
        vault.detokenize(handle, tenantId);
        rebuilt += handle;
      }
      lastIdx = m.index + handle.length;
    }
    if (lastIdx < current.length) {
      rebuilt += applyPatternScan(current.slice(lastIdx));
    }
    current = rebuilt;
  } else {
    current = applyPatternScan(current);
  }

  return current;
}

/**
 * Inbound RAM Detokenization:
 * Resolves any `pii_ref:<hmac_id>` handles back to authentic raw values in RAM
 * BEFORE Zod validation executes.
 *
 * Throws TaacError ERR_UNKNOWN_PII_REF (400) if handle is unknown, evicted, expired, or cross-tenant.
 */
export function detokenizeInbound(
  input: unknown,
  vault: PiiSessionVault,
  _schema?: unknown,
  tenantId?: string
): unknown {
  const activeVisited = new WeakSet<object>();

  function walk(val: unknown): unknown {
    if (val === null || val === undefined) {
      return val;
    }

    if (typeof val === 'string') {
      if (PII_HANDLE_REGEX.test(val)) {
        const raw = vault.detokenize(val, tenantId);
        if (raw === undefined) {
          throw new TaacError(
            TAAC_ERROR_CODES.ERR_UNKNOWN_PII_REF,
            `Unknown or expired PII reference handle: ${val}`,
            400
          );
        }
        return raw;
      }

      if (val.includes('pii_ref:')) {
        return val.replace(createPiiHandleGlobalRegex(), (handle) => {
          const raw = vault.detokenize(handle, tenantId);
          if (raw === undefined) {
            throw new TaacError(
              TAAC_ERROR_CODES.ERR_UNKNOWN_PII_REF,
              `Unknown or expired PII reference handle: ${handle}`,
              400
            );
          }
          return raw;
        });
      }

      return val;
    }

    if (Array.isArray(val)) {
      if (activeVisited.has(val)) return '[Circular]';
      activeVisited.add(val);
      try {
        return val.map((item) => walk(item));
      } finally {
        activeVisited.delete(val);
      }
    }

    if (isPlainObject(val)) {
      if (activeVisited.has(val)) return '[Circular]';
      activeVisited.add(val);
      try {
        const result: Record<string, unknown> = {};
        for (const [key, propVal] of Object.entries(val)) {
          if (FORBIDDEN_PROTO_KEYS.has(key)) continue;
          result[key] = walk(propVal);
        }
        return result;
      } finally {
        activeVisited.delete(val);
      }
    }

    return val;
  }

  return walk(input);
}

/**
 * Registers any schema-annotated PII fields from validated inbound data into the active vault
 * so echoed raw PII in unannotated outputs or undo payloads is scrubbed before persistence.
 */
export function registerInboundPii(
  input: unknown,
  vault: PiiSessionVault,
  schema?: unknown,
  tenantId?: string
): void {
  if (input === null || input === undefined || !schema) {
    return;
  }
  const rules = extractPiiFieldPaths(schema);
  if (rules.length === 0) {
    return;
  }

  const activeVisited = new WeakSet<object>();

  function walk(data: unknown, path: string[]): void {
    if (data === null || data === undefined) {
      return;
    }

    const rule = findMatchingRule(rules, path);
    if (rule) {
      if (typeof data !== 'string' && typeof data !== 'number') {
        return;
      }
      const strVal = String(data);
      if (strVal.length > 0 && !PII_HANDLE_REGEX.test(strVal)) {
        vault.tokenize(strVal, rule.options.category, tenantId);
      }
      return;
    }

    if (Array.isArray(data)) {
      if (activeVisited.has(data)) return;
      activeVisited.add(data);
      try {
        for (let i = 0; i < data.length; i++) {
          walk(data[i], [...path, String(i)]);
        }
      } finally {
        activeVisited.delete(data);
      }
      return;
    }

    if (isPlainObject(data)) {
      if (activeVisited.has(data)) return;
      activeVisited.add(data);
      try {
        for (const [k, v] of Object.entries(data)) {
          if (FORBIDDEN_PROTO_KEYS.has(k)) continue;
          walk(v, [...path, k]);
        }
      } finally {
        activeVisited.delete(data);
      }
    }
  }

  walk(input, []);
}

/**
 * Resolves live `pii_ref:<16hex>` handles in RAM (for example, during undo payload
 * restoration, outbound REST proxy dispatch, or preview pipelines). When
 * `options?.strict === true`, fails closed with `400 ERR_UNKNOWN_PII_REF` instead of
 * leaking unresolved handles.
 */
export function restoreTokensInRam(
  data: unknown,
  vault: PiiSessionVault,
  tenantId?: string,
  options?: { strict?: boolean | undefined } | undefined
): unknown {
  const strict = options?.strict === true;
  const activeVisited = new WeakSet<object>();

  function walk(node: unknown): unknown {
    if (node === null || node === undefined) {
      return node;
    }

    if (typeof node === 'string') {
      if (PII_HANDLE_REGEX.test(node)) {
        const resolved = vault.detokenize(node, tenantId);
        if (resolved === undefined && strict) {
          throw new TaacError(
            TAAC_ERROR_CODES.ERR_UNKNOWN_PII_REF,
            `Unknown or evicted PII reference handle during in-RAM token restoration: ${node}`,
            400
          );
        }
        return resolved ?? node;
      }
      if (node.includes('pii_ref:')) {
        return node.replace(createPiiHandleGlobalRegex(), (handle) => {
          const resolved = vault.detokenize(handle, tenantId);
          if (resolved === undefined && strict) {
            throw new TaacError(
              TAAC_ERROR_CODES.ERR_UNKNOWN_PII_REF,
              `Unknown or evicted PII reference handle during in-RAM token restoration: ${handle}`,
              400
            );
          }
          return resolved ?? handle;
        });
      }
      return node;
    }

    if (Array.isArray(node)) {
      if (activeVisited.has(node)) return '[Circular]';
      activeVisited.add(node);
      try {
        return node.map((item) => walk(item));
      } finally {
        activeVisited.delete(node);
      }
    }

    if (isPlainObject(node)) {
      if (activeVisited.has(node)) return '[Circular]';
      activeVisited.add(node);
      try {
        const out: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(node)) {
          if (FORBIDDEN_PROTO_KEYS.has(k)) continue;
          out[k] = walk(v);
        }
        return out;
      } finally {
        activeVisited.delete(node);
      }
    }

    return node;
  }

  return walk(data);
}

/* ========================================================================= */
/* Outbound Scrubbing & Recipient-Aware Projection                           */
/* ========================================================================= */

const OMIT_SENTINEL = Symbol('taac.pii.omit');

/**
 * Scrubs data into canonical zero-raw-PII vault-tokenized form (`pii_ref:<hmac_id>`)
 * suitable for durable UndoLedger / SQLite WAL storage (`0.0 B` raw citizen PII at rest).
 */
export function scrubForLedger(
  data: unknown,
  vault: PiiSessionVault,
  schema?: unknown,
  tenantId?: string
): unknown {
  if (data === null || data === undefined) {
    return data;
  }

  const rules = schema ? extractPiiFieldPaths(schema) : [];
  const hasKnownRaw = vault.hasKnownRawValues(tenantId);
  if (rules.length === 0 && !hasKnownRaw) {
    return data;
  }

  const activeVisited = new WeakSet<object>();

  function transform(node: unknown, path: string[]): unknown {
    if (node === null || node === undefined) {
      return node;
    }

    const rule = rules.length > 0 ? findMatchingRule(rules, path) : undefined;
    if (rule) {
      if (rule.options.redaction === 'omit') {
        return OMIT_SENTINEL;
      }
      const strVal = String(node);
      if (PII_HANDLE_REGEX.test(strVal)) {
        vault.detokenize(strVal, tenantId);
        return strVal;
      }
      return vault.tokenize(strVal, rule.options.category, tenantId);
    }

    if (typeof node === 'string') {
      return hasKnownRaw ? vault.scrubKnownRawString(node, 'ai', tenantId) : node;
    }

    if (Array.isArray(node)) {
      if (activeVisited.has(node)) return '[Circular]';
      activeVisited.add(node);
      try {
        const arr: unknown[] = [];
        for (let i = 0; i < node.length; i++) {
          const itemResult = transform(node[i], [...path, String(i)]);
          if (itemResult !== OMIT_SENTINEL) {
            arr.push(itemResult);
          }
        }
        return arr;
      } finally {
        activeVisited.delete(node);
      }
    }

    if (isPlainObject(node)) {
      if (activeVisited.has(node)) return '[Circular]';
      activeVisited.add(node);
      try {
        const obj: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(node)) {
          if (FORBIDDEN_PROTO_KEYS.has(k)) continue;
          const propResult = transform(v, [...path, k]);
          if (propResult !== OMIT_SENTINEL) {
            obj[k] = propResult;
          }
        }
        return obj;
      } finally {
        activeVisited.delete(node);
      }
    }

    return node;
  }

  const result = transform(data, []);
  return result === OMIT_SENTINEL ? undefined : result;
}

/**
 * Outbound Privacy Scrubber & Cross-Surface Replay Projector:
 * Accepts either raw output data OR canonical ledger-tokenized (`pii_ref:<hmac_id>`) data:
 * - For AI/MCP/UDS recipients: emits session `pii_ref:<hmac_id>` handles (0.0 B raw PII in AI context).
 * - For Human UI view surfaces: resolves `pii_ref` handles in RAM (or raw values) into formatted masked strings.
 * - For 'omit' redaction: omits the field completely.
 */
export function projectOutboundForRecipient(
  output: unknown,
  vault: PiiSessionVault,
  recipient: 'ai' | 'human' | 'mcp' | 'uds',
  schema?: unknown,
  tenantId?: string
): unknown {
  if (output === null || output === undefined) {
    return output;
  }

  const rules = schema ? extractPiiFieldPaths(schema) : [];
  const hasKnownRaw = vault.hasKnownRawValues(tenantId);

  // Fast path for non-PII schemas when recipient is machine/AI and vault has no tracked raw PII
  if (rules.length === 0 && !hasKnownRaw && recipient !== 'human') {
    return output;
  }

  const activeVisited = new WeakSet<object>();

  function transform(data: unknown, path: string[]): unknown {
    if (data === null || data === undefined) {
      return data;
    }

    const rule = rules.length > 0 ? findMatchingRule(rules, path) : undefined;
    if (rule) {
      if (rule.options.redaction === 'omit') {
        return OMIT_SENTINEL;
      }

      const strVal = String(data);
      if (PII_HANDLE_REGEX.test(strVal)) {
        if (recipient === 'human') {
          const raw = vault.detokenize(strVal, tenantId);
          return raw !== undefined
            ? vault.mask(raw, rule.options.category)
            : vault.fallbackCategoryMask(rule.options.category);
        }
        // AI / MCP / UDS: touch vault to refresh LRU recency and preserve handle
        vault.detokenize(strVal, tenantId);
        return strVal;
      }

      if (recipient === 'human') {
        return vault.mask(strVal, rule.options.category);
      }

      // AI / MCP / UDS callers: always tokenize with session pii_ref handles (0.0 B raw PII in AI context)
      return vault.tokenize(strVal, rule.options.category, tenantId);
    }

    if (typeof data === 'string') {
      if (PII_HANDLE_REGEX.test(data)) {
        if (recipient === 'human') {
          const resolved = vault.detokenizeWithCategory(data, tenantId);
          return resolved ? vault.mask(resolved.rawValue, resolved.category) : '********';
        }
        vault.detokenize(data, tenantId);
        return data;
      }

      if (data.includes('pii_ref:')) {
        const rawScrubbed = hasKnownRaw
          ? vault.scrubKnownRawString(data, recipient, tenantId)
          : data;
        if (recipient === 'human') {
          return rawScrubbed.replace(createPiiHandleGlobalRegex(), (handle) => {
            const resolved = vault.detokenizeWithCategory(handle, tenantId);
            return resolved ? vault.mask(resolved.rawValue, resolved.category) : '********';
          });
        }
        rawScrubbed.replace(createPiiHandleGlobalRegex(), (handle) => {
          vault.detokenize(handle, tenantId);
          return handle;
        });
        return rawScrubbed;
      }

      return hasKnownRaw ? vault.scrubKnownRawString(data, recipient, tenantId) : data;
    }

    if (Array.isArray(data)) {
      if (activeVisited.has(data)) return '[Circular]';
      activeVisited.add(data);
      try {
        const arr: unknown[] = [];
        for (let i = 0; i < data.length; i++) {
          const itemResult = transform(data[i], [...path, String(i)]);
          if (itemResult !== OMIT_SENTINEL) {
            arr.push(itemResult);
          }
        }
        return arr;
      } finally {
        activeVisited.delete(data);
      }
    }

    if (isPlainObject(data)) {
      if (activeVisited.has(data)) return '[Circular]';
      activeVisited.add(data);
      try {
        const obj: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(data)) {
          if (FORBIDDEN_PROTO_KEYS.has(k)) continue;
          const propResult = transform(v, [...path, k]);
          if (propResult !== OMIT_SENTINEL) {
            obj[k] = propResult;
          }
        }
        return obj;
      } finally {
        activeVisited.delete(data);
      }
    }

    return data;
  }

  const result = transform(output, []);
  return result === OMIT_SENTINEL ? undefined : result;
}

/**
 * Outbound Privacy Scrubber:
 * - For AI/MCP/UDS recipients: replaces raw PII with session `pii_ref:<hmac_id>` handles (0.0 B raw PII in AI context).
 * - For Human UI view surfaces: replaces raw PII (or `pii_ref` handles) with formatted masked strings.
 * - For 'omit' redaction: omits the field completely.
 */
export function tokenizeOutbound(
  output: unknown,
  vault: PiiSessionVault,
  recipient: 'ai' | 'human' | 'mcp' | 'uds',
  schema?: unknown,
  tenantId?: string
): unknown {
  return projectOutboundForRecipient(output, vault, recipient, schema, tenantId);
}

function scrubStringForError(
  text: string,
  vault: PiiSessionVault,
  recipient: 'ai' | 'human' | 'mcp' | 'uds',
  tenantId?: string
): string {
  return scrubFreeTextPii(text, vault, recipient, tenantId);
}

function scrubErrorValue(
  value: unknown,
  vault: PiiSessionVault,
  recipient: 'ai' | 'human' | 'mcp' | 'uds',
  visited: WeakSet<object>,
  tenantId?: string
): unknown {
  if (typeof value === 'string') {
    return scrubStringForError(value, vault, recipient, tenantId);
  }
  if (value === null || value === undefined || typeof value !== 'object') {
    return value;
  }
  if (visited.has(value)) {
    return '[Circular]';
  }
  visited.add(value);

  if (Array.isArray(value)) {
    let changed = false;
    const mapped = value.map((item) => {
      const next = scrubErrorValue(item, vault, recipient, visited, tenantId);
      if (next !== item) changed = true;
      return next;
    });
    return changed ? mapped : value;
  }

  if (value instanceof Error) {
    const rawMsg = value.message;
    const safeMsg = scrubStringForError(rawMsg, vault, recipient, tenantId);
    const rawIssues = (value as any).issues;
    const safeIssues = Array.isArray(rawIssues)
      ? scrubErrorValue(rawIssues, vault, recipient, visited, tenantId)
      : undefined;
    const rawCause = (value as any).cause;
    const safeCause =
      rawCause !== undefined
        ? scrubErrorValue(rawCause, vault, recipient, visited, tenantId)
        : undefined;

    let extraChanged = false;
    const extraProps: Record<string, unknown> = {};
    for (const k of Object.keys(value)) {
      if (
        k === 'name' ||
        k === 'message' ||
        k === 'stack' ||
        k === 'issues' ||
        k === 'cause' ||
        FORBIDDEN_PROTO_KEYS.has(k)
      ) {
        continue;
      }
      const rawProp = (value as any)[k];
      const safeProp = scrubErrorValue(rawProp, vault, recipient, visited, tenantId);
      if (safeProp !== rawProp) extraChanged = true;
      extraProps[k] = safeProp;
    }

    if (
      safeMsg === rawMsg &&
      safeIssues === rawIssues &&
      safeCause === rawCause &&
      !extraChanged
    ) {
      return value;
    }
    return {
      name: value.name,
      message: safeMsg,
      ...(safeIssues !== undefined ? { issues: safeIssues } : {}),
      ...(safeCause !== undefined ? { cause: safeCause } : {}),
      ...extraProps,
    };
  }

  if (!isPlainObject(value)) {
    return value;
  }

  let changed = false;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    if (FORBIDDEN_PROTO_KEYS.has(k)) continue;
    const next = scrubErrorValue(v, vault, recipient, visited, tenantId);
    if (next !== v) changed = true;
    out[k] = next;
  }
  return changed ? out : value;
}

/**
 * Scrubs both known raw PII values registered in `vault` and Saudi PDPL free-text patterns
 * (or `pii_ref:` handles when `recipient === 'human'`) out of thrown error messages,
 * causes, custom fields, and details (`0.0 B` raw PII leaks).
 */
export function scrubErrorForVault<T>(
  err: T,
  vault: PiiSessionVault | undefined,
  recipient: 'ai' | 'human' | 'mcp' | 'uds' = 'ai',
  tenantId?: string
): T {
  if (!vault || err === null || err === undefined) {
    return err;
  }

  const visited = new WeakSet<object>();

  if (err instanceof TaacError) {
    const safeMsg = scrubStringForError(err.message, vault, recipient, tenantId);
    const safeDetails =
      err.details !== undefined
        ? scrubErrorValue(err.details, vault, recipient, visited, tenantId)
        : undefined;
    const rawCause = (err as any).cause;
    const safeCause =
      rawCause !== undefined
        ? scrubErrorValue(rawCause, vault, recipient, visited, tenantId)
        : undefined;
    if (safeMsg === err.message && safeDetails === err.details && safeCause === rawCause) {
      return err;
    }
    const nextErr = new TaacError(err.code, safeMsg, err.statusCode, safeDetails);
    if (safeCause !== undefined) {
      Object.defineProperty(nextErr, 'cause', {
        value: safeCause,
        writable: true,
        enumerable: false,
        configurable: true,
      });
    }
    return nextErr as unknown as T;
  }

  if (err instanceof Error) {
    const safeMsg = scrubStringForError(err.message, vault, recipient, tenantId);
    const rawIssues = (err as any).issues;
    const safeIssues = Array.isArray(rawIssues)
      ? scrubErrorValue(rawIssues, vault, recipient, visited, tenantId)
      : undefined;
    const rawCause = (err as any).cause;
    const safeCause =
      rawCause !== undefined
        ? scrubErrorValue(rawCause, vault, recipient, visited, tenantId)
        : undefined;

    let extraChanged = false;
    const extraEntries: Array<[string, unknown]> = [];
    for (const k of Object.keys(err)) {
      if (k === 'issues' || k === 'cause' || FORBIDDEN_PROTO_KEYS.has(k)) continue;
      const rawProp = (err as any)[k];
      const safeProp = scrubErrorValue(rawProp, vault, recipient, visited, tenantId);
      if (safeProp !== rawProp) extraChanged = true;
      extraEntries.push([k, safeProp]);
    }

    if (
      safeMsg === err.message &&
      safeIssues === rawIssues &&
      safeCause === rawCause &&
      !extraChanged
    ) {
      return err;
    }
    const safeErr = new Error(safeMsg);
    safeErr.name = err.name;
    if (typeof (err as any).code === 'string') (safeErr as any).code = (err as any).code;
    if (typeof (err as any).status === 'number') (safeErr as any).status = (err as any).status;
    if (typeof (err as any).statusCode === 'number') (safeErr as any).statusCode = (err as any).statusCode;
    if (safeIssues !== undefined) (safeErr as any).issues = safeIssues;
    if (safeCause !== undefined) {
      Object.defineProperty(safeErr, 'cause', {
        value: safeCause,
        writable: true,
        enumerable: false,
        configurable: true,
      });
    }
    for (const [k, safeVal] of extraEntries) {
      (safeErr as any)[k] = safeVal;
    }
    return safeErr as unknown as T;
  }

  if (typeof err === 'string') {
    return scrubStringForError(err, vault, recipient, tenantId) as unknown as T;
  }

  if (typeof err === 'object') {
    return scrubErrorValue(err, vault, recipient, visited, tenantId) as T;
  }

  return err;
}
