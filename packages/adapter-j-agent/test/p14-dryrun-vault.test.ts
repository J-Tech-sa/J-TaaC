/**
 * @j-tech-sa/taac-j-agent — Cold-Worker Multi-Tenant PiiVaultStorePort & Dry-Run RBAC Suite
 *
 * Verifies:
 * 1. Cold ResidentServer / dispatchResidentMessage hydrates pii_ref:<16hex> from PiiVaultStorePort
 *    for verified.tenantId BEFORE tool.dryRun() runs, returning 0.0 B raw PII over UDS.
 * 2. Unknown or cross-tenant pii_ref:<16hex> fails closed with 400 ERR_UNKNOWN_PII_REF
 *    BEFORE context.runtime.dryRun() or tool.dryRun() executes (spyCallCount === 0).
 * 3. Unauthorized role calling dryRun fails closed with 403 ERR_RBAC_DENIED
 *    BEFORE touching PiiVaultStorePort or tool.dryRun() (no handle-existence oracle).
 * 4. Auditor role is permitted on dryRun ONLY when tool policy.minRole === 'auditor'.
 */

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomUUID, webcrypto } from 'node:crypto';
import {
  z,
  defineTool,
  pii,
  createRegistry,
  createRuntime,
  InMemoryUndoLedger,
  PiiSessionVault,
  createInMemoryPiiVaultStore,
  TAAC_ERROR_CODES,
  type PiiVaultStorePort,
} from '@j-tech-sa/taac';
import { NodeCryptoProvider } from '@j-tech-sa/taac/node';
import {
  createResidentServer,
  createResidentClient,
  resolveTaacAppSocketPath,
  createSignedSessionEnvelopeSync,
  dispatchResidentMessage,
} from '../src/index.ts';

if (!globalThis.crypto) {
  (globalThis as Record<string, unknown>).crypto = webcrypto;
}

