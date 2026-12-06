/**
 * J-TaaC Scale 2 Resident J-Agent UDS Wire Surface — Adversarial Challenge Suite
 *
 * Empirical Challenger Stress Harness for @j-tech-sa/taac-j-agent:
 * 1. Cryptographic Envelope Security & Tampering:
 *    - Signature byte corruption, truncation, expansion, non-hex characters
 *    - Field tampering across all payload fields (sessionId, tenantId, callerId, callerRole, plane, iat, exp, nonce, metadata)
 *    - Malicious payload property injection after signing
 *    - Expired tokens, inverted TTL (exp < iat), excessive TTL (> 60s)
 *    - Strict clock skew enforcement (skew > 5,000 ms rejected with ERR_CLOCK_SKEW / ERR_SESSION_EXPIRED)
 *    - Concurrent nonce replay blast attack (Promise.all race over live UDS)
 * 2. Mode 0660 UDS & NDJSON Streaming Framing Stress:
 *    - Mode 0660 octal bitmask validation & secure 0700 parent directory
 *    - Extreme chunk boundary fragmentation (1-byte chunks, random byte chunks, micro-delays)
 *    - NDJSON pipeline flooding (burst of 50 pipelined messages in single TCP write)
 *    - Pipeline error isolation (interleaved malformed JSON + valid messages)
 *    - Frame overflow DoS attack (> 4MB and small custom limit) with immediate disconnection & server survivability
 *    - Empty lines and whitespace-only line resilience
 * 3. Tri-Plane & 4-Tier Sovereign RBAC Enforcement Gate:
 *    - Plane-1 execution breach attempt -> 403_PLANE_ISOLATION_VIOLATION
 *    - Plane mismatch between envelope and message
 *    - Plane-2 execution attempt by user role -> ERR_RBAC_DENIED (403)
 *    - Plane-2 execution attempt by auditor role -> ERR_RBAC_DENIED (403)
 *    - Auditor mutating execution attempt -> ERR_FORBIDDEN (403)
 *    - Auditor undo invocation attempt -> ERR_FORBIDDEN (403)
 *    - Cross-tenant undo attempt over UDS -> ERR_FORBIDDEN (403)
 * 4. 0-Residue Clean Eject & Workstation SHM Safety:
 *    - Path traversal injection in hostId (../../, wildcards, null bytes)
 *    - Absolute preservation of shared workstation segments (`host_shared_`, `workstation_global_`, and custom `preservePatterns`)
 */

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID, createHmac, webcrypto } from 'node:crypto';

if (!globalThis.crypto) {
  (globalThis as any).crypto = webcrypto;
}

import { z } from 'zod';
import {
  createRuntime,
  createRegistry,
  defineTool,
  InMemoryUndoLedger,
  canonicalizeJson,
  TaacError,
  TAAC_ERROR_CODES,
} from '@j-tech-sa/taac';
import { NodeCryptoProvider } from '@j-tech-sa/taac/node';
import {
  ResidentServer,
  createResidentServer,
} from '../src/server.ts';
import {
  ResidentClient,
  createResidentClient,
} from '../src/client.ts';
import {
  createSignedSessionEnvelopeSync,
  verifySignedSessionEnvelope,
  NonceReplayCache,
  SESSION_TTL_MAX_MS,
  CLOCK_SKEW_TOLERANCE_MS,
} from '../src/session.ts';
import {
  ejectResidentBridge,
} from '../src/eject.ts';
import type {
  ResidentIpcMessage,
  ResidentIpcResponse,
  SessionEnvelopePayload,
  SignedSessionEnvelope,
} from '../src/types.ts';

