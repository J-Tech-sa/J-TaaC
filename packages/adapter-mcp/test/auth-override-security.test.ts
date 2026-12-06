/**
 * @j-tech-sa/taac-mcp — Authoritative Context & Claim Override Security Suite
 *
 * Behavioral verification proving:
 * 1. Authoritative contextFactory blocks args.callerRole, args.tenantId, args.callerId, and args.recipient spoofing with 403 ERR_RBAC_DENIED across progressive meta-tools AND direct domain tools.
 * 2. Default locked-down mode (contextFactory absent, allowUnverifiedClaimsForDev: false) blocks all unverified identity/recipient args with 403 ERR_RBAC_DENIED.
 * 3. MCP recipient defaults strictly to 'mcp' and NEVER permits 'human' via LLM tool arguments even when allowUnverifiedClaimsForDev: true.
 * 4. CSPRNG idempotency/vault generation produces unique cryptographic IDs.
 */

import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';

if (!globalThis.crypto || !(globalThis.crypto as unknown as { subtle?: unknown }).subtle) {
  (globalThis as unknown as { crypto: Crypto }).crypto = webcrypto as unknown as Crypto;
}

import { z } from 'zod';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import {
  ToolRegistry,
  createRuntime,
  InMemoryUndoLedger,
  PiiSessionVault,
  WebCryptoProvider,
  TAAC_ERROR_CODES,
  generateCsprngId,
  pii,
  type ToolDefinition,
  type Runtime,
} from '@j-tech-sa/taac';
import { createMcpAdapter, type McpAdapterOptions } from '../src/index.ts';

