/**
 * Unit Tests for Isomorphic Cryptography & DryRunApprovalToken
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { WebCryptoProvider, timingSafeEqualPure } from '../src/crypto/web.ts';
import { NodeCryptoProvider } from '../src/node/crypto.ts';

// Ensure globalThis.crypto is initialized in Node.js test environment for WebCryptoProvider testing
if (!globalThis.crypto) {
  (globalThis as any).crypto = webcrypto;
}
import {
  createDryRunApprovalToken,
  verifyDryRunApprovalToken,
  computeInputHash,
  base64UrlEncode,
  base64UrlDecode,
} from '../src/crypto/token.ts';
import { TaacError, TAAC_ERROR_CODES } from '../src/errors.ts';
import type { DryRunApprovalPayload } from '../src/crypto/types.ts';

const webCrypto = new WebCryptoProvider();
const nodeCrypto = new NodeCryptoProvider();
const TEST_SECRET = 'sovereign-j-taac-test-secret-key-32b';

describe('Isomorphic Cryptography & Provider Parity', () => {
  describe('WebCryptoProvider', () => {
    test('computes SHA-256 hash', async () => {
      const hash = await webCrypto.sha256('hello J-TaaC');
      assert.equal(typeof hash, 'string');
      assert.equal(hash.length, 64);
      // SHA-256("hello J-TaaC") = 64-char hex
      assert.match(hash, /^[0-9a-f]{64}$/);
    });

    test('computes HMAC-SHA256 signature', async () => {
      const hmac = await webCrypto.hmacSha256(TEST_SECRET, 'payload-data');
      assert.equal(typeof hmac, 'string');
      assert.equal(hmac.length, 64);
      assert.match(hmac, /^[0-9a-f]{64}$/);
    });

    test('rejects empty secret in hmacSha256 with ERR_CRYPTO_INVALID_KEY', async () => {
      await assert.rejects(
        async () => webCrypto.hmacSha256('', 'payload-data'),
        (err: unknown) => {
          assert.ok(err instanceof TaacError);
          assert.equal(err.code, TAAC_ERROR_CODES.ERR_CRYPTO_INVALID_KEY);
          assert.equal(err.statusCode, 400);
          return true;
        }
      );
      await assert.rejects(
        async () => webCrypto.hmacSha256(new Uint8Array(0), 'payload-data'),
        (err: unknown) => {
          assert.ok(err instanceof TaacError);
          assert.equal(err.code, TAAC_ERROR_CODES.ERR_CRYPTO_INVALID_KEY);
          assert.equal(err.statusCode, 400);
          return true;
        }
      );
    });

    test('performs constant-time timing-safe comparison', () => {
      assert.equal(webCrypto.timingSafeEqual('abcd', 'abcd'), true);
      assert.equal(webCrypto.timingSafeEqual('abcd', 'abce'), false);
      assert.equal(webCrypto.timingSafeEqual('abcd', 'abc'), false);
    });

    test('timingSafeEqualPure bitwise comparison', () => {
      const encoder = new TextEncoder();
      const a = encoder.encode('alpha-bravo');
      const b = encoder.encode('alpha-bravo');
      const c = encoder.encode('alpha-charl');
      const d = encoder.encode('alpha');

      assert.equal(timingSafeEqualPure(a, b), true);
      assert.equal(timingSafeEqualPure(a, c), false);
      assert.equal(timingSafeEqualPure(a, d), false);
    });
  });

  describe('NodeCryptoProvider', () => {
    test('computes SHA-256 hash asynchronously and synchronously', async () => {
      const asyncHash = await nodeCrypto.sha256('hello J-TaaC');
      const syncHash = nodeCrypto.sha256Sync('hello J-TaaC');
      assert.equal(asyncHash, syncHash);
      assert.match(asyncHash, /^[0-9a-f]{64}$/);
    });

    test('computes HMAC-SHA256 signature asynchronously and synchronously', async () => {
      const asyncHmac = await nodeCrypto.hmacSha256(TEST_SECRET, 'payload-data');
      const syncHmac = nodeCrypto.hmacSha256Sync(TEST_SECRET, 'payload-data');
      assert.equal(asyncHmac, syncHmac);
      assert.match(asyncHmac, /^[0-9a-f]{64}$/);
    });

    test('rejects empty secret in hmacSha256 with ERR_CRYPTO_INVALID_KEY', async () => {
      await assert.rejects(
        async () => nodeCrypto.hmacSha256('', 'payload-data'),
        (err: unknown) => {
          assert.ok(err instanceof TaacError);
          assert.equal(err.code, TAAC_ERROR_CODES.ERR_CRYPTO_INVALID_KEY);
          assert.equal(err.statusCode, 400);
          return true;
        }
      );
      await assert.rejects(
        async () => nodeCrypto.hmacSha256(new Uint8Array(0), 'payload-data'),
        (err: unknown) => {
          assert.ok(err instanceof TaacError);
          assert.equal(err.code, TAAC_ERROR_CODES.ERR_CRYPTO_INVALID_KEY);
          assert.equal(err.statusCode, 400);
          return true;
        }
      );
      assert.throws(
        () => nodeCrypto.hmacSha256Sync('', 'payload-data'),
        (err: unknown) => {
          assert.ok(err instanceof TaacError);
          assert.equal(err.code, TAAC_ERROR_CODES.ERR_CRYPTO_INVALID_KEY);
          assert.equal(err.statusCode, 400);
          return true;
        }
      );
    });

    test('performs timing-safe comparison', () => {
      assert.equal(nodeCrypto.timingSafeEqual('sovereign', 'sovereign'), true);
      assert.equal(nodeCrypto.timingSafeEqual('sovereign', 'different'), false);
      assert.equal(nodeCrypto.timingSafeEqual('sovereign', 'sov'), false);
    });
  });

  describe('Cryptographic Parity Between Web and Node Providers', () => {
    test('produces identical SHA-256 digests across various inputs', async () => {
      const testCases = [
        '',
        'hello world',
        '{"sellerName":"J-Tech","vatNumber":"300000000000003"}',
        'المملكة العربية السعودية',
        '⚡🚀🎉',
      ];

      for (const item of testCases) {
        const webHash = await webCrypto.sha256(item);
        const nodeHash = await nodeCrypto.sha256(item);
        assert.equal(webHash, nodeHash, `SHA-256 parity failure for input: "${item}"`);
      }
    });

    test('produces identical HMAC-SHA256 digests across various secrets and data', async () => {
      const secrets = ['short', TEST_SECRET, 'مفتاح-سري-سيادي'];
      const payloads = ['sample payload', '{"id":123}', ''];

      for (const secret of secrets) {
        for (const payload of payloads) {
          const webHmac = await webCrypto.hmacSha256(secret, payload);
          const nodeHmac = await nodeCrypto.hmacSha256(secret, payload);
          assert.equal(webHmac, nodeHmac, `HMAC-SHA256 parity failure for secret "${secret}"`);
        }
      }
    });
  });
});

describe('Base64URL Utility', () => {
  test('encodes and decodes strings and buffers correctly', () => {
    const raw = 'Hello J-Tech / J-TaaC + World?';
    const encoded = base64UrlEncode(raw);
    assert.doesNotMatch(encoded, /[+/=]/);
    const decoded = base64UrlDecode(encoded);
    assert.equal(decoded, raw);
  });
});

describe('DryRunApprovalToken Lifecycle & Verification', () => {
  const basePayload: DryRunApprovalPayload = {
    tenantId: 'tenant-riyadh-01',
    callerId: 'caller-agent-77',
    toolId: 'finance.invoice.issue',
    inputHash: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    preconditionStateHash: 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90',
    expiresAtUnixMs: Date.now() + 60_000,
  };

  test('computeInputHash is deterministic regardless of key order', async () => {
    const input1 = { b: 2, a: 1, sub: { y: 'two', x: 'one' } };
    const input2 = { a: 1, b: 2, sub: { x: 'one', y: 'two' } };

    const hash1 = await computeInputHash(input1, webCrypto);
    const hash2 = await computeInputHash(input2, nodeCrypto);

    assert.equal(hash1, hash2);
    assert.match(hash1, /^[0-9a-f]{64}$/);
  });

  test('creates and verifies a valid token using WebCryptoProvider', async () => {
    const token = await createDryRunApprovalToken(basePayload, TEST_SECRET, webCrypto);
    assert.equal(typeof token, 'string');
    assert.ok(token.includes('.'));

    const verified = await verifyDryRunApprovalToken(token, basePayload, TEST_SECRET, webCrypto);
    assert.deepEqual(verified, basePayload);
  });

  test('creates and verifies a valid token using NodeCryptoProvider', async () => {
    const token = await createDryRunApprovalToken(basePayload, TEST_SECRET, nodeCrypto);
    const verified = await verifyDryRunApprovalToken(token, basePayload, TEST_SECRET, nodeCrypto);
    assert.deepEqual(verified, basePayload);
  });

  test('cross-provider verification: WebCrypto created -> NodeCrypto verified', async () => {
    const token = await createDryRunApprovalToken(basePayload, TEST_SECRET, webCrypto);
    const verified = await verifyDryRunApprovalToken(token, basePayload, TEST_SECRET, nodeCrypto);
    assert.deepEqual(verified, basePayload);
  });

  test('cross-provider verification: NodeCrypto created -> WebCrypto verified', async () => {
    const token = await createDryRunApprovalToken(basePayload, TEST_SECRET, nodeCrypto);
    const verified = await verifyDryRunApprovalToken(token, basePayload, TEST_SECRET, webCrypto);
    assert.deepEqual(verified, basePayload);
  });

  test('rejects tampered signature with ERR_DRYRUN_TOKEN_INVALID', async () => {
    const token = await createDryRunApprovalToken(basePayload, TEST_SECRET, webCrypto);
    const parts = token.split('.');
    const tamperedToken = `${parts[0]}.0000000000000000000000000000000000000000000000000000000000000000`;

    await assert.rejects(
      async () => verifyDryRunApprovalToken(tamperedToken, basePayload, TEST_SECRET, webCrypto),
      (err: unknown) => {
        assert.ok(err instanceof TaacError);
        assert.equal(err.code, TAAC_ERROR_CODES.ERR_DRYRUN_TOKEN_INVALID);
        assert.equal(err.statusCode, 403);
        return true;
      }
    );
  });

  test('rejects tampered payload content with ERR_DRYRUN_TOKEN_INVALID', async () => {
    const token = await createDryRunApprovalToken(basePayload, TEST_SECRET, webCrypto);
    const parts = token.split('.');
    const payload = JSON.parse(base64UrlDecode(parts[0]!));
    payload.callerId = 'attacker-evil-id';
    const tamperedPayloadStr = base64UrlEncode(JSON.stringify(payload));
    const tamperedToken = `${tamperedPayloadStr}.${parts[1]}`;

    await assert.rejects(
      async () => verifyDryRunApprovalToken(tamperedToken, basePayload, TEST_SECRET, webCrypto),
      (err: unknown) => {
        assert.ok(err instanceof TaacError);
        assert.equal(err.code, TAAC_ERROR_CODES.ERR_DRYRUN_TOKEN_INVALID);
        return true;
      }
    );
  });

  test('rejects token signed with incorrect secret', async () => {
    const token = await createDryRunApprovalToken(basePayload, TEST_SECRET, webCrypto);
    await assert.rejects(
      async () => verifyDryRunApprovalToken(token, basePayload, 'wrong-secret-key', webCrypto),
      (err: unknown) => {
        assert.ok(err instanceof TaacError);
        assert.equal(err.code, TAAC_ERROR_CODES.ERR_DRYRUN_TOKEN_INVALID);
        return true;
      }
    );
  });

  test('rejects malformed token strings', async () => {
    const malformed = ['', 'no-dot-here', 'a.b.c', 'invalid-base64.sig'];
    for (const bad of malformed) {
      await assert.rejects(
        async () => verifyDryRunApprovalToken(bad, basePayload, TEST_SECRET, webCrypto),
        (err: unknown) => {
          assert.ok(err instanceof TaacError);
          assert.equal(err.code, TAAC_ERROR_CODES.ERR_DRYRUN_TOKEN_INVALID);
          return true;
        }
      );
    }
  });

  test('rejects expired token with ERR_DRYRUN_TOKEN_EXPIRED', async () => {
    const expiredPayload: DryRunApprovalPayload = {
      ...basePayload,
      expiresAtUnixMs: 1_000_000, // far in the past
    };
    const token = await createDryRunApprovalToken(expiredPayload, TEST_SECRET, webCrypto);

    await assert.rejects(
      async () =>
        verifyDryRunApprovalToken(
          token,
          { ...expiredPayload, nowUnixMs: 2_000_000 },
          TEST_SECRET,
          webCrypto
        ),
      (err: unknown) => {
        assert.ok(err instanceof TaacError);
        assert.equal(err.code, TAAC_ERROR_CODES.ERR_DRYRUN_TOKEN_EXPIRED);
        assert.equal(err.statusCode, 401);
        return true;
      }
    );
  });

  test('rejects tenantId mismatch with ERR_DRYRUN_INPUT_MISMATCH', async () => {
    const token = await createDryRunApprovalToken(basePayload, TEST_SECRET, webCrypto);
    await assert.rejects(
      async () =>
        verifyDryRunApprovalToken(
          token,
          { ...basePayload, tenantId: 'different-tenant' },
          TEST_SECRET,
          webCrypto
        ),
      (err: unknown) => {
        assert.ok(err instanceof TaacError);
        assert.equal(err.code, TAAC_ERROR_CODES.ERR_DRYRUN_INPUT_MISMATCH);
        assert.equal(err.statusCode, 403);
        return true;
      }
    );
  });

  test('rejects toolId mismatch with ERR_DRYRUN_INPUT_MISMATCH', async () => {
    const token = await createDryRunApprovalToken(basePayload, TEST_SECRET, webCrypto);
    await assert.rejects(
      async () =>
        verifyDryRunApprovalToken(
          token,
          { ...basePayload, toolId: 'other.tool.id' },
          TEST_SECRET,
          webCrypto
        ),
      (err: unknown) => {
        assert.ok(err instanceof TaacError);
        assert.equal(err.code, TAAC_ERROR_CODES.ERR_DRYRUN_INPUT_MISMATCH);
        return true;
      }
    );
  });

  test('rejects parameter swap (inputHash mismatch) with ERR_DRYRUN_INPUT_MISMATCH', async () => {
    const token = await createDryRunApprovalToken(basePayload, TEST_SECRET, webCrypto);
    const swappedInputHash = '1111111111111111111111111111111111111111111111111111111111111111';

    await assert.rejects(
      async () =>
        verifyDryRunApprovalToken(
          token,
          { ...basePayload, inputHash: swappedInputHash },
          TEST_SECRET,
          webCrypto
        ),
      (err: unknown) => {
        assert.ok(err instanceof TaacError);
        assert.equal(err.code, TAAC_ERROR_CODES.ERR_DRYRUN_INPUT_MISMATCH);
        assert.equal(err.statusCode, 403);
        return true;
      }
    );
  });

  test('rejects TOCTOU state drift (preconditionStateHash mismatch) with ERR_DRYRUN_STATE_DRIFT (HTTP 409)', async () => {
    const token = await createDryRunApprovalToken(basePayload, TEST_SECRET, webCrypto);
    const driftedStateHash = 'ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff';

    await assert.rejects(
      async () =>
        verifyDryRunApprovalToken(
          token,
          { ...basePayload, preconditionStateHash: driftedStateHash },
          TEST_SECRET,
          webCrypto
        ),
      (err: unknown) => {
        assert.ok(err instanceof TaacError);
        assert.equal(err.code, TAAC_ERROR_CODES.ERR_DRYRUN_STATE_DRIFT);
        assert.equal(err.statusCode, 409);
        return true;
      }
    );
  });

  test('rejects empty secret in createDryRunApprovalToken and verifyDryRunApprovalToken', async () => {
    await assert.rejects(
      async () => createDryRunApprovalToken(basePayload, '', webCrypto),
      (err: unknown) => {
        assert.ok(err instanceof TaacError);
        assert.equal(err.code, TAAC_ERROR_CODES.ERR_CRYPTO_INVALID_KEY);
        assert.equal(err.statusCode, 400);
        return true;
      }
    );
    const token = await createDryRunApprovalToken(basePayload, TEST_SECRET, webCrypto);
    await assert.rejects(
      async () => verifyDryRunApprovalToken(token, basePayload, '', webCrypto),
      (err: unknown) => {
        assert.ok(err instanceof TaacError);
        assert.equal(err.code, TAAC_ERROR_CODES.ERR_CRYPTO_INVALID_KEY);
        assert.equal(err.statusCode, 400);
        return true;
      }
    );
  });

  test('rejects token with injected unauthorized fields with ERR_DRYRUN_TOKEN_INVALID', async () => {
    const token = await createDryRunApprovalToken(basePayload, TEST_SECRET, webCrypto);
    const [encodedPayload, signature] = token.split('.');
    const decoded = JSON.parse(base64UrlDecode(encodedPayload!));
    decoded.injectedAdmin = true;
    decoded.role = 'admin';
    const tamperedPayloadStr = base64UrlEncode(JSON.stringify(decoded));
    const tamperedToken = `${tamperedPayloadStr}.${signature}`;

    await assert.rejects(
      async () => verifyDryRunApprovalToken(tamperedToken, basePayload, TEST_SECRET, webCrypto),
      (err: unknown) => {
        assert.ok(err instanceof TaacError);
        assert.equal(err.code, TAAC_ERROR_CODES.ERR_DRYRUN_TOKEN_INVALID);
        assert.equal(err.statusCode, 403);
        return true;
      }
    );
  });

  test('rejects token payload with non-canonical formatting', async () => {
    const token = await createDryRunApprovalToken(basePayload, TEST_SECRET, webCrypto);
    const [encodedPayload, signature] = token.split('.');
    const decoded = JSON.parse(base64UrlDecode(encodedPayload!));
    // Non-canonical JSON with extra whitespace
    const nonCanonicalStr = base64UrlEncode(JSON.stringify(decoded, null, 2));
    const tamperedToken = `${nonCanonicalStr}.${signature}`;

    await assert.rejects(
      async () => verifyDryRunApprovalToken(tamperedToken, basePayload, TEST_SECRET, webCrypto),
      (err: unknown) => {
        assert.ok(err instanceof TaacError);
        assert.equal(err.code, TAAC_ERROR_CODES.ERR_DRYRUN_TOKEN_INVALID);
        assert.equal(err.statusCode, 403);
        return true;
      }
    );
  });

  test('returns frozen sanitized object with strictly 6 fields from verifyDryRunApprovalToken', async () => {
    const token = await createDryRunApprovalToken(basePayload, TEST_SECRET, webCrypto);
    const verified = await verifyDryRunApprovalToken(token, basePayload, TEST_SECRET, webCrypto);
    assert.ok(Object.isFrozen(verified));
    assert.equal(Object.keys(verified).length, 6);
    assert.deepEqual(Object.keys(verified).sort(), [
      'callerId',
      'expiresAtUnixMs',
      'inputHash',
      'preconditionStateHash',
      'tenantId',
      'toolId',
    ]);
  });
});
