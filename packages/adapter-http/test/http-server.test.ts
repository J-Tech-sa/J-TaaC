/**
 * @j-tech-sa/taac-http Ephemeral Server Test Suite
 *
 * Live TCP loopback verification:
 * 1. Binds Node HTTP server strictly to 127.0.0.1:0 (kernel assigns random ephemeral port).
 * 2. Asserts zero collision with J-Agent fixed ports (4455, 4456, 4500, 43160..43171).
 * 3. Verifies full client-server round-trip over real TCP loopback.
 * 4. Shuts down cleanly via server.close() in after() teardown.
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
} from '@j-tech-sa/taac';
import type { ToolDefinition } from '@j-tech-sa/taac';

import { createHttpAdapter } from '../src/adapter.ts';
import { createTaacClient } from '../src/client.ts';

const BANNED_HOST_PORTS = new Set([
  4455,
  4456,
  4500,
  43160, 43161, 43162, 43163, 43164, 43165,
  43166, 43167, 43168, 43169, 43170, 43171,
]);

describe('HTTP Adapter — Ephemeral 127.0.0.1:0 Live Server Suite', () => {
  let server: http.Server;
  let baseUrl: string;
  let boundPort: number;
  let client: ReturnType<typeof createTaacClient>;

  const mathTool: ToolDefinition = {
    id: 'math.add',
    version: '1.0.0',
    summary: 'Add two integers',
    mutates: false,
    policy: { minRole: 'user' },
    input: z.object({ a: z.number().int(), b: z.number().int() }),
    output: z.object({ sum: z.number() }),
    execute: async (input) => {
      const inp = input as { a: number; b: number };
      return { data: { sum: inp.a + inp.b } };
    },
    goldenTests: [
      {
        name: 'addition test',
        input: { a: 2, b: 3 },
        expectOutput: (o) => (o as { sum: number }).sum === 5,
      },
    ],
  };

  before(async () => {
    const registry = new ToolRegistry();
    await registry.registerTool(mathTool);

    const runtime = createRuntime({
      registry,
      undoLedger: new InMemoryUndoLedger(),
      systemSecret: 'live-server-secret-999',
      crypto: new WebCryptoProvider(),
    });

    const app = createHttpAdapter(runtime, {
      basePath: '/taac',
      contextFactory: () => ({ callerRole: 'user' }),
    });

    // Native Node.js HTTP bridge for Hono app with zero external server dependencies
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
        webRes.headers.forEach((v, k) => {
          res.setHeader(k, v);
        });

        const arrayBuf = await webRes.arrayBuffer();
        res.end(Buffer.from(arrayBuf));
      } catch (err: unknown) {
        res.statusCode = 500;
        res.end(JSON.stringify({ error: { code: 'INTERNAL_SERVER_ERROR', message: (err as Error).message } }));
      }
    });

    // Bind strictly to 127.0.0.1:0 (kernel assigns ephemeral port)
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => {
        const address = server.address() as AddressInfo;
        boundPort = address.port;
        baseUrl = `http://127.0.0.1:${boundPort}/taac`;
        resolve();
      });
    });

    client = createTaacClient(baseUrl, { callerRole: 'user' });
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

  it('queries tool catalog over real TCP loopback', async () => {
    const catalog = (await client.getCatalog()) as { tools: Array<{ id: string }> };
    assert.ok(Array.isArray(catalog.tools));
    assert.ok(catalog.tools.some((t) => t.id === 'math.add'));
  });

  it('fetches OpenAPI 3.1 specification over real TCP loopback', async () => {
    const doc = (await client.getOpenApi()) as { openapi: string; paths: Record<string, unknown> };
    assert.equal(doc.openapi, '3.1.0');
    assert.ok(doc.paths);
  });

  it('executes tool over real TCP loopback', async () => {
    const receipt = await client.execute<{ sum: number }>('math.add', { a: 40, b: 2 });
    assert.equal(receipt.data.sum, 42);
    assert.equal(receipt.toolId, 'math.add');
  });
});
