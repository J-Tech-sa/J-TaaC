// SPDX-License-Identifier: Apache-2.0
/**
 * J-TaaC MCP Adapter v0.5.0 Cyber Enhancements Suite (T3 & T4)
 *
 * Covers:
 * - T3 (FRIC-M0-04): Step-up elicitation & execution on sensitive `mutates: false` tools
 * - T4 (FRIC-M0-04): riskLevel, affectedRecords, and blastRadius metadata on McpElicitationChallenge & prompt messages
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
import { ElicitRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import {
  defineTool,
  pii,
  createRegistry,
  InMemoryUndoLedger,
  PiiSessionVault,
  createRuntime,
  TAAC_ERROR_CODES,
  type DryRunBlastRadius,
  type DryRunReceipt,
} from '@j-tech-sa/taac';
import {
  createMcpAdapter,
  maybeElicitLaw4Confirmation,
  type McpElicitationChallenge,
  type McpResolvedContext,
} from '../src/index.ts';

describe('@j-tech-sa/taac-mcp v0.5.0 Cyber Enhancements (T3 & T4)', () => {
  it('elicits step-up confirmation for sensitive mutates: false tools without irreversible challenges across direct & progressive MCP calls', async () => {
    const executed: string[] = [];
    const seenChallenges: McpElicitationChallenge[] = [];

    const readSecretsTool = defineTool({
      id: 'vault.readSensitiveKey',
      version: '1.0.0',
      summary: 'Read sensitive investigation key material',
      mutates: false,
      policy: {
        minRole: 'team',
        riskLevel: 'high',
        requiresStepUp: true,
        stepUpReason: 'Reading key material requires supervisor approval',
      },
      input: z.object({ keyName: z.string() }),
      output: z.object({ keyName: z.string(), status: z.string() }),
      execute: async (input) => {
        executed.push(`team:${input.keyName}`);
        return { data: { keyName: input.keyName, status: 'revealed' } };
      },
      goldenTests: [
        {
          name: 'boot-read-key',
          input: { keyName: 'k-boot' },
          expectOutput: (o) => o.status === 'revealed',
        },
      ],
    });

    const auditorStepUpRead = defineTool({
      id: 'audit.readSealedBundle',
      version: '1.0.0',
      summary: 'Read sealed compliance bundle',
      mutates: false,
      policy: {
        minRole: 'auditor',
        riskLevel: 'medium',
        requiresStepUp: true,
        stepUpReason: 'Auditor MFA check required',
      },
      input: z.object({ bundleId: z.string() }),
      output: z.object({ bundleId: z.string(), ok: z.boolean() }),
      execute: async (input) => {
        executed.push(`auditor:${input.bundleId}`);
        return { data: { bundleId: input.bundleId, ok: true } };
      },
      goldenTests: [
        {
          name: 'boot-auditor-bundle',
          input: { bundleId: 'b-boot' },
          expectOutput: (o) => o.ok === true,
        },
      ],
    });

    const registry = await createRegistry([readSecretsTool, auditorStepUpRead]);
    executed.length = 0;

    const runtime = createRuntime({
      registry,
      undoLedger: new InMemoryUndoLedger(),
      systemSecret: 'mcp-v050-readonly-stepup-secret-1',
    });

    let allow = false;
    let activeRole: 'team' | 'auditor' = 'team';
    const adapter = createMcpAdapter(runtime, {
      mode: 'both',
      contextFactory: () => ({
        tenantId: 'tenant-sec',
        callerId: 'op-1',
        callerRole: activeRole,
        recipient: 'mcp',
      }),
      onElicitConfirmation: async (challenge) => {
        seenChallenges.push(challenge);
        return allow;
      },
    });

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'mcp-v050-client', version: '1.0.0' }, { capabilities: {} });
    await Promise.all([adapter.connect(serverTransport), client.connect(clientTransport)]);

    try {
      // 1. Declining step-up blocks mutates: false tool before execute()
      allow = false;
      const denied = await client.callTool({
        name: 'taac_execute',
        arguments: { toolId: readSecretsTool.id, input: { keyName: 'prod-root' } },
      });
      assert.equal(denied.isError, true);
      assert.ok((denied.content[0] as { text: string }).text.includes(TAAC_ERROR_CODES.ERR_RBAC_DENIED));
      assert.equal(executed.length, 0);
      assert.equal(seenChallenges.length, 1);
      assert.equal(seenChallenges[0]?.kind, 'step_up');
      assert.equal(seenChallenges[0]?.riskLevel, 'high');

      // 2. Accepting step-up executes mutates: false tool without dryRunApprovalToken or undoToken
      allow = true;
      const allowed = await client.callTool({
        name: 'taac_execute',
        arguments: { toolId: readSecretsTool.id, input: { keyName: 'prod-root' } },
      });
      assert.equal(allowed.isError, false);
      const parsed = JSON.parse((allowed.content[0] as { text: string }).text);
      assert.equal(parsed.data.status, 'revealed');
      assert.equal(parsed.undoToken, undefined);
      assert.deepEqual(executed, ['team:prod-root']);
      assert.equal(seenChallenges.length, 2);

      // 3. Direct domain call + auditor-tier mutates: false step-up
      activeRole = 'auditor';
      const auditorRes = await client.callTool({
        name: 'audit__readSealedBundle',
        arguments: { bundleId: 'B-2026' },
      });
      assert.equal(auditorRes.isError, false);
      assert.deepEqual(executed, ['team:prod-root', 'auditor:B-2026']);
      assert.equal(seenChallenges.at(-1)?.kind, 'step_up');
      assert.equal(seenChallenges.at(-1)?.riskLevel, 'medium');
    } finally {
      await client.close();
      await adapter.close();
    }
  });

  it('populates riskLevel, affectedRecords, and blastRadius on McpElicitationChallenge and MCP elicitInput prompts', async () => {
    const promptMessages: string[] = [];
    const capturedChallenges: McpElicitationChallenge[] = [];

    const isolateSubnetTool = defineTool({
      id: 'net.quarantineSubnet',
      version: '1.0.0',
      summary: 'Quarantine compromised host subnet',
      mutates: true,
      policy: {
        minRole: 'team',
        riskLevel: 'high',
        requireDryRunBeforeExecute: true,
        requiresStepUp: true,
        stepUpReason: 'Subnet quarantine requires SOC lead approval',
      },
      input: z.object({
        subnetId: z.string(),
        ownerEmail: pii(z.string(), { category: 'email' }),
      }),
      output: z.object({ quarantined: z.boolean() }),
      dryRun: async (input, ctx): Promise<DryRunReceipt> => {
        const blastRadius: DryRunBlastRadius = {
          scope: 'subnet',
          estimatedImpactCount: 24,
          criticality: 'tier0',
          summary: `Quarantining ${input.subnetId} owned by ${input.ownerEmail}`,
        };
        return {
          canExecute: true,
          preconditionStateHash: await ctx.computeStateHash(input),
          riskLevel: 'critical',
          affectedRecords: 24,
          blastRadius,
          diff: { before: { isolated: false }, after: { isolated: true } },
          reversible: true,
        };
      },
      execute: async () => ({ data: { quarantined: true }, undoPayload: { isolated: false } }),
      undo: async () => ({ restored: true }),
      goldenTests: [
        {
          name: 'boot-quarantine',
          input: { subnetId: 'sub-01', ownerEmail: 'boot@j-tech.sa' },
          expectOutput: (o) => o.quarantined === true,
        },
      ],
    });

    const registry = await createRegistry([isolateSubnetTool]);
    const vault = new PiiSessionVault('mcp-v050-blast-vault-secret-32b!');
    const runtime = createRuntime({
      registry,
      undoLedger: new InMemoryUndoLedger(),
      piiVault: vault,
      systemSecret: 'mcp-v050-blast-runtime-secret-1',
    });

    // 1. Direct maybeElicitLaw4Confirmation with explicit DryRunReceipt
    const adapterForDirect = createMcpAdapter(runtime, {
      mode: 'progressive',
      piiVault: vault,
    });
    const directCtx: McpResolvedContext = {
      tenantId: 'tenant-soc',
      callerId: 'soc-1',
      callerRole: 'team',
      recipient: 'mcp',
      idempotencyKey: 'direct-1',
      ports: {},
      computeStateHash: async () => 'hash-1',
      nowIso: () => '2026-12-12T10:00:00.000Z',
      nowMs: () => 1_797_069_600_000,
    };
    const explicitReceipt: DryRunReceipt = {
      canExecute: true,
      preconditionStateHash: 'hash-1',
      riskLevel: 'critical',
      affectedRecords: 18,
      blastRadius: {
        scope: 'host',
        estimatedImpactCount: 18,
        criticality: 'tier0',
        summary: 'Host owned by lead@j-tech.sa',
      },
    };
    await maybeElicitLaw4Confirmation(
      adapterForDirect.server,
      {
        onElicitConfirmation: async (challenge) => {
          capturedChallenges.push(challenge);
          return true;
        },
      },
      isolateSubnetTool,
      directCtx,
      { subnetId: 'sub-direct', ownerEmail: 'lead@j-tech.sa' },
      undefined,
      vault,
      runtime,
      undefined,
      explicitReceipt
    );
    assert.equal(capturedChallenges.length, 1);
    assert.equal(capturedChallenges[0]?.riskLevel, 'critical');
    assert.equal(capturedChallenges[0]?.affectedRecords, 18);
    assert.equal(capturedChallenges[0]?.blastRadius?.scope, 'host');
    assert.equal(capturedChallenges[0]?.blastRadius?.summary?.includes('lead@j-tech.sa'), false);
    await adapterForDirect.close();

    // 2. Wire MCP elicitation/create after taac_dry_run -> taac_execute includes risk/blast-radius details in prompt
    let activeTenant = 'tenant-soc';
    const wireAdapter = createMcpAdapter(runtime, {
      mode: 'progressive',
      piiVault: vault,
      contextFactory: () => ({
        tenantId: activeTenant,
        callerId: 'soc-lead',
        callerRole: 'team',
        recipient: 'mcp',
        computeStateHash: async () => 'stable-subnet-hash',
      }),
    });

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client(
      { name: 'mcp-v050-elicit-client', version: '1.0.0' },
      { capabilities: { elicitation: { form: {} } } }
    );
    client.setRequestHandler(ElicitRequestSchema, async (req) => {
      promptMessages.push(req.params.message);
      return { action: 'accept' as const, content: { confirmed: true } };
    });
    await Promise.all([wireAdapter.connect(serverTransport), client.connect(clientTransport)]);

    try {
      const dryRes = await client.callTool({
        name: 'taac_dry_run',
        arguments: {
          toolId: isolateSubnetTool.id,
          input: { subnetId: 'sub-prod-09', ownerEmail: 'soc.owner@j-tech.sa' },
        },
      });
      assert.equal(dryRes.isError, false);
      const dryJson = JSON.parse((dryRes.content[0] as { text: string }).text) as DryRunReceipt;
      assert.equal(dryJson.riskLevel, 'critical');
      assert.equal(dryJson.affectedRecords, 24);
      assert.equal(dryJson.blastRadius?.scope, 'subnet');
      assert.equal(dryJson.blastRadius?.summary?.includes('soc.owner@j-tech.sa'), false);

      const execRes = await client.callTool({
        name: 'taac_execute',
        arguments: {
          toolId: isolateSubnetTool.id,
          input: { subnetId: 'sub-prod-09', ownerEmail: 'soc.owner@j-tech.sa' },
          dryRunApprovalToken: dryJson.dryRunApprovalToken,
        },
      });
      assert.equal(execRes.isError, false);
      assert.equal(promptMessages.length, 1);
      const prompt = promptMessages[0]!;
      assert.ok(prompt.includes('risk=critical'), `Expected risk=critical in prompt: ${prompt}`);
      assert.ok(prompt.includes('affectedRecords=24'), `Expected affectedRecords=24 in prompt: ${prompt}`);
      assert.ok(prompt.includes('blastRadius(scope=subnet, criticality=tier0, estimatedImpactCount=24'), `Expected blastRadius details in prompt: ${prompt}`);
      assert.equal(prompt.includes('soc.owner@j-tech.sa'), false, 'Prompt must not leak raw PII');
    } finally {
      await client.close();
      await wireAdapter.close();
    }
  });
});
