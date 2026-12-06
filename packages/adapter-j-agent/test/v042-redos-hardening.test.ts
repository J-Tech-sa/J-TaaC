/**
 * J-TaaC v0.4.2 Linear-Time Security Hardening Regression Tests (@j-tech-sa/taac-j-agent)
 *
 * Verifies O(N) runtime on 50 KB trailing path-separator inputs in resolveTaacAppSocketPath.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';

import { resolveTaacAppSocketPath } from '../src/index.ts';

describe('J-TaaC v0.4.2 J-Agent Adapter Linear-Time Hardening', () => {
  it('handles 50 KB trailing slashes and backslashes in runtimeDir in linear time (< 50 ms)', () => {
    resolveTaacAppSocketPath('warmup', '/tmp/taac/');

    const longSlashes = '/'.repeat(50_000);
    const longMixed = '/\\'.repeat(25_000);

    const t0 = performance.now();
    const p1 = resolveTaacAppSocketPath('billing', `/tmp/j-taac-test${longSlashes}`);
    const p2 = resolveTaacAppSocketPath('billing', longSlashes);
    const p3 = resolveTaacAppSocketPath('billing', `/tmp/j-taac-test${longMixed}`);
    const elapsedMs = performance.now() - t0;

    assert.ok(elapsedMs < 50, `resolveTaacAppSocketPath took ${elapsedMs.toFixed(2)} ms`);
    assert.strictEqual(p1, '/tmp/j-taac-test/j-taac-app-billing.sock');
    assert.strictEqual(p2, '/tmp/j-taac-app-billing.sock');
    assert.strictEqual(p3, '/tmp/j-taac-test/j-taac-app-billing.sock');
  });
});
