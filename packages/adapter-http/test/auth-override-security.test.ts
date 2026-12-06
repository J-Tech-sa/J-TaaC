/**
 * @j-tech-sa/taac-http — Authoritative Context & Claim Override Security Suite
 *
 * Behavioral verification proving:
 * 1. Authoritative contextFactory blocks header/body role, tenant, recipient, and callerId overrides with 403 ERR_RBAC_DENIED.
 * 2. Default locked-down mode (contextFactory absent, allowUnverifiedClaimsForDev: false) blocks all unverified claim headers/body fields with 403 ERR_RBAC_DENIED.
 * 3. X-Recipient: human spoofing never leaks raw or human-masked PII (0.0 B PII exposure).
 * 4. CSPRNG idempotency generation produces unique cryptographic IDs (both randomUUID and getRandomValues paths).
 */

import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';

if (!globalThis.crypto || !(globalThis.crypto as unknown as { subtle?: unknown }).subtle) {
  (globalThis as unknown as { crypto: Crypto }).crypto = webcrypto as unknown as Crypto;
}

import { z } from 'zod';
import {
  ToolRegistry,
  createRuntime,
  InMemoryUndoLedger,
  PiiSessionVault,
  WebCryptoProvider,
  TAAC_ERROR_CODES,
  pii,
  generateCsprngId,
  type ToolDefinition,
  type Runtime,
} from '@j-tech-sa/taac';
import { createHttpAdapter } from '../src/index.ts';

