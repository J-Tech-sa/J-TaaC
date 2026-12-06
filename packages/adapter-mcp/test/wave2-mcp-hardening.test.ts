import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  z,
  defineTool,
  createRegistry,
  createRuntime,
  InMemoryUndoLedger,
  PiiSessionVault,
  createCallerCredentialsPort,
} from '@j-tech-sa/taac';
import {
  createMcpAdapter,
  createMcpStreamableHttpGateway,
  createMcpStreamableHttpHandler,
} from '../src/index.ts';
import { validateMcpHttpHeaders } from '../src/tools.ts';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';

const TEST_SECRET = 'wave2-mcp-hardening-secret-key-32bytes';

async function createHardeningFixture() {
  const executed: Array<{ tool: string; arg?: unknown; auth?: string | undefined }> = [];
  let slowStartedResolve: (() => void) | undefined;
  let slowAbortedResolve: (() => void) | undefined;
  const resetSignals = () => {
    const slowStarted = new Promise<void>((r) => {
      slowStartedResolve = r;
    });
    const slowAborted = new Promise<void>((r) => {
      slowAbortedResolve = r;
    });
    return { slowStarted, slowAborted };
  };
  let sigs = resetSignals();

  const waitCancelTool = defineTool({
    id: 'ops.waitCancel',
    version: '1.0.0',
    summary: 'Waits until aborted or timeout',
    mutates: false,
    policy: { minRole: 'team' },
    input: z.object({ waitMs: z.number().int().min(10).max(5000).default(2000) }),
    output: z.object({ completed: z.boolean() }),
    execute: async (input, ctx) => {
      if (input.waitMs === 10) return { data: { completed: true } };
      slowStartedResolve?.();
      await new Promise<void>((resolve, reject) => {
        if (ctx.signal?.aborted) {
          slowAbortedResolve?.();
          reject(new Error('Aborted immediately'));
          return;
        }
        const timer = setTimeout(resolve, input.waitMs);
        ctx.signal?.addEventListener(
          'abort',
          () => {
            clearTimeout(timer);
            slowAbortedResolve?.();
            reject(new Error('Aborted by notifications/cancelled'));
          },
          { once: true }
        );
      });
      return { data: { completed: true } };
    },
    goldenTests: [
      {
        name: 'boot-wait-cancel',
        mockPorts: () => ({}),
        input: { waitMs: 10 },
        expectOutput: (o) => o.completed === true,
      },
    ],
  });

  const stepUpTransfer = defineTool({
    id: 'bank.stepUpWire',
    version: '1.0.0',
    summary: 'Execute step-up guarded wire transfer',
    mutates: true,
    policy: {
      minRole: 'team',
      requiresStepUp: true,
      stepUpReason: 'Confirm wire transfer',
    },
    input: z.object({ amount: z.number().positive() }),
    output: z.object({ sent: z.number(), authPresent: z.boolean() }),
    execute: async (input, ctx) => {
      const auth = ctx.callerCredentials?.getAuthorization();
      executed.push({ tool: 'bank.stepUpWire', arg: input.amount, auth });
      return {
        data: { sent: input.amount, authPresent: Boolean(auth) },
        undoPayload: { amount: input.amount },
      };
    },
    undo: async () => {},
    goldenTests: [
      {
        name: 'boot-wire',
        mockPorts: () => ({}),
        input: { amount: 100 },
        expectOutput: (o) => o.sent === 100,
      },
    ],
  });

  const concurrentEcho = defineTool({
    id: 'ops.concurrentAuth',
    version: '1.0.0',
    summary: 'Concurrent credential check tool',
    mutates: false,
    policy: { minRole: 'team' },
    input: z.object({
      tag: z.string(),
      delayMs: z.number().int().min(0).max(500).default(0),
    }),
    output: z.object({ tag: z.string(), hasAuth: z.boolean() }),
    execute: async (input, ctx) => {
      if (input.delayMs > 0) {
        await new Promise((r) => setTimeout(r, input.delayMs));
      }
      const auth = ctx.callerCredentials?.getAuthorization();
      executed.push({ tool: input.tag, auth });
      return { data: { tag: input.tag, hasAuth: Boolean(auth) } };
    },
    goldenTests: [
      {
        name: 'boot-conc',
        mockPorts: () => ({}),
        input: { tag: 'boot', delayMs: 0 },
        expectOutput: (o) => o.tag === 'boot',
      },
    ],
  });

  const vault = new PiiSessionVault(TEST_SECRET);
  const registry = await createRegistry([waitCancelTool, stepUpTransfer, concurrentEcho] as const);
  executed.length = 0;
  sigs = resetSignals();

  const runtime = createRuntime({
    registry,
    undoLedger: new InMemoryUndoLedger(),
    systemSecret: TEST_SECRET,
    piiVault: vault,
  });

  return {
    runtime,
    vault,
    executed,
    getSignals: () => sigs,
    resetSignals: () => {
      sigs = resetSignals();
      return sigs;
    },
  };
}

