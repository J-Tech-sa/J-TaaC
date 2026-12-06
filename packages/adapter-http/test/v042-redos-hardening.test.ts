/**
 * J-TaaC v0.4.2 Linear-Time Security Hardening Regression Tests (@j-tech-sa/taac-http)
 *
 * Verifies O(N) runtime on 50 KB adversarial slash, dot, and hyphen inputs across
 * createTaacClient, normalizeBasePath, parseOpenApiToToolDrafts, and SSRF host helpers.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';

import { createTaacClient, parseOpenApiToToolDrafts } from '../src/index.ts';
import { normalizeBasePath } from '../src/context.ts';
import { isAlwaysBlockedSsrfHost, isHostAllowlisted } from '../src/proxy.ts';

describe('J-TaaC v0.4.2 HTTP Adapter Linear-Time Hardening', () => {
  it('handles 50 KB repeated slashes in normalizeBasePath and createTaacClient in linear time (< 50 ms)', async () => {
    normalizeBasePath('/taac/');

    const longSlashes = '/'.repeat(50_000);
    const t0 = performance.now();
    assert.strictEqual(normalizeBasePath(`${longSlashes}api/v1${longSlashes}`), '/api/v1');
    assert.strictEqual(normalizeBasePath(longSlashes), '');
    const normMs = performance.now() - t0;
    assert.ok(normMs < 50, `normalizeBasePath took ${normMs.toFixed(2)} ms`);

    const capturedUrls: string[] = [];
    const mockFetch: typeof fetch = async (input) => {
      capturedUrls.push(String(input));
      return new Response(JSON.stringify({ mode: 'compact', tools: [], estimatedTokens: 0 }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };

    const t1 = performance.now();
    const client = createTaacClient(`http://127.0.0.1:4090${longSlashes}`, {
      basePath: `${longSlashes}taac${longSlashes}`,
      fetch: mockFetch,
    });
    const initMs = performance.now() - t1;
    assert.ok(initMs < 50, `createTaacClient init took ${initMs.toFixed(2)} ms`);

    await client.getCatalog('compact');
    assert.strictEqual(capturedUrls[0], 'http://127.0.0.1:4090/taac/catalog?mode=compact');
  });

  it('handles 50 KB trailing dots in SSRF host checks in linear time (< 50 ms)', () => {
    isAlwaysBlockedSsrfHost('169.254.169.254.');

    const dots = '.'.repeat(50_000);
    const t0 = performance.now();
    assert.strictEqual(isAlwaysBlockedSsrfHost(`169.254.169.254${dots}`), true);
    assert.strictEqual(isAlwaysBlockedSsrfHost(`metadata.google.internal${dots}`), true);
    assert.strictEqual(isAlwaysBlockedSsrfHost(`api.example.test${dots}`), false);
    assert.strictEqual(
      isHostAllowlisted(new URL('https://api.example.test/v1'), [`api.example.test${dots}`]),
      true
    );
    const elapsedMs = performance.now() - t0;
    assert.ok(elapsedMs < 50, `SSRF host checks took ${elapsedMs.toFixed(2)} ms`);
  });

  it('handles 50 KB hyphen/dot/slash/brace inputs in parseOpenApiToToolDrafts in linear time (< 100 ms)', () => {
    const hyphens = '-'.repeat(25_000);
    const slashes = '/'.repeat(25_000);
    const unclosedBraces = '{'.repeat(50_000);
    const spec = {
      openapi: '3.1.0',
      info: { title: 'Adversarial ID Spec', version: '1.0.0' },
      servers: [{ url: 'http://127.0.0.1:8080' }],
      paths: {
        [`${slashes}orders${slashes}{orderId}`]: {
          get: {
            operationId: `${hyphens}getOrder${hyphens}`,
            summary: 'Get order',
            parameters: [{ name: 'orderId', in: 'path', required: true, schema: { type: 'string' } }],
            responses: { '200': { description: 'ok' } },
          },
        },
        [`${slashes}items${slashes}`]: {
          get: {
            summary: 'List items',
            responses: { '200': { description: 'ok' } },
          },
        },
        [`/${unclosedBraces}probe`]: {
          get: {
            summary: 'Brace stress',
            responses: { '200': { description: 'ok' } },
          },
        },
        ['/widgets/{widgetId}/meta']: {
          get: {
            summary: 'Get widget meta',
            parameters: [{ name: 'widgetId', in: 'path', required: true, schema: { type: 'string' } }],
            responses: { '200': { description: 'ok' } },
          },
        },
      },
    };

    const t0 = performance.now();
    const drafts = parseOpenApiToToolDrafts(spec, {
      namespace: `${hyphens}billing${hyphens}`,
      allowedServerHosts: ['127.0.0.1'],
    });
    const elapsedMs = performance.now() - t0;

    assert.ok(elapsedMs < 100, `parseOpenApiToToolDrafts took ${elapsedMs.toFixed(2)} ms`);
    assert.strictEqual(drafts.length, 4);
    const toolIds = drafts.map((d) => d.toolId).sort();
    assert.deepStrictEqual(toolIds, [
      'billing.getOrder',
      'billing.get_items',
      'billing.get_probe',
      'billing.get_widgets_widgetId_meta',
    ]);
  });
});
