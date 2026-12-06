/**
 * MCP Streamable HTTP Session Owner Collision Hardening Tests (JTAC-57)
 *
 * Verifies that colon-containing tenantId / callerId pairs cannot collide on
 * ownerKey when replaying stateful mcp-session-id headers.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  z,
  defineTool,
  createRegistry,
  createRuntime,
  InMemoryUndoLedger,
} from '@j-tech-sa/taac';
import { createMcpStreamableHttpGateway } from '../src/index.ts';
import { resolveMcpHttpSessionOwner } from '../src/tools.ts';

describe('MCP Streamable HTTP Session Owner Isolation (JTAC-57)', () => {
  it('blocks colon-boundary ownerKey collision with HTTP 403 while permitting true session owner', async () => {
    const pingTool = defineTool({
      id: 'mcp.ownerPing',
      version: '1.0.0',
      summary: 'Return ok for owner isolation check',
      mutates: false,
      policy: { minRole: 'user' },
      input: z.object({}),
      output: z.object({ ok: z.boolean() }),
      execute: async () => ({ data: { ok: true } }),
      goldenTests: [
        { name: 'gt', input: {}, expectOutput: (o) => o.ok === true },
      ],
    });

    const registry = await createRegistry([pingTool] as const);
    const runtime = createRuntime({ registry, undoLedger: new InMemoryUndoLedger() });

    const options = {
      stateful: true,
      enableJsonResponse: true,
      contextFactory: (req: Request) => ({
        tenantId: req.headers.get('x-auth-tenant') ?? 'default',
        callerId: req.headers.get('x-auth-caller') ?? 'anonymous',
        callerRole: 'user' as const,
      }),
    };

    const ownerA = await resolveMcpHttpSessionOwner(
      new Request('http://localhost/mcp', {
        headers: { 'x-auth-tenant': 'org:a', 'x-auth-caller': 'user' },
      }),
      options
    );
    const ownerB = await resolveMcpHttpSessionOwner(
      new Request('http://localhost/mcp', {
        headers: { 'x-auth-tenant': 'org', 'x-auth-caller': 'a:user' },
      }),
      options
    );
    assert.notEqual(ownerA.ownerKey, ownerB.ownerKey);

    const gateway = createMcpStreamableHttpGateway(runtime, options);

    try {
      const initRes = await gateway.handleRequest(
        new Request('http://localhost/mcp', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            accept: 'application/json, text/event-stream',
            'x-auth-tenant': 'org:a',
            'x-auth-caller': 'user',
          },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'initialize',
            params: {
              protocolVersion: '2025-03-26',
              capabilities: {},
              clientInfo: { name: 'owner-collision-test', version: '1.0.0' },
            },
          }),
        })
      );
      assert.equal(initRes.status, 200);
      const sessionId = initRes.headers.get('mcp-session-id');
      assert.ok(sessionId);

      // Replay with colliding colon split { tenantId: 'org', callerId: 'a:user' } -> must fail closed 403
      const hijackRes = await gateway.handleRequest(
        new Request('http://localhost/mcp', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            accept: 'application/json, text/event-stream',
            'mcp-session-id': sessionId!,
            'x-auth-tenant': 'org',
            'x-auth-caller': 'a:user',
          },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 2,
            method: 'tools/list',
            params: {},
          }),
        })
      );
      assert.equal(hijackRes.status, 403);
      const hijackBody = (await hijackRes.json()) as { error?: { message?: string } };
      assert.match(hijackBody.error?.message ?? '', /ERR_RBAC_DENIED/);

      // Replay with true owner { tenantId: 'org:a', callerId: 'user' } -> continues receiving 200
      const validRes = await gateway.handleRequest(
        new Request('http://localhost/mcp', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            accept: 'application/json, text/event-stream',
            'mcp-session-id': sessionId!,
            'x-auth-tenant': 'org:a',
            'x-auth-caller': 'user',
          },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 3,
            method: 'tools/list',
            params: {},
          }),
        })
      );
      assert.equal(validRes.status, 200);
    } finally {
      await gateway.closeAll();
    }
  });
});