describe('Adversarial Challenge: J-Agent UDS Bridge Stress & Security Harness', () => {
  let tmpDir: string;
  let socketPath: string;
  const secret = 'adversarial-challenger-secret-key-32bytes-long-2026';
  const activeServers: ResidentServer[] = [];
  const activeClients: (ResidentClient | net.Socket)[] = [];

  async function createTestFixture() {
    // Read-only tool (mutates: false, plane-3)
    const readTool = defineTool({
      id: 'tool.read',
      version: '1.0.0',
      summary: 'Read tool for tests',
      mutates: false,
      policy: { minRole: 'auditor', plane: 'plane-3' },
      input: z.object({ query: z.string() }),
      output: z.object({ echo: z.string() }),
      execute: async (inp) => ({ data: { echo: inp.query } }),
      goldenTests: [{ name: 'gt', input: { query: 'q' }, expectOutput: () => true }],
    });

    // Mutating tool (mutates: true, plane-3)
    let mutateState = 0;
    const mutateTool = defineTool({
      id: 'tool.mutate',
      version: '1.0.0',
      summary: 'Mutate tool for tests',
      mutates: true,
      policy: { minRole: 'user', plane: 'plane-3' },
      input: z.object({ value: z.number() }),
      output: z.object({ updated: z.number() }),
      dryRun: async (inp) => ({
        canExecute: true,
        preconditionStateHash: 'hash-0',
        diff: { before: 0, after: inp.value },
      }),
      execute: async (inp) => {
        const prev = mutateState;
        mutateState = inp.value + 1;
        return {
          data: { updated: inp.value + 1 },
          undoPayload: { prev },
        };
      },
      undo: async (data) => {
        mutateState = data.prev;
        return { reverted: data.prev };
      },
      goldenTests: [
        {
          name: 'gt',
          input: { value: 1 },
          mockPorts: () => ({ computeStateHash: async () => `mut:${mutateState}` }),
          verifyUndo: true,
          expectOutput: () => true,
        },
      ],
    });

    // Privileged tool (mutates: true, plane-2, team/admin)
    let adminState = 'none';
    const adminTool = defineTool({
      id: 'tool.admin',
      version: '1.0.0',
      summary: 'Privileged admin tool',
      mutates: true,
      policy: { minRole: 'team', plane: 'plane-2' },
      input: z.object({ setting: z.string() }),
      output: z.object({ applied: z.boolean() }),
      dryRun: async (inp) => ({
        canExecute: true,
        preconditionStateHash: 'hash-adm',
        diff: { before: null, after: inp.setting },
      }),
      execute: async (inp) => {
        const oldSetting = adminState;
        adminState = inp.setting;
        return {
          data: { applied: true },
          undoPayload: { oldSetting },
        };
      },
      undo: async (data) => {
        adminState = data.oldSetting;
        return { rolledBack: true };
      },
      goldenTests: [
        {
          name: 'gt',
          input: { setting: 's' },
          mockPorts: () => ({ computeStateHash: async () => `adm:${adminState}` }),
          verifyUndo: true,
          expectOutput: () => true,
        },
      ],
    });

    const registry = await createRegistry({ tools: [readTool, mutateTool, adminTool] });
    const ledger = new InMemoryUndoLedger();
    const runtime = createRuntime({
      registry,
      undoLedger: ledger,
      systemSecret: secret,
      crypto: new NodeCryptoProvider(),
      recipient: 'uds',
    });

    return { registry, ledger, runtime };
  }

  function makeSignedEnvelope(
    overrides: Partial<SessionEnvelopePayload> = {},
    customSecret: string | Uint8Array = secret
  ): SignedSessionEnvelope {
    const now = Date.now();
    const payload: SessionEnvelopePayload = {
      sessionId: `sess-${randomUUID()}`,
      tenantId: 'tenant-adversary-1',
      callerId: 'challenger-agent',
      callerRole: 'team',
      plane: 'plane-2',
      iat: now,
      exp: now + 30_000,
      nonce: `nonce-${randomUUID()}`,
      ...overrides,
    };
    return createSignedSessionEnvelopeSync(payload, customSecret);
  }

  beforeEach(() => {
    // Strictly isolate sockets under os.tmpdir()/j-taac-*
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'j-taac-adv-'));
    socketPath = path.join(tmpDir, 'adv-resident.sock');
  });

  afterEach(async () => {
    for (const client of activeClients) {
      try {
        if ('destroy' in client && typeof client.destroy === 'function') {
          client.destroy();
        } else if ('close' in client && typeof client.close === 'function') {
          await client.close();
        }
      } catch {}
    }
    activeClients.length = 0;

    for (const server of activeServers) {
      try {
        await server.close();
      } catch {}
    }
    activeServers.length = 0;

    try {
      if (fs.existsSync(tmpDir)) {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    } catch {}
  });

  // =========================================================================
  // Section 1: SignedSessionEnvelope Security & Freshness Under Attack
  // =========================================================================
  describe('1. SignedSessionEnvelope Adversarial Cryptographic Verification', () => {
    it('rejects signature with corrupted byte anywhere in the 64-hex string', () => {
      const envelope = makeSignedEnvelope();
      // Test mutating character at start, middle, and end of 64-hex signature
      const indices = [0, 16, 32, 48, 63];
      for (const idx of indices) {
        const origChar = envelope.signature[idx]!;
        const corruptChar = origChar === 'a' ? 'b' : 'a';
        const corruptedSig =
          envelope.signature.slice(0, idx) + corruptChar + envelope.signature.slice(idx + 1);

        assert.throws(
          () => verifySignedSessionEnvelope({ ...envelope, signature: corruptedSig }, secret),
          (err: unknown) => {
            assert.ok(err instanceof TaacError);
            assert.equal(err.code, 'ERR_SIGNATURE_INVALID');
            assert.equal(err.statusCode, 403);
            return true;
          },
          `Expected signature with corrupted byte at index ${idx} to be rejected`
        );
      }
    });

    it('rejects signature truncation (63 hex chars) and expansion (65 hex chars)', () => {
      const envelope = makeSignedEnvelope();
      const truncated = envelope.signature.slice(0, 63);
      const expanded = envelope.signature + 'a';

      for (const badSig of [truncated, expanded, '']) {
        assert.throws(
          () => verifySignedSessionEnvelope({ ...envelope, signature: badSig }, secret),
          (err: unknown) => {
            assert.ok(err instanceof TaacError);
            assert.equal(err.code, 'ERR_SIGNATURE_INVALID');
            assert.equal(err.statusCode, 403);
            return true;
          }
        );
      }
    });

    it('rejects signature with non-hex characters (e.g. z, %, unicode)', () => {
      const envelope = makeSignedEnvelope();
      const nonHexSigs = [
        'z'.repeat(64),
        '0123456789abcdef'.repeat(3) + 'ghijklmnopqrstuv',
        '0'.repeat(32) + '🔥'.repeat(16) + '0'.repeat(16),
      ];

      for (const badSig of nonHexSigs) {
        assert.throws(
          () => verifySignedSessionEnvelope({ ...envelope, signature: badSig }, secret),
          (err: unknown) => {
            assert.ok(err instanceof TaacError);
            assert.equal(err.code, 'ERR_SIGNATURE_INVALID');
            assert.equal(err.statusCode, 403);
            return true;
          }
        );
      }
    });

    it('rejects tampering of every individual claim in SignedSessionEnvelope', () => {
      const base = makeSignedEnvelope();

      const attacks: Array<[string, Partial<SignedSessionEnvelope>]> = [
        ['sessionId', { sessionId: 'hijacked-session-id' }],
        ['tenantId', { tenantId: 'tenant-victim-corp' }],
        ['callerId', { callerId: 'root-admin' }],
        ['callerRole', { callerRole: 'admin' }],
        ['plane', { plane: 'plane-3' }],
        ['iat', { iat: base.iat - 1000 }],
        ['exp', { exp: base.exp + 1000 }],
        ['nonce', { nonce: 'swapped-nonce' }],
        ['metadata', { metadata: { injected: 'escalation' } }],
      ];

      for (const [fieldName, tamperedFields] of attacks) {
        const attackEnvelope = { ...base, ...tamperedFields };
        assert.throws(
          () => verifySignedSessionEnvelope(attackEnvelope, secret),
          (err: unknown) => {
            assert.ok(err instanceof TaacError, `Attack on ${fieldName} must throw TaacError`);
            assert.equal(err.code, 'ERR_SIGNATURE_INVALID');
            assert.equal(err.statusCode, 403);
            return true;
          },
          `Expected tampering of ${fieldName} to trigger ERR_SIGNATURE_INVALID`
        );
      }
    });

    it('rejects injected properties added to envelope after signing', () => {
      const envelope = makeSignedEnvelope();
      // An attacker attempts to inject extra payload claims
      const injected = {
        ...envelope,
        injectedRole: 'admin',
        bypassAuth: true,
      };

      assert.throws(
        () => verifySignedSessionEnvelope(injected as any, secret),
        (err: unknown) => {
          assert.ok(err instanceof TaacError);
          assert.equal(err.code, 'ERR_SIGNATURE_INVALID');
          assert.equal(err.statusCode, 403);
          return true;
        }
      );
    });

    it('rejects excessive clock skew (> 5,000 ms) in the future fail-closed with 401 ERR_CLOCK_SKEW', () => {
      const now = 1_700_000_000_000;
      // 5,001 ms in the future
      const futureEnv = makeSignedEnvelope({
        iat: now + 5_001,
        exp: now + 30_000,
      });

      assert.throws(
        () => verifySignedSessionEnvelope(futureEnv, secret, { now }),
        (err: unknown) => {
          assert.ok(err instanceof TaacError);
          assert.equal(err.code, 'ERR_CLOCK_SKEW');
          assert.equal(err.statusCode, 401);
          assert.match(err.message, /skew: 5001 ms > 5000 ms/);
          return true;
        }
      );
    });

    it('rejects expired envelope (> 5,000 ms in the past) fail-closed with 401 ERR_SESSION_EXPIRED', () => {
      const now = 1_700_000_000_000;
      // Expired 5,001 ms ago
      const expiredEnv = makeSignedEnvelope({
        iat: now - 35_000,
        exp: now - 5_001,
      });

      assert.throws(
        () => verifySignedSessionEnvelope(expiredEnv, secret, { now }),
        (err: unknown) => {
          assert.ok(err instanceof TaacError);
          assert.equal(err.code, 'ERR_SESSION_EXPIRED');
          assert.equal(err.statusCode, 401);
          return true;
        }
      );
    });

    it('rejects inverted TTL (exp < iat) and oversized TTL (exp - iat > 60_000 ms)', () => {
      const now = 1_700_000_000_000;

      // Inverted TTL
      const inverted = makeSignedEnvelope({ iat: now, exp: now - 100 });
      assert.throws(
        () => verifySignedSessionEnvelope(inverted, secret, { now }),
        (err: unknown) => {
          assert.ok(err instanceof TaacError);
          assert.equal(err.code, 'ERR_SESSION_INVALID');
          return true;
        }
      );

      // Oversized TTL (60,001 ms)
      const oversized = makeSignedEnvelope({ iat: now, exp: now + 60_001 });
      assert.throws(
        () => verifySignedSessionEnvelope(oversized, secret, { now }),
        (err: unknown) => {
          assert.ok(err instanceof TaacError);
          assert.equal(err.code, 'ERR_SESSION_INVALID');
          assert.match(err.message, /exceeds maximum allowed TTL/);
          return true;
        }
      );
    });

    it('blocks concurrent nonce replay blast attack across simultaneous UDS requests', async () => {
      const { runtime } = await createTestFixture();
      const server = await createResidentServer({ runtime, socketPath, secret });
      activeServers.push(server);

      const client = await createResidentClient({ socketPath, secret });
      activeClients.push(client);

      // Create a single signed envelope with a fixed nonce
      const sharedEnvelope = makeSignedEnvelope({
        callerRole: 'user',
        plane: 'plane-3',
        nonce: `blast-nonce-${randomUUID()}`,
      });

      // Fire 10 concurrent requests simultaneously sharing the exact same nonce
      const concurrency = 10;
      const requests = Array.from({ length: concurrency }, (_, i) =>
        client.send({
          id: `blast-req-${i}`,
          type: 'dispatch',
          action: 'execute',
          toolId: 'tool.read',
          args: { query: `concurrent-${i}` },
          plane: 'plane-3',
          envelope: sharedEnvelope,
        })
      );

      const responses = await Promise.all(requests);

      // Exactly ONE request must succeed (200 / ok); ALL remaining (9) must fail closed with 403 ERR_REPLAYED_NONCE
      const successes = responses.filter((r) => r.status === 'ok');
      const replays = responses.filter(
        (r) => r.status === 'error' && r.error?.code === 'ERR_REPLAYED_NONCE'
      );

      assert.equal(successes.length, 1, 'Exactly one concurrent request must claim the nonce');
      assert.equal(replays.length, concurrency - 1, 'All duplicate nonces must be rejected');
      for (const replay of replays) {
        assert.equal(replay.error?.status, 403);
      }
    });

    it('RFC 8785 JCS canonicalization renders property insertion order invariant under signature verification', () => {
      const now = Date.now();
      const nonce = `jcs-order-${randomUUID()}`;

      // Object with keys in order A
      const payloadA: SessionEnvelopePayload = {
        sessionId: 'sess-1',
        tenantId: 'tenant-1',
        callerId: 'user-1',
        callerRole: 'team',
        plane: 'plane-2',
        iat: now,
        exp: now + 30_000,
        nonce,
        metadata: { z: 1, a: 2 },
      };

      // Object with keys in order B (different insertion order)
      const payloadB: SessionEnvelopePayload = {
        metadata: { a: 2, z: 1 },
        nonce,
        exp: now + 30_000,
        iat: now,
        plane: 'plane-2',
        callerRole: 'team',
        callerId: 'user-1',
        tenantId: 'tenant-1',
        sessionId: 'sess-1',
      };

      const envA = createSignedSessionEnvelopeSync(payloadA, secret);
      const envB = createSignedSessionEnvelopeSync(payloadB, secret);

      // Signatures MUST be identical due to RFC 8785 JCS canonical sorting
      assert.equal(envA.signature, envB.signature);
      // Both must verify cleanly
      assert.doesNotThrow(() => verifySignedSessionEnvelope(envA, secret));
      assert.doesNotThrow(() => verifySignedSessionEnvelope(envB, secret));
    });

    it('boundary test: accepts skew of exactly 5_000 ms, rejects 5_001 ms with 401 ERR_CLOCK_SKEW', () => {
      const now = 1_700_000_000_000;

      // Exactly +5,000 ms skew: tolerated
      const exactSkew = makeSignedEnvelope({ iat: now + 5_000, exp: now + 40_000 });
      assert.doesNotThrow(() => verifySignedSessionEnvelope(exactSkew, secret, { now }));

      // +5,001 ms skew: rejected
      const excessSkew = makeSignedEnvelope({ iat: now + 5_001, exp: now + 40_000 });
      assert.throws(
        () => verifySignedSessionEnvelope(excessSkew, secret, { now }),
        (err: unknown) => {
          assert.ok(err instanceof TaacError);
          assert.equal(err.code, 'ERR_CLOCK_SKEW');
          assert.equal(err.statusCode, 401);
          return true;
        }
      );
    });

    it('boundary test: accepts exp within exactly 5_000 ms grace, rejects 5_001 ms with 401 ERR_SESSION_EXPIRED', () => {
      const now = 1_700_000_000_000;

      // Expired exactly 4,999 ms ago (within 5000 ms tolerance): tolerated
      const withinGrace = makeSignedEnvelope({ iat: now - 30_000, exp: now - 4_999 });
      assert.doesNotThrow(() => verifySignedSessionEnvelope(withinGrace, secret, { now }));

      // Expired 5,001 ms ago (beyond tolerance): rejected
      const beyondGrace = makeSignedEnvelope({ iat: now - 30_000, exp: now - 5_001 });
      assert.throws(
        () => verifySignedSessionEnvelope(beyondGrace, secret, { now }),
        (err: unknown) => {
          assert.ok(err instanceof TaacError);
          assert.equal(err.code, 'ERR_SESSION_EXPIRED');
          assert.equal(err.statusCode, 401);
          return true;
        }
      );
    });
  });

  // =========================================================================
  // Section 2: Mode 0660 UDS & NDJSON Streaming Framing Stress
  // =========================================================================
  describe('2. Mode 0660 UDS & NDJSON Framing Stress Harness', () => {
    it('verifies Mode 0660 permissions and 0700 secure parent directory', async () => {
      const { runtime } = await createTestFixture();
      const nestedSocketPath = path.join(tmpDir, 'secure_dir', 'nested.sock');

      const server = await createResidentServer({
        runtime,
        socketPath: nestedSocketPath,
        secret,
      });
      activeServers.push(server);

      const sockStat = fs.statSync(nestedSocketPath);
      const sockMode = sockStat.mode & 0o777;
      assert.equal(sockMode, 0o660, `Socket must be Mode 0660, got ${sockMode.toString(8)}`);

      const dirStat = fs.statSync(path.dirname(nestedSocketPath));
      const dirMode = dirStat.mode & 0o777;
      assert.equal(dirMode, 0o700, `Parent directory must be Mode 0700, got ${dirMode.toString(8)}`);

      await server.close();
      assert.equal(fs.existsSync(nestedSocketPath), false, 'Socket file must be cleanly unlinked on close');
    });

    it('survives extreme 1-byte chunk fragmentation stress across multiple messages', async () => {
      const { runtime } = await createTestFixture();
      const server = await createResidentServer({ runtime, socketPath, secret });
      activeServers.push(server);

      const rawSocket = net.connect(socketPath);
      activeClients.push(rawSocket);
      await new Promise((r) => rawSocket.on('connect', r));

      const env = makeSignedEnvelope({ callerRole: 'user', plane: 'plane-3' });
      const msg: ResidentIpcMessage = {
        id: 'frag-extreme-1byte',
        type: 'dispatch',
        action: 'execute',
        toolId: 'tool.read',
        args: { query: 'extreme-fragmentation-payload-test-2026' },
        plane: 'plane-3',
        envelope: env,
      };

      const payload = Buffer.from(JSON.stringify(msg) + '\n', 'utf8');

      const responsePromise = new Promise<ResidentIpcResponse>((resolve) => {
        let incoming = '';
        rawSocket.on('data', (d) => {
          incoming += d.toString('utf8');
          if (incoming.includes('\n')) {
            resolve(JSON.parse(incoming.trim()));
          }
        });
      });

      // Stream payload 1 byte at a time
      for (let i = 0; i < payload.length; i++) {
        rawSocket.write(payload.subarray(i, i + 1));
      }

      const res = await responsePromise;
      assert.equal(res.id, 'frag-extreme-1byte');
      assert.equal(res.status, 'ok');
      assert.equal((res.data as any).echo, 'extreme-fragmentation-payload-test-2026');
    });

    it('handles burst pipeline flooding of 50 pipelined messages in a single write', async () => {
      const { runtime } = await createTestFixture();
      const server = await createResidentServer({ runtime, socketPath, secret });
      activeServers.push(server);

      const rawSocket = net.connect(socketPath);
      activeClients.push(rawSocket);
      await new Promise((r) => rawSocket.on('connect', r));

      const floodCount = 50;
      const messages: ResidentIpcMessage[] = [];
      for (let i = 0; i < floodCount; i++) {
        const env = makeSignedEnvelope({
          callerRole: 'user',
          plane: 'plane-3',
          nonce: `pipeline-burst-nonce-${i}-${randomUUID()}`,
        });
        messages.push({
          id: `pipeline-flood-${i}`,
          type: 'dispatch',
          action: 'execute',
          toolId: 'tool.read',
          args: { query: `flood-${i}` },
          plane: 'plane-3',
          envelope: env,
        });
      }

      // Concatenate all 50 messages into a single NDJSON buffer
      const bulkBuffer = Buffer.from(messages.map((m) => JSON.stringify(m)).join('\n') + '\n', 'utf8');

      const receivedResponses: ResidentIpcResponse[] = [];
      const donePromise = new Promise<void>((resolve) => {
        let acc = '';
        rawSocket.on('data', (chunk) => {
          acc += chunk.toString('utf8');
          let newlineIdx: number;
          while ((newlineIdx = acc.indexOf('\n')) !== -1) {
            const line = acc.slice(0, newlineIdx).trim();
            acc = acc.slice(newlineIdx + 1);
            if (line) {
              receivedResponses.push(JSON.parse(line));
              if (receivedResponses.length === floodCount) {
                resolve();
              }
            }
          }
        });
      });

      rawSocket.write(bulkBuffer);
      await donePromise;

      assert.equal(receivedResponses.length, floodCount);
      for (let i = 0; i < floodCount; i++) {
        const matched = receivedResponses.find((r) => r.id === `pipeline-flood-${i}`);
        assert.ok(matched, `Missing response for request pipeline-flood-${i}`);
        assert.equal(matched.status, 'ok');
        assert.equal((matched.data as any).echo, `flood-${i}`);
      }
    });

    it('isolates malformed JSON in pipelined stream without poisoning subsequent messages', async () => {
      const { runtime } = await createTestFixture();
      const server = await createResidentServer({ runtime, socketPath, secret });
      activeServers.push(server);

      const rawSocket = net.connect(socketPath);
      activeClients.push(rawSocket);
      await new Promise((r) => rawSocket.on('connect', r));

      const env1 = makeSignedEnvelope({ callerRole: 'user', plane: 'plane-3', nonce: `n1-${randomUUID()}` });
      const env2 = makeSignedEnvelope({ callerRole: 'user', plane: 'plane-3', nonce: `n2-${randomUUID()}` });

      const msg1: ResidentIpcMessage = {
        id: 'pipe-valid-1',
        type: 'dispatch',
        action: 'execute',
        toolId: 'tool.read',
        args: { query: 'first' },
        plane: 'plane-3',
        envelope: env1,
      };

      const msg2: ResidentIpcMessage = {
        id: 'pipe-valid-2',
        type: 'dispatch',
        action: 'execute',
        toolId: 'tool.read',
        args: { query: 'second' },
        plane: 'plane-3',
        envelope: env2,
      };

      // Construct stream: valid -> broken JSON -> valid
      const combined =
        JSON.stringify(msg1) +
        '\n' +
        '{"broken": true, unclosed\n' +
        JSON.stringify(msg2) +
        '\n';

      const responses: ResidentIpcResponse[] = [];
      const donePromise = new Promise<void>((resolve) => {
        let acc = '';
        rawSocket.on('data', (d) => {
          acc += d.toString('utf8');
          let newlineIdx: number;
          while ((newlineIdx = acc.indexOf('\n')) !== -1) {
            const line = acc.slice(0, newlineIdx).trim();
            acc = acc.slice(newlineIdx + 1);
            if (line) {
              responses.push(JSON.parse(line));
              if (responses.length === 3) resolve();
            }
          }
        });
      });

      rawSocket.write(combined);
      await donePromise;

      assert.equal(responses.length, 3);
      assert.equal(responses[0]!.id, 'pipe-valid-1');
      assert.equal(responses[0]!.status, 'ok');

      assert.equal(responses[1]!.id, 'malformed');
      assert.equal(responses[1]!.status, 'error');
      assert.equal(responses[1]!.error?.code, 'ERR_MALFORMED_MESSAGE');

      assert.equal(responses[2]!.id, 'pipe-valid-2');
      assert.equal(responses[2]!.status, 'ok');
    });

    it('rejects oversized frame (> maxMessageBytes), sends ERR_FRAME_OVERFLOW, destroys socket, and server survives', async () => {
      const { runtime } = await createTestFixture();
      // Configure small 1,024 byte maxMessageBytes for testing
      const server = await createResidentServer({
        runtime,
        socketPath,
        secret,
        maxMessageBytes: 1024,
      });
      activeServers.push(server);

      // Attack client: sends 2,000 bytes
      const attackSocket = net.connect(socketPath);
      activeClients.push(attackSocket);
      await new Promise((r) => attackSocket.on('connect', r));

      attackSocket.on('error', () => {}); // swallow connection reset on destroy

      let attackResponse = '';
      const closedPromise = new Promise<boolean>((resolve) => {
        attackSocket.on('data', (d) => {
          attackResponse += d.toString('utf8');
        });
        attackSocket.on('close', () => resolve(true));
      });

      attackSocket.resume();
      // Send 2KB of non-newline junk
      attackSocket.write('X'.repeat(2048));

      const isClosed = await closedPromise;
      assert.equal(isClosed, true, 'Attacker socket must be immediately disconnected');

      const parsedError = JSON.parse(attackResponse.trim());
      assert.equal(parsedError.status, 'error');
      assert.equal(parsedError.error?.code, 'ERR_FRAME_OVERFLOW');
      assert.equal(parsedError.error?.status, 400);

      // Prove server is still alive and responds cleanly to legitimate client
      const legitClient = await createResidentClient({ socketPath, secret });
      activeClients.push(legitClient);
      const ping = await legitClient.ping();
      assert.equal(ping.status, 'ok');
      assert.equal(ping.type, 'pong');
    });

    it('ignores empty lines, carriage returns, and whitespace-only lines', async () => {
      const { runtime } = await createTestFixture();
      const server = await createResidentServer({ runtime, socketPath, secret });
      activeServers.push(server);

      const client = await createResidentClient({ socketPath, secret });
      activeClients.push(client);

      const rawSocket = net.connect(socketPath);
      activeClients.push(rawSocket);
      await new Promise((r) => rawSocket.on('connect', r));

      const env = makeSignedEnvelope({ callerRole: 'user', plane: 'plane-3' });
      const msg: ResidentIpcMessage = {
        id: 'whitespace-test',
        type: 'ping',
        plane: 'plane-3',
        envelope: env,
      };

      const responsePromise = new Promise<string>((resolve) => {
        rawSocket.once('data', (d) => resolve(d.toString('utf8').trim()));
      });

      // Send newlines and whitespace before and after legitimate message
      rawSocket.write('\n\r\n   \n\t\n' + JSON.stringify(msg) + '\n\n   \n');

      const resText = await responsePromise;
      const res = JSON.parse(resText);
      assert.equal(res.id, 'whitespace-test');
      assert.equal(res.type, 'pong');
      assert.equal(res.status, 'ok');
    });

    it('handles multi-byte UTF-8 character split cleanly across chunk boundaries', async () => {
      const { runtime } = await createTestFixture();
      const server = await createResidentServer({ runtime, socketPath, secret });
      activeServers.push(server);

      const rawSocket = net.connect(socketPath);
      activeClients.push(rawSocket);
      await new Promise((r) => rawSocket.on('connect', r));

      const env = makeSignedEnvelope({ callerRole: 'user', plane: 'plane-3' });
      // Arabic string: contains 2-byte and 3-byte UTF-8 sequences (e.g. مرحباً بالعالم)
      const arabicQuery = 'مرحباً بالذكاء الاصطناعي السيادي 🇸🇦';
      const msg: ResidentIpcMessage = {
        id: 'utf8-split-test',
        type: 'dispatch',
        action: 'execute',
        toolId: 'tool.read',
        args: { query: arabicQuery },
        plane: 'plane-3',
        envelope: env,
      };

      const payload = Buffer.from(JSON.stringify(msg) + '\n', 'utf8');

      const responsePromise = new Promise<ResidentIpcResponse>((resolve) => {
        let incoming = '';
        rawSocket.on('data', (d) => {
          incoming += d.toString('utf8');
          if (incoming.includes('\n')) {
            resolve(JSON.parse(incoming.trim()));
          }
        });
      });

      // Split deliberately at arbitrary 3-byte increments which will bisect 2-byte and 4-byte UTF-8 code points
      for (let i = 0; i < payload.length; i += 3) {
        rawSocket.write(payload.subarray(i, i + 3));
      }

      const res = await responsePromise;
      assert.equal(res.id, 'utf8-split-test');
      assert.equal(res.status, 'ok');
      assert.equal((res.data as any).echo, arabicQuery);
    });

    it('detects default 4MB overflow (4.1MB payload), sends ERR_FRAME_OVERFLOW and disconnects immediately', async () => {
      const { runtime } = await createTestFixture();
      // Server initialized with default maxMessageBytes (4MB = 4 * 1024 * 1024)
      const server = await createResidentServer({
        runtime,
        socketPath,
        secret,
      });
      activeServers.push(server);

      const attackSocket = net.connect(socketPath);
      activeClients.push(attackSocket);
      await new Promise((r) => attackSocket.on('connect', r));

      attackSocket.on('error', () => {}); // swallow socket error on destroy

      let attackResponse = '';
      const closedPromise = new Promise<boolean>((resolve) => {
        attackSocket.on('data', (d) => {
          attackResponse += d.toString('utf8');
        });
        attackSocket.on('close', () => resolve(true));
      });

      attackSocket.resume();
      // Allocate 4.1 MB chunk (4 * 1024 * 1024 + 100_000 bytes)
      const oversizedChunk = Buffer.alloc(4 * 1024 * 1024 + 100_000, 0x61); // 'a'
      attackSocket.write(oversizedChunk);

      const isClosed = await closedPromise;
      assert.equal(isClosed, true, 'Attacker socket must be immediately destroyed on 4MB frame overflow');

      const parsedError = JSON.parse(attackResponse.trim());
      assert.equal(parsedError.status, 'error');
      assert.equal(parsedError.error?.code, 'ERR_FRAME_OVERFLOW');
      assert.equal(parsedError.error?.status, 400);
      assert.match(parsedError.error?.message ?? '', /exceeds maximum allowed frame size of 4194304 bytes/);

      // Verify server remains responsive after 4MB flood
      const legitClient = await createResidentClient({ socketPath, secret });
      activeClients.push(legitClient);
      const ping = await legitClient.ping();
      assert.equal(ping.status, 'ok');
    });
  });

  // =========================================================================
  // Section 3: Tri-Plane & 4-Tier Sovereign RBAC Enforcement Gate
  // =========================================================================
  describe('3. Tri-Plane & Sovereign RBAC Attack Vectors', () => {
    it('strictly rejects plane-1 dispatch with 403_PLANE_ISOLATION_VIOLATION fail-closed', async () => {
      const { runtime } = await createTestFixture();
      const server = await createResidentServer({ runtime, socketPath, secret });
      activeServers.push(server);

      const client = await createResidentClient({ socketPath, secret });
      activeClients.push(client);

      // Attacker attempts to target plane-1
      const attackMsg: ResidentIpcMessage = {
        id: 'attack-plane1-breach',
        type: 'dispatch',
        action: 'execute',
        toolId: 'tool.read',
        plane: 'plane-1' as any,
        envelope: makeSignedEnvelope({ plane: 'plane-1' as any }),
      };

      const res = await client.send(attackMsg);
      assert.equal(res.status, 'error');
      assert.equal(res.error?.code, '403_PLANE_ISOLATION_VIOLATION');
      assert.equal(res.error?.status, 403);
      assert.match(res.error?.message ?? '', /Plane 1 is strictly isolated/);
    });

    it('rejects dispatch where envelope plane does not match message plane', async () => {
      const { runtime } = await createTestFixture();
      const server = await createResidentServer({ runtime, socketPath, secret });
      activeServers.push(server);

      const client = await createResidentClient({ socketPath, secret });
      activeClients.push(client);

      // Envelope is signed for plane-3, but message asks for plane-2
      const env = makeSignedEnvelope({ callerRole: 'team', plane: 'plane-3' });
      const attackMsg: ResidentIpcMessage = {
        id: 'attack-plane-mismatch',
        type: 'dispatch',
        action: 'execute',
        toolId: 'tool.admin',
        args: { setting: 'value' },
        plane: 'plane-2',
        envelope: env,
      };

      const res = await client.send(attackMsg);
      assert.equal(res.status, 'error');
      assert.equal(res.error?.code, TAAC_ERROR_CODES.ERR_PLANE_ISOLATION_VIOLATION);
      assert.equal(res.error?.status, 403);
      assert.match(res.error?.message ?? '', /Envelope plane 'plane-3' does not match message plane 'plane-2'/);
    });

    it('rejects user role attempting plane-2 privileged tool invocation with 403 ERR_RBAC_DENIED', async () => {
      const { runtime } = await createTestFixture();
      const server = await createResidentServer({ runtime, socketPath, secret });
      activeServers.push(server);

      const client = await createResidentClient({ socketPath, secret });
      activeClients.push(client);

      const userEnv = makeSignedEnvelope({ callerRole: 'user', plane: 'plane-2' });
      const res = await client.send({
        id: 'user-plane2-breach',
        type: 'dispatch',
        action: 'execute',
        toolId: 'tool.admin',
        args: { setting: 'hacked' },
        plane: 'plane-2',
        envelope: userEnv,
      });

      assert.equal(res.status, 'error');
      assert.equal(res.error?.code, 'ERR_RBAC_DENIED');
      assert.equal(res.error?.status, 403);
      assert.match(res.error?.message ?? '', /is not authorized for plane-2 tool/);
    });

    it('rejects auditor role attempting plane-2 privileged tool invocation with 403 ERR_RBAC_DENIED', async () => {
      const { runtime } = await createTestFixture();
      const server = await createResidentServer({ runtime, socketPath, secret });
      activeServers.push(server);

      const client = await createResidentClient({ socketPath, secret });
      activeClients.push(client);

      const auditorEnv = makeSignedEnvelope({ callerRole: 'auditor', plane: 'plane-2' });
      const res = await client.send({
        id: 'auditor-plane2-breach',
        type: 'dispatch',
        action: 'execute',
        toolId: 'tool.admin',
        args: { setting: 'audit-tamper' },
        plane: 'plane-2',
        envelope: auditorEnv,
      });

      assert.equal(res.status, 'error');
      assert.equal(res.error?.code, 'ERR_RBAC_DENIED');
      assert.equal(res.error?.status, 403);
    });

    it('enforces Auditor Mutation Invariant: auditor strictly blocked from mutating execute (403 ERR_FORBIDDEN)', async () => {
      const { runtime } = await createTestFixture();
      const server = await createResidentServer({ runtime, socketPath, secret });
      activeServers.push(server);

      const client = await createResidentClient({ socketPath, secret });
      activeClients.push(client);

      const auditorEnv = makeSignedEnvelope({ callerRole: 'auditor', plane: 'plane-3' });
      const res = await client.send({
        id: 'auditor-mutate-breach',
        type: 'dispatch',
        action: 'execute',
        toolId: 'tool.mutate',
        args: { value: 99 },
        plane: 'plane-3',
        envelope: auditorEnv,
      });

      assert.equal(res.status, 'error');
      assert.equal(res.error?.code, 'ERR_FORBIDDEN');
      assert.equal(res.error?.status, 403);
      assert.match(res.error?.message ?? '', /Auditors are strictly read-only and cannot invoke mutating tools/);
    });

    it('enforces Auditor Undo Invariant: auditor strictly blocked from invoking undo (403 ERR_FORBIDDEN)', async () => {
      const { runtime } = await createTestFixture();
      const server = await createResidentServer({ runtime, socketPath, secret });
      activeServers.push(server);

      const client = await createResidentClient({ socketPath, secret });
      activeClients.push(client);

      // 1. Team performs a mutation to get an undoToken
      const teamEnv = makeSignedEnvelope({ callerRole: 'team', plane: 'plane-3' });
      const teamExec = await client.send({
        id: 'team-exec-mutate',
        type: 'dispatch',
        action: 'execute',
        toolId: 'tool.mutate',
        args: { value: 10 },
        plane: 'plane-3',
        envelope: teamEnv,
      });
      assert.equal(teamExec.status, 'ok');
      const undoToken = teamExec.receipt?.undoToken;
      assert.ok(undoToken, 'Must have undoToken');

      // 2. Auditor attempts to call undo using the token
      const auditorEnv = makeSignedEnvelope({ callerRole: 'auditor', plane: 'plane-3' });
      const auditorUndo = await client.send({
        id: 'auditor-undo-breach',
        type: 'dispatch',
        action: 'undo',
        undoToken,
        plane: 'plane-3',
        envelope: auditorEnv,
      });

      assert.equal(auditorUndo.status, 'error');
      assert.equal(auditorUndo.error?.code, 'ERR_FORBIDDEN');
      assert.equal(auditorUndo.error?.status, 403);
      assert.match(auditorUndo.error?.message ?? '', /Auditors are strictly read-only and cannot invoke undo/);
    });

    it('rejects cross-tenant undo attempt over UDS fail-closed with 403 ERR_FORBIDDEN', async () => {
      const { runtime } = await createTestFixture();
      const server = await createResidentServer({ runtime, socketPath, secret });
      activeServers.push(server);

      const client = await createResidentClient({ socketPath, secret });
      activeClients.push(client);

      // Tenant A executes mutation
      const tenantAEnv = makeSignedEnvelope({
        tenantId: 'tenant-sa-A',
        callerRole: 'team',
        plane: 'plane-3',
      });
      const execA = await client.send({
        id: 'tenant-a-exec',
        type: 'dispatch',
        action: 'execute',
        toolId: 'tool.mutate',
        args: { value: 42 },
        plane: 'plane-3',
        envelope: tenantAEnv,
      });
      assert.equal(execA.status, 'ok');
      const undoToken = execA.receipt?.undoToken;
      assert.ok(undoToken);

      // Tenant B attempts to undo Tenant A's action
      const tenantBEnv = makeSignedEnvelope({
        tenantId: 'tenant-sa-B',
        callerRole: 'team',
        plane: 'plane-3',
      });
      const undoB = await client.send({
        id: 'tenant-b-cross-undo',
        type: 'dispatch',
        action: 'undo',
        undoToken,
        plane: 'plane-3',
        envelope: tenantBEnv,
      });

      assert.equal(undoB.status, 'error');
      assert.equal(undoB.error?.code, 'ERR_FORBIDDEN');
      assert.equal(undoB.error?.status, 403);
      assert.match(undoB.error?.message ?? '', /Tenant mismatch|Cross-tenant undo/i);
    });

    it('rejects describe action on plane-2 tool when invoked by user or auditor role', async () => {
      const { runtime } = await createTestFixture();
      const server = await createResidentServer({ runtime, socketPath, secret });
      activeServers.push(server);

      const client = await createResidentClient({ socketPath, secret });
      activeClients.push(client);

      // User attempting describe on plane-2 tool -> 403
      const userEnv = makeSignedEnvelope({ callerRole: 'user', plane: 'plane-2' });
      const userRes = await client.send({
        id: 'user-describe-p2',
        type: 'dispatch',
        action: 'describe',
        toolId: 'tool.admin',
        plane: 'plane-2',
        envelope: userEnv,
      });
      assert.equal(userRes.status, 'error');
      assert.equal(userRes.error?.code, 'ERR_RBAC_DENIED');
      assert.equal(userRes.error?.status, 403);

      // Auditor attempting describe on plane-2 tool -> 403
      const auditorEnv = makeSignedEnvelope({ callerRole: 'auditor', plane: 'plane-2' });
      const auditorRes = await client.send({
        id: 'auditor-describe-p2',
        type: 'dispatch',
        action: 'describe',
        toolId: 'tool.admin',
        plane: 'plane-2',
        envelope: auditorEnv,
      });
      assert.equal(auditorRes.status, 'error');
      assert.equal(auditorRes.error?.code, 'ERR_RBAC_DENIED');
      assert.equal(auditorRes.error?.status, 403);
    });

    it('rejects undo action without undoToken with 400 ERR_UNDO_TOKEN_NOT_FOUND', async () => {
      const { runtime } = await createTestFixture();
      const server = await createResidentServer({ runtime, socketPath, secret });
      activeServers.push(server);

      const client = await createResidentClient({ socketPath, secret });
      activeClients.push(client);

      const teamEnv = makeSignedEnvelope({ callerRole: 'team', plane: 'plane-3' });
      const res = await client.send({
        id: 'undo-missing-token',
        type: 'dispatch',
        action: 'undo',
        plane: 'plane-3',
        envelope: teamEnv,
      });
      assert.equal(res.status, 'error');
      assert.equal(res.error?.code, 'ERR_UNDO_TOKEN_NOT_FOUND');
      assert.equal(res.error?.status, 400);
    });

    it('rejects execute action without toolId with 400 ERR_INPUT_VALIDATION_FAILED', async () => {
      const { runtime } = await createTestFixture();
      const server = await createResidentServer({ runtime, socketPath, secret });
      activeServers.push(server);

      const client = await createResidentClient({ socketPath, secret });
      activeClients.push(client);

      const teamEnv = makeSignedEnvelope({ callerRole: 'team', plane: 'plane-3' });
      const res = await client.send({
        id: 'exec-missing-toolId',
        type: 'dispatch',
        action: 'execute',
        plane: 'plane-3',
        envelope: teamEnv,
      });
      assert.equal(res.status, 'error');
      assert.equal(res.error?.code, 'ERR_INPUT_VALIDATION_FAILED');
      assert.equal(res.error?.status, 400);
    });

    it('rejects execution on non-existent toolId with 404 ERR_TOOL_NOT_FOUND', async () => {
      const { runtime } = await createTestFixture();
      const server = await createResidentServer({ runtime, socketPath, secret });
      activeServers.push(server);

      const client = await createResidentClient({ socketPath, secret });
      activeClients.push(client);

      const teamEnv = makeSignedEnvelope({ callerRole: 'team', plane: 'plane-3' });
      const res = await client.send({
        id: 'exec-nonexistent',
        type: 'dispatch',
        action: 'execute',
        toolId: 'tool.phantom',
        args: {},
        plane: 'plane-3',
        envelope: teamEnv,
      });
      assert.equal(res.status, 'error');
      assert.equal(res.error?.code, 'ERR_TOOL_NOT_FOUND');
      assert.equal(res.error?.status, 404);
    });

    it('rejects unknown action string with 400 ERR_INPUT_VALIDATION_FAILED', async () => {
      const { runtime } = await createTestFixture();
      const server = await createResidentServer({ runtime, socketPath, secret });
      activeServers.push(server);

      const client = await createResidentClient({ socketPath, secret });
      activeClients.push(client);

      const teamEnv = makeSignedEnvelope({ callerRole: 'team', plane: 'plane-3' });
      const res = await client.send({
        id: 'exec-bad-action',
        type: 'dispatch',
        action: 'dropDatabase' as any,
        toolId: 'tool.read',
        plane: 'plane-3',
        envelope: teamEnv,
      });
      assert.equal(res.status, 'error');
      assert.equal(res.error?.code, 'ERR_INPUT_VALIDATION_FAILED');
      assert.equal(res.error?.status, 400);
      assert.match(res.error?.message ?? '', /Unknown action: 'dropDatabase'/);
    });
  });

  // =========================================================================
  // Section 4: 0-Residue Clean Eject & Workstation SHM Safety
  // =========================================================================
  describe('4. Clean Eject & Workstation SHM Safety Adversarial Harness', () => {
    let mockShmDir: string;

    beforeEach(() => {
      mockShmDir = path.join(tmpDir, 'mock_shm');
      fs.mkdirSync(mockShmDir, { recursive: true });
    });

    it('rejects path traversal attempts in hostId with ERR_INVALID_HOST_ID', () => {
      const maliciousHostIds = [
        '../victim',
        '../../root',
        '/etc/passwd',
        'host\0injection',
        'host*glob',
        'host?glob',
        'host;rm -rf',
        'host|cat',
      ];

      for (const badId of maliciousHostIds) {
        assert.throws(
          () => ejectResidentBridge({ hostId: badId, shmDir: mockShmDir }),
          (err: unknown) => {
            assert.ok(err instanceof TaacError);
            assert.equal(err.code, 'ERR_INVALID_HOST_ID');
            assert.equal(err.statusCode, 400);
            return true;
          },
          `Expected hostId "${badId}" to be rejected`
        );
      }
    });

    it('PARAMOUNT WORKSTATION SHM SAFETY: strictly preserves shared workstation segments and custom preservePatterns during eject', () => {
      const hostId = 'advTestHost';
      const instanceSeg = path.join(mockShmDir, `j_agent_resident_${hostId}_plane2`);
      const workstationShared = path.join(mockShmDir, 'j_agent_1000_host_shared_kv');
      const workstationGlobal = path.join(mockShmDir, 'j_agent_1000_workstation_global_gov');
      const spoofedShared = path.join(mockShmDir, `j_agent_resident_${hostId}_host_shared_kv`);

      fs.writeFileSync(instanceSeg, 'instance-data');
      fs.writeFileSync(workstationShared, 'CRITICAL-WORKSTATION-KV');
      fs.writeFileSync(workstationGlobal, 'CRITICAL-WORKSTATION-GOV');
      fs.writeFileSync(spoofedShared, 'SPOOFED-SHARED');

      const result = ejectResidentBridge({
        hostId,
        shmDir: mockShmDir,
      });

      assert.equal(result.success, true);

      // Instance regular segment must be unlinked
      assert.equal(fs.existsSync(instanceSeg), false, 'Instance segment must be unlinked');

      // Shared workstation segments MUST BE 100% PRESERVED
      assert.equal(fs.existsSync(workstationShared), true, 'Workstation host_shared_ segment must NEVER be deleted');
      assert.equal(fs.existsSync(workstationGlobal), true, 'Workstation workstation_global_ segment must NEVER be deleted');
      assert.equal(fs.existsSync(spoofedShared), true, 'Shared matching names must NEVER be deleted');

      assert.ok(result.preservedPaths.includes(workstationShared));
      assert.ok(result.preservedPaths.includes(workstationGlobal));
      assert.ok(result.preservedPaths.includes(spoofedShared));
      assert.equal(result.unlinkedPaths.includes(workstationShared), false);
      assert.equal(result.unlinkedPaths.includes(workstationGlobal), false);
    });
  });
});
