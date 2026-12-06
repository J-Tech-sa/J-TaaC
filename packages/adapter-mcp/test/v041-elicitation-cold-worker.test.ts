// SPDX-License-Identifier: Apache-2.0
/**
 * J-TaaC MCP Adapter Cold-Worker Multi-Tenant Elicitation Tests (P14-02)
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';

if (!globalThis.crypto || !(globalThis.crypto as any).subtle) {
  (globalThis as any).crypto = webcrypto;
}

import { z } from 'zod';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import {
  defineTool,
  pii,
  ToolRegistry,
  InMemoryUndoLedger,
  WebCryptoProvider,
  PiiSessionVault,
  createInMemoryPiiVaultStore,
  createRuntime,
  TaacError,
  TAAC_ERROR_CODES,
} from '@j-tech-sa/taac';
import { createMcpAdapter, maybeElicitLaw4Confirmation, type McpResolvedContext } from '../src/index.ts';

describe('@j-tech-sa/taac-mcp v0.4.1 Cold-Worker Multi-Tenant Hydration (P14-02)', () => {
  it('hydrates tenant-A handles on a cold PiiSessionVault in maybeElicitLaw4Confirmation and MCP taac_execute while failing closed on cross-tenant handles', async () => {
    const store = createInMemoryPiiVaultStore();
    const secret = 'mcp-cold-worker-secret-0123456789abcdef';
    const warmVault = new PiiSessionVault({ secret, store });

    const rawA = '1098765432';
    const rawB = '1099999999';
    const handleA = warmVault.tokenize(rawA, 'national_id', 'tenant-A');
    const handleB = warmVault.tokenize(rawB, 'national_id', 'tenant-B');
    await warmVault.flush();

    const seenInStepUp: string[] = [];
    const seenInExecute: string[] = [];

    const verifyCitizenTool = defineTool({
      id: 'citizen.verifyAndUpdate',
      version: '1.0.0',
      summary: 'Verify citizen ID with dynamic step-up check',
      mutates: true,
      policy: {
        minRole: 'team',
        requiresStepUp: (input: { nationalId: string }) => {
          seenInStepUp.push(input.nationalId);
          return input.nationalId === rawA;
        },
        stepUpReason: 'Confirm citizen update',
      },
      input: z.object({
        nationalId: pii(z.string().regex(/^1\d{9}$/), {
          category: 'national_id',
          redaction: 'tokenize',
        }),
      }),
      output: z.object({
        ok: z.boolean(),
        nationalId: pii(z.string(), { category: 'national_id', redaction: 'tokenize' }),
      }),
      execute: async (input) => {
        seenInExecute.push(input.nationalId);
        return { data: { ok: true, nationalId: input.nationalId }, undoPayload: input.nationalId };
      },
      undo: async () => ({ reverted: true }),
      goldenTests: [
        {
          name: 'citizen verify boot test',
          input: { nationalId: rawA },
          expectOutput: (out) => out.ok === true,
        },
      ],
    });

    const registry = new ToolRegistry();
    await registry.registerTool(verifyCitizenTool);
    seenInStepUp.length = 0;
    seenInExecute.length = 0;

    // Cold worker uses a fresh empty-RAM vault backed by the shared PiiVaultStorePort
    const coldVault = new PiiSessionVault({ secret, store });
    assert.equal(coldVault.size, 0);

    const runtime = createRuntime({
      registry,
      undoLedger: new InMemoryUndoLedger(),
      piiVault: coldVault,
      systemSecret: 'mcp-cold-runtime-secret-01',
      crypto: new WebCryptoProvider(),
    });

    let activeTenantId = 'tenant-A';
    const adapter = createMcpAdapter(runtime, {
      serverName: 'j-taac-mcp-cold-test',
      serverVersion: '0.4.1',
      mode: 'progressive',
      piiVault: coldVault,
      contextFactory: () => ({
        tenantId: activeTenantId,
        callerId: 'operator-1',
        callerRole: 'team',
        recipient: 'mcp',
      }),
      onElicitConfirmation: async () => true,
    });

    // 1. Direct maybeElicitLaw4Confirmation with cold vault succeeds for tenant-A
    const directContext: McpResolvedContext = {
      tenantId: 'tenant-A',
      callerId: 'operator-1',
      callerRole: 'team',
      recipient: 'mcp',
      computeStateHash: async () => 'state-1',
    };
    await maybeElicitLaw4Confirmation(
      adapter.server,
      { onElicitConfirmation: async () => true },
      verifyCitizenTool,
      directContext,
      { nationalId: handleA },
      undefined,
      coldVault,
      runtime
    );
    assert.equal(directContext.stepUpConfirmed, true);
    assert.deepEqual(seenInStepUp, [rawA]);

    // 2. Direct maybeElicitLaw4Confirmation rejects cross-tenant handleB on a fresh cold vault
    const isolatedColdVault = new PiiSessionVault({ secret, store });
    await assert.rejects(
      () =>
        maybeElicitLaw4Confirmation(
          adapter.server,
          { onElicitConfirmation: async () => true },
          verifyCitizenTool,
          {
            tenantId: 'tenant-A',
            callerId: 'operator-1',
            callerRole: 'team',
            recipient: 'mcp',
            computeStateHash: async () => 'state-1',
          },
          { nationalId: handleB },
          undefined,
          isolatedColdVault,
          runtime
        ),
      (err: unknown) =>
        err instanceof TaacError &&
        err.code === TAAC_ERROR_CODES.ERR_UNKNOWN_PII_REF &&
        err.statusCode === 400
    );

    // 3. Full MCP InMemoryTransport taac_execute check using a fresh cold runtime/adapter
    const transportColdVault = new PiiSessionVault({ secret, store });
    const transportRuntime = createRuntime({
      registry,
      undoLedger: new InMemoryUndoLedger(),
      piiVault: transportColdVault,
      systemSecret: 'mcp-cold-runtime-secret-02',
      crypto: new WebCryptoProvider(),
    });
    const transportAdapter = createMcpAdapter(transportRuntime, {
      serverName: 'j-taac-mcp-cold-transport',
      serverVersion: '0.4.1',
      mode: 'progressive',
      piiVault: transportColdVault,
      contextFactory: () => ({
        tenantId: activeTenantId,
        callerId: 'operator-1',
        callerRole: 'team',
        recipient: 'mcp',
      }),
      onElicitConfirmation: async () => true,
    });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'cold-mcp-client', version: '0.1.0' }, { capabilities: {} });
    await Promise.all([transportAdapter.connect(serverTransport), client.connect(clientTransport)]);

    try {
      // Cross-tenant handleB must fail closed as tenant-A and never invoke execute()
      activeTenantId = 'tenant-A';
      const rejected = await client.callTool({
        name: 'taac_execute',
        arguments: {
          toolId: verifyCitizenTool.id,
          input: { nationalId: handleB },
        },
      });
      assert.equal(rejected.isError, true);
      const errText = (rejected.content[0] as { text: string }).text;
      assert.ok(errText.includes(TAAC_ERROR_CODES.ERR_UNKNOWN_PII_REF));
      assert.deepEqual(seenInExecute, []);

      // Authorized tenant-A handleA succeeds on cold vault
      const accepted = await client.callTool({
        name: 'taac_execute',
        arguments: {
          toolId: verifyCitizenTool.id,
          input: { nationalId: handleA },
        },
      });
      assert.equal(accepted.isError, false);
      assert.deepEqual(seenInExecute, [rawA]);
    } finally {
      await client.close();
      await transportAdapter.close();
    }
  });
});
