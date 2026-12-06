import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import {
  z,
  defineTool,
  InMemoryUndoLedger,
  createRegistry,
  createRuntime,
  createCallerCredentialsPort,
  isCallerCredentialsPort,
  TaacError,
} from '@j-tech-sa/taac';
import {
  createMcpAdapter,
  createMcpStreamableHttpGateway,
} from '../src/index.ts';
import { formatMcpError } from '../src/tools.ts';

const TEST_SECRET = 'v04-mcp-adapter-test-secret-0123456789abcdef';

async function buildCredRuntime() {
  const seenInvocations: Array<{
    enumerable: boolean;
    hasPort: boolean;
    auth: string | undefined;
    cookie: string | undefined;
    apiKey: string | undefined;
    ignoredKey: string | undefined;
  }> = [];

  const checkTool = defineTool({
    id: 'mcp.credInspect',
    version: '1.0.0',
    summary: 'Inspect ephemeral caller credentials',
    mutates: false,
    policy: { minRole: 'team' },
    input: z.object({
      failWithSecret: z.boolean().default(false),
      delayMs: z.number().int().min(0).max(500).optional(),
    }),
    output: z.object({
      enumerable: z.boolean(),
      hasPort: z.boolean(),
      auth: z.string().nullable(),
      apiKey: z.string().nullable(),
    }),
    execute: async (input, ctx) => {
      if (input.delayMs && input.delayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, input.delayMs));
      }
      const enumerable = Object.keys(ctx).includes('callerCredentials');
      const hasPort = isCallerCredentialsPort(ctx.callerCredentials);
      const auth = ctx.callerCredentials?.getAuthorization() ?? undefined;
      const cookie = ctx.callerCredentials?.getCookie() ?? undefined;
      const apiKey = ctx.callerCredentials?.getExtraHeader('x-api-key') ?? undefined;
      const ignoredKey = ctx.callerCredentials?.getExtraHeader('x-ignored-secret') ?? undefined;

      seenInvocations.push({ enumerable, hasPort, auth, cookie, apiKey, ignoredKey });

      if (input.failWithSecret) {
        throw new Error(
          `MCP upstream leak attempt: auth=${auth ?? 'none'} key=${apiKey ?? 'none'} cookie=${cookie ?? 'none'}`
        );
      }

      return {
        data: {
          enumerable,
          hasPort,
          auth: auth ?? null,
          apiKey: apiKey ?? null,
        },
      };
    },
    goldenTests: [
      {
        name: 'boot-mcp-cred',
        mockPorts: () => ({}),
        input: { failWithSecret: false },
        expectOutput: (o) => typeof o.hasPort === 'boolean',
      },
    ],
  });

  const runtime = createRuntime({
    registry: await createRegistry([checkTool]),
    undoLedger: new InMemoryUndoLedger(),
    systemSecret: TEST_SECRET,
  });

  seenInvocations.length = 0;
  return { runtime, seenInvocations };
}

