import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  z,
  defineTool,
  PiiSessionVault,
  InMemoryUndoLedger,
  createRegistry,
  createRuntime,
  createCallerCredentialsPort,
  isCallerCredentialsPort,
  estimateTokenCount,
  TaacError,
} from '@j-tech-sa/taac';
import {
  createHttpAdapter,
  createRestProxyPort,
  defineHttpProxyTool,
  inferOpenApiPiiCategory,
  parseOpenApiToToolDrafts,
  REST_PROXY_PORT,
  validateProxyTargetUrl,
} from '../src/index.ts';

const TEST_SECRET = 'v04-http-adapter-test-secret-0123456789abcdef';

describe('@j-tech-sa/taac-http v0.4.0 Suite (REST Proxy, SSRF Gate, OpenAPI Parser & Ephemeral Credentials)', () => {
  describe('1. validateProxyTargetUrl SSRF & Path Traversal Guards', () => {
    it('allows default localhost/127.0.0.1 targets, preserves base paths, and encodes path params', () => {
      const res = validateProxyTargetUrl(
        'http://127.0.0.1:8080/api/v1/',
        '/invoices/{invoiceId}/items/:itemCode',
        { invoiceId: 'INV 2026-01', itemCode: 'sku+1' }
      );
      assert.strictEqual(
        res.href,
        'http://127.0.0.1:8080/api/v1/invoices/INV%202026-01/items/sku%2B1'
      );
      assert.deepStrictEqual(res.substitutedPathKeys, ['invoiceId', 'itemCode']);

      const ipv6Res = validateProxyTargetUrl('https://[::1]:8443/v2', '/health');
      assert.strictEqual(ipv6Res.href, 'https://[::1]:8443/v2/health');

      const allowedCustom = validateProxyTargetUrl('https://erp.internal:9443', '/status', undefined, {
        allowedHosts: ['erp.internal'],
      });
      assert.strictEqual(allowedCustom.href, 'https://erp.internal:9443/status');
    });

    it('fails closed with 403 ERR_PROXY_SSRF_DENIED on disallowed hosts, metadata IPs, schemes, credentials, and traversal', () => {
      const badCalls: Array<() => unknown> = [
        () => validateProxyTargetUrl('https://evil.example.com', '/steal'),
        () => validateProxyTargetUrl('http://169.254.169.254', '/latest/meta-data'),
        () =>
          validateProxyTargetUrl('http://169.254.169.254', '/latest/meta-data', undefined, {
            allowedHosts: ['169.254.169.254'],
          }),
        () =>
          validateProxyTargetUrl('http://metadata.google.internal', '/computeMetadata/v1', undefined, {
            allowedHosts: ['metadata.google.internal'],
          }),
        () => validateProxyTargetUrl('http://[::ffff:169.254.169.254]', '/latest'),
        () => validateProxyTargetUrl('file:///etc/passwd', ''),
        () => validateProxyTargetUrl('http://user:pass@127.0.0.1:8080', '/orders'),
        () => validateProxyTargetUrl('http://127.0.0.1:8080', '//evil.com/pwn'),
        () => validateProxyTargetUrl('http://127.0.0.1:8080', 'https://evil.com/pwn'),
        () => validateProxyTargetUrl('http://127.0.0.1:8080', '/orders/../../etc/passwd'),
        () => validateProxyTargetUrl('http://127.0.0.1:8080', '/orders/%2e%2e/secret'),
        () => validateProxyTargetUrl('http://127.0.0.1:8080', '/orders\\secret'),
        () => validateProxyTargetUrl('http://127.0.0.1:8080', '/orders/{id}', { id: '../admin' }),
        () => validateProxyTargetUrl('http://127.0.0.1:8080', '/orders/:id', { id: '123/456' }),
        () => validateProxyTargetUrl('http://127.0.0.1:8080', '/orders/:id', { id: '123?admin=true' }),
        () => validateProxyTargetUrl('http://127.0.0.1:8080', '/orders/:id', { id: '123\r\nHost: evil' }),
      ];

      for (const fn of badCalls) {
        assert.throws(fn, (err: unknown) => {
          assert.ok(err instanceof TaacError);
          assert.strictEqual(err.code, 'ERR_PROXY_SSRF_DENIED');
          assert.strictEqual(err.statusCode, 403);
          return true;
        });
      }

      assert.throws(
        () => validateProxyTargetUrl('http://127.0.0.1:8080', '/orders/:orderId', {}),
        (err: unknown) => err instanceof TaacError && err.code === 'ERR_INPUT_VALIDATION_FAILED'
      );
    });
  });

  describe('2. createRestProxyPort & defineHttpProxyTool', () => {
    it('detokenizes pii_ref handles in RAM, forwards credentials safely, uses redirect:error, and scrubs upstream/network errors', async () => {
      const vault = new PiiSessionVault();
      const rawNationalId = '1099887766';
      const tokenId = vault.tokenize(rawNationalId, 'national_id', 't-proxy');
      const authHeader = 'Bearer upstream-secret-token-xyz123';
      const creds = createCallerCredentialsPort({
        authorization: authHeader,
        cookie: 'sid=session-cookie-secret-999',
        extraHeaders: {
          'x-api-key': 'ak_proxy_secret_555555',
          'x-ignored-header': 'ignore-me-secret-777',
        },
      });

      const capturedCalls: Array<{
        url: string;
        method: string | undefined;
        redirect: RequestRedirect | undefined;
        headers: Record<string, string>;
        body: string | undefined;
      }> = [];

      let mode: 'ok' | 'http-error' | 'network-error' | 'slow' = 'ok';
      const mockFetch: typeof fetch = async (input, init) => {
        const hdrs: Record<string, string> = {};
        if (init?.headers) {
          for (const [k, v] of new Headers(init.headers).entries()) {
            hdrs[k.toLowerCase()] = v;
          }
        }
        capturedCalls.push({
          url: String(input),
          method: init?.method,
          redirect: init?.redirect,
          headers: hdrs,
          body: typeof init?.body === 'string' ? init.body : undefined,
        });

        if (mode === 'slow') {
          return await new Promise<Response>((_, reject) => {
            init?.signal?.addEventListener('abort', () => reject(new Error('Aborted')));
          });
        }
        if (mode === 'network-error') {
          throw new Error(`Dial failed with ${authHeader} and ${rawNationalId}`);
        }
        if (mode === 'http-error') {
          return new Response(
            JSON.stringify({
              message: `Upstream rejected ${authHeader} for id ${rawNationalId} and key ak_proxy_secret_555555`,
            }),
            { status: 502, headers: { 'content-type': 'application/json' } }
          );
        }

        return new Response(JSON.stringify({ accepted: true, echoId: rawNationalId }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      };

      const proxyPort = createRestProxyPort({
        allowedCredentialOrigins: ['http://localhost:8080'],
        allowCookieForwarding: true,
        allowedForwardHeaders: ['x-api-key'],
        fetch: mockFetch,
        timeoutMs: 200,
      });
      assert.strictEqual(REST_PROXY_PORT.id, 'restProxy');

      // Mutating POST with pathParam + queryParam + body detokenization + Host strip
      const postRes = await proxyPort.request<{ accepted: boolean; echoId: string }>({
        method: 'POST',
        baseUrl: 'http://localhost:8080',
        pathTemplate: '/citizens/:citizenId/verifications',
        pathParamKeys: ['citizenId'],
        queryParamKeys: ['dry'],
        params: {
          citizenId: tokenId,
          dry: 'false',
          nationalId: tokenId,
        },
        headers: {
          host: 'spoofed.evil.internal',
          'x-trace-id': 'trace-001',
        },
        callerCredentials: creds,
        piiVault: vault,
        tenantId: 't-proxy',
      });

      assert.strictEqual(postRes.status, 200);
      assert.strictEqual(postRes.data.accepted, true);
      assert.strictEqual(capturedCalls.length, 1);
      const call1 = capturedCalls[0]!;
      assert.strictEqual(call1.method, 'POST');
      assert.strictEqual(call1.redirect, 'error');
      assert.strictEqual(
        call1.url,
        `http://localhost:8080/citizens/${rawNationalId}/verifications?dry=false`
      );
      assert.strictEqual(call1.headers['host'], undefined);
      assert.strictEqual(call1.headers['authorization'], authHeader);
      assert.strictEqual(call1.headers['cookie'], 'sid=session-cookie-secret-999');
      assert.strictEqual(call1.headers['x-api-key'], 'ak_proxy_secret_555555');
      assert.strictEqual(call1.headers['x-ignored-header'], undefined);
      assert.strictEqual(call1.headers['x-trace-id'], 'trace-001');
      assert.deepStrictEqual(JSON.parse(call1.body ?? '{}'), { nationalId: rawNationalId });

      // GET omits body and puts params in URLSearchParams
      await proxyPort.request({
        method: 'GET',
        baseUrl: 'http://localhost:8080',
        pathTemplate: '/citizens',
        params: { page: 2, filter: 'active' },
        callerCredentials: creds,
      });
      const call2 = capturedCalls[1]!;
      assert.strictEqual(call2.method, 'GET');
      assert.strictEqual(call2.body, undefined);
      assert.strictEqual(call2.url, 'http://localhost:8080/citizens?page=2&filter=active');

      // HTTP non-2xx scrubs secrets & raw PII
      mode = 'http-error';
      await assert.rejects(
        () =>
          proxyPort.request({
            method: 'POST',
            baseUrl: 'http://localhost:8080',
            pathTemplate: '/citizens',
            params: { nationalId: tokenId },
            callerCredentials: creds,
            piiVault: vault,
            tenantId: 't-proxy',
          }),
        (err: unknown) => {
          assert.ok(err instanceof TaacError);
          assert.strictEqual(err.code, 'ERR_PROXY_UPSTREAM_ERROR');
          assert.strictEqual(err.statusCode, 502);
          const dump = `${err.message} ${JSON.stringify(err.details ?? {})}`;
          assert.strictEqual(dump.includes('upstream-secret-token-xyz123'), false);
          assert.strictEqual(dump.includes('ak_proxy_secret_555555'), false);
          assert.strictEqual(dump.includes(rawNationalId), false);
          return true;
        }
      );

      // Network failure scrubs secrets & raw PII
      mode = 'network-error';
      await assert.rejects(
        () =>
          proxyPort.request({
            method: 'GET',
            baseUrl: 'http://localhost:8080',
            pathTemplate: '/citizens',
            callerCredentials: creds,
            piiVault: vault,
            tenantId: 't-proxy',
          }),
        (err: unknown) => {
          assert.ok(err instanceof TaacError);
          assert.strictEqual(err.code, 'ERR_PROXY_REQUEST_FAILED');
          assert.strictEqual(err.statusCode, 502);
          assert.strictEqual(err.message.includes('upstream-secret-token-xyz123'), false);
          assert.strictEqual(err.message.includes(rawNationalId), false);
          return true;
        }
      );

      // Timeout returns 504 ERR_TIMEOUT
      mode = 'slow';
      await assert.rejects(
        () =>
          proxyPort.request({
            method: 'GET',
            baseUrl: 'http://localhost:8080',
            pathTemplate: '/slow',
            timeoutMs: 25,
          }),
        (err: unknown) => err instanceof TaacError && err.code === 'ERR_TIMEOUT' && err.statusCode === 504
      );
    });

    it('defineHttpProxyTool distinguishes read GET, needs_undo_handler default, irreversible, and real reversible undo tools', async () => {
      const deletedIds: string[] = [];
      const createdPayloads: unknown[] = [];

      const proxyPort = createRestProxyPort({
        fetch: async (input, init) => {
          const url = String(input);
          if (init?.method === 'GET') {
            return new Response(JSON.stringify({ id: 'inv-42', totalSar: 250 }), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            });
          }
          if (url.endsWith('/scaffolded')) {
            return new Response(JSON.stringify({ ok: true }), { status: 200 });
          }
          createdPayloads.push(JSON.parse(String(init?.body ?? '{}')));
          return new Response(JSON.stringify({ createdId: 'res-99' }), {
            status: 201,
            headers: { 'content-type': 'application/json' },
          });
        },
      });

      const mockGoldenProxy = createRestProxyPort({
        fetch: async (_input, init) => {
          if (init?.method === 'GET') {
            return new Response(JSON.stringify({ id: 'inv-boot', totalSar: 100 }), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            });
          }
          return new Response(JSON.stringify({ ok: true, createdId: 'boot-res' }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        },
      });

      const getInvoice = defineHttpProxyTool({
        id: 'proxy.getInvoice',
        summary: 'Fetch invoice',
        method: 'GET',
        baseUrl: 'http://localhost:8080',
        path: '/invoices/:id',
        pathParamKeys: ['id'],
        input: z.object({ id: z.string() }),
        output: z.object({ id: z.string(), totalSar: z.number() }),
        goldenTests: [
          {
            name: 'boot-get',
            mockPorts: () => ({ restProxy: mockGoldenProxy }),
            input: { id: 'inv-boot' },
            expectOutput: (o: { id: string; totalSar: number }) => o.id === 'inv-boot',
          },
        ],
      });
      assert.strictEqual(getInvoice.mutates, false);
      assert.strictEqual(getInvoice.dryRun, undefined);
      assert.strictEqual(getInvoice.undo, undefined);

      const scaffoldedCreate = defineHttpProxyTool({
        id: 'proxy.scaffoldedCreate',
        summary: 'Scaffolded POST without undo',
        method: 'POST',
        baseUrl: 'http://localhost:8080',
        path: '/scaffolded',
        input: z.object({ name: z.string() }),
        output: z.object({ ok: z.boolean() }),
        goldenTests: [
          {
            name: 'boot-scaffolded',
            mockPorts: () => ({ restProxy: mockGoldenProxy }),
            input: { name: 'boot' },
            expectOutput: (o: { ok: boolean }) => o.ok === true,
          },
        ],
      });
      assert.strictEqual(scaffoldedCreate.mutates, true);
      assert.strictEqual(scaffoldedCreate.reversibility, 'needs_undo_handler');
      assert.strictEqual(scaffoldedCreate.scaffolded, true);
      assert.strictEqual(scaffoldedCreate.undo, undefined);

      const irreversibleAudit = defineHttpProxyTool({
        id: 'proxy.sealPeriod',
        summary: 'Seal fiscal period',
        method: 'POST',
        baseUrl: 'http://localhost:8080',
        path: '/periods/:id/seal',
        pathParamKeys: ['id'],
        irreversibleReason: 'Statutory fiscal period lock cannot be reopened',
        input: z.object({ id: z.string() }),
        output: z.object({ createdId: z.string() }),
        goldenTests: [
          {
            name: 'boot-seal',
            mockPorts: () => ({ restProxy: mockGoldenProxy }),
            input: { id: '2026-Q1' },
            expectOutput: (o: { createdId: string }) => o.createdId === 'boot-res',
          },
        ],
      });
      assert.strictEqual(irreversibleAudit.reversibility, 'irreversible');

      const reversibleCreate = defineHttpProxyTool({
        id: 'proxy.createOrder',
        summary: 'Create reversible order',
        method: 'POST',
        baseUrl: 'http://localhost:8080',
        path: '/orders',
        input: z.object({ sku: z.string() }),
        output: z.object({ createdId: z.string() }),
        buildUndoPayload: (_input, data) => ({ orderId: (data as { createdId: string }).createdId }),
        undo: async (undoPayload) => {
          deletedIds.push(String((undoPayload as { orderId: string }).orderId));
          return { deleted: true };
        },
        goldenTests: [
          {
            name: 'boot-create',
            mockPorts: () => ({ restProxy: mockGoldenProxy }),
            input: { sku: 'BOOT-1' },
            expectOutput: (o: { createdId: string }) => o.createdId === 'boot-res',
          },
        ],
      });
      assert.strictEqual(reversibleCreate.reversibility, 'reversible');

      const ledger = new InMemoryUndoLedger();
      const registry = await createRegistry({
        tools: [getInvoice, scaffoldedCreate, irreversibleAudit, reversibleCreate],
        requireExplicitReversibility: true,
      });
      const runtime = createRuntime({
        registry,
        undoLedger: ledger,
        systemSecret: TEST_SECRET,
        ports: { restProxy: proxyPort },
      });

      const readRes = await runtime.execute(
        'proxy.getInvoice',
        { callerRole: 'user', tenantId: 't-1', callerId: 'u-1', ports: {} },
        { id: 'inv-42' }
      );
      assert.deepStrictEqual(readRes.data, { id: 'inv-42', totalSar: 250 });

      const scaffoldedDry = await runtime.dryRun(
        'proxy.scaffoldedCreate',
        { callerRole: 'admin', tenantId: 't-1', callerId: 'u-1', ports: {} },
        { name: 'alpha' }
      );
      assert.strictEqual(scaffoldedDry.canExecute, false);
      assert.strictEqual(scaffoldedDry.reversible, false);
      assert.strictEqual(scaffoldedDry.reversibility, 'needs_undo_handler');
      assert.strictEqual(scaffoldedDry.scaffolded, true);
      assert.strictEqual(scaffoldedDry.dryRunApprovalToken, undefined);

      await assert.rejects(
        () =>
          runtime.execute(
            'proxy.scaffoldedCreate',
            { callerRole: 'admin', tenantId: 't-1', callerId: 'u-1', ports: {} },
            { name: 'alpha' }
          ),
        (err: unknown) =>
          err instanceof TaacError &&
          err.code === 'ERR_NEEDS_UNDO_HANDLER' &&
          err.statusCode === 403
      );

      // Reversible execute + undo lifecycle
      const dry = await runtime.dryRun(
        'proxy.createOrder',
        { callerRole: 'team', tenantId: 't-1', callerId: 'u-1', ports: {} },
        { sku: 'SKU-1' }
      );
      assert.strictEqual(dry.canExecute, true);
      const execRes = await runtime.execute(
        'proxy.createOrder',
        {
          callerRole: 'team',
          tenantId: 't-1',
          callerId: 'u-1',
          ports: {},
          dryRunApprovalToken: dry.dryRunApprovalToken,
        },
        { sku: 'SKU-1' }
      );
      assert.deepStrictEqual(execRes.data, { createdId: 'res-99' });
      assert.ok(execRes.undoToken);
      assert.deepStrictEqual(createdPayloads, [{ sku: 'SKU-1' }]);

      await runtime.undo(execRes.undoToken!, {
        callerRole: 'team',
        tenantId: 't-1',
        callerId: 'u-1',
      });
      assert.deepStrictEqual(deletedIds, ['res-99']);
    });
  });

  describe('3. Zero-Dep OpenAPI 3.0 / 3.1 Tool Draft Parser', () => {
    it('parses local $refs, cycles, allOf, PII categories, reversibility, outputDescriptors, and Zone A limits', () => {
      const openApi31Spec = {
        openapi: '3.1.0',
        servers: [{ url: 'https://erp.internal/api' }],
        components: {
          schemas: {
            Node: {
              type: 'object',
              properties: {
                id: { type: 'string' },
                parent: { $ref: '#/components/schemas/Node' },
              },
            },
            CitizenInput: {
              allOf: [
                {
                  type: 'object',
                  required: ['nationalId', 'iban'],
                  properties: {
                    nationalId: { type: 'string' },
                    iqamaNumber: { type: 'string' },
                    iban: { type: 'string' },
                    mobile: { type: 'string' },
                    contactEmail: { type: 'string', format: 'email' },
                    fullName: { type: 'string' },
                    streetAddress: { type: 'string' },
                    cardNumber: { type: 'string' },
                    apiToken: { type: 'string' },
                  },
                },
                { $ref: '#/components/schemas/Node' },
              ],
            },
            CitizenItem: {
              type: 'object',
              properties: {
                id: { type: 'string' },
                status: { type: 'string' },
              },
            },
          },
        },
        paths: {
          '/citizens': {
            get: {
              operationId: 'listCitizens',
              summary: 'List registered citizen profiles with pagination support',
              responses: {
                '200': {
                  description: 'OK',
                  content: {
                    'application/json': {
                      schema: {
                        type: 'object',
                        properties: {
                          items: {
                            type: 'array',
                            items: { $ref: '#/components/schemas/CitizenItem' },
                          },
                          total: { type: 'integer' },
                        },
                      },
                    },
                  },
                },
              },
            },
            post: {
              operationId: 'createCitizenRecordWithLongOperationName',
              summary: 'Create new citizen onboarding verification record',
              requestBody: {
                content: {
                  'application/json': {
                    schema: { $ref: '#/components/schemas/CitizenInput' },
                  },
                },
              },
              responses: {
                '201': {
                  description: 'Created',
                  content: {
                    'application/json': {
                      schema: { $ref: '#/components/schemas/CitizenItem' },
                    },
                  },
                },
              },
            },
          },
          '/citizens/{citizenId}': {
            parameters: [
              { name: 'citizenId', in: 'path', required: true, schema: { type: 'string' } },
            ],
            delete: {
              operationId: 'deleteCitizen',
              summary: 'Delete citizen',
              'x-irreversible-reason': 'Deletes citizen archive permanently',
              responses: { '204': { description: 'Deleted' } },
            },
          },
        },
      };

      const drafts = parseOpenApiToToolDrafts(JSON.stringify(openApi31Spec), {
        namespace: 'gov',
        trustVendorExtensions: true,
      });
      assert.strictEqual(drafts.length, 3);
      // Deterministic path + method order
      assert.strictEqual(drafts[0]!.method, 'GET');
      assert.strictEqual(drafts[1]!.method, 'POST');
      assert.strictEqual(drafts[2]!.method, 'DELETE');

      for (const draft of drafts) {
        assert.ok(draft.summary.length <= 25, `summary too long: ${draft.summary}`);
        const catalogLine = `- ${draft.toolId}${draft.mutates ? ' [mut]' : ''}: ${draft.summary}`;
        assert.ok(catalogLine.length <= 60, `catalog line too long: ${catalogLine}`);
        assert.ok(estimateTokenCount(catalogLine) <= 25);
        assert.strictEqual(draft.baseUrl, 'https://erp.internal/api');
      }

      const getDraft = drafts[0]!;
      assert.strictEqual(getDraft.mutates, false);
      assert.strictEqual(getDraft.reversibility, 'reversible');
      assert.strictEqual(getDraft.scaffolded, false);
      assert.strictEqual(getDraft.outputDescriptor?.kind, 'table');
      assert.strictEqual(getDraft.outputDescriptor?.itemsPath, 'items');

      const postDraft = drafts[1]!;
      assert.strictEqual(postDraft.mutates, true);
      assert.strictEqual(postDraft.reversibility, 'needs_undo_handler');
      assert.strictEqual(postDraft.scaffolded, true);
      assert.strictEqual(postDraft.outputDescriptor?.kind, 'kv');

      const byName = new Map(postDraft.bodyFields.map((f) => [f.name, f.piiCategory]));
      assert.strictEqual(byName.get('nationalId'), 'saudi_national_id');
      assert.strictEqual(byName.get('iqamaNumber'), 'iqama');
      assert.strictEqual(byName.get('iban'), 'saudi_iban');
      assert.strictEqual(byName.get('mobile'), 'phone');
      assert.strictEqual(byName.get('contactEmail'), 'email');
      assert.strictEqual(byName.get('fullName'), 'name');
      assert.strictEqual(byName.get('streetAddress'), 'address');
      assert.strictEqual(byName.get('cardNumber'), 'credit_card');
      assert.strictEqual(byName.get('apiToken'), 'secret');

      const deleteDraft = drafts[2]!;
      assert.strictEqual(deleteDraft.reversibility, 'irreversible');
      assert.strictEqual(deleteDraft.irreversibleReason, 'Deletes citizen archive permanently');
      assert.strictEqual(deleteDraft.pathParams[0]?.name, 'citizenId');
      assert.strictEqual(inferOpenApiPiiCategory('customerIban'), 'saudi_iban');

      assert.throws(
        () =>
          parseOpenApiToToolDrafts({
            openapi: '3.0.3',
            paths: {
              '/ext': {
                get: {
                  responses: {
                    '200': {
                      description: 'OK',
                      content: {
                        'application/json': {
                          schema: { $ref: 'https://evil.example.com/schema.json' },
                        },
                      },
                    },
                  },
                },
              },
            },
          }),
        (err: unknown) => err instanceof TaacError && err.code === 'ERR_INPUT_VALIDATION_FAILED'
      );

      // W7: Deeply nested external $refs across properties, items, additionalProperties, and multi-branch oneOf fail closed
      const nestedEvilSchemas: Array<Record<string, unknown>> = [
        {
          type: 'object',
          properties: {
            profile: {
              type: 'object',
              properties: {
                secretRef: { $ref: 'https://evil.example.com/nested-prop.json' },
              },
            },
          },
        },
        {
          type: 'object',
          properties: {
            tags: {
              type: 'array',
              items: { $ref: 'https://evil.example.com/array-item.json' },
            },
          },
        },
        {
          type: 'object',
          properties: {
            attrs: {
              type: 'object',
              additionalProperties: { $ref: 'https://evil.example.com/map-val.json' },
            },
          },
        },
        {
          oneOf: [
            { type: 'object', properties: { safe: { type: 'string' } } },
            { type: 'object', properties: { nested: { $ref: 'https://evil.example.com/oneof.json' } } },
          ],
        },
      ];
      for (const schema of nestedEvilSchemas) {
        assert.throws(
          () =>
            parseOpenApiToToolDrafts({
              openapi: '3.1.0',
              paths: {
                '/deep-ext': {
                  post: {
                    requestBody: { content: { 'application/json': { schema } } },
                    responses: { '200': { description: 'OK' } },
                  },
                },
              },
            }),
          (err: unknown) => err instanceof TaacError && err.code === 'ERR_INPUT_VALIDATION_FAILED'
        );
      }

      // Direct cyclic JS object graph in OpenAPI schema terminates cleanly without stack overflow
      const cyclicProp: Record<string, unknown> = { type: 'object' };
      cyclicProp.properties = { next: cyclicProp, label: { type: 'string' } };
      const cyclicDrafts = parseOpenApiToToolDrafts({
        openapi: '3.1.0',
        paths: {
          '/cyclic-js': {
            post: {
              requestBody: {
                content: {
                  'application/json': {
                    schema: { type: 'object', properties: { root: cyclicProp } },
                  },
                },
              },
              responses: { '200': { description: 'OK' } },
            },
          },
        },
      });
      assert.strictEqual(cyclicDrafts.length, 1);
      assert.strictEqual(cyclicDrafts[0]!.bodyFields[0]?.name, 'root');
    });
  });

  describe('4. HTTP Adapter Ephemeral CallerCredentialsPort Integration', () => {
    it('wires ephemeral credentials into proxy & streaming routes, rejects body credentials, and scrubs HTTP error responses', async () => {
      const seenAuthHeaders: Array<string | undefined> = [];
      const seenCookieHeaders: Array<string | undefined> = [];
      const seenApiKeys: Array<string | undefined> = [];
      let enumerableLeakDetected = false;

      const proxyPort = createRestProxyPort({
        allowedCredentialOrigins: ['http://127.0.0.1:8080'],
        allowCookieForwarding: true,
        allowedForwardHeaders: ['x-upstream-key'],
        fetch: async (_input, init) => {
          const hdrs = new Headers(init?.headers);
          seenAuthHeaders.push(hdrs.get('authorization') ?? undefined);
          seenCookieHeaders.push(hdrs.get('cookie') ?? undefined);
          seenApiKeys.push(hdrs.get('x-upstream-key') ?? undefined);
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        },
      });

      const inspectTool = defineTool({
        id: 'http.credCheck',
        version: '1.0.0',
        summary: 'Check ephemeral credentials in HTTP context',
        mutates: false,
        policy: { minRole: 'team' },
        input: z.object({ failWithSecret: z.boolean().default(false) }),
        output: z.object({
          enumerable: z.boolean(),
          hasPort: z.boolean(),
          authPrefix: z.string(),
        }),
        execute: async (input, ctx) => {
          const isEnumerable = Object.keys(ctx).includes('callerCredentials');
          if (isEnumerable) enumerableLeakDetected = true;

          if (input.failWithSecret) {
            throw new Error(
              `Leak attempt: ${ctx.callerCredentials?.getAuthorization() ?? ''} and key ${ctx.callerCredentials?.getExtraHeader('x-upstream-key') ?? ''}`
            );
          }

          await proxyPort.request({
            method: 'GET',
            baseUrl: 'http://127.0.0.1:8080',
            pathTemplate: '/check',
            callerCredentials: ctx.callerCredentials,
          });

          return {
            data: {
              enumerable: isEnumerable,
              hasPort: isCallerCredentialsPort(ctx.callerCredentials),
              authPrefix: (ctx.callerCredentials?.getAuthorization() ?? '').slice(0, 6),
            },
          };
        },
        goldenTests: [
          {
            name: 'boot-cred-check',
            mockPorts: () => ({}),
            input: { failWithSecret: false },
            expectOutput: (o) => typeof o.hasPort === 'boolean',
          },
        ],
      });

      const runtime = createRuntime({
        registry: await createRegistry([inspectTool]),
        undoLedger: new InMemoryUndoLedger(),
        systemSecret: TEST_SECRET,
      });

      seenAuthHeaders.length = 0;
      seenCookieHeaders.length = 0;
      seenApiKeys.length = 0;

      const app = createHttpAdapter(runtime, {
        forwardCallerCredentials: { allowedHeaders: ['x-upstream-key'], includeCookie: true },
        contextFactory: async () => ({ callerRole: 'team', tenantId: 't-http', callerId: 'u-http' }),
      });

      // Standard POST /taac/tools/:toolId/execute
      const okResp = await app.request('/taac/tools/http.credCheck/execute', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: 'Bearer secret-http-bearer-123456',
          cookie: 'sid=http-cookie-secret-987654',
          'x-upstream-key': 'up-key-secret-abc',
        },
        body: JSON.stringify({ failWithSecret: false }),
      });
      assert.strictEqual(okResp.status, 200);
      const okJson = (await okResp.json()) as {
        data: { enumerable: boolean; hasPort: boolean; authPrefix: string };
      };
      assert.strictEqual(enumerableLeakDetected, false);
      assert.strictEqual(okJson.data.enumerable, false);
      assert.strictEqual(okJson.data.hasPort, true);
      assert.strictEqual(okJson.data.authPrefix, 'Bearer');
      assert.deepStrictEqual(seenAuthHeaders, ['Bearer secret-http-bearer-123456']);
      assert.deepStrictEqual(seenCookieHeaders, ['sid=http-cookie-secret-987654']);
      assert.deepStrictEqual(seenApiKeys, ['up-key-secret-abc']);

      // Error response scrubs bearer token & upstream key
      const errResp = await app.request('/taac/tools/http.credCheck/execute', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: 'Bearer secret-http-bearer-123456',
          'x-upstream-key': 'up-key-secret-abc',
        },
        body: JSON.stringify({ failWithSecret: true }),
      });
      assert.strictEqual(errResp.status, 500);
      const errText = await errResp.text();
      assert.strictEqual(errText.includes('secret-http-bearer-123456'), false);
      assert.strictEqual(errText.includes('up-key-secret-abc'), false);

      // Streaming NDJSON route forwards credentials and scrubs streaming errors
      const streamOk = await app.request('/taac/tools/http.credCheck/execute', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/x-ndjson',
          authorization: 'Bearer stream-secret-token-777777',
          'x-upstream-key': 'stream-up-key-888',
        },
        body: JSON.stringify({ failWithSecret: false }),
      });
      assert.strictEqual(streamOk.status, 200);
      const streamOkText = await streamOk.text();
      assert.strictEqual(streamOkText.includes('"hasPort":true'), true);
      assert.strictEqual(streamOkText.includes('stream-secret-token-777777'), false);

      const streamErr = await app.request('/taac/tools/http.credCheck/execute', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'text/event-stream',
          authorization: 'Bearer stream-err-secret-555555',
          'x-upstream-key': 'stream-err-key-666',
        },
        body: JSON.stringify({ failWithSecret: true }),
      });
      assert.strictEqual(streamErr.status, 200);
      const streamErrText = await streamErr.text();
      assert.strictEqual(streamErrText.includes('stream-err-secret-555555'), false);
      assert.strictEqual(streamErrText.includes('stream-err-key-666'), false);

      // Rejects client-supplied callerCredentials inside JSON body (403 ERR_RBAC_DENIED)
      const spoofResp = await app.request('/taac/tools/http.credCheck/execute', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          failWithSecret: false,
          callerCredentials: { authorization: 'Bearer injected' },
        }),
      });
      assert.strictEqual(spoofResp.status, 403);
      const spoofJson = (await spoofResp.json()) as { error: { code: string } };
      assert.strictEqual(spoofJson.error.code, 'ERR_RBAC_DENIED');

      // Disabled forwarding omits callerCredentials
      const disabledApp = createHttpAdapter(runtime, {
        forwardCallerCredentials: false,
        contextFactory: async () => ({ callerRole: 'team', tenantId: 't-http', callerId: 'u-http' }),
      });
      const disabledResp = await disabledApp.request('/taac/tools/http.credCheck/execute', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: 'Bearer should-not-forward-999999',
        },
        body: JSON.stringify({ failWithSecret: false }),
      });
      assert.strictEqual(disabledResp.status, 200);
      const disabledJson = (await disabledResp.json()) as { data: { hasPort: boolean } };
      assert.strictEqual(disabledJson.data.hasPort, false);

      // JTAC-06: HTTP defaults forwardCallerCredentials to false
      const defaultApp = createHttpAdapter(runtime, {
        contextFactory: async () => ({ callerRole: 'team', tenantId: 't-http', callerId: 'u-http' }),
      });
      const defaultResp = await defaultApp.request('/taac/tools/http.credCheck/execute', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: 'Bearer default-blocked-token',
          cookie: 'sid=default-blocked-cookie',
          'x-csrf-token': 'default-blocked-csrf',
        },
        body: JSON.stringify({ failWithSecret: false }),
      });
      assert.strictEqual(defaultResp.status, 200);
      const defaultJson = (await defaultResp.json()) as { data: { hasPort: boolean } };
      assert.strictEqual(defaultJson.data.hasPort, false);

      // JTAC-06: forwardCallerCredentials: true omits Cookie/X-CSRF-Token/X-XSRF-Token and RestProxyPort requires matching allowedCredentialOrigins
      const proxyCaptured: Array<{ url: string; headers: Record<string, string> }> = [];
      const strictOriginProxy = createRestProxyPort({
        allowedHosts: ['localhost', '127.0.0.1'],
        allowedCredentialOrigins: ['http://127.0.0.1:8080'],
        fetch: async (input, init) => {
          const outHeaders: Record<string, string> = {};
          new Headers(init?.headers).forEach((v, k) => {
            outHeaders[k] = v;
          });
          proxyCaptured.push({ url: String(input), headers: outHeaders });
          return new Response(JSON.stringify({ ok: true }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        },
      });
      const noOriginProxy = createRestProxyPort({
        allowedHosts: ['localhost', '127.0.0.1'],
        fetch: async (input, init) => {
          const outHeaders: Record<string, string> = {};
          new Headers(init?.headers).forEach((v, k) => {
            outHeaders[k] = v;
          });
          proxyCaptured.push({ url: String(input), headers: outHeaders });
          return new Response(JSON.stringify({ ok: true }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        },
      });
      const optInInspectTool = defineTool({
        id: 'http.optInInspect',
        version: '1.0.0',
        summary: 'Inspect opted-in headers',
        mutates: false,
        policy: { minRole: 'team' },
        input: z.object({ targetBase: z.string() }),
        output: z.object({
          hasCookie: z.boolean(),
          hasCsrf: z.boolean(),
          hasXsrf: z.boolean(),
          hasApiKey: z.boolean(),
        }),
        execute: async (input, ctx) => {
          await strictOriginProxy.request({
            method: 'GET',
            baseUrl: input.targetBase,
            pathTemplate: '/ping',
            callerCredentials: ctx.callerCredentials,
          });
          await noOriginProxy.request({
            method: 'GET',
            baseUrl: input.targetBase,
            pathTemplate: '/ping-no-origin',
            callerCredentials: ctx.callerCredentials,
          });
          return {
            data: {
              hasCookie: Boolean(ctx.callerCredentials?.hasCookie),
              hasCsrf: ctx.callerCredentials?.getExtraHeader('x-csrf-token') !== undefined,
              hasXsrf: ctx.callerCredentials?.getExtraHeader('x-xsrf-token') !== undefined,
              hasApiKey: ctx.callerCredentials?.getExtraHeader('x-api-key') !== undefined,
            },
          };
        },
        goldenTests: [
          {
            name: 'boot-optin-inspect',
            mockPorts: () => ({}),
            input: { targetBase: 'http://127.0.0.1:8080' },
            expectOutput: (o) => typeof o.hasApiKey === 'boolean',
          },
        ],
      });
      const optInRuntime = createRuntime({
        registry: await createRegistry([optInInspectTool]),
        undoLedger: new InMemoryUndoLedger(),
        systemSecret: TEST_SECRET,
      });
      proxyCaptured.length = 0;
      const optInApp = createHttpAdapter(optInRuntime, {
        forwardCallerCredentials: true,
        contextFactory: async () => ({ callerRole: 'team', tenantId: 't-http', callerId: 'u-http' }),
      });
      const optInMatchRes = await optInApp.request('/taac/tools/http.optInInspect/execute', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: 'Bearer optin-bearer-123456',
          cookie: 'sid=optin-cookie-123456',
          'x-csrf-token': 'optin-csrf-123456',
          'x-xsrf-token': 'optin-xsrf-123456',
          'x-api-key': 'optin-apikey-123456',
        },
        body: JSON.stringify({ targetBase: 'http://127.0.0.1:8080' }),
      });
      assert.strictEqual(optInMatchRes.status, 200);
      const optInMatchJson = (await optInMatchRes.json()) as {
        data: { hasCookie: boolean; hasCsrf: boolean; hasXsrf: boolean; hasApiKey: boolean };
      };
      assert.deepStrictEqual(optInMatchJson.data, {
        hasCookie: false,
        hasCsrf: false,
        hasXsrf: false,
        hasApiKey: true,
      });
      assert.strictEqual(proxyCaptured[0]!.headers['authorization'], 'Bearer optin-bearer-123456');
      assert.strictEqual(proxyCaptured[0]!.headers['x-api-key'], 'optin-apikey-123456');
      assert.strictEqual(proxyCaptured[0]!.headers['cookie'], undefined);
      assert.strictEqual(proxyCaptured[0]!.headers['x-csrf-token'], undefined);
      // Without allowedCredentialOrigins, noOriginProxy never attaches authorization/x-api-key
      assert.strictEqual(proxyCaptured[1]!.headers['authorization'], undefined);
      assert.strictEqual(proxyCaptured[1]!.headers['x-api-key'], undefined);

      // Mismatched origin (http://localhost:8080 != http://127.0.0.1:8080) omits credentials
      proxyCaptured.length = 0;
      const optInMismatchRes = await optInApp.request('/taac/tools/http.optInInspect/execute', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: 'Bearer optin-bearer-mismatch',
          'x-api-key': 'optin-apikey-mismatch',
        },
        body: JSON.stringify({ targetBase: 'http://localhost:8080' }),
      });
      assert.strictEqual(optInMismatchRes.status, 200);
      assert.strictEqual(proxyCaptured[0]!.headers['authorization'], undefined);
      assert.strictEqual(proxyCaptured[0]!.headers['x-api-key'], undefined);
    });
  });
});
