import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import {
  z,
  defineTool,
  createRegistry,
  createRuntime,
  InMemoryUndoLedger,
} from '@j-tech-sa/taac';
import {
  createMcpAdapter,
  createMcpStreamableHttpGateway,
  createMcpStreamableHttpHandler,
} from '../src/index.ts';
import { buildToolContext } from '../src/tools.ts';

const TEST_SECRET = 'phase3-1-mcp-edge-secret-key-0123456789';

describe('Phase 13 Wave 3 Stage 3.1 — MCP Edge Hardening (JTAC-38)', () => {
  it('warns once per adapter/gateway/handler creation when allowUnverifiedClaimsForDev: true under NODE_ENV=production', async () => {
    const pingTool = defineTool({
      id: 'mcp.edgePing',
      version: '1.0.0',
      summary: 'MCP edge ping',
      mutates: false,
      policy: { minRole: 'user' },
      input: z.object({}),
      output: z.object({ ok: z.boolean() }),
      execute: async () => ({ data: { ok: true } }),
      goldenTests: [
        { name: 'gt', input: {}, expectOutput: (o) => o.ok === true },
      ],
    });
    const registry = await createRegistry([pingTool]);
    const runtime = createRuntime({
      registry,
      undoLedger: new InMemoryUndoLedger(),
      systemSecret: TEST_SECRET,
    });

    const origEnv = process.env.NODE_ENV;
    const origWarn = console.warn;
    const warnings: string[] = [];
    console.warn = (...args: unknown[]) => {
      warnings.push(args.map((a) => String(a)).join(' '));
    };

    try {
      // 1. Non-production -> 0 warnings
      process.env.NODE_ENV = 'development';
      const devAdapter = createMcpAdapter(runtime, { allowUnverifiedClaimsForDev: true });
      await devAdapter.close();
      assert.strictEqual(warnings.length, 0);

      // 2. Production with allowUnverifiedClaimsForDev: false -> 0 warnings
      process.env.NODE_ENV = 'production';
      const safeProdAdapter = createMcpAdapter(runtime, { allowUnverifiedClaimsForDev: false });
      await safeProdAdapter.close();
      assert.strictEqual(warnings.length, 0);

      // 3. In-memory createMcpAdapter warns once on creation, NOT per tool call
      const prodAdapter = createMcpAdapter(runtime, {
        mode: 'progressive',
        allowUnverifiedClaimsForDev: true,
      });
      assert.strictEqual(warnings.length, 1);
      assert.ok(warnings[0]!.includes('allowUnverifiedClaimsForDev'));
      assert.ok(warnings[0]!.includes('production'));

      const [ct, st] = InMemoryTransport.createLinkedPair();
      const client = new Client({ name: 'mcp-edge-client', version: '1.0.0' }, { capabilities: {} });
      await prodAdapter.connect(st);
      await client.connect(ct);
      try {
        for (let i = 0; i < 3; i++) {
          const res = await client.callTool({
            name: 'taac_execute',
            arguments: { toolId: 'mcp.edgePing', input: {}, callerRole: 'user' },
          });
          assert.strictEqual(res.isError, false);
        }
        assert.strictEqual(warnings.length, 1, 'must warn once per adapter creation');
      } finally {
        await client.close();
        await prodAdapter.close();
      }

      // 4. Stateless Streamable HTTP gateway/handler warns once at creation, NOT per request
      const gateway = createMcpStreamableHttpGateway(runtime, {
        stateful: false,
        enableJsonResponse: true,
        adapterOptions: {
          mode: 'progressive',
          allowUnverifiedClaimsForDev: true,
        },
      });
      assert.strictEqual(warnings.length, 2);
      try {
        for (let i = 1; i <= 3; i++) {
          const res = await gateway.handleRequest(
            new Request('http://localhost/mcp', {
              method: 'POST',
              headers: {
                'content-type': 'application/json',
                accept: 'application/json, text/event-stream',
              },
              body: JSON.stringify({
                jsonrpc: '2.0',
                id: i,
                method: 'tools/call',
                params: {
                  name: 'taac_execute',
                  arguments: { toolId: 'mcp.edgePing', input: {}, callerRole: 'user' },
                },
              }),
            })
          );
          assert.strictEqual(res.status, 200);
        }
        assert.strictEqual(warnings.length, 2, 'stateless gateway must warn only once at creation');
      } finally {
        await gateway.closeAll();
      }

      // 5. createMcpStreamableHttpHandler warns once at handler creation
      const handler = createMcpStreamableHttpHandler(runtime, {
        stateful: false,
        adapterOptions: { allowUnverifiedClaimsForDev: true },
      });
      assert.strictEqual(warnings.length, 3);
      await handler.closeAll();

      // 6. Direct buildToolContext call warns once per options object
      const directOpts = { allowUnverifiedClaimsForDev: true };
      await buildToolContext(runtime, directOpts, { callerRole: 'user' });
      await buildToolContext(runtime, directOpts, { callerRole: 'user' });
      assert.strictEqual(warnings.length, 4);
    } finally {
      console.warn = origWarn;
      if (origEnv === undefined) {
        delete process.env.NODE_ENV;
      } else {
        process.env.NODE_ENV = origEnv;
      }
    }
  });
});
