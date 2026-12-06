// SPDX-License-Identifier: Apache-2.0
/**
 * Node.js Native Implementation of CryptoProvider
 *
 * Utilizes node:crypto for maximum synchronous and asynchronous performance.
 */

import { createHash, createHmac, timingSafeEqual as nodeTimingSafeEqual } from 'node:crypto';
import type { CryptoProvider } from '../crypto/types.ts';
import { TaacError, TAAC_ERROR_CODES } from '../errors.ts';

function toBuffer(data: string | Uint8Array): Buffer {
  return typeof data === 'string' ? Buffer.from(data, 'utf8') : Buffer.from(data);
}

/** Node.js native `CryptoProvider` backed by `node:crypto` with synchronous SHA-256, HMAC, and constant-time equality. */
export class NodeCryptoProvider implements CryptoProvider {
  async sha256(data: string | Uint8Array): Promise<string> {
    return this.sha256Sync(data);
  }

  async hmacSha256(secret: string | Uint8Array, data: string | Uint8Array): Promise<string> {
    return this.hmacSha256Sync(secret, data);
  }

  timingSafeEqual(a: string | Uint8Array, b: string | Uint8Array): boolean {
    return this.timingSafeEqualSync(a, b);
  }

  sha256Sync(data: string | Uint8Array): string {
    return createHash('sha256').update(toBuffer(data)).digest('hex');
  }

  hmacSha256Sync(secret: string | Uint8Array, data: string | Uint8Array): string {
    if (!secret || secret.length === 0) {
      throw new TaacError(
        TAAC_ERROR_CODES.ERR_CRYPTO_INVALID_KEY,
        'Secret must not be empty',
        400
      );
    }
    return createHmac('sha256', toBuffer(secret)).update(toBuffer(data)).digest('hex');
  }

  timingSafeEqualSync(a: string | Uint8Array, b: string | Uint8Array): boolean {
    const bufA = toBuffer(a);
    const bufB = toBuffer(b);
    if (bufA.length !== bufB.length) {
      return false;
    }
    return nodeTimingSafeEqual(bufA, bufB);
  }
}
