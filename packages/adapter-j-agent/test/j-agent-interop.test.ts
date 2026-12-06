/**
 * J-TaaC Phase 6 Pre-Link Proof — Dual-Compatible J-Agent Nested v: 1 Wire Seam & Socket Coexistence Suite
 *
 * Verifies:
 * 1. Exact J-Agent nested `v: 1` `{ payload: { v: 1, sessionId, userId, userRole, tenantId, iat, exp, nonce }, signature }`
 *    RFC 8785 JCS + constant-time 32-byte `crypto.timingSafeEqual` HMAC-SHA256 verification, claim normalization
 *    (`userId -> callerId`, `userRole -> callerRole`), tampering rejection, replay rejection (`403 ERR_REPLAYED_NONCE`),
 *    TTL/skew bounds, and `plane-1` isolation (`403_PLANE_ISOLATION_VIOLATION`).
 * 2. End-to-end raw UDS NDJSON round-trips sending raw J-Agent nested `{ id?, type?, payload: { actionId, args, session, plane } }`
 *    frames across `list`, `describe`, `dryRun`, `execute`, and `undo` with Saudi PDPL `pii_ref:<hmac_id>` tokenization
 *    (`0.0 B` raw citizen PII on UDS) + inbound RAM detokenization + `auditor` read-only enforcement + 4 MB overflow guard.
 * 3. Collision-free coexistence of forward `resolveTaacAppSocketPath(appId, runtimeDir)` (`j-taac-app-${appId}.sock`)
 *    and reverse `resolveJAgentResidentSocketPath(runtimeDir)` (`j-agent-resident.sock`) + `appId` traversal defense.
 */

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHmac, randomUUID, webcrypto } from 'node:crypto';

if (!globalThis.crypto) {
  (globalThis as unknown as { crypto: typeof webcrypto }).crypto = webcrypto;
}

import { z } from 'zod';
import {
  canonicalizeJson,
  createRegistry,
  createRuntime,
  defineTool,
  InMemoryUndoLedger,
  pii,
  PiiSessionVault,
  TaacError,
  TAAC_ERROR_CODES,
  type Role,
} from '@j-tech-sa/taac';
import { NodeCryptoProvider } from '@j-tech-sa/taac/node';
import {
  bindDomainPortToUds,
  createJAgentSessionEnvelope,
  createJAgentSessionEnvelopeSync,
  createResidentClient,
  createResidentServer,
  createSignedSessionEnvelopeSync,
  isJAgentSessionEnvelope,
  NonceReplayCache,
  normalizeResidentMessage,
  ResidentClient,
  ResidentServer,
  resolveJAgentResidentSocketPath,
  resolveTaacAppSocketPath,
  verifySessionEnvelope,
  verifySignedSessionEnvelope,
  type JAgentSignedSessionEnvelope,
  type ResidentIpcResponse,
} from '../src/index.ts';

const TEST_SECRET = 'phase6-j-agent-seam-test-hmac-secret-32b!';

/**
 * Ground-truth helper mimicking J-Agent's exact `HMAC-SHA256(secret, JCS(payload))` signing
 * without invoking J-TaaC's helper, proving true wire-level cryptographic compatibility.
 */
function signRawJAgentV1Envelope(
  payload: Record<string, unknown>,
  secret: string = TEST_SECRET
): JAgentSignedSessionEnvelope {
  const canonical = canonicalizeJson(payload);
  const signature = createHmac('sha256', Buffer.from(secret, 'utf8'))
    .update(Buffer.from(canonical, 'utf8'))
    .digest('hex');
  return {
    payload: payload as unknown as JAgentSignedSessionEnvelope['payload'],
    signature,
  };
}

/**
 * Sends a single raw JSON object line over a raw `net.Socket` and resolves the parsed NDJSON response line.
 */
function sendRawNdjsonFrame(
  socketPath: string,
  frame: unknown
): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const sock = net.connect(socketPath);
    let buf = Buffer.alloc(0);
    let settled = false;

    const finish = (err?: Error, res?: Record<string, unknown>) => {
      if (settled) return;
      settled = true;
      sock.destroy();
      if (err) reject(err);
      else resolve(res!);
    };

    sock.on('connect', () => {
      sock.write(JSON.stringify(frame) + '\n');
    });

    sock.on('data', (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk]);
      const idx = buf.indexOf(0x0a);
      if (idx !== -1) {
        const line = buf.subarray(0, idx).toString('utf8').trim();
        try {
          finish(undefined, JSON.parse(line) as Record<string, unknown>);
        } catch (err) {
          finish(err instanceof Error ? err : new Error(String(err)));
        }
      }
    });

    sock.on('error', (err) => finish(err));
    sock.on('end', () => {
      if (!settled) {
        finish(new Error('Socket ended before NDJSON newline response'));
      }
    });
  });
}

