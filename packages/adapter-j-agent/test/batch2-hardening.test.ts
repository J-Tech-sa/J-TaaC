import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  z,
  defineTool,
  createRegistry,
  createRuntime,
  InMemoryUndoLedger,
  TaacError,
  TAAC_ERROR_CODES,
} from '@j-tech-sa/taac';
import { NodeCryptoProvider } from '@j-tech-sa/taac/node';
import {
  createResidentServer,
  createResidentClient,
  ResidentServer,
  ResidentClient,
  resolveTaacAppSocketPath,
  createSignedSessionEnvelopeSync,
  createMrlProbeToolRouter,
  getFilteredZoneACatalog,
} from '../src/index.ts';

describe('Batch 2 — J-Agent UDS Wire Surface Enterprise Hardening', () => {
  let tmpDir: string;
  let socketPath: string;
  const secret = 'uds-batch2-hardening-secret-key-32b!';

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'taac-b2-uds-'));
    socketPath = resolveTaacAppSocketPath('b2-suite', tmpDir);
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('P1-WIRE-01 & P2-05: filters UDS list by RBAC/plane-1, enforces describe RBAC, and strips flat-frame dryRunApprovalToken before strict validation', async () => {
    const userReadTool = defineTool({
      id: 'uds.userRead',
      version: '1.0.0',
      summary: 'User read tool',
      mutates: false,
      policy: { minRole: 'user', plane: 'plane-3' },
      input: z.object({ q: z.string() }),
      output: z.object({ ok: z.boolean() }),
      execute: async () => ({ data: { ok: true } }),
      goldenTests: [{ name: 'gt', input: { q: '1' }, expectOutput: (o) => o.ok }],
    });

    const teamStrictMutateTool = defineTool({
      id: 'uds.teamStrictMutate',
      version: '1.0.0',
      summary: 'Team strict mutating tool',
      mutates: true,
      policy: { minRole: 'team', plane: 'plane-2', requireDryRunBeforeExecute: true },
      input: z.object({ code: z.string() }).strict(),
      output: z.object({ applied: z.string() }),
      dryRun: async (inp) => ({
        canExecute: true,
        reversible: true,
        preconditionStateHash: `h:${inp.code}`,
      }),
      execute: async (inp) => ({
        data: { applied: inp.code },
        undoPayload: { code: inp.code },
      }),
      undo: async () => {},
      goldenTests: [
        {
          name: 'gt',
          input: { code: 'A' },
          mockPorts: () => ({ computeStateHash: async () => 'h:A' }),
          verifyUndo: false,
          expectOutput: (o) => o.applied === 'A',
        },
      ],
    });

    const adminOnlyTool = defineTool({
      id: 'uds.adminOnly',
      version: '1.0.0',
      summary: 'Admin vault tool',
      mutates: true,
      policy: { minRole: 'admin', plane: 'plane-2' },
      input: z.object({}),
      output: z.object({ ok: z.boolean() }),
      execute: async () => ({ data: { ok: true }, undoPayload: {} }),
      undo: async () => {},
      goldenTests: [
        {
          name: 'gt',
          input: {},
          mockPorts: () => ({ computeStateHash: async () => 'h' }),
          verifyUndo: false,
          expectOutput: (o) => o.ok,
        },
      ],
    });

    const auditorReadTool = defineTool({
      id: 'uds.auditorRead',
      version: '1.0.0',
      summary: 'Auditor read tool',
      mutates: false,
      policy: { minRole: 'auditor', plane: 'plane-3' },
      input: z.object({}),
      output: z.object({ ok: z.boolean() }),
      execute: async () => ({ data: { ok: true } }),
      goldenTests: [{ name: 'gt', input: {}, expectOutput: (o) => o.ok }],
    });

    const registry = await createRegistry([
      userReadTool,
      teamStrictMutateTool,
      adminOnlyTool,
      auditorReadTool,
    ] as const);
    const runtime = createRuntime({
      registry,
      undoLedger: new InMemoryUndoLedger(),
      systemSecret: secret,
      crypto: new NodeCryptoProvider(),
      recipient: 'uds',
    });

    const server = await createResidentServer({ runtime, socketPath, secret });
    const client = await createResidentClient({ socketPath, secret });

    try {
      const mkEnv = (role: 'admin' | 'team' | 'user' | 'auditor', plane: 'plane-2' | 'plane-3') => {
        const now = Date.now();
        return createSignedSessionEnvelopeSync(
          {
            sessionId: `s-${role}`,
            tenantId: 't-1',
            callerId: `c-${role}`,
            callerRole: role,
            plane,
            iat: now,
            exp: now + 30_000,
            nonce: randomUUID(),
          },
          secret
        );
      };

      // 1. Auditor 'list' sees ONLY uds.auditorRead (excludes mutating tools & higher minRole tools)
      const audList = await client.send({
        id: 'list-aud',
        type: 'dispatch',
        action: 'list',
        plane: 'plane-3',
        envelope: mkEnv('auditor', 'plane-3'),
      });
      assert.equal(audList.ok, true);
      assert.equal(String(audList.data).includes('uds.auditorRead'), true);
      assert.equal(String(audList.data).includes('uds.userRead'), false);
      assert.equal(String(audList.data).includes('uds.teamStrictMutate'), false);
      assert.equal(String(audList.data).includes('uds.adminOnly'), false);

      // 2. Team 'describe' on minRole:'admin' plane-2 tool is rejected with 403 ERR_RBAC_DENIED
      const teamDescAdmin = await client.send({
        id: 'desc-team-admin',
        type: 'dispatch',
        action: 'describe',
        toolId: 'uds.adminOnly',
        plane: 'plane-2',
        envelope: mkEnv('team', 'plane-2'),
      });
      assert.equal(teamDescAdmin.ok, false);
      assert.equal(teamDescAdmin.error?.code, TAAC_ERROR_CODES.ERR_RBAC_DENIED);
      assert.equal(teamDescAdmin.error?.status, 403);

      // 3. Flat frame with dryRunApprovalToken inside args on .strict() tool strips token before Zod validation
      const dryRes = await client.send({
        id: 'flat-dry-1',
        type: 'dispatch',
        action: 'dryRun',
        toolId: 'uds.teamStrictMutate',
        args: { code: 'STRICT-OK' },
        plane: 'plane-2',
        envelope: mkEnv('team', 'plane-2'),
      });
      assert.equal(dryRes.ok, true);

      const flatExecWithInlineToken = await client.send({
        id: 'flat-exec-1',
        type: 'dispatch',
        action: 'execute',
        toolId: 'uds.teamStrictMutate',
        args: {
          code: 'STRICT-OK',
          dryRunApprovalToken: dryRes.dryRunApprovalToken,
        },
        plane: 'plane-2',
        envelope: mkEnv('team', 'plane-2'),
      });
      assert.equal(flatExecWithInlineToken.ok, true);
      assert.deepEqual(flatExecWithInlineToken.data, { applied: 'STRICT-OK' });
    } finally {
      await client.close();
      await server.close();
    }
  });

  it('P1-WIRE-03 & P1-WIRE-09: isolates step tool ports in UDS transactions and supports idempotencyKey replay on executeTransaction', async () => {
    let execCount = 0;

    const stepA = defineTool({
      id: 'uds.portA',
      version: '1.0.0',
      summary: 'Step A with isolated port',
      mutates: true,
      ports: {
        adapter: { label: () => 'port-A' },
        computeStateHash: async () => 'ha',
      },
      policy: { minRole: 'team', plane: 'plane-2' },
      input: z.object({ v: z.string() }),
      output: z.object({ from: z.string() }),
      execute: async (_inp, ctx) => {
        execCount++;
        return {
          data: { from: (ctx.ports as any).adapter.label() },
          undoPayload: {},
        };
      },
      undo: async () => {},
      goldenTests: [
        {
          name: 'gt-a',
          input: { v: '1' },
          mockPorts: () => ({ adapter: { label: () => 'ma' }, computeStateHash: async () => 'ha' }),
          verifyUndo: false,
          expectOutput: (o) => o.from === 'ma',
        },
      ],
    });

    const stepB = defineTool({
      id: 'uds.portB',
      version: '1.0.0',
      summary: 'Step B with isolated port',
      mutates: true,
      ports: {
        adapter: { label: () => 'port-B' },
        computeStateHash: async () => 'hb',
      },
      policy: { minRole: 'team', plane: 'plane-2' },
      input: z.object({ v: z.string() }),
      output: z.object({ from: z.string() }),
      execute: async (_inp, ctx) => {
        execCount++;
        return {
          data: { from: (ctx.ports as any).adapter.label() },
          undoPayload: {},
        };
      },
      undo: async () => {},
      goldenTests: [
        {
          name: 'gt-b',
          input: { v: '2' },
          mockPorts: () => ({ adapter: { label: () => 'mb' }, computeStateHash: async () => 'hb' }),
          verifyUndo: false,
          expectOutput: (o) => o.from === 'mb',
        },
      ],
    });

    const registry = await createRegistry([stepA, stepB] as const);
    execCount = 0;
    const runtime = createRuntime({
      registry,
      undoLedger: new InMemoryUndoLedger(),
      systemSecret: secret,
      crypto: new NodeCryptoProvider(),
      ports: { adapter: { label: () => 'runtime-fallback' } },
    });

    const server = await createResidentServer({ runtime, socketPath, secret });
    const client = await createResidentClient<typeof runtime>({
      socketPath,
      secret,
      tenantId: 't-tx',
      callerId: 'op-1',
      callerRole: 'team',
      plane: 'plane-2',
    });

    try {
      const tx1 = await client.executeTransaction(
        [
          { toolId: 'uds.portA', input: { v: 'x' } },
          { toolId: 'uds.portB', input: { v: 'y' } },
        ],
        { idempotencyKey: 'uds-saga-idem-1' }
      );
      assert.equal(tx1.ok, true);
      assert.equal((tx1.data?.receipts[0]?.data as any)?.from, 'port-A');
      assert.equal((tx1.data?.receipts[1]?.data as any)?.from, 'port-B');
      assert.equal(execCount, 2);

      // Replaying with the same idempotencyKey returns replay: true without re-executing steps
      const tx2 = await client.executeTransaction(
        [
          { toolId: 'uds.portA', input: { v: 'x' } },
          { toolId: 'uds.portB', input: { v: 'y' } },
        ],
        { idempotencyKey: 'uds-saga-idem-1' }
      );
      assert.equal(tx2.ok, true);
      assert.equal(tx2.data?.replay, true);
      assert.equal(tx2.groupUndoToken, tx1.groupUndoToken);
      assert.equal(execCount, 2);
    } finally {
      await client.close();
      await server.close();
    }
  });

  it('P1-WIRE-08, P1-WIRE-09 & P1-WIRE-11: rejects symlink sockets, allows multi-line pipelined writes > maxMessageBytes, enforces client maxMessageBytes, and falls back to BM25 when router throws', async () => {
    const simpleTool = defineTool({
      id: 'uds.echo',
      version: '1.0.0',
      summary: 'Echo payload string',
      summaryAr: 'إرجاع النص',
      mutates: false,
      policy: { minRole: 'user', plane: 'plane-3' },
      input: z.object({ msg: z.string() }),
      output: z.object({ msg: z.string() }),
      execute: async (inp) => ({ data: { msg: inp.msg } }),
      goldenTests: [{ name: 'gt', input: { msg: 'hi' }, expectOutput: (o) => o.msg === 'hi' }],
    });

    const registry = await createRegistry([simpleTool] as const);
    const runtime = createRuntime({
      registry,
      systemSecret: secret,
      crypto: new NodeCryptoProvider(),
    });

    // 1. Symlink at socketPath must be rejected fail-closed via lstatSync
    const targetFile = path.join(tmpDir, 'victim-target.txt');
    const symlinkSock = path.join(tmpDir, 'symlink.sock');
    fs.writeFileSync(targetFile, 'sensitive');
    fs.symlinkSync(targetFile, symlinkSock);

    const symlinkServer = new ResidentServer({
      runtime,
      socketPath: symlinkSock,
      secret,
    });
    await assert.rejects(
      () => symlinkServer.start(),
      (err: unknown) => err instanceof TaacError && err.code === 'ERR_INVALID_HOST_ID'
    );
    assert.equal(fs.existsSync(targetFile), true, 'Victim target file must not be unlinked');

    // 2. Multi-line pipelined frames where each frame (~350B) <= maxMessageBytes (1536B) but combined write (~1750B) > 1536B
    const server = await createResidentServer({
      runtime,
      socketPath,
      secret,
      maxMessageBytes: 1536,
    });

    try {
      const now = Date.now();
      const frames = [0, 1, 2, 3, 4].map((i) =>
        JSON.stringify({
          id: `pipe-${i}`,
          type: 'dispatch',
          action: 'execute',
          toolId: 'uds.echo',
          args: { msg: `payload-${i}` },
          plane: 'plane-3',
          envelope: createSignedSessionEnvelopeSync(
            {
              sessionId: 's-pipe',
              tenantId: 't-1',
              callerId: 'u-1',
              callerRole: 'user',
              plane: 'plane-3',
              iat: now,
              exp: now + 30_000,
              nonce: `n-pipe-${i}-${randomUUID()}`,
            },
            secret
          ),
        })
      );
      const combinedWrite = frames.join('\n') + '\n';
      assert.ok(Buffer.byteLength(combinedWrite) > 1536);

      const responses = await new Promise<any[]>((resolve, reject) => {
        const sock = net.connect(socketPath);
        const out: any[] = [];
        let buf = '';
        sock.on('error', reject);
        sock.on('connect', () => sock.write(combinedWrite));
        sock.on('data', (d) => {
          buf += d.toString('utf8');
          let idx: number;
          while ((idx = buf.indexOf('\n')) !== -1) {
            const line = buf.slice(0, idx).trim();
            buf = buf.slice(idx + 1);
            if (!line) continue;
            out.push(JSON.parse(line));
            if (out.length === 5) {
              sock.destroy();
              resolve(out);
            }
          }
        });
      });
      assert.equal(responses.length, 5);
      assert.ok(responses.every((r) => r.ok === true));

      // 3. Client maxMessageBytes rejects oversized server responses with ERR_FRAME_OVERFLOW
      const tinyClient = new ResidentClient<typeof runtime>({
        socketPath,
        secret,
        maxMessageBytes: 1024,
        tenantId: 't-1',
        callerId: 'u-1',
        callerRole: 'user',
        plane: 'plane-3',
      });
      await assert.rejects(
        () => tinyClient.executeTool('uds.echo', { msg: 'A'.repeat(900) }),
        (err: unknown) => err instanceof TaacError && err.code === 'ERR_FRAME_OVERFLOW'
      );
      await tinyClient.close();
    } finally {
      await server.close();
    }

    // 4. ToolRouterPort BM25 fallback when embed() throws
    const throwingRouter = createMrlProbeToolRouter({
      embed: () => {
        throw new Error('Embedding service offline');
      },
    });
    const fallbackCatalog = await getFilteredZoneACatalog(registry, 'إرجاع النص', {
      router: throwingRouter,
    });
    assert.ok(fallbackCatalog.includes('uds.echo'));
  });

  it('Batch 7 (NEW-WIRE-01 & NEW-WIRE-02): enforces tool.ports.computeStateHash + requireComputeStateHash over Mode 0660 UDS and deterministically rejects mid-connect close()', async () => {
    let currentHash = 'uds-hash-v1';

    const stateHashTool = defineTool({
      id: 'uds.stateHashTool',
      version: '1.0.0',
      summary: 'UDS tool using per-tool computeStateHash',
      mutates: true,
      ports: {
        computeStateHash: async () => currentHash,
      },
      policy: { minRole: 'team', plane: 'plane-2', requireDryRunBeforeExecute: true },
      input: z.object({ id: z.string() }),
      output: z.object({ ok: z.boolean() }),
      dryRun: async (_inp, ctx) => ({
        canExecute: true,
        reversible: true,
        preconditionStateHash: await ctx.computeStateHash!(_inp),
      }),
      execute: async () => ({ data: { ok: true }, undoPayload: {} }),
      undo: async () => {},
      goldenTests: [
        {
          name: 'gt',
          input: { id: '1' },
          mockPorts: () => ({ computeStateHash: async () => 'gt-uds-hash' }),
          verifyUndo: false,
          expectOutput: (o) => o.ok === true,
        },
      ],
    });

    const missingHashTool = defineTool({
      id: 'uds.missingHashTool',
      version: '1.0.0',
      summary: 'UDS mutating tool missing computeStateHash',
      mutates: true,
      ports: {},
      policy: { minRole: 'team', plane: 'plane-2', requireDryRunBeforeExecute: true },
      input: z.object({ id: z.string() }),
      output: z.object({ ok: z.boolean() }),
      dryRun: async () => ({
        canExecute: true,
        reversible: true,
        preconditionStateHash: '',
      }),
      execute: async () => ({ data: { ok: true }, undoPayload: {} }),
      undo: async () => {},
      goldenTests: [
        {
          name: 'gt',
          input: { id: 'm1' },
          verifyUndo: false,
          expectOutput: (o) => o.ok === true,
        },
      ],
    });

    const registry = await createRegistry([stateHashTool, missingHashTool] as const);
    const runtime = createRuntime({
      registry,
      undoLedger: new InMemoryUndoLedger(),
      requireComputeStateHash: true,
    });

    const server = await createResidentServer({
      runtime,
      socketPath,
      secret,
    });

    const client = new ResidentClient<typeof runtime>({
      socketPath,
      secret,
      tenantId: 't-wire01',
      callerId: 'op-1',
      callerRole: 'team',
      plane: 'plane-2',
    });

    try {
      const dryReceipt = await client.dryRunTool('uds.stateHashTool', { id: '1' });
      assert.equal(dryReceipt.ok, true);
      assert.equal((dryReceipt.data as any)?.preconditionStateHash, 'uds-hash-v1');
      assert.ok(dryReceipt.dryRunApprovalToken);

      // Mutate state between dryRun and execute -> 409 ERR_DRYRUN_STATE_DRIFT
      currentHash = 'uds-hash-v2';
      const driftExec = await client.executeTool(
        'uds.stateHashTool',
        { id: '1' },
        { dryRunApprovalToken: dryReceipt.dryRunApprovalToken! }
      );
      assert.equal(driftExec.ok, false);
      assert.equal(driftExec.error?.code, TAAC_ERROR_CODES.ERR_DRYRUN_STATE_DRIFT);
      assert.equal(driftExec.error?.status, 409);

      // Transaction with autoDryRun succeeds when state hash stays stable
      const tx = await client.executeTransaction(
        [{ toolId: 'uds.stateHashTool', input: { id: 'tx-1' } }],
        { autoDryRun: true }
      );
      assert.equal(tx.ok, true);
      assert.equal(tx.data?.status, 'COMMITTED');

      // requireComputeStateHash: true rejects mutating tool lacking computeStateHash with 409
      const missingDry = await client.dryRunTool('uds.missingHashTool', { id: 'm1' });
      assert.equal(missingDry.ok, false);
      assert.equal(missingDry.error?.code, TAAC_ERROR_CODES.ERR_DRYRUN_STATE_DRIFT);
      assert.equal(missingDry.error?.status, 409);

      // NEW-WIRE-02: close() called mid-connect deterministically rejects pending connect()
      const midClient = new ResidentClient<typeof runtime>({
        socketPath,
        secret,
        tenantId: 't-wire02',
        callerId: 'op-2',
        callerRole: 'team',
        plane: 'plane-2',
      });
      const pendingConnect = midClient.connect();
      const closePromise = midClient.close();
      await assert.rejects(
        () => pendingConnect,
        (err: unknown) =>
          err instanceof TaacError &&
          err.code === 'ERR_UDS_DISCONNECTED' &&
          err.statusCode === 503
      );
      await closePromise;
    } finally {
      await client.close();
      await server.close();
    }
  });
});
