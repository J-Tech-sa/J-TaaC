// SPDX-License-Identifier: Apache-2.0
/**
 * J-TaaC HTTP Adapter Cold-Worker Multi-Tenant REST Proxy Tests (P14-02)
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  PiiSessionVault,
  createInMemoryPiiVaultStore,
  TaacError,
  TAAC_ERROR_CODES,
} from '@j-tech-sa/taac';
import { createRestProxyPort } from '../src/index.ts';

describe('@j-tech-sa/taac-http v0.4.1 Cold-Worker Multi-Tenant Proxy Hydration (P14-02)', () => {
  it('hydrates authorized tenant handles on a cold vault before fetch and fails closed (400 ERR_UNKNOWN_PII_REF) on cross-tenant or unknown handles', async () => {
    const store = createInMemoryPiiVaultStore();
    const secret = 'http-cold-worker-secret-0123456789abcdef';
    const warmVault = new PiiSessionVault({ secret, store });

    const tenantANationalId = '1098765432';
    const tenantBNationalId = '1099999999';
    const handleA = warmVault.tokenize(tenantANationalId, 'national_id', 'tenant-A');
    const handleB = warmVault.tokenize(tenantBNationalId, 'national_id', 'tenant-B');
    await warmVault.flush();

    // Cold worker starts with empty RAM vault backed only by the shared PiiVaultStorePort
    const coldVault = new PiiSessionVault({ secret, store });
    assert.equal(coldVault.size, 0);

    const upstreamCalls: Array<{ url: string; body: string | undefined }> = [];
    const mockFetch: typeof fetch = async (input, init) => {
      upstreamCalls.push({
        url: String(input),
        body: typeof init?.body === 'string' ? init.body : undefined,
      });
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };

    const proxy = createRestProxyPort({
      allowedHosts: ['127.0.0.1'],
      piiVault: coldVault,
      fetch: mockFetch,
    });

    // 1. Authorized tenant-A handle hydrates from store and detokenizes in RAM before fetch
    const okResp = await proxy.request<{ ok: boolean }>({
      method: 'POST',
      baseUrl: 'http://127.0.0.1:8080',
      pathTemplate: '/v1/citizens/verify',
      tenantId: 'tenant-A',
      params: { nationalId: handleA },
    });
    assert.equal(okResp.ok, true);
    assert.equal(upstreamCalls.length, 1);
    assert.deepEqual(JSON.parse(upstreamCalls[0]!.body!), { nationalId: tenantANationalId });

    // 2. Cross-tenant handleB with tenantId 'tenant-A' must fail closed BEFORE any fetch call
    await assert.rejects(
      () =>
        proxy.request({
          method: 'POST',
          baseUrl: 'http://127.0.0.1:8080',
          pathTemplate: '/v1/citizens/verify',
          tenantId: 'tenant-A',
          params: { nationalId: handleB },
        }),
      (err: unknown) => {
        assert.ok(err instanceof TaacError);
        assert.equal(err.code, TAAC_ERROR_CODES.ERR_UNKNOWN_PII_REF);
        assert.equal(err.statusCode, 400);
        assert.equal(err.message.includes('during undo restoration'), false);
        return true;
      }
    );

    // 3. Unknown handle must fail closed BEFORE any fetch call
    await assert.rejects(
      () =>
        proxy.request({
          method: 'POST',
          baseUrl: 'http://127.0.0.1:8080',
          pathTemplate: '/v1/citizens/verify',
          tenantId: 'tenant-A',
          params: { nationalId: 'pii_ref:deadbeefcafebabe' },
        }),
      (err: unknown) => {
        assert.ok(err instanceof TaacError);
        assert.equal(err.code, TAAC_ERROR_CODES.ERR_UNKNOWN_PII_REF);
        assert.equal(err.statusCode, 400);
        assert.equal(err.message.includes('during undo restoration'), false);
        return true;
      }
    );

    assert.equal(upstreamCalls.length, 1, 'Rejected proxy calls must make 0 upstream fetch calls');
  });
});
