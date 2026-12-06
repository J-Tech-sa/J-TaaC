import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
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
import {
  createResidentServer,
  createResidentClient,
  createSignedSessionEnvelopeSync,
  resolveTaacAppSocketPath,
} from '../src/index.ts';

describe('J-TaaC v0.2.0 Mode 0660 UDS Adapter Enhancements', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'j-taac-v02-uds-'));
  after(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('propagates RuntimeOptions.ports, createCanonicalStateHasher, and requiresStepUp over Mode 0660 UDS without tool.ports', async () => {
    const secret = 'uds-v02-test-secret-key-64-bytes-long-for-hmac-sha256-signing!!';
    let currentTag = 'v1.0.0';
    const consumedTotp = new Set<string>();

    // Tool does NOT attach `ports` directly onto the ToolDefinition
    const udsCutoverTool = defineTool({
      id: 'release.udsCutover',
      version: '1.0.0',
      summary: 'UDS release cutover with step-up.',
      mutates: true,
      policy: {
        minRole: 'team',
        plane: 'plane-2',
        requireDryRunBeforeExecute: true,
        requiresStepUp: true,
        stepUpReason: 'UDS release cutover requires TOTP step-up',
      },
      input: z.object({
        nextTag: z.string(),
        totpCode: z.string().optional(),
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
          name: 'cuts over and rolls back over UDS',
          input: { nextTag: 'v2.0.0', totpCode: '112233' },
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

    const registry = await createRegistry({ tools: [udsCutoverTool] });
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
      verifyStepUp: ({ input }) => {
        if (!input.totpCode || input.totpCode !== '778899' || consumedTotp.has(input.totpCode)) {
          throw TaacError.rbacDenied('Invalid or replayed UDS TOTP code');
        }
        consumedTotp.add(input.totpCode);
      },
    });

    const socketPath = resolveTaacAppSocketPath('v02-test', tmpDir);
    const server = await createResidentServer({
      runtime,
      socketPath,
      secret,
    });

    const client = await createResidentClient({
      socketPath,
      secret,
      tenantId: 'tenant-uds-01',
      callerId: 'uds-admin-01',
      callerRole: 'admin',
      plane: 'plane-2',
    });

    try {
      const makeEnvelope = () => {
        const now = Date.now();
        return createSignedSessionEnvelopeSync(
          {
            sessionId: 'sess-uds-v02',
            tenantId: 'tenant-uds-01',
            callerId: 'uds-admin-01',
            callerRole: 'admin',
            plane: 'plane-2',
            iat: now,
            exp: now + 30_000,
            nonce: `nonce-${now}-${Math.random().toString(36).slice(2)}`,
          },
          secret
        );
      };

      // 1. Dry-run over UDS succeeds using RuntimeOptions.ports + createCanonicalStateHasher
      const dryRes = await client.send({
        id: 'req-dry-1',
        type: 'dispatch',
        action: 'dryRun',
        toolId: 'release.udsCutover',
        plane: 'plane-2',
        args: { nextTag: 'v2.0.0', totpCode: '778899' },
        envelope: makeEnvelope(),
      });
      assert.equal(dryRes.ok, true);
      assert.ok(dryRes.dryRunApprovalToken);

      // 2. Concurrent store drift before execute fails closed with 409 ERR_DRYRUN_STATE_DRIFT
      currentTag = 'v1.1.0-drifted';
      const driftRes = await client.send({
        id: 'req-exec-drift',
        type: 'dispatch',
        action: 'execute',
        toolId: 'release.udsCutover',
        plane: 'plane-2',
        dryRunApprovalToken: dryRes.dryRunApprovalToken,
        args: { nextTag: 'v2.0.0', totpCode: '778899' },
        envelope: makeEnvelope(),
      });
      assert.equal(driftRes.ok, false);
      assert.equal(driftRes.error?.code, TAAC_ERROR_CODES.ERR_DRYRUN_STATE_DRIFT);
      assert.equal(driftRes.error?.status, 409);

      // 3. Fresh dry-run + execute without valid TOTP fails closed with 403 ERR_RBAC_DENIED
      const dryResNoTotp = await client.send({
        id: 'req-dry-no-totp',
        type: 'dispatch',
        action: 'dryRun',
        toolId: 'release.udsCutover',
        plane: 'plane-2',
        args: { nextTag: 'v2.0.0' },
        envelope: makeEnvelope(),
      });
      const noTotpExec = await client.send({
        id: 'req-exec-no-totp',
        type: 'dispatch',
        action: 'execute',
        toolId: 'release.udsCutover',
        plane: 'plane-2',
        dryRunApprovalToken: dryResNoTotp.dryRunApprovalToken,
        args: { nextTag: 'v2.0.0' },
        envelope: makeEnvelope(),
      });
      assert.equal(noTotpExec.ok, false);
      assert.equal(noTotpExec.error?.code, TAAC_ERROR_CODES.ERR_RBAC_DENIED);

      // 4. Fresh dry-run + valid TOTP succeeds, and undo rolls back via RuntimeOptions.ports
      const dryResValid = await client.send({
        id: 'req-dry-valid',
        type: 'dispatch',
        action: 'dryRun',
        toolId: 'release.udsCutover',
        plane: 'plane-2',
        args: { nextTag: 'v2.0.0', totpCode: '778899' },
        envelope: makeEnvelope(),
      });
      const execRes = await client.send({
        id: 'req-exec-valid',
        type: 'dispatch',
        action: 'execute',
        toolId: 'release.udsCutover',
        plane: 'plane-2',
        dryRunApprovalToken: dryResValid.dryRunApprovalToken,
        args: { nextTag: 'v2.0.0', totpCode: '778899' },
        envelope: makeEnvelope(),
      });
      assert.equal(execRes.ok, true);
      assert.equal(currentTag, 'v2.0.0');
      assert.ok(execRes.receipt?.undoToken);

      const undoRes = await client.send({
        id: 'req-undo-valid',
        type: 'dispatch',
        action: 'undo',
        undoToken: execRes.receipt!.undoToken,
        plane: 'plane-2',
        envelope: makeEnvelope(),
      });
      assert.equal(undoRes.ok, true);
      assert.equal(currentTag, 'v1.1.0-drifted');
    } finally {
      await client.close();
      await server.close();
    }
  });

  it('scrubs raw PII from Mode 0660 UDS error responses (0.0 B raw PII over wire)', async () => {
    const secret = 'uds-v02-test-secret-key-64-bytes-long-for-hmac-sha256-signing!!';
    const conflictTool = defineTool({
      id: 'citizen.udsConflict',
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
            `UDS conflict on nationalId '${input.nationalId}'`,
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
    const socketPath = resolveTaacAppSocketPath('pii-err-test', tmpDir);
    const server = await createResidentServer({ runtime, secret, socketPath });
    let client: Awaited<ReturnType<typeof createResidentClient>> | undefined;

    try {
      client = await createResidentClient({
        socketPath,
        secret,
        tenantId: 'default',
        callerId: 'agent-1',
        callerRole: 'user',
        plane: 'plane-3',
      });
      const now = Date.now();
      const rawId = '1066554433';
      const errRes = await client.send({
        id: 'req-pii-err',
        type: 'dispatch',
        action: 'execute',
        toolId: 'citizen.udsConflict',
        plane: 'plane-3',
        args: { nationalId: rawId },
        envelope: createSignedSessionEnvelopeSync(
          {
            sessionId: 'sess-uds-pii-err',
            tenantId: 'default',
            callerId: 'agent-1',
            callerRole: 'user',
            plane: 'plane-3',
            iat: now,
            exp: now + 30_000,
            nonce: `nonce-${now}-${Math.random().toString(36).slice(2)}`,
          },
          secret
        ),
      });
      assert.equal(errRes.ok, false);
      const wireErr = JSON.stringify(errRes.error);
      assert.equal(wireErr.includes(rawId), false);
      assert.match(wireErr, /pii_ref:[0-9a-f]{16}/);
    } finally {
      await client?.close();
      await server.close();
    }
  });

  it('propagates resident server piiVault into UDS undo so tool.undo restores raw PII in RAM even when runtime.piiVault is unset', async () => {
    const { PiiSessionVault } = await import('@j-tech-sa/taac');
    const secret = 'uds-v02-undo-vault-secret-key-64-bytes-long-for-hmac-sha256-test!';
    let restoredInUndo = '';
    let activeNationalId = '';
    const restoreTool = defineTool({
      id: 'citizen.udsRestoreUndo',
      version: '1.0.0',
      summary: 'Verifies UDS undo restores pii_ref in RAM.',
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
    const serverVault = new PiiSessionVault('e'.repeat(64));
    const socketPath = resolveTaacAppSocketPath('pii-undo-restore', tmpDir);
    const server = await createResidentServer({ runtime, secret, socketPath, piiVault: serverVault });
    let client: Awaited<ReturnType<typeof createResidentClient>> | undefined;

    try {
      client = await createResidentClient({
        socketPath,
        secret,
        tenantId: 'default',
        callerId: 'agent-1',
        callerRole: 'team',
        plane: 'plane-2',
      });
      const rawId = '1044332211';
      const mkEnv = (nonceSuffix: string) => {
        const now = Date.now();
        return createSignedSessionEnvelopeSync(
          {
            sessionId: 'sess-uds-undo-vault',
            tenantId: 'default',
            callerId: 'agent-1',
            callerRole: 'team',
            plane: 'plane-2',
            iat: now,
            exp: now + 30_000,
            nonce: `nonce-${now}-${nonceSuffix}`,
          },
          secret
        );
      };
      const dryRes = await client.send({
        id: 'req-dry-vault',
        type: 'dispatch',
        action: 'dryRun',
        toolId: 'citizen.udsRestoreUndo',
        plane: 'plane-2',
        args: { nationalId: rawId },
        envelope: mkEnv('1'),
      });
      assert.equal(dryRes.ok, true);
      const execRes = await client.send({
        id: 'req-exec-vault',
        type: 'dispatch',
        action: 'execute',
        toolId: 'citizen.udsRestoreUndo',
        plane: 'plane-2',
        args: { nationalId: rawId },
        dryRunApprovalToken: dryRes.dryRunApprovalToken,
        envelope: mkEnv('2'),
      });
      assert.equal(execRes.ok, true);
      const undoToken = (execRes.data as any)?.undoToken ?? (execRes.result as any)?.undoToken;
      restoredInUndo = '';
      const undoRes = await client.send({
        id: 'req-undo-vault',
        type: 'dispatch',
        action: 'undo',
        plane: 'plane-2',
        undoToken,
        envelope: mkEnv('3'),
      });
      assert.equal(undoRes.ok, true);
      assert.equal(restoredInUndo, rawId);
    } finally {
      await client?.close();
      await server.close();
    }
  });
});
