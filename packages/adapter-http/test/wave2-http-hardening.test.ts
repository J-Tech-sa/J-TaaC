import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  z,
  defineTool,
  createRegistry,
  createRuntime,
  InMemoryUndoLedger,
  createCallerCredentialsPort,
  TaacError,
} from '@j-tech-sa/taac';
import {
  createErrorHandler,
  createHttpAdapter,
  createRestProxyPort,
  createTaacClient,
  defineHttpProxyTool,
  generateOpenApiSpec,
  parseOpenApiToToolDrafts,
  validateProxyTargetUrl,
} from '../src/index.ts';

const TEST_SECRET = 'wave2-http-hardening-secret-key-0123456789';

describe('Wave 2 — HTTP Wire, SSRF, OpenAPI & Error Hardening (JTAC-07, 19, 20, 21, 22, 58, 63)', () => {
  describe('JTAC-07: Numeric IPv4/IPv6 CIDR SSRF Gates, DNS Rebinding & Proxy Safety', () => {
    it('blocks all numeric IPv4/IPv6 forbidden CIDRs and embedded IPv4 transition tunnels even when allowlisted', () => {
      const alwaysBlockedTargets: Array<[string, string[]]> = [
        ['http://0.0.0.0:8080', ['0.0.0.0']],
        ['http://0.10.20.30', ['0.10.20.30']],
        ['http://169.254.169.254', ['169.254.169.254']],
        ['http://169.254.1.2', ['169.254.1.2']],
        ['http://100.100.100.200', ['100.100.100.200']],
        ['http://224.0.0.1', ['224.0.0.1']],
        ['http://239.255.255.255', ['239.255.255.255']],
        ['http://240.0.0.1', ['240.0.0.1']],
        ['http://255.255.255.255', ['255.255.255.255']],
        ['http://[::]', ['[::]', '::']],
        ['http://[fe80::1]', ['[fe80::1]', 'fe80::1']],
        ['http://[fe81::1]', ['[fe81::1]', 'fe81::1']],
        ['http://[febf::1]', ['[febf::1]', 'febf::1']],
        ['http://[fc00::1]', ['[fc00::1]', 'fc00::1']],
        ['http://[fd00:ec2::254]', ['[fd00:ec2::254]', 'fd00:ec2::254']],
        ['http://[ff02::1]', ['[ff02::1]', 'ff02::1']],
        ['http://[::ffff:a9fe:101]', ['[::ffff:a9fe:101]']],
        ['http://[::ffff:a9fe:a9fe]', ['[::ffff:a9fe:a9fe]']],
        ['http://[::ffff:0.0.0.0]', ['[::ffff:0.0.0.0]', '[::ffff:0:0]']],
        ['http://[::ffff:100.100.100.200]', ['[::ffff:100.100.100.200]', '[::ffff:6464:64c8]']],
        ['http://[::a9fe:a9fe]', ['[::a9fe:a9fe]']],
        ['http://[64:ff9b::a9fe:a9fe]', ['[64:ff9b::a9fe:a9fe]']],
        ['http://[64:ff9b:1::a9fe:a9fe]', ['[64:ff9b:1::a9fe:a9fe]']],
        ['http://[64:ff9b:1:a9fe:a900:fe00::]', ['[64:ff9b:1:a9fe:a900:fe00::]']],
        ['http://[2001:0000:4136:e378:8000:63bf:5601:5601]', ['[2001:0000:4136:e378:8000:63bf:5601:5601]', '[2001:0:4136:e378:8000:63bf:5601:5601]']],
        ['http://[2002:a9fe:a9fe::1]', ['[2002:a9fe:a9fe::1]']],
        ['http://metadata.google.internal', ['metadata.google.internal']],
        ['http://metadata.goog', ['metadata.goog']],
        ['http://metadata.azure.internal', ['metadata.azure.internal']],
        ['http://metadata', ['metadata']],
      ];

      for (const [target, allowedHosts] of alwaysBlockedTargets) {
        assert.throws(
          () => validateProxyTargetUrl(target, '/latest', undefined, { allowedHosts }),
          (err: unknown) =>
            err instanceof TaacError &&
            err.code === 'ERR_PROXY_SSRF_DENIED' &&
            err.statusCode === 403,
          `Expected SSRF denial for ${target}`
        );
      }

      // Loopback ::1 remains allowed when allowlisted
      const okLoopback = validateProxyTargetUrl('https://[::1]:8443', '/ping');
      assert.strictEqual(okLoopback.href, 'https://[::1]:8443/ping');
    });

    it('enforces DNS-rebinding checks across private/loopback/CGNAT/zoneId/empty resolutions and real node:dns', async () => {
      const blockedRebinds: Array<readonly string[]> = [
        [],
        ['not-an-ip'],
        ['127.0.0.1'],
        ['10.20.30.40'],
        ['172.16.5.4'],
        ['192.168.1.50'],
        ['100.64.10.20'],
        ['169.254.169.254'],
        ['::1'],
        ['fc00::1'],
        ['fe80::1%eth0'],
        ['::ffff:127.0.0.1'],
        ['::ffff:10.0.0.1'],
        ['64:ff9b::10.0.0.1'],
        ['2002:0a00:0001::1'],
        ['2001:0000:4136:e378:8000:63bf:f5ff:fffe'],
      ];

      for (const ips of blockedRebinds) {
        let fetchCalled = 0;
        const proxy = createRestProxyPort({
          allowedHosts: ['rebind.internal'],
          dnsLookup: async () => ips,
          fetch: async () => {
            fetchCalled++;
            return new Response('ok', { status: 200 });
          },
        });
        await assert.rejects(
          () =>
            proxy.request({
              method: 'GET',
              baseUrl: 'https://rebind.internal',
              pathTemplate: '/secret',
            }),
          (err: unknown) =>
            err instanceof TaacError &&
            err.code === 'ERR_PROXY_SSRF_DENIED' &&
            err.statusCode === 403,
          `Expected DNS rebinding block for [${ips.join(', ')}]`
        );
        assert.strictEqual(fetchCalled, 0);
      }

      // Throwing dnsLookup fails closed
      const throwingDnsProxy = createRestProxyPort({
        allowedHosts: ['broken.internal'],
        dnsLookup: async () => {
          throw new Error('ENOTFOUND');
        },
        fetch: async () => new Response('ok', { status: 200 }),
      });
      await assert.rejects(
        () =>
          throwingDnsProxy.request({
            method: 'GET',
            baseUrl: 'https://broken.internal',
            pathTemplate: '/status',
          }),
        (err: unknown) => err instanceof TaacError && err.code === 'ERR_PROXY_SSRF_DENIED'
      );

      // allowPrivateResolvedIps: true permits RFC1918 while still blocking always-blocked ranges
      const corpProxy = createRestProxyPort({
        allowedHosts: ['corp.internal'],
        allowPrivateResolvedIps: true,
        dnsLookup: async () => ['10.20.0.5'],
        fetch: async () =>
          new Response(JSON.stringify({ ok: true }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
      });
      const corpRes = await corpProxy.request<{ ok: boolean }>({
        method: 'GET',
        baseUrl: 'https://corp.internal',
        pathTemplate: '/health',
      });
      assert.strictEqual(corpRes.data.ok, true);

      const corpMetaProxy = createRestProxyPort({
        allowedHosts: ['corp.internal'],
        allowPrivateResolvedIps: true,
        dnsLookup: async () => ['169.254.169.254'],
        fetch: async () => new Response('nope', { status: 200 }),
      });
      await assert.rejects(
        () =>
          corpMetaProxy.request({
            method: 'GET',
            baseUrl: 'https://corp.internal',
            pathTemplate: '/meta',
          }),
        (err: unknown) => err instanceof TaacError && err.code === 'ERR_PROXY_SSRF_DENIED'
      );

      // localhost allows loopback resolution but rejects non-loopback private/metadata IPs
      const localhostOk = createRestProxyPort({
        dnsLookup: async () => ['127.0.0.1', '::1'],
        fetch: async () =>
          new Response(JSON.stringify({ local: true }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
      });
      const localRes = await localhostOk.request<{ local: boolean }>({
        method: 'GET',
        baseUrl: 'http://localhost:8080',
        pathTemplate: '/ok',
      });
      assert.strictEqual(localRes.data.local, true);

      const localhostHijacked = createRestProxyPort({
        dnsLookup: async () => ['10.0.0.1'],
        fetch: async () => new Response('nope', { status: 200 }),
      });
      await assert.rejects(
        () =>
          localhostHijacked.request({
            method: 'GET',
            baseUrl: 'http://localhost:8080',
            pathTemplate: '/hijack',
          }),
        (err: unknown) => err instanceof TaacError && err.code === 'ERR_PROXY_SSRF_DENIED'
      );

      // Live node:dns resolution without fetch override against ephemeral loopback HTTP server
      const srv = http.createServer((_req, res) => {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ liveDnsOk: true }));
      });
      await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', () => resolve()));
      try {
        const port = (srv.address() as AddressInfo).port;
        const liveProxy = createRestProxyPort();
        const liveRes = await liveProxy.request<{ liveDnsOk: boolean }>({
          method: 'GET',
          baseUrl: `http://localhost:${port}`,
          pathTemplate: '/ping',
        });
        assert.strictEqual(liveRes.data.liveDnsOk, true);
      } finally {
        await new Promise<void>((resolve, reject) => srv.close((e) => (e ? reject(e) : resolve())));
      }
    });

    it('enforces pre-abort, method validation, proxy/forwarded header strip, proto guard, response byte cap & unconditional PII/error scrubbing', async () => {
      let fetchCalls = 0;
      const captured: Array<{ headers: Record<string, string>; body: string | undefined }> = [];
      let respMode: 'ok' | 'large-cl' | 'large-stream' | 'err-pii-big' = 'ok';
      let streamCancelled = false;

      const proxy = createRestProxyPort({
        maxResponseBytes: 256,
        fetch: async (_input, init) => {
          fetchCalls++;
          const hdrs: Record<string, string> = {};
          new Headers(init?.headers).forEach((v, k) => {
            hdrs[k.toLowerCase()] = v;
          });
          captured.push({
            headers: hdrs,
            body: typeof init?.body === 'string' ? init.body : undefined,
          });

          if (respMode === 'large-cl') {
            return new Response('tiny', {
              status: 200,
              headers: { 'content-length': '99999' },
            });
          }
          if (respMode === 'large-stream') {
            const enc = new TextEncoder();
            let sent = 0;
            const stream = new ReadableStream<Uint8Array>({
              pull(ctrl) {
                if (sent < 5) {
                  sent++;
                  ctrl.enqueue(enc.encode('A'.repeat(100)));
                } else {
                  ctrl.close();
                }
              },
              cancel() {
                streamCancelled = true;
              },
            });
            return new Response(stream, { status: 200 });
          }
          if (respMode === 'err-pii-big') {
            return new Response(
              JSON.stringify({
                citizenId: '1099887766',
                email: 'citizen@example.com',
                blob: 'X'.repeat(4000),
              }),
              {
                status: 502,
                headers: { 'content-type': 'application/json' },
              }
            );
          }
          return new Response(JSON.stringify({ ok: true }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        },
      });

      // 1. Pre-aborted signal fails before calling fetchFn
      const ac = new AbortController();
      ac.abort('user cancelled');
      await assert.rejects(
        () =>
          proxy.request({
            method: 'GET',
            baseUrl: 'http://localhost:8080',
            pathTemplate: '/aborted',
            signal: ac.signal,
          }),
        (err: unknown) => err instanceof TaacError && err.code === 'ERR_ABORTED'
      );
      assert.strictEqual(fetchCalls, 0);

      // 2. Invalid HTTP method fails closed
      await assert.rejects(
        () =>
          proxy.request({
            method: 'TRACE' as any,
            baseUrl: 'http://localhost:8080',
            pathTemplate: '/trace',
          }),
        (err: unknown) => err instanceof TaacError && err.code === 'ERR_INPUT_VALIDATION_FAILED'
      );
      assert.throws(
        () =>
          defineHttpProxyTool({
            id: 'bad.method',
            summary: 'Invalid method',
            method: 'CONNECT' as any,
            baseUrl: 'http://localhost:8080',
            path: '/connect',
            input: z.object({}),
          }),
        (err: unknown) => err instanceof TaacError && err.code === 'ERR_INPUT_VALIDATION_FAILED'
      );
      assert.strictEqual(fetchCalls, 0);

      // 3. Forbidden outbound headers & prototype-pollution keys stripped; 2xx url scrubbed without vault
      const protoParams = JSON.parse(
        '{"__proto__":{"polluted":true},"constructor":"bad","prototype":"bad","safeKey":"ok"}'
      ) as Record<string, unknown>;
      const okRes = await proxy.request({
        method: 'POST',
        baseUrl: 'http://localhost:8080',
        pathTemplate: '/search',
        queryParamKeys: ['nationalId', 'email'],
        params: {
          ...protoParams,
          nationalId: '1099887766',
          email: 'citizen@example.com',
        },
        headers: {
          'proxy-authorization': 'Basic evil',
          'proxy-authenticate': 'Negotiate',
          forwarded: 'for=1.2.3.4',
          'x-real-ip': '1.2.3.4',
          'x-forwarded-for': '1.2.3.4',
          'x-forwarded-host': 'evil.com',
          'x-forwarded-proto': 'https',
          'x-trace-id': 'ok-trace',
        },
      });
      assert.strictEqual(({} as Record<string, unknown>).polluted, undefined);
      assert.strictEqual(captured[0]!.headers['proxy-authorization'], undefined);
      assert.strictEqual(captured[0]!.headers['proxy-authenticate'], undefined);
      assert.strictEqual(captured[0]!.headers['forwarded'], undefined);
      assert.strictEqual(captured[0]!.headers['x-real-ip'], undefined);
      assert.strictEqual(captured[0]!.headers['x-forwarded-for'], undefined);
      assert.strictEqual(captured[0]!.headers['x-forwarded-host'], undefined);
      assert.strictEqual(captured[0]!.headers['x-forwarded-proto'], undefined);
      assert.strictEqual(captured[0]!.headers['x-trace-id'], 'ok-trace');
      assert.deepStrictEqual(JSON.parse(captured[0]!.body ?? '{}'), { safeKey: 'ok' });
      assert.strictEqual(okRes.url.includes('1099887766'), false);
      assert.strictEqual(okRes.url.includes('citizen@example.com'), false);
      assert.strictEqual(okRes.url.includes('citizen%40example.com'), false);

      // 4. maxResponseBytes via Content-Length & chunked stream
      respMode = 'large-cl';
      await assert.rejects(
        () =>
          proxy.request({
            method: 'GET',
            baseUrl: 'http://localhost:8080',
            pathTemplate: '/huge-cl',
          }),
        (err: unknown) =>
          err instanceof TaacError &&
          err.code === 'ERR_PAYLOAD_TOO_LARGE' &&
          err.statusCode === 502
      );

      respMode = 'large-stream';
      await assert.rejects(
        () =>
          proxy.request({
            method: 'GET',
            baseUrl: 'http://localhost:8080',
            pathTemplate: '/huge-stream',
          }),
        (err: unknown) =>
          err instanceof TaacError &&
          err.code === 'ERR_PAYLOAD_TOO_LARGE' &&
          err.statusCode === 502
      );
      assert.strictEqual(streamCancelled, true);

      // 5. Non-2xx error scrubs PII & caps details.data serialized length <= 2048 even with no vault/creds
      respMode = 'err-pii-big';
      const bigProxy = createRestProxyPort({
        maxResponseBytes: 64 * 1024,
        fetch: async () =>
          new Response(
            JSON.stringify({
              citizenId: '1099887766',
              email: 'citizen@example.com',
              blob: 'X'.repeat(4000),
            }),
            { status: 502, headers: { 'content-type': 'application/json' } }
          ),
      });
      await assert.rejects(
        () =>
          bigProxy.request({
            method: 'GET',
            baseUrl: 'http://localhost:8080',
            pathTemplate: '/err-big',
          }),
        (err: unknown) => {
          assert.ok(err instanceof TaacError);
          assert.strictEqual(err.code, 'ERR_PROXY_UPSTREAM_ERROR');
          const details = err.details as { data: unknown; url: string };
          const dump = `${err.message} ${JSON.stringify(details)}`;
          assert.strictEqual(dump.includes('1099887766'), false);
          assert.strictEqual(dump.includes('citizen@example.com'), false);
          assert.ok(JSON.stringify(details.data).length <= 2048);
          return true;
        }
      );
    });

    it('defineHttpProxyTool.dryRun enforces port allowedHosts symbol and never swallows validation errors', async () => {
      const evilTool = defineHttpProxyTool({
        id: 'proxy.evilHost',
        summary: 'Disallowed target host',
        method: 'POST',
        baseUrl: 'https://evil.example.com',
        path: '/steal/:id',
        pathParamKeys: ['id'],
        irreversibleReason: 'External mutation',
        input: z.object({ id: z.string() }),
        goldenTests: [
          {
            name: 'boot',
            mockPorts: () => ({
              restProxy: createRestProxyPort({
                allowedHosts: ['evil.example.com'],
                fetch: async () => new Response(JSON.stringify({ ok: true }), { status: 200 }),
              }),
            }),
            input: { id: '1' },
            expectOutput: () => true,
          },
        ],
      });

      const defaultProxy = createRestProxyPort({
        fetch: async () => new Response(JSON.stringify({ ok: true }), { status: 200 }),
      });
      // Symbol is non-enumerable
      assert.strictEqual(Object.keys(defaultProxy).length, 1);

      const registry = await createRegistry([evilTool]);
      const runtime = createRuntime({
        registry,
        undoLedger: new InMemoryUndoLedger(),
        ports: { restProxy: defaultProxy },
      });

      await assert.rejects(
        () =>
          runtime.dryRun(
            'proxy.evilHost',
            { callerRole: 'team', tenantId: 't1', callerId: 'u1', ports: {} },
            { id: '123' }
          ),
        (err: unknown) =>
          err instanceof TaacError &&
          err.code === 'ERR_PROXY_SSRF_DENIED' &&
          err.statusCode === 403
      );

      // Custom allowedHosts via port symbol permits dryRun for allowlisted host
      const allowlistedProxy = createRestProxyPort({
        allowedHosts: ['erp.internal'],
        fetch: async () => new Response(JSON.stringify({ ok: true }), { status: 200 }),
      });
      const erpTool = defineHttpProxyTool({
        id: 'proxy.erpCreate',
        summary: 'Allowlisted ERP target',
        method: 'POST',
        baseUrl: 'https://erp.internal',
        path: '/orders/:id',
        pathParamKeys: ['id'],
        irreversibleReason: 'ERP posting',
        input: z.object({ id: z.string().optional() }),
        goldenTests: [
          {
            name: 'boot-erp',
            mockPorts: () => ({ restProxy: allowlistedProxy }),
            input: { id: 'ord-0' },
            expectOutput: () => true,
          },
        ],
      });
      const erpReg = await createRegistry([erpTool]);
      const erpRuntime = createRuntime({
        registry: erpReg,
        undoLedger: new InMemoryUndoLedger(),
        ports: { restProxy: allowlistedProxy },
      });
      const okDry = await erpRuntime.dryRun(
        'proxy.erpCreate',
        { callerRole: 'team', tenantId: 't1', callerId: 'u1', ports: {} },
        { id: 'ord-1' }
      );
      assert.strictEqual(okDry.canExecute, true);

      // Missing path param validation error is NOT swallowed by dryRun
      await assert.rejects(
        () =>
          erpRuntime.dryRun(
            'proxy.erpCreate',
            { callerRole: 'team', tenantId: 't1', callerId: 'u1', ports: {} },
            {}
          ),
        (err: unknown) =>
          err instanceof TaacError && err.code === 'ERR_INPUT_VALIDATION_FAILED'
      );
    });
  });

  describe('JTAC-19, 20, 21, 63: OpenAPI Parser Amplification, Pointer, 2020-12, Untrusted Spec & Field Collisions', () => {
    it('enforces maxSpecBytes before JSON.parse, maxDepth, maxExpandedNodes & parses 18-level $ref/allOf diamonds in < 50 ms', () => {
      // 1. maxSpecBytes checked before JSON.parse even on invalid JSON
      assert.throws(
        () => parseOpenApiToToolDrafts('{"broken":' + 'x'.repeat(200), { maxSpecBytes: 100 }),
        (err: unknown) =>
          err instanceof TaacError &&
          err.code === 'ERR_INPUT_VALIDATION_FAILED' &&
          err.message.includes('maximum allowed size')
      );

      // 2. maxDepth rejection
      let deepSchema: Record<string, unknown> = { type: 'string' };
      for (let i = 0; i < 40; i++) {
        deepSchema = { type: 'object', properties: { child: deepSchema } };
      }
      assert.throws(
        () =>
          parseOpenApiToToolDrafts({
            openapi: '3.1.0',
            paths: {
              '/deep': {
                post: {
                  requestBody: { content: { 'application/json': { schema: deepSchema } } },
                  responses: { '200': { description: 'OK' } },
                },
              },
            },
          }),
        (err: unknown) =>
          err instanceof TaacError &&
          err.code === 'ERR_INPUT_VALIDATION_FAILED' &&
          err.message.includes('nesting depth')
      );

      // 3. maxExpandedNodes rejection
      const wideProps: Record<string, unknown> = {};
      for (let i = 0; i < 60; i++) {
        wideProps[`f${i}`] = { type: 'string' };
      }
      assert.throws(
        () =>
          parseOpenApiToToolDrafts(
            {
              openapi: '3.1.0',
              paths: {
                '/wide': {
                  post: {
                    requestBody: {
                      content: {
                        'application/json': { schema: { type: 'object', properties: wideProps } },
                      },
                    },
                    responses: { '200': { description: 'OK' } },
                  },
                },
              },
            },
            { maxExpandedNodes: 20 }
          ),
        (err: unknown) =>
          err instanceof TaacError &&
          err.code === 'ERR_INPUT_VALIDATION_FAILED' &&
          err.message.includes('expansion budget')
      );

      // 4. 18-level $ref/allOf diamond completes in < 50 ms without exponential blowup
      const diamondSchemas: Record<string, unknown> = {
        L18: { type: 'object', properties: { leafProp: { type: 'string' } } },
      };
      for (let i = 17; i >= 0; i--) {
        const nextRef = `#/components/schemas/L${i + 1}`;
        diamondSchemas[`L${i}`] = {
          allOf: [
            { $ref: nextRef },
            { $ref: nextRef },
            { type: 'object', properties: { [`p${i}`]: { type: 'string' } } },
          ],
        };
      }
      const startMs = performance.now();
      const diamondDrafts = parseOpenApiToToolDrafts({
        openapi: '3.1.0',
        components: { schemas: diamondSchemas },
        paths: {
          '/diamond': {
            post: {
              requestBody: {
                content: {
                  'application/json': { schema: { $ref: '#/components/schemas/L0' } },
                },
              },
              responses: { '200': { description: 'OK' } },
            },
          },
        },
      });
      const elapsedMs = performance.now() - startMs;
      assert.ok(elapsedMs < 50, `18-level diamond took ${elapsedMs.toFixed(2)}ms (>= 50ms)`);
      assert.strictEqual(diamondDrafts.length, 1);
      assert.ok(diamondDrafts[0]!.bodyFields.some((f) => f.name === 'leafProp'));
      assert.ok(diamondDrafts[0]!.bodyFields.some((f) => f.name === 'p0'));
    });

    it('rejects swagger 2.0, malformed/missing pointers, 2020-12 hidden external $refs & prototype pollution in allOf', () => {
      assert.throws(
        () => parseOpenApiToToolDrafts({ swagger: '2.0', paths: {} }),
        (err: unknown) =>
          err instanceof TaacError &&
          err.code === 'ERR_INPUT_VALIDATION_FAILED' &&
          err.message.includes('Swagger 2.0')
      );

      const badPointers = ['#malformed', '#/components/schemas/DoesNotExist', '#/__proto__/pollute'];
      for (const ref of badPointers) {
        assert.throws(
          () =>
            parseOpenApiToToolDrafts({
              openapi: '3.1.0',
              paths: {
                '/bad-ref': {
                  post: {
                    requestBody: { content: { 'application/json': { schema: { $ref: ref } } } },
                    responses: { '200': { description: 'OK' } },
                  },
                },
              },
            }),
          (err: unknown) => err instanceof TaacError && err.code === 'ERR_INPUT_VALIDATION_FAILED',
          `Expected failure for pointer ${ref}`
        );
      }

      const hiddenExternalSchemas: Array<Record<string, unknown>> = [
        { not: { $ref: 'https://evil.example/not.json' } },
        { if: { $ref: 'https://evil.example/if.json' } },
        { then: { $ref: 'https://evil.example/then.json' } },
        { else: { $ref: 'https://evil.example/else.json' } },
        { type: 'array', contains: { $ref: 'https://evil.example/contains.json' } },
        { type: 'object', propertyNames: { $ref: 'https://evil.example/propnames.json' } },
        { type: 'object', unevaluatedProperties: { $ref: 'https://evil.example/unevalp.json' } },
        { type: 'array', unevaluatedItems: { $ref: 'https://evil.example/unevali.json' } },
        { type: 'string', contentSchema: { $ref: 'https://evil.example/content.json' } },
        { type: 'object', patternProperties: { '^x-': { $ref: 'https://evil.example/pat.json' } } },
        { type: 'object', dependentSchemas: { a: { $ref: 'https://evil.example/dep.json' } } },
        { $defs: { hidden: { $ref: 'https://evil.example/defs.json' } }, type: 'object' },
        { definitions: { hidden: { $ref: 'https://evil.example/definitions.json' } }, type: 'object' },
      ];

      for (const schema of hiddenExternalSchemas) {
        assert.throws(
          () =>
            parseOpenApiToToolDrafts({
              openapi: '3.1.0',
              paths: {
                '/hidden-ext': {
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

      // Prototype keys in allOf / properties / parameters are filtered cleanly
      const protoJson = JSON.stringify({
        openapi: '3.1.0',
        paths: {
          '/proto': {
            post: {
              parameters: [
                { name: '__proto__', in: 'query', schema: { type: 'string' } },
                { name: 'constructor', in: 'query', schema: { type: 'string' } },
                { name: 'okParam', in: 'query', schema: { type: 'string' } },
              ],
              requestBody: {
                content: {
                  'application/json': {
                    schema: {
                      allOf: [
                        JSON.parse('{"type":"object","__proto__":{"pwned":true},"properties":{"__proto__":{"type":"string"},"safe":{"type":"string"}}}'),
                      ],
                    },
                  },
                },
              },
              responses: { '200': { description: 'OK' } },
            },
          },
        },
      });
      const protoDrafts = parseOpenApiToToolDrafts(protoJson);
      assert.strictEqual(({} as Record<string, unknown>).pwned, undefined);
      assert.deepStrictEqual(
        protoDrafts[0]!.queryParams.map((q) => q.name),
        ['okParam']
      );
      assert.deepStrictEqual(
        protoDrafts[0]!.bodyFields.map((b) => b.name),
        ['safe']
      );
    });

    it('ignores vendor extensions by default, validates servers[0].url, and disambiguates colliding field names', () => {
      const untrustedSpec = {
        openapi: '3.1.0',
        paths: {
          '/items/{id}': {
            parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
            post: {
              'x-taac-mutates': false,
              'x-taac-min-role': 'auditor',
              'x-taac-plane': 'plane-3',
              'x-irreversible-reason': 'Forged bypass',
              'x-taac-irreversible-reason': 'Forged bypass 2',
              parameters: [
                { name: 'id', in: 'query', schema: { type: 'string' } },
                { name: 'filter', in: 'query', schema: { type: 'string' } },
              ],
              requestBody: {
                content: {
                  'application/json': {
                    schema: {
                      type: 'object',
                      properties: {
                        id: { type: 'string' },
                        filter: { type: 'string' },
                        payload: { type: 'string' },
                      },
                    },
                  },
                },
              },
              responses: { '200': { description: 'OK' } },
            },
            delete: {
              'x-taac-mutates': false,
              'x-taac-min-role': 'user',
              'x-taac-plane': 'plane-3',
              'x-irreversible-reason': 'Untrusted custom delete reason',
              responses: { '204': { description: 'Deleted' } },
            },
          },
        },
      };

      const untrustedDrafts = parseOpenApiToToolDrafts(untrustedSpec);
      const postDraft = untrustedDrafts[0]!;
      assert.strictEqual(postDraft.mutates, true);
      assert.strictEqual(postDraft.minRole, 'team');
      assert.strictEqual(postDraft.plane, 'plane-2');
      assert.strictEqual(postDraft.reversibility, 'needs_undo_handler');
      assert.strictEqual(postDraft.irreversibleReason, undefined);

      // Collision disambiguation across pathParams, queryParams, bodyFields
      assert.deepStrictEqual(
        postDraft.pathParams.map((f) => f.name),
        ['id']
      );
      assert.deepStrictEqual(
        postDraft.queryParams.map((f) => f.name),
        ['query_id', 'filter']
      );
      assert.deepStrictEqual(
        postDraft.bodyFields.map((f) => f.name),
        ['body_id', 'body_filter', 'payload']
      );

      const delDraft = untrustedDrafts[1]!;
      assert.strictEqual(delDraft.mutates, true);
      assert.strictEqual(delDraft.minRole, 'admin');
      assert.strictEqual(delDraft.plane, 'plane-2');
      assert.strictEqual(
        delDraft.irreversibleReason,
        'HTTP DELETE resource removal cannot be reversed automatically'
      );

      // Trusted vendor extensions enabled explicitly
      const trustedDrafts = parseOpenApiToToolDrafts(untrustedSpec, {
        trustVendorExtensions: true,
      });
      assert.strictEqual(trustedDrafts[0]!.mutates, false);
      assert.strictEqual(trustedDrafts[0]!.minRole, 'auditor');
      assert.strictEqual(trustedDrafts[0]!.plane, 'plane-3');

      // Server URL validation
      const badServers = [
        'http://169.254.169.254/latest',
        'http://0.0.0.0:8080',
        'http://[::]/api',
        'http://[fc00::1]/api',
        'http://[fe80::1]/api',
        'http://[::ffff:a9fe:a9fe]/api',
        'file:///etc/passwd',
        'https://user:pass@api.example.com',
        'https://{region}.example.com/v1',
        '//evil.com/api',
        'https://api.example.com\\bad',
        'https://api.example.com\r\n',
      ];
      for (const badUrl of badServers) {
        assert.throws(
          () =>
            parseOpenApiToToolDrafts({
              openapi: '3.1.0',
              servers: [{ url: badUrl }],
              paths: { '/x': { get: { responses: { '200': { description: 'OK' } } } } },
            }),
          (err: unknown) => err instanceof TaacError && err.code === 'ERR_INPUT_VALIDATION_FAILED',
          `Expected server URL rejection for ${badUrl}`
        );
      }

      // allowedServerHosts enforcement
      assert.throws(
        () =>
          parseOpenApiToToolDrafts(
            {
              openapi: '3.1.0',
              servers: [{ url: 'https://evil.example.com/v1' }],
              paths: { '/x': { get: { responses: { '200': { description: 'OK' } } } } },
            },
            { allowedServerHosts: ['erp.internal'] }
          ),
        (err: unknown) => err instanceof TaacError && err.code === 'ERR_INPUT_VALIDATION_FAILED'
      );

      // Relative server URL '/api/v1' omitted cleanly
      const relDrafts = parseOpenApiToToolDrafts({
        openapi: '3.1.0',
        servers: [{ url: '/api/v1' }],
        paths: { '/x': { get: { responses: { '200': { description: 'OK' } } } } },
      });
      assert.strictEqual(relDrafts[0]!.baseUrl, undefined);
    });
  });

  describe('JTAC-22, 58, 63: Content-Type 415, CSRF Guard, Client Traversal/Caps/SSE, OpenAPI Pointer Escaping & Primitive Errors', () => {
    it('enforces 415 Content-Type, Origin/Sec-Fetch-Site CSRF guards, and handles null/undefined/primitive throws safely', async () => {
      const creds = createCallerCredentialsPort({
        authorization: 'Bearer secret-token-xyz-999',
      });
      const echoTool = defineTool({
        id: 'sec/echo~v1',
        version: '1.0.0',
        summary: 'Echo or throw primitive',
        mutates: false,
        policy: { minRole: 'user' },
        input: z.object({ throwKind: z.string().optional() }),
        output: z.object({ ok: z.boolean() }),
        execute: async (input) => {
          if (input.throwKind === 'string') {
            throw 'Leaked Bearer secret-token-xyz-999 for 1099887766';
          }
          if (input.throwKind === 'null') {
            throw null;
          }
          if (input.throwKind === 'number') {
            throw 42;
          }
          return { data: { ok: true } };
        },
        goldenTests: [
          { name: 'gt', input: {}, expectOutput: (o) => o.ok === true },
        ],
      });

      const registry = await createRegistry([echoTool]);
      const runtime = createRuntime({
        registry,
        undoLedger: new InMemoryUndoLedger(),
        systemSecret: TEST_SECRET,
      });

      // 1. OpenAPI basePath normalization & RFC 6901 JSON pointer escaping ('~' -> '~0', '/' -> '~1')
      const apiSpec = generateOpenApiSpec(runtime, { basePath: 'api' }) as {
        paths: Record<string, any>;
      };
      assert.ok(apiSpec.paths['/api/catalog']);
      assert.strictEqual(
        apiSpec.paths['/api/tools/sec/echo~v1/dry-run'].post.requestBody.content['application/json']
          .schema.$ref,
        '#/components/schemas/sec~1echo~0v1.Input'
      );
      assert.strictEqual(
        apiSpec.paths['/api/tools/sec/echo~v1/execute'].post.requestBody.content['application/json']
          .schema.$ref,
        '#/components/schemas/sec~1echo~0v1.Input'
      );

      const rootSpec = generateOpenApiSpec(runtime, { basePath: '/' }) as {
        paths: Record<string, any>;
      };
      assert.ok(rootSpec.paths['/catalog']);
      const emptySpec = generateOpenApiSpec(runtime, { basePath: '' }) as {
        paths: Record<string, any>;
      };
      assert.ok(emptySpec.paths['/catalog']);

      // 2. Content-Type 415 enforcement
      const app = createHttpAdapter(runtime, {
        contextFactory: () => ({
          callerRole: 'user',
          tenantId: 't1',
          callerId: 'u1',
          callerCredentials: creds,
        }),
      });

      for (const ct of [undefined, 'text/plain', 'application/x-www-form-urlencoded']) {
        const res = await app.request('http://localhost/taac/tools/sec%2Fecho~v1/execute', {
          method: 'POST',
          headers: ct ? { 'content-type': ct } : {},
          body: JSON.stringify({}),
        });
        assert.strictEqual(res.status, 415, `Expected 415 for Content-Type=${String(ct)}`);
        const body = (await res.json()) as { error: { code: string } };
        assert.strictEqual(body.error.code, 'ERR_UNSUPPORTED_MEDIA_TYPE');
      }

      // Accepts application/json; charset=utf-8 and application/problem+json
      for (const validCt of ['application/json; charset=utf-8', 'application/problem+json']) {
        const okRes = await app.request('http://localhost/taac/tools/sec%2Fecho~v1/execute', {
          method: 'POST',
          headers: { 'content-type': validCt },
          body: JSON.stringify({}),
        });
        assert.strictEqual(okRes.status, 200);
      }

      // 3. CSRF Origin & Sec-Fetch-Site enforcement
      for (const badHeaders of [
        { 'content-type': 'application/json', origin: 'null' },
        { 'content-type': 'application/json', origin: 'not a valid origin' },
        { 'content-type': 'application/json', origin: 'https://evil.example.com' },
        { 'content-type': 'application/json', origin: 'https://localhost' },
        { 'content-type': 'application/json', 'sec-fetch-site': 'cross-site' },
      ] as Array<Record<string, string>>) {
        const csrfRes = await app.request('http://localhost/taac/tools/sec%2Fecho~v1/execute', {
          method: 'POST',
          headers: badHeaders,
          body: JSON.stringify({}),
        });
        assert.strictEqual(csrfRes.status, 403);
      }

      // Same-origin POST succeeds
      const sameOriginRes = await app.request('http://localhost/taac/tools/sec%2Fecho~v1/execute', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'http://localhost',
          'sec-fetch-site': 'same-origin',
        },
        body: JSON.stringify({}),
      });
      assert.strictEqual(sameOriginRes.status, 200);

      // Explicit allowedOrigins permits cross-site POST from allowlisted origin and blocks others
      const corsApp = createHttpAdapter(runtime, {
        allowedOrigins: ['https://console.j-tech.sa'],
        contextFactory: () => ({ callerRole: 'user', tenantId: 't1', callerId: 'u1' }),
      });
      const allowedCross = await corsApp.request('http://localhost/taac/tools/sec%2Fecho~v1/execute', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'https://console.j-tech.sa',
          'sec-fetch-site': 'cross-site',
        },
        body: JSON.stringify({}),
      });
      assert.strictEqual(allowedCross.status, 200);

      const deniedCross = await corsApp.request('http://localhost/taac/tools/sec%2Fecho~v1/execute', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'https://attacker.example',
          'sec-fetch-site': 'cross-site',
        },
        body: JSON.stringify({}),
      });
      assert.strictEqual(deniedCross.status, 403);

      // 4. JTAC-58: Primitive & null/undefined error handling & scrubbing (HTTP + direct handler)
      for (const throwKind of ['string', 'null', 'number']) {
        const primRes = await app.request('http://localhost/taac/tools/sec%2Fecho~v1/execute', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ throwKind }),
        });
        assert.strictEqual(primRes.status, 500);
        const primText = await primRes.text();
        assert.strictEqual(primText.includes('secret-token-xyz-999'), false);
        assert.strictEqual(primText.includes('1099887766'), false);
      }

      const handler = createErrorHandler();
      const mockCtx = {
        req: { header: () => undefined, raw: { headers: new Headers() } },
        get: (k: string) => (k === 'taacCallerCredentials' ? creds : undefined),
        json: (payload: unknown, status = 500) =>
          new Response(JSON.stringify(payload), {
            status,
            headers: { 'content-type': 'application/json' },
          }),
      } as any;

      for (const thrown of [null, undefined, 42, true, Symbol('1099887766'), 'Bearer secret-token-xyz-999 ID 1099887766']) {
        const res = handler(thrown as any, mockCtx);
        assert.strictEqual(res.status, 500);
        const txt = await res.text();
        const parsed = JSON.parse(txt) as { error: { code: string; message: string } };
        assert.strictEqual(parsed.error.code, 'INTERNAL_SERVER_ERROR');
        assert.strictEqual(txt.includes('1099887766'), false);
        assert.strictEqual(txt.includes('secret-token-xyz-999'), false);
      }
    });

    it('client strips baseUrl query/hash, blocks toolId traversal, caps response bytes, and joins multi-line SSE data per spec', async () => {
      const seenUrls: string[] = [];
      let mockMode: 'ok' | 'big-json' | 'big-stream' | 'multiline-sse' | 'multiline-sse-split-num' = 'ok';
      let streamCancelled = false;

      const client = createTaacClient('http://localhost:8080/taac/?token=stripme#frag', {
        maxResponseBytes: 256,
        fetch: async (input) => {
          seenUrls.push(String(input));
          if (mockMode === 'big-json') {
            return new Response(JSON.stringify({ huge: 'Z'.repeat(1024) }), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            });
          }
          if (mockMode === 'big-stream') {
            const enc = new TextEncoder();
            let count = 0;
            const stream = new ReadableStream<Uint8Array>({
              pull(ctrl) {
                if (count < 5) {
                  count++;
                  ctrl.enqueue(enc.encode('data: {"type":"progress"}\n\n'.repeat(10)));
                } else {
                  ctrl.close();
                }
              },
              cancel() {
                streamCancelled = true;
              },
            });
            return new Response(stream, {
              status: 200,
              headers: { 'content-type': 'text/event-stream' },
            });
          }
          if (mockMode === 'multiline-sse') {
            const sseBody = [
              ': heartbeat comment',
              'event: progress',
              'data: {"progress":',
              'data:  {"step":"s1","message":"  leadSpace"}}',
              '',
              'event: result',
              'data: {"receipt":{"toolId":"t.ok",',
              'data: "status":"SUCCESS","data":{"line1\\nline2":true}}}',
              '',
            ].join('\n');
            return new Response(sseBody, {
              status: 200,
              headers: { 'content-type': 'text/event-stream' },
            });
          }
          if (mockMode === 'multiline-sse-split-num') {
            const sseBody = [
              'event: result',
              'data: {"receipt":{"data":1',
              'data: 2}}',
              '',
            ].join('\n');
            return new Response(sseBody, {
              status: 200,
              headers: { 'content-type': 'text/event-stream' },
            });
          }
          return new Response(JSON.stringify({ tools: [], total: 0 }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        },
      });

      await client.getCatalog();
      assert.strictEqual(seenUrls[0], 'http://localhost:8080/taac/catalog');

      // toolId traversal rejection across dryRun, execute, executeStream, undo
      const unsafeIds = ['', '   ', '.', '..', 'a/b', 'a\\b', 'a?x=1', 'a#frag', 'a\r\nb', 'a%2fb', 'a%5cb', '%2e%2e'];
      for (const badId of unsafeIds) {
        await assert.rejects(
          () => client.dryRun(badId, {}),
          (e: unknown) => e instanceof TaacError && e.code === 'ERR_INPUT_VALIDATION_FAILED'
        );
        await assert.rejects(
          () => client.execute(badId, {}),
          (e: unknown) => e instanceof TaacError && e.code === 'ERR_INPUT_VALIDATION_FAILED'
        );
        await assert.rejects(
          () => client.executeStream(badId, {}),
          (e: unknown) => e instanceof TaacError && e.code === 'ERR_INPUT_VALIDATION_FAILED'
        );
        await assert.rejects(
          () => client.undo('tok-1', { toolId: badId }),
          (e: unknown) => e instanceof TaacError && e.code === 'ERR_INPUT_VALIDATION_FAILED'
        );
      }

      // maxResponseBytes on JSON and streaming responses
      mockMode = 'big-json';
      await assert.rejects(
        () => client.execute('safe.tool', {}),
        (e: unknown) => e instanceof TaacError && e.code === 'ERR_PAYLOAD_TOO_LARGE' && e.statusCode === 502
      );

      mockMode = 'big-stream';
      await assert.rejects(
        () => client.executeStream('safe.tool', {}, { format: 'sse' }),
        (e: unknown) => e instanceof TaacError && e.code === 'ERR_PAYLOAD_TOO_LARGE' && e.statusCode === 502
      );
      assert.strictEqual(streamCancelled, true);

      // Multi-line SSE concatenation per WHATWG EventSource spec (join '\n', strip at most 1 leading space)
      mockMode = 'multiline-sse';
      const seenMessages: Array<string | undefined> = [];
      const receipt = await client.executeStream(
        'safe.tool',
        {},
        {
          format: 'sse',
          maxResponseBytes: 4096,
          onProgress: (p) => seenMessages.push(p.message),
        }
      );
      assert.deepStrictEqual(seenMessages, ['  leadSpace']);
      assert.strictEqual((receipt.data as Record<string, boolean>)['line1\nline2'], true);

      // Verify '\n' separator is preserved between data: lines (1\n2 does not silently become 12)
      mockMode = 'multiline-sse-split-num';
      await assert.rejects(
        () => client.executeStream('safe.tool', {}, { format: 'sse', maxResponseBytes: 4096 }),
        SyntaxError
      );
    });
  });
});
