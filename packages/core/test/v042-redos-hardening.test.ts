/**
 * J-TaaC v0.4.2 Linear-Time Security Hardening Regression Tests (@j-tech-sa/taac)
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
      // Trailing non-whitespace suffixes survive assertSafeHeaderValue().trim()
      // and exercise parseAuthorizationSchemeAndPayload() with full 50 KB whitespace
      // + embedded U+2028/U+2029 (which caused O(N^2) backtracking in /^([A-Za-z0-9._-]+)\s+(.+)$/).
      '- ' + '  '.repeat(25_000) + 'x\u2028y',
      'Bearer' + ' '.repeat(50_000) + 'x\u2028y',
      'Token ' + '\t '.repeat(25_000) + 'x\u2029y',
      'Bearer' + ' '.repeat(50_000) + '\u2028',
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

  it('extracts and scrubs Authorization payloads across long whitespace and embedded U+2028/U+2029 while blocking __proto__ schemes', () => {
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

    const embeddedLineSep = 'Bearer' + ' '.repeat(50_000) + 'secretPartA\u2028partB';
    const tEmbedded = performance.now();
    const credsEmbedded = createCallerCredentialsPort({ authorization: embeddedLineSep });
    assert.ok(performance.now() - tEmbedded < 50);
    assert.ok(credsEmbedded.getSensitiveValues().includes('secretPartA\u2028partB'));
    assert.strictEqual(
      scrubCredentialsFromString('Leaked secretPartA\u2028partB in log', credsEmbedded),
      'Leaked [REDACTED] in log'
    );

    const protoScheme = createCallerCredentialsPort({
      authorization: '__proto__' + ' '.repeat(1_000) + 'shouldNotRegister',
    });
    assert.strictEqual(protoScheme.getSensitiveValues().includes('shouldNotRegister'), false);
  });
});