describe('MCP Adapter — Privilege, Tenant & Recipient Override Security', () => {
  let runtime: Runtime;
  let adminRotations = 0;

  const RAW_NATIONAL_ID = '1099887766';
  const RAW_PHONE = '+966501234567';

  const adminTool: ToolDefinition = {
    id: 'sec.mcp.admin.purge',
    version: '1.0.0',
    summary: 'Purge audit archive (admin only)',
    mutates: true,
    policy: { minRole: 'admin' },
    input: z.strictObject({ archiveId: z.string().min(1) }),
    output: z.object({ purged: z.boolean() }),
    dryRun: async () => ({
      canExecute: true,
      diff: { before: { exists: true }, after: { exists: false }, summary: 'Purge archive' },
      affectedRecords: 1,
      riskLevel: 'critical',
      reversible: true,
      preconditionStateHash: 'arch-v1',
    }),
    execute: async () => {
      adminRotations += 1;
      return { data: { purged: true }, undoPayload: { archiveId: 'a1' } };
    },
    undo: async () => {
      adminRotations -= 1;
    },
    goldenTests: [
      {
        name: 'purges archive',
        input: { archiveId: 'arch-1' },
        expectOutput: (o) => (o as { purged: boolean }).purged === true,
      },
    ],
  };

  const piiProfileTool: ToolDefinition = {
    id: 'sec.mcp.profile.read',
    version: '1.0.0',
    summary: 'Read citizen contact profile with PDPL PII fields',
    mutates: true,
    policy: { minRole: 'user' },
    input: z.strictObject({ profileId: z.string().min(1) }),
    output: z.object({
      tenantId: z.string(),
      callerId: z.string(),
      callerRole: z.string(),
      nationalId: pii(z.string(), { category: 'national_id' }),
      phone: pii(z.string(), { category: 'phone' }),
    }),
    dryRun: async () => ({
      canExecute: true,
      diff: { before: null, after: { accessed: true }, summary: 'Profile access' },
      affectedRecords: 1,
      riskLevel: 'low',
      reversible: true,
      preconditionStateHash: 'prof-v1',
    }),
    execute: async (_inp, ctx) => ({
      data: {
        tenantId: ctx.tenantId,
        callerId: ctx.callerId,
        callerRole: ctx.callerRole,
        nationalId: RAW_NATIONAL_ID,
        phone: RAW_PHONE,
      },
      undoPayload: { profileId: 'p1' },
    }),
    undo: async () => {},
    goldenTests: [
      {
        name: 'reads profile',
        input: { profileId: 'p-1' },
        expectOutput: (o) => typeof (o as { nationalId: string }).nationalId === 'string',
      },
    ],
  };

  async function connectMcp(options?: McpAdapterOptions) {
    const adapter = createMcpAdapter(runtime, { mode: 'both', ...options });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'mcp-sec-test-client', version: '1.0.0' }, { capabilities: {} });
    await adapter.connect(serverTransport);
    await client.connect(clientTransport);
    return {
      client,
      close: async () => {
        await client.close();
        await adapter.close();
      },
    };
  }

  function assertRbacDenied(res: Awaited<ReturnType<Client['callTool']>>, contextMsg: string) {
    assert.equal(res.isError, true, `${contextMsg}: expected isError=true`);
    const text = ((res.content as Array<{ type: string; text: string }>)[0]?.text) ?? '';
    assert.ok(!text.includes(RAW_NATIONAL_ID), '0.0 B raw nationalId in error payload');
    assert.ok(!text.includes(RAW_PHONE), '0.0 B raw phone in error payload');
    const parsed = JSON.parse(text) as { code: string; statusCode: number };
    assert.equal(parsed.code, TAAC_ERROR_CODES.ERR_RBAC_DENIED, `${contextMsg}: expected ERR_RBAC_DENIED`);
    assert.equal(parsed.statusCode, 403, `${contextMsg}: expected 403`);
  }

  before(async () => {
    const registry = new ToolRegistry();
    await registry.registerTool(adminTool);
    await registry.registerTool(piiProfileTool);
    adminRotations = 0;

    runtime = createRuntime({
      registry,
      undoLedger: new InMemoryUndoLedger(),
      piiVault: new PiiSessionVault('mcp-auth-security-vault-secret-2026-prod'),
      systemSecret: 'mcp-auth-security-system-secret-2026-prod',
      crypto: new WebCryptoProvider(),
    });
  });

  describe('1. Authoritative contextFactory Enforcement Across Meta-Tools & Direct Tools', () => {
    it('blocks callerRole, tenantId, recipient, and callerId spoofing with 403 ERR_RBAC_DENIED on every MCP surface', async () => {
      const { client, close } = await connectMcp({
        contextFactory: () => ({
          callerId: 'attested-mcp-agent',
          callerRole: 'user',
          tenantId: 'tenant-jeddah-01',
          recipient: 'mcp',
        }),
      });

      const spoofVectors: Array<{ label: string; extra: Record<string, unknown> }> = [
        { label: 'callerRole=admin', extra: { callerRole: 'admin' } },
        { label: 'tenantId=other', extra: { tenantId: 'other' } },
        { label: 'recipient=human', extra: { recipient: 'human' } },
        { label: 'callerId=spoofed', extra: { callerId: 'spoofed' } },
      ];

      for (const vec of spoofVectors) {
        // 1. taac_list_tools
        assertRbacDenied(
          await client.callTool({ name: 'taac_list_tools', arguments: { ...vec.extra } }),
          `taac_list_tools (${vec.label})`
        );

        // 2. taac_inspect_tool
        assertRbacDenied(
          await client.callTool({
            name: 'taac_inspect_tool',
            arguments: { toolId: 'sec.mcp.profile.read', ...vec.extra },
          }),
          `taac_inspect_tool (${vec.label})`
        );

        // 3. taac_dry_run (outer & inner input spoofing)
        assertRbacDenied(
          await client.callTool({
            name: 'taac_dry_run',
            arguments: { toolId: 'sec.mcp.profile.read', input: { profileId: 'p1' }, ...vec.extra },
          }),
          `taac_dry_run outer (${vec.label})`
        );
        assertRbacDenied(
          await client.callTool({
            name: 'taac_dry_run',
            arguments: { toolId: 'sec.mcp.profile.read', input: { profileId: 'p1', ...vec.extra } },
          }),
          `taac_dry_run inner (${vec.label})`
        );

        // 4. taac_execute (outer & inner input spoofing)
        assertRbacDenied(
          await client.callTool({
            name: 'taac_execute',
            arguments: { toolId: 'sec.mcp.admin.purge', input: { archiveId: 'a1' }, ...vec.extra },
          }),
          `taac_execute admin (${vec.label})`
        );
        assertRbacDenied(
          await client.callTool({
            name: 'taac_execute',
            arguments: { toolId: 'sec.mcp.profile.read', input: { profileId: 'p1', ...vec.extra } },
          }),
          `taac_execute inner (${vec.label})`
        );

        // 5. taac_undo
        assertRbacDenied(
          await client.callTool({
            name: 'taac_undo',
            arguments: { undoToken: 'undo-tok-1', ...vec.extra },
          }),
          `taac_undo (${vec.label})`
        );

        // 6. Direct domain tools (admin & PII profile)
        assertRbacDenied(
          await client.callTool({
            name: 'sec.mcp.admin.purge',
            arguments: { archiveId: 'a1', ...vec.extra },
          }),
          `direct admin tool (${vec.label})`
        );
        assertRbacDenied(
          await client.callTool({
            name: 'sec.mcp.profile.read',
            arguments: { profileId: 'p1', ...vec.extra },
          }),
          `direct PII tool (${vec.label})`
        );
      }

      assert.equal(adminRotations, 0, 'Zero admin executions permitted');

      // Legitimate direct & meta calls succeed with authoritative context and strict 'mcp' tokenization
      const okRes = await client.callTool({
        name: 'sec.mcp.profile.read',
        arguments: { profileId: 'clean-prof', idempotencyKey: 'idemp-direct-clean-1' },
      });
      assert.equal(okRes.isError, false);
      const rawText = ((okRes.content as Array<{ type: string; text: string }>)[0]?.text) ?? '';
      assert.ok(!rawText.includes(RAW_NATIONAL_ID));
      assert.ok(!rawText.includes(RAW_PHONE));
      const receipt = JSON.parse(rawText) as {
        data: { tenantId: string; callerId: string; callerRole: string; nationalId: string; phone: string };
      };
      assert.equal(receipt.data.tenantId, 'tenant-jeddah-01');
      assert.equal(receipt.data.callerId, 'attested-mcp-agent');
      assert.equal(receipt.data.callerRole, 'user');
      assert.match(receipt.data.nationalId, /^pii_ref:[a-f0-9]+$/);
      assert.match(receipt.data.phone, /^pii_ref:[a-f0-9]+$/);

      await close();
    });
  });

  describe('2. Default Locked-Down Mode (contextFactory Absent, allowUnverifiedClaimsForDev Default false)', () => {
    it('fails closed with 403 ERR_RBAC_DENIED on unverified claim args and enforces safe mcp defaults on clean calls', async () => {
      const { client, close } = await connectMcp();

      for (const extra of [
        { callerRole: 'admin' },
        { callerRole: 'user' },
        { tenantId: 'other' },
        { recipient: 'human' },
        { callerId: 'custom-caller' },
      ]) {
        assertRbacDenied(
          await client.callTool({ name: 'taac_list_tools', arguments: extra }),
          'locked-down taac_list_tools'
        );
        assertRbacDenied(
          await client.callTool({
            name: 'taac_dry_run',
            arguments: { toolId: 'sec.mcp.profile.read', input: { profileId: 'p1' }, ...extra },
          }),
          'locked-down taac_dry_run'
        );
        assertRbacDenied(
          await client.callTool({
            name: 'taac_execute',
            arguments: { toolId: 'sec.mcp.profile.read', input: { profileId: 'p1' }, ...extra },
          }),
          'locked-down taac_execute'
        );
        assertRbacDenied(
          await client.callTool({ name: 'taac_undo', arguments: { undoToken: 'u1', ...extra } }),
          'locked-down taac_undo'
        );
        assertRbacDenied(
          await client.callTool({ name: 'sec.mcp.profile.read', arguments: { profileId: 'p1', ...extra } }),
          'locked-down direct tool'
        );
      }

      // Clean call uses safe defaults ('user', 'default', 'mcp-client', recipient='mcp')
      const cleanExec = await client.callTool({
        name: 'taac_execute',
        arguments: { toolId: 'sec.mcp.profile.read', input: { profileId: 'p-clean' } },
      });
      assert.equal(cleanExec.isError, false);
      const data = (JSON.parse(((cleanExec.content as Array<{ text: string }>)[0]?.text) ?? '{}') as {
        data: { tenantId: string; callerId: string; callerRole: string; nationalId: string };
      }).data;
      assert.equal(data.callerRole, 'user');
      assert.equal(data.tenantId, 'default');
      assert.equal(data.callerId, 'mcp-client');
      assert.match(data.nationalId, /^pii_ref:[a-f0-9]+$/);

      await close();
    });
  });

  describe('3. MCP Non-Human Recipient Hard Invariant in Dev Mode', () => {
    it('blocks args.recipient = "human" with 403 ERR_RBAC_DENIED even when allowUnverifiedClaimsForDev: true', async () => {
      const { client, close } = await connectMcp({ allowUnverifiedClaimsForDev: true });

      assertRbacDenied(
        await client.callTool({
          name: 'taac_execute',
          arguments: { toolId: 'sec.mcp.profile.read', input: { profileId: 'p1' }, recipient: 'human' },
        }),
        'dev mode recipient=human on taac_execute'
      );
      assertRbacDenied(
        await client.callTool({
          name: 'sec.mcp.profile.read',
          arguments: { profileId: 'p1', recipient: 'human' },
        }),
        'dev mode recipient=human on direct tool'
      );

      await close();
    });
  });

  describe('4. DryRun PII Scrubbing & Undo RBAC Privilege Escalation Defense', () => {
    it('scrubs detokenized pii_ref input and raw output PII from taac_dry_run diff and summary (0.0 B raw PII)', async () => {
      const reg = new ToolRegistry();
      const piiDryTool: ToolDefinition = {
        id: 'sec.mcp.zatca.preview',
        version: '1.0.0',
        summary: 'Preview ZATCA record over MCP',
        mutates: true,
        policy: { minRole: 'user', requireDryRunBeforeExecute: true },
        input: z.strictObject({
          customer: z.object({
            nationalId: pii(z.string(), { category: 'national_id' }),
          }),
        }),
        output: z.object({
          phone: pii(z.string(), { category: 'phone' }),
          ok: z.boolean(),
        }),
        dryRun: async (input, ctx) => {
          await ctx.computeStateHash(input);
          const inp = input as { customer: { nationalId: string } };
          return {
            canExecute: true,
            summary: `MCP preview for ${inp.customer.nationalId} / ${RAW_PHONE}`,
            diff: {
              before: { phone: RAW_PHONE },
              after: { customer: { nationalId: inp.customer.nationalId }, phone: RAW_PHONE },
              summary: `Notify ${RAW_PHONE} for ${inp.customer.nationalId}`,
            } as never,
            affectedRecords: 1,
            riskLevel: 'low',
            reversible: true,
            preconditionStateHash: 'mcp-state-v1',
          };
        },
        execute: async () => ({
          data: { phone: RAW_PHONE, ok: true },
          undoPayload: {},
        }),
        undo: async () => {},
        goldenTests: [
          {
            name: 'previews mcp record',
            input: { customer: { nationalId: RAW_NATIONAL_ID } },
            expectOutput: (o) => (o as { ok: boolean }).ok === true,
          },
        ],
      };
      await reg.registerTool(piiDryTool);

      const vault = new PiiSessionVault('mcp-dryrun-oracle-vault-secret-2026');
      const handleNid = vault.tokenize(RAW_NATIONAL_ID, 'national_id', 'tenant-sa');
      const rt = createRuntime({
        registry: reg,
        undoLedger: new InMemoryUndoLedger(),
        piiVault: vault,
        systemSecret: 'mcp-dryrun-oracle-system-secret-2026',
        crypto: new WebCryptoProvider(),
      });

      const adapter = createMcpAdapter(rt, {
        mode: 'both',
        piiVault: vault,
        contextFactory: () => ({
          callerId: 'mcp-agent-1',
          callerRole: 'user',
          tenantId: 'tenant-sa',
          recipient: 'mcp',
        }),
      });
      const [ct, st] = InMemoryTransport.createLinkedPair();
      const client = new Client({ name: 'mcp-oracle-test', version: '1.0.0' }, { capabilities: {} });
      await adapter.connect(st);
      await client.connect(ct);

      const dryRes = await client.callTool({
        name: 'taac_dry_run',
        arguments: {
          toolId: 'sec.mcp.zatca.preview',
          input: { customer: { nationalId: handleNid } },
        },
      });
      assert.equal(dryRes.isError, false);
      const rawText = ((dryRes.content as Array<{ text: string }>)[0]?.text) ?? '';
      assert.ok(!rawText.includes(RAW_NATIONAL_ID), '0.0 B raw nationalId in taac_dry_run');
      assert.ok(!rawText.includes(RAW_PHONE), '0.0 B raw phone in taac_dry_run');

      const parsed = JSON.parse(rawText) as {
        dryRunApprovalToken: string;
        summary: string;
        diff: { before: { phone: string }; after: { customer: { nationalId: string }; phone: string } };
      };
      assert.equal(parsed.diff.after.customer.nationalId, handleNid);
      assert.match(parsed.diff.before.phone, /^pii_ref:[a-f0-9]+$/);
      assert.match(parsed.diff.after.phone, /^pii_ref:[a-f0-9]+$/);

      const execRes = await client.callTool({
        name: 'taac_execute',
        arguments: {
          toolId: 'sec.mcp.zatca.preview',
          input: { customer: { nationalId: handleNid } },
          dryRunApprovalToken: parsed.dryRunApprovalToken,
        },
      });
      assert.equal(execRes.isError, false);

      await client.close();
      await adapter.close();
    });

    it('blocks lower-privilege callerRole from calling taac_undo on an admin tool undoToken (403 ERR_RBAC_DENIED)', async () => {
      let currentRole: 'admin' | 'user' = 'admin';
      const { client, close } = await connectMcp({
        contextFactory: () => ({
          callerId: 'shared-mcp-caller',
          callerRole: currentRole,
          tenantId: 'tenant-jeddah-01',
          recipient: 'mcp',
        }),
      });

      const beforeCount = adminRotations;
      const execRes = await client.callTool({
        name: 'taac_execute',
        arguments: { toolId: 'sec.mcp.admin.purge', input: { archiveId: 'arch-99' } },
      });
      assert.equal(execRes.isError, false);
      assert.equal(adminRotations, beforeCount + 1);
      const { undoToken } = JSON.parse(((execRes.content as Array<{ text: string }>)[0]?.text) ?? '{}') as {
        undoToken: string;
      };
      assert.ok(undoToken);

      currentRole = 'user';
      assertRbacDenied(
        await client.callTool({ name: 'taac_undo', arguments: { undoToken } }),
        'user attempting taac_undo on admin undoToken'
      );
      assert.equal(adminRotations, beforeCount + 1, 'Admin state must remain un-reversed');

      currentRole = 'admin';
      const adminUndo = await client.callTool({ name: 'taac_undo', arguments: { undoToken } });
      assert.equal(adminUndo.isError, false);
      assert.equal(adminRotations, beforeCount);

      await close();
    });
  });

  describe('5. CSPRNG Idempotency & Secret Generation', () => {
    it('generates collision-free CSPRNG IDs via randomUUID and getRandomValues fallback', () => {
      const seen = new Set<string>();
      for (let i = 0; i < 64; i++) {
        seen.add(generateCsprngId('idemp'));
      }
      assert.equal(seen.size, 64);

      const origCrypto = globalThis.crypto;
      try {
        Object.defineProperty(globalThis, 'crypto', {
          value: {
            getRandomValues: (arr: Uint8Array) => webcrypto.getRandomValues(arr),
          },
          configurable: true,
          writable: true,
        });
        const hexId = generateCsprngId('idemp');
        assert.match(hexId, /^idemp-[0-9a-f]{32}$/);
      } finally {
        Object.defineProperty(globalThis, 'crypto', {
          value: origCrypto,
          configurable: true,
          writable: true,
        });
      }
    });
  });
});
