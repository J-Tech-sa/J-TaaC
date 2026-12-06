import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { ProgressNotificationSchema, ElicitRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import {
  z,
  defineTool,
  pii,
  InMemoryUndoLedger,
  createRegistry,
  createRuntime,
  estimateTokenCount,
  type ToolDefinition,
} from '@j-tech-sa/taac';
import {
  createMcpAdapter,
  mountMcpStreamableHttp,
  TAAC_CATALOG_RESOURCE_URI,
  TAAC_POLICIES_RESOURCE_URI,
} from '../src/index.ts';

describe('@j-tech-sa/taac-mcp v0.3.0 Suite (Annotations, Resources, Streamable HTTP, Transactions, Progress & Elicitation)', () => {
  it('exposes accurate ToolAnnotations and RBAC-filtered taac:// Resources across progressive and direct modes', async () => {
    const readTool = defineTool({
      id: 'ledger.readBalance',
      version: '1.0.0',
      summary: 'Read account balance',
      summaryAr: 'قراءة رصيد الحساب',
      mutates: false,
      policy: { minRole: 'auditor' },
      input: z.object({ accountId: z.string() }),
      output: z.object({ halalas: z.number() }),
      execute: async () => ({ data: { halalas: 5000 } }),
      goldenTests: [
        {
          name: 'boot-read',
          mockPorts: () => ({}),
          input: { accountId: 'acc-1' },
          expectOutput: (o) => o.halalas === 5000,
        },
      ],
    });

    const revTool = defineTool({
      id: 'ledger.creditWallet',
      version: '1.0.0',
      summary: 'Credit customer wallet',
      mutates: true,
      policy: { minRole: 'team', requireDryRunBeforeExecute: false },
      input: z.object({ accountId: z.string(), halalas: z.number().int().positive() }),
      output: z.object({ ok: z.boolean() }),
      execute: async () => ({ data: { ok: true }, undoPayload: {} }),
      undo: async () => {},
      goldenTests: [
        {
          name: 'boot-credit',
          mockPorts: () => ({}),
          input: { accountId: 'acc-1', halalas: 100 },
          expectOutput: (o) => o.ok === true,
        },
      ],
    });

    const irrevAdminTool = defineTool({
      id: 'vault.shredRootKey',
      version: '1.0.0',
      summary: 'Permanently shred archived key',
      mutates: true,
      policy: {
        minRole: 'admin',
        requireDryRunBeforeExecute: false,
        irreversibleReason: 'Hardware key destruction cannot be undone',
      },
      input: z.object({ keyId: z.string() }),
      output: z.object({ shredded: z.boolean() }),
      execute: async () => ({ data: { shredded: true } }),
      goldenTests: [
        {
          name: 'boot-shred',
          mockPorts: () => ({}),
          input: { keyId: 'k1' },
          expectOutput: (o) => o.shredded === true,
        },
      ],
    });

    const registry = await createRegistry([readTool, revTool, irrevAdminTool] as const);
    const runtime = createRuntime({ registry, undoLedger: new InMemoryUndoLedger() });

    // Direct mode ToolAnnotations check + Auditor RBAC resource visibility check
    const adapter = createMcpAdapter(runtime, {
      mode: 'both',
      defaultCallerRole: 'team',
    });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'mcp-v03-test', version: '1.0.0' }, { capabilities: {} });

    await adapter.connect(serverTransport);
    await client.connect(clientTransport);

    try {
      const listed = await client.listTools();
      const readMcp = listed.tools.find((t) => t.name === 'ledger_readBalance' || t.name === 'ledger.readBalance');
      const revMcp = listed.tools.find((t) => t.name === 'ledger_creditWallet' || t.name === 'ledger.creditWallet');
      const irrevMcp = listed.tools.find((t) => t.name === 'vault_shredRootKey' || t.name === 'vault.shredRootKey');

      assert.ok(readMcp?.annotations);
      assert.strictEqual(readMcp.annotations.readOnlyHint, true);
      assert.strictEqual(readMcp.annotations.destructiveHint, false);
      assert.strictEqual(readMcp.annotations.openWorldHint, false);

      assert.ok(revMcp?.annotations);
      assert.strictEqual(revMcp.annotations.readOnlyHint, false);
      assert.strictEqual(revMcp.annotations.destructiveHint, false);

      assert.ok(irrevMcp?.annotations);
      assert.strictEqual(irrevMcp.annotations.readOnlyHint, false);
      assert.strictEqual(irrevMcp.annotations.destructiveHint, true);

      // Resources check (`team` caller sees readBalance + creditWallet, NOT admin vault.shredRootKey)
      const resList = await client.listResources();
      const uris = resList.resources.map((r) => r.uri);
      assert.ok(uris.includes(TAAC_CATALOG_RESOURCE_URI));
      assert.ok(uris.includes(TAAC_POLICIES_RESOURCE_URI));
      assert.ok(uris.includes('taac://tools/ledger.readBalance'));
      assert.ok(uris.includes('taac://tools/ledger.creditWallet'));
      assert.strictEqual(uris.includes('taac://tools/vault.shredRootKey'), false);

      const templates = await client.listResourceTemplates();
      assert.strictEqual(templates.resourceTemplates[0]?.uriTemplate, 'taac://tools/{toolId}');

      const catRes = await client.readResource({ uri: TAAC_CATALOG_RESOURCE_URI });
      assert.ok((catRes.contents[0] as any).text.includes('ledger.readBalance'));

      const polRes = await client.readResource({ uri: TAAC_POLICIES_RESOURCE_URI });
      const parsedPol = JSON.parse((polRes.contents[0] as any).text);
      assert.strictEqual(parsedPol.callerRole, 'team');
      assert.strictEqual(parsedPol.auditorReadOnly, true);

      // Attempting to read admin-only tool resource as 'team' fails closed
      await assert.rejects(() => client.readResource({ uri: 'taac://tools/vault.shredRootKey' }));
    } finally {
      await client.close();
      await adapter.close();
    }
  });

  it('executes multi-step taac_execute transactions, taac_undo groupUndoToken, progress notifications, and confirmation elicitation', async () => {
    const orderLog: string[] = [];
    const progressSeen: any[] = [];

    const step1 = defineTool({
      id: 'tx.stepOne',
      version: '1.0.0',
      summary: 'First reversible MCP step',
      mutates: true,
      policy: { minRole: 'team', requireDryRunBeforeExecute: true },
      input: z.object({
        ref: z.string(),
        nationalId: pii(z.string(), { category: 'national_id' }),
      }),
      output: z.object({ ref: z.string() }),
      dryRun: async (input, ctx) => ({
        canExecute: true,
        preconditionStateHash: await ctx.computeStateHash(input),
        reversible: true,
      }),
      execute: async (input, ctx) => {
        await ctx.reportProgress?.({
          step: 'stepOne',
          current: 1,
          total: 2,
          percent: 50,
          message: `Processing ${input.nationalId}`,
        });
        orderLog.push(`exec:1:${input.ref}`);
        return { data: { ref: input.ref }, undoPayload: { ref: input.ref } };
      },
      undo: async (p: { ref: string }) => {
        orderLog.push(`undo:1:${p.ref}`);
      },
      goldenTests: [
        {
          name: 'boot-1',
          mockPorts: () => ({}),
          input: { ref: 'r1', nationalId: '1011223344' },
          expectOutput: (o) => o.ref === 'r1',
        },
      ],
    });

    const step2StepUp = defineTool({
      id: 'tx.stepTwoStepUp',
      version: '1.0.0',
      summary: 'Second step requiring supervisor step-up',
      mutates: true,
      policy: {
        minRole: 'team',
        requireDryRunBeforeExecute: true,
        requiresStepUp: true,
        stepUpReason: 'High-value transfer requires supervisor confirmation',
      },
      input: z.object({ ref: z.string() }),
      output: z.object({ approved: z.boolean() }),
      dryRun: async (input, ctx) => ({
        canExecute: true,
        preconditionStateHash: await ctx.computeStateHash(input),
        reversible: true,
      }),
      execute: async (input) => {
        orderLog.push(`exec:2:${input.ref}`);
        return { data: { approved: true }, undoPayload: { ref: input.ref } };
      },
      undo: async (p: { ref: string }) => {
        orderLog.push(`undo:2:${p.ref}`);
      },
      goldenTests: [
        {
          name: 'boot-2',
          mockPorts: () => ({}),
          input: { ref: 'r1' },
          expectOutput: (o) => o.approved === true,
        },
      ],
    });

    const registry = await createRegistry([step1, step2StepUp] as const);
    orderLog.length = 0;

    const runtime = createRuntime({
      registry,
      undoLedger: new InMemoryUndoLedger(),
      systemSecret: 'mcp-tx-secret-32-bytes-key-00001',
    });

    let allowElicitation = false;
    const adapter = createMcpAdapter(runtime, {
      mode: 'progressive',
      defaultCallerRole: 'team',
    });

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client(
      { name: 'mcp-elicit-client', version: '1.0.0' },
      { capabilities: { elicitation: { form: {} } } }
    );

    client.setNotificationHandler(ProgressNotificationSchema, (notif) => {
      progressSeen.push(notif.params);
    });

    client.setRequestHandler(ElicitRequestSchema, async () => {
      if (!allowElicitation) {
        return { action: 'decline' as const };
      }
      return {
        action: 'accept' as const,
        content: { confirmed: true },
      };
    });

    await adapter.connect(serverTransport);
    await client.connect(clientTransport);

    try {
      // 1. Declined supervisor elicitation fails closed before mutating state
      const declined = await client.callTool({
        name: 'taac_execute',
        arguments: {
          toolId: 'tx.stepTwoStepUp',
          input: { ref: 'DEC-1' },
        },
      });
      assert.strictEqual(declined.isError, true);
      assert.strictEqual(orderLog.length, 0);

      // 2. Accepted supervisor elicitation + multi-step transaction + progress notifications
      allowElicitation = true;
      const txCall = await client.request(
        {
          method: 'tools/call',
          params: {
            name: 'taac_execute',
            _meta: { progressToken: 'prog-mcp-01' },
            arguments: {
              steps: [
                { toolId: 'tx.stepOne', input: { ref: 'TX-99', nationalId: '1066554433' } },
                { toolId: 'tx.stepTwoStepUp', input: { ref: 'TX-99' } },
              ],
              autoDryRun: true,
            },
          },
        },
        z.any() as any
      );

      assert.strictEqual((txCall as any).isError, false);
      const txPayload = JSON.parse((txCall as any).content[0].text);
      assert.strictEqual(txPayload.status, 'COMMITTED');
      assert.ok(txPayload.groupUndoToken.startsWith('grp_undo_'));
      assert.deepStrictEqual(orderLog, ['exec:1:TX-99', 'exec:2:TX-99']);

      // Progress notification received with 0.0 B raw PII
      assert.ok(progressSeen.length >= 1);
      assert.strictEqual(JSON.stringify(progressSeen).includes('1066554433'), false);

      // 3. taac_undo with groupUndoToken reverses strictly in LIFO order (step 2 -> step 1)
      const undoCall = await client.callTool({
        name: 'taac_undo',
        arguments: { undoToken: txPayload.groupUndoToken },
      });
      assert.strictEqual(undoCall.isError, false);
      assert.deepStrictEqual(orderLog, [
        'exec:1:TX-99',
        'exec:2:TX-99',
        'undo:2:TX-99',
        'undo:1:TX-99',
      ]);
    } finally {
      await client.close();
      await adapter.close();
    }
  });

  it('mounts Streamable HTTP on Hono and filters 520 tools via taac_list_tools query in < 250 tokens', async () => {
    const tools: ToolDefinition[] = [];
    for (let i = 0; i < 519; i++) {
      tools.push({
        id: `fleet.sensor_${i}`,
        version: '1.0.0',
        summary: 'Read vehicle telemetry',
        summaryAr: 'قراءة بيانات المركبة',
        tags: ['fleet'],
        mutates: false,
        policy: { minRole: 'user' },
        input: z.object({ id: z.string() }),
        output: z.object({ ok: z.boolean() }),
        execute: async () => ({ data: { ok: true } }),
        goldenTests: [
          {
            name: 'boot',
            mockPorts: () => ({}),
            input: { id: '1' },
            expectOutput: (o: any) => o.ok === true,
          },
        ],
      });
    }
    tools.push({
      id: 'zatca.creditNote',
      version: '1.0.0',
      summary: 'Issue ZATCA credit note',
      summaryAr: 'إصدار إشعار دائن ضريبي',
      tags: ['zatca', 'credit', 'إشعار', 'ضريبة'],
      mutates: true,
      policy: { minRole: 'team' },
      input: z.object({ invoiceId: z.string() }),
      output: z.object({ issued: z.boolean() }),
      execute: async () => ({ data: { issued: true } }),
      goldenTests: [
        {
          name: 'boot-cn',
          mockPorts: () => ({}),
          input: { invoiceId: 'inv-1' },
          expectOutput: (o: any) => o.issued === true,
        },
      ],
    });

    const registry = await createRegistry({ tools });
    const runtime = createRuntime({ registry });

    const routeHandlers = new Map<string, (c: { req: { raw: Request } }) => Promise<Response> | Response>();
    const honoLikeApp = {
      all(path: string, handler: (c: { req: { raw: Request } }) => Promise<Response> | Response) {
        routeHandlers.set(path, handler);
      },
      async request(url: string, init?: RequestInit): Promise<Response> {
        const req = new Request(url, init);
        const handler = routeHandlers.get(new URL(req.url).pathname);
        if (!handler) return new Response('Not Found', { status: 404 });
        return await handler({ req: { raw: req } });
      },
    };
    const gateway = mountMcpStreamableHttp(honoLikeApp, runtime, {
      path: '/mcp',
      stateful: false,
      enableJsonResponse: true,
      adapterOptions: {
        mode: 'progressive',
        defaultCallerRole: 'team',
      },
    });

    try {
      const rpcRes = await honoLikeApp.request('http://localhost/mcp', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: {
            name: 'taac_list_tools',
            arguments: {
              query: 'إشعار دائن ضريبي',
              maxTokens: 240,
            },
          },
        }),
      });

      const rawRpcText = await rpcRes.text();
      assert.strictEqual(rpcRes.status, 200, `Unexpected HTTP ${rpcRes.status}: ${rawRpcText}`);
      const rpcBody = JSON.parse(rawRpcText) as any;
      const catalogText: string = rpcBody.result.content[0].text;
      assert.ok(catalogText.includes('zatca.creditNote'));
      assert.ok(estimateTokenCount(catalogText) < 250);
    } finally {
      await gateway.closeAll();
    }

    // Also verify stateful Streamable HTTP session lifecycle (initialize -> mcp-session-id -> tools/call -> DELETE)
    const statefulGateway = mountMcpStreamableHttp(honoLikeApp, runtime, {
      path: '/mcp-stateful',
      stateful: true,
      enableJsonResponse: true,
      adapterOptions: { mode: 'progressive', defaultCallerRole: 'team' },
    });
    try {
      const initRes = await honoLikeApp.request('http://localhost/mcp-stateful', {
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
            clientInfo: { name: 'stateful-http-test', version: '1.0.0' },
          },
        }),
      });
      assert.strictEqual(initRes.status, 200);
      const sessionId = initRes.headers.get('mcp-session-id');
      assert.ok(sessionId && sessionId.length > 0);
      assert.strictEqual(statefulGateway.activeSessionCount, 1);

      // Unknown session fails closed with 404
      const badSess = await honoLikeApp.request('http://localhost/mcp-stateful', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          'mcp-session-id': 'nonexistent-session',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }),
      });
      assert.strictEqual(badSess.status, 404);

      // Valid session call succeeds
      const listRes = await honoLikeApp.request('http://localhost/mcp-stateful', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          'mcp-session-id': sessionId,
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/list', params: {} }),
      });
      assert.strictEqual(listRes.status, 200);

      // DELETE session cleans up activeSessionCount
      const delRes = await honoLikeApp.request('http://localhost/mcp-stateful', {
        method: 'DELETE',
        headers: { 'mcp-session-id': sessionId },
      });
      assert.strictEqual(delRes.status, 200);
      assert.strictEqual(statefulGateway.activeSessionCount, 0);
    } finally {
      await statefulGateway.closeAll();
    }
  });

  it('supports taac_transaction / taac_transaction_execute aliases, dynamic requiresStepUp(input) predicates, accurate taac://policies reversible flags, and bounded maxSessions eviction', async () => {
    const stepLog: string[] = [];
    const elicitedChallenges: string[] = [];

    const conditionalStepUpTool = defineTool({
      id: 'treasury.transfer',
      version: '1.0.0',
      summary: 'Transfer corporate funds',
      mutates: true,
      policy: {
        minRole: 'team',
        stepUpReason: 'Transfers above 10,000 SAR require supervisor confirmation',
        requiresStepUp: (input: { sarAmount: number }) => input.sarAmount > 10_000,
      },
      input: z.object({ sarAmount: z.number().positive() }),
      output: z.object({ transferred: z.number() }),
      execute: async (input) => {
        stepLog.push(`transfer:${input.sarAmount}`);
        return { data: { transferred: input.sarAmount }, undoPayload: { sarAmount: input.sarAmount } };
      },
      undo: async (p: { sarAmount: number }) => {
        stepLog.push(`undo:${p.sarAmount}`);
      },
      goldenTests: [
        {
          name: 'boot',
          mockPorts: () => ({}),
          input: { sarAmount: 100 },
          expectOutput: (o) => o.transferred === 100,
        },
      ],
    });

    // Mutating tool without undo and without irreversibleReason (must show reversible: false in taac://policies)
    const nonUndoableTool: ToolDefinition = {
      id: 'audit.appendLog',
      version: '1.0.0',
      summary: 'Append audit marker',
      mutates: true,
      policy: { minRole: 'team' },
      input: z.object({ tag: z.string() }),
      output: z.object({ appended: z.boolean() }),
      execute: async () => ({ data: { appended: true } }),
      goldenTests: [
        {
          name: 'boot',
          mockPorts: () => ({}),
          input: { tag: 'init' },
          expectOutput: (o: any) => o.appended === true,
        },
      ],
    };

    const registry = await createRegistry([conditionalStepUpTool, nonUndoableTool]);
    stepLog.length = 0;
    const runtime = createRuntime({
      registry,
      undoLedger: new InMemoryUndoLedger(),
      systemSecret: 'mcp-edge-secret-32-bytes-key-001',
    });

    let approveSupervisor = true;
    const routeHandlers = new Map<string, (c: { req: { raw: Request } }) => Promise<Response> | Response>();
    const app = {
      all(path: string, handler: (c: { req: { raw: Request } }) => Promise<Response> | Response) {
        routeHandlers.set(path, handler);
      },
      async request(url: string, init?: RequestInit): Promise<Response> {
        const req = new Request(url, init);
        const handler = routeHandlers.get(new URL(req.url).pathname);
        if (!handler) return new Response('Not Found', { status: 404 });
        return await handler({ req: { raw: req } });
      },
    };

    const gw = mountMcpStreamableHttp(app, runtime, {
      path: '/mcp-edge',
      stateful: true,
      maxSessions: 2,
      enableJsonResponse: true,
      adapterOptions: {
        mode: 'progressive',
        defaultCallerRole: 'team',
        onElicitConfirmation: async (challenge) => {
          elicitedChallenges.push(`${challenge.kind}:${challenge.toolId}:${challenge.stepUpReason ?? ''}`);
          return approveSupervisor;
        },
      },
    });

    const rpc = async (body: Record<string, unknown>, sid?: string) => {
      const headers: Record<string, string> = {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      };
      if (sid) headers['mcp-session-id'] = sid;
      return app.request('http://localhost/mcp-edge', {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
      });
    };

    try {
      const s1Res = await rpc({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'c1', version: '1.0' } },
      });
      const sid1 = s1Res.headers.get('mcp-session-id')!;
      assert.ok(sid1);

      // 1. Below threshold (500 SAR <= 10,000) -> 0 supervisor elicitation prompts!
      const lowTransfer = await rpc(
        {
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: {
            name: 'taac_transaction',
            arguments: {
              steps: [{ toolId: 'treasury.transfer', input: { sarAmount: 500 } }],
              autoDryRun: true,
            },
          },
        },
        sid1
      );
      const lowJson = (await lowTransfer.json()) as any;
      assert.strictEqual(lowJson.result.isError, false);
      assert.strictEqual(elicitedChallenges.length, 0);
      const lowTx = JSON.parse(lowJson.result.content[0].text);
      assert.ok(lowTx.groupUndoToken.startsWith('grp_undo_'));

      // Undo via taac_undo passing { groupUndoToken }
      const undoLow = await rpc(
        {
          jsonrpc: '2.0',
          id: 3,
          method: 'tools/call',
          params: { name: 'taac_undo', arguments: { groupUndoToken: lowTx.groupUndoToken } },
        },
        sid1
      );
      assert.strictEqual(((await undoLow.json()) as any).result.isError, false);
      assert.deepStrictEqual(stepLog, ['transfer:500', 'undo:500']);

      // 2. Above threshold (25,000 SAR > 10,000) via taac_transaction_execute -> triggers supervisor elicitation!
      approveSupervisor = true;
      const highTransfer = await rpc(
        {
          jsonrpc: '2.0',
          id: 4,
          method: 'tools/call',
          params: {
            name: 'taac_transaction_execute',
            arguments: {
              steps: [{ toolId: 'treasury.transfer', input: { sarAmount: 25_000 } }],
              autoDryRun: true,
            },
          },
        },
        sid1
      );
      const highJson = (await highTransfer.json()) as any;
      assert.strictEqual(highJson.result.isError, false);
      assert.strictEqual(elicitedChallenges.length, 1);
      assert.ok(elicitedChallenges[0]!.includes('10,000 SAR'));

      // 3. Verify taac://policies reports reversible: false for audit.appendLog and taac://catalog/zone-a works
      const polRes = await rpc(
        {
          jsonrpc: '2.0',
          id: 5,
          method: 'resources/read',
          params: { uri: 'taac://policies' },
        },
        sid1
      );
      const polBody = JSON.parse(((await polRes.json()) as any).result.contents[0].text);
      const appendPolicy = polBody.tools.find((t: any) => t.id === 'audit.appendLog');
      assert.strictEqual(appendPolicy.reversible, false);

      const zoneARes = await rpc(
        {
          jsonrpc: '2.0',
          id: 6,
          method: 'resources/read',
          params: { uri: 'taac://catalog/zone-a' },
        },
        sid1
      );
      const zoneAText = ((await zoneARes.json()) as any).result.contents[0].text as string;
      assert.ok(zoneAText.includes('treasury.transfer'));

      // 4. Bounded maxSessions: 2 evicts oldest session (sid1) when sid2 & sid3 initialize
      const s2Res = await rpc({
        jsonrpc: '2.0',
        id: 7,
        method: 'initialize',
        params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'c2', version: '1.0' } },
      });
      const sid2 = s2Res.headers.get('mcp-session-id')!;
      assert.strictEqual(gw.activeSessionCount, 2);

      const s3Res = await rpc({
        jsonrpc: '2.0',
        id: 8,
        method: 'initialize',
        params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'c3', version: '1.0' } },
      });
      const sid3 = s3Res.headers.get('mcp-session-id')!;
      assert.ok(sid2 && sid3);
      assert.strictEqual(gw.activeSessionCount, 2);

      // Evicted sid1 now returns 404 while sid3 succeeds
      const evictedCall = await rpc({ jsonrpc: '2.0', id: 9, method: 'tools/list', params: {} }, sid1);
      assert.strictEqual(evictedCall.status, 404);
      const activeCall = await rpc({ jsonrpc: '2.0', id: 10, method: 'tools/list', params: {} }, sid3);
      assert.strictEqual(activeCall.status, 200);
    } finally {
      await gw.closeAll();
    }
  });

  it('elicits independent confirmation for every privileged/irreversible step in a multi-step transaction and closes stateless SSE adapters on stream end or req.signal abort', async () => {
    const executed: string[] = [];
    const challenges: string[] = [];

    const wireOne = defineTool({
      id: 'pay.wireOne',
      version: '1.0.0',
      summary: 'First privileged wire step',
      mutates: true,
      policy: {
        minRole: 'admin',
        requiresStepUp: true,
        stepUpReason: 'Confirm wire transfer #1',
      },
      input: z.object({ ref: z.string() }),
      output: z.object({ ok: z.boolean() }),
      execute: async (input) => {
        executed.push(`exec:wireOne:${input.ref}`);
        return { data: { ok: true }, undoPayload: { ref: input.ref } };
      },
      undo: async (p: { ref: string }) => {
        executed.push(`undo:wireOne:${p.ref}`);
      },
      goldenTests: [
        {
          name: 'boot-w1',
          mockPorts: () => ({}),
          input: { ref: 'w1' },
          expectOutput: (o) => o.ok === true,
        },
      ],
    });

    const wireTwo = defineTool({
      id: 'pay.wireTwo',
      version: '1.0.0',
      summary: 'Second privileged wire step',
      mutates: true,
      policy: {
        minRole: 'admin',
        requiresStepUp: true,
        stepUpReason: 'Confirm wire transfer #2',
      },
      input: z.object({ ref: z.string() }),
      output: z.object({ ok: z.boolean() }),
      execute: async (input) => {
        executed.push(`exec:wireTwo:${input.ref}`);
        return { data: { ok: true }, undoPayload: { ref: input.ref } };
      },
      undo: async (p: { ref: string }) => {
        executed.push(`undo:wireTwo:${p.ref}`);
      },
      goldenTests: [
        {
          name: 'boot-w2',
          mockPorts: () => ({}),
          input: { ref: 'w2' },
          expectOutput: (o) => o.ok === true,
        },
      ],
    });

    const burnOne = defineTool({
      id: 'vault.burnOne',
      version: '1.0.0',
      summary: 'First irreversible key shred',
      mutates: true,
      policy: {
        minRole: 'admin',
        irreversibleReason: 'Permanent shred #1',
      },
      input: z.object({ keyId: z.string() }),
      output: z.object({ burned: z.boolean() }),
      execute: async (input) => {
        executed.push(`exec:burnOne:${input.keyId}`);
        return { data: { burned: true } };
      },
      goldenTests: [
        {
          name: 'boot-b1',
          mockPorts: () => ({}),
          input: { keyId: 'k1' },
          expectOutput: (o) => o.burned === true,
        },
      ],
    });

    const burnTwo = defineTool({
      id: 'vault.burnTwo',
      version: '1.0.0',
      summary: 'Second irreversible key shred',
      mutates: true,
      policy: {
        minRole: 'admin',
        irreversibleReason: 'Permanent shred #2',
      },
      input: z.object({ keyId: z.string() }),
      output: z.object({ burned: z.boolean() }),
      execute: async (input) => {
        executed.push(`exec:burnTwo:${input.keyId}`);
        return { data: { burned: true } };
      },
      goldenTests: [
        {
          name: 'boot-b2',
          mockPorts: () => ({}),
          input: { keyId: 'k2' },
          expectOutput: (o) => o.burned === true,
        },
      ],
    });

    const registry = await createRegistry([wireOne, wireTwo, burnOne, burnTwo] as const);
    executed.length = 0;

    const runtime = createRuntime({
      registry,
      undoLedger: new InMemoryUndoLedger(),
      systemSecret: 'mcp-multi-elicit-secret-32b-0001',
    });

    let allowSecondStep = false;
    const adapter = createMcpAdapter(runtime, {
      mode: 'progressive',
      defaultCallerRole: 'admin',
      onElicitConfirmation: async (challenge) => {
        challenges.push(`${challenge.kind}:${challenge.toolId}`);
        if (challenge.toolId.endsWith('Two')) {
          return allowSecondStep;
        }
        return true;
      },
    });

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'mcp-multi-elicit', version: '1.0.0' }, { capabilities: {} });
    await adapter.connect(serverTransport);
    await client.connect(clientTransport);

    try {
      // 1. Confirming step 1 MUST NOT skip step 2's step-up challenge; declining step 2 fails closed before executing step 1
      allowSecondStep = false;
      const deniedStepUp = await client.callTool({
        name: 'taac_transaction',
        arguments: {
          steps: [
            { toolId: 'pay.wireOne', input: { ref: 'TX-DENY' } },
            { toolId: 'pay.wireTwo', input: { ref: 'TX-DENY' } },
          ],
          autoDryRun: true,
        },
      });
      assert.strictEqual(deniedStepUp.isError, true);
      assert.deepStrictEqual(challenges, ['step_up:pay.wireOne', 'step_up:pay.wireTwo']);
      assert.deepStrictEqual(executed, []);

      // 2. Confirming step 1 MUST NOT skip step 2's irreversible challenge either
      challenges.length = 0;
      const deniedIrrev = await client.callTool({
        name: 'taac_transaction',
        arguments: {
          steps: [
            { toolId: 'vault.burnOne', input: { keyId: 'K-1' } },
            { toolId: 'vault.burnTwo', input: { keyId: 'K-2' } },
          ],
          allowIrreversibleSteps: true,
        },
      });
      assert.strictEqual(deniedIrrev.isError, true);
      assert.deepStrictEqual(challenges, ['irreversible:vault.burnOne', 'irreversible:vault.burnTwo']);
      assert.deepStrictEqual(executed, []);

      // 3. Approving both privileged steps commits cleanly after challenging BOTH steps
      challenges.length = 0;
      allowSecondStep = true;
      const committed = await client.callTool({
        name: 'taac_transaction',
        arguments: {
          steps: [
            { toolId: 'pay.wireOne', input: { ref: 'TX-OK' } },
            { toolId: 'pay.wireTwo', input: { ref: 'TX-OK' } },
          ],
          autoDryRun: true,
        },
      });
      assert.strictEqual(committed.isError, false);
      assert.deepStrictEqual(challenges, ['step_up:pay.wireOne', 'step_up:pay.wireTwo']);
      assert.deepStrictEqual(executed, ['exec:wireOne:TX-OK', 'exec:wireTwo:TX-OK']);
      const txBody = JSON.parse((committed.content[0] as any).text);
      const undoRes = await client.callTool({
        name: 'taac_undo',
        arguments: { groupUndoToken: txBody.groupUndoToken },
      });
      assert.strictEqual(undoRes.isError, false);
      assert.deepStrictEqual(executed, [
        'exec:wireOne:TX-OK',
        'exec:wireTwo:TX-OK',
        'undo:wireTwo:TX-OK',
        'undo:wireOne:TX-OK',
      ]);
    } finally {
      await client.close();
      await adapter.close();
    }

    // 4. Stateless Streamable HTTP SSE mode (enableJsonResponse: false):
    // verifies adapter closes automatically when SSE stream ends OR when req.signal aborts
    const routeHandlers = new Map<string, (c: { req: { raw: Request } }) => Promise<Response> | Response>();
    const sseApp = {
      all(path: string, handler: (c: { req: { raw: Request } }) => Promise<Response> | Response) {
        routeHandlers.set(path, handler);
      },
      async request(url: string, init?: RequestInit): Promise<Response> {
        const req = new Request(url, init);
        const handler = routeHandlers.get(new URL(req.url).pathname);
        if (!handler) return new Response('Not Found', { status: 404 });
        return await handler({ req: { raw: req } });
      },
    };

    const statelessSseGw = mountMcpStreamableHttp(sseApp, runtime, {
      path: '/mcp-sse',
      stateful: false,
      enableJsonResponse: false,
      adapterOptions: { mode: 'progressive', defaultCallerRole: 'admin' },
    });

    try {
      // (a) POST JSON-RPC over SSE stream closes adapter automatically when stream is consumed
      const postSse = await sseApp.request('http://localhost/mcp-sse', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
      });
      assert.strictEqual(postSse.status, 200);
      assert.ok(postSse.headers.get('content-type')?.includes('text/event-stream'));
      const sseText = await postSse.text();
      assert.ok(sseText.includes('taac_list_tools'));
      await new Promise((r) => setTimeout(r, 10));
      assert.strictEqual(statelessSseGw.activeSessionCount, 0);

      // (b) Standalone GET SSE notification stream stays active while open, and closes cleanly when req.signal aborts
      const abortCtrl = new AbortController();
      const getSse = await sseApp.request('http://localhost/mcp-sse', {
        method: 'GET',
        headers: { accept: 'text/event-stream' },
        signal: abortCtrl.signal,
      });
      assert.strictEqual(getSse.status, 200);
      assert.strictEqual(statelessSseGw.activeSessionCount, 1);
      abortCtrl.abort('Client disconnected SSE');
      await new Promise((r) => setTimeout(r, 15));
      assert.strictEqual(statelessSseGw.activeSessionCount, 0);
    } finally {
      await statelessSseGw.closeAll();
    }
  });

  it('detokenizes pii_ref handles & normalizes @standard-schema/spec inputs before requiresStepUp predicates, and aborts in-flight stateless SSE POST tools on client disconnect', async () => {
    const challenges: string[] = [];
    const executed: string[] = [];

    const readCitizen = defineTool({
      id: 'kyc.readId',
      version: '1.0.0',
      summary: 'Read citizen national ID handle',
      mutates: false,
      policy: { minRole: 'team' },
      input: z.object({ lookupKey: z.string() }),
      output: z.object({
        nationalId: pii(z.string(), { category: 'national_id' }),
      }),
      execute: async () => ({ data: { nationalId: '1088776655' } }),
      goldenTests: [
        {
          name: 'boot-kyc',
          mockPorts: () => ({}),
          input: { lookupKey: 'k1' },
          expectOutput: (o) => o.nationalId === '1088776655',
        },
      ],
    });

    const conditionalPiiTransfer = defineTool({
      id: 'pay.conditionalPiiWire',
      version: '1.0.0',
      summary: 'Conditional high-value transfer with PII nationalId and defaulted SAR amount',
      mutates: true,
      policy: {
        minRole: 'team',
        requiresStepUp: (input) => input.sarAmount >= 10_000,
        stepUpReason: 'Transfers >= 10,000 SAR require supervisor approval',
      },
      input: z.object({
        nationalId: pii(z.string().length(10), { category: 'national_id' }),
        sarAmount: z.number().default(25_000),
      }),
      output: z.object({ transferred: z.boolean() }),
      execute: async (input) => {
        executed.push(`piiWire:${input.nationalId}:${input.sarAmount}`);
        return { data: { transferred: true }, undoPayload: { nationalId: input.nationalId } };
      },
      undo: async () => {
        executed.push('undo:piiWire');
      },
      goldenTests: [
        {
          name: 'boot-pii-wire',
          mockPorts: () => ({}),
          input: { nationalId: '1088776655', sarAmount: 25_000 },
          expectOutput: (o) => o.transferred === true,
        },
      ],
    });

    const normalBookmark = defineTool({
      id: 'ops.tagBatch',
      version: '1.0.0',
      summary: 'Normal reversible batch tag step',
      mutates: true,
      policy: { minRole: 'team' },
      input: z.object({ tag: z.string() }),
      output: z.object({ tagged: z.boolean() }),
      execute: async (input) => {
        executed.push(`tag:${input.tag}`);
        return { data: { tagged: true }, undoPayload: { tag: input.tag } };
      },
      undo: async () => {
        executed.push('undo:tag');
      },
      goldenTests: [
        {
          name: 'boot-tag',
          mockPorts: () => ({}),
          input: { tag: 'T1' },
          expectOutput: (o) => o.tagged === true,
        },
      ],
    });

    const stdWireInput = {
      '~standard': {
        version: 1 as const,
        vendor: 'std-stepup-test',
        validate(raw: unknown) {
          if (!raw || typeof raw !== 'object' || typeof (raw as any).rawSar !== 'string') {
            return { issues: [{ message: 'rawSar string is required' }] };
          }
          const parsed = Number((raw as any).rawSar);
          if (!Number.isFinite(parsed) || parsed <= 0) {
            return { issues: [{ message: 'rawSar must be positive number string' }] };
          }
          return { value: { rawSar: (raw as any).rawSar, normalizedSar: parsed } };
        },
        jsonSchema: {
          input: () => ({
            type: 'object',
            properties: { rawSar: { type: 'string' } },
            required: ['rawSar'],
          }),
          output: () => ({
            type: 'object',
            properties: { rawSar: { type: 'string' }, normalizedSar: { type: 'number' } },
            required: ['rawSar', 'normalizedSar'],
          }),
        },
      },
    };

    const stdConditionalWire = defineTool({
      id: 'pay.stdWire',
      version: '1.0.0',
      summary: 'Standard Schema normalized step-up wire',
      mutates: true,
      policy: {
        minRole: 'team',
        requiresStepUp: (input) => input.normalizedSar >= 10_000,
      },
      input: stdWireInput,
      output: z.object({ ok: z.boolean() }),
      execute: async (input) => {
        executed.push(`stdWire:${input.normalizedSar}`);
        return { data: { ok: true }, undoPayload: {} };
      },
      undo: async () => {
        executed.push('undo:stdWire');
      },
      goldenTests: [
        {
          name: 'boot-std-wire',
          mockPorts: () => ({}),
          input: { rawSar: '15000', normalizedSar: 15000 } as any,
          expectOutput: (o) => o.ok === true,
        },
      ],
    });

    let toolStartedResolve: (() => void) | undefined;
    const toolStarted = new Promise<void>((resolve) => {
      toolStartedResolve = resolve;
    });
    let toolAbortedResolve: (() => void) | undefined;
    const toolAborted = new Promise<void>((resolve) => {
      toolAbortedResolve = resolve;
    });
    let toolSawAbort = false;

    const longStreamingTool = defineTool({
      id: 'ops.longStream',
      version: '1.0.0',
      summary: 'Long-running abortable SSE tool',
      mutates: false,
      policy: { minRole: 'team' },
      input: z.object({ jobId: z.string() }),
      output: z.object({ completed: z.boolean() }),
      execute: async (_input, ctx) => {
        await ctx.reportProgress?.({ completed: 1, total: 10, message: 'Streaming chunk 1' });
        toolStartedResolve?.();
        await new Promise<void>((resolve, reject) => {
          if (ctx.signal?.aborted) {
            toolSawAbort = true;
            toolAbortedResolve?.();
            reject(new Error('Aborted immediately'));
            return;
          }
          ctx.signal?.addEventListener(
            'abort',
            () => {
              toolSawAbort = true;
              toolAbortedResolve?.();
              reject(new Error('Aborted by client SSE disconnect'));
            },
            { once: true }
          );
        });
        return { data: { completed: true } };
      },
      goldenTests: [
        {
          name: 'boot-long',
          mockPorts: () => ({}),
          input: { jobId: 'j1' },
          // Fast-resolve in golden test where no external signal waits forever:
          // override via abort signal in golden test? Wait — goldenTests runs execute without signal!
          expectOutput: (o) => typeof o.completed === 'boolean',
        },
      ],
    });

    // Make ops.longStream finish fast when jobId === 'j1' (boot goldenTest) and block until signal abort when jobId === 'wait-abort'
    longStreamingTool.execute = async (input, ctx) => {
      await ctx.reportProgress?.({ completed: 1, total: 10, message: 'Streaming chunk 1' });
      if (input.jobId !== 'wait-abort') {
        return { data: { completed: true } };
      }
      toolStartedResolve?.();
      await new Promise<void>((_resolve, reject) => {
        if (ctx.signal?.aborted) {
          toolSawAbort = true;
          toolAbortedResolve?.();
          reject(new Error('Aborted immediately'));
          return;
        }
        ctx.signal?.addEventListener(
          'abort',
          () => {
            toolSawAbort = true;
            toolAbortedResolve?.();
            reject(new Error('Aborted by client SSE disconnect'));
          },
          { once: true }
        );
      });
      return { data: { completed: true } };
    };

    const registry = await createRegistry([
      readCitizen,
      conditionalPiiTransfer,
      normalBookmark,
      stdConditionalWire,
      longStreamingTool,
    ] as const);
    executed.length = 0;

    const runtime = createRuntime({
      registry,
      undoLedger: new InMemoryUndoLedger(),
      systemSecret: 'mcp-predicate-stepup-secret-32b!',
    });

    let allowStdWire = false;
    const adapter = createMcpAdapter(runtime, {
      mode: 'progressive',
      defaultCallerRole: 'team',
      onElicitConfirmation: async (c) => {
        challenges.push(`${c.kind}:${c.toolId}`);
        if (c.toolId === 'pay.stdWire') return allowStdWire;
        return true;
      },
    });

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'mcp-pred-client', version: '1.0.0' }, { capabilities: {} });
    await adapter.connect(serverTransport);
    await client.connect(clientTransport);

    try {
      // 1. Obtain pii_ref:<16hex> handle (length 24 !== 10)
      const kycRes = await client.callTool({
        name: 'taac_execute',
        arguments: { toolId: 'kyc.readId', input: { lookupKey: 'citizen-1' } },
      });
      assert.strictEqual(kycRes.isError, false);
      const piiHandle: string = JSON.parse((kycRes.content[0] as any).text).data.nationalId;
      assert.match(piiHandle, /^pii_ref:[0-9a-f]{16}$/);

      // 2. Malformed input fails schema validation BEFORE firing supervisor elicitation
      challenges.length = 0;
      const badInput = await client.callTool({
        name: 'taac_execute',
        arguments: { toolId: 'pay.conditionalPiiWire', input: { nationalId: 'short' } },
      });
      assert.strictEqual(badInput.isError, true);
      assert.deepStrictEqual(challenges, []);

      // 3. Passing pii_ref handle + omitted defaulted sarAmount (25,000) detokenizes & normalizes BEFORE requiresStepUp
      const okPiiWire = await client.callTool({
        name: 'taac_execute',
        arguments: { toolId: 'pay.conditionalPiiWire', input: { nationalId: piiHandle } },
      });
      assert.strictEqual(okPiiWire.isError, false);
      assert.deepStrictEqual(challenges, ['step_up:pay.conditionalPiiWire']);
      assert.deepStrictEqual(executed, ['piiWire:1088776655:25000']);

      // 4. 3-step heterogeneous transaction: [step1 step-up (approved), step2 normal reversible, step3 @standard-schema step-up (declined)] -> 0 steps executed
      challenges.length = 0;
      executed.length = 0;
      allowStdWire = false;
      const denied3Step = await client.callTool({
        name: 'taac_transaction',
        arguments: {
          steps: [
            { toolId: 'pay.conditionalPiiWire', input: { nationalId: piiHandle } },
            { toolId: 'ops.tagBatch', input: { tag: 'BATCH-7' } },
            { toolId: 'pay.stdWire', input: { rawSar: '18000' } },
          ],
        },
      });
      assert.strictEqual(denied3Step.isError, true);
      assert.deepStrictEqual(challenges, ['step_up:pay.conditionalPiiWire', 'step_up:pay.stdWire']);
      assert.deepStrictEqual(executed, []);

      // 5. Approving step 3 commits all 3 heterogeneous steps cleanly
      challenges.length = 0;
      allowStdWire = true;
      const approved3Step = await client.callTool({
        name: 'taac_transaction',
        arguments: {
          steps: [
            { toolId: 'pay.conditionalPiiWire', input: { nationalId: piiHandle } },
            { toolId: 'ops.tagBatch', input: { tag: 'BATCH-7' } },
            { toolId: 'pay.stdWire', input: { rawSar: '18000' } },
          ],
        },
      });
      assert.strictEqual(approved3Step.isError, false);
      assert.deepStrictEqual(challenges, ['step_up:pay.conditionalPiiWire', 'step_up:pay.stdWire']);
      assert.deepStrictEqual(executed, [
        'piiWire:1088776655:25000',
        'tag:BATCH-7',
        'stdWire:18000',
      ]);
    } finally {
      await client.close();
      await adapter.close();
    }

    // 6. Concurrent mid-stream client AbortController.abort() on stateless SSE POST (enableJsonResponse: false)
    const sseRoutes = new Map<string, (c: { req: { raw: Request } }) => Promise<Response> | Response>();
    const abortSseApp = {
      all(path: string, handler: (c: { req: { raw: Request } }) => Promise<Response> | Response) {
        sseRoutes.set(path, handler);
      },
      async request(url: string, init?: RequestInit): Promise<Response> {
        const req = new Request(url, init);
        const handler = sseRoutes.get(new URL(req.url).pathname);
        if (!handler) return new Response('Not Found', { status: 404 });
        return await handler({ req: { raw: req } });
      },
    };

    const abortGw = mountMcpStreamableHttp(abortSseApp, runtime, {
      path: '/mcp-abort',
      stateful: false,
      enableJsonResponse: false,
      adapterOptions: { mode: 'progressive', defaultCallerRole: 'team' },
    });

    try {
      const postAbortCtrl = new AbortController();
      const postRes = await abortSseApp.request('http://localhost/mcp-abort', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
        },
        signal: postAbortCtrl.signal,
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 77,
          method: 'tools/call',
          params: {
            name: 'taac_execute',
            _meta: { progressToken: 'abort-prog-77' },
            arguments: {
              toolId: 'ops.longStream',
              input: { jobId: 'wait-abort' },
            },
          },
        }),
      });
      assert.strictEqual(postRes.status, 200);
      assert.strictEqual(abortGw.activeSessionCount, 1);

      await toolStarted;
      const reader = postRes.body!.getReader();
      const firstChunk = await reader.read();
      assert.strictEqual(firstChunk.done, false);
      const chunkStr = new TextDecoder().decode(firstChunk.value);
      assert.ok(chunkStr.includes('Streaming chunk 1'));

      postAbortCtrl.abort('SSE client dropped mid-tool');
      await toolAborted;
      await new Promise((r) => setTimeout(r, 15));
      assert.strictEqual(toolSawAbort, true);
      assert.strictEqual(abortGw.activeSessionCount, 0);
      await reader.cancel().catch(() => {});
    } finally {
      await abortGw.closeAll();
    }
  });
});
