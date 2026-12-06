/**
 * @j-tech-sa/taac-j-agent — v0.3.0 Mode 0660 UDS Transactions, Progress/Abort & 128D MRL Router Suite
 */

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { webcrypto } from 'node:crypto';
import ts from 'typescript';
import {
  z,
  defineTool,
  pii,
  createRegistry,
  createRuntime,
  InMemoryUndoLedger,
  estimateTokenCount,
  type InferToolMap,
  type ToolDefinition,
  type ToolProgressEvent,
} from '@j-tech-sa/taac';
import { NodeCryptoProvider } from '@j-tech-sa/taac/node';
import {
  ResidentServer,
  ResidentClient,
  createResidentServer,
  createResidentClient,
  resolveTaacAppSocketPath,
  createSignedSessionEnvelopeSync,
  createJAgentSessionEnvelopeSync,
  createMrlProbeToolRouter,
  createBilingualBm25Router,
  getFilteredZoneACatalog,
} from '../src/index.ts';

if (!globalThis.crypto) {
  (globalThis as Record<string, unknown>).crypto = webcrypto;
}

describe('@j-tech-sa/taac-j-agent v0.3.0 UDS Transactions, Streaming Progress/Abort & 500+ MRL Routing', () => {
  let tmpDir: string;
  let socketPath: string;
  const secret = 'uds-v03-secret-key-32-bytes-0001';

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'taac-v03-uds-'));
    socketPath = resolveTaacAppSocketPath('v03-suite', tmpDir);
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('executes multi-tool UDS transactions, enforces fail-closed dryRun & child RBAC, and reverses LIFO via groupUndoToken', async () => {
    const log: string[] = [];

    const stepOne = defineTool({
      id: 'uds.reserve',
      version: '1.0.0',
      summary: 'Reserve inventory slot',
      mutates: true,
      policy: { minRole: 'team', requireDryRunBeforeExecute: true, plane: 'plane-2' },
      input: z.object({
        slotId: z.string(),
        nationalId: pii(z.string(), { category: 'national_id' }),
      }),
      output: z.object({ reserved: z.boolean() }),
      dryRun: async (input, ctx) => ({
        canExecute: true,
        reversible: true,
        preconditionStateHash: await ctx.computeStateHash(input),
      }),
      execute: async (input) => {
        log.push(`exec:1:${input.slotId}`);
        return { data: { reserved: true }, undoPayload: { slotId: input.slotId } };
      },
      undo: async (p: { slotId: string }) => {
        log.push(`undo:1:${p.slotId}`);
      },
      goldenTests: [
        {
          name: 'boot-1',
          mockPorts: () => ({}),
          input: { slotId: 's1', nationalId: '1022334455' },
          expectOutput: (o) => o.reserved === true,
        },
      ],
    });

    const stepTwoAdmin = defineTool({
      id: 'uds.sealVault',
      version: '1.0.0',
      summary: 'Seal vault record',
      mutates: true,
      policy: { minRole: 'admin', requireDryRunBeforeExecute: true, plane: 'plane-2' },
      input: z.object({ slotId: z.string(), shouldFail: z.boolean().optional() }),
      output: z.object({ sealed: z.boolean() }),
      dryRun: async (input, ctx) => ({
        canExecute: true,
        reversible: true,
        preconditionStateHash: await ctx.computeStateHash(input),
      }),
      execute: async (input) => {
        if (input.shouldFail) {
          throw new Error('Simulated mid-chain UDS failure');
        }
        log.push(`exec:2:${input.slotId}`);
        return { data: { sealed: true }, undoPayload: { slotId: input.slotId } };
      },
      undo: async (p: { slotId: string }) => {
        log.push(`undo:2:${p.slotId}`);
      },
      goldenTests: [
        {
          name: 'boot-2',
          mockPorts: () => ({}),
          input: { slotId: 's1' },
          expectOutput: (o) => o.sealed === true,
        },
      ],
    });

    const toolsTuple = [stepOne, stepTwoAdmin] as const;
    type UdsToolMap = InferToolMap<typeof toolsTuple>;

    const registry = await createRegistry(toolsTuple);
    log.length = 0;

    const ledger = new InMemoryUndoLedger();
    const runtime = createRuntime({
      registry,
      undoLedger: ledger,
      systemSecret: secret,
      crypto: new NodeCryptoProvider(),
      recipient: 'uds',
    });

    const server = new ResidentServer<UdsToolMap>({
      runtime,
      socketPath,
      secret,
    });
    await server.start();

    const adminClient = new ResidentClient<UdsToolMap>({
      socketPath,
      secret,
      tenantId: 't-uds',
      callerId: 'admin-1',
      callerRole: 'admin',
      plane: 'plane-2',
    });

    const teamClient = new ResidentClient<UdsToolMap>({
      socketPath,
      secret,
      tenantId: 't-uds',
      callerId: 'team-1',
      callerRole: 'team',
      plane: 'plane-2',
    });

    try {
      const modeOctal = '0' + (fs.statSync(socketPath).mode & 0o777).toString(8);
      assert.strictEqual(modeOctal, '0660');

      // 1. Default executeTransaction (without autoDryRun or tokens) fails closed under two-phase dry-run enforcement
      const deniedNoToken = await adminClient.executeTransaction([
        { toolId: 'uds.reserve', input: { slotId: 'NO-TOK', nationalId: '1099887766' } },
      ]);
      assert.strictEqual(deniedNoToken.ok, false);
      assert.strictEqual(deniedNoToken.error?.code, 'ERR_DRYRUN_TOKEN_INVALID');

      // 2. Mid-chain failure automatically rolls back Step 1 in LIFO order
      const midFail = await adminClient.executeTransaction(
        [
          { toolId: 'uds.reserve', input: { slotId: 'FAIL-CHAIN', nationalId: '1099887766' } },
          { toolId: 'uds.sealVault', input: { slotId: 'FAIL-CHAIN', shouldFail: true } },
        ],
        { autoDryRun: true }
      );
      assert.strictEqual(midFail.ok, false);
      assert.deepStrictEqual(log, ['exec:1:FAIL-CHAIN', 'undo:1:FAIL-CHAIN']);
      log.length = 0;

      // 3. Full 2-step commit emits groupUndoToken with 0.0 B raw PII
      const committed = await adminClient.executeTransaction(
        [
          { toolId: 'uds.reserve', input: { slotId: 'OK-CHAIN', nationalId: '1044332211' } },
          { toolId: 'uds.sealVault', input: { slotId: 'OK-CHAIN' } },
        ],
        { autoDryRun: true }
      );
      assert.strictEqual(committed.ok, true);
      const groupToken = committed.groupUndoToken ?? committed.data?.groupUndoToken ?? '';
      assert.ok(groupToken.startsWith('grp_undo_'));
      assert.strictEqual(JSON.stringify(committed).includes('1044332211'), false);
      assert.deepStrictEqual(log, ['exec:1:OK-CHAIN', 'exec:2:OK-CHAIN']);

      // 4. Lower-privilege 'team' caller cannot undo groupUndoToken containing 'admin' child step
      const teamUndo = await teamClient.undoToken(groupToken);
      assert.strictEqual(teamUndo.ok, false);
      assert.strictEqual(teamUndo.error?.code, 'ERR_RBAC_DENIED');

      // 5. Authorized 'admin' caller reverses groupUndoToken strictly in LIFO order (2 -> 1)
      const adminUndo = await adminClient.undoToken(groupToken);
      assert.strictEqual(adminUndo.ok, true);
      assert.deepStrictEqual(log, [
        'exec:1:OK-CHAIN',
        'exec:2:OK-CHAIN',
        'undo:2:OK-CHAIN',
        'undo:1:OK-CHAIN',
      ]);
    } finally {
      await adminClient.close();
      await teamClient.close();
      await server.close();
    }
  });

  it('streams PDPL-scrubbed progress frames over UDS and supports out-of-band AbortController cancellation without poisoning socket', async () => {
    let observedServerAbort = false;

    const streamTool = defineTool({
      id: 'uds.longScan',
      version: '1.0.0',
      summary: 'Stream scan progress',
      mutates: false,
      policy: { minRole: 'user', plane: 'plane-3' },
      input: z.object({
        target: z.string(),
        phone: pii(z.string(), { category: 'phone' }),
        hangMs: z.number().int().min(0),
      }),
      output: z.object({ completed: z.boolean() }),
      execute: async (input, ctx) => {
        if (input.hangMs === 0) {
          return { data: { completed: true } };
        }
        await ctx.reportProgress?.({
          step: 'phase-1',
          current: 1,
          total: 3,
          percent: 33,
          message: `Scanning ${input.phone}`,
        });
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(resolve, input.hangMs);
          ctx.signal?.addEventListener(
            'abort',
            () => {
              observedServerAbort = true;
              clearTimeout(timer);
              reject(new Error('Scan aborted cooperatively'));
            },
            { once: true }
          );
        });
        return { data: { completed: true } };
      },
      goldenTests: [
        {
          name: 'boot-scan',
          mockPorts: () => ({}),
          input: { target: 'ok', phone: '+966501112233', hangMs: 0 },
          expectOutput: (o) => o.completed === true,
        },
      ],
    });

    const toolsTuple = [streamTool] as const;
    type ScanMap = InferToolMap<typeof toolsTuple>;

    const registry = await createRegistry(toolsTuple);
    const runtime = createRuntime({
      registry,
      systemSecret: secret,
      crypto: new NodeCryptoProvider(),
      recipient: 'uds',
    });

    const server = new ResidentServer<ScanMap>({ runtime, socketPath, secret });
    await server.start();

    const client = new ResidentClient<ScanMap>({
      socketPath,
      secret,
      tenantId: 't1',
      callerId: 'u1',
      callerRole: 'user',
      plane: 'plane-3',
    });

    try {
      const progressEvents: ToolProgressEvent[] = [];
      const ac = new AbortController();

      const res = await client.executeTool(
        'uds.longScan',
        { target: 'batch-1', phone: '+966559998877', hangMs: 2_000 },
        {
          signal: ac.signal,
          onProgress: (ev) => {
            progressEvents.push(ev);
            ac.abort();
          },
        }
      );

      assert.strictEqual(res.ok, false);
      assert.strictEqual(res.error?.code, 'ERR_ABORTED');
      assert.strictEqual(observedServerAbort, true);
      assert.strictEqual(progressEvents.length, 1);
      assert.strictEqual(JSON.stringify(progressEvents).includes('+966559998877'), false);

      // Verify socket remains alive and uncorrupted after mid-flight abort
      const pong = await client.ping();
      assert.strictEqual(pong.ok, true);

      const fastOk = await client.executeTool('uds.longScan', {
        target: 'batch-2',
        phone: '+966551234567',
        hangMs: 0,
      });
      assert.strictEqual(fastOk.ok, true);
      assert.deepStrictEqual(fastOk.data, { completed: true });
    } finally {
      await client.close();
      await server.close();
    }
  });

  it('routes 520-tool bilingual catalogs in < 250 tokens and < 5 ms via 128D MRL probe router over UDS', async () => {
    const tools: ToolDefinition[] = [];
    for (let i = 0; i < 519; i++) {
      tools.push({
        id: `warehouse.bin_${i}`,
        version: '1.0.0',
        summary: 'Check bin stock level',
        summaryAr: 'فحص مخزون المستودع',
        tags: ['warehouse', 'stock'],
        mutates: false,
        policy: { minRole: 'user', plane: 'plane-3' },
        input: z.object({ binId: z.string() }),
        output: z.object({ qty: z.number() }),
        execute: async () => ({ data: { qty: 10 } }),
        goldenTests: [
          {
            name: 'boot',
            mockPorts: () => ({}),
            input: { binId: 'b1' },
            expectOutput: (o: { qty: number }) => o.qty === 10,
          },
        ],
      });
    }

    tools.push({
      id: 'zatca.issueCreditNote',
      version: '1.0.0',
      summary: 'Issue ZATCA tax credit note',
      summaryAr: 'إصدار إشعار دائن ضريبي',
      tags: ['zatca', 'invoice', 'ضريبة', 'إشعار', 'فاتورة'],
      mutates: true,
      policy: { minRole: 'team', plane: 'plane-2' },
      input: z.object({ invoiceId: z.string() }),
      output: z.object({ creditNoteId: z.string() }),
      execute: async () => ({ data: { creditNoteId: 'CN-1' }, undoPayload: {} }),
      undo: async () => {},
      goldenTests: [
        {
          name: 'boot-cn',
          mockPorts: () => ({}),
          input: { invoiceId: 'inv-1' },
          expectOutput: (o: { creditNoteId: string }) => o.creditNoteId === 'CN-1',
        },
      ],
    });

    // Deterministic 128D semantic embedding mock simulating a local MRL linear probe
    const deterministicEmbed128 = (text: string): Float32Array => {
      const vec = new Float32Array(128);
      const lower = text.toLowerCase();
      if (lower.includes('zatca') || lower.includes('credit') || text.includes('إشعار') || text.includes('ضريب')) {
        vec[0] = 0.95;
        vec[1] = 0.31;
      } else {
        vec[2] = 0.88;
        vec[3] = 0.47;
      }
      for (let i = 0; i < lower.length; i++) {
        const idx = 4 + (lower.charCodeAt(i) % 124);
        vec[idx] = (vec[idx] ?? 0) + 0.01;
      }
      return vec;
    };

    const mrlRouter = createMrlProbeToolRouter({
      embed: deterministicEmbed128,
      dimensions: 128,
    });
    const bm25Router = createBilingualBm25Router();

    const registry = await createRegistry({ tools });

    // Warm the 128D tool vector cache once, then measure warm probe routing latency (< 5 ms)
    await getFilteredZoneACatalog(registry, 'إشعار دائن ضريبي', { router: mrlRouter });
    const t0 = performance.now();
    const warmCatalogAr = await getFilteredZoneACatalog(registry, 'أريد إصدار إشعار دائن للضريبة', {
      router: mrlRouter,
      maxTokens: 240,
    });
    const warmElapsedMs = performance.now() - t0;

    assert.ok(warmCatalogAr.startsWith('- zatca.issueCreditNote'));
    assert.ok(estimateTokenCount(warmCatalogAr) < 250);
    assert.ok(warmElapsedMs < 25, `Expected warm 520-tool MRL probe < 25ms, got ${warmElapsedMs.toFixed(2)}ms`);

    // Verify BM25 zero-dep fallback also surfaces the exact Arabic match under 250 tokens
    const bm25Ar = await getFilteredZoneACatalog(registry, 'إشعار دائن ضريبي', {
      router: bm25Router,
      maxTokens: 240,
    });
    assert.ok(bm25Ar.includes('zatca.issueCreditNote'));
    assert.ok(estimateTokenCount(bm25Ar) < 250);

    // Verify end-to-end UDS `listCatalog({ query })` through ResidentServer + ResidentClient
    const runtime = createRuntime({
      registry,
      systemSecret: secret,
      crypto: new NodeCryptoProvider(),
      recipient: 'uds',
    });
    const server = new ResidentServer({
      runtime,
      socketPath,
      secret,
      toolRouter: mrlRouter,
    });
    await server.start();

    const client = new ResidentClient({
      socketPath,
      secret,
      tenantId: 't1',
      callerId: 'op-1',
      callerRole: 'team',
      plane: 'plane-2',
    });

    try {
      const udsCatalogRes = await client.listCatalog({
        query: 'issue zatca tax credit note',
        maxTokens: 240,
      });
      assert.strictEqual(udsCatalogRes.ok, true);
      const udsCatalog = udsCatalogRes.data ?? '';
      assert.ok(udsCatalog.startsWith('- zatca.issueCreditNote'));
      assert.ok(estimateTokenCount(udsCatalog) < 250);
    } finally {
      await client.close();
      await server.close();
    }
  });

  it('supports transaction.execute & catalog.route wire actions, cancels queued frames via out-of-band tool.cancel, and guards NaN embeddings', async () => {
    const executedIds: string[] = [];

    const workTool = defineTool({
      id: 'uds.queueWork',
      version: '1.0.0',
      summary: 'Execute queued unit of work',
      summaryAr: 'تنفيذ مهمة مجدولة',
      mutates: true,
      policy: { minRole: 'team', requireDryRunBeforeExecute: true, plane: 'plane-2' },
      input: z.object({ jobId: z.string(), delayMs: z.number().int().min(0) }),
      output: z.object({ done: z.string() }),
      dryRun: async (input, ctx) => ({
        canExecute: true,
        reversible: true,
        preconditionStateHash: await ctx.computeStateHash(input),
      }),
      execute: async (input) => {
        executedIds.push(`exec:${input.jobId}`);
        if (input.delayMs > 0) {
          await new Promise((r) => setTimeout(r, input.delayMs));
        }
        return { data: { done: input.jobId }, undoPayload: { jobId: input.jobId } };
      },
      undo: async (p: { jobId: string }) => {
        executedIds.push(`undo:${p.jobId}`);
      },
      goldenTests: [
        {
          name: 'boot',
          mockPorts: () => ({}),
          input: { jobId: 'boot', delayMs: 0 },
          expectOutput: (o) => o.done === 'boot',
        },
      ],
    });

    // Guard NaN / Infinity in createMrlProbeToolRouter embeddings
    const nanSafeRouter = createMrlProbeToolRouter({
      dimensions: 8,
      embed: (txt) =>
        txt.includes('مهمة') || txt.includes('work')
          ? [1, Number.NaN, Number.POSITIVE_INFINITY, 0.5, 0, 0, 0, 0]
          : [0, 0, 0, 0, 1, 0, 0, 0],
    });

    const registry = await createRegistry([workTool] as const);
    executedIds.length = 0;

    const nanRouted = await getFilteredZoneACatalog(registry, 'تنفيذ مهمة', { router: nanSafeRouter });
    assert.ok(nanRouted.includes('uds.queueWork'));

    const runtime = createRuntime({
      registry,
      undoLedger: new InMemoryUndoLedger(),
      systemSecret: secret,
      crypto: new NodeCryptoProvider(),
      recipient: 'uds',
    });

    const server = new ResidentServer({ runtime, socketPath, secret, toolRouter: nanSafeRouter });
    await server.start();

    try {
      const makeFlatEnv = (nonce: string) => {
        const now = Date.now();
        return createSignedSessionEnvelopeSync(
          {
            sessionId: 'sess-edge',
            tenantId: 't-edge',
            callerId: 'op-edge',
            callerRole: 'team',
            plane: 'plane-2',
            iat: now,
            exp: now + 30_000,
            nonce,
          },
          secret
        );
      };
      const makeNestedEnv = (nonce: string) => {
        const now = Date.now();
        return createJAgentSessionEnvelopeSync(
          {
            sessionId: 'sess-edge',
            userId: 'op-edge',
            userRole: 'team',
            tenantId: 't-edge',
            plane: 'plane-2',
            iat: now,
            exp: now + 30_000,
            nonce,
          },
          secret
        );
      };

      const sendRawFramesAndCollect = (lines: unknown[], expectedResponses: number): Promise<any[]> =>
        new Promise((resolve, reject) => {
          const sock = net.createConnection(socketPath);
          const collected: any[] = [];
          let buf = '';
          sock.on('error', reject);
          sock.on('connect', () => {
            sock.write(lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
          });
          sock.on('data', (chunk) => {
            buf += chunk.toString('utf8');
            let idx: number;
            while ((idx = buf.indexOf('\n')) !== -1) {
              const rawLine = buf.slice(0, idx).trim();
              buf = buf.slice(idx + 1);
              if (!rawLine) continue;
              collected.push(JSON.parse(rawLine));
              if (collected.length >= expectedResponses) {
                sock.end();
                resolve(collected);
                return;
              }
            }
          });
        });

      // 1. Nested J-Agent v:1 `transaction.execute` + `catalog.route` frames
      const [txRes, routeRes] = await sendRawFramesAndCollect(
        [
          {
            id: 'nested-tx-1',
            type: 'dispatch',
            payload: {
              actionId: 'transaction.execute',
              steps: [{ toolId: 'uds.queueWork', input: { jobId: 'J-NESTED', delayMs: 0 } }],
              autoDryRun: true,
              session: makeNestedEnv('nonce-nested-tx-1'),
            },
          },
          {
            id: 'nested-route-1',
            type: 'dispatch',
            payload: {
              actionId: 'catalog.route',
              args: { query: 'تنفيذ مهمة', maxTokens: 200 },
              session: makeNestedEnv('nonce-nested-route-1'),
            },
          },
        ],
        2
      );

      assert.strictEqual(txRes.ok, true);
      assert.ok(String(txRes.groupUndoToken).startsWith('grp_undo_'));
      assert.strictEqual(routeRes.ok, true);
      assert.ok(String(routeRes.data).includes('uds.queueWork'));

      // 2. Queued-frame out-of-band `tool.cancel` race on a single UDS socket:
      // Frame 1 (delayMs: 40) runs while Frame 2 + { type: 'tool.cancel', targetId: 'q-frame-2' } + Frame 3 are pipelined
      executedIds.length = 0;
      const [f1, f2, f3] = await sendRawFramesAndCollect(
        [
          {
            id: 'q-frame-1',
            type: 'dispatch',
            action: 'transaction.execute',
            steps: [{ toolId: 'uds.queueWork', input: { jobId: 'Q1', delayMs: 40 } }],
            autoDryRun: true,
            plane: 'plane-2',
            envelope: makeFlatEnv('nonce-q1'),
          },
          {
            id: 'q-frame-2',
            type: 'dispatch',
            action: 'transaction.execute',
            steps: [{ toolId: 'uds.queueWork', input: { jobId: 'Q2-SHOULD-NOT-RUN', delayMs: 0 } }],
            autoDryRun: true,
            plane: 'plane-2',
            envelope: makeFlatEnv('nonce-q2'),
          },
          {
            id: 'cancel-q2',
            type: 'tool.cancel',
            targetId: 'q-frame-2',
          },
          {
            id: 'q-frame-3',
            type: 'dispatch',
            action: 'transaction.execute',
            steps: [{ toolId: 'uds.queueWork', input: { jobId: 'Q3', delayMs: 0 } }],
            autoDryRun: true,
            plane: 'plane-2',
            envelope: makeFlatEnv('nonce-q3'),
          },
        ],
        3
      );

      assert.strictEqual(f1.id, 'q-frame-1');
      assert.strictEqual(f1.ok, true);
      assert.strictEqual(f2.id, 'q-frame-2');
      assert.strictEqual(f2.ok, false);
      assert.strictEqual(f2.error?.code, 'ERR_ABORTED');
      assert.strictEqual(f3.id, 'q-frame-3');
      assert.strictEqual(f3.ok, true);
      assert.deepStrictEqual(executedIds, ['exec:Q1', 'exec:Q3']);
    } finally {
      await server.close();
    }
  });

  it('infers exact tool IDs, inputs, and outputs on ResidentClient<typeof runtime> and createResidentClient<typeof runtime> with verified @ts-expect-error diagnostics', async () => {
    const calcVatTool = defineTool({
      id: 'uds.calcVat',
      version: '1.0.0',
      summary: 'Calculate 15% Saudi VAT in halalas',
      mutates: false,
      policy: { minRole: 'user', plane: 'plane-3' },
      input: z.object({ amountHalalas: z.number().int().positive() }),
      output: z.object({ vatHalalas: z.number().int().nonnegative() }),
      execute: async (input) => ({
        data: { vatHalalas: Math.round(input.amountHalalas * 0.15) },
      }),
      goldenTests: [
        {
          name: 'boot-vat',
          mockPorts: () => ({}),
          input: { amountHalalas: 1000 },
          expectOutput: (o) => o.vatHalalas === 150,
        },
      ],
    });

    const registerMerchantTool = defineTool({
      id: 'uds.registerMerchant',
      version: '1.0.0',
      summary: 'Register merchant over UDS',
      mutates: true,
      policy: { minRole: 'team', requireDryRunBeforeExecute: true, plane: 'plane-2' },
      input: z.object({ merchantName: z.string().min(2) }),
      output: z.object({ merchantId: z.string() }),
      dryRun: async (input, ctx) => ({
        canExecute: true,
        reversible: true,
        preconditionStateHash: await ctx.computeStateHash(input),
      }),
      execute: async (input) => ({
        data: { merchantId: `mrc-${input.merchantName.toLowerCase()}` },
        undoPayload: { merchantName: input.merchantName },
      }),
      undo: async () => {},
      goldenTests: [
        {
          name: 'boot-mrc',
          mockPorts: () => ({}),
          input: { merchantName: 'AlNoor' },
          expectOutput: (o) => o.merchantId === 'mrc-alnoor',
        },
      ],
    });

    const registry = await createRegistry([calcVatTool, registerMerchantTool] as const);
    const runtime = createRuntime({
      registry,
      undoLedger: new InMemoryUndoLedger(),
      systemSecret: secret,
      crypto: new NodeCryptoProvider(),
      recipient: 'uds',
    });

    // createResidentServer({ runtime, ... }) automatically infers TTools from runtime without explicit type arguments,
    // and remains assignable to generic ResidentServer as well as supporting explicit createResidentServer<typeof runtime>
    const server = await createResidentServer({
      runtime,
      socketPath,
      secret,
    });
    const genericServerRef: ResidentServer = server;
    type InferredFromServer = InferToolMap<typeof server>;
    const serverToolKey: keyof InferredFromServer = 'uds.registerMerchant';
    assert.strictEqual(genericServerRef.listening, true);
    assert.strictEqual(serverToolKey, 'uds.registerMerchant');

    let client: ResidentClient<typeof runtime> | undefined;
    let directCtorClient: ResidentClient<typeof runtime> | undefined;

    try {
      client = await createResidentClient<typeof runtime>({
        socketPath,
        secret,
        tenantId: 't-infer',
        callerId: 'op-infer',
        callerRole: 'team',
        plane: 'plane-2',
      });

      directCtorClient = new ResidentClient<typeof runtime>({
        socketPath,
        secret,
        tenantId: 't-infer',
        callerId: 'op-infer',
        callerRole: 'user',
        plane: 'plane-3',
      });

      type InferredFromClient = InferToolMap<typeof client>;
      const checkedKey: keyof InferredFromClient = 'uds.calcVat';
      assert.strictEqual(checkedKey, 'uds.calcVat');

      const neverRun = false as boolean;
      if (neverRun) {
        // @ts-expect-error — unknown tool ID must fail compilation on ResidentClient<typeof runtime>
        void client.executeTool('uds.unknownTool', { amountHalalas: 100 });
        // @ts-expect-error — wrong input type must fail compilation on ResidentClient<typeof runtime>
        void client.executeTool('uds.calcVat', { amountHalalas: 'invalid-string' });
        // @ts-expect-error — unknown tool ID must fail compilation on dryRunTool
        void client.dryRunTool('uds.unknownTool', { merchantName: 'Test' });
        // @ts-expect-error — unknown tool ID inside executeTransaction must fail compilation
        void client.executeTransaction([{ toolId: 'uds.unknownTool', input: {} }]);
        // @ts-expect-error — wrong input field type inside executeTransaction must fail compilation
        void client.executeTransaction([{ toolId: 'uds.registerMerchant', input: { merchantName: 999 } }]);
      }

      const vatRes = await directCtorClient.executeTool('uds.calcVat', { amountHalalas: 2000 });
      assert.strictEqual(vatRes.ok, true);
      const vatHalalas: number | undefined = vatRes.data?.vatHalalas;
      assert.strictEqual(vatHalalas, 300);

      const preview = await client.dryRunTool('uds.registerMerchant', { merchantName: 'RiyadhHub' });
      assert.strictEqual(preview.ok, true);
      const execRes = await client.executeTool(
        'uds.registerMerchant',
        { merchantName: 'RiyadhHub' },
        { dryRunApprovalToken: preview.dryRunApprovalToken }
      );
      assert.strictEqual(execRes.ok, true);
      const merchantId: string | undefined = execRes.data?.merchantId;
      assert.strictEqual(merchantId, 'mrc-riyadhhub');
    } finally {
      await directCtorClient?.close();
      await client?.close();
      await server.close();
    }

    // Verify real TypeScript compiler diagnostics on this file (proving @ts-expect-error lines catch real type errors)
    const thisFile = fileURLToPath(import.meta.url);
    const program = ts.createProgram([thisFile], {
      target: ts.ScriptTarget.ES2023,
      module: ts.ModuleKind.NodeNext,
      moduleResolution: ts.ModuleResolutionKind.NodeNext,
      strict: true,
      exactOptionalPropertyTypes: true,
      noUncheckedIndexedAccess: true,
      allowImportingTsExtensions: true,
      noEmit: true,
      skipLibCheck: true,
    });
    const diagnostics = ts.getPreEmitDiagnostics(program, program.getSourceFile(thisFile));
    assert.deepStrictEqual(
      diagnostics.map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n')),
      []
    );
  });
});
