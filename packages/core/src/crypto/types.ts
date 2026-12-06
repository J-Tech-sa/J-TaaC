// SPDX-License-Identifier: Apache-2.0
/**
 * J-TaaC Isomorphic Cryptography Contracts
 */

export interface CryptoProvider {
  /**
   * Computes SHA-256 digest of data, returned as lowercase hexadecimal string.
   */
  sha256(data: string | Uint8Array): Promise<string>;

  /**
   * Computes HMAC-SHA256 of data using secret, returned as lowercase hexadecimal string.
   * Throws TaacError (ERR_CRYPTO_INVALID_KEY: 400) if secret is empty.
   */
  hmacSha256(secret: string | Uint8Array, data: string | Uint8Array): Promise<string>;

  /**
   * Evaluates constant-time equality between two values to prevent timing attacks.
   */
  timingSafeEqual(a: string | Uint8Array, b: string | Uint8Array): boolean;
}

/** Signed claims payload embedded inside a `dryRunApprovalToken`. */
export interface DryRunApprovalPayload {
  tenantId: string;
  callerId: string;
  toolId: string;
  inputHash: string; // sha256(canonicalizeJson(canonicalInput))
  preconditionStateHash: string;
  expiresAtUnixMs: number;
  jti?: string | undefined;
}
