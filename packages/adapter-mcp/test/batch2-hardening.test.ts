import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import {
  z,
  pii,
  defineTool,
  createRegistry,
  createRuntime,
  InMemoryUndoLedger,
  PiiSessionVault,
  TAAC_ERROR_CODES,
  type Role,
} from '@j-tech-sa/taac';
import {
  createMcpAdapter,
  createMcpStreamableHttpGateway,
} from '../src/index.ts';

describe('Batch 2 — MCP Wire Surface Enterprise Hardening', () => {
  it('P1-WIRE-02 & P2-05: enforces RBAC on taac_inspect_tool while preserving auditor read-only inspection and runtime.systemSecret vault keying', async () => {
    const adminTool = defineTool({
      id: 'mcp.adminSecretOp',
      version: '1.0.0',
      summary: 'Admin-only operation',
      mutates: true,
      policy: { minRole: 'admin' },
      input: z.object({ key: z.string() }),
      output: z.object({ ok: z.boolean() }),
      execute: async () => ({ data: { ok: true }, undoPayload: {} }),
      undo: async () => {},
      goldenTests: [
        {
          name: 'gt-admin',
          input: { key: 'k' },
          mockPorts: () => ({ computeStateHash: async () => 'h' }),
          verifyUndo: false,
          expectOutput: (o) => o.ok === true,
        },
      ],
    });

    const auditorInspectableTool = defineTool({
      id: 'mcp.auditorMutating',
      version: '1.0.0',
      summary: 'Tool with auditor minRole',
      mutates: true,
      policy: { minRole: 'auditor' },
      input: z.object({ note: z.string() }),
      output: z.object({ saved: z.boolean() }),
      execute: async () => ({ data: { saved: true }, undoPayload: {} }),
      undo: async () => {},
      goldenTests: [
        {
          name: 'gt-aud',
          input: { note: 'n' },
          mockPorts: () => ({ computeStateHash: async () => 'h' }),
          verifyUndo: false,
          expectOutput: (o) => o.saved === true,
        },
      ],
    });

    const registry = await createRegistry([adminTool, auditorInspectableTool] as const);
    const runtime = createRuntime({
      registry,
      undoLedger: new InMemoryUndoLedger(),
      systemSecret: 'mcp-batch2-system-secret-key-32b!!',
    });

    let activeRole: Role = 'user';
    const adapter = createMcpAdapter(runtime, {
      mode: 'progressive',
      sessionId: 'short-session-id',
      contextFactory: () => ({
        tenantId: 't-1',
        callerId: 'c-1',
        callerRole: activeRole,
      }),
    });

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'mcp-b2-client', version: '1.0.0' }, { capabilities: {} });
    await adapter.connect(serverTransport);
    await client.connect(clientTransport);

    try {
      // 1. 'user' role attempting taac_inspect_tool on 'admin' tool -> 403 ERR_RBAC_DENIED
      const deniedRes = await client.callTool({
        name: 'taac_inspect_tool',
        arguments: { toolId: 'mcp.adminSecretOp' },
      });
      assert.equal(deniedRes.isError, true);
      const deniedErr = JSON.parse((deniedRes.content as any)[0].text);
      assert.equal(deniedErr.code, TAAC_ERROR_CODES.ERR_RBAC_DENIED);
      assert.equal(deniedErr.statusCode, 403);

      // 2. 'auditor' role inspecting minRole:'auditor' tool succeeds (read-only schema parity)
      activeRole = 'auditor';
      const audInspect = await client.callTool({
        name: 'taac_inspect_tool',
        arguments: { toolId: 'mcp.auditorMutating' },
      });
      assert.equal(audInspect.isError, false);
      const schema = JSON.parse((audInspect.content as any)[0].text);
      assert.equal(schema.function.name, 'mcp.auditorMutating');

      // 3. 'admin' role inspecting 'admin' tool succeeds
      activeRole = 'admin';
      const adminInspect = await client.callTool({
        name: 'taac_inspect_tool',
        arguments: { toolId: 'mcp.adminSecretOp' },
      });
      assert.equal(adminInspect.isError, false);
    } finally {
      await client.close();
      await adapter.close();
    }
  });

  it('P1-WIRE-03 & P1-WIRE-04: isolates step tool ports in MCP transactions and enforces autoDryRun: false default', async () => {
    const s1 = defineTool({
      id: 'mcp.portStep1',
      version: '1.0.0',
      summary: 'MCP step 1 with dedicated port',
      mutates: true,
      ports: {
        svc: { id: () => 's1-port' },
        computeStateHash: async () => 'h1',
      },
      policy: { minRole: 'team', requireDryRunBeforeExecute: true },
      input: z.object({ x: z.string() }),
      output: z.object({ portId: z.string() }),
      dryRun: async (inp, ctx) => ({
        canExecute: true,
        reversible: true,
        preconditionStateHash: `${(ctx.ports as any).svc.id()}:${inp.x}`,
      }),
      execute: async (_inp, ctx) => ({
        data: { portId: (ctx.ports as any).svc.id() },
        undoPayload: {},
      }),
      undo: async () => {},
      goldenTests: [
        {
          name: 'gt1',
          input: { x: 'a' },
          mockPorts: () => ({ svc: { id: () => 'm1' }, computeStateHash: async () => 'h1' }),
          verifyUndo: false,
          expectOutput: (o) => o.portId === 'm1',
        },
      ],
    });

    const s2 = defineTool({
      id: 'mcp.portStep2',
      version: '1.0.0',
      summary: 'MCP step 2 with dedicated port',
      mutates: true,
      ports: {
        svc: { id: () => 's2-port' },
        computeStateHash: async () => 'h2',
      },
      policy: { minRole: 'team', requireDryRunBeforeExecute: true },
      input: z.object({ x: z.string() }),
      output: z.object({ portId: z.string() }),
      dryRun: async (inp, ctx) => ({
        canExecute: true,
        reversible: true,
        preconditionStateHash: `${(ctx.ports as any).svc.id()}:${inp.x}`,
      }),
      execute: async (_inp, ctx) => ({
        data: { portId: (ctx.ports as any).svc.id() },
        undoPayload: {},
      }),
      undo: async () => {},
      goldenTests: [
        {
          name: 'gt2',
          input: { x: 'b' },
          mockPorts: () => ({ svc: { id: () => 'm2' }, computeStateHash: async () => 'h2' }),
          verifyUndo: false,
          expectOutput: (o) => o.portId === 'm2',
        },
      ],
    });

    const registry = await createRegistry([s1, s2] as const);
    const runtime = createRuntime({
      registry,
      undoLedger: new InMemoryUndoLedger(),
      ports: { svc: { id: () => 'runtime-port' } },
    });

    const adapter = createMcpAdapter(runtime, {
      mode: 'progressive',
      defaultCallerRole: 'team',
    });

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'mcp-port-client', version: '1.0.0' }, { capabilities: {} });
    await adapter.connect(serverTransport);
    await client.connect(clientTransport);

    try {
      // 1. Omitting autoDryRun fails closed with ERR_DRYRUN_TOKEN_INVALID
      const failNoAuto = await client.callTool({
        name: 'taac_transaction',
        arguments: {
          steps: [
            { toolId: 'mcp.portStep1', input: { x: '1' } },
            { toolId: 'mcp.portStep2', input: { x: '2' } },
          ],
        },
      });
      assert.equal(failNoAuto.isError, true);
      const failErr = JSON.parse((failNoAuto.content as any)[0].text);
      assert.equal(failErr.code, TAAC_ERROR_CODES.ERR_DRYRUN_TOKEN_INVALID);

      // 2. With autoDryRun: true, each step receives its own isolated stepTool.ports
      const okTx = await client.callTool({
        name: 'taac_transaction',
        arguments: {
          steps: [
            { toolId: 'mcp.portStep1', input: { x: '1' } },
            { toolId: 'mcp.portStep2', input: { x: '2' } },
          ],
          autoDryRun: true,
        },
      });
      assert.equal(okTx.isError, false);
      const txReceipt = JSON.parse((okTx.content as any)[0].text);
      assert.equal(txReceipt.receipts[0].data.portId, 's1-port');
      assert.equal(txReceipt.receipts[1].data.portId, 's2-port');
    } finally {
      await client.close();
      await adapter.close();
    }
  });

  it('P1-WIRE-05 & P1-WIRE-06: enforces per-request contextFactory(req), mcp-session-id owner binding (403), sessionTtlMs eviction, and 413 maxBodyBytes', async () => {
    const pingTool = defineTool({
      id: 'mcp.whoami',
      version: '1.0.0',
      summary: 'Return caller identity',
      mutates: false,
      policy: { minRole: 'user' },
      input: z.object({}),
      output: z.object({ tenantId: z.string(), callerId: z.string() }),
      execute: async (_inp, ctx) => ({
        data: { tenantId: ctx.tenantId, callerId: ctx.callerId },
      }),
      goldenTests: [
        { name: 'gt', input: {}, expectOutput: (o) => typeof o.tenantId === 'string' },
      ],
    });

    const registry = await createRegistry([pingTool] as const);
    const runtime = createRuntime({ registry, undoLedger: new InMemoryUndoLedger() });

    const gateway = createMcpStreamableHttpGateway(runtime, {
      stateful: true,
      enableJsonResponse: true,
      sessionTtlMs: 80,
      maxBodyBytes: 512,
      contextFactory: (req) => ({
        tenantId: req.headers.get('x-auth-tenant') ?? 'tenant-a',
        callerId: req.headers.get('x-auth-caller') ?? 'caller-1',
        callerRole: 'user',
      }),
    });

    try {
      // 1. Initialize stateful session for tenant-a:caller-1
      const initReq = new Request('http://localhost/mcp', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          'x-auth-tenant': 'tenant-a',
          'x-auth-caller': 'caller-1',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {
            protocolVersion: '2025-03-26',
            capabilities: {},
            clientInfo: { name: 'b2-http', version: '1.0.0' },
          },
        }),
      });
      const initRes = await gateway.handleRequest(initReq);
      assert.equal(initRes.status, 200);
      const sessionId = initRes.headers.get('mcp-session-id');
      assert.ok(sessionId);

      // 2. Cross-tenant hijacking attempt using same mcp-session-id -> 403
      const hijackReq = new Request('http://localhost/mcp', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          'mcp-session-id': sessionId!,
          'x-auth-tenant': 'tenant-b',
          'x-auth-caller': 'caller-1',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/list',
          params: {},
        }),
      });
      const hijackRes = await gateway.handleRequest(hijackReq);
      assert.equal(hijackRes.status, 403);

      // 3. Oversized payload (> 512 bytes) -> 413
      const oversizedReq = new Request('http://localhost/mcp', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          'mcp-session-id': sessionId!,
          'x-auth-tenant': 'tenant-a',
          'x-auth-caller': 'caller-1',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 3,
          method: 'tools/call',
          params: { name: 'mcp.whoami', arguments: { pad: 'X'.repeat(600) } },
        }),
      });
      const oversizedRes = await gateway.handleRequest(oversizedReq);
      assert.equal(oversizedRes.status, 413);

      // 4. Wait for sessionTtlMs (80 ms) to expire -> lazy eviction returns 404 Session not found
      await new Promise((r) => setTimeout(r, 110));
      const expiredReq = new Request('http://localhost/mcp', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          'mcp-session-id': sessionId!,
          'x-auth-tenant': 'tenant-a',
          'x-auth-caller': 'caller-1',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 4,
          method: 'tools/list',
          params: {},
        }),
      });
      const expiredRes = await gateway.handleRequest(expiredReq);
      assert.equal(expiredRes.status, 404);
      assert.equal(gateway.activeSessionCount, 0);
    } finally {
      await gateway.closeAll();
    }
  });

  it('Batch 7 (NEW-WIRE-01 & NEW-WIRE-03): enforces tool.ports.computeStateHash + requireComputeStateHash across MCP tools/transactions and scrubs tenant secret tokens on validation errors', async () => {
    let currentHash = 'mcp-hash-v1';

    const stateHashTool = defineTool({
      id: 'mcp.stateHashTool',
      version: '1.0.0',
      summary: 'MCP tool using per-tool computeStateHash',
      mutates: true,
      ports: {
        computeStateHash: async () => currentHash,
      },
      policy: { minRole: 'team', requireDryRunBeforeExecute: true },
      input: z.object({ id: z.string() }),
      output: z.object({ ok: z.boolean() }),
      dryRun: async (inp, ctx) => ({
        canExecute: true,
        reversible: true,
        preconditionStateHash: await ctx.computeStateHash!(inp),
      }),
      execute: async () => ({ data: { ok: true }, undoPayload: {} }),
      undo: async () => {},
      goldenTests: [
        {
          name: 'gt',
          input: { id: '1' },
          mockPorts: () => ({ computeStateHash: async () => 'gt-mcp-hash' }),
          verifyUndo: false,
          expectOutput: (o) => o.ok === true,
        },
      ],
    });

    const missingHashTool = defineTool({
      id: 'mcp.missingHashTool',
      version: '1.0.0',
      summary: 'MCP mutating tool missing computeStateHash',
      mutates: true,
      ports: {},
      policy: { minRole: 'team', requireDryRunBeforeExecute: true },
      input: z.object({ id: z.string() }),
      output: z.object({ ok: z.boolean() }),
      dryRun: async () => ({
        canExecute: true,
        reversible: true,
        preconditionStateHash: '',
      }),
      execute: async () => ({ data: { ok: true }, undoPayload: {} }),
      undo: async () => {},
      goldenTests: [
        {
          name: 'gt',
          input: { id: 'm1' },
          verifyUndo: false,
          expectOutput: (o) => o.ok === true,
        },
      ],
    });

    const registry = await createRegistry([stateHashTool, missingHashTool] as const);
    const runtime = createRuntime({
      registry,
      undoLedger: new InMemoryUndoLedger(),
      requireComputeStateHash: true,
    });
    const adapter = createMcpAdapter(runtime, {
      mode: 'progressive',
      defaultCallerRole: 'team',
      defaultTenantId: 't-mcp-wire01',
    });

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'mcp-wire01-client', version: '1.0.0' }, { capabilities: {} });
    await adapter.connect(serverTransport);
    await client.connect(clientTransport);

    try {
      const dryRes = await client.callTool({
        name: 'taac_dry_run',
        arguments: { toolId: 'mcp.stateHashTool', input: { id: '1' } },
      });
      assert.equal(dryRes.isError, false);
      const dryJson = JSON.parse((dryRes.content as any)[0].text);
      assert.equal(dryJson.preconditionStateHash, 'mcp-hash-v1');
      assert.ok(dryJson.dryRunApprovalToken);

      // Concurrent mutation triggers 409 ERR_DRYRUN_STATE_DRIFT on taac_execute
      currentHash = 'mcp-hash-v2';
      const driftRes = await client.callTool({
        name: 'taac_execute',
        arguments: {
          toolId: 'mcp.stateHashTool',
          input: { id: '1' },
          dryRunApprovalToken: dryJson.dryRunApprovalToken,
        },
      });
      assert.equal(driftRes.isError, true);
      const driftErr = JSON.parse((driftRes.content as any)[0].text);
      assert.equal(driftErr.code, TAAC_ERROR_CODES.ERR_DRYRUN_STATE_DRIFT);
      assert.equal(driftErr.statusCode, 409);

      // Stable stateHashTool transaction commits cleanly with autoDryRun: true
      const txRes = await client.callTool({
        name: 'taac_transaction',
        arguments: {
          steps: [{ toolId: 'mcp.stateHashTool', input: { id: 'tx-1' } }],
          autoDryRun: true,
        },
      });
      assert.equal(txRes.isError, false);
      const txJson = JSON.parse((txRes.content as any)[0].text);
      assert.equal(txJson.status, 'COMMITTED');

      // requireComputeStateHash: true rejects tool missing computeStateHash with 409
      const missingRes = await client.callTool({
        name: 'taac_dry_run',
        arguments: { toolId: 'mcp.missingHashTool', input: { id: 'm1' } },
      });
      assert.equal(missingRes.isError, true);
      const missingErr = JSON.parse((missingRes.content as any)[0].text);
      assert.equal(missingErr.code, TAAC_ERROR_CODES.ERR_DRYRUN_STATE_DRIFT);
      assert.equal(missingErr.statusCode, 409);
    } finally {
      await client.close();
      await adapter.close();
    }

    // NEW-WIRE-03: tenant-scoped secret scrubbing in formatMcpError & maybeElicitLaw4Confirmation
    const vault = new PiiSessionVault('mcp-wire03-secret-key-32-bytes!!');
    const rawSecret = 'sk-live-SUPER-SECRET-MCP-8888';
    const secretToken = vault.tokenize(rawSecret, 'secret', 'tenant-secret-mcp');

    const secretCheckTool = defineTool({
      id: 'mcp.secretCheck',
      version: '1.0.0',
      summary: 'Validates secret prefix with tenant scrubbing over MCP',
      mutates: true,
      policy: { minRole: 'team', requireDryRunBeforeExecute: false },
      input: z.object({
        apiKey: pii(
          z.string().superRefine((val, ctx) => {
            if (val.startsWith('sk-live-')) {
              ctx.addIssue({ code: 'custom', message: `Forbidden live key: ${val}` });
            }
          }),
          { category: 'secret', redaction: 'omit' }
        ),
      }),
      output: z.object({ accepted: z.boolean() }),
      execute: async () => ({ data: { accepted: true }, undoPayload: {} }),
      undo: async () => {},
      goldenTests: [
        {
          name: 'gt',
          input: { apiKey: 'sk-test-safe' },
          mockPorts: () => ({ computeStateHash: async () => 'gt-sec-mcp' }),
          verifyUndo: false,
          expectOutput: (o) => o.accepted === true,
        },
      ],
    });

    const secRegistry = await createRegistry([secretCheckTool] as const);
    const secRuntime = createRuntime({
      registry: secRegistry,
      undoLedger: new InMemoryUndoLedger(),
      piiVault: vault,
    });
    const secAdapter = createMcpAdapter(secRuntime, {
      mode: 'progressive',
      piiVault: vault,
      contextFactory: () => ({
        tenantId: 'tenant-secret-mcp',
        callerId: 'c-sec',
        callerRole: 'team',
        recipient: 'mcp',
      }),
    });

    const [secClientTransport, secServerTransport] = InMemoryTransport.createLinkedPair();
    const secClient = new Client({ name: 'mcp-wire03-client', version: '1.0.0' }, { capabilities: {} });
    await secAdapter.connect(secServerTransport);
    await secClient.connect(secClientTransport);

    try {
      const execErrRes = await secClient.callTool({
        name: 'taac_execute',
        arguments: { toolId: 'mcp.secretCheck', input: { apiKey: secretToken } },
      });
      assert.equal(execErrRes.isError, true);
      const execErrSerialized = JSON.stringify(execErrRes);
      assert.equal(execErrSerialized.includes(rawSecret), false, 'MCP execute error leaked raw tenant secret');
      assert.equal(JSON.parse((execErrRes.content as any)[0].text).code, TAAC_ERROR_CODES.ERR_INPUT_VALIDATION_FAILED);

      const txErrRes = await secClient.callTool({
        name: 'taac_transaction',
        arguments: {
          steps: [{ toolId: 'mcp.secretCheck', input: { apiKey: secretToken } }],
          autoDryRun: true,
        },
      });
      assert.equal(txErrRes.isError, true);
      const txErrSerialized = JSON.stringify(txErrRes);
      assert.equal(txErrSerialized.includes(rawSecret), false, 'MCP transaction error leaked raw tenant secret');
      assert.equal(JSON.parse((txErrRes.content as any)[0].text).code, TAAC_ERROR_CODES.ERR_INPUT_VALIDATION_FAILED);
    } finally {
      await secClient.close();
      await secAdapter.close();
    }
  });
});
