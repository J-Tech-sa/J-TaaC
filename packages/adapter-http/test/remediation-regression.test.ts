/**
 * @j-tech-sa/taac-http Remediation Regression Test Suite
 *
 * Verifies two critical defect remediations:
 * 1. Tool parameter preservation: Verifies tools with schema containing an 'input' property
 *    (e.g. z.object({ input: z.string(), target: z.string() })) are received intact over HTTP
 *    without parameter truncation across direct execution, dryRun approval, and envelope unwrapping.
 * 2. Custom basePath client verification: Verifies mounting adapter at basePath: '/api/v1'
 *    and configuring createTaacClient(baseUrl, { basePath: '/api/v1' }) succeeds with 200 OK
 *    across getCatalog, listCatalog, dryRun, execute, and undo.
 *
 * Ephemeral ports (127.0.0.1:0) and in-memory app.request(). Zero host benchmark contention.
 */

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { webcrypto } from 'node:crypto';

if (!globalThis.crypto || !(globalThis.crypto as any).subtle) {
  (globalThis as any).crypto = webcrypto;
}

import { z } from 'zod';
import {
  ToolRegistry,
  createRuntime,
  InMemoryUndoLedger,
  WebCryptoProvider,
  type ToolDefinition,
} from '@j-tech-sa/taac';

import { createHttpAdapter } from '../src/adapter.ts';
import { createTaacClient } from '../src/client.ts';

const BANNED_HOST_PORTS = new Set([
  4455, 4456, 4500,
  43160, 43161, 43162, 43163, 43164, 43165,
  43166, 43167, 43168, 43169, 43170, 43171,
]);

