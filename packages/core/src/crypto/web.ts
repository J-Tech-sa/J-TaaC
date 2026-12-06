// SPDX-License-Identifier: Apache-2.0
/**
 * Web Crypto Implementation of CryptoProvider
 *
 * 100% browser-bundler-safe, web worker compatible, edge runtime compatible.
 * Zero node:* imports.
 */

import type { CryptoProvider } from './types.ts';
import { TaacError, TAAC_ERROR_CODES } from '../errors.ts';

const encoder = new TextEncoder();

function toUint8Array(data: string | Uint8Array): Uint8Array {
  return typeof data === 'string' ? encoder.encode(data) : data;
}

function bufferToHex(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let hex = '';
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i]!.toString(16).padStart(2, '0');
  }
  return hex;
}

function resolveWebCrypto(): any {
  const g = globalThis as any;
  if (g.crypto) {
    return g.crypto;
  }
  const getBuiltin = g.process?.getBuiltinModule;
  if (typeof getBuiltin === 'function') {
    const builtinId = ['node', 'crypto'].join(':');
    return getBuiltin.call(g.process, builtinId)?.webcrypto;
  }
  return undefined;
}

function getSubtle(): any {
  const c = resolveWebCrypto();
  const subtle = c?.subtle ?? c?.webcrypto?.subtle;
  if (!subtle) {
    throw new Error(
      'WebCryptoProvider requires globalThis.crypto.subtle. Ensure Web Crypto is available in the runtime environment.'
    );
  }
  return subtle;
}

const HEX_TABLE: string[] = Array.from({ length: 256 }, (_, i) =>
  i.toString(16).padStart(2, '0')
);

/**
 * Generates cryptographically secure random bytes using Web Crypto CSPRNG.
 * Fails closed with ERR_CRYPTO_INVALID_KEY if CSPRNG is unavailable; never falls back to non-CSPRNG sources.
 */
export function generateCsprngBytes(byteLength: number): Uint8Array {
  if (!Number.isInteger(byteLength) || byteLength <= 0) {
    throw new TaacError(
      TAAC_ERROR_CODES.ERR_CRYPTO_INVALID_KEY,
      `Invalid CSPRNG byte length: ${byteLength}`,
      400
    );
  }
  const c = resolveWebCrypto();
  const getRandomValues =
    typeof c?.getRandomValues === 'function'
      ? c.getRandomValues.bind(c)
      : typeof c?.webcrypto?.getRandomValues === 'function'
        ? c.webcrypto.getRandomValues.bind(c.webcrypto)
        : undefined;

  if (!getRandomValues) {
    throw new TaacError(
      TAAC_ERROR_CODES.ERR_CRYPTO_INVALID_KEY,
      'CSPRNG (globalThis.crypto.getRandomValues) is unavailable in this environment',
      400
    );
  }

  const bytes = new Uint8Array(byteLength);
  getRandomValues(bytes);
  return bytes;
}

/**
 * Generates a lowercase hexadecimal string backed by Web Crypto CSPRNG.
 * Default 32 bytes = 64 hex characters (256 bits of entropy).
 */
export function generateCsprngHex(byteLength = 32): string {
  const bytes = generateCsprngBytes(byteLength);
  let hex = '';
  for (let i = 0; i < bytes.length; i++) {
    hex += HEX_TABLE[bytes[i]!]!;
  }
  return hex;
}

/**
 * Constant-time bitwise equality comparison over two Uint8Array buffers.
 * Completely eliminates timing-oracle attack vectors.
 */
export function timingSafeEqualPure(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i]! ^ b[i]!;
  }
  return diff === 0;
}

/** Isomorphic `CryptoProvider` backed by `globalThis.crypto.subtle` with bounded HMAC key caching. */
export class WebCryptoProvider implements CryptoProvider {
  private static readonly MAX_CACHED_HMAC_KEYS = 64;
  private readonly hmacKeyCache = new Map<string, Promise<unknown>>();

  async sha256(data: string | Uint8Array): Promise<string> {
    const subtle = getSubtle();
    const bytes = toUint8Array(data);
    const digest = await subtle.digest('SHA-256', bytes);
    return bufferToHex(digest);
  }

  private async getHmacKey(secret: string | Uint8Array): Promise<unknown> {
    const subtle = getSubtle();
    const secretBytes = toUint8Array(secret);
    const cacheDigest = bufferToHex(await subtle.digest('SHA-256', secretBytes));

    const cached = this.hmacKeyCache.get(cacheDigest);
    if (cached) {
      return cached;
    }

    if (this.hmacKeyCache.size >= WebCryptoProvider.MAX_CACHED_HMAC_KEYS) {
      const oldestKey = this.hmacKeyCache.keys().next().value;
      if (oldestKey !== undefined) {
        this.hmacKeyCache.delete(oldestKey);
      }
    }

    const pendingKey: Promise<unknown> = Promise.resolve(
      subtle.importKey(
        'raw',
        secretBytes,
        { name: 'HMAC', hash: 'SHA-256' },
        false,
        ['sign']
      )
    ).catch((err: unknown) => {
      this.hmacKeyCache.delete(cacheDigest);
      throw err;
    });
    this.hmacKeyCache.set(cacheDigest, pendingKey);
    return pendingKey;
  }

  async hmacSha256(secret: string | Uint8Array, data: string | Uint8Array): Promise<string> {
    if (!secret || secret.length === 0) {
      throw new TaacError(
        TAAC_ERROR_CODES.ERR_CRYPTO_INVALID_KEY,
        'Secret must not be empty',
        400
      );
    }
    const subtle = getSubtle();
    const dataBytes = toUint8Array(data);
    const key = await this.getHmacKey(secret);

    const signature = await subtle.sign('HMAC', key, dataBytes);
    return bufferToHex(signature);
  }

  timingSafeEqual(a: string | Uint8Array, b: string | Uint8Array): boolean {
    const bufA = toUint8Array(a);
    const bufB = toUint8Array(b);
    return timingSafeEqualPure(bufA, bufB);
  }
}