describe('P14-02: Cold-Worker Dry-Run PiiVaultStorePort Hydration & RBAC Ordering', () => {
  let tmpDir: string;
  let socketPath: string;
  const udsSecret = 'p14-dryrun-vault-uds-secret-key-32bytes!';
  const vaultSecret = 'p14-dryrun-vault-hmac-secret-key-32b!';

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'taac-p14-dryrun-'));
    socketPath = resolveTaacAppSocketPath('p14-dryrun', tmpDir);
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('hydrates pii_ref from PiiVaultStorePort in cold ResidentServer BEFORE tool.dryRun() runs and returns 0.0 B raw PII', async () => {
    const sharedStore = createInMemoryPiiVaultStore();
    const rawNationalId = '1077889900';

    // Warm worker tokenizes PII into sharedStore for tenant-alpha, then exits
    const warmVault = new PiiSessionVault({
      sessionSecret: vaultSecret,
      store: sharedStore,
    });
    const handleAlpha = warmVault.tokenize(rawNationalId, 'national_id', 'tenant-alpha');
    await warmVault.flush();
    assert.match(handleAlpha, /^pii_ref:[a-f0-9]{16}$/);

    // Cold worker starts with empty in-memory RAM cache backed only by sharedStore
    const coldVault = new PiiSessionVault({
      sessionSecret: vaultSecret,
      store: sharedStore,
    });
    assert.equal(coldVault.has(handleAlpha, 'tenant-alpha'), false);

    const observedDryRunInputs: string[] = [];
    const observedExecInputs: string[] = [];
    const citizenDryTool = defineTool({
      id: 'citizen.verifyIdentity',
      version: '1.0.0',
      summary: 'Verify citizen identity',
      mutates: true,
      policy: { minRole: 'team', plane: 'plane-2', requireDryRunBeforeExecute: true },
      input: z
        .object({
          nationalId: pii(z.string().regex(/^1\d{9}$/), {
            category: 'national_id',
            redaction: 'tokenize',
          }),
        })
        .strict(),
      output: z.object({
        verified: z.boolean(),
        nationalId: pii(z.string(), { category: 'national_id', redaction: 'tokenize' }),
      }),
      dryRun: async (input) => {
        observedDryRunInputs.push(input.nationalId);
        const stateHash = createHash('sha256').update(input.nationalId).digest('hex');
        return {
          canExecute: true,
          preconditionStateHash: `nid:${stateHash}`,
          summary: `Verify citizen ${input.nationalId}`,
          diff: { before: null, after: { nationalId: input.nationalId } },
          reversible: true,
        };
      },
      execute: async (input) => {
        observedExecInputs.push(input.nationalId);
        return {
          data: { verified: true, nationalId: input.nationalId },
          undoPayload: { nationalId: input.nationalId },
        };
      },
      undo: async () => {},
      goldenTests: [
        {
          name: 'verify-golden',
          input: { nationalId: '1011223344' },
          mockPorts: () => ({
            computeStateHash: async () =>
              `nid:${createHash('sha256').update('1011223344').digest('hex')}`,
          }),
          expectOutput: (out) => out.verified === true,
          verifyUndo: true,
        },
      ],
    });

    const registry = await createRegistry({ tools: [citizenDryTool] });
    observedDryRunInputs.length = 0;
    observedExecInputs.length = 0;
    const coldRuntime = createRuntime({
      registry,
      undoLedger: new InMemoryUndoLedger(),
      piiVault: coldVault,
      systemSecret: udsSecret,
      crypto: new NodeCryptoProvider(),
      recipient: 'uds',
    });

    const server = await createResidentServer({ runtime: coldRuntime, socketPath, secret: udsSecret });
    const client = await createResidentClient({
      socketPath,
      secret: udsSecret,
      tenantId: 'tenant-alpha',
      callerId: 'agent-cold-1',
      callerRole: 'team',
      plane: 'plane-2',
    });

    try {
      const dryRes = await client.dryRunTool('citizen.verifyIdentity', {
        nationalId: handleAlpha,
      });
      assert.equal(dryRes.ok, true);
      assert.deepEqual(observedDryRunInputs, [rawNationalId]);
      assert.equal(
        JSON.stringify(dryRes).includes(rawNationalId),
        false,
        '0.0 B raw PII must cross UDS on dryRun response'
      );
      assert.match(JSON.stringify(dryRes), /pii_ref:[a-f0-9]{16}/);
      assert.ok(dryRes.dryRunApprovalToken);

      // Subsequent execute with handleAlpha matches inputHash computed from hydrated raw value
      const execRes = await client.executeTool(
        'citizen.verifyIdentity',
        { nationalId: handleAlpha },
        { dryRunApprovalToken: dryRes.dryRunApprovalToken }
      );
      assert.equal(execRes.ok, true);
      assert.deepEqual(observedExecInputs, [rawNationalId]);
      assert.equal(JSON.stringify(execRes).includes(rawNationalId), false);
    } finally {
      await client.close();
      await server.close();
    }
  });

  it('fails closed with 400 ERR_UNKNOWN_PII_REF on unknown or cross-tenant handles BEFORE context.runtime.dryRun() or tool.dryRun() runs', async () => {
    const sharedStore = createInMemoryPiiVaultStore();
    const rawNationalId = '1088990011';

    const warmVault = new PiiSessionVault({
      sessionSecret: vaultSecret,
      store: sharedStore,
    });
    const handleTenantA = warmVault.tokenize(rawNationalId, 'national_id', 'tenant-a');
    await warmVault.flush();

    const coldVault = new PiiSessionVault({
      sessionSecret: vaultSecret,
      store: sharedStore,
    });

    let toolDryRunCalls = 0;
    const targetTool = defineTool({
      id: 'citizen.check',
      version: '1.0.0',
      summary: 'Check citizen record',
      mutates: true,
      policy: { minRole: 'team', plane: 'plane-2' },
      input: z.object({
        nationalId: pii(z.string().regex(/^1\d{9}$/), {
          category: 'national_id',
          redaction: 'tokenize',
        }),
      }),
      output: z.object({ ok: z.boolean() }),
      dryRun: async (input) => {
        toolDryRunCalls++;
        const stateHash = createHash('sha256').update(input.nationalId).digest('hex');
        return {
          canExecute: true,
          preconditionStateHash: `h:${stateHash}`,
          summary: `Checking citizen ${input.nationalId}`,
          diff: { before: null, after: { nationalId: input.nationalId } },
          reversible: true,
        };
      },
      execute: async () => ({ data: { ok: true }, undoPayload: {} }),
      undo: async () => {},
      goldenTests: [
        {
          name: 'check-golden',
          input: { nationalId: '1011223344' },
          mockPorts: () => ({
            computeStateHash: async () =>
              `h:${createHash('sha256').update('1011223344').digest('hex')}`,
          }),
          expectOutput: (out) => out.ok === true,
          verifyUndo: true,
        },
      ],
    });

    const registry = await createRegistry({ tools: [targetTool] });
    toolDryRunCalls = 0; // Reset boot-time goldenTest count before measuring dispatch calls
    const baseRuntime = createRuntime({
      registry,
      undoLedger: new InMemoryUndoLedger(),
      piiVault: coldVault,
      systemSecret: udsSecret,
      crypto: new NodeCryptoProvider(),
      recipient: 'uds',
    });

    let runtimeDryRunCalls = 0;
    const spiedRuntime = Object.create(baseRuntime) as typeof baseRuntime;
    spiedRuntime.dryRun = async (...args: Parameters<typeof baseRuntime.dryRun>) => {
      runtimeDryRunCalls++;
      return baseRuntime.dryRun(...args);
    };

    const mkMsg = (tenantId: string, nationalIdHandle: string) => {
      const now = Date.now();
      return {
        id: randomUUID(),
        type: 'dispatch' as const,
        action: 'dryRun' as const,
        toolId: 'citizen.check',
        plane: 'plane-2' as const,
        args: { nationalId: nationalIdHandle },
        envelope: createSignedSessionEnvelopeSync(
          {
            sessionId: `sess-${tenantId}`,
            tenantId,
            callerId: 'op-1',
            callerRole: 'team',
            plane: 'plane-2',
            iat: now,
            exp: now + 30_000,
            nonce: randomUUID(),
          },
          udsSecret
        ),
      };
    };

    // 1. Unknown pii_ref handle fails BEFORE runtime.dryRun or tool.dryRun runs
    const unknownRes = await dispatchResidentMessage(
      mkMsg('tenant-a', 'pii_ref:0000111122223333'),
      { runtime: spiedRuntime, secret: udsSecret }
    );
    assert.equal(unknownRes.ok, false);
    assert.equal(unknownRes.error?.code, TAAC_ERROR_CODES.ERR_UNKNOWN_PII_REF);
    assert.equal(unknownRes.error?.status, 400);
    assert.match(unknownRes.error?.message ?? '', /Unknown or (?:evicted|expired) PII reference handle/);
    assert.equal(runtimeDryRunCalls, 0);
    assert.equal(toolDryRunCalls, 0);

    // 2. Cross-tenant pii_ref handle (tenant-b probing tenant-a handle) fails BEFORE runtime.dryRun or tool.dryRun
    const crossTenantRes = await dispatchResidentMessage(
      mkMsg('tenant-b', handleTenantA),
      { runtime: spiedRuntime, secret: udsSecret }
    );
    assert.equal(crossTenantRes.ok, false);
    assert.equal(crossTenantRes.error?.code, TAAC_ERROR_CODES.ERR_UNKNOWN_PII_REF);
    assert.equal(crossTenantRes.error?.status, 400);
    assert.equal(runtimeDryRunCalls, 0);
    assert.equal(toolDryRunCalls, 0);

    // 3. Valid tenant-a request succeeds cleanly
    const validRes = await dispatchResidentMessage(
      mkMsg('tenant-a', handleTenantA),
      { runtime: spiedRuntime, secret: udsSecret }
    );
    assert.equal(validRes.ok, true);
    assert.equal(runtimeDryRunCalls, 1);
    assert.equal(toolDryRunCalls, 1);
    assert.equal(JSON.stringify(validRes).includes(rawNationalId), false);
  });

  it('enforces dryRun RBAC BEFORE touching PiiVaultStorePort and allows auditor dryRun only on minRole=auditor tools', async () => {
    let storeGetCalls = 0;
    const baseStore = createInMemoryPiiVaultStore();
    const spiedStore: PiiVaultStorePort = {
      async get(handle: string) {
        storeGetCalls++;
        return baseStore.get(handle);
      },
      set: (handle, entry) => baseStore.set(handle, entry),
    };

    const warmVault = new PiiSessionVault({
      sessionSecret: vaultSecret,
      store: baseStore,
    });
    const rawId = '1055443322';
    const handle = warmVault.tokenize(rawId, 'national_id', 'tenant-rbac');
    await warmVault.flush();

    const coldVault = new PiiSessionVault({
      sessionSecret: vaultSecret,
      store: spiedStore,
    });

    let userToolDryCalls = 0;
    const userTool = defineTool({
      id: 'citizen.userPreview',
      version: '1.0.0',
      summary: 'User-role preview tool',
      mutates: false,
      policy: { minRole: 'user', plane: 'plane-3' },
      input: z.object({
        nationalId: pii(z.string(), { category: 'national_id', redaction: 'tokenize' }),
      }),
      output: z.object({ ok: z.boolean() }),
      dryRun: async () => {
        userToolDryCalls++;
        return { canExecute: true, preconditionStateHash: 'u1', diff: null };
      },
      execute: async () => ({ data: { ok: true } }),
      goldenTests: [{ name: 'u-gt', input: { nationalId: '1011223344' }, expectOutput: () => true }],
    });

    let auditorToolDryCalls = 0;
    const auditorTool = defineTool({
      id: 'citizen.auditorPreview',
      version: '1.0.0',
      summary: 'Auditor-role preview tool',
      mutates: false,
      policy: { minRole: 'auditor', plane: 'plane-3' },
      input: z.object({
        nationalId: pii(z.string(), { category: 'national_id', redaction: 'tokenize' }),
      }),
      output: z.object({ ok: z.boolean() }),
      dryRun: async (input) => {
        auditorToolDryCalls++;
        return {
          canExecute: true,
          preconditionStateHash: 'a1',
          diff: { before: null, after: { nationalId: input.nationalId } },
        };
      },
      execute: async () => ({ data: { ok: true } }),
      goldenTests: [{ name: 'a-gt', input: { nationalId: '1011223344' }, expectOutput: () => true }],
    });

    const registry = await createRegistry({ tools: [userTool, auditorTool] });
    const runtime = createRuntime({
      registry,
      piiVault: coldVault,
      systemSecret: udsSecret,
      crypto: new NodeCryptoProvider(),
      recipient: 'uds',
    });

    const mkAuditorDryRun = (toolId: string, handleArg: string) => {
      const now = Date.now();
      return {
        id: randomUUID(),
        type: 'dispatch' as const,
        action: 'dryRun' as const,
        toolId,
        plane: 'plane-3' as const,
        args: { nationalId: handleArg },
        envelope: createSignedSessionEnvelopeSync(
          {
            sessionId: 'sess-auditor',
            tenantId: 'tenant-rbac',
            callerId: 'auditor-1',
            callerRole: 'auditor',
            plane: 'plane-3',
            iat: now,
            exp: now + 30_000,
            nonce: randomUUID(),
          },
          udsSecret
        ),
      };
    };

    // 1. Auditor probing minRole:'user' tool with pii_ref fails 403 ERR_RBAC_DENIED BEFORE store.get() runs
    const deniedRes = await dispatchResidentMessage(
      mkAuditorDryRun('citizen.userPreview', handle),
      { runtime, secret: udsSecret }
    );
    assert.equal(deniedRes.ok, false);
    assert.equal(deniedRes.error?.code, TAAC_ERROR_CODES.ERR_RBAC_DENIED);
    assert.equal(deniedRes.error?.status, 403);
    assert.equal(storeGetCalls, 0);
    assert.equal(userToolDryCalls, 0);

    // 2. Auditor calling dryRun on minRole:'auditor' tool succeeds cleanly and hydrates from store
    const allowedRes = await dispatchResidentMessage(
      mkAuditorDryRun('citizen.auditorPreview', handle),
      { runtime, secret: udsSecret }
    );
    assert.equal(allowedRes.ok, true);
    assert.equal(storeGetCalls, 1);
    assert.equal(auditorToolDryCalls, 1);
    assert.equal(JSON.stringify(allowedRes).includes(rawId), false);
  });
});
