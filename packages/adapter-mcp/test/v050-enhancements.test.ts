// SPDX-License-Identifier: Apache-2.0
/**
 * J-TaaC MCP Adapter v0.5.0 Enhancements Suite
 *
 * Covers:
 * - Step-up elicitation & execution on sensitive `mutates: false` tools
 * - riskLevel, affectedRecords, and blastRadius metadata on McpElicitationChallenge & prompt messages
 * - TTL-bounded, SHA-256-hashed, post-execute consumed dry-run receipt cache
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
import { createHash } from 'node:crypto';
import {
  createMcpAdapter,
  maybeElicitLaw4Confirmation,
  type McpElicitationChallenge,
  type McpResolvedContext,
} from '../src/index.ts';
import { createMcpDryRunReceiptCache } from '../src/tools.ts';

describe('@j-tech-sa/taac-mcp v0.5.0 Enhancements', () => {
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
        tenantId: 'tenant-ops',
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
        stepUpReason: 'Subnet quarantine requires operations lead approval',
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
      tenantId: 'tenant-ops',
      callerId: 'ops-1',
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
    let activeTenant = 'tenant-ops';
    const wireAdapter = createMcpAdapter(runtime, {
      mode: 'progressive',
      piiVault: vault,
      contextFactory: () => ({
        tenantId: activeTenant,
        callerId: 'ops-lead',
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
          input: { subnetId: 'sub-prod-09', ownerEmail: 'ops.owner@j-tech.sa' },
        },
      });
      assert.equal(dryRes.isError, false);
      const dryJson = JSON.parse((dryRes.content[0] as { text: string }).text) as DryRunReceipt;
      assert.equal(dryJson.riskLevel, 'critical');
      assert.equal(dryJson.affectedRecords, 24);
      assert.equal(dryJson.blastRadius?.scope, 'subnet');
      assert.equal(dryJson.blastRadius?.summary?.includes('ops.owner@j-tech.sa'), false);

      const execRes = await client.callTool({
        name: 'taac_execute',
        arguments: {
          toolId: isolateSubnetTool.id,
          input: { subnetId: 'sub-prod-09', ownerEmail: 'ops.owner@j-tech.sa' },
          dryRunApprovalToken: dryJson.dryRunApprovalToken,
        },
      });
      assert.equal(execRes.isError, false);
      assert.equal(promptMessages.length, 1);
      const prompt = promptMessages[0]!;
      assert.ok(prompt.includes('risk=critical'), `Expected risk=critical in prompt: ${prompt}`);
      assert.ok(prompt.includes('affectedRecords=24'), `Expected affectedRecords=24 in prompt: ${prompt}`);
      assert.ok(prompt.includes('blastRadius(scope=subnet, criticality=tier0, estimatedImpactCount=24'), `Expected blastRadius details in prompt: ${prompt}`);
      assert.equal(prompt.includes('ops.owner@j-tech.sa'), false, 'Prompt must not leak raw PII');
    } finally {
      await client.close();
      await wireAdapter.close();
    }
  });

  it('enforces TTL expiry, SHA-256 input key hashing, strict token lookup without byInput fallback, and post-execute cache consumption', async () => {
    let clockMs = 1_797_069_600_000;
    const cache = createMcpDryRunReceiptCache(512, 60_000, () => clockMs);
    const sampleReceipt: DryRunReceipt = {
      canExecute: true,
      preconditionStateHash: 'hash-cache-1',
      dryRunApprovalToken: 'tok-valid-1',
      riskLevel: 'critical',
      affectedRecords: 7,
      blastRadius: { scope: 'subnet', criticality: 'tier0', estimatedImpactCount: 7 },
    };

    const rawSensitiveInput = { nationalId: '1098765432', subnetId: 'sub-07' };
    const expectedHash = createHash('sha256')
      .update('{"nationalId":"1098765432","subnetId":"sub-07"}')
      .digest('hex');

    // Spy on Map.prototype.set to confirm raw input is SHA-256 hashed and never stored verbatim in cache keys
    const capturedKeys: string[] = [];
    const origMapSet = Map.prototype.set;
    Map.prototype.set = function (this: Map<unknown, unknown>, k: unknown, v: unknown) {
      if (typeof k === 'string') capturedKeys.push(k);
      return origMapSet.call(this, k, v);
    };
    try {
      cache.set({
        tenantId: 'tenant-ops',
        callerId: 'ops-1',
        toolId: 'net.quarantineSubnet',
        input: rawSensitiveInput,
        receipt: sampleReceipt,
      });
    } finally {
      Map.prototype.set = origMapSet;
    }

    assert.equal(capturedKeys.some((k) => k.includes('1098765432')), false, 'Raw input must not appear in cache keys');
    assert.equal(capturedKeys.some((k) => k.includes(expectedHash)), true, 'Hashed input digest expected in byInput key');

    // 1. Canonical input lookup works regardless of key order when no dryRunApprovalToken is passed
    assert.equal(
      cache.get({
        tenantId: 'tenant-ops',
        callerId: 'ops-1',
        toolId: 'net.quarantineSubnet',
        input: { subnetId: 'sub-07', nationalId: '1098765432' },
      })?.affectedRecords,
      7
    );

    // 2. When dryRunApprovalToken IS provided and misses byToken, must NOT fall back to byInput
    assert.equal(
      cache.get({
        tenantId: 'tenant-ops',
        callerId: 'ops-1',
        toolId: 'net.quarantineSubnet',
        dryRunApprovalToken: 'tok-mismatched-other',
        input: rawSensitiveInput,
      }),
      undefined
    );

    // 3. Matching token lookup succeeds while live
    assert.equal(
      cache.get({
        tenantId: 'tenant-ops',
        callerId: 'ops-1',
        toolId: 'net.quarantineSubnet',
        dryRunApprovalToken: 'tok-valid-1',
      })?.affectedRecords,
      7
    );

    // 4. TTL expiry evicts entries on read (even if clock later rewinds, deleted entry stays gone)
    clockMs += 60_001;
    assert.equal(
      cache.get({
        tenantId: 'tenant-ops',
        callerId: 'ops-1',
        toolId: 'net.quarantineSubnet',
        dryRunApprovalToken: 'tok-valid-1',
      }),
      undefined
    );
    assert.equal(
      cache.get({
        tenantId: 'tenant-ops',
        callerId: 'ops-1',
        toolId: 'net.quarantineSubnet',
        input: rawSensitiveInput,
      }),
      undefined
    );
    clockMs -= 60_001;
    assert.equal(
      cache.get({
        tenantId: 'tenant-ops',
        callerId: 'ops-1',
        toolId: 'net.quarantineSubnet',
        dryRunApprovalToken: 'tok-valid-1',
      }),
      undefined
    );

    // 5. consume() & delete() immediately evict both token and input entries
    cache.set({
      tenantId: 'tenant-ops',
      callerId: 'ops-1',
      toolId: 'net.quarantineSubnet',
      input: rawSensitiveInput,
      receipt: sampleReceipt,
    });
    cache.consume({
      tenantId: 'tenant-ops',
      callerId: 'ops-1',
      toolId: 'net.quarantineSubnet',
      dryRunApprovalToken: 'tok-valid-1',
      input: rawSensitiveInput,
    });
    assert.equal(
      cache.get({
        tenantId: 'tenant-ops',
        callerId: 'ops-1',
        toolId: 'net.quarantineSubnet',
        dryRunApprovalToken: 'tok-valid-1',
      }),
      undefined
    );
    assert.equal(
      cache.get({
        tenantId: 'tenant-ops',
        callerId: 'ops-1',
        toolId: 'net.quarantineSubnet',
        input: rawSensitiveInput,
      }),
      undefined
    );

    // 6. End-to-end adapter consumption: executing via taac_execute and direct domain call evicts cached dry-run metadata
    const seenChallenges: McpElicitationChallenge[] = [];
    const repeatableStepUpTool = defineTool({
      id: 'ops.applyMaintenanceWindow',
      version: '1.0.0',
      summary: 'Apply maintenance window',
      mutates: true,
      policy: {
        minRole: 'team',
        riskLevel: 'high',
        requiresStepUp: true,
        stepUpReason: 'Operations lead approval required',
      },
      input: z.object({ targetId: z.string() }),
      output: z.object({ applied: z.boolean() }),
      dryRun: async (input, ctx): Promise<DryRunReceipt> => ({
        canExecute: true,
        preconditionStateHash: await ctx.computeStateHash(input),
        riskLevel: 'critical',
        affectedRecords: 14,
        blastRadius: { scope: 'host', criticality: 'tier0', estimatedImpactCount: 14 },
        reversible: true,
      }),
      execute: async () => ({ data: { applied: true }, undoPayload: { applied: false } }),
      undo: async () => ({ restored: true }),
      goldenTests: [
        {
          name: 'boot-maint',
          input: { targetId: 'host-boot' },
          expectOutput: (o) => o.applied === true,
        },
      ],
    });

    const registry = await createRegistry([repeatableStepUpTool]);
    const runtime = createRuntime({
      registry,
      undoLedger: new InMemoryUndoLedger(),
      systemSecret: 'mcp-v050-cache-consume-secret-01',
    });
    const adapter = createMcpAdapter(runtime, {
      mode: 'both',
      contextFactory: () => ({
        tenantId: 'tenant-ops',
        callerId: 'ops-lead',
        callerRole: 'team',
        recipient: 'mcp',
        computeStateHash: async () => 'stable-maint-hash',
      }),
      onElicitConfirmation: async (challenge) => {
        seenChallenges.push(challenge);
        return true;
      },
    });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'mcp-v050-cache-client', version: '1.0.0' }, { capabilities: {} });
    await Promise.all([adapter.connect(serverTransport), client.connect(clientTransport)]);

    try {
      // Progressive flow: dry-run -> execute consumes cached receipt -> second execute has no stale blastRadius
      const d1 = await client.callTool({
        name: 'taac_dry_run',
        arguments: { toolId: repeatableStepUpTool.id, input: { targetId: 'host-1' } },
      });
      assert.equal(d1.isError, false);
      const e1 = await client.callTool({
        name: 'taac_execute',
        arguments: { toolId: repeatableStepUpTool.id, input: { targetId: 'host-1' } },
      });
      assert.equal(e1.isError, false);
      assert.equal(seenChallenges[0]?.affectedRecords, 14);
      assert.equal(seenChallenges[0]?.blastRadius?.scope, 'host');

      const e2 = await client.callTool({
        name: 'taac_execute',
        arguments: { toolId: repeatableStepUpTool.id, input: { targetId: 'host-1' } },
      });
      assert.equal(e2.isError, false);
      assert.equal(seenChallenges[1]?.affectedRecords, undefined);
      assert.equal(seenChallenges[1]?.blastRadius, undefined);

      // Direct domain tool flow: dry-run -> direct execute consumes cached receipt -> next direct execute has no stale blastRadius
      const d2 = await client.callTool({
        name: 'taac_dry_run',
        arguments: { toolId: repeatableStepUpTool.id, input: { targetId: 'host-2' } },
      });
      assert.equal(d2.isError, false);
      const e3 = await client.callTool({
        name: 'ops__applyMaintenanceWindow',
        arguments: { targetId: 'host-2' },
      });
      assert.equal(e3.isError, false);
      assert.equal(seenChallenges[2]?.affectedRecords, 14);

      const e4 = await client.callTool({
        name: 'ops__applyMaintenanceWindow',
        arguments: { targetId: 'host-2' },
      });
      assert.equal(e4.isError, false);
      assert.equal(seenChallenges[3]?.affectedRecords, undefined);
      assert.equal(seenChallenges[3]?.blastRadius, undefined);
    } finally {
      await client.close();
      await adapter.close();
    }
  });
});
