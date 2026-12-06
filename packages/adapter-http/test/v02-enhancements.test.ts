import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';
import {
  defineTool,
  definePort,
  createCanonicalStateHasher,
  createRegistry,
  createRuntime,
  InMemoryUndoLedger,
  pii,
  TaacError,
  TAAC_ERROR_CODES,
} from '@j-tech-sa/taac';
import { createHttpAdapter } from '../src/index.ts';

interface HttpReleasePort {
  getTag(): string;
  setTag(tag: string): void;
}

describe('J-TaaC v0.2.0 HTTP Adapter Enhancements & Step-Up Spoof Guard', () => {
  it('propagates RuntimeOptions.ports and createCanonicalStateHasher across HTTP dry-run, execute, and undo without tool.ports, and blocks untrusted stepUpConfirmed spoofing', async () => {
    const portContract = definePort<HttpReleasePort>({
      id: 'http.releasePort',
      summary: 'HTTP release state port',
    });
    assert.equal(portContract.id, 'http.releasePort');

    let currentTag = 'v1.0.0';
    let worktreeRev = 'rev-100';

    const cutoverTool = defineTool({
      id: 'release.httpCutover',
      version: '1.0.0',
      summary: 'HTTP release cutover with step-up.',
      mutates: true,
      policy: {
        minRole: 'team',
        plane: 'plane-2',
        requireDryRunBeforeExecute: true,
        requiresStepUp: true,
        stepUpReason: 'Cutover requires verified step-up confirmation',
      },
      input: z.object({
        nextTag: z.string(),
        expectedVersion: z.number().optional(),
      }),
      output: z.object({
        appliedTag: z.string(),
        previousTag: z.string(),
      }),
      dryRun: async (input, ctx) => {
        const before = (ctx.ports as { release: HttpReleasePort }).release.getTag();
        return {
          canExecute: true,
          preconditionStateHash: await ctx.computeStateHash(input),
          diff: { before: { tag: before }, after: { tag: input.nextTag } },
          reversible: true,
        };
      },
      execute: async (input, ctx) => {
        const prev = (ctx.ports as { release: HttpReleasePort }).release.getTag();
        (ctx.ports as { release: HttpReleasePort }).release.setTag(input.nextTag);
        return {
          data: { appliedTag: input.nextTag, previousTag: prev },
          undoPayload: { previousTag: prev },
        };
      },
      undo: async (payload: any, ctx) => {
        (ctx.ports as { release: HttpReleasePort }).release.setTag(payload.previousTag);
      },
      goldenTests: [
        {
          name: 'cuts over and rolls back',
          input: { nextTag: 'v2.0.0' },
          verifyUndo: true,
          mockPorts: () => {
            let mockTag = 'v1.0.0';
            return {
              release: {
                getTag: () => mockTag,
                setTag: (t: string) => {
                  mockTag = t;
                },
              },
              computeStateHash: async () => mockTag,
            };
          },
          expectOutput: (o) => o.appliedTag === 'v2.0.0',
        },
      ],
    });

    const registry = await createRegistry({ tools: [cutoverTool] });
    const runtime = createRuntime({
      registry,
      undoLedger: new InMemoryUndoLedger(),
      ports: {
        release: {
          getTag: () => currentTag,
          setTag: (t: string) => {
            currentTag = t;
          },
        },
      },
      computeStateHash: createCanonicalStateHasher({
        snapshotState: () => ({ currentTag }),
        getRevisionHash: () => worktreeRev,
      }),
    });

    const app = createHttpAdapter(runtime, {
      contextFactory: async (c) => ({
        tenantId: 'tenant-http-01',
        callerId: 'admin-01',
        callerRole: 'admin',
        stepUpConfirmed: c.req.header('x-verified-totp') === 'valid-totp-999',
      }),
    });

    // 1. Dry-run succeeds using RuntimeOptions.ports + createCanonicalStateHasher
    const dryRes = await app.request('/taac/tools/release.httpCutover/dry-run', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ nextTag: 'v2.0.0' }),
    });
    assert.equal(dryRes.status, 200);
    const dryBody = (await dryRes.json()) as any;
    assert.equal(dryBody.requiresStepUp, true);
    assert.ok(dryBody.dryRunApprovalToken);

    // 2. Spoofing stepUpConfirmed in HTTP body or x-step-up-confirmed header fails closed with 403 ERR_RBAC_DENIED
    const spoofBodyRes = await app.request('/taac/tools/release.httpCutover/execute', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-dryrun-approval-token': dryBody.dryRunApprovalToken,
      },
      body: JSON.stringify({ nextTag: 'v2.0.0', stepUpConfirmed: true }),
    });
    assert.equal(spoofBodyRes.status, 403);
    const spoofBodyJson = (await spoofBodyRes.json()) as any;
    assert.equal(spoofBodyJson.error.code, TAAC_ERROR_CODES.ERR_RBAC_DENIED);

    const spoofHeaderRes = await app.request('/taac/tools/release.httpCutover/execute', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-dryrun-approval-token': dryBody.dryRunApprovalToken,
        'x-step-up-confirmed': 'true',
      },
      body: JSON.stringify({ nextTag: 'v2.0.0' }),
    });
    assert.equal(spoofHeaderRes.status, 403);

    // 3. Concurrent revision drift between dry-run and execute fails closed with 409 ERR_DRYRUN_STATE_DRIFT
    worktreeRev = 'rev-200-drifted';
    const driftRes = await app.request('/taac/tools/release.httpCutover/execute', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-dryrun-approval-token': dryBody.dryRunApprovalToken,
        'x-verified-totp': 'valid-totp-999',
      },
      body: JSON.stringify({ nextTag: 'v2.0.0' }),
    });
    assert.equal(driftRes.status, 409);
    const driftJson = (await driftRes.json()) as any;
    assert.equal(driftJson.error.code, TAAC_ERROR_CODES.ERR_DRYRUN_STATE_DRIFT);

    // 4. Fresh dry-run + authoritative stepUpConfirmed succeeds, and undo reverses via RuntimeOptions.ports
    const dryRes2 = await app.request('/taac/tools/release.httpCutover/dry-run', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ nextTag: 'v2.0.0' }),
    });
    const dryBody2 = (await dryRes2.json()) as any;

    const execRes = await app.request('/taac/tools/release.httpCutover/execute', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-dryrun-approval-token': dryBody2.dryRunApprovalToken,
        'x-verified-totp': 'valid-totp-999',
      },
      body: JSON.stringify({ nextTag: 'v2.0.0' }),
    });
    assert.equal(execRes.status, 200);
    const execJson = (await execRes.json()) as any;
    assert.equal(execJson.data.appliedTag, 'v2.0.0');
    assert.equal(currentTag, 'v2.0.0');

    const undoRes = await app.request('/taac/tools/release.httpCutover/undo', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ undoToken: execJson.undoToken }),
    });
    assert.equal(undoRes.status, 200);
    assert.equal(currentTag, 'v1.0.0');
  });

  it('scrubs raw PII from HTTP error responses across AI (pii_ref) and Human (masked) surfaces', async () => {
    const conflictTool = defineTool({
      id: 'citizen.httpConflict',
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
            `Customer with nationalId '${input.nationalId}' already exists`,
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
    const app = createHttpAdapter(runtime, {
      contextFactory: (c) => ({
        callerId: 'http-u1',
        callerRole: 'user',
        tenantId: 'default',
        recipient: c.req.header('x-taac-recipient') === 'human' ? 'human' : 'ai',
      }),
    });
    const rawId = '1088776655';

    const aiErrRes = await app.request('/taac/tools/citizen.httpConflict/execute', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ nationalId: rawId }),
    });
    assert.equal(aiErrRes.status, 409);
    const aiText = await aiErrRes.text();
    assert.equal(aiText.includes(rawId), false);
    assert.match(aiText, /pii_ref:[0-9a-f]{16}/);

    const humanErrRes = await app.request('/taac/tools/citizen.httpConflict/execute', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-taac-recipient': 'human' },
      body: JSON.stringify({ nationalId: rawId }),
    });
    assert.equal(humanErrRes.status, 409);
    const humanText = await humanErrRes.text();
    assert.equal(humanText.includes(rawId), false);
    assert.equal(humanText.includes('1******655'), true);
  });
});