async function postJsonRpc(
  gateway: { handleRequest(req: Request): Promise<Response> },
  body: unknown,
  opts?: {
    url?: string;
    headers?: Record<string, string>;
    sessionId?: string;
    signal?: AbortSignal;
  }
): Promise<Response> {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
    ...(opts?.sessionId ? { 'mcp-session-id': opts.sessionId } : {}),
    ...opts?.headers,
  };
  return gateway.handleRequest(
    new Request(opts?.url ?? 'http://localhost/mcp', {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      ...(opts?.signal ? { signal: opts.signal } : {}),
    })
  );
}

async function initStatefulSession(
  gateway: { handleRequest(req: Request): Promise<Response> },
  opts?: { elicitation?: boolean; headers?: Record<string, string> }
): Promise<string> {
  const initRes = await postJsonRpc(
    gateway,
    {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-03-26',
        capabilities: opts?.elicitation ? { elicitation: { form: {} } } : {},
        clientInfo: { name: 'wave2-test-client', version: '1.0.0' },
      },
    },
    opts?.headers ? { headers: opts.headers } : undefined
  );
  assert.strictEqual(initRes.status, 200);
  await initRes.text();
  const sid = initRes.headers.get('mcp-session-id');
  assert.ok(sid && sid.length > 0);
  const ackRes = await postJsonRpc(
    gateway,
    { jsonrpc: '2.0', method: 'notifications/initialized', params: {} },
    { sessionId: sid, ...(opts?.headers ? { headers: opts.headers } : {}) }
  );
  assert.strictEqual(ackRes.status, 202);
  return sid;
}

async function readNextSseJsonRpc(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  decoder: TextDecoder,
  bufferRef: { value: string }
): Promise<any | undefined> {
  while (true) {
    const sepIdx = bufferRef.value.indexOf('\n\n');
    if (sepIdx !== -1) {
      const eventBlock = bufferRef.value.slice(0, sepIdx);
      bufferRef.value = bufferRef.value.slice(sepIdx + 2);
      const dataLines = eventBlock
        .split(/\r?\n/)
        .filter((l) => l.startsWith('data:'))
        .map((l) => l.slice(5).trimStart());
      const payload = dataLines.join('\n');
      if (payload.length > 0) {
        return JSON.parse(payload);
      }
      continue;
    }
    const { done, value } = await reader.read();
    if (done) return undefined;
    bufferRef.value += decoder.decode(value, { stream: true });
  }
}

