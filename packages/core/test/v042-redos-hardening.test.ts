/**
 * J-TaaC v0.4.2 Linear-Time Security Hardening Regression Tests (@j-tech/taac)
 *
 * Verifies O(N) authorization scheme/payload parsing on 50 KB adversarial
 * whitespace and Unicode line-separator inputs while preserving secret extraction.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';

import { createCallerCredentialsPort, scrubCredentialsFromString } from '../src/index.ts';

describe('J-TaaC v0.4.2 Core Credentials Linear-Time Hardening', () => {
  it('processes 50 KB adversarial Authorization whitespace inputs in linear time (< 50 ms)', () => {
    // Warm up JIT
    createCallerCredentialsPort({ authorization: 'Bearer warmupSecret123' });

    const adversarialPayloads = [
      '- ' + '  '.repeat(25_000) + '\u2028',
      'Bearer' + ' '.repeat(50_000) + '\u2028',
      'Token ' + '\t '.repeat(25_000) + '\u2029',
    ];

    for (const authorization of adversarialPayloads) {
      const startMs = performance.now();
      const creds = createCallerCredentialsPort({ authorization });
      const elapsedMs = performance.now() - startMs;

      assert.ok(
        elapsedMs < 50,
        `Expected linear-time parsing (< 50 ms) for len=${authorization.length}, took ${elapsedMs.toFixed(2)} ms`
      );
      assert.strictEqual(creds.hasAuthorization, true);
    }
  });

  it('extracts and scrubs Authorization payloads across long whitespace and U+2028/U+2029 while blocking __proto__ schemes', () => {
    const unicodeSpaced = 'Bearer' + ' '.repeat(50_000) + '\u2028secretTok99';
    const startMs = performance.now();
    const creds = createCallerCredentialsPort({ authorization: unicodeSpaced });
    const elapsedMs = performance.now() - startMs;

    assert.ok(elapsedMs < 50, `Expected < 50 ms, took ${elapsedMs.toFixed(2)} ms`);
    const secrets = creds.getSensitiveValues();
    assert.ok(secrets.includes('secretTok99'), 'Expected payload after U+2028 to be extracted');
    assert.strictEqual(
      scrubCredentialsFromString('Leaked secretTok99 in error', creds),
      'Leaked [REDACTED] in error'
    );

    const protoScheme = createCallerCredentialsPort({
      authorization: '__proto__' + ' '.repeat(1_000) + 'shouldNotRegister',
    });
    assert.strictEqual(protoScheme.getSensitiveValues().includes('shouldNotRegister'), false);
  });
});
