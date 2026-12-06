import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  z,
  defineTool,
  pii,
  createRegistry,
  createRuntime,
  InMemoryUndoLedger,
  PiiSessionVault,
  TaacError,
  TAAC_ERROR_CODES,
} from '@j-tech-sa/taac';
import {
  createErrorHandler,
  createHttpAdapter,
  createRestProxyPort,
  generateOpenApiSpec,
  validateProxyTargetUrl,
} from '../src/index.ts';

const TEST_SECRET = 'phase3-1-http-edge-secret-key-0123456789';

describe('Phase 13 Wave 3 Stage 3.1 — HTTP Edge Hardening (JTAC-38)', () => {
  it('warns once per adapter creation when allowUnverifiedClaimsForDev: true under NODE_ENV=production', async () => {
    const readTool = defineTool({
      id: 'edge.ping',
      version: '1.0.0',
      summary: 'Ping tool',
      mutates: false,
      policy: { minRole: 'user' },
      input: z.object({}),
      output: z.object({ pong: z.boolean() }),
      execute: async () => ({ data: { pong: true } }),
      goldenTests: [
        { name: 'gt', input: {}, expectOutput: (o) => o.pong === true },
      ],
    });
    const registry = await createRegistry([readTool]);
    const runtime = createRuntime({ registry, undoLedger: new InMemoryUndoLedger(), systemSecret: TEST_SECRET });

    const origEnv = process.env.NODE_ENV;
    const origWarn = console.warn;
    const warnings: string[] = [];
    console.warn = (...args: unknown[]) => {
      warnings.push(args.map((a) => String(a)).join(' '));
    };

    try {
      process.env.NODE_ENV = 'test';
      const devApp = createHttpAdapter(runtime, { allowUnverifiedClaimsForDev: true });
      await devApp.request('/taac/tools/edge.ping/execute', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({}),
      });
      assert.strictEqual(warnings.length, 0);

      process.env.NODE_ENV = 'production';
      const safeProdApp = createHttpAdapter(runtime, { allowUnverifiedClaimsForDev: false });
      await safeProdApp.request('/taac/tools/edge.ping/execute', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({}),
      });
      assert.strictEqual(warnings.length, 0);

      const prodDevOpts = { allowUnverifiedClaimsForDev: true };
      const prodDevApp1 = createHttpAdapter(runtime, prodDevOpts);
      assert.strictEqual(warnings.length, 1);
      assert.ok(warnings[0]!.includes('allowUnverifiedClaimsForDev'));
      assert.ok(warnings[0]!.includes('production'));

      for (let i = 0; i < 3; i++) {
        const res = await prodDevApp1.request('/taac/tools/edge.ping/execute', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-caller-role': 'user' },
          body: JSON.stringify({}),
        });
        assert.strictEqual(res.status, 200);
      }
      assert.strictEqual(warnings.length, 1, 'must warn only once per adapter creation');

      createHttpAdapter(runtime, prodDevOpts);
      assert.strictEqual(warnings.length, 2, 'second adapter creation warns once for that adapter');
    } finally {
      console.warn = origWarn;
      if (origEnv === undefined) {
        delete process.env.NODE_ENV;
      } else {
        process.env.NODE_ENV = origEnv;
      }
    }
  });

  it('enforces consistent fail-safe x-recipient parsing across locked-down, authoritative, and dev modes', async () => {
    const rawNid = '1099887766';
    const piiTool = defineTool({
      id: 'edge.citizen',
      version: '1.0.0',
      summary: 'Citizen PII check',
      mutates: false,
      policy: { minRole: 'user' },
      input: z.object({}),
      output: z.object({ nid: pii(z.string(), { category: 'national_id' }) }),
      execute: async () => ({ data: { nid: rawNid } }),
      goldenTests: [
        { name: 'gt', input: {}, expectOutput: (o) => typeof o.nid === 'string' },
      ],
    });
    const registry = await createRegistry([piiTool]);
    const vault = new PiiSessionVault(TEST_SECRET);
    const runtime = createRuntime({
      registry,
      undoLedger: new InMemoryUndoLedger(),
      piiVault: vault,
      systemSecret: TEST_SECRET,
    });

    // 1. Locked down (allowUnverifiedClaimsForDev=false): rejects unverified x-recipient values
    const lockedApp = createHttpAdapter(runtime);
    for (const rec of ['human', 'raw_unredacted_bypass', 'ai']) {
      const res = await lockedApp.request('/taac/tools/edge.citizen/execute', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-recipient': rec },
        body: JSON.stringify({}),
      });
      assert.strictEqual(res.status, 403);
    }

    // 2. Authoritative contextFactory='human' accepts matching human (case-insensitive) and rejects bypass
    const humanAuthApp = createHttpAdapter(runtime, {
      contextFactory: () => ({ callerRole: 'user', tenantId: 't1', callerId: 'u1', recipient: 'human' }),
    });
    const okHuman = await humanAuthApp.request('/taac/tools/edge.citizen/execute', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-recipient': 'HUMAN' },
      body: JSON.stringify({}),
    });
    assert.strictEqual(okHuman.status, 200);
    const okHumanJson = (await okHuman.json()) as { data: { nid: string } };
    assert.strictEqual(okHumanJson.data.nid, '1******766');

    const badBypass = await humanAuthApp.request('/taac/tools/edge.citizen/execute', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-recipient': 'raw_unredacted_bypass' },
      body: JSON.stringify({}),
    });
    assert.strictEqual(badBypass.status, 403);

    // 3. Dev mode normalizes unrecognized x-recipient safely to 'ai' (200 + pii_ref)
    const devApp = createHttpAdapter(runtime, { allowUnverifiedClaimsForDev: true });
    const devBypass = await devApp.request('/taac/tools/edge.citizen/execute', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-recipient': 'raw_unredacted_bypass' },
      body: JSON.stringify({}),
    });
    assert.strictEqual(devBypass.status, 200);
    const devBypassText = await devBypass.text();
    assert.strictEqual(devBypassText.includes(rawNid), false);
    assert.match(JSON.parse(devBypassText).data.nid, /^pii_ref:[a-f0-9]+$/);

    // 4. Malformed runtime defaultRecipient normalizes safely to 'ai'
    const badDefaultApp = createHttpAdapter(runtime, {
      defaultRecipient: 'raw_unredacted_bypass' as any,
    });
    const badDefRes = await badDefaultApp.request('/taac/tools/edge.citizen/execute', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.strictEqual(badDefRes.status, 200);
    assert.match(((await badDefRes.json()) as { data: { nid: string } }).data.nid, /^pii_ref:[a-f0-9]+$/);
  });

  it('redacts 5xx messages/details when redactInternalErrors: true while preserving codes and 4xx errors', async () => {
    const cleanTool = defineTool({
      id: 'edge.errClean',
      version: '1.0.0',
      summary: 'Error testing tool',
      mutates: false,
      policy: { minRole: 'user' },
      input: z.object({
        kind: z.enum(['ok', 'taac500', 'taac409', 'rawError', 'primitive']),
      }),
      output: z.object({ ok: z.boolean() }),
      execute: async (input) => {
        if (input.kind === 'taac500') {
          throw new TaacError('ERR_DB_FAILURE', 'postgres://user:pass@10.0.0.5/db crashed', 500, {
            internalSql: 'SELECT * FROM secret_table',
          });
        }
        if (input.kind === 'taac409') {
          throw new TaacError(TAAC_ERROR_CODES.ERR_DRYRUN_STATE_DRIFT, 'Version mismatch v1 vs v2', 409, {
            expected: 'v1',
          });
        }
        if (input.kind === 'primitive') {
          throw 'raw internal stack string';
        }
        if (input.kind === 'rawError') {
          throw new Error('ECONNREFUSED 10.0.0.12:5432 secret-dsn');
        }
        return { data: { ok: true } };
      },
      goldenTests: [
        { name: 'gt', input: { kind: 'ok' }, expectOutput: (o) => o.ok === true },
      ],
    });

    const reg = await createRegistry([cleanTool]);
    const runtime = createRuntime({ registry: reg, undoLedger: new InMemoryUndoLedger(), systemSecret: TEST_SECRET });
    const redactedApp = createHttpAdapter(runtime, { redactInternalErrors: true });

    const r500 = await redactedApp.request('/taac/tools/edge.errClean/execute', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind: 'taac500' }),
    });
    assert.strictEqual(r500.status, 500);
    const j500 = (await r500.json()) as { error: { code: string; message: string; details?: unknown } };
    assert.strictEqual(j500.error.code, 'ERR_DB_FAILURE');
    assert.strictEqual(j500.error.message, 'Internal server error');
    assert.strictEqual(j500.error.details, undefined);

    const rRaw = await redactedApp.request('/taac/tools/edge.errClean/execute', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind: 'rawError' }),
    });
    assert.strictEqual(rRaw.status, 500);
    const jRaw = (await rRaw.json()) as { error: { code: string; message: string } };
    assert.strictEqual(jRaw.error.code, 'INTERNAL_SERVER_ERROR');
    assert.strictEqual(jRaw.error.message, 'Internal server error');

    const rPrim = await redactedApp.request('/taac/tools/edge.errClean/execute', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind: 'primitive' }),
    });
    assert.strictEqual(rPrim.status, 500);
    const jPrim = (await rPrim.json()) as { error: { code: string; message: string } };
    assert.strictEqual(jPrim.error.code, 'INTERNAL_SERVER_ERROR');
    assert.strictEqual(jPrim.error.message, 'Internal server error');

    // 4xx error is NOT redacted
    const r409 = await redactedApp.request('/taac/tools/edge.errClean/execute', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind: 'taac409' }),
    });
    assert.strictEqual(r409.status, 409);
    const j409 = (await r409.json()) as { error: { code: string; message: string; details?: unknown } };
    assert.strictEqual(j409.error.code, TAAC_ERROR_CODES.ERR_DRYRUN_STATE_DRIFT);
    assert.ok(j409.error.message.includes('Version mismatch v1 vs v2'));
    assert.deepStrictEqual(j409.error.details, { expected: 'v1' });

    // Direct createErrorHandler check for 502 object error
    const handler = createErrorHandler(undefined, { redactInternalErrors: true });
    const mockCtx = {
      req: { header: () => undefined, raw: { headers: new Headers() } },
      get: () => undefined,
      json: (payload: unknown, status = 500) =>
        new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } }),
    } as any;
    const res502 = handler(Object.assign(new Error('secret backend detail'), { status: 502, code: 'ERR_UPSTREAM' }), mockCtx);
    assert.strictEqual(res502.status, 502);
    const j502 = (await res502.json()) as { error: { code: string; message: string } };
    assert.strictEqual(j502.error.code, 'ERR_UPSTREAM');
    assert.strictEqual(j502.error.message, 'Internal server error');
  });

  it('omits HTTP/2-disallowed connection: keep-alive from SSE/NDJSON responses and sets x-accel-buffering: no', async () => {
    const streamTool = defineTool({
      id: 'edge.stream',
      version: '1.0.0',
      summary: 'Stream test',
      mutates: false,
      policy: { minRole: 'user' },
      input: z.object({}),
      output: z.object({ done: z.boolean() }),
      execute: async () => ({ data: { done: true } }),
      goldenTests: [
        { name: 'gt', input: {}, expectOutput: (o) => o.done === true },
      ],
    });
    const registry = await createRegistry([streamTool]);
    const runtime = createRuntime({ registry, undoLedger: new InMemoryUndoLedger(), systemSecret: TEST_SECRET });
    const app = createHttpAdapter(runtime);

    const sseRes = await app.request('/taac/tools/edge.stream/execute?stream=sse', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
      body: JSON.stringify({}),
    });
    assert.strictEqual(sseRes.status, 200);
    assert.strictEqual(sseRes.headers.get('connection'), null);
    assert.ok(sseRes.headers.get('content-type')?.startsWith('text/event-stream'));
    assert.strictEqual(sseRes.headers.get('cache-control'), 'no-cache, no-transform');
    assert.strictEqual(sseRes.headers.get('x-accel-buffering'), 'no');
    await sseRes.text();

    const ndjsonRes = await app.request('/taac/tools/edge.stream/execute?stream=ndjson', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/x-ndjson' },
      body: JSON.stringify({}),
    });
    assert.strictEqual(ndjsonRes.status, 200);
    assert.strictEqual(ndjsonRes.headers.get('connection'), null);
    assert.ok(ndjsonRes.headers.get('content-type')?.startsWith('application/x-ndjson'));
    assert.strictEqual(ndjsonRes.headers.get('cache-control'), 'no-cache, no-transform');
    assert.strictEqual(ndjsonRes.headers.get('x-accel-buffering'), 'no');
    await ndjsonRes.text();
  });

  it('validates :toolId on POST /tools/:toolId/undo without leaking cross-tenant existence or RBAC toolIds', async () => {
    const undone: string[] = [];
    const toolA = defineTool({
      id: 'edge.toolA',
      version: '1.0.0',
      summary: 'Tool A',
      mutates: true,
      policy: { minRole: 'user', requireDryRunBeforeExecute: false },
      input: z.object({ v: z.string() }),
      output: z.object({ v: z.string() }),
      execute: async (inp) => ({ data: { v: inp.v }, undoPayload: { v: inp.v } }),
      undo: async (p: { v: string }) => {
        undone.push(`A:${p.v}`);
      },
      goldenTests: [
        { name: 'gt', input: { v: 'boot' }, verifyUndo: false, expectOutput: (o) => o.v === 'boot' },
      ],
    });
    const toolB = defineTool({
      id: 'edge.toolB',
      version: '1.0.0',
      summary: 'Tool B',
      mutates: true,
      policy: { minRole: 'user', requireDryRunBeforeExecute: false },
      input: z.object({ v: z.string() }),
      output: z.object({ v: z.string() }),
      execute: async (inp) => ({ data: { v: inp.v }, undoPayload: { v: inp.v } }),
      undo: async (p: { v: string }) => {
        undone.push(`B:${p.v}`);
      },
      goldenTests: [
        { name: 'gt', input: { v: 'boot' }, verifyUndo: false, expectOutput: (o) => o.v === 'boot' },
      ],
    });
    const adminTool = defineTool({
      id: 'edge.adminTool',
      version: '1.0.0',
      summary: 'Admin Tool',
      mutates: true,
      policy: { minRole: 'admin', requireDryRunBeforeExecute: false },
      input: z.object({ v: z.string() }),
      output: z.object({ v: z.string() }),
      execute: async (inp) => ({ data: { v: inp.v }, undoPayload: { v: inp.v } }),
      undo: async (p: { v: string }) => {
        undone.push(`ADMIN:${p.v}`);
      },
      goldenTests: [
        { name: 'gt', input: { v: 'boot' }, verifyUndo: false, expectOutput: (o) => o.v === 'boot' },
      ],
    });

    const reg = await createRegistry([toolA, toolB, adminTool]);
    undone.length = 0;
    const runtime = createRuntime({
      registry: reg,
      undoLedger: new InMemoryUndoLedger(),
      systemSecret: TEST_SECRET,
    });
    const app = createHttpAdapter(runtime, {
      contextFactory: (c) => ({
        tenantId: c.req.header('x-auth-tenant') ?? 'tenant-a',
        callerRole: (c.req.header('x-auth-role') as any) ?? 'user',
        callerId: 'caller-1',
      }),
    });

    const execA = await app.request('/taac/tools/edge.toolA/execute', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-auth-tenant': 'tenant-a' },
      body: JSON.stringify({ v: 'one' }),
    });
    assert.strictEqual(execA.status, 200);
    const tokA = ((await execA.json()) as { undoToken: string }).undoToken;

    // 1. Same-tenant toolId mismatch fails closed with 400 ERR_INPUT_VALIDATION_FAILED without leaking real toolId
    const mismatchRes = await app.request('/taac/tools/edge.toolB/undo', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-auth-tenant': 'tenant-a' },
      body: JSON.stringify({ undoToken: tokA }),
    });
    assert.strictEqual(mismatchRes.status, 400);
    const mismatchText = await mismatchRes.text();
    assert.strictEqual(mismatchText.includes('edge.toolA'), false);
    assert.strictEqual(JSON.parse(mismatchText).error.code, TAAC_ERROR_CODES.ERR_INPUT_VALIDATION_FAILED);

    // 2. Cross-tenant caller on mismatched :toolId receives 403 ERR_FORBIDDEN (not 400) so cross-tenant toolId is never revealed
    const crossTenantRes = await app.request('/taac/tools/edge.toolB/undo', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-auth-tenant': 'tenant-b' },
      body: JSON.stringify({ undoToken: tokA }),
    });
    assert.strictEqual(crossTenantRes.status, 403);
    assert.strictEqual(((await crossTenantRes.json()) as { error: { code: string } }).error.code, TAAC_ERROR_CODES.ERR_FORBIDDEN);

    // 3. Unknown undoToken still returns 404 ERR_UNDO_TOKEN_NOT_FOUND
    const unknownRes = await app.request('/taac/tools/edge.toolB/undo', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-auth-tenant': 'tenant-a' },
      body: JSON.stringify({ undoToken: 'undo_does_not_exist' }),
    });
    assert.strictEqual(unknownRes.status, 404);
    assert.strictEqual(((await unknownRes.json()) as { error: { code: string } }).error.code, TAAC_ERROR_CODES.ERR_UNDO_TOKEN_NOT_FOUND);

    // 4. Correct toolId succeeds and actually invokes undo
    const okUndo = await app.request('/taac/tools/edge.toolA/undo', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-auth-tenant': 'tenant-a' },
      body: JSON.stringify({ undoToken: tokA }),
    });
    assert.strictEqual(okUndo.status, 200);
    assert.deepStrictEqual(undone, ['A:one']);

    // 5. Lower role passing admin undoToken to /tools/edge.toolA/undo still gets 403 ERR_RBAC_DENIED before 400 mismatch
    const execAdmin = await app.request('/taac/tools/edge.adminTool/execute', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-auth-tenant': 'tenant-a', 'x-auth-role': 'admin' },
      body: JSON.stringify({ v: 'adm' }),
    });
    const tokAdmin = ((await execAdmin.json()) as { undoToken: string }).undoToken;
    const rbacProbe = await app.request('/taac/tools/edge.toolA/undo', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-auth-tenant': 'tenant-a', 'x-auth-role': 'user' },
      body: JSON.stringify({ undoToken: tokAdmin }),
    });
    assert.strictEqual(rbacProbe.status, 403);
    assert.strictEqual(((await rbacProbe.json()) as { error: { code: string } }).error.code, TAAC_ERROR_CODES.ERR_RBAC_DENIED);
  });

  it('emits structured OpenAPI 3.1 component schemas and references across all endpoints', async () => {
    const sampleTool = defineTool({
      id: 'edge.sample',
      version: '1.0.0',
      summary: 'Sample tool',
      mutates: true,
      policy: { minRole: 'team', requireDryRunBeforeExecute: true },
      input: z.object({ id: z.string() }),
      output: z.object({ saved: z.boolean() }),
      dryRun: async () => ({ canExecute: true, preconditionStateHash: 'h1', reversible: true }),
      execute: async () => ({ data: { saved: true }, undoPayload: {} }),
      undo: async () => {},
      goldenTests: [
        { name: 'gt', input: { id: '1' }, verifyUndo: false, expectOutput: (o) => o.saved === true },
      ],
    });
    const registry = await createRegistry([sampleTool]);
    const runtime = createRuntime({ registry, undoLedger: new InMemoryUndoLedger(), systemSecret: TEST_SECRET });
    const spec = generateOpenApiSpec(runtime) as {
      paths: Record<string, any>;
      components: { schemas: Record<string, any> };
    };

    const schemas = spec.components.schemas;
    for (const name of [
      'ExecutionReceipt',
      'DryRunReceipt',
      'UndoResponse',
      'TransactionResponse',
      'ErrorResponse',
      'CatalogResponse',
    ]) {
      assert.ok(schemas[name], `Missing schema ${name}`);
      assert.strictEqual(schemas[name].type, 'object');
      assert.ok(schemas[name].properties && Object.keys(schemas[name].properties).length > 0);
    }

    assert.ok(schemas.ExecutionReceipt.properties.data);
    assert.ok(schemas.ExecutionReceipt.properties.undoToken);
    assert.ok(schemas.ExecutionReceipt.properties.piiScrubbed);
    assert.ok(schemas.DryRunReceipt.properties.canExecute);
    assert.ok(schemas.DryRunReceipt.properties.preconditionStateHash);
    assert.ok(schemas.DryRunReceipt.properties.dryRunApprovalToken);
    assert.ok(schemas.DryRunReceipt.properties.reversible);
    assert.ok(schemas.DryRunReceipt.properties.reversibility);
    assert.ok(schemas.UndoResponse.properties.success);
    assert.ok(schemas.UndoResponse.properties.undoToken);
    assert.ok(schemas.TransactionResponse.properties.groupUndoToken);
    assert.ok(schemas.TransactionResponse.properties.receipts);
    assert.ok(schemas.ErrorResponse.properties.error.properties.code);
    assert.ok(schemas.ErrorResponse.properties.error.properties.message);
    assert.ok(schemas.ErrorResponse.properties.error.properties.statusCode);
    assert.ok(schemas.CatalogResponse.properties.tools);
    assert.ok(schemas.CatalogResponse.properties.total);

    assert.strictEqual(
      spec.paths['/taac/catalog'].get.responses['200'].content['application/json'].schema.$ref,
      '#/components/schemas/CatalogResponse'
    );
    assert.strictEqual(
      spec.paths['/taac/transactions'].post.responses['200'].content['application/json'].schema.$ref,
      '#/components/schemas/TransactionResponse'
    );
    assert.strictEqual(
      spec.paths['/taac/undo'].post.responses['200'].content['application/json'].schema.$ref,
      '#/components/schemas/UndoResponse'
    );
    assert.strictEqual(
      spec.paths['/taac/tools/edge.sample/dry-run'].post.responses['200'].content['application/json'].schema.$ref,
      '#/components/schemas/DryRunReceipt'
    );
    assert.strictEqual(
      spec.paths['/taac/tools/edge.sample/execute'].post.responses['200'].content['application/json'].schema.$ref,
      '#/components/schemas/ExecutionReceipt'
    );
    assert.strictEqual(
      spec.paths['/taac/tools/edge.sample/undo'].post.responses['200'].content['application/json'].schema.$ref,
      '#/components/schemas/UndoResponse'
    );
  });

  it('merges baseUrl query params with pathTemplate query params and explicit query params in RestProxyPort', async () => {
    const validated = validateProxyTargetUrl(
      'http://127.0.0.1:8080/api/v1?api-version=2025-01&tenant=sa',
      '/invoices/:invoiceId?filter=open&expand=lines',
      { invoiceId: 'INV-42' }
    );
    assert.strictEqual(
      validated.href,
      'http://127.0.0.1:8080/api/v1/invoices/INV-42?api-version=2025-01&tenant=sa&filter=open&expand=lines'
    );

    const seenUrls: string[] = [];
    const proxy = createRestProxyPort({
      fetch: async (input) => {
        seenUrls.push(String(input));
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      },
    });

    await proxy.request({
      method: 'POST',
      baseUrl: 'http://127.0.0.1:8080/api?api-version=2025-01',
      pathTemplate: '/orders/:id?include=items',
      pathParamKeys: ['id'],
      queryParamKeys: ['dry'],
      params: { id: 'ord-9', dry: 'true', note: 'hello' },
    });
    assert.strictEqual(
      seenUrls[0],
      'http://127.0.0.1:8080/api/orders/ord-9?api-version=2025-01&include=items&dry=true'
    );

    await proxy.request({
      method: 'GET',
      baseUrl: 'http://127.0.0.1:8080/api?v=2',
      pathTemplate: '/items?scope=all',
      params: { page: 3 },
    });
    assert.strictEqual(seenUrls[1], 'http://127.0.0.1:8080/api/items?v=2&scope=all&page=3');
  });
});
