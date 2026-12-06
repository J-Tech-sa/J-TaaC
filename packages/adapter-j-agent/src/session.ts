// SPDX-License-Identifier: Apache-2.0
/**
 * J-Tech Tools-as-a-Core (J-TaaC) — Session Security & SignedSessionEnvelope
 *
 * Implements RFC 8785 JSON Canonicalization Scheme (JCS), constant-time HMAC-SHA256
 * verification over 32-byte Buffers, strict timestamp / clock-skew checks, and a sliding
 * memory-bounded NonceReplayCache rejecting replay attacks with ERR_REPLAYED_NONCE.
 */

import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  canonicalizeJson,
  TaacError,
  TAAC_ERROR_CODES,
  type ExecutionPlane,
  type Role,
} from '@j-tech-sa/taac';
import type {
  CompatibleSessionEnvelope,
  JAgentSessionEnvelopeInput,
  JAgentSessionEnvelopePayload,
  JAgentSignedSessionEnvelope,
  SessionEnvelopePayload,
  SignedSessionEnvelope,
  VerifiedSessionPayload,
} from './types.ts';

/**
 * Maximum permitted session envelope lifetime (`exp - iat`) in milliseconds (60 seconds).
 */
export const SESSION_TTL_MAX_MS = 60_000;

/**
 * Default allowed clock skew tolerance in milliseconds when validating `iat` and `exp` (5 seconds).
 */
export const CLOCK_SKEW_TOLERANCE_MS = 5_000;
const HEX_64_REGEX = /^[0-9a-f]{64}$/i;
const VALID_ROLES = new Set<Role>(['admin', 'team', 'user', 'auditor']);

function isPlainRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null && !Array.isArray(val);
}

function stripCallerCredentialsFromEnvelopeInput<T extends Record<string, unknown>>(payload: T): T {
  const { callerCredentials: _topCreds, metadata, ...rest } = payload;
  if (isPlainRecord(metadata) && 'callerCredentials' in metadata) {
    const { callerCredentials: _metaCreds, ...cleanMeta } = metadata;
    return { ...rest, metadata: cleanMeta } as unknown as T;
  }
  if ('callerCredentials' in payload) {
    return (metadata !== undefined ? { ...rest, metadata } : rest) as unknown as T;
  }
  return payload;
}

function assertNoEmbeddedCallerCredentials(payload: Record<string, unknown>): void {
  if ('callerCredentials' in payload && payload.callerCredentials !== undefined) {
    throw new TaacError(
      'ERR_SESSION_INVALID',
      'Ephemeral callerCredentials must not be embedded inside signed session envelope payloads',
      400
    );
  }
  if (
    isPlainRecord(payload.metadata) &&
    'callerCredentials' in payload.metadata &&
    payload.metadata.callerCredentials !== undefined
  ) {
    throw new TaacError(
      'ERR_SESSION_INVALID',
      'Ephemeral callerCredentials must not be embedded inside session payload.metadata',
      400
    );
  }
}

function toSecretBuffer(secret: string | Uint8Array): Buffer {
  if (!secret || secret.length === 0) {
    throw new TaacError('ERR_CRYPTO_INVALID_KEY', 'Secret must not be empty', 400);
  }
  return typeof secret === 'string' ? Buffer.from(secret, 'utf8') : Buffer.from(secret);
}

function toOptionalSecretBuffers(
  secrets: readonly (string | Uint8Array)[] | undefined
): Buffer[] {
  if (!Array.isArray(secrets) || secrets.length === 0) {
    return [];
  }
  const buffers: Buffer[] = [];
  for (const candidate of secrets) {
    if (
      (typeof candidate === 'string' && candidate.length > 0) ||
      (candidate instanceof Uint8Array && candidate.byteLength > 0)
    ) {
      buffers.push(
        typeof candidate === 'string'
          ? Buffer.from(candidate, 'utf8')
          : Buffer.from(candidate)
      );
    }
  }
  return buffers;
}

