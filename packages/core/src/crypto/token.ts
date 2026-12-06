// SPDX-License-Identifier: Apache-2.0
/**
 * J-TaaC Cryptographic Dry-Run Approval Token
 *
 * Implements tamper-evident tokens binding:
 * (tenantId, callerId, toolId, inputHash, preconditionStateHash, expiresAtUnixMs)
 *
 * Enforces TOCTOU state-drift defense (ERR_DRYRUN_STATE_DRIFT: 409)
 * and parameter-swap defense (ERR_DRYRUN_INPUT_MISMATCH: 403).
 */

import { canonicalizeJson } from '../jcs.ts';
import { TaacError, TAAC_ERROR_CODES } from '../errors.ts';
import { WebCryptoProvider } from './web.ts';
import type { CryptoProvider, DryRunApprovalPayload } from './types.ts';

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const DEFAULT_HASHER_CRYPTO = new WebCryptoProvider();

/** Options for `createCanonicalStateHasher` configuring state snapshotting, revisions, and hashing. */
export interface CanonicalStateHasherOptions<TInput = unknown> {
  snapshotState: (input: TInput) => unknown | Promise<unknown>;
  getRevisionHash?: (() => string | undefined | Promise<string | undefined>) | undefined;
  crypto?: CryptoProvider | undefined;
}

/**
 * Creates a deterministic, isomorphic TOCTOU state hasher that hashes
 * `canonicalizeJson({ input, storeState: await snapshotState(input), revisionHash: await getRevisionHash?.() })`
 * via `crypto.sha256` (defaulting to `WebCryptoProvider`).
 */
export function createCanonicalStateHasher<TInput = unknown>(
  options: CanonicalStateHasherOptions<TInput>
): (input: TInput) => Promise<string> {
  if (!options || typeof options.snapshotState !== 'function') {
    throw new TaacError(
      TAAC_ERROR_CODES.ERR_INPUT_VALIDATION_FAILED,
      'createCanonicalStateHasher requires a snapshotState(input) function',
      400
    );
  }
  const crypto = options.crypto ?? DEFAULT_HASHER_CRYPTO;
  return async (input: TInput): Promise<string> => {
    const storeState = await options.snapshotState(input);
    const revisionHash = await options.getRevisionHash?.();
    const canonical =
      canonicalizeJson({
        input,
        storeState,
        revisionHash,
      }) ?? 'null';
    return crypto.sha256(canonical);
  };
}