describe('@j-tech-sa/taac-mcp v0.4.0 Suite (serverVersion 0.4.0 & Ephemeral CallerCredentialsPort)', () => {
  it('defaults serverVersion to 0.4.0, attaches non-enumerable credentials, and blocks LLM arg injection in progressive & direct modes', async () => {
    const { runtime, seenInvocations } = await buildCredRuntime();
    const creds = createCallerCredentialsPort({
      authorization: 'Bearer inmem-mcp-token-999999',
      cookie: 'sid=inmem-cookie-888888',
      extraHeaders: { 'x-api-key': 'inmem-api-key-777777' },
    });

    for (const mode of ['progressive', 'direct'] as const) {
      const adapter = createMcpAdapter(runtime, {
        mode,
        allowUnverifiedClaimsForDev: true,
        contextFactory: async () => ({
          callerRole: 'team',
          tenantId: 't-mcp-inmem',
          callerId: 'u-mcp-inmem',
          callerCredentials: creds,
        }),
      });

      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      const client = new Client({ name: 'mcp-v04-client', version: '1.0.0' }, { capabilities: {} });

      await adapter.connect(serverTransport);
      await client.connect(clientTransport);

      try {
        const serverVer = client.getServerVersion();
        assert.strictEqual(serverVer?.name, 'j-taac-mcp');
        assert.strictEqual(serverVer?.version, '0.4.0');

        // Normal invocation receives non-enumerable CallerCredentialsPort
        const okCall =
          mode === 'progressive'
            ? await client.callTool({
                name: 'taac_execute',
                arguments: {
                  toolId: 'mcp.credInspect',
                  input: { failWithSecret: false },
                },
              })
            : await client.callTool({
                name: 'mcp__credInspect',
                arguments: { failWithSecret: false },
              });
        assert.strictEqual(okCall.isError, false);
        const okText = (okCall.content as Array<{ text: string }>)[0]!.text;
        const okParsed = JSON.parse(okText) as {
          data: { enumerable: boolean; hasPort: boolean; auth: string | null };
        };
        assert.strictEqual(okParsed.data.enumerable, false);
        assert.strictEqual(okParsed.data.hasPort, true);
        assert.strictEqual(seenInvocations.at(-1)?.auth, 'Bearer inmem-mcp-token-999999');
        assert.strictEqual(okText.includes('inmem-mcp-token-999999'), false);

        // LLM arg injection of callerCredentials must be rejected even with allowUnverifiedClaimsForDev: true
        const spoofArgsCall =
          mode === 'progressive'
            ? await client.callTool({
                name: 'taac_execute',
                arguments: {
                  toolId: 'mcp.credInspect',
                  input: { failWithSecret: false },
                  callerCredentials: { authorization: 'Bearer llm-spoofed' },
                },
              })
            : await client.callTool({
                name: 'mcp__credInspect',
                arguments: {
                  failWithSecret: false,
                  callerCredentials: { authorization: 'Bearer llm-spoofed' },
                },
              });
        assert.strictEqual(spoofArgsCall.isError, true);
        const spoofText = (spoofArgsCall.content as Array<{ text: string }>)[0]!.text;
        assert.ok(spoofText.includes('ERR_RBAC_DENIED'));

        if (mode === 'progressive') {
          const spoofNestedCall = await client.callTool({
            name: 'taac_execute',
            arguments: {
              toolId: 'mcp.credInspect',
              input: {
                failWithSecret: false,
                callerCredentials: { authorization: 'Bearer nested-llm-spoof' },
              },
            },
          });
          assert.strictEqual(spoofNestedCall.isError, true);
          assert.ok((spoofNestedCall.content as Array<{ text: string }>)[0]!.text.includes('ERR_RBAC_DENIED'));
        }

        // Scrubs credentials when buildToolContext itself throws AFTER contextFactory resolves (W6)
        const earlyThrowCall =
          mode === 'progressive'
            ? await client.callTool({
                name: 'taac_execute',
                arguments: {
                  toolId: 'mcp.credInspect',
                  input: { failWithSecret: false },
                  callerId: 'inmem-mcp-token-999999',
                },
              })
            : await client.callTool({
                name: 'mcp__credInspect',
                arguments: {
                  failWithSecret: false,
                  callerId: 'inmem-mcp-token-999999',
                },
              });
        assert.strictEqual(earlyThrowCall.isError, true);
        const earlyThrowText = (earlyThrowCall.content as Array<{ text: string }>)[0]!.text;
        assert.ok(earlyThrowText.includes('ERR_RBAC_DENIED'));
        assert.strictEqual(earlyThrowText.includes('inmem-mcp-token-999999'), false);

        // Scrubs credentials from formatMcpError responses
        const errCall =
          mode === 'progressive'
            ? await client.callTool({
                name: 'taac_execute',
                arguments: {
                  toolId: 'mcp.credInspect',
                  input: { failWithSecret: true },
                },
              })
            : await client.callTool({
                name: 'mcp__credInspect',
                arguments: { failWithSecret: true },
              });
        assert.strictEqual(errCall.isError, true);
        const errText = (errCall.content as Array<{ text: string }>)[0]!.text;
        assert.strictEqual(errText.includes('inmem-mcp-token-999999'), false);
        assert.strictEqual(errText.includes('inmem-cookie-888888'), false);
        assert.strictEqual(errText.includes('inmem-api-key-777777'), false);
      } finally {
        await client.close();
        await adapter.close();
      }
    }

    // Direct formatMcpError scrubbing test
    const formattedErr = formatMcpError(
      TaacError.inputValidationFailed('Bad input Bearer direct-secret-123456'),
      undefined,
      undefined,
      createCallerCredentialsPort({ authorization: 'Bearer direct-secret-123456' })
    );
    assert.strictEqual(formattedErr.isError, true);
    assert.strictEqual(
      formattedErr.content[0]!.text.includes('direct-secret-123456'),
      false
    );
  });

  it('forwards ephemeral credentials per request over Stateful JSON & SSE Streamable HTTP without retaining them across calls', async () => {
    const { runtime, seenInvocations } = await buildCredRuntime();

    // 1. Stateful JSON Streamable HTTP
    const jsonGateway = createMcpStreamableHttpGateway(runtime, {
      stateful: true,
      enableJsonResponse: true,
      forwardCallerCredentials: { allowedHeaders: ['x-api-key'], includeCookie: true },
      adapterOptions: {
        mode: 'direct',
        contextFactory: async () => ({
          callerRole: 'team',
          tenantId: 't-http-mcp',
          callerId: 'u-http-mcp',
        }),
      },
    });

    try {
      const initRes = await jsonGateway.handleRequest(
        new Request('http://localhost/mcp', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            accept: 'application/json, text/event-stream',
            authorization: 'Bearer init-only-secret-0000',
          },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'initialize',
            params: {
              protocolVersion: '2025-03-26',
              capabilities: {},
              clientInfo: { name: 'v04-http-json', version: '1.0.0' },
            },
          }),
        })
      );
      assert.strictEqual(initRes.status, 200);
      const sessionId = initRes.headers.get('mcp-session-id');
      assert.ok(sessionId);

      // Call 1 with request headers
      const call1Res = await jsonGateway.handleRequest(
        new Request('http://localhost/mcp', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            accept: 'application/json, text/event-stream',
            'mcp-session-id': sessionId,
            authorization: 'Bearer req1-mcp-secret-111111',
            cookie: 'sid=req1-cookie-secret-222222',
            'x-api-key': 'req1-apikey-333333',
            'x-ignored-secret': 'should-never-forward-444',
          },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 2,
            method: 'tools/call',
            params: { name: 'mcp__credInspect', arguments: { failWithSecret: false } },
          }),
        })
      );
      assert.strictEqual(call1Res.status, 200);
      const call1Body = (await call1Res.json()) as {
        result: { isError: boolean; content: Array<{ text: string }> };
      };
      assert.strictEqual(call1Body.result.isError, false);
      assert.strictEqual(seenInvocations.length, 1);
      assert.strictEqual(seenInvocations[0]!.enumerable, false);
      assert.strictEqual(seenInvocations[0]!.hasPort, true);
      assert.strictEqual(seenInvocations[0]!.auth, 'Bearer req1-mcp-secret-111111');
      assert.strictEqual(seenInvocations[0]!.cookie, 'sid=req1-cookie-secret-222222');
      assert.strictEqual(seenInvocations[0]!.apiKey, 'req1-apikey-333333');
      assert.strictEqual(seenInvocations[0]!.ignoredKey, undefined);

      // Call 2 on SAME session WITHOUT credential headers must see NO leftover credentials
      const call2Res = await jsonGateway.handleRequest(
        new Request('http://localhost/mcp', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            accept: 'application/json, text/event-stream',
            'mcp-session-id': sessionId,
          },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 3,
            method: 'tools/call',
            params: { name: 'mcp__credInspect', arguments: { failWithSecret: false } },
          }),
        })
      );
      assert.strictEqual(call2Res.status, 200);
      assert.strictEqual(seenInvocations.length, 2);
      assert.strictEqual(seenInvocations[1]!.hasPort, false);
      assert.strictEqual(seenInvocations[1]!.auth, undefined);
      assert.strictEqual(seenInvocations[1]!.cookie, undefined);
      assert.strictEqual(seenInvocations[1]!.apiKey, undefined);

      // Call 3 error response scrubs request credentials
      const call3Res = await jsonGateway.handleRequest(
        new Request('http://localhost/mcp', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            accept: 'application/json, text/event-stream',
            'mcp-session-id': sessionId,
            authorization: 'Bearer err-mcp-secret-555555',
            'x-api-key': 'err-mcp-key-666666',
          },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 4,
            method: 'tools/call',
            params: { name: 'mcp__credInspect', arguments: { failWithSecret: true } },
          }),
        })
      );
      const call3Text = await call3Res.text();
      assert.strictEqual(call3Text.includes('err-mcp-secret-555555'), false);
      assert.strictEqual(call3Text.includes('err-mcp-key-666666'), false);
    } finally {
      await jsonGateway.closeAll();
    }

    // 2. Stateful SSE Streamable HTTP (enableJsonResponse: false)
    seenInvocations.length = 0;
    const sseGateway = createMcpStreamableHttpGateway(runtime, {
      stateful: true,
      enableJsonResponse: false,
      forwardCallerCredentials: true,
      adapterOptions: {
        mode: 'direct',
        contextFactory: async () => ({
          callerRole: 'team',
          tenantId: 't-sse-mcp',
          callerId: 'u-sse-mcp',
        }),
      },
    });

    try {
      const sseInit = await sseGateway.handleRequest(
        new Request('http://localhost/mcp', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            accept: 'application/json, text/event-stream',
          },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'initialize',
            params: {
              protocolVersion: '2025-03-26',
              capabilities: {},
              clientInfo: { name: 'v04-http-sse', version: '1.0.0' },
            },
          }),
        })
      );
      assert.strictEqual(sseInit.status, 200);
      await sseInit.text();
      const sseSessionId = sseInit.headers.get('mcp-session-id');
      assert.ok(sseSessionId);

      const sseCall1 = await sseGateway.handleRequest(
        new Request('http://localhost/mcp', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            accept: 'application/json, text/event-stream',
            'mcp-session-id': sseSessionId,
            authorization: 'Bearer sse-mcp-secret-777777',
          },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 2,
            method: 'tools/call',
            params: { name: 'mcp__credInspect', arguments: { failWithSecret: false } },
          }),
        })
      );
      assert.strictEqual(sseCall1.status, 200);
      const sseText1 = await sseCall1.text();
      assert.strictEqual(sseText1.includes('sse-mcp-secret-777777'), false);
      assert.strictEqual(seenInvocations.length, 1);
      assert.strictEqual(seenInvocations[0]!.hasPort, true);
      assert.strictEqual(seenInvocations[0]!.auth, 'Bearer sse-mcp-secret-777777');
      assert.ok(sseText1.includes('hasPort'), `Expected SSE payload to include tool result, got: ${sseText1}`);

      // Follow-up SSE call without headers sees zero carried-over credentials
      const sseCall2 = await sseGateway.handleRequest(
        new Request('http://localhost/mcp', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            accept: 'application/json, text/event-stream',
            'mcp-session-id': sseSessionId,
          },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 3,
            method: 'tools/call',
            params: { name: 'mcp__credInspect', arguments: { failWithSecret: false } },
          }),
        })
      );
      assert.strictEqual(sseCall2.status, 200);
      await sseCall2.text();
      assert.strictEqual(seenInvocations.length, 2);
      assert.strictEqual(seenInvocations[1]!.hasPort, false);
      assert.strictEqual(seenInvocations[1]!.auth, undefined);

      // Overlapping concurrent POST requests on same mcp-session-id execute concurrently via AsyncLocalStorage without overwriting credentials (W6 + JTAC-56)
      seenInvocations.length = 0;
      const [conc1Text, conc2Text] = await Promise.all([
        sseGateway
          .handleRequest(
            new Request('http://localhost/mcp', {
              method: 'POST',
              headers: {
                'content-type': 'application/json',
                accept: 'application/json, text/event-stream',
                'mcp-session-id': sseSessionId,
                authorization: 'Bearer sse-concurrent-req1-aaa',
              },
              body: JSON.stringify({
                jsonrpc: '2.0',
                id: 4,
                method: 'tools/call',
                params: { name: 'mcp__credInspect', arguments: { failWithSecret: false, delayMs: 30 } },
              }),
            })
          )
          .then((r) => r.text()),
        sseGateway
          .handleRequest(
            new Request('http://localhost/mcp', {
              method: 'POST',
              headers: {
                'content-type': 'application/json',
                accept: 'application/json, text/event-stream',
                'mcp-session-id': sseSessionId,
              },
              body: JSON.stringify({
                jsonrpc: '2.0',
                id: 5,
                method: 'tools/call',
                params: { name: 'mcp__credInspect', arguments: { failWithSecret: false, delayMs: 0 } },
              }),
            })
          )
          .then((r) => r.text()),
      ]);
      assert.ok(conc1Text.includes('hasPort'));
      assert.ok(conc2Text.includes('hasPort'));
      assert.strictEqual(conc1Text.includes('sse-concurrent-req1-aaa'), false);
      assert.strictEqual(seenInvocations.length, 2);
      const withAuthInvocation = seenInvocations.find((entry) => entry.hasPort === true);
      const withoutAuthInvocation = seenInvocations.find((entry) => entry.hasPort === false);
      assert.ok(withAuthInvocation);
      assert.strictEqual(withAuthInvocation.auth, 'Bearer sse-concurrent-req1-aaa');
      assert.ok(withoutAuthInvocation);
      assert.strictEqual(withoutAuthInvocation.auth, undefined);
    } finally {
      await sseGateway.closeAll();
    }

    // 3. Stateless HTTP with forwardCallerCredentials: false omits credentials
    seenInvocations.length = 0;
    const disabledGateway = createMcpStreamableHttpGateway(runtime, {
      stateful: false,
      enableJsonResponse: true,
      forwardCallerCredentials: false,
      adapterOptions: {
        mode: 'direct',
        contextFactory: async () => ({
          callerRole: 'team',
          tenantId: 't-disabled',
          callerId: 'u-disabled',
        }),
      },
    });
    try {
      const res = await disabledGateway.handleRequest(
        new Request('http://localhost/mcp', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            accept: 'application/json, text/event-stream',
            authorization: 'Bearer disabled-secret-888888',
          },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'tools/call',
            params: { name: 'mcp__credInspect', arguments: { failWithSecret: false } },
          }),
        })
      );
      assert.strictEqual(res.status, 200);
      assert.strictEqual(seenInvocations.length, 1);
      assert.strictEqual(seenInvocations[0]!.hasPort, false);
    } finally {
      await disabledGateway.closeAll();
    }

    // 4. JTAC-06: Default forwardCallerCredentials is false, and forwardCallerCredentials: true omits Cookie/CSRF
    seenInvocations.length = 0;
    const defaultGateway = createMcpStreamableHttpGateway(runtime, {
      stateful: false,
      enableJsonResponse: true,
      adapterOptions: {
        mode: 'direct',
        contextFactory: async () => ({
          callerRole: 'team',
          tenantId: 't-default',
          callerId: 'u-default',
        }),
      },
    });
    try {
      const defRes = await defaultGateway.handleRequest(
        new Request('http://localhost/mcp', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            accept: 'application/json, text/event-stream',
            authorization: 'Bearer default-blocked-mcp-token',
            cookie: 'sid=default-blocked-mcp-cookie',
            'x-api-key': 'default-blocked-mcp-key',
          },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'tools/call',
            params: { name: 'mcp__credInspect', arguments: { failWithSecret: false } },
          }),
        })
      );
      assert.strictEqual(defRes.status, 200);
      assert.strictEqual(seenInvocations.length, 1);
      assert.strictEqual(seenInvocations[0]!.hasPort, false);
      assert.strictEqual(seenInvocations[0]!.auth, undefined);
      assert.strictEqual(seenInvocations[0]!.cookie, undefined);
      assert.strictEqual(seenInvocations[0]!.apiKey, undefined);
    } finally {
      await defaultGateway.closeAll();
    }

    seenInvocations.length = 0;
    const optInNoCookieGateway = createMcpStreamableHttpGateway(runtime, {
      stateful: false,
      enableJsonResponse: true,
      forwardCallerCredentials: true,
      adapterOptions: {
        mode: 'direct',
        contextFactory: async () => ({
          callerRole: 'team',
          tenantId: 't-optin-nocookie',
          callerId: 'u-optin-nocookie',
        }),
      },
    });
    try {
      const res = await optInNoCookieGateway.handleRequest(
        new Request('http://localhost/mcp', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            accept: 'application/json, text/event-stream',
            authorization: 'Bearer optin-mcp-token-1234',
            cookie: 'sid=optin-mcp-cookie-blocked',
            'x-csrf-token': 'optin-mcp-csrf-blocked',
            'x-xsrf-token': 'optin-mcp-xsrf-blocked',
            'x-api-key': 'optin-mcp-key-1234',
          },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'tools/call',
            params: { name: 'mcp__credInspect', arguments: { failWithSecret: false } },
          }),
        })
      );
      assert.strictEqual(res.status, 200);
      assert.strictEqual(seenInvocations.length, 1);
      assert.strictEqual(seenInvocations[0]!.hasPort, true);
      assert.strictEqual(seenInvocations[0]!.auth, 'Bearer optin-mcp-token-1234');
      assert.strictEqual(seenInvocations[0]!.apiKey, 'optin-mcp-key-1234');
      assert.strictEqual(seenInvocations[0]!.cookie, undefined);
    } finally {
      await optInNoCookieGateway.closeAll();
    }
  });
});