function verifyConstantTimeHmac(
  signingTarget: Record<string, unknown>,
  signature: string,
  secretBuf: Buffer,
  previousSecretBufs: readonly Buffer[] = []
): void {
  const canonicalBuf = Buffer.from(canonicalizeJson(signingTarget), 'utf8');
  const actualBuf = Buffer.from(signature, 'hex');
  if (actualBuf.length !== 32) {
    throw new TaacError(
      'ERR_SIGNATURE_INVALID',
      'Cryptographic signature verification failed',
      403
    );
  }

  const expectedPrimary = createHmac('sha256', secretBuf).update(canonicalBuf).digest();
  if (expectedPrimary.length === 32 && timingSafeEqual(actualBuf, expectedPrimary)) {
    return;
  }

  // Constant-time iteration across rotated previousSecrets on primary mismatch
  let matched = false;
  for (const prevBuf of previousSecretBufs) {
    const expectedPrev = createHmac('sha256', prevBuf).update(canonicalBuf).digest();
    if (expectedPrev.length === 32 && timingSafeEqual(actualBuf, expectedPrev)) {
      matched = true;
    }
  }

  if (!matched) {
    throw new TaacError(
      'ERR_SIGNATURE_INVALID',
      'Cryptographic signature verification failed',
      403
    );
  }
}

/**
 * Type guard checking whether an envelope uses J-Agent's nested `{ payload, signature }` wire shape.
 */
export function isJAgentSessionEnvelope(
  envelope: unknown
): envelope is JAgentSignedSessionEnvelope {
  return isPlainRecord(envelope) && 'payload' in envelope;
}

/**
 * Extracts the explicit plane declared inside a flat or nested session envelope, if present.
 */
export function getExplicitEnvelopePlane(
  envelope: CompatibleSessionEnvelope
): string | undefined {
  if (isJAgentSessionEnvelope(envelope)) {
    const rawPlane = isPlainRecord(envelope.payload) ? envelope.payload.plane : undefined;
    return typeof rawPlane === 'string' ? rawPlane : undefined;
  }
  const flatPlane = (envelope as unknown as Record<string, unknown>).plane;
  return typeof flatPlane === 'string' ? flatPlane : undefined;
}

/**
 * Memory-bounded sliding cache tracking cryptographic nonces to defeat replay attacks.
 * Uses bounded head pruning on Map insertion order and fails closed (429 ERR_NONCE_CACHE_SATURATED)
 * rather than evicting live unexpired nonces when capacity is saturated.
 */
export class NonceReplayCache {
  private readonly cache = new Map<string, number>();
  private readonly maxCapacity: number;

  /**
   * Creates a replay cache bounded to `maxCapacity` active nonces (default: 10,000).
   */
  constructor(maxCapacity = 10_000) {
    this.maxCapacity = maxCapacity;
  }

  /**
   * Checks whether a nonce has been seen. If fresh, records it with expiration.
   * If replayed while unexpired, throws TaacError with ERR_REPLAYED_NONCE.
   * If capacity is saturated with unexpired nonces, fails closed with 429 ERR_NONCE_CACHE_SATURATED.
   */
  checkAndRecord(nonce: string, expiresAtMs: number, nowMs: number = Date.now()): void {
    if (!nonce || typeof nonce !== 'string') {
      throw new TaacError('ERR_SESSION_INVALID', 'Nonce must be a non-empty string', 400);
    }

    this.pruneHeadBounded(nowMs, 64);

    const existingExp = this.cache.get(nonce);
    if (existingExp !== undefined) {
      if (nowMs <= existingExp) {
        throw new TaacError(
          'ERR_REPLAYED_NONCE',
          `ERR_REPLAYED_NONCE: Replay detected for nonce '${nonce}'`,
          403
        );
      }
      this.cache.delete(nonce);
    }

    if (this.cache.size >= this.maxCapacity) {
      this.pruneAllExpired(nowMs);
      if (this.cache.size >= this.maxCapacity) {
        throw new TaacError(
          'ERR_NONCE_CACHE_SATURATED',
          `Nonce replay cache capacity (${this.maxCapacity}) is saturated with unexpired nonces`,
          429
        );
      }
    }

    this.cache.set(nonce, expiresAtMs);
  }

  /**
   * Checks whether `nonce` is currently tracked as unexpired in the cache.
   */
  has(nonce: string, nowMs?: number): boolean {
    const exp = this.cache.get(nonce);
    if (exp === undefined) return false;
    if (nowMs !== undefined && nowMs > exp) {
      this.cache.delete(nonce);
      return false;
    }
    return true;
  }

  /**
   * Returns the number of currently stored nonce entries in the cache.
   */
  size(): number {
    return this.cache.size;
  }

  /**
   * Removes all tracked nonces from the replay cache.
   */
  clear(): void {
    this.cache.clear();
  }