describe('Phase 6 Pre-Link Seam: J-Agent Nested v: 1 Envelope, Wire Normalization & Socket Coexistence', () => {
  describe('1. J-Agent Nested v: 1 SessionEnvelope Cryptographic Verification & Anti-Replay', () => {
    it('verifies raw J-Agent nested v: 1 envelope across all 4 NCA ECC roles and matches createJAgentSessionEnvelopeSync', async () => {
      const now = 1_760_000_000_000;
      const roles: Role[] = ['admin', 'team', 'user', 'auditor'];

      for (const role of roles) {
        const rawPayload = {
          v: 1 as const,
          sessionId: `sess-${role}`,
          userId: `usr-${role}-01`,
          userRole: role,
          tenantId: 'tenant-ksa-01',
          iat: now,
          exp: now + 30_000,
          nonce: `nonce-${role}-${randomUUID()}`,
          metadata: { channel: 'j-agent-resident', tier: 'B2' },
        };

        const rawEnv = signRawJAgentV1Envelope(rawPayload);
        const syncEnv = createJAgentSessionEnvelopeSync(rawPayload, TEST_SECRET);
        const asyncEnv = await createJAgentSessionEnvelope(rawPayload, TEST_SECRET);

        assert.equal(isJAgentSessionEnvelope(rawEnv), true);
        assert.equal(syncEnv.signature, rawEnv.signature);
        assert.equal(asyncEnv.signature, rawEnv.signature);

        const verified = verifySessionEnvelope(rawEnv, TEST_SECRET, {
          now,
          defaultPlane: role === 'admin' || role === 'team' ? 'plane-2' : 'plane-3',
        });

        assert.equal(verified.sessionId, `sess-${role}`);
        assert.equal(verified.callerId, `usr-${role}-01`);
        assert.equal(verified.callerRole, role);
        assert.equal(verified.tenantId, 'tenant-ksa-01');
        assert.equal(verified.plane, role === 'admin' || role === 'team' ? 'plane-2' : 'plane-3');
        assert.deepEqual(verified.metadata, { channel: 'j-agent-resident', tier: 'B2' });
      }
    });

    it('preserves RFC 8785 JCS key-order invariance on nested v: 1 payload', () => {
      const now = 1_760_000_000_000;
      const orderedA = {
        v: 1 as const,
        sessionId: 'sess-jcs',
        userId: 'user-jcs',
        userRole: 'team' as const,
        tenantId: 'tenant-jcs',
        iat: now,
        exp: now + 45_000,
        nonce: 'nonce-jcs-1',
        metadata: { zKey: 1, aKey: 'alpha' },
      };
      const orderedB = {
        nonce: 'nonce-jcs-1',
        metadata: { aKey: 'alpha', zKey: 1 },
        exp: now + 45_000,
        iat: now,
        tenantId: 'tenant-jcs',
        userRole: 'team' as const,
        userId: 'user-jcs',
        sessionId: 'sess-jcs',
        v: 1 as const,
      };

      const envA = signRawJAgentV1Envelope(orderedA);
      const reorderedEnvelope: JAgentSignedSessionEnvelope = {
        payload: orderedB,
        signature: envA.signature,
      };

      const verified = verifySignedSessionEnvelope(reorderedEnvelope, TEST_SECRET, { now });
      assert.equal(verified.callerId, 'user-jcs');
      assert.equal(verified.callerRole, 'team');
    });

    it('rejects tampering of any nested v: 1 payload claim or injected top-level property with 403 ERR_SIGNATURE_INVALID', () => {
      const now = 1_760_000_000_000;
      const basePayload = {
        v: 1 as const,
        sessionId: 'sess-tamper',
        userId: 'user-standard',
        userRole: 'user' as const,
        tenantId: 'tenant-a',
        iat: now,
        exp: now + 30_000,
        nonce: 'nonce-tamper-1',
      };
      const signed = signRawJAgentV1Envelope(basePayload);

      const mutations: Array<Record<string, unknown>> = [
        { ...basePayload, userRole: 'admin' }, // Privilege escalation attempt
        { ...basePayload, tenantId: 'tenant-b' }, // Cross-tenant pivot attempt
        { ...basePayload, userId: 'admin-root' },
        { ...basePayload, sessionId: 'sess-hijack' },
        { ...basePayload, nonce: 'nonce-tamper-2' },
        { ...basePayload, exp: now + 59_000 },
        { ...basePayload, v: 2 },
        { ...basePayload, injectedClaim: true },
      ];

      for (const mutated of mutations) {
        assert.throws(
          () =>
            verifySessionEnvelope(
              { payload: mutated as unknown as JAgentSignedSessionEnvelope['payload'], signature: signed.signature },
              TEST_SECRET,
              { now }
            ),
          (err: unknown) => {
            assert.ok(err instanceof TaacError);
            assert.equal(err.code, 'ERR_SIGNATURE_INVALID');
            assert.equal(err.statusCode, 403);
            return true;
          }
        );
      }

      // Top-level property injection outside `payload`
      assert.throws(
        () =>
          verifySessionEnvelope(
            { ...signed, callerRole: 'admin' } as unknown as JAgentSignedSessionEnvelope,
            TEST_SECRET,
            { now }
          ),
        (err: unknown) => {
          assert.ok(err instanceof TaacError);
          assert.equal(err.code, 'ERR_SIGNATURE_INVALID');
          assert.equal(err.statusCode, 403);
          return true;
        }
      );
    });

    it('rejects unsupported nested envelope version, invalid role, and plane-1 isolation violation', () => {
      const now = 1_760_000_000_000;

      // Validly signed v: 2 -> 400 ERR_SESSION_INVALID
      const v2Env = signRawJAgentV1Envelope({
        v: 2,
        sessionId: 'sess-v2',
        userId: 'usr-1',
        userRole: 'team',
        tenantId: 'ten-1',
        iat: now,
        exp: now + 20_000,
        nonce: 'nonce-v2',
      });
      assert.throws(
        () => verifySessionEnvelope(v2Env, TEST_SECRET, { now }),
        (err: unknown) =>
          err instanceof TaacError && err.code === 'ERR_SESSION_INVALID' && err.statusCode === 400
      );

      // Validly signed unknown role -> 403 ERR_RBAC_DENIED
      const badRoleEnv = signRawJAgentV1Envelope({
        v: 1,
        sessionId: 'sess-role',
        userId: 'usr-1',
        userRole: 'root',
        tenantId: 'ten-1',
        iat: now,
        exp: now + 20_000,
        nonce: 'nonce-role',
      });
      assert.throws(
        () => verifySessionEnvelope(badRoleEnv, TEST_SECRET, { now }),
        (err: unknown) =>
          err instanceof TaacError &&
          err.code === TAAC_ERROR_CODES.ERR_RBAC_DENIED &&
          err.statusCode === 403
      );

      // Validly signed plane-1 inside nested payload -> 403_PLANE_ISOLATION_VIOLATION
      const plane1Env = signRawJAgentV1Envelope({
        v: 1,
        sessionId: 'sess-p1',
        userId: 'usr-1',
        userRole: 'admin',
        tenantId: 'ten-1',
        plane: 'plane-1',
        iat: now,
        exp: now + 20_000,
        nonce: 'nonce-p1',
      });
      assert.throws(
        () => verifySessionEnvelope(plane1Env, TEST_SECRET, { now }),
        (err: unknown) =>
          err instanceof TaacError &&
          err.code === TAAC_ERROR_CODES.ERR_PLANE_ISOLATION_VIOLATION &&
          err.statusCode === 403
      );
    });

    it('enforces 60s max TTL, 5s clock skew tolerance, and NonceReplayCache (403 ERR_REPLAYED_NONCE) on nested v: 1 envelopes', () => {
      const now = 1_760_000_000_000;
      const nonceCache = new NonceReplayCache(100);

      const validEnv = signRawJAgentV1Envelope({
        v: 1,
        sessionId: 'sess-replay',
        userId: 'usr-1',
        userRole: 'team',
        tenantId: 'ten-1',
        iat: now,
        exp: now + 60_000,
        nonce: 'shared-nonce-001',
      });

      // First presentation succeeds
      const first = verifySessionEnvelope(validEnv, TEST_SECRET, { now, nonceCache });
      assert.equal(first.nonce, 'shared-nonce-001');

      // Second presentation of same nested envelope fails closed with 403 ERR_REPLAYED_NONCE
      assert.throws(
        () => verifySessionEnvelope(validEnv, TEST_SECRET, { now, nonceCache }),
        (err: unknown) =>
          err instanceof TaacError && err.code === 'ERR_REPLAYED_NONCE' && err.statusCode === 403
      );

      // Cross-format replay attempt (re-signing same nonce in flat envelope) ALSO fails closed
      const crossFormatFlat = createSignedSessionEnvelopeSync(
        {
          sessionId: 'sess-replay',
          tenantId: 'ten-1',
          callerId: 'usr-1',
          callerRole: 'team',
          plane: 'plane-2',
          iat: now,
          exp: now + 60_000,
          nonce: 'shared-nonce-001',
        },
        TEST_SECRET
      );
      assert.throws(
        () => verifySessionEnvelope(crossFormatFlat, TEST_SECRET, { now, nonceCache }),
        (err: unknown) =>
          err instanceof TaacError && err.code === 'ERR_REPLAYED_NONCE' && err.statusCode === 403
      );

      // Oversized TTL (60_001 ms) -> 400 ERR_SESSION_INVALID
      const oversizedTtlEnv = signRawJAgentV1Envelope({
        v: 1,
        sessionId: 'sess-ttl',
        userId: 'usr-1',
        userRole: 'team',
        tenantId: 'ten-1',
        iat: now,
        exp: now + 60_001,
        nonce: 'nonce-ttl-over',
      });
      assert.throws(
        () => verifySessionEnvelope(oversizedTtlEnv, TEST_SECRET, { now }),
        (err: unknown) =>
          err instanceof TaacError && err.code === 'ERR_SESSION_INVALID' && err.statusCode === 400
      );

      // Expired beyond 5_000 ms skew -> 401 ERR_SESSION_EXPIRED
      const expiredEnv = signRawJAgentV1Envelope({
        v: 1,
        sessionId: 'sess-exp',
        userId: 'usr-1',
        userRole: 'team',
        tenantId: 'ten-1',
        iat: now - 40_000,
        exp: now - 5_001,
        nonce: 'nonce-exp',
      });
      assert.throws(
        () => verifySessionEnvelope(expiredEnv, TEST_SECRET, { now }),
        (err: unknown) =>
          err instanceof TaacError && err.code === 'ERR_SESSION_EXPIRED' && err.statusCode === 401
      );

      // Future skew beyond 5_000 ms -> 401 ERR_CLOCK_SKEW
      const futureSkewEnv = signRawJAgentV1Envelope({
        v: 1,
        sessionId: 'sess-skew',
        userId: 'usr-1',
        userRole: 'team',
        tenantId: 'ten-1',
        iat: now + 5_001,
        exp: now + 35_000,
        nonce: 'nonce-skew',
      });
      assert.throws(
        () => verifySessionEnvelope(futureSkewEnv, TEST_SECRET, { now }),
        (err: unknown) =>
          err instanceof TaacError && err.code === 'ERR_CLOCK_SKEW' && err.statusCode === 401
      );
    });
  });

  describe('2. End-to-End UDS Round-Trips with Raw J-Agent Nested Frames & PDPL pii_ref Tokenization', () => {
    let tmpDir: string;
    let server: ResidentServer | null = null;
    const clientsToClose: ResidentClient[] = [];

    beforeEach(() => {
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'j-taac-uds-'));
    });

    afterEach(async () => {
      for (const c of clientsToClose.splice(0)) {
        await c.close().catch(() => {});
      }
      if (server) {
        await server.close().catch(() => {});
        server = null;
      }
      fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    async function createPiiInvoiceFixture() {
      interface InvoiceRecord {
        invoiceId: string;
        buyerNationalId: string;
        buyerIban: string;
        amountSar: number;
        status: 'ISSUED' | 'VOIDED';
      }

      const liveMap = new Map<string, InvoiceRecord>();
      const makeStore = (backing: Map<string, InvoiceRecord>) => ({
        async get(id: string) {
          return backing.get(id);
        },
        async save(rec: InvoiceRecord) {
          backing.set(rec.invoiceId, rec);
        },
        async remove(id: string) {
          backing.delete(id);
        },
        async count() {
          return backing.size;
        },
        async computeStateHash(input: unknown) {
          const id = (input as { invoiceId?: string })?.invoiceId ?? '';
          const existing = backing.get(id);
          return existing ? `${existing.invoiceId}:${existing.status}:${existing.amountSar}` : 'empty';
        },
      });

      const liveStore = makeStore(liveMap);

      const issueInvoiceTool = defineTool({
        id: 'zatca.issueInvoice',
        version: '1.0.0',
        summary: 'Issue governed ZATCA invoice',
        mutates: true,
        ports: {
          invoiceStore: liveStore,
          computeStateHash: (input: unknown) => liveStore.computeStateHash(input),
        } as any,
        policy: {
          minRole: 'team',
          plane: 'plane-2',
          requireDryRunBeforeExecute: true,
        },
        input: z
          .object({
            invoiceId: z.string().min(3),
            buyerNationalId: pii(z.string().regex(/^1\d{9}$/), {
              category: 'national_id',
              redaction: 'tokenize',
            }),
            buyerIban: pii(z.string().regex(/^SA\d{22}$/), {
              category: 'saudi_iban',
              redaction: 'tokenize',
            }),
            amountSar: z.number().positive(),
          })
          .strict(),
        output: z.object({
          invoiceId: z.string(),
          buyerNationalId: pii(z.string(), {
            category: 'national_id',
            redaction: 'tokenize',
          }),
          buyerIban: pii(z.string(), {
            category: 'saudi_iban',
            redaction: 'tokenize',
          }),
          vatSar: z.number(),
          totalSar: z.number(),
          status: z.enum(['ISSUED', 'VOIDED']),
        }),
        dryRun: async (input, ctx) => {
          const store = (ctx.ports as any).invoiceStore as ReturnType<typeof makeStore>;
          const existing = await store.get(input.invoiceId);
          return {
            canExecute: existing === undefined,
            preconditionStateHash: await ctx.computeStateHash(input),
            diff: {
              before: existing ?? null,
              after: {
                invoiceId: input.invoiceId,
                buyerNationalId: input.buyerNationalId,
                buyerIban: input.buyerIban,
                amountSar: input.amountSar,
                status: 'ISSUED',
              },
            },
            reversible: true,
          };
        },
        execute: async (input, ctx) => {
          const store = (ctx.ports as any).invoiceStore as ReturnType<typeof makeStore>;
          const record: InvoiceRecord = {
            invoiceId: input.invoiceId,
            buyerNationalId: input.buyerNationalId,
            buyerIban: input.buyerIban,
            amountSar: input.amountSar,
            status: 'ISSUED',
          };
          await store.save(record);
          const vatSar = Number((input.amountSar * 0.15).toFixed(2));
          return {
            data: {
              invoiceId: input.invoiceId,
              buyerNationalId: input.buyerNationalId,
              buyerIban: input.buyerIban,
              vatSar,
              totalSar: Number((input.amountSar + vatSar).toFixed(2)),
              status: 'ISSUED' as const,
            },
            undoPayload: { invoiceId: input.invoiceId },
          };
        },
        undo: async (undoData, ctx) => {
          const store = (ctx.ports as any).invoiceStore as ReturnType<typeof makeStore>;
          await store.remove((undoData as { invoiceId: string }).invoiceId);
        },
        goldenTests: [
          {
            name: 'issue-and-undo-zatca-invoice',
            mockPorts: () => {
              const mockStore = makeStore(new Map());
              return {
                invoiceStore: mockStore,
                computeStateHash: (inp: unknown) => mockStore.computeStateHash(inp),
              };
            },
            input: {
              invoiceId: 'INV-GOLDEN-1',
              buyerNationalId: '1023456789',
              buyerIban: 'SA4420000001234567891234',
              amountSar: 1000,
            },
            expectOutput: (out) => out.vatSar === 150 && out.totalSar === 1150,
            verifyUndo: true,
          },
        ],
      });

      const lookupInvoiceStatusTool = defineTool({
        id: 'zatca.invoiceCount',
        version: '1.0.0',
        summary: 'Count issued ZATCA invoices',
        mutates: false,
        ports: { invoiceStore: liveStore } as any,
        policy: {
          minRole: 'auditor',
          plane: 'plane-3',
        },
        input: z.object({}),
        output: z.object({ count: z.number() }),
        execute: async (_input, ctx) => {
          const store = (ctx.ports as any).invoiceStore as ReturnType<typeof makeStore>;
          return { data: { count: await store.count() } };
        },
        goldenTests: [
          {
            name: 'count-empty-invoices',
            mockPorts: () => ({ invoiceStore: makeStore(new Map()) }),
            input: {},
            expectOutput: (out) => out.count === 0,
          },
        ],
      });

      const registry = await createRegistry({
        tools: [issueInvoiceTool, lookupInvoiceStatusTool],
      });
      const undoLedger = new InMemoryUndoLedger();
      const piiVault = new PiiSessionVault(TEST_SECRET);
      const runtime = createRuntime({
        registry,
        undoLedger,
        piiVault,
        systemSecret: TEST_SECRET,
        crypto: new NodeCryptoProvider(),
        recipient: 'uds',
      });

      return { runtime, liveMap, piiVault };
    }

    function makeNestedSession(role: Role = 'team', plane?: 'plane-2' | 'plane-3') {
      const now = Date.now();
      return signRawJAgentV1Envelope({
        v: 1,
        sessionId: 'sess-e2e-01',
        userId: `agent-caller-${role}`,
        userRole: role,
        tenantId: 'tenant-zatca-01',
        ...(plane ? { plane } : {}),
        iat: now,
        exp: now + 60_000,
        nonce: randomUUID(),
      });
    }

    it('executes full J-Agent nested frame lifecycle (ping -> list -> describe -> dryRun -> execute -> undo) with 0.0 B raw PII over UDS', async () => {
      const { runtime, liveMap } = await createPiiInvoiceFixture();
      server = await createResidentServer({
        runtime,
        secret: TEST_SECRET,
        appId: 'zatca-slice',
        runtimeDir: tmpDir,
      });

      assert.equal(server.path, path.join(tmpDir, 'j-taac-app-zatca-slice.sock'));

      // 1. Nested ping frame
      const pingRes = await sendRawNdjsonFrame(server.path, {
        id: 'corr-ping-1',
        type: 'ping',
        payload: {},
      });
      assert.equal(pingRes.id, 'corr-ping-1');
      assert.equal(pingRes.ok, true);
      assert.equal(pingRes.status, 'ok');
      assert.equal((pingRes.result as { pong?: boolean })?.pong, true);

      // 2. Nested Zone A catalog listing (`actionId: 'list'`)
      const listRes = await sendRawNdjsonFrame(server.path, {
        id: 'corr-list-1',
        type: 'dispatch',
        payload: {
          actionId: 'list',
          args: {},
          session: makeNestedSession('team'),
          plane: 'plane-2',
        },
      });
      assert.equal(listRes.id, 'corr-list-1');
      assert.equal(listRes.ok, true);
      assert.equal(listRes.status, 'ok');
      assert.ok(typeof listRes.data === 'string' && listRes.data.includes('zatca.issueInvoice'));
      assert.equal(listRes.result, listRes.data);

      // 3. Nested Zone B hydration (`actionId: 'zatca.issueInvoice:describe'`)
      const descRes = await sendRawNdjsonFrame(server.path, {
        id: 'corr-desc-1',
        type: 'dispatch',
        payload: {
          actionId: 'zatca.issueInvoice:describe',
          args: {},
          session: makeNestedSession('team'),
          plane: 'plane-2',
        },
      });
      assert.equal(descRes.id, 'corr-desc-1');
      assert.equal(descRes.ok, true);
      assert.equal((descRes.data as { grammar_lazy?: boolean })?.grammar_lazy, true);

      // 4. Nested dryRun (`actionId: 'zatca.issueInvoice:dryRun'`) with raw Saudi National ID & IBAN
      const rawNationalId = '1098765432';
      const rawIban = 'SA4420000001234567891234';

      const dryRunRes = await sendRawNdjsonFrame(server.path, {
        id: 'corr-dry-1',
        type: 'dispatch',
        payload: {
          actionId: 'zatca.issueInvoice:dryRun',
          args: {
            invoiceId: 'INV-2026-001',
            buyerNationalId: rawNationalId,
            buyerIban: rawIban,
            amountSar: 2_000,
          },
          session: makeNestedSession('team'),
          plane: 'plane-2',
        },
      });

      assert.equal(dryRunRes.id, 'corr-dry-1');
      assert.equal(dryRunRes.ok, true);
      assert.equal(dryRunRes.status, 'ok');
      const approvalToken = dryRunRes.dryRunApprovalToken as string;
      assert.ok(typeof approvalToken === 'string' && approvalToken.length > 20);

      // PDPL Art. 29 Proof: 0.0 B raw PII in outbound dryRun frame; replaced with pii_ref:<hmac_id>
      const dryRunSerialized = JSON.stringify(dryRunRes);
      assert.equal(dryRunSerialized.includes(rawNationalId), false);
      assert.equal(dryRunSerialized.includes(rawIban), false);

      const afterDiff = (dryRunRes.diff as { after: Record<string, string> }).after;
      assert.match(afterDiff.buyerNationalId!, /^pii_ref:[0-9a-f]{16}$/);
      assert.match(afterDiff.buyerIban!, /^pii_ref:[0-9a-f]{16}$/);
      assert.equal(liveMap.size, 0, 'dryRun must not mutate backing store');

      // 5. Nested execute passing `pii_ref:<hmac_id>` handles + `dryRunApprovalToken` inside `args`
      //    (and omitting top-level `id`/`type` to prove minimal `{ payload: { actionId, args, session, plane } }` normalization!)
      const execRes = await sendRawNdjsonFrame(server.path, {
        payload: {
          actionId: 'zatca.issueInvoice',
          args: {
            invoiceId: 'INV-2026-001',
            buyerNationalId: afterDiff.buyerNationalId,
            buyerIban: afterDiff.buyerIban,
            amountSar: 2_000,
            dryRunApprovalToken: approvalToken,
          },
          session: makeNestedSession('team'),
          plane: 'plane-2',
        },
      });

      assert.equal(execRes.ok, true);
      assert.equal(execRes.status, 'ok');
      assert.ok(typeof execRes.id === 'string' && execRes.id.length > 0);

      // Verify outbound UDS response has 0.0 B raw PII while in-memory business store received detokenized raw values!
      const execSerialized = JSON.stringify(execRes);
      assert.equal(execSerialized.includes(rawNationalId), false);
      assert.equal(execSerialized.includes(rawIban), false);

      const execData = execRes.data as Record<string, unknown>;
      assert.equal(execData.buyerNationalId, afterDiff.buyerNationalId);
      assert.equal(execData.buyerIban, afterDiff.buyerIban);
      assert.equal(execData.vatSar, 300);
      assert.equal(execData.totalSar, 2_300);

      const stored = liveMap.get('INV-2026-001');
      assert.ok(stored);
      assert.equal(stored.buyerNationalId, rawNationalId);
      assert.equal(stored.buyerIban, rawIban);

      const receipt = execRes.receipt as { undoToken?: string };
      assert.ok(typeof receipt.undoToken === 'string');

      // 6. Replay of the exact same nested session envelope on UDS fails closed with 403 ERR_REPLAYED_NONCE
      const replaySession = makeNestedSession('team');
      const firstCount = await sendRawNdjsonFrame(server.path, {
        id: 'corr-replay-a',
        type: 'dispatch',
        payload: {
          actionId: 'zatca.invoiceCount',
          args: {},
          session: replaySession,
          plane: 'plane-3',
        },
      });
      assert.equal(firstCount.ok, true);
      assert.equal((firstCount.data as { count: number }).count, 1);

      const secondCountReplay = await sendRawNdjsonFrame(server.path, {
        id: 'corr-replay-b',
        type: 'dispatch',
        payload: {
          actionId: 'zatca.invoiceCount',
          args: {},
          session: replaySession,
          plane: 'plane-3',
        },
      });
      assert.equal(secondCountReplay.ok, false);
      assert.equal(secondCountReplay.status, 'error');
      assert.equal((secondCountReplay.error as { code: string; status: number }).code, 'ERR_REPLAYED_NONCE');
      assert.equal((secondCountReplay.error as { code: string; status: number }).status, 403);

      // 7. Nested undo (`actionId: 'undo'`) deterministically reverses the invoice
      const undoRes = await sendRawNdjsonFrame(server.path, {
        id: 'corr-undo-1',
        type: 'dispatch',
        payload: {
          actionId: 'undo',
          args: { undoToken: receipt.undoToken },
          session: makeNestedSession('team'),
          plane: 'plane-2',
        },
      });
      assert.equal(undoRes.id, 'corr-undo-1');
      assert.equal(undoRes.ok, true);
      assert.equal((undoRes.data as { undone: boolean }).undone, true);
      assert.equal(liveMap.size, 0);
    });

    it('enforces auditor mutation block, plane-1 rejection, 4 MB frame guard, and flat+nested coexistence on the same ResidentServer', async () => {
      let balance = 0;
      const registry = await createRegistry({
        tools: [
          defineTool({
            id: 'ledger.adjust',
            version: '1.0.0',
            summary: 'Adjust ledger balance',
            mutates: true,
            policy: { minRole: 'auditor', plane: 'plane-3' },
            input: z.object({ delta: z.number() }),
            output: z.object({ applied: z.number() }),
            dryRun: async (input) => ({
              canExecute: true,
              preconditionStateHash: 'h0',
              diff: { before: 0, after: input.delta },
            }),
            execute: async (input) => {
              balance += input.delta;
              return {
                data: { applied: input.delta },
                undoPayload: { delta: input.delta },
              };
            },
            undo: async (payload: { delta: number }) => {
              balance -= payload.delta;
            },
            goldenTests: [
              {
                name: 'adjust-golden',
                input: { delta: 50 },
                mockPorts: () => ({ computeStateHash: async () => `bal:${balance}` }),
                expectOutput: (o) => o.applied === 50,
                verifyUndo: true,
              },
            ],
          }),
        ],
      });

      const runtime = createRuntime({
        registry,
        undoLedger: new InMemoryUndoLedger(),
        systemSecret: TEST_SECRET,
        crypto: new NodeCryptoProvider(),
      });

      server = await createResidentServer({
        runtime,
        secret: TEST_SECRET,
        appId: 'ledger-guard',
        runtimeDir: tmpDir,
      });

      // 1. Auditor allowed to dryRun over nested v: 1 frame
      const auditorDryRun = await sendRawNdjsonFrame(server.path, {
        id: 'aud-dry',
        type: 'dispatch',
        payload: {
          actionId: 'ledger.adjust',
          action: 'dryRun',
          args: { delta: 100 },
          session: makeNestedSession('auditor'),
          plane: 'plane-3',
        },
      });
      assert.equal(auditorDryRun.ok, true);

      // 2. Auditor strictly blocked from mutating execute over nested v: 1 frame -> 403 ERR_FORBIDDEN
      const auditorExec = await sendRawNdjsonFrame(server.path, {
        id: 'aud-exec',
        type: 'dispatch',
        payload: {
          actionId: 'ledger.adjust',
          args: { delta: 100 },
          session: makeNestedSession('auditor'),
          plane: 'plane-3',
        },
      });
      assert.equal(auditorExec.ok, false);
      assert.equal((auditorExec.error as { status: number; code: string }).status, 403);
      assert.equal((auditorExec.error as { status: number; code: string }).code, TAAC_ERROR_CODES.ERR_FORBIDDEN);

      // 3. Plane-1 nested frame strictly rejected -> 403_PLANE_ISOLATION_VIOLATION
      const plane1Res = await sendRawNdjsonFrame(server.path, {
        id: 'p1-attempt',
        type: 'dispatch',
        payload: {
          actionId: 'ledger.adjust',
          args: { delta: 10 },
          session: makeNestedSession('admin'),
          plane: 'plane-1',
        },
      });
      assert.equal(plane1Res.ok, false);
      assert.equal((plane1Res.error as { code: string; status: number }).code, '403_PLANE_ISOLATION_VIOLATION');
      assert.equal((plane1Res.error as { code: string; status: number }).status, 403);

      // 4. Flat J-TaaC ResidentClient and nested J-Agent ResidentClient coexist seamlessly on the same server
      const flatClient = await createResidentClient({
        socketPath: server.path,
        secret: TEST_SECRET,
        wireFormat: 'flat',
      });
      const jAgentClient = await createResidentClient({
        socketPath: server.path,
        secret: TEST_SECRET,
        wireFormat: 'j-agent',
      });
      clientsToClose.push(flatClient, jAgentClient);

      const flatExec = await flatClient.send({
        id: 'flat-req-1',
        type: 'dispatch',
        action: 'execute',
        toolId: 'ledger.adjust',
        args: { delta: 25 },
        plane: 'plane-3',
        envelope: flatClient.createEnvelope({ callerRole: 'user', plane: 'plane-3' }),
      });
      assert.equal(flatExec.ok, true);
      assert.deepEqual(flatExec.data, { applied: 25 });

      const nestedExec = await jAgentClient.send({
        id: 'nested-req-1',
        type: 'dispatch',
        action: 'execute',
        toolId: 'ledger.adjust',
        args: { delta: 75 },
        plane: 'plane-3',
        envelope: jAgentClient.createJAgentEnvelope({ userRole: 'user' }),
      });
      assert.equal(nestedExec.ok, true);
      assert.deepEqual(nestedExec.data, { applied: 75 });

      // Auditor blocked from undo via nested frame as well
      const auditorUndo = await sendRawNdjsonFrame(server.path, {
        id: 'aud-undo',
        type: 'dispatch',
        payload: {
          actionId: 'undo',
          undoToken: nestedExec.receipt?.undoToken,
          session: makeNestedSession('auditor'),
          plane: 'plane-3',
        },
      });
      assert.equal(auditorUndo.ok, false);
      assert.equal((auditorUndo.error as { status: number; code: string }).status, 403);
      assert.equal((auditorUndo.error as { status: number; code: string }).code, TAAC_ERROR_CODES.ERR_FORBIDDEN);

      // 5. 4 MB frame overflow guard preserved on nested frames
      const oversizedNested = {
        id: 'overflow-nested',
        type: 'dispatch',
        payload: {
          actionId: 'ledger.adjust',
          args: { padding: 'X'.repeat(4 * 1024 * 1024 + 1024) },
          session: makeNestedSession('user'),
          plane: 'plane-3',
        },
      };
      const overflowRes = await sendRawNdjsonFrame(server.path, oversizedNested);
      assert.equal(overflowRes.ok, false);
      assert.equal((overflowRes.error as { code: string }).code, 'ERR_FRAME_OVERFLOW');
    });

    it('normalizes both flat and nested ResidentIpcMessage variants deterministically via normalizeResidentMessage', () => {
      const nestedEnv = makeNestedSession('team');
      const normalized = normalizeResidentMessage({
        payload: {
          requestId: 'req-corr-99',
          actionId: 'taac.dryRun/zatca.issueInvoice',
          args: { invoiceId: 'INV-99' },
          session: nestedEnv,
          plane: 'plane-2',
        },
      });
      assert.equal(normalized.id, 'req-corr-99');
      assert.equal(normalized.wireFormat, 'j-agent');
      assert.equal(normalized.action, 'dryRun');
      assert.equal(normalized.toolId, 'zatca.issueInvoice');
      assert.equal(normalized.plane, 'plane-2');
      assert.equal(normalized.envelope, nestedEnv);
    });

    it('supports dryRun -> execute on tools returning custom preconditionStateHash without ports.computeStateHash while catching real TOCTOU state drift and summary PII leaks', async () => {
      let stateVersion = 1;
      const piiVault = new PiiSessionVault(TEST_SECRET);

      const rotateTool = defineTool({
        id: 'vault.rotateKey',
        version: '1.0.0',
        summary: 'Rotate tenant key',
        mutates: true,
        policy: {
          minRole: 'team',
          plane: 'plane-2',
          requireDryRunBeforeExecute: true,
        },
        input: z
          .object({
            ownerNationalId: pii(z.string().regex(/^1\d{9}$/), {
              category: 'national_id',
              redaction: 'tokenize',
            }),
            epoch: z.number().int().positive(),
          })
          .strict(),
        output: z.object({
          rotatedToEpoch: z.number(),
          previousVersion: z.number(),
        }),
        dryRun: async (input) => ({
          canExecute: true,
          preconditionStateHash: `vault-v${stateVersion}`,
          summary: `Preview rotation for citizen ${input.ownerNationalId} at v${stateVersion}`,
          diff: {
            before: { version: stateVersion },
            after: { version: stateVersion + 1, echoedOwner: input.ownerNationalId },
          },
          reversible: true,
        }),
        execute: async (input) => {
          const prev = stateVersion;
          stateVersion += 1;
          return {
            data: { rotatedToEpoch: input.epoch, previousVersion: prev },
            undoPayload: { prev },
          };
        },
        undo: async (undoData) => {
          stateVersion = (undoData as { prev: number }).prev;
        },
        goldenTests: [
          {
            name: 'rotate-golden',
            input: { ownerNationalId: '1011223344', epoch: 2 },
            mockPorts: () => ({ computeStateHash: async () => `vault-v${stateVersion}` }),
            expectOutput: (out) => out.rotatedToEpoch === 2,
            verifyUndo: true,
          },
        ],
      });

      const registry = await createRegistry({ tools: [rotateTool] });
      const runtime = createRuntime({
        registry,
        undoLedger: new InMemoryUndoLedger(),
        piiVault,
        systemSecret: TEST_SECRET,
        crypto: new NodeCryptoProvider(),
        recipient: 'uds',
      });

      server = await createResidentServer({
        runtime,
        secret: TEST_SECRET,
        appId: 'state-hash-repro',
        runtimeDir: tmpDir,
      });

      const rawNid = '1055667788';
      const preTokenizedNid = piiVault.tokenize(rawNid, 'national_id');

      // 1. Nested `actionId: 'dryRun'` passing `pii_ref:<16hex>` handle -> 0.0 B raw PII in summary or renamed diff field!
      const dryRes = await sendRawNdjsonFrame(server.path, {
        id: 'dry-custom-hash-1',
        type: 'dispatch',
        payload: {
          actionId: 'dryRun',
          toolId: 'vault.rotateKey',
          args: { ownerNationalId: preTokenizedNid, epoch: 10 },
          session: makeNestedSession('team'),
          plane: 'plane-2',
        },
      });
      assert.equal(dryRes.ok, true);
      assert.equal(JSON.stringify(dryRes).includes(rawNid), false, '0.0 B raw PII must leak in dryRun summary or diff');
      const token1 = dryRes.dryRunApprovalToken as string;
      assert.ok(typeof token1 === 'string' && token1.length > 20);

      // 2. Nested `execute` with `dryRunApprovalToken` inside `args` succeeds cleanly!
      const execOk = await sendRawNdjsonFrame(server.path, {
        id: 'exec-custom-hash-1',
        type: 'dispatch',
        payload: {
          actionId: 'vault.rotateKey',
          args: {
            ownerNationalId: preTokenizedNid,
            epoch: 10,
            dryRunApprovalToken: token1,
          },
          session: makeNestedSession('team'),
          plane: 'plane-2',
        },
      });
      assert.equal(execOk.ok, true);
      assert.equal((execOk.data as { rotatedToEpoch: number }).rotatedToEpoch, 10);

      // 3. Issue second dryRun, mutate state externally, verify execute fails closed with 409 ERR_DRYRUN_STATE_DRIFT
      const dryRes2 = await sendRawNdjsonFrame(server.path, {
        id: 'dry-custom-hash-2',
        type: 'dispatch',
        payload: {
          actionId: 'dryRun',
          toolId: 'vault.rotateKey',
          args: { ownerNationalId: preTokenizedNid, epoch: 11 },
          session: makeNestedSession('team'),
          plane: 'plane-2',
        },
      });
      assert.equal(dryRes2.ok, true);

      // Concurrent drift before execute
      stateVersion += 99;

      const execDrift = await sendRawNdjsonFrame(server.path, {
        id: 'exec-custom-hash-drift',
        type: 'dispatch',
        payload: {
          actionId: 'vault.rotateKey',
          args: {
            ownerNationalId: preTokenizedNid,
            epoch: 11,
            dryRunApprovalToken: dryRes2.dryRunApprovalToken,
          },
          session: makeNestedSession('team'),
          plane: 'plane-2',
        },
      });
      assert.equal(execDrift.ok, false);
      assert.equal((execDrift.error as { status: number; code: string }).status, 409);
      assert.equal((execDrift.error as { status: number; code: string }).code, TAAC_ERROR_CODES.ERR_DRYRUN_STATE_DRIFT);
    });

    it('blocks privilege-escalation undo attempts on admin/plane-2 undoTokens by lower-ranked roles (403 ERR_RBAC_DENIED)', async () => {
      let currentFlag = 'initial';
      const undoLedger = new InMemoryUndoLedger();

      const adminResetTool = defineTool({
        id: 'gov.adminReset',
        version: '1.0.0',
        summary: 'Admin-only governance reset',
        mutates: true,
        policy: {
          minRole: 'admin',
          plane: 'plane-2',
        },
        input: z.object({ nextFlag: z.string() }),
        output: z.object({ flag: z.string() }),
        dryRun: async (input) => ({
          canExecute: true,
          preconditionStateHash: currentFlag,
          diff: { before: currentFlag, after: input.nextFlag },
        }),
        execute: async (input) => {
          const prev = currentFlag;
          currentFlag = input.nextFlag;
          return {
            data: { flag: currentFlag },
            undoPayload: { prev },
          };
        },
        undo: async (undoData) => {
          currentFlag = (undoData as { prev: string }).prev;
        },
        goldenTests: [
          {
            name: 'admin-reset-golden',
            input: { nextFlag: 'reset' },
            mockPorts: () => ({ computeStateHash: async () => currentFlag }),
            expectOutput: (out) => out.flag === 'reset',
            verifyUndo: true,
          },
        ],
      });

      currentFlag = 'initial';
      const registry = await createRegistry({ tools: [adminResetTool] });
      const runtime = createRuntime({
        registry,
        undoLedger,
        systemSecret: TEST_SECRET,
        crypto: new NodeCryptoProvider(),
      });

      server = await createResidentServer({
        runtime,
        secret: TEST_SECRET,
        appId: 'undo-rbac-guard',
        runtimeDir: tmpDir,
      });

      // 1. Admin executes plane-2 minRole:'admin' tool
      const adminExec = await sendRawNdjsonFrame(server.path, {
        id: 'adm-exec-1',
        type: 'dispatch',
        payload: {
          actionId: 'gov.adminReset',
          args: { nextFlag: 'locked-down' },
          session: makeNestedSession('admin'),
          plane: 'plane-2',
        },
      });
      assert.equal(adminExec.ok, true);
      assert.equal(currentFlag, 'locked-down');
      const undoToken = (adminExec.receipt as { undoToken: string }).undoToken;
      assert.ok(undoToken);

      // 2. `user` (plane-3) attempts `undo` -> strictly blocked with 403 ERR_RBAC_DENIED, ledger stays ACTIVE
      const userUndo = await sendRawNdjsonFrame(server.path, {
        id: 'usr-undo-escalate',
        type: 'dispatch',
        payload: {
          actionId: 'undo',
          args: { undoToken },
          session: makeNestedSession('user'),
          plane: 'plane-3',
        },
      });
      assert.equal(userUndo.ok, false);
      assert.equal((userUndo.error as { status: number; code: string }).status, 403);
      assert.equal((userUndo.error as { status: number; code: string }).code, TAAC_ERROR_CODES.ERR_RBAC_DENIED);
      assert.equal(currentFlag, 'locked-down');
      assert.equal((await undoLedger.getUndoRecord(undoToken))?.status, 'ACTIVE');

      // 3. `team` (plane-2, but < minRole:'admin') attempts `undo` -> strictly blocked with 403 ERR_RBAC_DENIED
      const teamUndo = await sendRawNdjsonFrame(server.path, {
        id: 'team-undo-escalate',
        type: 'dispatch',
        payload: {
          actionId: 'undo',
          args: { undoToken },
          session: makeNestedSession('team'),
          plane: 'plane-2',
        },
      });
      assert.equal(teamUndo.ok, false);
      assert.equal((teamUndo.error as { status: number; code: string }).status, 403);
      assert.equal((teamUndo.error as { status: number; code: string }).code, TAAC_ERROR_CODES.ERR_RBAC_DENIED);
      assert.equal(currentFlag, 'locked-down');
      assert.equal((await undoLedger.getUndoRecord(undoToken))?.status, 'ACTIVE');

      // 4. `admin` (plane-2) dispatches `undo` -> succeeds and reverses mutation
      const adminUndo = await sendRawNdjsonFrame(server.path, {
        id: 'adm-undo-ok',
        type: 'dispatch',
        payload: {
          actionId: 'undo',
          args: { undoToken },
          session: makeNestedSession('admin'),
          plane: 'plane-2',
        },
      });
      assert.equal(adminUndo.ok, true);
      assert.equal(currentFlag, 'initial');
      assert.equal((await undoLedger.getUndoRecord(undoToken))?.status, 'UNDONE');
    });
  });

  describe('3. Forward vs Reverse UDS Socket Helpers & Zero-Collision Coexistence', () => {
    let tmpDir: string;
    let forwardServer: ResidentServer | null = null;
    let reverseBridgeServer: net.Server | null = null;
    const clientsToClose: ResidentClient[] = [];

    beforeEach(() => {
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'j-taac-uds-'));
    });

    afterEach(async () => {
      for (const c of clientsToClose.splice(0)) {
        await c.close().catch(() => {});
      }
      if (forwardServer) {
        await forwardServer.close().catch(() => {});
        forwardServer = null;
      }
      if (reverseBridgeServer) {
        await new Promise<void>((resolve) => reverseBridgeServer!.close(() => resolve()));
        reverseBridgeServer = null;
      }
      fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    it('resolves distinct forward (j-taac-app-${appId}.sock) and reverse (j-agent-resident.sock) paths and honors XDG_RUNTIME_DIR', () => {
      assert.equal(
        resolveTaacAppSocketPath('zatca-erp', '/run/user/1000/'),
        '/run/user/1000/j-taac-app-zatca-erp.sock'
      );
      assert.equal(
        resolveJAgentResidentSocketPath('/run/user/1000/'),
        '/run/user/1000/j-agent-resident.sock'
      );
      assert.notEqual(
        resolveTaacAppSocketPath('default', tmpDir),
        resolveJAgentResidentSocketPath(tmpDir)
      );

      const prevXdg = process.env.XDG_RUNTIME_DIR;
      try {
        process.env.XDG_RUNTIME_DIR = '/var/run/xdg-test';
        assert.equal(
          resolveTaacAppSocketPath('billing_01'),
          '/var/run/xdg-test/j-taac-app-billing_01.sock'
        );
        assert.equal(
          resolveJAgentResidentSocketPath(),
          '/var/run/xdg-test/j-agent-resident.sock'
        );

        delete process.env.XDG_RUNTIME_DIR;
        const expectedUid = typeof process.getuid === 'function' ? process.getuid() : 'default';
        const expectedPerUidDir = `/tmp/j-taac-${expectedUid}`;
        assert.equal(
          resolveTaacAppSocketPath('billing_01'),
          `${expectedPerUidDir}/j-taac-app-billing_01.sock`
        );
        assert.equal(
          resolveJAgentResidentSocketPath(),
          `${expectedPerUidDir}/j-agent-resident.sock`
        );
        // Lazy path resolution must not eagerly create non-existent directories on disk
        const lazyNonExistentDir = path.join(tmpDir, 'never-created-by-resolve');
        assert.equal(
          resolveTaacAppSocketPath('billing_01', lazyNonExistentDir),
          `${lazyNonExistentDir}/j-taac-app-billing_01.sock`
        );
        assert.equal(fs.existsSync(lazyNonExistentDir), false);
      } finally {
        if (prevXdg === undefined) {
          delete process.env.XDG_RUNTIME_DIR;
        } else {
          process.env.XDG_RUNTIME_DIR = prevXdg;
        }
      }
    });

    it('fails closed with 400 ERR_INVALID_HOST_ID on path traversal or invalid characters in appId', () => {
      const runtime = createRuntime();
      const maliciousAppIds: unknown[] = [
        '',
        '../escape',
        '../../etc/passwd',
        'app/subdir',
        'app\\subdir',
        'app.with.dots',
        'app with spaces',
        'app*wildcard',
        'app\0null',
        null,
        undefined,
        Symbol('bad'),
      ];

      for (const badId of maliciousAppIds) {
        assert.throws(
          () => resolveTaacAppSocketPath(badId as string, tmpDir),
          (err: unknown) =>
            err instanceof TaacError &&
            err.code === 'ERR_INVALID_HOST_ID' &&
            err.statusCode === 400
        );
      }

      assert.throws(
        () =>
          new ResidentServer({
            runtime,
            secret: TEST_SECRET,
            appId: '../traversal',
            runtimeDir: tmpDir,
          }),
        (err: unknown) =>
          err instanceof TaacError &&
          err.code === 'ERR_INVALID_HOST_ID' &&
          err.statusCode === 400
      );
    });

    it('runs forward ResidentServer (j-taac-app-*.sock) and reverse bindDomainPortToUds (j-agent-resident.sock) simultaneously in the same runtimeDir with zero socket collision', async () => {
      // 1. Start a mock J-Agent ResidentAgenticBridge on the reverse socket (`${tmpDir}/j-agent-resident.sock`)
      //    speaking exact `{ id, type: 'dispatch', payload: { actionId, args, session, plane } }` -> `{ id, ok: true, result, latencyMs }`
      const reverseSocketPath = resolveJAgentResidentSocketPath(tmpDir);
      const bridgeNonceCache = new NonceReplayCache(100);

      reverseBridgeServer = net.createServer((sock) => {
        let buf = Buffer.alloc(0);
        sock.on('data', (chunk: Buffer) => {
          buf = Buffer.concat([buf, chunk]);
          let idx: number;
          while ((idx = buf.indexOf(0x0a)) !== -1) {
            const line = buf.subarray(0, idx).toString('utf8').trim();
            buf = buf.subarray(idx + 1);
            if (!line) continue;

            const req = JSON.parse(line) as {
              id: string;
              type: string;
              payload: {
                actionId: string;
                args: { blobHandle: string };
                session: JAgentSignedSessionEnvelope;
                plane: string;
              };
            };

            // Verify J-TaaC reverse client sent a genuine J-Agent nested v: 1 session envelope!
            assert.equal(isJAgentSessionEnvelope(req.payload.session), true);
            const verified = verifySessionEnvelope(req.payload.session, TEST_SECRET, {
              nonceCache: bridgeNonceCache,
            });
            assert.equal(verified.callerRole, 'team');
            assert.equal(req.payload.actionId, 'ocr.recognize');

            const bridgeReply = {
              id: req.id,
              ok: true,
              result: {
                vendorName: 'Al-haramain Supply Co.',
                extractedTotalSar: 4_600,
                sourceHandle: req.payload.args.blobHandle,
              },
              latencyMs: 0.12,
            };
            sock.write(JSON.stringify(bridgeReply) + '\n');
          }
        });
      });

      await new Promise<void>((resolve) => reverseBridgeServer!.listen(reverseSocketPath, resolve));

      // 2. Bind reverse OCR port using ResidentClient default socket resolution (`resolveJAgentResidentSocketPath(tmpDir)`)
      const reverseClient = new ResidentClient({
        runtimeDir: tmpDir,
        secret: TEST_SECRET,
        wireFormat: 'j-agent',
      });
      clientsToClose.push(reverseClient);
      assert.equal(reverseClient.path, path.join(tmpDir, 'j-agent-resident.sock'));

      const liveOcrPort = bindDomainPortToUds<{
        recognize(input: { blobHandle: string }): Promise<{
          vendorName: string;
          extractedTotalSar: number;
          sourceHandle: string;
        }>;
      }>('ocr', reverseClient);

      const scanReceiptTool = defineTool({
        id: 'zatca.scanReceipt',
        version: '1.0.0',
        summary: 'Scan receipt via host OCR',
        mutates: false,
        ports: { ocr: liveOcrPort } as any,
        policy: { minRole: 'team', plane: 'plane-2' },
        input: z.object({ blobHandle: z.string() }),
        output: z.object({
          vendorName: z.string(),
          extractedTotalSar: z.number(),
          sourceHandle: z.string(),
        }),
        execute: async (input, ctx) => {
          const ocr = (ctx.ports as any).ocr as typeof liveOcrPort;
          const recognized = await ocr.recognize({ blobHandle: input.blobHandle });
          return { data: recognized };
        },
        goldenTests: [
          {
            name: 'scan-receipt-golden',
            mockPorts: () => ({
              ocr: {
                async recognize(inp: { blobHandle: string }) {
                  return {
                    vendorName: 'Mock Vendor',
                    extractedTotalSar: 100,
                    sourceHandle: inp.blobHandle,
                  };
                },
              },
            }),
            input: { blobHandle: `blob:sha256:${'a'.repeat(64)}` },
            expectOutput: (out) => out.extractedTotalSar === 100,
          },
        ],
      });

      const registry = await createRegistry({ tools: [scanReceiptTool] });
      const runtime = createRuntime({
        registry,
        systemSecret: TEST_SECRET,
        crypto: new NodeCryptoProvider(),
      });

      // 3. Start forward ResidentServer in the SAME `tmpDir` with `socketPath` omitted -> `j-taac-app-zatca.sock`
      forwardServer = await createResidentServer({
        runtime,
        secret: TEST_SECRET,
        appId: 'zatca',
        runtimeDir: tmpDir,
      });
      assert.equal(forwardServer.path, path.join(tmpDir, 'j-taac-app-zatca.sock'));
      assert.notEqual(forwardServer.path, reverseClient.path);

      // 4. Send forward J-Agent nested request -> ResidentServer -> Tool -> Reverse UDS Client -> Mock J-Agent Bridge -> Back!
      const blobHandle = `blob:sha256:${'b'.repeat(64)}`;
      const now = Date.now();
      const forwardRes: ResidentIpcResponse = (await sendRawNdjsonFrame(forwardServer.path, {
        id: 'bi-dir-1',
        type: 'dispatch',
        payload: {
          actionId: 'zatca.scanReceipt',
          args: { blobHandle },
          session: signRawJAgentV1Envelope({
            v: 1,
            sessionId: 'sess-bidir',
            userId: 'usr-fin-01',
            userRole: 'team',
            tenantId: 'ten-ksa',
            iat: now,
            exp: now + 60_000,
            nonce: randomUUID(),
          }),
          plane: 'plane-2',
        },
      })) as unknown as ResidentIpcResponse;

      assert.equal(forwardRes.ok, true);
      assert.equal(forwardRes.status, 'ok');
      assert.deepEqual(forwardRes.data, {
        vendorName: 'Al-haramain Supply Co.',
        extractedTotalSar: 4_600,
        sourceHandle: blobHandle,
      });

      // 5. Explicit `socketPath` override on ResidentServer remains 100% honored for backward compatibility
      const customPath = path.join(tmpDir, 'explicit-custom.sock');
      const customServer = await createResidentServer({
        runtime,
        secret: TEST_SECRET,
        appId: 'ignored-when-explicit',
        runtimeDir: tmpDir,
        socketPath: customPath,
      });
      try {
        assert.equal(customServer.path, customPath);
      } finally {
        await customServer.close();
      }
    });
  });
});