export function base64UrlEncode(input: string | Uint8Array): string {
  const bytes = typeof input === 'string' ? encoder.encode(input) : input;
  let binary = '';
  const len = bytes.byteLength;
  for (let i = 0; i < len; i++) {
    binary += String.fromCharCode(bytes[i]!);
  }
  const base64 = btoa(binary);
  return base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function base64UrlDecode(input: string): string {
  let base64 = input.replace(/-/g, '+').replace(/_/g, '/');
  while (base64.length % 4 !== 0) {
    base64 += '=';
  }
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return decoder.decode(bytes);
}

/**
 * Computes canonical input hash: sha256(canonicalizeJson(input) ?? 'null').
 */
export async function computeInputHash(input: unknown, crypto: CryptoProvider): Promise<string> {
  const canonical = canonicalizeJson(input) ?? 'null';
  return crypto.sha256(canonical);
}

const ALLOWED_TOKEN_PAYLOAD_KEYS = new Set([
  'tenantId',
  'callerId',
  'toolId',
  'inputHash',
  'preconditionStateHash',
  'expiresAtUnixMs',
  'jti',
]);

/**
 * Generates a signed DryRunApprovalToken.
 */
export async function createDryRunApprovalToken(
  payload: DryRunApprovalPayload,
  secret: string | Uint8Array,
  crypto: CryptoProvider
): Promise<string> {
  if (!secret || secret.length === 0) {
    throw new TaacError(
      TAAC_ERROR_CODES.ERR_CRYPTO_INVALID_KEY,
      'Secret must not be empty',
      400
    );
  }

  const canonicalPayload = canonicalizeJson({
    callerId: payload.callerId,
    expiresAtUnixMs: payload.expiresAtUnixMs,
    inputHash: payload.inputHash,
    ...(payload.jti !== undefined ? { jti: payload.jti } : {}),
    preconditionStateHash: payload.preconditionStateHash,
    tenantId: payload.tenantId,
    toolId: payload.toolId,
  });

  const signature = await crypto.hmacSha256(secret, canonicalPayload);
  const encodedPayload = base64UrlEncode(canonicalPayload);
  return `${encodedPayload}.${signature}`;
}

/** Expected claim values verified against a decoded `dryRunApprovalToken`. */
export interface VerifyDryRunTokenExpected {
  tenantId?: string | undefined;
  callerId?: string | undefined;
  toolId?: string | undefined;
  inputHash?: string | undefined;
  preconditionStateHash?: string | undefined;
  expiresAtUnixMs?: number | undefined;
  jti?: string | undefined;
  nowUnixMs?: number | undefined;
}

/**
 * Verifies a DryRunApprovalToken against secret (plus optional previousSecrets for rolling key rotation),
 * signature, expiration, and expected parameters. Fails closed with typed TaacError on any discrepancy.
 */
export async function verifyDryRunApprovalToken(
  token: string,
  expected: VerifyDryRunTokenExpected,
  secret: string | Uint8Array,
  crypto: CryptoProvider,
  previousSecrets?: readonly (string | Uint8Array)[] | undefined
): Promise<DryRunApprovalPayload> {
  if (!secret || secret.length === 0) {
    throw new TaacError(
      TAAC_ERROR_CODES.ERR_CRYPTO_INVALID_KEY,
      'Secret must not be empty',
      400
    );
  }

  if (!token || typeof token !== 'string') {
    throw new TaacError(TAAC_ERROR_CODES.ERR_DRYRUN_TOKEN_INVALID, 'Token must be a non-empty string', 403);
  }

  const parts = token.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    throw new TaacError(TAAC_ERROR_CODES.ERR_DRYRUN_TOKEN_INVALID, 'Malformed dry-run approval token format', 403);
  }

  const [encodedPayload, signature] = parts as [string, string];

  let payload: DryRunApprovalPayload;
  try {
    const payloadJson = base64UrlDecode(encodedPayload);
    payload = JSON.parse(payloadJson);
  } catch (err) {
    throw new TaacError(TAAC_ERROR_CODES.ERR_DRYRUN_TOKEN_INVALID, 'Failed to decode token payload', 403, err);
  }

  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new TaacError(
      TAAC_ERROR_CODES.ERR_DRYRUN_TOKEN_INVALID,
      'Invalid dry-run approval token payload format',
      403
    );
  }

  // Strict Key Validation: ensure payload contains ONLY the 6 core keys plus optional 'jti'
  const payloadKeys = Object.keys(payload);
  if (
    payloadKeys.length < 6 ||
    payloadKeys.length > 7 ||
    payloadKeys.some((k) => !ALLOWED_TOKEN_PAYLOAD_KEYS.has(k))
  ) {
    throw new TaacError(
      TAAC_ERROR_CODES.ERR_DRYRUN_TOKEN_INVALID,
      'Unrecognized or extra keys in dry-run approval token payload',
      403
    );
  }

  if (
    typeof payload.tenantId !== 'string' ||
    typeof payload.callerId !== 'string' ||
    typeof payload.toolId !== 'string' ||
    typeof payload.inputHash !== 'string' ||
    typeof payload.preconditionStateHash !== 'string' ||
    typeof payload.expiresAtUnixMs !== 'number' ||
    (Object.hasOwn(payload, 'jti') &&
      (typeof payload.jti !== 'string' || payload.jti.length === 0))
  ) {
    throw new TaacError(
      TAAC_ERROR_CODES.ERR_DRYRUN_TOKEN_INVALID,
      'Incomplete dry-run approval token payload structure',
      403
    );
  }

  // Exact Canonical Match: assert encodedPayload === base64UrlEncode(canonicalPayload)
  const canonicalPayload = canonicalizeJson({
    callerId: payload.callerId,
    expiresAtUnixMs: payload.expiresAtUnixMs,
    inputHash: payload.inputHash,
    ...(payload.jti !== undefined ? { jti: payload.jti } : {}),
    preconditionStateHash: payload.preconditionStateHash,
    tenantId: payload.tenantId,
    toolId: payload.toolId,
  });

  if (encodedPayload !== base64UrlEncode(canonicalPayload)) {
    throw new TaacError(
      TAAC_ERROR_CODES.ERR_DRYRUN_TOKEN_INVALID,
      'Dry-run approval token payload is not in exact canonical format',
      403
    );
  }

  const candidateSecrets: (string | Uint8Array)[] = [secret];
  if (Array.isArray(previousSecrets)) {
    for (const prev of previousSecrets) {
      if (
        (typeof prev === 'string' && prev.length > 0) ||
        (prev instanceof Uint8Array && prev.byteLength > 0)
      ) {
        candidateSecrets.push(prev);
      }
    }
  }

  let signatureMatches = false;
  for (const candidateSecret of candidateSecrets) {
    const expectedSignature = await crypto.hmacSha256(candidateSecret, canonicalPayload);
    if (
      crypto.timingSafeEqual(signature, expectedSignature) ||
      crypto.timingSafeEqual(signature, base64UrlEncode(expectedSignature))
    ) {
      signatureMatches = true;
      break;
    }
  }

  if (!signatureMatches) {
    throw new TaacError(
      TAAC_ERROR_CODES.ERR_DRYRUN_TOKEN_INVALID,
      'Invalid dry-run approval token cryptographic signature',
      403
    );
  }

  const now = expected.nowUnixMs ?? Date.now();
  if (now > payload.expiresAtUnixMs) {
    throw new TaacError(
      TAAC_ERROR_CODES.ERR_DRYRUN_TOKEN_EXPIRED,
      `Dry-run approval token expired at ${payload.expiresAtUnixMs} (current: ${now})`,
      401
    );
  }

  // Enforce parameter match (prevent parameter swapping)
  if (expected.tenantId !== undefined && expected.tenantId !== payload.tenantId) {
    throw new TaacError(
      TAAC_ERROR_CODES.ERR_DRYRUN_INPUT_MISMATCH,
      `Tenant ID mismatch: expected '${expected.tenantId}', token contains '${payload.tenantId}'`,
      403
    );
  }

  if (expected.callerId !== undefined && expected.callerId !== payload.callerId) {
    throw new TaacError(
      TAAC_ERROR_CODES.ERR_DRYRUN_INPUT_MISMATCH,
      `Caller ID mismatch: expected '${expected.callerId}', token contains '${payload.callerId}'`,
      403
    );
  }

  if (expected.toolId !== undefined && expected.toolId !== payload.toolId) {
    throw new TaacError(
      TAAC_ERROR_CODES.ERR_DRYRUN_INPUT_MISMATCH,
      `Tool ID mismatch: expected '${expected.toolId}', token contains '${payload.toolId}'`,
      403
    );
  }

  if (expected.inputHash !== undefined && expected.inputHash !== payload.inputHash) {
    throw new TaacError(
      TAAC_ERROR_CODES.ERR_DRYRUN_INPUT_MISMATCH,
      `Input hash mismatch: expected '${expected.inputHash}', token contains '${payload.inputHash}'`,
      403
    );
  }

  if (expected.jti !== undefined && expected.jti !== payload.jti) {
    throw new TaacError(
      TAAC_ERROR_CODES.ERR_DRYRUN_TOKEN_INVALID,
      'Dry-run approval token jti mismatch',
      403
    );
  }

  // Enforce TOCTOU state hash match
  if (
    expected.preconditionStateHash !== undefined &&
    expected.preconditionStateHash !== payload.preconditionStateHash
  ) {
    throw new TaacError(
      TAAC_ERROR_CODES.ERR_DRYRUN_STATE_DRIFT,
      `Precondition state drift detected: current state hash '${expected.preconditionStateHash}' differs from dry-run preview state hash '${payload.preconditionStateHash}'`,
      409
    );
  }

  // Sanitized Return: return a frozen clean object containing strictly the 6 core fields + optional jti
  return Object.freeze({
    tenantId: payload.tenantId,
    callerId: payload.callerId,
    toolId: payload.toolId,
    inputHash: payload.inputHash,
    preconditionStateHash: payload.preconditionStateHash,
    expiresAtUnixMs: payload.expiresAtUnixMs,
    ...(payload.jti !== undefined ? { jti: payload.jti } : {}),
  });
}