  private pruneHeadBounded(nowMs: number, maxScan: number): void {
    let scanned = 0;
    for (const [nonce, exp] of this.cache.entries()) {
      if (nowMs > exp) {
        this.cache.delete(nonce);
      } else if (++scanned >= maxScan) {
        break;
      }
    }
  }

  private pruneAllExpired(nowMs: number): void {
    for (const [nonce, exp] of this.cache.entries()) {
      if (nowMs > exp) {
        this.cache.delete(nonce);
      }
    }
  }
}

/**
 * Synchronously computes HMAC-SHA256 signature and returns flat SignedSessionEnvelope.
 */
export function createSignedSessionEnvelopeSync(
  payload: SessionEnvelopePayload,
  secret: string | Uint8Array
): SignedSessionEnvelope {
  const secretBuf = toSecretBuffer(secret);
  const cleanPayload = stripCallerCredentialsFromEnvelopeInput(
    payload as unknown as Record<string, unknown>
  ) as unknown as SessionEnvelopePayload;
  const canonical = canonicalizeJson(cleanPayload);
  const signature = createHmac('sha256', secretBuf).update(Buffer.from(canonical, 'utf8')).digest('hex');
  return {
    ...cleanPayload,
    signature,
  };
}

/**
 * Asynchronously computes HMAC-SHA256 signature and returns flat SignedSessionEnvelope.
 */
export async function createSignedSessionEnvelope(
  payload: SessionEnvelopePayload,
  secret: string | Uint8Array
): Promise<SignedSessionEnvelope> {
  return createSignedSessionEnvelopeSync(payload, secret);
}

/**
 * Synchronously computes HMAC-SHA256 signature over RFC 8785 JCS of `payload`
 * and returns a J-Agent nested `v: 1` `JAgentSignedSessionEnvelope`.
 */
export function createJAgentSessionEnvelopeSync(
  payload: JAgentSessionEnvelopeInput,
  secret: string | Uint8Array
): JAgentSignedSessionEnvelope {
  const secretBuf = toSecretBuffer(secret);
  const cleanInput = stripCallerCredentialsFromEnvelopeInput(
    payload as unknown as Record<string, unknown>
  ) as unknown as JAgentSessionEnvelopeInput;
  const fullPayload: JAgentSessionEnvelopePayload = {
    ...cleanInput,
    v: 1,
  };
  const canonical = canonicalizeJson(fullPayload);
  const signature = createHmac('sha256', secretBuf).update(Buffer.from(canonical, 'utf8')).digest('hex');
  return {
    payload: fullPayload,
    signature,
  };
}

/**
 * Asynchronously computes HMAC-SHA256 signature and returns a J-Agent nested `v: 1` envelope.
 */
export async function createJAgentSessionEnvelope(
  payload: JAgentSessionEnvelopeInput,
  secret: string | Uint8Array
): Promise<JAgentSignedSessionEnvelope> {
  return createJAgentSessionEnvelopeSync(payload, secret);
}

/**
 * Options controlling signature, freshness, replay, and key-rotation verification of session envelopes.
 */
export interface VerifySessionOptions {
  readonly now?: number | undefined;
  readonly maxTtlMs?: number | undefined;
  readonly clockSkewToleranceMs?: number | undefined;
  readonly nonceCache?: NonceReplayCache | undefined;
  readonly defaultPlane?: ExecutionPlane | undefined;
  readonly previousSecrets?: readonly (string | Uint8Array)[] | undefined;
}

function validatePlaneValue(rawPlane: unknown, contextName: string): ExecutionPlane {
  if (rawPlane === 'plane-1' || (rawPlane !== 'plane-2' && rawPlane !== 'plane-3')) {
    throw TaacError.planeIsolationViolation(contextName, String(rawPlane));
  }
  return rawPlane;
}