describe('HTTP Adapter — Remediation Regression Suite (M1-It2)', () => {
  let runtime: ReturnType<typeof createRuntime>;
  let registry: ToolRegistry;

  // Tool 1: Schema explicitly declaring an 'input' parameter alongside sibling parameters
  const compilerTool: ToolDefinition = {
    id: 'dev.compiler.transform',
    version: '1.0.0',
    summary: 'Transform code with input and target properties in schema',
    mutates: true,
    policy: { minRole: 'user', requireDryRunBeforeExecute: true },
    input: z.object({
      input: z.string().min(1),
      target: z.string().min(1),
      optimizationLevel: z.number().int().optional(),
    }),
    output: z.object({
      receivedInput: z.string(),
      receivedTarget: z.string(),
      receivedOptLevel: z.number().optional(),
      allKeys: z.array(z.string()),
    }),
    dryRun: async (input) => {
      const inp = input as { input: string; target: string };
      return {
        canExecute: true,
        diff: { before: { status: 'uncompiled' }, after: { status: 'compiled', target: inp.target } },
      };
    },
    execute: async (rawInput) => {
      const inp = rawInput as { input: string; target: string; optimizationLevel?: number };
      return {
        data: {
          receivedInput: inp.input,
          receivedTarget: inp.target,
          receivedOptLevel: inp.optimizationLevel,
          allKeys: Object.keys(inp).sort(),
        },
        undoPayload: { target: inp.target },
      };
    },
    undo: async () => {},
    goldenTests: [
      {
        name: 'verifies parameter preservation in golden test',
        input: { input: 'const x = 1;', target: 'es6', optimizationLevel: 2 },
        expectOutput: (o) => (o as any).receivedInput === 'const x = 1;' && (o as any).receivedTarget === 'es6',
      },
    ],
  };

  // Tool 2: Read-only tool with 'input' property (mutates: false)
  const linterTool: ToolDefinition = {
    id: 'dev.linter.check',
    version: '1.0.0',
    summary: 'Lint input code against rule targets',
    mutates: false,
    policy: { minRole: 'user' },
    input: z.object({
      input: z.string().min(1),
      target: z.string().min(1),
    }),
    output: z.object({
      receivedInput: z.string(),
      receivedTarget: z.string(),
      passed: z.boolean(),
    }),
    execute: async (rawInput) => {
      const inp = rawInput as { input: string; target: string };
      return {
        data: {
          receivedInput: inp.input,
          receivedTarget: inp.target,
          passed: true,
        },
      };
    },
    goldenTests: [
      {
        name: 'golden linter',
        input: { input: 'let y = 2;', target: 'strict' },
        expectOutput: (o) => (o as any).passed === true,
      },
    ],
  };

  before(async () => {
    registry = new ToolRegistry();
    await registry.registerTool(compilerTool);
    await registry.registerTool(linterTool);

    runtime = createRuntime({
      registry,
      undoLedger: new InMemoryUndoLedger(),
      systemSecret: 'remediation-secret-42',
      crypto: new WebCryptoProvider(),
    });
  });

  /* ========================================================================= */
  /* FIX 1: TOOL PARAMETER PRESERVATION VERIFICATION                           */
  /* ========================================================================= */
  describe('Fix 1: Tool Parameter Preservation ("input" Property in Schema)', () => {
    let app: ReturnType<typeof createHttpAdapter>;

    before(() => {
      app = createHttpAdapter(runtime, { basePath: '/taac', allowUnverifiedClaimsForDev: true });
    });

    it('preserves all properties when direct caller executes read-only tool with raw body', async () => {
      const res = await app.request('/taac/tools/dev.linter.check/execute', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-caller-role': 'user',
        },
        body: JSON.stringify({
          input: 'export function compute() { return 42; }',
          target: 'typescript-eslint',
        }),
      });

      assert.equal(res.status, 200);
      const receipt = (await res.json()) as { data: { receivedInput: string; receivedTarget: string; passed: boolean } };
      assert.equal(receipt.data.receivedInput, 'export function compute() { return 42; }');
      assert.equal(receipt.data.receivedTarget, 'typescript-eslint');
      assert.equal(receipt.data.passed, true);
    });

    it('preserves all properties and matches token inputHash across dryRun -> execute (token in header)', async () => {
      const payload = {
        input: 'function add(a, b) { return a + b; }',
        target: 'wasm-simd',
        optimizationLevel: 3,
      };

      // 1. Dry run
      const dryRes = await app.request('/taac/tools/dev.compiler.transform/dry-run', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-caller-role': 'user',
        },
        body: JSON.stringify(payload),
      });
      assert.equal(dryRes.status, 200);
      const dryReceipt = (await dryRes.json()) as { dryRunApprovalToken: string; canExecute: boolean };
      assert.ok(dryReceipt.dryRunApprovalToken);
      assert.equal(dryReceipt.canExecute, true);

      // 2. Execute with header token (raw parameters in body)
      const execRes = await app.request('/taac/tools/dev.compiler.transform/execute', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-caller-role': 'user',
          'x-dryrun-approval-token': dryReceipt.dryRunApprovalToken,
        },
        body: JSON.stringify(payload),
      });
      assert.equal(execRes.status, 200);
      const execReceipt = (await execRes.json()) as {
        data: { receivedInput: string; receivedTarget: string; receivedOptLevel: number; allKeys: string[] };
      };

      // Assert: Both 'input' and 'target' and 'optimizationLevel' are received intact
      assert.equal(execReceipt.data.receivedInput, 'function add(a, b) { return a + b; }');
      assert.equal(execReceipt.data.receivedTarget, 'wasm-simd');
      assert.equal(execReceipt.data.receivedOptLevel, 3);
      assert.deepEqual(execReceipt.data.allKeys, ['input', 'optimizationLevel', 'target']);
    });

    it('unwraps envelope when caller provides dryRunApprovalToken and input in request body', async () => {
      const toolInput = {
        input: 'const pi = 3.14159;',
        target: 'asmjs',
      };

      // 1. Dry run to obtain token
      const dryRes = await app.request('/taac/tools/dev.compiler.transform/dry-run', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-caller-role': 'user',
        },
        body: JSON.stringify(toolInput),
      });
      assert.equal(dryRes.status, 200);
      const dryReceipt = (await dryRes.json()) as { dryRunApprovalToken: string };

      // 2. Execute via envelope in body
      const execRes = await app.request('/taac/tools/dev.compiler.transform/execute', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-caller-role': 'user',
        },
        body: JSON.stringify({
          dryRunApprovalToken: dryReceipt.dryRunApprovalToken,
          input: toolInput,
        }),
      });
      assert.equal(execRes.status, 200);
      const execReceipt = (await execRes.json()) as {
        data: { receivedInput: string; receivedTarget: string; allKeys: string[] };
      };

      assert.equal(execReceipt.data.receivedInput, 'const pi = 3.14159;');
      assert.equal(execReceipt.data.receivedTarget, 'asmjs');
      assert.deepEqual(execReceipt.data.allKeys, ['input', 'target']);
    });

    it('preserves all properties when invoked through typed client helper (createTaacClient)', async () => {
      const client = createTaacClient('http://localhost/taac', {
        fetch: (url, init) => app.request(url, init),
        callerRole: 'user',
      });

      const params = { input: 'class Matrix {}', target: 'glsl' };

      // Dry run
      const dryReceipt = await client.dryRun('dev.compiler.transform', params);
      assert.ok(dryReceipt.dryRunApprovalToken);

      // Execute via client helper
      const execReceipt = await client.execute<{ receivedInput: string; receivedTarget: string; allKeys: string[] }>(
        'dev.compiler.transform',
        params,
        { dryRunApprovalToken: dryReceipt.dryRunApprovalToken }
      );

      assert.equal(execReceipt.data.receivedInput, 'class Matrix {}');
      assert.equal(execReceipt.data.receivedTarget, 'glsl');
      assert.deepEqual(execReceipt.data.allKeys, ['input', 'target']);
    });
  });

  /* ========================================================================= */
  /* FIX 2: CUSTOM BASEPATH CLIENT VERIFICATION                                */
  /* ========================================================================= */
  describe('Fix 2: Custom basePath Client Verification (In-Memory & URL Normalization)', () => {
    let customApp: ReturnType<typeof createHttpAdapter>;

    before(() => {
      // Mount adapter at custom base path '/api/v1'
      customApp = createHttpAdapter(runtime, { basePath: '/api/v1', allowUnverifiedClaimsForDev: true });
    });

    it('verifies listCatalog, dryRun, execute, and undo succeed with 200 OK (baseUrl without basePath)', async () => {
      // Configure client with baseUrl = 'http://localhost' and basePath: '/api/v1'
      const client = createTaacClient('http://localhost', {
        basePath: '/api/v1',
        fetch: (url, init) => customApp.request(url, init),
        callerRole: 'user',
      });

      // 1. Verify listCatalog / getCatalog succeeds with 200 OK
      const catalog = (await (client.listCatalog ? client.listCatalog() : client.getCatalog())) as {
        tools: Array<{ id: string }>;
        total: number;
      };
      assert.ok(Array.isArray(catalog.tools));
      assert.ok(catalog.total >= 2);
      assert.ok(catalog.tools.some((t) => t.id === 'dev.compiler.transform'));

      // 2. Verify dryRun succeeds with 200 OK
      const dryReceipt = await client.dryRun('dev.compiler.transform', {
        input: 'let z = 99;',
        target: 'es5',
      });
      assert.ok(dryReceipt.dryRunApprovalToken);
      assert.equal(dryReceipt.canExecute, true);

      // 3. Verify execute succeeds with 200 OK
      const execReceipt = await client.execute<{ receivedInput: string; receivedTarget: string }>(
        'dev.compiler.transform',
        { input: 'let z = 99;', target: 'es5' },
        { dryRunApprovalToken: dryReceipt.dryRunApprovalToken }
      );
      assert.ok(execReceipt.undoToken);
      assert.equal(execReceipt.data.receivedInput, 'let z = 99;');
      assert.equal(execReceipt.data.receivedTarget, 'es5');

      // 4. Verify undo succeeds with 200 OK
      const undoRes = await client.undo(execReceipt.undoToken!);
      assert.equal(undoRes.success, true);
      assert.equal(undoRes.status, 'UNDONE');

      // 5. Verify getOpenApi / getOpenApiSpec succeeds with 200 OK
      const openApi = (await client.getOpenApi()) as { openapi: string; paths: Record<string, unknown> };
      assert.equal(openApi.openapi, '3.1.0');
      assert.ok(openApi.paths['/api/v1/catalog']);
    });

    it('verifies baseUrl already containing basePath does not produce duplicate segments', async () => {
      const client = createTaacClient('http://localhost/api/v1', {
        basePath: '/api/v1',
        fetch: (url, init) => customApp.request(url, init),
        callerRole: 'user',
      });

      const catalog = (await client.getCatalog()) as { tools: Array<{ id: string }> };
      assert.ok(Array.isArray(catalog.tools));

      const dryReceipt = await client.dryRun('dev.compiler.transform', {
        input: 'x = 1',
        target: 'py',
      });
      assert.ok(dryReceipt.dryRunApprovalToken);
    });

    it('verifies isolation: calling /taac/catalog on custom basePath adapter returns 404', async () => {
      const res = await customApp.request('/taac/catalog', { method: 'GET' });
      assert.equal(res.status, 404);
      const body = (await res.json()) as { error: { code: string } };
      assert.equal(body.error.code, 'ERR_TOOL_NOT_FOUND');
    });
  });

  /* ========================================================================= */
  /* LIVE TCP SERVER ROUND-TRIP VERIFICATION (127.0.0.1:0 EPHEMERAL)           */
  /* ========================================================================= */
  describe('Fix 2 (Live TCP Loopback): Ephemeral 127.0.0.1:0 with Custom basePath', () => {
    let server: http.Server;
    let boundPort: number;
    let liveClient: ReturnType<typeof createTaacClient>;

    before(async () => {
      const app = createHttpAdapter(runtime, {
        basePath: '/api/v1',
        contextFactory: () => ({ callerRole: 'user' }),
      });

      server = http.createServer(async (req, res) => {
        try {
          const address = server.address() as AddressInfo;
          const url = `http://127.0.0.1:${address.port}${req.url}`;

          const headers = new Headers();
          for (const [key, value] of Object.entries(req.headers)) {
            if (Array.isArray(value)) {
              for (const v of value) headers.append(key, v);
            } else if (value !== undefined) {
              headers.set(key, value);
            }
          }

          let body: Buffer | undefined;
          if (req.method !== 'GET' && req.method !== 'HEAD') {
            const chunks: Buffer[] = [];
            for await (const chunk of req) {
              chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
            }
            body = Buffer.concat(chunks);
          }

          const webReq = new Request(url, {
            method: req.method,
            headers,
            body: body && body.length > 0 ? body : undefined,
            duplex: 'half',
          });

          const webRes = await app.fetch(webReq);

          res.statusCode = webRes.status;
          webRes.headers.forEach((v, k) => res.setHeader(k, v));
          const arrayBuf = await webRes.arrayBuffer();
          res.end(Buffer.from(arrayBuf));
        } catch (err: any) {
          res.statusCode = 500;
          res.end(JSON.stringify({ error: { code: 'INTERNAL_SERVER_ERROR', message: err.message } }));
        }
      });

      // Bind strictly to 127.0.0.1:0 (kernel assigns ephemeral port)
      await new Promise<void>((resolve) => {
        server.listen(0, '127.0.0.1', () => {
          const address = server.address() as AddressInfo;
          boundPort = address.port;
          resolve();
        });
      });

      liveClient = createTaacClient(`http://127.0.0.1:${boundPort}`, {
        basePath: '/api/v1',
        callerRole: 'user',
      });
    });

    after(async () => {
      if (server) {
        await new Promise<void>((resolve, reject) => {
          server.close((err) => (err ? reject(err) : resolve()));
        });
      }
    });

    it('guarantees zero host benchmark fixed port collision', () => {
      assert.ok(boundPort > 1024, `Port ${boundPort} must be an unprivileged ephemeral port`);
      assert.ok(!BANNED_HOST_PORTS.has(boundPort), `Port ${boundPort} must not overlap J-Agent ports`);
    });

    it('executes listCatalog, dryRun, and execute over live TCP loopback with 200 OK', async () => {
      // 1. Catalog over live TCP
      const catalog = (await (liveClient.listCatalog ? liveClient.listCatalog() : liveClient.getCatalog())) as {
        tools: Array<{ id: string }>;
      };
      assert.ok(Array.isArray(catalog.tools));
      assert.ok(catalog.tools.some((t) => t.id === 'dev.compiler.transform'));

      // 2. Dry-run over live TCP
      const dryReceipt = await liveClient.dryRun('dev.compiler.transform', {
        input: 'console.log("live");',
        target: 'v8-bytecode',
      });
      assert.ok(dryReceipt.dryRunApprovalToken);

      // 3. Execute over live TCP
      const execReceipt = await liveClient.execute<{ receivedInput: string; receivedTarget: string }>(
        'dev.compiler.transform',
        {
          input: 'console.log("live");',
          target: 'v8-bytecode',
        },
        {
          dryRunApprovalToken: dryReceipt.dryRunApprovalToken,
        }
      );
      assert.equal(execReceipt.data.receivedInput, 'console.log("live");');
      assert.equal(execReceipt.data.receivedTarget, 'v8-bytecode');
      assert.ok(execReceipt.undoToken);
    });
  });
});
