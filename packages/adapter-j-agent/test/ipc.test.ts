/**
 * J-TaaC Resident IPC & Tri-Plane UDS Protocol Test Suite
 *
 * Verifies:
 * - Mode 0660 socket permissions
 * - Stale socket detection, self-healing, and live socket conflict prevention
 * - NDJSON framing: chunk fragmentation, packet pipelining, malformed JSON, buffer overflow
 * - Graceful client/server disconnect handling
 * - Tri-Plane gate: plane-1 rejection (403_PLANE_ISOLATION_VIOLATION), plane-2/3 role mapping
 * - Sovereign 4-Tier RBAC: auditor mutation block (dryRun allowed, execute/undo rejected)
 */

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { randomUUID, webcrypto } from 'node:crypto';

if (!globalThis.crypto) {
  (globalThis as any).crypto = webcrypto;
}

import { z } from 'zod';
import {
  createRuntime,
  createRegistry,
  defineTool,
  InMemoryUndoLedger,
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
} from '../src/session.ts';
import type {
  ResidentIpcMessage,
  SessionEnvelopePayload,
} from '../src/types.ts';

describe('Resident IPC & Tri-Plane UDS Wire Protocol', () => {
  let tmpDir: string;
  let socketPath: string;
  const secret = 'ipc-test-secret-key-2026-safe-bytes';
  const activeServers: ResidentServer[] = [];
  const activeClients: (ResidentClient | net.Socket)[] = [];

  async function createTestFixture() {
    // 1. Read-only tool (mutates: false, plane-3)
    const readOnlyTool = defineTool({
      id: 'test.read',
      version: '1.0.0',
      summary: 'Read status info',
      mutates: false,
      policy: { minRole: 'auditor', plane: 'plane-3' },
      input: z.object({ query: z.string() }),
      output: z.object({ result: z.string() }),
      execute: async (input) => ({
        data: { result: `read: ${input.query}` },
      }),
      goldenTests: [
        {
          name: 'read-golden',
          input: { query: 'test' },
          expectOutput: (out) => out.result === 'read: test',
        },
      ],
    });

    // 2. Mutating tool (mutates: true, plane-3)
    let mutateState = 0;
    const mutatingTool = defineTool({
      id: 'test.mutate',
      version: '1.0.0',
      summary: 'Mutate record',
      mutates: true,
      policy: { minRole: 'auditor', plane: 'plane-3' },
      input: z.object({ value: z.number() }),
      output: z.object({ mutated: z.number() }),
      dryRun: async (input) => ({
        canExecute: true,
        preconditionStateHash: 'hash-state-1',
        diff: { before: 0, after: input.value },
      }),
      execute: async (input) => {
        const previous = mutateState;
        mutateState = input.value * 2;
        return {
          data: { mutated: input.value * 2 },
          undoPayload: { previous },
        };
      },
      undo: async (undoData) => {
        mutateState = undoData.previous;
        return { restored: undoData.previous };
      },
      goldenTests: [
        {
          name: 'mutate-golden',
          input: { value: 10 },
          mockPorts: () => ({
            computeStateHash: async () => `state:${mutateState}`,
          }),
          expectOutput: (out) => out.mutated === 20,
          verifyUndo: true,
        },
      ],
    });

    // 3. Plane-2 Admin/Team Tool
    const plane2Tool = defineTool({
      id: 'test.adminOp',
      version: '1.0.0',
      summary: 'Admin privileged op',
      mutates: false,
      policy: { minRole: 'team', plane: 'plane-2' },
      input: z.object({ flag: z.boolean() }),
      output: z.object({ confirmed: z.boolean() }),
      execute: async (input) => ({
        data: { confirmed: input.flag },
      }),
      goldenTests: [
        {
          name: 'admin-golden',
          input: { flag: true },
          expectOutput: (out) => out.confirmed === true,
        },
      ],
    });

    const registry = await createRegistry({
      tools: [readOnlyTool, mutatingTool, plane2Tool],
    });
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

  function makeEnvelope(
    overrides: Partial<SessionEnvelopePayload> = {},
    customSecret: string | Uint8Array = secret
  ) {
    const now = Date.now();
    const payload: SessionEnvelopePayload = {
      sessionId: `sess-${randomUUID()}`,
      tenantId: 'tenant-test-1',
      callerId: 'user-test-1',
      callerRole: 'team',
      plane: 'plane-3',
      iat: now,
      exp: now + 30_000,
      nonce: `nonce-${randomUUID()}`,
      ...overrides,
    };
    return createSignedSessionEnvelopeSync(payload, customSecret);
  }

  beforeEach(() => {
    // Strictly isolate sockets under os.tmpdir()/j-taac-*
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'j-taac-ipc-'));
    socketPath = path.join(tmpDir, 'test-resident.sock');
  });

  afterEach(async () => {
    for (const client of activeClients) {
      try {
        if ('destroy' in client && typeof client.destroy === 'function') {
          client.destroy();
        } else if ('close' in client && typeof client.close === 'function') {
          await client.close();
        }
      } catch {
        // Best-effort client close
      }
    }
    activeClients.length = 0;

    for (const server of activeServers) {
      try {
        await server.close();
      } catch {
        // Best-effort server close
      }
    }
    activeServers.length = 0;

    try {
      if (fs.existsSync(tmpDir)) {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    } catch {
      // Best-effort cleanup
    }
  });

  describe('Mode 0660 Permissions & Socket Lifecycle', () => {
    it('sets socket file mode strictly to 0660 on listen', async () => {
      const { runtime } = await createTestFixture();
      const server = await createResidentServer({
        runtime,
        socketPath,
        secret,
      });
      activeServers.push(server);

      const stat = fs.statSync(socketPath);
      const mode = stat.mode & 0o777;
      assert.equal(mode, 0o660, `Socket permissions must be 0660, got ${mode.toString(8)}`);

      await server.close();
      assert.equal(fs.existsSync(socketPath), false, 'Socket must be unlinked on close');
    });

    it('recovers from dead stale socket and listens successfully', async () => {
      const { runtime } = await createTestFixture();

      // Create a genuine dead Unix domain socket inode (simulating a crashed server process)
      const spawnRes = spawnSync(
        process.execPath,
        [
          '-e',
          "require('node:net').createServer().listen(process.argv[1], () => process.exit(0))",
          socketPath,
        ],
        { stdio: 'pipe' }
      );
      assert.equal(spawnRes.status, 0);
      assert.equal(fs.lstatSync(socketPath).isSocket(), true);

      const server = await createResidentServer({
        runtime,
        socketPath,
        secret,
      });
      activeServers.push(server);

      assert.equal(server.listening, true);
    });

    it('refuses to bind if socket is actively held by a live server (EADDRINUSE)', async () => {
      const { runtime } = await createTestFixture();
      const server1 = await createResidentServer({ runtime, socketPath, secret });
      activeServers.push(server1);

      // Attempt to bind second server on active socket
      const server2 = new ResidentServer({ runtime, socketPath, secret });
      await assert.rejects(
        async () => server2.start(),
        (err: unknown) => {
          assert.ok(err instanceof TaacError);
          assert.equal(err.code, 'EADDRINUSE');
          return true;
        }
      );
    });
  });

  describe('NDJSON Streaming Framing & Robustness', () => {
    it('handles chunk boundary fragmentation across multiple packets', async () => {
      const { runtime } = await createTestFixture();
      const server = await createResidentServer({ runtime, socketPath, secret });
      activeServers.push(server);

      const clientSocket = net.connect(socketPath);
      activeClients.push(clientSocket);
      await new Promise((r) => clientSocket.on('connect', r));

      const message: ResidentIpcMessage = {
        id: 'frag-test-01',
        type: 'dispatch',
        action: 'execute',
        toolId: 'test.read',
        args: { query: 'fragmented-world' },
        plane: 'plane-3',
        envelope: makeEnvelope({ callerRole: 'user', plane: 'plane-3' }),
      };

      const payload = Buffer.from(JSON.stringify(message) + '\n', 'utf8');

      // Write in tiny 7-byte chunks with delays
      const responsePromise = new Promise<string>((resolve) => {
        let incoming = '';
        clientSocket.on('data', (d) => {
          incoming += d.toString('utf8');
          if (incoming.includes('\n')) {
            resolve(incoming.trim());
          }
        });
      });

      const chunkSize = 7;
      for (let i = 0; i < payload.length; i += chunkSize) {
        clientSocket.write(payload.subarray(i, i + chunkSize));
        await new Promise((r) => setTimeout(r, 2));
      }

      const resText = await responsePromise;
      const res = JSON.parse(resText);

      assert.equal(res.id, 'frag-test-01');
      assert.equal(res.status, 'ok');
      assert.equal(res.data.result, 'read: fragmented-world');
    });

    it('handles packet pipelining (multiple NDJSON lines in single socket write)', async () => {
      const { runtime } = await createTestFixture();
      const server = await createResidentServer({ runtime, socketPath, secret });
      activeServers.push(server);

      const clientSocket = net.connect(socketPath);
      activeClients.push(clientSocket);
      await new Promise((r) => clientSocket.on('connect', r));

      const messages: ResidentIpcMessage[] = [1, 2, 3].map((num) => ({
        id: `pipeline-${num}`,
        type: 'dispatch',
        action: 'execute',
        toolId: 'test.read',
        args: { query: `batch-${num}` },
        plane: 'plane-3',
        envelope: makeEnvelope({ callerRole: 'user', plane: 'plane-3' }),
      }));

      const rawPipelined = messages.map((m) => JSON.stringify(m)).join('\n') + '\n';

      const responses: any[] = [];
      const donePromise = new Promise<void>((resolve) => {
        let buffer = '';
        clientSocket.on('data', (d) => {
          buffer += d.toString('utf8');
          let idx: number;
          while ((idx = buffer.indexOf('\n')) !== -1) {
            const line = buffer.slice(0, idx).trim();
            buffer = buffer.slice(idx + 1);
            if (line) {
              responses.push(JSON.parse(line));
              if (responses.length === 3) {
                resolve();
              }
            }
          }
        });
      });

      clientSocket.write(rawPipelined);
      await donePromise;

      assert.equal(responses.length, 3);
      assert.equal(responses[0].id, 'pipeline-1');
      assert.equal(responses[0].data.result, 'read: batch-1');
      assert.equal(responses[1].id, 'pipeline-2');
      assert.equal(responses[1].data.result, 'read: batch-2');
      assert.equal(responses[2].id, 'pipeline-3');
      assert.equal(responses[2].data.result, 'read: batch-3');
    });

    it('handles malformed JSON without crashing socket connection', async () => {
      const { runtime } = await createTestFixture();
      const server = await createResidentServer({ runtime, socketPath, secret });
      activeServers.push(server);

      const clientSocket = net.connect(socketPath);
      activeClients.push(clientSocket);
      await new Promise((r) => clientSocket.on('connect', r));

      const responsePromise = new Promise<string>((resolve) => {
        clientSocket.once('data', (d) => resolve(d.toString('utf8').trim()));
      });

      // Send unparseable JSON
      clientSocket.write('{ bad-json-unclosed\n');

      const resText = await responsePromise;
      const res = JSON.parse(resText);

      assert.equal(res.status, 'error');
      assert.equal(res.error.code, 'ERR_MALFORMED_MESSAGE');
      assert.equal(res.error.status, 400);

      // Connection is still alive; send valid message
      const nextResponsePromise = new Promise<string>((resolve) => {
        clientSocket.once('data', (d) => resolve(d.toString('utf8').trim()));
      });

      const validMsg: ResidentIpcMessage = {
        id: 'after-bad-json',
        type: 'ping',
        plane: 'plane-3',
        envelope: makeEnvelope(),
      };
      clientSocket.write(JSON.stringify(validMsg) + '\n');

      const nextResText = await nextResponsePromise;
      const nextRes = JSON.parse(nextResText);
      assert.equal(nextRes.type, 'pong');
      assert.equal(nextRes.status, 'ok');
    });

    it('enforces maxMessageBytes and destroys socket on frame overflow', async () => {
      const { runtime } = await createTestFixture();
      // Configure minimum 1,024-byte maxMessageBytes
      const server = await createResidentServer({
        runtime,
        socketPath,
        secret,
        maxMessageBytes: 1024,
      });
      activeServers.push(server);

      const clientSocket = net.connect(socketPath);
      activeClients.push(clientSocket);
      await new Promise((r) => clientSocket.on('connect', r));

      clientSocket.on('error', () => {
        // Swallow client error on unexpected close
      });

      const closedPromise = new Promise<boolean>((resolve) => {
        clientSocket.on('close', () => resolve(true));
      });

      clientSocket.resume();

      // Send 1,500 bytes without newline (> 1024)
      clientSocket.write('a'.repeat(1500));

      const wasClosed = await closedPromise;
      assert.equal(wasClosed, true, 'Socket must be closed on frame overflow');
    });
  });

  describe('Tri-Plane Enforcement Gate', () => {
    it('strictly rejects plane-1 dispatch with 403_PLANE_ISOLATION_VIOLATION', async () => {
      const { runtime } = await createTestFixture();
      const server = await createResidentServer({ runtime, socketPath, secret });
      activeServers.push(server);
      const client = await createResidentClient({ socketPath, secret });
      activeClients.push(client);

      const msg: ResidentIpcMessage = {
        id: 'plane1-breach',
        type: 'dispatch',
        action: 'execute',
        toolId: 'test.read',
        plane: 'plane-1' as any,
        envelope: makeEnvelope({ plane: 'plane-1' as any }),
      };

      const res = await client.send(msg);

      assert.equal(res.status, 'error');
      assert.equal(res.error?.code, '403_PLANE_ISOLATION_VIOLATION');
      assert.equal(res.error?.status, 403);
      assert.match(res.error?.message ?? '', /Plane 1 is strictly isolated/);
    });

    it('permits plane-2 for admin and team, rejects user with 403 ERR_RBAC_DENIED', async () => {
      const { runtime } = await createTestFixture();
      const server = await createResidentServer({ runtime, socketPath, secret });
      activeServers.push(server);
      const client = await createResidentClient({ socketPath, secret });
      activeClients.push(client);

      // User caller attempting plane-2 tool -> 403
      const userMsg: ResidentIpcMessage = {
        id: 'p2-user',
        type: 'dispatch',
        action: 'execute',
        toolId: 'test.adminOp',
        args: { flag: true },
        plane: 'plane-2',
        envelope: makeEnvelope({ callerRole: 'user', plane: 'plane-2' }),
      };

      const userRes = await client.send(userMsg);
      assert.equal(userRes.status, 'error');
      assert.equal(userRes.error?.code, 'ERR_RBAC_DENIED');
      assert.equal(userRes.error?.status, 403);

      // Team caller attempting plane-2 tool -> 200 OK
      const teamMsg: ResidentIpcMessage = {
        id: 'p2-team',
        type: 'dispatch',
        action: 'execute',
        toolId: 'test.adminOp',
        args: { flag: true },
        plane: 'plane-2',
        envelope: makeEnvelope({ callerRole: 'team', plane: 'plane-2' }),
      };

      const teamRes = await client.send(teamMsg);
      assert.equal(teamRes.status, 'ok');
      assert.equal(teamRes.data.confirmed, true);
    });

    it('permits plane-3 for user role', async () => {
      const { runtime } = await createTestFixture();
      const server = await createResidentServer({ runtime, socketPath, secret });
      activeServers.push(server);
      const client = await createResidentClient({ socketPath, secret });
      activeClients.push(client);

      const msg: ResidentIpcMessage = {
        id: 'p3-user',
        type: 'dispatch',
        action: 'execute',
        toolId: 'test.read',
        args: { query: 'plane3-test' },
        plane: 'plane-3',
        envelope: makeEnvelope({ callerRole: 'user', plane: 'plane-3' }),
      };

      const res = await client.send(msg);
      assert.equal(res.status, 'ok');
      assert.equal(res.data.result, 'read: plane3-test');
    });
  });

  describe('Auditor Read-Only Invariant Enforcement', () => {
    it('auditor is PERMITTED on read-only tools and dry-run preview', async () => {
      const { runtime } = await createTestFixture();
      const server = await createResidentServer({ runtime, socketPath, secret });
      activeServers.push(server);
      const client = await createResidentClient({ socketPath, secret });
      activeClients.push(client);

      // 1. Read-only execute: OK
      const readRes = await client.send({
        id: 'auditor-read',
        type: 'dispatch',
        action: 'execute',
        toolId: 'test.read',
        args: { query: 'audit-query' },
        plane: 'plane-3',
        envelope: makeEnvelope({ callerRole: 'auditor', plane: 'plane-3' }),
      });
      assert.equal(readRes.status, 'ok');
      assert.equal(readRes.data.result, 'read: audit-query');

      // 2. Mutating dry-run preview: OK (side-effect-free)
      const dryRunRes = await client.send({
        id: 'auditor-dryrun',
        type: 'dispatch',
        action: 'dryRun',
        toolId: 'test.mutate',
        args: { value: 42 },
        plane: 'plane-3',
        envelope: makeEnvelope({ callerRole: 'auditor', plane: 'plane-3' }),
      });
      assert.equal(dryRunRes.status, 'ok');
      assert.equal(dryRunRes.diff?.before, 0);
      assert.equal(dryRunRes.diff?.after, 42);
    });

    it('auditor is STRICTLY BLOCKED from mutating execute (403 ERR_FORBIDDEN)', async () => {
      const { runtime } = await createTestFixture();
      const server = await createResidentServer({ runtime, socketPath, secret });
      activeServers.push(server);
      const client = await createResidentClient({ socketPath, secret });
      activeClients.push(client);

      const mutateRes = await client.send({
        id: 'auditor-mutate-breach',
        type: 'dispatch',
        action: 'execute',
        toolId: 'test.mutate',
        args: { value: 100 },
        plane: 'plane-3',
        envelope: makeEnvelope({ callerRole: 'auditor', plane: 'plane-3' }),
      });

      assert.equal(mutateRes.status, 'error');
      assert.equal(mutateRes.error?.code, 'ERR_FORBIDDEN');
      assert.equal(mutateRes.error?.status, 403);
      assert.match(mutateRes.error?.message ?? '', /Auditors are strictly read-only/);
    });

    it('auditor is STRICTLY BLOCKED from invoking undo (403 ERR_FORBIDDEN)', async () => {
      const { runtime } = await createTestFixture();
      const server = await createResidentServer({ runtime, socketPath, secret });
      activeServers.push(server);
      const client = await createResidentClient({ socketPath, secret });
      activeClients.push(client);

      // 1. Team executes a mutation to obtain an undoToken
      const teamRes = await client.send({
        id: 'team-mutate',
        type: 'dispatch',
        action: 'execute',
        toolId: 'test.mutate',
        args: { value: 50 },
        plane: 'plane-3',
        envelope: makeEnvelope({ callerRole: 'team', plane: 'plane-3' }),
      });
      assert.equal(teamRes.status, 'ok');
      const undoToken = teamRes.receipt?.undoToken;
      assert.ok(undoToken, 'Mutation must return an undoToken');

      // 2. Auditor attempts undo on the token -> must fail closed with 403 ERR_FORBIDDEN
      const undoRes = await client.send({
        id: 'auditor-undo-breach',
        type: 'dispatch',
        action: 'undo',
        undoToken,
        plane: 'plane-3',
        envelope: makeEnvelope({ callerRole: 'auditor', plane: 'plane-3' }),
      });

      assert.equal(undoRes.status, 'error');
      assert.equal(undoRes.error?.code, 'ERR_FORBIDDEN');
      assert.equal(undoRes.error?.status, 403);
      assert.match(undoRes.error?.message ?? '', /Auditors are strictly read-only/);

      // 3. Team can still undo the token cleanly
      const teamUndoRes = await client.send({
        id: 'team-undo-clean',
        type: 'dispatch',
        action: 'undo',
        undoToken,
        plane: 'plane-3',
        envelope: makeEnvelope({ callerRole: 'team', plane: 'plane-3' }),
      });
      assert.equal(teamUndoRes.status, 'ok');
    });
  });

  describe('Catalog & Ping Operations', () => {
    it('executes ping/pong handshake', async () => {
      const { runtime } = await createTestFixture();
      const server = await createResidentServer({ runtime, socketPath, secret });
      activeServers.push(server);
      const client = await createResidentClient({ socketPath, secret });
      activeClients.push(client);

      const res = await client.ping();
      assert.equal(res.type, 'pong');
      assert.equal(res.status, 'ok');
      assert.ok(typeof res.latencyMs === 'number');
    });

    it('returns compact Zone A catalog on list action', async () => {
      const { runtime } = await createTestFixture();
      const server = await createResidentServer({ runtime, socketPath, secret });
      activeServers.push(server);
      const client = await createResidentClient({ socketPath, secret });
      activeClients.push(client);

      const res = await client.send({
        id: 'list-cat',
        type: 'dispatch',
        action: 'list',
        plane: 'plane-3',
        envelope: makeEnvelope(),
      });

      assert.equal(res.status, 'ok');
      assert.equal(typeof res.data, 'string');
      assert.match(res.data as string, /test\.read/);
      assert.match(res.data as string, /test\.mutate/);
    });
  });
});
