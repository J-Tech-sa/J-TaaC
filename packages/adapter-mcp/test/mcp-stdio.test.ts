import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { ToolRegistry, createRuntime, InMemoryUndoLedger, WebCryptoProvider } from '@j-tech-sa/taac';
import { createMcpAdapter } from '../src/index.ts';

describe('MCP Adapter — Stdio Mock Stream Suite', () => {
  it('handles JSON-RPC initialize, tools/list and tools/call over PassThrough streams', async () => {
    const clientToServer = new PassThrough(); // Server reads from this (stdin)
    const serverToClient = new PassThrough(); // Server writes to this (stdout)

    const registry = new ToolRegistry();
    const runtime = createRuntime({
      registry,
      undoLedger: new InMemoryUndoLedger(),
      systemSecret: 'stdio-test-secret',
      crypto: new WebCryptoProvider(),
    });

    const adapter = createMcpAdapter(runtime, { mode: 'progressive' });
    const transport = new StdioServerTransport(clientToServer, serverToClient);

    await adapter.connect(transport);

    // Collect responses from server stdout
    const responses: any[] = [];
    let buffer = '';

    serverToClient.on('data', (chunk: Buffer) => {
      buffer += chunk.toString('utf-8');
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? ''; // Keep incomplete trailing fragment in buffer

      for (const line of lines) {
        if (line.trim()) {
          responses.push(JSON.parse(line));
        }
      }
    });

    // 1. Send JSON-RPC initialize request
    clientToServer.write(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2024-11-05',
          capabilities: {},
          clientInfo: { name: 'mock-stdio-client', version: '1.0.0' },
        },
      }) + '\n'
    );

    // Wait for response 1
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.ok(responses.length >= 1);
    assert.equal(responses[0].id, 1);
    assert.equal(responses[0].result.serverInfo.name, 'j-taac-mcp');

    // 2. Send initialized notification
    clientToServer.write(
      JSON.stringify({
        jsonrpc: '2.0',
        method: 'notifications/initialized',
      }) + '\n'
    );

    // 3. Send tools/list request
    clientToServer.write(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/list',
        params: {},
      }) + '\n'
    );

    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.ok(responses.length >= 2);
    assert.equal(responses[1].id, 2);
    assert.ok(Array.isArray(responses[1].result.tools));
    assert.equal(responses[1].result.tools.length, 5);

    // 4. Send tools/call for taac_list_tools
    clientToServer.write(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: {
          name: 'taac_list_tools',
          arguments: {},
        },
      }) + '\n'
    );

    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.ok(responses.length >= 3);
    assert.equal(responses[2].id, 3);
    assert.equal(responses[2].result.isError, false);

    // Clean teardown
    await transport.close();
    await adapter.close();
  });

  it('handles chunk fragmentation across line boundaries without corruption', async () => {
    const clientToServer = new PassThrough();
    const serverToClient = new PassThrough();

    const registry = new ToolRegistry();
    const runtime = createRuntime({
      registry,
      undoLedger: new InMemoryUndoLedger(),
      systemSecret: 'stdio-test-secret',
      crypto: new WebCryptoProvider(),
    });

    const adapter = createMcpAdapter(runtime);
    const transport = new StdioServerTransport(clientToServer, serverToClient);
    await adapter.connect(transport);

    let responseReceived = false;
    serverToClient.on('data', (chunk: Buffer) => {
      if (chunk.toString().includes('"id":99')) {
        responseReceived = true;
      }
    });

    const fullMessage =
      JSON.stringify({
        jsonrpc: '2.0',
        id: 99,
        method: 'tools/list',
        params: {},
      }) + '\n';

    // Fragment into 3 distinct writes
    const p1 = fullMessage.slice(0, 15);
    const p2 = fullMessage.slice(15, 30);
    const p3 = fullMessage.slice(30);

    clientToServer.write(p1);
    await new Promise((r) => setTimeout(r, 15));
    clientToServer.write(p2);
    await new Promise((r) => setTimeout(r, 15));
    clientToServer.write(p3);

    await new Promise((r) => setTimeout(r, 80));
    assert.equal(responseReceived, true, 'Server must reassemble fragmented message');

    await transport.close();
    await adapter.close();
  });
});