describe('Phase 13 Wave 2 — MCP Hardening (JTAC-23, JTAC-45, JTAC-56, JTAC-59)', () => {
  it('JTAC-23: blocks DNS rebinding Host/Origin attacks with 403 while permitting valid localhost, custom allowlists, and opt-out', async () => {
    const { runtime } = await createHardeningFixture();

    // Direct unit checks for validateMcpHttpHeaders
    assert.strictEqual(
      validateMcpHttpHeaders(new Request('http://localhost/mcp'))?.status,
      undefined
    );
    assert.strictEqual(
      validateMcpHttpHeaders(new Request('http://127.0.0.1:8080/mcp'))?.status,
      undefined
    );
    assert.strictEqual(
      validateMcpHttpHeaders(new Request('http://[::1]:3000/mcp'))?.status,
      undefined
    );
    assert.strictEqual(
      validateMcpHttpHeaders(
        new Request('http://localhost/mcp', { headers: { host: 'LOCALHOST.:3000' } })
      )?.status,
      undefined
    );
    assert.strictEqual(
      validateMcpHttpHeaders(
        new Request('http://localhost/mcp', {
          headers: { origin: 'http://localhost:3000' },
        })
      )?.status,
      undefined
    );
    assert.strictEqual(
      validateMcpHttpHeaders(
        new Request('http://localhost:3000/mcp', {
          headers: { host: 'localhost:3000', origin: 'http://localhost:3000' },
        })
      )?.status,
      undefined
    );

    // Invalid Host headers -> 403
    for (const badHost of ['evil.example', 'localhost@evil.example', '', 'localhost..', '*']) {
      const res = validateMcpHttpHeaders(
        new Request('http://localhost/mcp', { headers: { host: badHost } })
      );
      assert.strictEqual(res?.status, 403, `Expected 403 for Host='${badHost}'`);
      const body = (await res!.json()) as { error: { code: number; message: string } };
      assert.strictEqual(body.error.code, -32003);
      assert.ok(body.error.message.includes('ERR_RBAC_DENIED'));
    }

    // Invalid Origin headers -> 403
    for (const badOrigin of [
      'https://evil.example',
      'null',
      'not-a-valid-url',
      'data:text/html,evil',
      'http://localhost/path',
    ]) {
      const res = validateMcpHttpHeaders(
        new Request('http://localhost/mcp', { headers: { origin: badOrigin } })
      );
      assert.strictEqual(res?.status, 403, `Expected 403 for Origin='${badOrigin}'`);
    }

    // Wildcard '*' in allowedHosts / allowedOrigins is ignored (fails closed)
    assert.strictEqual(
      validateMcpHttpHeaders(
        new Request('http://localhost/mcp', { headers: { host: 'evil.example' } }),
        { allowedHosts: ['*'] }
      )?.status,
      403
    );
    assert.strictEqual(
      validateMcpHttpHeaders(
        new Request('http://localhost/mcp', { headers: { origin: 'https://evil.example' } }),
        { allowedOrigins: ['*'] }
      )?.status,
      403
    );

    // Gateway-level enforcement BEFORE body parsing (even invalid JSON or oversized body gets 403)
    const defaultGw = createMcpStreamableHttpGateway(runtime, {
      stateful: false,
      enableJsonResponse: true,
      maxBodyBytes: 64,
    });
    try {
      const evilHostRes = await defaultGw.handleRequest(
        new Request('http://localhost/mcp', {
          method: 'POST',
          headers: {
            host: 'rebind.evil.example',
            'content-type': 'application/json',
            accept: 'application/json, text/event-stream',
          },
          body: 'X'.repeat(500),
        })
      );
      assert.strictEqual(evilHostRes.status, 403);
      const evilHostJson = (await evilHostRes.json()) as { error: { message: string } };
      assert.ok(evilHostJson.error.message.includes('Invalid Host header'));

      const evilOriginRes = await postJsonRpc(
        defaultGw,
        { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} },
        { headers: { origin: 'https://evil.example' } }
      );
      assert.strictEqual(evilOriginRes.status, 403);

      const goodOriginRes = await postJsonRpc(
        defaultGw,
        { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
        { headers: { origin: 'http://localhost:3000' } }
      );
      assert.strictEqual(goodOriginRes.status, 200);
    } finally {
      await defaultGw.close();
    }

    // Custom allowedHosts (explicit port vs portless) & allowedOrigins
    const customGw = createMcpStreamableHttpGateway(runtime, {
      stateful: false,
      enableJsonResponse: true,
      allowedHosts: ['api.internal.local:8443', 'mcp.internal.local'],
      allowedOrigins: ['https://app.internal.local'],
    });
    try {
      const okPort = await postJsonRpc(
        customGw,
        { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} },
        { headers: { host: 'api.internal.local:8443', origin: 'HTTPS://App.Internal.Local' } }
      );
      assert.strictEqual(okPort.status, 200);

      const okPortless = await postJsonRpc(
        customGw,
        { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
        { headers: { host: 'mcp.internal.local:9001', origin: 'https://app.internal.local' } }
      );
      assert.strictEqual(okPortless.status, 200);

      const wrongPort = await postJsonRpc(
        customGw,
        { jsonrpc: '2.0', id: 3, method: 'tools/list', params: {} },
        { headers: { host: 'api.internal.local:9999', origin: 'https://app.internal.local' } }
      );
      assert.strictEqual(wrongPort.status, 403);

      const wrongOrigin = await postJsonRpc(
        customGw,
        { jsonrpc: '2.0', id: 4, method: 'tools/list', params: {} },
        { headers: { host: 'mcp.internal.local', origin: 'https://other.internal.local' } }
      );
      assert.strictEqual(wrongOrigin.status, 403);
    } finally {
      await customGw.stop();
    }

    // Explicit opt-out: enableDnsRebindingProtection: false
    const optOutGw = createMcpStreamableHttpGateway(runtime, {
      stateful: false,
      enableJsonResponse: true,
      enableDnsRebindingProtection: false,
    });
    try {
      const allowedRes = await postJsonRpc(
        optOutGw,
        { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} },
        { headers: { host: 'evil.example', origin: 'https://evil.example' } }
      );
      assert.strictEqual(allowedRes.status, 200);
    } finally {
      await optOutGw.closeAll();
    }
  });

  it('JTAC-56: resolves concurrent SSE cancellation deadlock, wire elicitation/create routing, credential isolation, and unconsumed SSE streams', async () => {
    const fixture = await createHardeningFixture();
    const { runtime, executed } = fixture;

    const gw = createMcpStreamableHttpGateway(runtime, {
      stateful: true,
      enableJsonResponse: false,
      forwardCallerCredentials: true,
      adapterOptions: {
        mode: 'both',
        contextFactory: async () => ({
          tenantId: 't-wave2',
          callerId: 'u-wave2',
          callerRole: 'team',
        }),
      },
    });

    try {
      const sid = await initStatefulSession(gw, { elicitation: true });

      // 1. Mid-flight SSE tools/call cancelled by concurrent notifications/cancelled (no deadlock!)
      const { slowStarted, slowAborted } = fixture.resetSignals();
      const slowSseRes = await postJsonRpc(
        gw,
        {
          jsonrpc: '2.0',
          id: 10,
          method: 'tools/call',
          params: {
            name: 'taac_execute',
            arguments: { toolId: 'ops.waitCancel', input: { waitMs: 3000 } },
          },
        },
        { sessionId: sid }
      );
      assert.strictEqual(slowSseRes.status, 200);
      await slowStarted;

      const tCancelStart = Date.now();
      const cancelRes = await postJsonRpc(
        gw,
        {
          jsonrpc: '2.0',
          method: 'notifications/cancelled',
          params: { requestId: 10, reason: 'client cancelled mid-flight' },
        },
        { sessionId: sid }
      );
      assert.strictEqual(cancelRes.status, 202);
      await slowAborted;
      const elapsedCancelMs = Date.now() - tCancelStart;
      assert.ok(elapsedCancelMs < 350, `Expected immediate cancellation without 500ms+ deadlock, got ${elapsedCancelMs}ms`);
      await slowSseRes.body?.cancel().catch(() => {});

      // 2a. Wire elicitation/create routed over SSE stream (taac_execute) + concurrent client reply + credentials preserved
      executed.length = 0;
      const elicitSseRes = await postJsonRpc(
        gw,
        {
          jsonrpc: '2.0',
          id: 20,
          method: 'tools/call',
          params: {
            name: 'taac_execute',
            arguments: { toolId: 'bank.stepUpWire', input: { amount: 1500 } },
          },
        },
        { sessionId: sid, headers: { authorization: 'Bearer wire-elicit-secret-111' } }
      );
      assert.strictEqual(elicitSseRes.status, 200);
      assert.ok(elicitSseRes.headers.get('content-type')?.includes('text/event-stream'));

      const reader = elicitSseRes.body!.getReader();
      const decoder = new TextDecoder();
      const buf = { value: '' };

      const elicitReqMsg = await readNextSseJsonRpc(reader, decoder, buf);
      assert.ok(elicitReqMsg, 'Expected elicitation/create request on SSE stream');
      assert.strictEqual(elicitReqMsg.method, 'elicitation/create');
      assert.strictEqual(elicitReqMsg.params.mode, 'form');
      assert.ok(elicitReqMsg.id !== undefined);

      const elicitReplyRes = await postJsonRpc(
        gw,
        {
          jsonrpc: '2.0',
          id: elicitReqMsg.id,
          result: { action: 'accept', content: { confirmed: true } },
        },
        { sessionId: sid }
      );
      assert.strictEqual(elicitReplyRes.status, 202);

      const toolResultMsg = await readNextSseJsonRpc(reader, decoder, buf);
      assert.ok(toolResultMsg, 'Expected tools/call JSON-RPC result on SSE stream');
      assert.strictEqual(toolResultMsg.id, 20);
      assert.strictEqual(toolResultMsg.result.isError, false);
      const parsedOut = JSON.parse(toolResultMsg.result.content[0].text);
      assert.strictEqual(parsedOut.data.sent, 1500);
      assert.strictEqual(parsedOut.data.authPresent, true);
      assert.strictEqual(executed.length, 1);
      assert.strictEqual(executed[0]!.auth, 'Bearer wire-elicit-secret-111');
      await reader.cancel().catch(() => {});

      // 2b. Wire elicitation/create over direct domain tool (mode: 'both') AND transaction saga
      executed.length = 0;
      const directElicitRes = await postJsonRpc(
        gw,
        {
          jsonrpc: '2.0',
          id: 21,
          method: 'tools/call',
          params: {
            name: 'bank__stepUpWire',
            arguments: { amount: 2200 },
          },
        },
        { sessionId: sid }
      );
      const dReader = directElicitRes.body!.getReader();
      const dBuf = { value: '' };
      const dReq = await readNextSseJsonRpc(dReader, decoder, dBuf);
      assert.strictEqual(dReq?.method, 'elicitation/create');
      const dReply = await postJsonRpc(
        gw,
        { jsonrpc: '2.0', id: dReq.id, result: { action: 'decline' } },
        { sessionId: sid }
      );
      assert.strictEqual(dReply.status, 202);
      const dOut = await readNextSseJsonRpc(dReader, decoder, dBuf);
      assert.strictEqual(dOut?.result?.isError, true);
      assert.ok(dOut.result.content[0].text.includes('ERR_RBAC_DENIED'));
      assert.strictEqual(executed.length, 0);
      await dReader.cancel().catch(() => {});

      const txElicitRes = await postJsonRpc(
        gw,
        {
          jsonrpc: '2.0',
          id: 22,
          method: 'tools/call',
          params: {
            name: 'taac_transaction',
            arguments: {
              steps: [{ toolId: 'bank.stepUpWire', input: { amount: 3300 } }],
            },
          },
        },
        { sessionId: sid }
      );
      const txReader = txElicitRes.body!.getReader();
      const txBuf = { value: '' };
      const txReq = await readNextSseJsonRpc(txReader, decoder, txBuf);
      assert.strictEqual(txReq?.method, 'elicitation/create');
      await postJsonRpc(
        gw,
        {
          jsonrpc: '2.0',
          id: txReq.id,
          result: { action: 'accept', content: { confirmed: true } },
        },
        { sessionId: sid }
      );
      const txOut = await readNextSseJsonRpc(txReader, decoder, txBuf);
      assert.strictEqual(txOut?.result?.isError, false);
      assert.strictEqual(executed.length, 1);
      assert.strictEqual(executed[0]!.arg, 3300);
      await txReader.cancel().catch(() => {});

      // 2c. Cancelling via notifications/cancelled WHILE elicitation/create is pending aborts cleanly without executing tool
      executed.length = 0;
      const cancelElicitRes = await postJsonRpc(
        gw,
        {
          jsonrpc: '2.0',
          id: 23,
          method: 'tools/call',
          params: {
            name: 'taac_execute',
            arguments: { toolId: 'bank.stepUpWire', input: { amount: 4400 } },
          },
        },
        { sessionId: sid }
      );
      const ceReader = cancelElicitRes.body!.getReader();
      const ceBuf = { value: '' };
      const ceReq = await readNextSseJsonRpc(ceReader, decoder, ceBuf);
      assert.strictEqual(ceReq?.method, 'elicitation/create');
      const ceCancel = await postJsonRpc(
        gw,
        {
          jsonrpc: '2.0',
          method: 'notifications/cancelled',
          params: { requestId: 23, reason: 'user aborted confirmation' },
        },
        { sessionId: sid }
      );
      assert.strictEqual(ceCancel.status, 202);
      await new Promise((r) => setTimeout(r, 20));
      assert.strictEqual(executed.length, 0);
      await ceReader.cancel().catch(() => {});

      // 3. Concurrent SSE tools/call on SAME session with distinct Authorization headers (0 bleed, fast path finishes first!)
      executed.length = 0;
      const [slowText, fastText] = await Promise.all([
        postJsonRpc(
          gw,
          {
            jsonrpc: '2.0',
            id: 30,
            method: 'tools/call',
            params: {
              name: 'taac_execute',
              arguments: { toolId: 'ops.concurrentAuth', input: { tag: 'slow-alpha', delayMs: 50 } },
            },
          },
          { sessionId: sid, headers: { authorization: 'Bearer token-alpha-111111' } }
        ).then((r) => r.text()),
        postJsonRpc(
          gw,
          {
            jsonrpc: '2.0',
            id: 31,
            method: 'tools/call',
            params: {
              name: 'taac_execute',
              arguments: { toolId: 'ops.concurrentAuth', input: { tag: 'fast-beta', delayMs: 0 } },
            },
          },
          { sessionId: sid, headers: { authorization: 'Bearer token-beta-222222' } }
        ).then((r) => r.text()),
      ]);
      assert.ok(slowText.includes('slow-alpha'));
      assert.ok(fastText.includes('fast-beta'));
      assert.strictEqual(slowText.includes('token-beta-222222'), false);
      assert.strictEqual(fastText.includes('token-alpha-111111'), false);
      assert.strictEqual(executed.length, 2);
      assert.strictEqual(executed[0]!.tool, 'fast-beta', 'Concurrent fast call should complete before slow call');
      assert.strictEqual(executed[0]!.auth, 'Bearer token-beta-222222');
      assert.strictEqual(executed[1]!.tool, 'slow-alpha');
      assert.strictEqual(executed[1]!.auth, 'Bearer token-alpha-111111');

      // 4. Unconsumed SSE response body does NOT wedge subsequent requests or leak credentials
      executed.length = 0;
      const unconsumedRes = await postJsonRpc(
        gw,
        {
          jsonrpc: '2.0',
          id: 40,
          method: 'tools/call',
          params: {
            name: 'taac_execute',
            arguments: { toolId: 'ops.concurrentAuth', input: { tag: 'leaked-stream', delayMs: 0 } },
          },
        },
        { sessionId: sid, headers: { authorization: 'Bearer leaked-sse-secret-999' } }
      );
      assert.strictEqual(unconsumedRes.status, 200);
      // Intentionally do NOT read or cancel unconsumedRes.body!

      const followUpRes = await postJsonRpc(
        gw,
        {
          jsonrpc: '2.0',
          id: 41,
          method: 'tools/call',
          params: {
            name: 'taac_execute',
            arguments: { toolId: 'ops.concurrentAuth', input: { tag: 'clean-followup', delayMs: 0 } },
          },
        },
        { sessionId: sid }
      );
      assert.strictEqual(followUpRes.status, 200);
      const followUpText = await followUpRes.text();
      assert.ok(followUpText.includes('clean-followup'));
      const followExec = executed.find((e) => e.tool === 'clean-followup');
      assert.ok(followExec);
      assert.strictEqual(followExec.auth, undefined);
    } finally {
      await gw.closeAll();
    }
  });

  it('JTAC-45: exposes close()/stop() lifecycle aliases, handler.gateway, and auto-reaps idle sessions via unref() timer', async () => {
    const { runtime } = await createHardeningFixture();

    const handler = createMcpStreamableHttpHandler(runtime, {
      stateful: true,
      enableJsonResponse: false,
      sessionTtlMs: 40,
      idleSweepIntervalMs: 15,
      adapterOptions: { defaultCallerRole: 'team' },
    });

    try {
      assert.ok(handler.gateway);
      const sid = await initStatefulSession(handler.gateway);
      assert.strictEqual(handler.gateway.activeSessionCount, 1);

      // Open standalone GET SSE stream so we can observe automatic reaper closing the adapter WITHOUT polling activeSessionCount
      const getRes = await handler(
        new Request('http://localhost/mcp', {
          method: 'GET',
          headers: {
            accept: 'text/event-stream',
            'mcp-session-id': sid,
          },
        })
      );
      assert.strictEqual(getRes.status, 200);
      const getReader = getRes.body!.getReader();

      // Wait until background idle reaper closes the expired session stream automatically
      const readUntilClosed = Promise.race([
        getReader.read().then((chunk) => chunk.done),
        new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 500)),
      ]);
      const streamClosed = await readUntilClosed;
      assert.strictEqual(streamClosed, true, 'Idle reaper timer should close expired session automatically');

      assert.strictEqual(handler.gateway.activeSessionCount, 0);
      const postAfterReap = await handler(
        new Request('http://localhost/mcp', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            accept: 'application/json, text/event-stream',
            'mcp-session-id': sid,
          },
          body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }),
        })
      );
      assert.strictEqual(postAfterReap.status, 404);

      // Verify handler.close() and handler.stop() close live sessions cleanly
      await initStatefulSession(handler.gateway);
      assert.strictEqual(handler.gateway.activeSessionCount, 1);
      await handler.close();
      assert.strictEqual(handler.gateway.activeSessionCount, 0);

      await initStatefulSession(handler.gateway);
      assert.strictEqual(handler.gateway.activeSessionCount, 1);
      await handler.stop();
      assert.strictEqual(handler.gateway.activeSessionCount, 0);
    } finally {
      await handler.closeAll();
    }
  });

  it('JTAC-59: keeps session intact on rejected DELETE and catches malformed resource URIs while scrubbing PII/credentials', async () => {
    const { runtime, vault } = await createHardeningFixture();

    // 1. Rejected DELETE (bad Mcp-Protocol-Version -> 400) leaves session alive
    const gw = createMcpStreamableHttpGateway(runtime, {
      stateful: true,
      enableJsonResponse: true,
      adapterOptions: { defaultCallerRole: 'team' },
    });
    try {
      const sid = await initStatefulSession(gw);
      assert.strictEqual(gw.activeSessionCount, 1);

      const badDeleteRes = await gw.handleRequest(
        new Request('http://localhost/mcp', {
          method: 'DELETE',
          headers: {
            'mcp-session-id': sid,
            'mcp-protocol-version': '1999-01-01',
          },
        })
      );
      assert.strictEqual(badDeleteRes.status, 400);
      assert.strictEqual(gw.activeSessionCount, 1);

      const stillAliveRes = await postJsonRpc(
        gw,
        { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
        { sessionId: sid }
      );
      assert.strictEqual(stillAliveRes.status, 200);

      const goodDeleteRes = await gw.handleRequest(
        new Request('http://localhost/mcp', {
          method: 'DELETE',
          headers: {
            'mcp-session-id': sid,
            'mcp-protocol-version': '2025-03-26',
          },
        })
      );
      assert.strictEqual(goodDeleteRes.status, 200);
      assert.strictEqual(gw.activeSessionCount, 0);
    } finally {
      await gw.close();
    }

    // 2. resources/read malformed percent-encoding throws structured ERR_INPUT_VALIDATION_FAILED (not raw URIError)
    const rawNationalId = '1099887766';
    vault.tokenize(rawNationalId, 'national_id', 't-res-scrub');
    const adapter = createMcpAdapter(runtime, {
      mode: 'progressive',
      piiVault: vault,
      defaultTenantId: 't-res-scrub',
      defaultCallerRole: 'team',
    });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'wave2-res-client', version: '1.0.0' }, { capabilities: {} });
    await adapter.connect(serverTransport);
    await client.connect(clientTransport);
    try {
      await assert.rejects(
        () => client.readResource({ uri: 'taac://tools/%E0%A4%A' }),
        (err: unknown) => {
          const msg = err instanceof Error ? err.message : String(err);
          assert.ok(msg.includes('ERR_INPUT_VALIDATION_FAILED'), `Expected ERR_INPUT_VALIDATION_FAILED, got: ${msg}`);
          assert.strictEqual(msg.includes('URI malformed'), false);
          return true;
        }
      );

      // Unknown URI echoing raw PII is scrubbed by resources.ts error handler
      await assert.rejects(
        () => client.readResource({ uri: `taac://unknown/${rawNationalId}` }),
        (err: unknown) => {
          const msg = err instanceof Error ? err.message : String(err);
          assert.strictEqual(msg.includes(rawNationalId), false, 'Resource error leaked raw PII');
          return true;
        }
      );
    } finally {
      await client.close();
      await adapter.close();
    }

    // 3. resources/list & resources/read scrub PII and ephemeral caller credentials on errors over InMemory & HTTP
    const rawEmail = 'secret.citizen@example.sa';
    vault.tokenize(rawEmail, 'email', 't-res-http');
    const secretCred = 'Bearer res-handler-secret-token-8888';
    const throwingRegistry = {
      listTools: () => {
        throw new Error(`Registry list failed email=${rawEmail} auth=${secretCred}`);
      },
      getTool: () => {
        throw new Error(`Registry get failed email=${rawEmail} auth=${secretCred}`);
      },
    };
    const leakRuntime = {
      ...runtime,
      registry: throwingRegistry,
    } as unknown as typeof runtime;

    const leakGw = createMcpStreamableHttpGateway(leakRuntime, {
      stateful: false,
      enableJsonResponse: true,
      forwardCallerCredentials: true,
      adapterOptions: {
        piiVault: vault,
        defaultTenantId: 't-res-http',
      },
      contextFactory: async () => ({
        tenantId: 't-res-http',
        callerId: 'u-res-http',
        callerRole: 'team',
      }),
    });
    try {
      const listErrRes = await postJsonRpc(
        leakGw,
        { jsonrpc: '2.0', id: 1, method: 'resources/list', params: {} },
        {
          headers: {
            authorization: secretCred,
          },
        }
      );
      const listErrText = await listErrRes.text();
      assert.strictEqual(listErrText.includes(rawEmail), false, 'resources/list leaked raw PII');
      assert.strictEqual(listErrText.includes('res-handler-secret-token-8888'), false, 'resources/list leaked Bearer secret');

      const readErrRes = await postJsonRpc(
        leakGw,
        {
          jsonrpc: '2.0',
          id: 2,
          method: 'resources/read',
          params: { uri: `taac://tools/missing-${rawEmail}` },
        },
        {
          headers: {
            authorization: secretCred,
          },
        }
      );
      const readErrText = await readErrRes.text();
      assert.strictEqual(readErrText.includes(rawEmail), false, 'resources/read leaked raw PII');
      assert.strictEqual(readErrText.includes('res-handler-secret-token-8888'), false, 'resources/read leaked Bearer secret');
    } finally {
      await leakGw.close();
    }

    // Also verify InMemory adapter with contextFactory callerCredentials scrubs resource errors
    const inMemLeakAdapter = createMcpAdapter(leakRuntime, {
      mode: 'progressive',
      piiVault: vault,
      defaultTenantId: 't-res-http',
      contextFactory: async () => ({
        tenantId: 't-res-http',
        callerId: 'u-res-inmem',
        callerRole: 'team',
        callerCredentials: createCallerCredentialsPort({ authorization: secretCred }),
      }),
    });
    const [inMemClientT, inMemServerT] = InMemoryTransport.createLinkedPair();
    const inMemClient = new Client({ name: 'wave2-res-leak', version: '1.0.0' }, { capabilities: {} });
    await inMemLeakAdapter.connect(inMemServerT);
    await inMemClient.connect(inMemClientT);
    try {
      await assert.rejects(
        () => inMemClient.listResources(),
        (err: unknown) => {
          const msg = err instanceof Error ? err.message : String(err);
          assert.strictEqual(msg.includes(rawEmail), false, 'InMemory resources/list leaked raw PII');
          assert.strictEqual(msg.includes('res-handler-secret-token-8888'), false, 'InMemory resources/list leaked Bearer secret');
          return true;
        }
      );
      await assert.rejects(
        () => inMemClient.readResource({ uri: 'taac://tools/any' }),
        (err: unknown) => {
          const msg = err instanceof Error ? err.message : String(err);
          assert.strictEqual(msg.includes(rawEmail), false, 'InMemory resources/read leaked raw PII');
          assert.strictEqual(msg.includes('res-handler-secret-token-8888'), false, 'InMemory resources/read leaked Bearer secret');
          return true;
        }
      );
    } finally {
      await inMemClient.close();
      await inMemLeakAdapter.close();
    }
  });
});