function enforceFreshnessAndNonce(
  iat: number,
  exp: number,
  nonce: string,
  options: VerifySessionOptions
): void {
  const now = options.now ?? Date.now();
  const maxTtlMs = options.maxTtlMs ?? SESSION_TTL_MAX_MS;
  const clockSkewToleranceMs = options.clockSkewToleranceMs ?? CLOCK_SKEW_TOLERANCE_MS;

  if (!Number.isFinite(iat) || !Number.isFinite(exp) || exp - iat > maxTtlMs || exp < iat) {
    throw new TaacError(
      'ERR_SESSION_INVALID',
      `Session TTL (${exp - iat} ms) exceeds maximum allowed TTL of ${maxTtlMs} ms`,
      400
    );
  }

  if (iat > now + clockSkewToleranceMs) {
    throw new TaacError(
      'ERR_CLOCK_SKEW',
      `Session issued in the future (iat: ${iat}, now: ${now}, skew: ${iat - now} ms > ${clockSkewToleranceMs} ms)`,
      401
    );
  }

  if (exp <= now - clockSkewToleranceMs) {
    throw new TaacError(
      'ERR_SESSION_EXPIRED',
      `Session envelope has expired (exp: ${exp}, now: ${now})`,
      401
    );
  }

  if (options.nonceCache) {
    // Retain nonce until exp + clockSkewToleranceMs
    options.nonceCache.checkAndRecord(nonce, exp + clockSkewToleranceMs, now);
  }
}

/**
 * Validates cryptographic signature using constant-time timingSafeEqual over 32-byte buffers,
 * normalizes both flat J-TaaC `SignedSessionEnvelope` and nested J-Agent `v: 1` envelopes,
 * verifies TTL and clock skew boundaries, enforces 4-tier RBAC & Plane 1 isolation,
 * and registers nonce in replay cache.
 */
