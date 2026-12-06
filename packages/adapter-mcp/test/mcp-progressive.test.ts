import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import {
  ToolRegistry,
  createRuntime,
  InMemoryUndoLedger,
  WebCryptoProvider,
  estimateTokenCount,
  toCompactCatalogEntry,
  type ToolDefinition,
} from '@j-tech-sa/taac';
import { createMcpAdapter } from '../src/index.ts';

async function createHarness() {
  const registry = new ToolRegistry();
  const runtime = createRuntime({
    registry,
    undoLedger: new InMemoryUndoLedger(),
    systemSecret: 'progressive-test-secret',
    crypto: new WebCryptoProvider(),
  });
  const adapter = createMcpAdapter(runtime, { mode: 'progressive', defaultCallerRole: 'team' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test-client', version: '1.0.0' }, { capabilities: {} });
  await adapter.connect(serverTransport);
  await client.connect(clientTransport);
  return { client, adapter, registry, close: async () => { await client.close(); await adapter.close(); } };
}

describe('MCP Adapter — Progressive Disclosure Token Budgets', () => {
  it('Zone A: single compact tool entry is strictly <= 15 tokens', async () => {
    const tool: ToolDefinition = {
      id: 'fin.zatca.issue',
      version: '1.0.0',
      summary: 'Issue tax invoice and hash',
      mutates: true,
      policy: { minRole: 'team' },
      input: z.object({ id: z.string() }),
      output: z.object({ ok: z.boolean() }),
      execute: async () => ({ data: { ok: true } }),
      goldenTests: [{ name: 'gt', input: { id: 'x' }, expectOutput: () => true }],
    };

    const entry = toCompactCatalogEntry(tool);
    const tokenCount = estimateTokenCount(entry);

    assert.ok(
      tokenCount <= 15,
      `Single Zone A entry exceeded 15 tokens: got ${tokenCount} for "${entry}"`
    );
  });

  it('Zone A: 50 realistic enterprise tools do not exceed 750 tokens total (<= 15 tok/tool)', async () => {
    const harness = await createHarness();

    for (let i = 1; i <= 50; i++) {
      const tool: ToolDefinition = {
        id: `mod.tool_${i}`,
        version: '1.0.0',
        summary: `Execute action ${i} on system`,
        mutates: i % 2 === 0,
        policy: { minRole: 'user' },
        input: z.object({ id: z.string() }),
        output: z.object({ ok: z.boolean() }),
        execute: async () => ({ data: { ok: true } }),
        goldenTests: [{ name: 'gt', input: { id: '1' }, expectOutput: () => true }],
      };
      await harness.registry.registerTool(tool);
    }

    const res = await harness.client.callTool({
      name: 'taac_list_tools',
      arguments: {},
    });

    assert.equal(res.isError, false);
    const catalogText = (res.content[0] as { type: 'text'; text: string }).text;
    const lines = catalogText.trim().split('\n');

    assert.equal(lines.length, 50);

    for (let i = 0; i < lines.length; i++) {
      const lineTokens = estimateTokenCount(lines[i]!);
      assert.ok(
        lineTokens <= 15,
        `Line ${i} exceeded 15 tokens (${lineTokens} tok): "${lines[i]}"`
      );
    }

    const totalTokens = estimateTokenCount(catalogText);
    assert.ok(
      totalTokens <= 750,
      `Catalog of 50 tools exceeded 750 token budget: got ${totalTokens} tokens`
    );

    await harness.close();
  });

  it('Zone B: on-demand hydrated tool schema is strictly <= 850 tokens with draft-2020-12', async () => {
    const harness = await createHarness();

    const complexTool: ToolDefinition = {
      id: 'telecom.sim.activate',
      version: '1.0.0',
      summary: 'Activate eSIM profile with identity verification',
      mutates: true,
      policy: { minRole: 'team' },
      input: z.object({
        iccid: z.string().length(20),
        nationalId: z.string().regex(/^[12]\d{9}$/),
        customer: z.object({
          firstName: z.string().min(2),
          lastName: z.string().min(2),
          nationality: z.string().length(3),
          dob: z.string(),
        }),
        plan: z.object({
          planId: z.string(),
          autoRenew: z.boolean(),
          addons: z.array(z.string()),
        }),
        metadata: z.record(z.string(), z.string()).optional(),
      }),
      output: z.object({
        activationId: z.string(),
        status: z.enum(['ACTIVATED', 'PENDING_PORT']),
      }),
      execute: async () => ({ data: { activationId: 'ACT-99', status: 'ACTIVATED' as const } }),
      goldenTests: [
        {
          name: 'act',
          input: {
            iccid: '89966000000000000000',
            nationalId: '1098765432',
            customer: { firstName: 'Example', lastName: 'User', nationality: 'SAU', dob: '1990-01-01' },
            plan: { planId: '5G_PRO', autoRenew: true, addons: ['ROAMING'] },
          },
          expectOutput: (o) => (o as any).status === 'ACTIVATED',
        },
      ],
    };

    await harness.registry.registerTool(complexTool);

    const res = await harness.client.callTool({
      name: 'taac_inspect_tool',
      arguments: { toolId: 'telecom.sim.activate' },
    });

    assert.equal(res.isError, false);
    const schemaText = (res.content[0] as { type: 'text'; text: string }).text;
    const tokenCount = estimateTokenCount(schemaText);

    assert.ok(
      tokenCount <= 850,
      `Hydrated schema exceeded 850 tokens: got ${tokenCount} tokens`
    );

    const parsed = JSON.parse(schemaText);
    assert.equal(parsed.type, 'function');
    assert.equal(parsed.grammar_lazy, true);
    assert.ok(Array.isArray(parsed.grammar_triggers));
    assert.equal(parsed.function.parameters.additionalProperties, false);
    assert.equal(parsed.function.parameters.$schema, 'https://json-schema.org/draft/2020-12/schema');

    await harness.close();
  });
});