describe('HTTP Adapter — Privilege, Tenant & Recipient Override Security', () => {
  let runtime: Runtime;
  let adminMutations = 0;
  let observedContexts: Array<{ tenantId: string; callerId: string; callerRole: string }> = [];

  const RAW_NATIONAL_ID = '1088776655';
  const RAW_IBAN = 'SA4420000001234567891234';

  const adminVaultTool: ToolDefinition = {
    id: 'sec.admin.vault.rotate',
    version: '1.0.0',
    summary: 'Rotate sovereign master key (admin only)',
    mutates: true,
    policy: { minRole: 'admin' },
    input: z.strictObject({ keyVersion: z.number().int().positive() }),
    output: z.object({ rotated: z.boolean(), keyVersion: z.number() }),
    dryRun: async (input) => {
      const inp = input as { keyVersion: number };
      return {
        canExecute: true,
        diff: { before: { keyVersion: inp.keyVersion - 1 }, after: { keyVersion: inp.keyVersion }, summary: 'Rotate key' },
        affectedRecords: 1,
        riskLevel: 'high',
        reversible: true,
        preconditionStateHash: 'vault-v1',
      };
    },
    execute: async (input) => {
      const inp = input as { keyVersion: number };
      adminMutations += 1;
      return {
        data: { rotated: true, keyVersion: inp.keyVersion },
        undoPayload: { prevVersion: inp.keyVersion - 1 },
      };
    },
    undo: async () => {
      adminMutations -= 1;
    },
    goldenTests: [
      {
        name: 'rotates key',
        input: { keyVersion: 2 },
        expectOutput: (o) => (o as { rotated: boolean }).rotated === true,
      },
    ],
  };

  const citizenPiiTool: ToolDefinition = {
    id: 'sec.citizen.lookup',
    version: '1.0.0',
    summary: 'Lookup citizen profile with Saudi PDPL protected fields',
    mutates: true,
    policy: { minRole: 'user' },
    input: z.strictObject({ queryId: z.string().min(1) }),
    output: z.object({
      tenantId: z.string(),
      callerId: z.string(),
      callerRole: z.string(),
      nationalId: pii(z.string(), { category: 'national_id' }),
      iban: pii(z.string(), { category: 'saudi_iban' }),
    }),
    dryRun: async () => ({
      canExecute: true,
      diff: { before: null, after: { lookedUp: true }, summary: 'Audit lookup' },
      affectedRecords: 1,
      riskLevel: 'low',
      reversible: true,
      preconditionStateHash: 'citizen-v1',
    }),
    execute: async (_input, ctx) => {
      observedContexts.push({
        tenantId: ctx.tenantId,
        callerId: ctx.callerId,
        callerRole: ctx.callerRole,
      });
      return {
        data: {
          tenantId: ctx.tenantId,
          callerId: ctx.callerId,
          callerRole: ctx.callerRole,
          nationalId: RAW_NATIONAL_ID,
          iban: RAW_IBAN,
        },
        undoPayload: { queryId: 'q1' },
      };
    },
    undo: async () => {},
    goldenTests: [
      {
        name: 'returns citizen record',
        input: { queryId: 'q-100' },
        expectOutput: (o) => typeof (o as { nationalId: string }).nationalId === 'string',
      },
    ],
  };

  before(async () => {
    const registry = new ToolRegistry();
    await registry.registerTool(adminVaultTool);
    await registry.registerTool(citizenPiiTool);

    adminMutations = 0;
    observedContexts = [];

    runtime = createRuntime({
      registry,
      undoLedger: new InMemoryUndoLedger(),
      piiVault: new PiiSessionVault('http-auth-security-vault-secret-2026-prod'),
      systemSecret: 'http-auth-security-system-secret-2026-prod',
      crypto: new WebCryptoProvider(),
    });
  });

  describe('1. Authoritative contextFactory Enforcement', () => {
    it('fails closed with 403 ERR_RBAC_DENIED on X-Caller-Role, X-Tenant-Id, X-Recipient, and X-Caller-Id header spoofing', async () => {
      const app = createHttpAdapter(runtime, {
        basePath: '/taac',
        contextFactory: () => ({
          callerId: 'verified-user-42',
          callerRole: 'user',
          tenantId: 'tenant-riyadh-01',
          recipient: 'ai',
        }),
      });

      const headerAttacks: Array<{ name: string; headers: Record<string, string> }> = [
        { name: 'X-Caller-Role escalation to admin', headers: { 'x-caller-role': 'admin' } },
        { name: 'X-Role alias escalation to admin', headers: { 'x-role': 'admin' } },
        { name: 'X-Tenant-Id cross-tenant switch', headers: { 'x-tenant-id': 'tenant-evil-99' } },
        { name: 'X-Taac-Tenant-Id alias switch', headers: { 'x-taac-tenant-id': 'tenant-evil-99' } },
        { name: 'X-Recipient human PII unmasking spoof', headers: { 'x-recipient': 'human' } },
        { name: 'X-Taac-Recipient alias human spoof', headers: { 'x-taac-recipient': 'human' } },
        { name: 'X-Caller-Id impersonation', headers: { 'x-caller-id': 'ceo-impersonation' } },
        { name: 'X-User-Id alias impersonation', headers: { 'x-user-id': 'ceo-impersonation' } },
      ];

      const mutationsBefore = adminMutations;

      for (const attack of headerAttacks) {
        // Test against /catalog
        const catRes = await app.request('/taac/catalog', {
          method: 'GET',
          headers: attack.headers,
        });
        assert.equal(catRes.status, 403, `${attack.name} on /catalog must return 403`);
        const catErr = (await catRes.json()) as { error: { code: string } };
        assert.equal(catErr.error.code, TAAC_ERROR_CODES.ERR_RBAC_DENIED);

        // Test against /dry-run
        const dryRes = await app.request('/taac/tools/sec.citizen.lookup/dry-run', {
          method: 'POST',
          headers: { 'content-type': 'application/json', ...attack.headers },
          body: JSON.stringify({ queryId: 'cit-1' }),
        });
        assert.equal(dryRes.status, 403, `${attack.name} on /dry-run must return 403`);
        assert.equal(((await dryRes.json()) as { error: { code: string } }).error.code, TAAC_ERROR_CODES.ERR_RBAC_DENIED);

        // Test against /execute (both admin tool and PII tool)
        const execAdminRes = await app.request('/taac/tools/sec.admin.vault.rotate/execute', {
          method: 'POST',
          headers: { 'content-type': 'application/json', ...attack.headers },
          body: JSON.stringify({ keyVersion: 99 }),
        });
        assert.equal(execAdminRes.status, 403, `${attack.name} on admin /execute must return 403`);
        assert.equal(((await execAdminRes.json()) as { error: { code: string } }).error.code, TAAC_ERROR_CODES.ERR_RBAC_DENIED);

        const execPiiRes = await app.request('/taac/tools/sec.citizen.lookup/execute', {
          method: 'POST',
          headers: { 'content-type': 'application/json', ...attack.headers },
          body: JSON.stringify({ queryId: 'cit-1' }),
        });
        assert.equal(execPiiRes.status, 403, `${attack.name} on PII /execute must return 403`);
        const rawText = await execPiiRes.text();
        assert.ok(!rawText.includes(RAW_NATIONAL_ID), '0.0 B raw nationalId on rejected spoof');
        assert.ok(!rawText.includes(RAW_IBAN), '0.0 B raw IBAN on rejected spoof');

        // Test against /undo
        const undoRes = await app.request('/taac/undo', {
          method: 'POST',
          headers: { 'content-type': 'application/json', ...attack.headers },
          body: JSON.stringify({ undoToken: 'tok-any' }),
        });
        assert.equal(undoRes.status, 403, `${attack.name} on /undo must return 403`);
        assert.equal(((await undoRes.json()) as { error: { code: string } }).error.code, TAAC_ERROR_CODES.ERR_RBAC_DENIED);
      }

      assert.equal(adminMutations, mutationsBefore, 'Zero admin mutations may occur during spoofing attempts');
    });

    it('fails closed with 403 ERR_RBAC_DENIED on request body and envelope identity overrides', async () => {
      const app = createHttpAdapter(runtime, {
        basePath: '/taac',
        contextFactory: () => ({
          callerId: 'verified-user-42',
          callerRole: 'user',
          tenantId: 'tenant-riyadh-01',
          recipient: 'ai',
        }),
      });

      const bodyPayloads: unknown[] = [
        { queryId: 'q1', callerRole: 'admin' },
        { queryId: 'q1', tenantId: 'other-tenant' },
        { queryId: 'q1', recipient: 'human' },
        { queryId: 'q1', callerId: 'other-caller' },
        { dryRunApprovalToken: 'tok', callerRole: 'admin', input: { queryId: 'q1' } },
        { dryRunApprovalToken: 'tok', input: { queryId: 'q1', recipient: 'human' } },
      ];

      for (const payload of bodyPayloads) {
        const res = await app.request('/taac/tools/sec.citizen.lookup/execute', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload),
        });
        assert.equal(res.status, 403);
        const body = (await res.json()) as { error: { code: string } };
        assert.equal(body.error.code, TAAC_ERROR_CODES.ERR_RBAC_DENIED);
      }

      // Legitimate call with zero spoofed claims succeeds with authoritative context & tokenized PII
      const okRes = await app.request('/taac/tools/sec.citizen.lookup/execute', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ queryId: 'clean-1' }),
      });
      assert.equal(okRes.status, 200);
      const receipt = (await okRes.json()) as {
        data: { tenantId: string; callerId: string; callerRole: string; nationalId: string; iban: string };
      };
      assert.equal(receipt.data.tenantId, 'tenant-riyadh-01');
      assert.equal(receipt.data.callerId, 'verified-user-42');
      assert.equal(receipt.data.callerRole, 'user');
      assert.match(receipt.data.nationalId, /^pii_ref:[a-f0-9]+$/);
      assert.match(receipt.data.iban, /^pii_ref:[a-f0-9]+$/);
    });
  });

  describe('2. Default Locked-Down Mode (contextFactory Absent, allowUnverifiedClaimsForDev Default false)', () => {
    it('rejects all unverified claim headers and body claims with 403 ERR_RBAC_DENIED while allowing clean least-privilege calls', async () => {
      const app = createHttpAdapter(runtime, { basePath: '/taac' });

      const unverifiedHeaders: Array<Record<string, string>> = [
        { 'x-caller-role': 'admin' },
        { 'x-caller-role': 'user' },
        { 'x-tenant-id': 'other' },
        { 'x-recipient': 'human' },
        { 'x-caller-id': 'spoofed-id' },
      ];

      for (const hdrs of unverifiedHeaders) {
        const res = await app.request('/taac/tools/sec.citizen.lookup/execute', {
          method: 'POST',
          headers: { 'content-type': 'application/json', ...hdrs },
          body: JSON.stringify({ queryId: 'q-locked' }),
        });
        assert.equal(res.status, 403);
        const err = (await res.json()) as { error: { code: string } };
        assert.equal(err.error.code, TAAC_ERROR_CODES.ERR_RBAC_DENIED);
      }

      // Body override when contextFactory is absent also fails closed with 403 ERR_RBAC_DENIED
      const bodySpoof = await app.request('/taac/tools/sec.citizen.lookup/execute', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ queryId: 'q-locked', callerRole: 'admin' }),
      });
      assert.equal(bodySpoof.status, 403);
      assert.equal(((await bodySpoof.json()) as { error: { code: string } }).error.code, TAAC_ERROR_CODES.ERR_RBAC_DENIED);

      // Clean request with zero claim headers runs with least-privilege defaults ('user', 'default', 'anonymous', 'ai')
      const adminAttempt = await app.request('/taac/tools/sec.admin.vault.rotate/execute', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ keyVersion: 5 }),
      });
      assert.equal(adminAttempt.status, 403);
      assert.equal(((await adminAttempt.json()) as { error: { code: string } }).error.code, TAAC_ERROR_CODES.ERR_RBAC_DENIED);

      const userClean = await app.request('/taac/tools/sec.citizen.lookup/execute', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ queryId: 'q-clean' }),
      });
      assert.equal(userClean.status, 200);
      const data = ((await userClean.json()) as {
        data: { tenantId: string; callerId: string; callerRole: string; nationalId: string };
      }).data;
      assert.equal(data.callerRole, 'user');
      assert.equal(data.tenantId, 'default');
      assert.equal(data.callerId, 'anonymous');
      assert.match(data.nationalId, /^pii_ref:[a-f0-9]+$/);
    });
  });

  describe('3. DryRun PII Scrubbing, Undo RBAC Enforcement & Default State Hash', () => {
    it('scrubs detokenized pii_ref input and raw output PII from POST /dry-run diff and summary (0.0 B raw PII)', async () => {
      const reg = new ToolRegistry();
      let liveHash = 'invoice-state-v1';
      const piiDryRunTool: ToolDefinition = {
        id: 'sec.http.zatca.preview',
        version: '1.0.0',
        summary: 'Preview ZATCA invoice with input & output PII',
        mutates: true,
        policy: { minRole: 'user', requireDryRunBeforeExecute: true },
        input: z.strictObject({
          customer: z.object({
            nationalId: pii(z.string(), { category: 'national_id' }),
          }),
        }),
        output: z.object({
          iban: pii(z.string(), { category: 'saudi_iban' }),
          issued: z.boolean(),
        }),
        dryRun: async (input, ctx) => {
          // Also exercise re-entrancy guard if tool invokes ctx.computeStateHash inside dryRun
          await ctx.computeStateHash(input);
          const inp = input as { customer: { nationalId: string } };
          return {
            canExecute: true,
            summary: `Previewing invoice for ${inp.customer.nationalId} settling to ${RAW_IBAN}`,
            diff: {
              before: { iban: RAW_IBAN },
              after: { customer: { nationalId: inp.customer.nationalId }, iban: RAW_IBAN },
              summary: `Customer ${inp.customer.nationalId} settling to ${RAW_IBAN}`,
            } as never,
            affectedRecords: 1,
            riskLevel: 'medium',
            reversible: true,
            preconditionStateHash: liveHash,
          };
        },
        execute: async () => ({
          data: { iban: RAW_IBAN, issued: true },
          undoPayload: { reverted: true },
        }),
        undo: async () => {},
        goldenTests: [
          {
            name: 'issues previewable invoice',
            input: { customer: { nationalId: RAW_NATIONAL_ID } },
            expectOutput: (o) => (o as { issued: boolean }).issued === true,
          },
        ],
      };
      await reg.registerTool(piiDryRunTool);

      const vault = new PiiSessionVault('http-dryrun-oracle-vault-secret-2026');
      const handleNid = vault.tokenize(RAW_NATIONAL_ID, 'national_id', 'tenant-sa');
      const rt = createRuntime({
        registry: reg,
        undoLedger: new InMemoryUndoLedger(),
        piiVault: vault,
        systemSecret: 'http-dryrun-oracle-system-secret-2026',
        crypto: new WebCryptoProvider(),
      });

      const app = createHttpAdapter(rt, {
        basePath: '/taac',
        contextFactory: () => ({
          callerId: 'agent-1',
          callerRole: 'user',
          tenantId: 'tenant-sa',
          recipient: 'ai',
        }),
      });

      const dryRes = await app.request('/taac/tools/sec.http.zatca.preview/dry-run', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ customer: { nationalId: handleNid } }),
      });
      assert.equal(dryRes.status, 200);
      const rawDryText = await dryRes.text();
      assert.ok(!rawDryText.includes(RAW_NATIONAL_ID), '0.0 B raw nationalId in dryRun response');
      assert.ok(!rawDryText.includes(RAW_IBAN), '0.0 B raw IBAN in dryRun response');

      const dryReceipt = JSON.parse(rawDryText) as {
        dryRunApprovalToken: string;
        summary: string;
        diff: { before: { iban: string }; after: { customer: { nationalId: string }; iban: string }; summary: string };
      };
      assert.equal(dryReceipt.diff.after.customer.nationalId, handleNid);
      assert.match(dryReceipt.diff.before.iban, /^pii_ref:[a-f0-9]+$/);
      assert.match(dryReceipt.diff.after.iban, /^pii_ref:[a-f0-9]+$/);
      assert.ok(dryReceipt.summary.includes(handleNid));

      // Verify defaultStateHash succeeds on POST /execute without options.computeStateHash
      const execOk = await app.request('/taac/tools/sec.http.zatca.preview/execute', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-dryrun-approval-token': dryReceipt.dryRunApprovalToken,
        },
        body: JSON.stringify({ customer: { nationalId: handleNid } }),
      });
      assert.equal(execOk.status, 200);

      // Verify real TOCTOU state drift still fails closed with 409 ERR_DRYRUN_STATE_DRIFT
      liveHash = 'invoice-state-v2-drifted';
      const execDrift = await app.request('/taac/tools/sec.http.zatca.preview/execute', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-dryrun-approval-token': dryReceipt.dryRunApprovalToken,
        },
        body: JSON.stringify({ customer: { nationalId: handleNid } }),
      });
      assert.equal(execDrift.status, 409);
      assert.equal(((await execDrift.json()) as { error: { code: string } }).error.code, TAAC_ERROR_CODES.ERR_DRYRUN_STATE_DRIFT);
    });

    it('blocks lower-privilege callerRole from undoing an admin tool mutation (403 ERR_RBAC_DENIED)', async () => {
      let activeRole: 'admin' | 'user' = 'admin';
      const app = createHttpAdapter(runtime, {
        basePath: '/taac',
        contextFactory: () => ({
          callerId: 'shared-caller-1',
          callerRole: activeRole,
          tenantId: 'tenant-riyadh-01',
          recipient: 'ai',
        }),
      });

      const beforeCount = adminMutations;
      const execRes = await app.request('/taac/tools/sec.admin.vault.rotate/execute', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ keyVersion: 7 }),
      });
      assert.equal(execRes.status, 200);
      assert.equal(adminMutations, beforeCount + 1);
      const { undoToken } = (await execRes.json()) as { undoToken: string };
      assert.ok(undoToken);

      // Downgrade session role to 'user' in same tenant and attempt undo on both routes
      activeRole = 'user';
      for (const path of ['/taac/undo', '/taac/tools/sec.admin.vault.rotate/undo']) {
        const undoAttempt = await app.request(path, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ undoToken }),
        });
        assert.equal(undoAttempt.status, 403);
        assert.equal(((await undoAttempt.json()) as { error: { code: string } }).error.code, TAAC_ERROR_CODES.ERR_RBAC_DENIED);
      }
      assert.equal(adminMutations, beforeCount + 1, 'Admin mutation must remain intact');

      // Restore 'admin' role and confirm undoToken is still ACTIVE and succeeds
      activeRole = 'admin';
      const adminUndo = await app.request('/taac/undo', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ undoToken }),
      });
      assert.equal(adminUndo.status, 200);
      assert.equal(adminMutations, beforeCount);
    });
  });

  describe('4. CSPRNG Idempotency Generation', () => {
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