export function verifySignedSessionEnvelope(
  envelope: CompatibleSessionEnvelope,
  secret: string | Uint8Array,
  options: VerifySessionOptions = {}
): VerifiedSessionPayload {
  if (!isPlainRecord(envelope)) {
    throw new TaacError('ERR_SESSION_INVALID', 'Invalid session envelope: expected object', 400);
  }

  const secretBuf = toSecretBuffer(secret);
  const previousSecretBufs = toOptionalSecretBuffers(options.previousSecrets);

  // Branch B: J-Agent Nested v: 1 Wire Format `{ payload: { v: 1, sessionId, userId, userRole, tenantId, iat, exp, nonce, ... }, signature }`
  if ('payload' in envelope) {
    const topKeys = Object.keys(envelope);
    for (const k of topKeys) {
      if (k !== 'payload' && k !== 'signature') {
        throw new TaacError(
          'ERR_SIGNATURE_INVALID',
          `Unexpected top-level property '${k}' in nested session envelope`,
          403
        );
      }
    }

    const signature = envelope.signature;
    if (typeof signature !== 'string' || !HEX_64_REGEX.test(signature)) {
      throw new TaacError(
        'ERR_SIGNATURE_INVALID',
        'Invalid signature format: expected 64 hex characters',
        403
      );
    }

    const rawPayload = envelope.payload;
    if (!isPlainRecord(rawPayload)) {
      throw new TaacError(
        'ERR_SESSION_INVALID',
        'Invalid nested session envelope payload: expected object',
        400
      );
    }

    assertNoEmbeddedCallerCredentials(rawPayload);

    // 1. Constant-time HMAC-SHA256 verification over exact RFC 8785 JCS of `envelope.payload`
    verifyConstantTimeHmac(rawPayload, signature, secretBuf, previousSecretBufs);

    // 2. Version & Claim Normalization (`userId -> callerId`, `userRole -> callerRole`)
    if (rawPayload.v !== 1) {
      throw new TaacError(
        'ERR_SESSION_INVALID',
        `Unsupported nested session envelope version: expected v === 1, got ${String(rawPayload.v)}`,
        400
      );
    }

    if (
      rawPayload.userId !== undefined &&
      rawPayload.callerId !== undefined &&
      rawPayload.userId !== rawPayload.callerId
    ) {
      throw new TaacError(
        'ERR_SESSION_INVALID',
        'Conflicting userId and callerId claims in nested session envelope',
        400
      );
    }

    if (
      rawPayload.userRole !== undefined &&
      rawPayload.callerRole !== undefined &&
      rawPayload.userRole !== rawPayload.callerRole
    ) {
      throw new TaacError(
        'ERR_SESSION_INVALID',
        'Conflicting userRole and callerRole claims in nested session envelope',
        400
      );
    }

    const sessionId = typeof rawPayload.sessionId === 'string' ? rawPayload.sessionId : '';
    const tenantId = typeof rawPayload.tenantId === 'string' ? rawPayload.tenantId : '';
    const callerId =
      typeof rawPayload.userId === 'string'
        ? rawPayload.userId
        : typeof rawPayload.callerId === 'string'
          ? rawPayload.callerId
          : '';
    const rawRole =
      typeof rawPayload.userRole === 'string'
        ? rawPayload.userRole
        : typeof rawPayload.callerRole === 'string'
          ? rawPayload.callerRole
          : '';
    const iat = rawPayload.iat;
    const exp = rawPayload.exp;
    const nonce = typeof rawPayload.nonce === 'string' ? rawPayload.nonce : '';

    if (
      sessionId.trim().length === 0 ||
      tenantId.trim().length === 0 ||
      callerId.trim().length === 0 ||
      rawRole.trim().length === 0 ||
      typeof iat !== 'number' ||
      !Number.isFinite(iat) ||
      typeof exp !== 'number' ||
      !Number.isFinite(exp) ||
      nonce.trim().length === 0
    ) {
      throw new TaacError(
        'ERR_SESSION_INVALID',
        'Missing required nested session envelope payload fields',
        400
      );
    }

    if (!VALID_ROLES.has(rawRole as Role)) {
      throw new TaacError(
        TAAC_ERROR_CODES.ERR_RBAC_DENIED,
        `Invalid userRole '${rawRole}' in session envelope: expected admin, team, user, or auditor`,
        403
      );
    }

    const callerRole = rawRole as Role;
    const plane: ExecutionPlane =
      rawPayload.plane !== undefined
        ? validatePlaneValue(rawPayload.plane, 'session')
        : options.defaultPlane !== undefined
          ? validatePlaneValue(options.defaultPlane, 'session')
          : callerRole === 'admin' || callerRole === 'team'
            ? 'plane-2'
            : 'plane-3';

    // 3. Timestamp, TTL & Sliding Nonce Replay Defense
    enforceFreshnessAndNonce(iat, exp, nonce, options);

    return {
      sessionId,
      tenantId,
      callerId,
      callerRole,
      plane,
      iat,
      exp,
      nonce,
      ...(isPlainRecord(rawPayload.metadata) ? { metadata: rawPayload.metadata } : {}),
    };
  }

  // Branch A: J-TaaC Flat Wire Format `SignedSessionEnvelope`
  const { signature, ...payload } = envelope as SignedSessionEnvelope;

  if (typeof signature !== 'string' || !HEX_64_REGEX.test(signature)) {
    throw new TaacError(
      'ERR_SIGNATURE_INVALID',
      'Invalid signature format: expected 64 hex characters',
      403
    );
  }

  if (
    typeof payload.sessionId !== 'string' ||
    payload.sessionId.trim().length === 0 ||
    typeof payload.tenantId !== 'string' ||
    payload.tenantId.trim().length === 0 ||
    typeof payload.callerId !== 'string' ||
    payload.callerId.trim().length === 0 ||
    typeof payload.callerRole !== 'string' ||
    payload.callerRole.trim().length === 0 ||
    typeof payload.plane !== 'string' ||
    payload.plane.trim().length === 0 ||
    typeof payload.iat !== 'number' ||
    !Number.isFinite(payload.iat) ||
    typeof payload.exp !== 'number' ||
    !Number.isFinite(payload.exp) ||
    typeof payload.nonce !== 'string' ||
    payload.nonce.trim().length === 0 ||
    (payload.metadata !== undefined && !isPlainRecord(payload.metadata))
  ) {
    throw new TaacError(
      'ERR_SESSION_INVALID',
      'Missing or invalid required session envelope payload fields',
      400
    );
  }

  assertNoEmbeddedCallerCredentials(payload as unknown as Record<string, unknown>);

  // 1. Cryptographic Verification (constant-time over 32-byte buffers)
  verifyConstantTimeHmac(
    payload as unknown as Record<string, unknown>,
    signature,
    secretBuf,
    previousSecretBufs
  );

  // 2. Role & Plane Validation
  if (!VALID_ROLES.has(payload.callerRole)) {
    throw new TaacError(
      TAAC_ERROR_CODES.ERR_RBAC_DENIED,
      `Invalid callerRole '${String(payload.callerRole)}' in session envelope: expected admin, team, user, or auditor`,
      403
    );
  }

  validatePlaneValue(payload.plane, 'session');

  // 3. Timestamp, TTL & Sliding Nonce Replay Defense
  enforceFreshnessAndNonce(payload.iat, payload.exp, payload.nonce, options);

  return payload;
}

/**
 * Dual-format session envelope verifier alias accepting both flat J-TaaC and nested J-Agent v: 1 envelopes.
 */
export const verifySessionEnvelope = verifySignedSessionEnvelope;
