import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import {
  defineTool,
  createCanonicalStateHasher,
  createRegistry,
  createRuntime,
  InMemoryUndoLedger,
  pii,
  TaacError,
  TAAC_ERROR_CODES,
} from '@j-tech-sa/taac';
import { createMcpAdapter } from '../src/index.ts';

describe('J-TaaC v0.2.0 MCP Adapter Enhancements & Step-Up Spoof Guard', () => {
  it('propagates RuntimeOptions.ports and createCanonicalStateHasher across MCP meta-tools without tool.ports, and blocks untrusted stepUpConfirmed spoofing', async () => {
    let currentTag = 'v1.0.0';
    let authorizedStepUp = false;

    const mcpCutoverTool = defineTool({
      id: 'release.mcpCutover',
      version: '1.0.0',
      summary: 'MCP release cutover with step-up.',
      mutates: true,
      policy: {
        minRole: 'team',
        plane: 'plane-2',
        requireDryRunBeforeExecute: true,
        requiresStepUp: true,
        stepUpReason: 'MCP release cutover requires step-up',
      },
      input: z.object({
        nextTag: z.string(),
      }),
      output: z.object({
        appliedTag: z.string(),
      }),
      dryRun: async (input, ctx) => ({
        canExecute: true,
        preconditionStateHash: await ctx.computeStateHash(input),
        diff: { before: { tag: (ctx.ports as any).release.getTag() }, after: { tag: input.nextTag } },
        reversible: true,
      }),
      execute: async (input, ctx) => {
        const prev = (ctx.ports as any).release.getTag();
        (ctx.ports as any).release.setTag(input.nextTag);
        return {
          data: { appliedTag: input.nextTag },
          undoPayload: { previousTag: prev },
        };
      },
      undo: async (payload: any, ctx) => {
        (ctx.ports as any).release.setTag(payload.previousTag);
      },
      goldenTests: [
        {
          name: 'cuts over and rolls back over MCP',
          input: { nextTag: 'v2.0.0' },
          verifyUndo: true,
          mockPorts: () => {
            let t = 'v1.0.0';
            return {
              release: {
                getTag: () => t,
                setTag: (v: string) => {
                  t = v;
                },
              },
              computeStateHash: async () => t,
            };
          },
          expectOutput: (o) => o.appliedTag === 'v2.0.0',
        },
      ],
    });

    const registry = await createRegistry({ tools: [mcpCutoverTool] });
    const runtime = createRuntime({
      registry,
      undoLedger: new InMemoryUndoLedger(),
      ports: {
        release: {
          getTag: () => currentTag,
          setTag: (v: string) => {
            currentTag = v;
          },
        },
      },
      computeStateHash: createCanonicalStateHasher({
        snapshotState: () => ({ currentTag }),
      }),
    });

    const mcpServer = createMcpAdapter(runtime, {
      mode: 'both',
      contextFactory: async () => ({
        tenantId: 'tenant-mcp-01',
        callerId: 'mcp-admin-01',
        callerRole: 'admin',
        stepUpConfirmed: authorizedStepUp,
      }),
    });

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'test-mcp-v02', version: '0.2.0' });
    await mcpServer.connect(serverTransport);
    await client.connect(clientTransport);

    try {
      // 1. Dry-run succeeds via RuntimeOptions.ports + createCanonicalStateHasher
      const dryRes = await client.callTool({
        name: 'taac_dry_run',
        arguments: {
          toolId: 'release.mcpCutover',
          input: { nextTag: 'v2.0.0' },
        },
      });
      assert.ok(!dryRes.isError);
      const dryReceipt = JSON.parse((dryRes.content as any)[0].text);
      assert.equal(dryReceipt.requiresStepUp, true);
      assert.ok(dryReceipt.dryRunApprovalToken);

      // 2. Spoofing stepUpConfirmed: true in MCP arguments fails closed with ERR_RBAC_DENIED
      const spoofRes = await client.callTool({
        name: 'taac_execute',
        arguments: {
          toolId: 'release.mcpCutover',
          input: { nextTag: 'v2.0.0', stepUpConfirmed: true },
          dryRunApprovalToken: dryReceipt.dryRunApprovalToken,
        },
      });
      assert.equal(spoofRes.isError, true);
      const spoofErr = JSON.parse((spoofRes.content as any)[0].text);
      assert.equal(spoofErr.code, TAAC_ERROR_CODES.ERR_RBAC_DENIED);

      // 3. Concurrent state drift fails closed with 409 ERR_DRYRUN_STATE_DRIFT
      authorizedStepUp = true;
      currentTag = 'v1.5.0-drifted';
      const driftRes = await client.callTool({
        name: 'taac_execute',
        arguments: {
          toolId: 'release.mcpCutover',
          input: { nextTag: 'v2.0.0' },
          dryRunApprovalToken: dryReceipt.dryRunApprovalToken,
        },
      });
      assert.equal(driftRes.isError, true);
      const driftErr = JSON.parse((driftRes.content as any)[0].text);
      assert.equal(driftErr.code, TAAC_ERROR_CODES.ERR_DRYRUN_STATE_DRIFT);

      // 4. Fresh dry-run + authorized stepUpConfirmed succeeds, and taac_undo reverses via RuntimeOptions.ports
      const dryRes2 = await client.callTool({
        name: 'taac_dry_run',
        arguments: {
          toolId: 'release.mcpCutover',
          input: { nextTag: 'v2.0.0' },
        },
      });
      const dryReceipt2 = JSON.parse((dryRes2.content as any)[0].text);

      const execRes = await client.callTool({
        name: 'taac_execute',
        arguments: {
          toolId: 'release.mcpCutover',
          input: { nextTag: 'v2.0.0' },
          dryRunApprovalToken: dryReceipt2.dryRunApprovalToken,
        },
      });
      assert.ok(!execRes.isError);
      const execReceipt = JSON.parse((execRes.content as any)[0].text);
      assert.equal(execReceipt.data.appliedTag, 'v2.0.0');
      assert.equal(currentTag, 'v2.0.0');

      const undoRes = await client.callTool({
        name: 'taac_undo',
        arguments: { undoToken: execReceipt.undoToken },
      });
      assert.ok(!undoRes.isError);
      assert.equal(currentTag, 'v1.5.0-drifted');
    } finally {
      await client.close();
      await mcpServer.close();
    }
  });

  it('scrubs raw PII from MCP CallToolResult errors (0.0 B raw PII in tool error output)', async () => {
    const conflictTool = defineTool({
      id: 'citizen.mcpConflict',
      version: '1.0.0',
      summary: 'Throws conflict embedding raw PII.',
      mutates: false,
      policy: { minRole: 'user', plane: 'plane-3' },
      input: z.object({
        nationalId: pii(z.string(), { category: 'national_id' }),
        triggerError: z.boolean().default(true),
      }),
      output: z.object({ ok: z.boolean() }),
      execute: async (input) => {
        if (input.triggerError) {
          throw new TaacError(
            TAAC_ERROR_CODES.ERR_IDEMPOTENCY_CONFLICT,
            `Duplicate citizen nationalId '${input.nationalId}'`,
            409
          );
        }
        return { data: { ok: true } };
      },
      goldenTests: [
        {
          name: 'succeeds when triggerError is false',
          input: { nationalId: '1000000111', triggerError: false },
          expectOutput: (out) => out.ok === true,
        },
      ],
    });

    const registry = await createRegistry({ tools: [conflictTool] });
    const runtime = createRuntime({ registry, undoLedger: new InMemoryUndoLedger() });
    const mcpServer = createMcpAdapter(runtime, {
      mode: 'progressive',
      contextFactory: () => ({ callerId: 'mcp-1', callerRole: 'user', tenantId: 'default' }),
    });
    const client = new Client({ name: 'test-client', version: '1.0.0' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

    await mcpServer.connect(serverTransport);
    await client.connect(clientTransport);

    try {
      const rawId = '1077665544';
      const errRes = await client.callTool({
        name: 'taac_execute',
        arguments: {
          toolId: 'citizen.mcpConflict',
          input: { nationalId: rawId },
        },
      });
      assert.equal(errRes.isError, true);
      const payloadText = String((errRes.content as any)[0].text);
      assert.equal(payloadText.includes(rawId), false);
      assert.match(payloadText, /pii_ref:[0-9a-f]{16}/);
    } finally {
      await client.close();
      await mcpServer.close();
    }
  });

  it('propagates options.piiVault into taac_undo so tool.undo restores raw PII in RAM even when runtime.piiVault is unset', async () => {
    const { PiiSessionVault } = await import('@j-tech-sa/taac');
    let restoredInUndo = '';
    let activeNationalId = '';
    const restoreTool = defineTool({
      id: 'citizen.mcpRestoreUndo',
      version: '1.0.0',
      summary: 'Verifies MCP taac_undo restores pii_ref in RAM.',
      mutates: true,
      policy: { minRole: 'team', plane: 'plane-2' },
      input: z.object({ nationalId: pii(z.string(), { category: 'national_id' }) }),
      output: z.object({ ok: z.boolean() }),
      dryRun: async (input) => ({
        canExecute: true,
        preconditionStateHash: 'h1',
        diff: { before: null, after: { nationalId: input.nationalId } },
        reversible: true,
      }),
      execute: async (input) => {
        activeNationalId = input.nationalId;
        return { data: { ok: true }, undoPayload: { nationalId: input.nationalId } };
      },
      undo: async (payload: any) => {
        restoredInUndo = String(payload.nationalId);
        activeNationalId = '';
      },
      goldenTests: [
        {
          name: 'executes and restores',
          input: { nationalId: '1000000111' },
          mockPorts: () => ({ computeStateHash: async () => `nid:${activeNationalId}` }),
          verifyUndo: true,
          expectOutput: (out) => out.ok === true,
        },
      ],
    });

    const registry = await createRegistry({ tools: [restoreTool] });
    const runtime = createRuntime({
      registry,
      undoLedger: new InMemoryUndoLedger(),
      computeStateHash: async () => 'h1',
    });
    const mcpVault = new PiiSessionVault('d'.repeat(64));
    const mcpServer = createMcpAdapter(runtime, {
      mode: 'progressive',
      piiVault: mcpVault,
      contextFactory: async () => ({ callerId: 'mcp-1', callerRole: 'team', tenantId: 'default' }),
    });
    const client = new Client({ name: 'test-client-undo-vault', version: '1.0.0' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

    await mcpServer.connect(serverTransport);
    await client.connect(clientTransport);

    try {
      const rawId = '1055443322';
      const dryRes = await client.callTool({
        name: 'taac_dry_run',
        arguments: { toolId: 'citizen.mcpRestoreUndo', input: { nationalId: rawId } },
      });
      const dryJson = JSON.parse(String((dryRes.content as any)[0].text));
      const execRes = await client.callTool({
        name: 'taac_execute',
        arguments: {
          toolId: 'citizen.mcpRestoreUndo',
          input: { nationalId: rawId },
          dryRunApprovalToken: dryJson.dryRunApprovalToken,
        },
      });
      const execJson = JSON.parse(String((execRes.content as any)[0].text));
      restoredInUndo = '';
      const undoRes = await client.callTool({
        name: 'taac_undo',
        arguments: { undoToken: execJson.undoToken },
      });
      assert.equal(undoRes.isError, false);
      assert.equal(restoredInUndo, rawId);
    } finally {
      await client.close();
      await mcpServer.close();
    }
  });
});
