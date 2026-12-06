/**
 * Saudi PDPL Article 29 Free-Text Email Scrubbing ReDoS Hardening Tests (JTAC-09)
 *
 * Verifies linear-time email scrubbing on adversarial 40,000-character inputs
 * while accurately redacting multi-label email addresses across human and AI surfaces.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';

import { PiiSessionVault, scrubFreeTextPii } from '../src/index.ts';

describe('PDPL Article 29 Free-Text Email Scrubbing ReDoS Hardening (JTAC-09)', () => {
  it('processes 40,000-char adversarial email inputs in linear time (< 25 ms)', () => {
    const vault = new PiiSessionVault('pdpl-redos-test-secret-32-bytes!!');
    // Warm up regex & JIT paths once before timing adversarial payloads
    scrubFreeTextPii('warmup@example.com', vault, 'ai');

    const adversarialInputs = [
      'a'.repeat(40_000),
      'a@' + 'a'.repeat(40_000),
      'a@' + 'a.'.repeat(20_000) + '!',
    ];

    for (const payload of adversarialInputs) {
      const startMs = performance.now();
      const scrubbed = scrubFreeTextPii(payload, vault, 'ai');
      const elapsedMs = performance.now() - startMs;

      assert.equal(scrubbed, payload, 'Non-email adversarial input should remain unchanged');
      assert.ok(
        elapsedMs < 25,
        `Expected linear-time scrubbing (< 25 ms) for len=${payload.length}, took ${elapsedMs.toFixed(2)} ms`
      );
    }
  });

  it('continues scrubbing normal multi-label email addresses for AI and human recipients', () => {
    const vault = new PiiSessionVault('pdpl-redos-email-secret-32-bytes!');
    const rawEmail = 'ops.team+1@mail.j-tech.sa';
    const message = `Escalate incident to ${rawEmail} immediately`;

    const aiScrubbed = scrubFreeTextPii(message, vault, 'ai', 'tenant-ksa-01');
    assert.equal(aiScrubbed.includes(rawEmail), false);
    const match = aiScrubbed.match(/pii_ref:[0-9a-f]{16}/);
    assert.ok(match, 'Expected pii_ref handle for AI surface');
    assert.equal(vault.detokenize(match[0], 'tenant-ksa-01'), rawEmail);

    const humanScrubbed = scrubFreeTextPii(message, vault, 'human', 'tenant-ksa-01');
    assert.equal(humanScrubbed.includes(rawEmail), false);
    assert.equal(humanScrubbed, 'Escalate incident to o***@mail.j-tech.sa immediately');
  });

  it('processes 40,000-char adversarial ZATCA TIN and credit card inputs in linear time (< 25 ms)', () => {
    const vault = new PiiSessionVault('pdpl-redos-card-tin-secret-32b!');
    scrubFreeTextPii('TIN 300000000000003 card 4111-2222-3333-1234', vault, 'ai');

    const adversarialInputs = [
      '3'.repeat(40_000),
      '4'.repeat(40_000),
      '4111-'.repeat(8_000),
      '4111 '.repeat(8_000),
      '3782-'.repeat(8_000),
      '\u200C'.repeat(40_000),
      '3' + '\u200C'.repeat(40_000) + '3',
    ];

    for (const payload of adversarialInputs) {
      const startMs = performance.now();
      const scrubbed = scrubFreeTextPii(payload, vault, 'ai');
      const elapsedMs = performance.now() - startMs;

      assert.ok(
        elapsedMs < 25,
        `Expected linear-time ZATCA/card scrubbing (< 25 ms) for len=${payload.length}, took ${elapsedMs.toFixed(2)} ms`
      );
      if (!payload.includes('\u200C')) {
        assert.equal(scrubbed, payload, 'Non-PII adversarial digit string should remain unchanged');
      }
    }
  });
});
