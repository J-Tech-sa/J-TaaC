/**
 * J-TaaC SignedSessionEnvelope & Cryptographic Freshness Test Suite
 *
 * Verifies:
 * - RFC 8785 JSON Canonicalization Scheme (JCS)
 * - 32-byte constant-time HMAC-SHA256 verification
 * - Cryptographic tampering detection across all payload fields
 * - TTL <= 60_000 ms limit and negative TTL rejection
 * - 5_000 ms clock-skew boundary enforcement
 * - Sliding NonceReplayCache replay defense (ERR_REPLAYED_NONCE)
 * - Nonce cache memory capacity and TTL pruning
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { TaacError } from '@j-tech-sa/taac';
import {
  createSignedSessionEnvelope,
  createSignedSessionEnvelopeSync,
  verifySignedSessionEnvelope,
  NonceReplayCache,
  SESSION_TTL_MAX_MS,
  CLOCK_SKEW_TOLERANCE_MS,
} from '../src/session.ts';
import type { SessionEnvelopePayload } from '../src/types.ts';

describe('SignedSessionEnvelope & Security Engine', () => {
  const secret = 'super-secret-system-key-for-uds-bridge-2026';

  function createValidPayload(overrides: Partial<SessionEnvelopePayload> = {}): SessionEnvelopePayload {
    const now = Date.now();
    return {
      sessionId: `sess-${randomUUID()}`,
      tenantId: 'tenant-saudi-zatca-01',
      callerId: 'user-sample-007',
      callerRole: 'team',
      plane: 'plane-2',
      iat: now,
      exp: now + 30_000,
      nonce: `nonce-${randomUUID()}`,
      ...overrides,
    };
  }

  describe('RFC 8785 JCS & HMAC-SHA256 Signing', () => {
    it('generates reproducible canonical 64-hex HMAC-SHA256 signature', () => {
      const payload = createValidPayload();
      const env1 = createSignedSessionEnvelopeSync(payload, secret);
      const env2 = createSignedSessionEnvelopeSync(payload, secret);

      assert.equal(typeof env1.signature, 'string');
      assert.equal(env1.signature.length, 64);
      assert.match(env1.signature, /^[0-9a-f]{64}$/);
      assert.equal(env1.signature, env2.signature);
    });

    it('asynchronous createSignedSessionEnvelope produces identical signature', async () => {
      const payload = createValidPayload();
      const syncEnv = createSignedSessionEnvelopeSync(payload, secret);
      const asyncEnv = await createSignedSessionEnvelope(payload, secret);

      assert.equal(asyncEnv.signature, syncEnv.signature);
    });

    it('verifies valid envelope and returns payload claims', () => {
      const payload = createValidPayload();
      const signed = createSignedSessionEnvelopeSync(payload, secret);
      const verified = verifySignedSessionEnvelope(signed, secret);

      assert.equal(verified.sessionId, payload.sessionId);
      assert.equal(verified.tenantId, payload.tenantId);
      assert.equal(verified.callerId, payload.callerId);
      assert.equal(verified.callerRole, payload.callerRole);
      assert.equal(verified.plane, payload.plane);
      assert.equal(verified.nonce, payload.nonce);
    });

    it('rejects verification if wrong secret is provided', () => {
      const payload = createValidPayload();
      const signed = createSignedSessionEnvelopeSync(payload, secret);

      assert.throws(
        () => verifySignedSessionEnvelope(signed, 'wrong-secret-key'),
        (err: unknown) => {
          assert.ok(err instanceof TaacError);
          assert.equal(err.code, 'ERR_SIGNATURE_INVALID');
          assert.equal(err.statusCode, 403);
          return true;
        }
      );
    });

    it('rejects verification if secret is empty', () => {
      const payload = createValidPayload();
      const signed = createSignedSessionEnvelopeSync(payload, secret);

      assert.throws(
        () => verifySignedSessionEnvelope(signed, ''),
        (err: unknown) => {
          assert.ok(err instanceof TaacError);
          assert.equal(err.code, 'ERR_CRYPTO_INVALID_KEY');
          assert.equal(err.statusCode, 400);
          return true;
        }
      );
    });
  });

  describe('Cryptographic Tampering Defense', () => {
    it('detects 1-character modification in signature', () => {
      const payload = createValidPayload();
      const signed = createSignedSessionEnvelopeSync(payload, secret);
      const tamperedSig =
        signed.signature.slice(0, 10) +
        (signed.signature[10] === 'a' ? 'b' : 'a') +
        signed.signature.slice(11);

      const tampered = { ...signed, signature: tamperedSig };

      assert.throws(
        () => verifySignedSessionEnvelope(tampered, secret),
        (err: unknown) => {
          assert.ok(err instanceof TaacError);
          assert.equal(err.code, 'ERR_SIGNATURE_INVALID');
          assert.equal(err.statusCode, 403);
          return true;
        }
      );
    });

    it('detects tampering of tenantId claim', () => {
      const payload = createValidPayload({ tenantId: 'tenant-a' });
      const signed = createSignedSessionEnvelopeSync(payload, secret);
      const tampered = { ...signed, tenantId: 'tenant-b' };

      assert.throws(
        () => verifySignedSessionEnvelope(tampered, secret),
        (err: unknown) => {
          assert.ok(err instanceof TaacError);
          assert.equal(err.code, 'ERR_SIGNATURE_INVALID');
          assert.equal(err.statusCode, 403);
          return true;
        }
      );
    });

    it('detects tampering of callerRole claim (privilege escalation)', () => {
      const payload = createValidPayload({ callerRole: 'user' });
      const signed = createSignedSessionEnvelopeSync(payload, secret);
      const tampered = { ...signed, callerRole: 'admin' as const };

      assert.throws(
        () => verifySignedSessionEnvelope(tampered, secret),
        (err: unknown) => {
          assert.ok(err instanceof TaacError);
          assert.equal(err.code, 'ERR_SIGNATURE_INVALID');
          assert.equal(err.statusCode, 403);
          return true;
        }
      );
    });

    it('detects tampering of plane claim', () => {
      const payload = createValidPayload({ plane: 'plane-3' });
      const signed = createSignedSessionEnvelopeSync(payload, secret);
      const tampered = { ...signed, plane: 'plane-2' as const };

      assert.throws(
        () => verifySignedSessionEnvelope(tampered, secret),
        (err: unknown) => {
          assert.ok(err instanceof TaacError);
          assert.equal(err.code, 'ERR_SIGNATURE_INVALID');
          return true;
        }
      );
    });

    it('rejects malformed signature strings that are not 64-hex', () => {
      const payload = createValidPayload();
      const signed = createSignedSessionEnvelopeSync(payload, secret);

      const badSignatures = [
        'short-sig',
        'g'.repeat(64), // invalid hex char 'g'
        '0'.repeat(63), // 63 chars
        '0'.repeat(65), // 65 chars
        '',
      ];

      for (const badSig of badSignatures) {
        assert.throws(
          () => verifySignedSessionEnvelope({ ...signed, signature: badSig }, secret),
          (err: unknown) => {
            assert.ok(err instanceof TaacError);
            assert.equal(err.code, 'ERR_SIGNATURE_INVALID');
            return true;
          }
        );
      }
    });
  });

  describe('TTL & Timestamp Freshness Boundaries', () => {
    it('accepts envelope within valid TTL (<= 60_000 ms)', () => {
      const now = 1_700_000_000_000;
      const payload = createValidPayload({
        iat: now,
        exp: now + SESSION_TTL_MAX_MS, // exactly 60,000 ms
      });
      const signed = createSignedSessionEnvelopeSync(payload, secret);
      const verified = verifySignedSessionEnvelope(signed, secret, { now });
      assert.equal(verified.sessionId, payload.sessionId);
    });

    it('rejects envelope with TTL exceeding 60_000 ms', () => {
      const now = 1_700_000_000_000;
      const payload = createValidPayload({
        iat: now,
        exp: now + 60_001, // 60,001 ms exceeds limit
      });
      const signed = createSignedSessionEnvelopeSync(payload, secret);

      assert.throws(
        () => verifySignedSessionEnvelope(signed, secret, { now }),
        (err: unknown) => {
          assert.ok(err instanceof TaacError);
          assert.equal(err.code, 'ERR_SESSION_INVALID');
          assert.match(err.message, /TTL.*exceeds/);
          assert.equal(err.statusCode, 400);
          return true;
        }
      );
    });

    it('rejects envelope where exp < iat', () => {
      const now = 1_700_000_000_000;
      const payload = createValidPayload({
        iat: now,
        exp: now - 1000,
      });
      const signed = createSignedSessionEnvelopeSync(payload, secret);

      assert.throws(
        () => verifySignedSessionEnvelope(signed, secret, { now }),
        (err: unknown) => {
          assert.ok(err instanceof TaacError);
          assert.equal(err.code, 'ERR_SESSION_INVALID');
          return true;
        }
      );
    });

    it('tolerates minor clock skew within 5_000 ms in the future', () => {
      const now = 1_700_000_000_000;
      const payload = createValidPayload({
        iat: now + CLOCK_SKEW_TOLERANCE_MS, // +5,000 ms future
        exp: now + 40_000,
      });
      const signed = createSignedSessionEnvelopeSync(payload, secret);
      const verified = verifySignedSessionEnvelope(signed, secret, { now });
      assert.equal(verified.sessionId, payload.sessionId);
    });

    it('rejects envelope issued beyond 5_000 ms in the future', () => {
      const now = 1_700_000_000_000;
      const payload = createValidPayload({
        iat: now + 5_001, // 5,001 ms future
        exp: now + 40_000,
      });
      const signed = createSignedSessionEnvelopeSync(payload, secret);

      assert.throws(
        () => verifySignedSessionEnvelope(signed, secret, { now }),
        (err: unknown) => {
          assert.ok(err instanceof TaacError);
          assert.equal(err.code, 'ERR_CLOCK_SKEW');
          assert.equal(err.statusCode, 401);
          return true;
        }
      );
    });

    it('tolerates expiration within 5_000 ms clock skew grace period', () => {
      const now = 1_700_000_000_000;
      const payload = createValidPayload({
        iat: now - 30_000,
        exp: now - 4_999, // expired 4,999 ms ago, within 5000ms skew
      });
      const signed = createSignedSessionEnvelopeSync(payload, secret);
      const verified = verifySignedSessionEnvelope(signed, secret, { now });
      assert.equal(verified.sessionId, payload.sessionId);
    });

    it('rejects envelope expired beyond 5_000 ms', () => {
      const now = 1_700_000_000_000;
      const payload = createValidPayload({
        iat: now - 30_000,
        exp: now - 5_001, // expired 5,001 ms ago
      });
      const signed = createSignedSessionEnvelopeSync(payload, secret);

      assert.throws(
        () => verifySignedSessionEnvelope(signed, secret, { now }),
        (err: unknown) => {
          assert.ok(err instanceof TaacError);
          assert.equal(err.code, 'ERR_SESSION_EXPIRED');
          assert.equal(err.statusCode, 401);
          return true;
        }
      );
    });
  });

  describe('Sliding NonceReplayCache & Replay Defense', () => {
    it('accepts initial nonce and rejects duplicate nonce with ERR_REPLAYED_NONCE', () => {
      const cache = new NonceReplayCache(100);
      const now = 1_700_000_000_000;
      const payload = createValidPayload({
        nonce: 'unique-nonce-12345',
        iat: now,
        exp: now + 30_000,
      });
      const signed = createSignedSessionEnvelopeSync(payload, secret);

      // First verification: success
      const verified1 = verifySignedSessionEnvelope(signed, secret, { now, nonceCache: cache });
      assert.equal(verified1.nonce, 'unique-nonce-12345');
      assert.equal(cache.has('unique-nonce-12345'), true);

      // Second verification with identical envelope: fails closed with ERR_REPLAYED_NONCE
      assert.throws(
        () => verifySignedSessionEnvelope(signed, secret, { now, nonceCache: cache }),
        (err: unknown) => {
          assert.ok(err instanceof TaacError);
          assert.equal(err.code, 'ERR_REPLAYED_NONCE');
          assert.match(err.message, /ERR_REPLAYED_NONCE: Replay detected/);
          assert.equal(err.statusCode, 403);
          return true;
        }
      );
    });

    it('prunes expired nonces when now exceeds expiration timestamp', () => {
      const cache = new NonceReplayCache(100);
      const t0 = 1_700_000_000_000;

      cache.checkAndRecord('nonce-expired', t0 + 10_000, t0);
      assert.equal(cache.has('nonce-expired'), true);

      // Advance time past expiration
      const t1 = t0 + 15_000;
      cache.checkAndRecord('nonce-fresh', t1 + 10_000, t1);

      // Expired nonce should have been pruned during checkAndRecord
      assert.equal(cache.has('nonce-expired'), false);
      assert.equal(cache.has('nonce-fresh'), true);
    });

    it('fails closed with 429 ERR_NONCE_CACHE_SATURATED when capacity is full of unexpired nonces, and evicts only expired entries', () => {
      const capacity = 3;
      const cache = new NonceReplayCache(capacity);
      const now = 1_700_000_000_000;
      const expEarly = now + 10_000;
      const expLate = now + 60_000;

      cache.checkAndRecord('n1', expEarly, now);
      cache.checkAndRecord('n2', expLate, now);
      cache.checkAndRecord('n3', expLate, now);

      assert.equal(cache.size(), 3);
      assert.equal(cache.has('n1', now), true);

      // Adding 4th entry while all 3 are unexpired must fail closed without evicting live n1
      assert.throws(
        () => cache.checkAndRecord('n4', expLate, now),
        (err: unknown) =>
          err instanceof TaacError &&
          err.code === 'ERR_NONCE_CACHE_SATURATED' &&
          err.statusCode === 429
      );
      assert.equal(cache.size(), 3);
      assert.equal(cache.has('n1', now), true);

      // Once n1 expires (now + 11_000 > expEarly), n1 is pruned and n4 succeeds
      const afterN1Expired = now + 11_000;
      cache.checkAndRecord('n4', expLate, afterN1Expired);

      assert.equal(cache.size(), 3);
      assert.equal(cache.has('n1', afterN1Expired), false);
      assert.equal(cache.has('n2', afterN1Expired), true);
      assert.equal(cache.has('n3', afterN1Expired), true);
      assert.equal(cache.has('n4', afterN1Expired), true);
    });

    it('supports clear() and reset', () => {
      const cache = new NonceReplayCache(10);
      cache.checkAndRecord('n1', Date.now() + 10_000);
      assert.equal(cache.size(), 1);
      cache.clear();
      assert.equal(cache.size(), 0);
      assert.equal(cache.has('n1'), false);
    });
  });
});
