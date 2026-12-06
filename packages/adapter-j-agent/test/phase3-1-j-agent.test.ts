/**
 * Phase 13 Track II Wave 3 Stage 3.1 — Lane 3 (3B-JAgent) Adversarial & Unit Suite
 *
 * Covers:
 * - JTAC-25: maxMessageBytes >= 1024 & client timeout validation, maxConnections, socketIdleTimeoutMs,
 *            write backpressure drain, and scrubbed fallback error handler
 * - JTAC-43: previousSecrets rolling key rotation across session.ts -> dispatch.ts -> server.ts
 * - JTAC-44: zero import-time mkdirSync side effect, platform sun_path validation, listen error cleanup,
 *            win32 named pipe handling, and graceful stop() frameQueue draining
 * - JTAC-39: strict stat.isSocket() in recoverStaleSocket, symlink/dir safety in eject.ts,
 *            Branch A string checks in session.ts, usedMetaWrapper stripping in dispatch.ts,
 *            and finite positive maxTokens clamping in router.ts
 * - JTAC-60: transport-only fallback in bindDomainPortToUds, scrubbed exportGoldenTestFixtures,
 *            and strict verified === true in isTrajectoryEligible
 * - JTAC-64: exact vector dimension match & Float64 maxAbs normalization in createMrlProbeToolRouter
 */

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  z,
  createRegistry,
  createRuntime,
  defineTool,
  estimateTokenCount,
  InMemoryUndoLedger,
  pii,
  TaacError,
  type ExecutionReceipt,
  type ToolDefinition,
} from '@j-tech-sa/taac';
import { NodeCryptoProvider } from '@j-tech-sa/taac/node';
import {
  ResidentServer,
  createResidentServer,
  ResidentClient,
  createResidentClient,
  resolveTaacAppSocketPath,
  resolveJAgentResidentSocketPath,
  isWindowsNamedPipePath,
  validateSocketPathForPlatform,
  createSignedSessionEnvelopeSync,
  createJAgentSessionEnvelopeSync,
  verifySignedSessionEnvelope,
  normalizeResidentMessage,
  ejectResidentBridge,
  exportGoldenTestFixtures,
  isTrajectoryEligible,
  bindDomainPortToUds,
  createMrlProbeToolRouter,
  getFilteredZoneACatalog,
} from '../src/index.ts';

describe('Phase 13 Wave 3 Stage 3.1 — @j-tech-sa/taac-j-agent Hardening', () => {
  let tmpDir: string;
  let socketPath: string;
  const secret = 'stage-3-1-primary-secret-key-2026-32b';
  const activeServers: ResidentServer[] = [];
  const activeClients: (ResidentClient | net.Socket)[] = [];

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'j-taac-w3-'));
    socketPath = path.join(tmpDir, 'w3.sock');
  });

  afterEach(async () => {
    for (const c of activeClients.splice(0)) {
      try {
        if ('destroy' in c && typeof c.destroy === 'function') {
          c.destroy();
        } else if ('close' in c && typeof c.close === 'function') {
          await c.close();
        }
      } catch {
        // Best-effort cleanup
      }
    }
    for (const s of activeServers.splice(0)) {
      try {
        await s.stop();
      } catch {
        // Best-effort cleanup
      }
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  async function makeBasicRuntime(extraTools: ToolDefinition<any, any, any, any>[] = []) {
    const echoTool = defineTool({
      id: 'w3.echo',
      version: '1.0.0',
      summary: 'Echo input payload',
      mutates: false,
      policy: { minRole: 'user', plane: 'plane-3' },
      input: z.object({ text: z.string() }),
      output: z.object({ text: z.string() }),
      execute: async (inp) => ({ data: { text: inp.text } }),
      goldenTests: [{ name: 'gt', input: { text: 'ok' }, expectOutput: (o) => o.text === 'ok' }],
    });
    const registry = await createRegistry({ tools: [echoTool, ...extraTools] });
    const runtime = createRuntime({
      registry,
      undoLedger: new InMemoryUndoLedger(),
      systemSecret: secret,
      crypto: new NodeCryptoProvider(),
      recipient: 'uds',
    });
    return { registry, runtime };
  }

  // =========================================================================
  // 1. JTAC-25
  // =========================================================================
  describe('JTAC-25: Bounds Validation, Connection Limits, Idle Timeout, Backpressure & Error Scrubbing', () => {
    it('validates finite maxMessageBytes >= 1024 and timeout bounds on server and client', async () => {
      const { runtime } = await makeBasicRuntime();

      for (const badBytes of [NaN, Infinity, -Infinity, 0, -1, 512, 1023, 1024.5]) {
        assert.throws(
          () => new ResidentServer({ runtime, socketPath, secret, maxMessageBytes: badBytes }),
          (err: unknown) => err instanceof TaacError && err.code === 'ERR_INPUT_VALIDATION_FAILED'
        );
        assert.throws(
          () => new ResidentClient({ socketPath, secret, maxMessageBytes: badBytes }),
          (err: unknown) => err instanceof TaacError && err.code === 'ERR_INPUT_VALIDATION_FAILED'
        );
      }

      for (const badTimeout of [NaN, Infinity, -Infinity, 0, -50, 2_147_483_648]) {
        assert.throws(
          () => new ResidentClient({ socketPath, secret, timeoutMs: badTimeout }),
          (err: unknown) => err instanceof TaacError && err.code === 'ERR_INPUT_VALIDATION_FAILED'
        );
        assert.throws(
          () => new ResidentServer({ runtime, socketPath, secret, socketIdleTimeoutMs: badTimeout }),
          (err: unknown) => err instanceof TaacError && err.code === 'ERR_INPUT_VALIDATION_FAILED'
        );
        assert.throws(
          () => new ResidentServer({ runtime, socketPath, secret, stopDrainTimeoutMs: badTimeout }),
          (err: unknown) => err instanceof TaacError && err.code === 'ERR_INPUT_VALIDATION_FAILED'
        );
      }

      for (const badConns of [NaN, Infinity, 0, -2, 2.5]) {
        assert.throws(
          () => new ResidentServer({ runtime, socketPath, secret, maxConnections: badConns }),
          (err: unknown) => err instanceof TaacError && err.code === 'ERR_INPUT_VALIDATION_FAILED'
        );
      }

      const client = new ResidentClient({ socketPath, secret });
      await assert.rejects(
        () => client.send({ id: 'bad-to', type: 'ping' }, Number.NaN),
        (err: unknown) => err instanceof TaacError && err.code === 'ERR_INPUT_VALIDATION_FAILED'
      );
      await assert.rejects(
        () => client.ping(0),
        (err: unknown) => err instanceof TaacError && err.code === 'ERR_INPUT_VALIDATION_FAILED'
      );
    });

    it('enforces maxConnections and releases slots when connections close', async () => {
      const { runtime } = await makeBasicRuntime();
      const server = await createResidentServer({
        runtime,
        socketPath,
        secret,
        maxConnections: 2,
      });
      activeServers.push(server);

      const c1 = await createResidentClient({ socketPath, secret });
      const c2 = await createResidentClient({ socketPath, secret });
      activeClients.push(c1, c2);

      assert.equal((await c1.ping()).ok, true);
      assert.equal((await c2.ping()).ok, true);

      // 3rd simultaneous raw socket exceeds maxConnections=2
      const extraSock = net.connect(socketPath);
      activeClients.push(extraSock);
      let extraData = '';
      await new Promise<void>((resolve) => {
        extraSock.on('error', () => {});
        extraSock.on('data', (d) => {
          extraData += d.toString('utf8');
        });
        extraSock.on('close', () => resolve());
      });
      const rejected = JSON.parse(extraData.trim());
      assert.equal(rejected.ok, false);
      assert.equal(rejected.error.code, 'ERR_MAX_CONNECTIONS');
      assert.equal(rejected.error.status, 503);

      // Close c2 -> slot becomes free for c3
      await c2.close();
      await new Promise((r) => setTimeout(r, 15));
      const c3 = await createResidentClient({ socketPath, secret });
      activeClients.push(c3);
      assert.equal((await c3.ping()).ok, true);
    });

    it('enforces socketIdleTimeoutMs and destroys idle client sockets', async () => {
      const { runtime } = await makeBasicRuntime();
      const server = await createResidentServer({
        runtime,
        socketPath,
        secret,
        socketIdleTimeoutMs: 50,
      });
      activeServers.push(server);

      const idleSock = net.connect(socketPath);
      activeClients.push(idleSock);
      await new Promise<void>((resolve) => idleSock.on('connect', () => resolve()));

      const closed = await new Promise<boolean>((resolve) => {
        const guard = setTimeout(() => resolve(false), 1_000);
        idleSock.on('error', () => {});
        idleSock.on('close', () => {
          clearTimeout(guard);
          resolve(true);
        });
      });
      assert.equal(closed, true);
    });

    it('handles socket write backpressure cleanly without dropping frames', async () => {
      const { runtime } = await makeBasicRuntime();
      const server = await createResidentServer({
        runtime,
        socketPath,
        secret,
        maxMessageBytes: 1024 * 1024,
      });
      activeServers.push(server);

      const sock = net.connect(socketPath);
      activeClients.push(sock);
      await new Promise<void>((resolve) => sock.on('connect', () => resolve()));

      // Pause reading while flooding 12 responses of ~64 KB each (> socket highWaterMark)
      sock.pause();
      const bigPayload = 'X'.repeat(64 * 1024);
      const count = 12;
      const lines = Array.from({ length: count }, (_, i) => {
        const now = Date.now();
        return JSON.stringify({
          id: `bp-${i}`,
          type: 'dispatch',
          action: 'execute',
          toolId: 'w3.echo',
          args: { text: `${i}:${bigPayload}` },
          plane: 'plane-3',
          envelope: createSignedSessionEnvelopeSync(
            {
              sessionId: 'sess-bp',
              tenantId: 't-bp',
              callerId: 'u-bp',
              callerRole: 'user',
              plane: 'plane-3',
              iat: now,
              exp: now + 30_000,
              nonce: `bp-nonce-${i}-${randomUUID()}`,
            },
            secret
          ),
        });
      }).join('\n') + '\n';

      sock.write(lines);
      await new Promise((r) => setTimeout(r, 35));
      sock.resume();

      const receivedIds = new Set<string>();
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Backpressure test timed out')), 5_000);
        let acc = '';
        sock.on('data', (chunk) => {
          acc += chunk.toString('utf8');
          let idx: number;
          while ((idx = acc.indexOf('\n')) !== -1) {
            const line = acc.slice(0, idx).trim();
            acc = acc.slice(idx + 1);
            if (!line) continue;
            const parsed = JSON.parse(line);
            assert.equal(parsed.ok, true);
            receivedIds.add(parsed.id);
            if (receivedIds.size === count) {
              clearTimeout(timer);
              resolve();
            }
          }
        });
      });

      assert.equal(receivedIds.size, count);
    });

    it('scrubs Saudi PII and credentials in server fallback error handler', async () => {
      const { runtime } = await makeBasicRuntime();
      // Force an unexpected throw that escapes dispatchResidentMessage directly into server.ts processFrame catch
      let vaultReads = 0;
      const wrappedRuntime = Object.create(runtime);
      Object.defineProperty(wrappedRuntime, 'piiVault', {
        get() {
          vaultReads++;
          if (vaultReads >= 3) {
            throw new Error(
              `Unexpected crash for citizen 1098765432 phone +966501234567 email sample@example.com Bearer tok-secret-999 ${secret}`
            );
          }
          return runtime.piiVault;
        },
      });

      const server = await createResidentServer({
        runtime: wrappedRuntime,
        socketPath,
        secret,
        allowFrameCallerCredentials: true,
        contextOverrides: {
          callerCredentials: { authorization: 'Bearer override-cred-777' },
        },
      });
      activeServers.push(server);

      const client = await createResidentClient({ socketPath, secret });
      activeClients.push(client);

      const now = Date.now();
      const res = await client.send({
        id: 'fallback-scrub-1',
        type: 'dispatch',
        action: 'execute',
        toolId: 'nonexistent.trigger.fallback',
        plane: 'plane-3',
        envelope: createSignedSessionEnvelopeSync(
          {
            sessionId: 'sess-fb',
            tenantId: 't-fb',
            callerId: 'u-fb',
            callerRole: 'user',
            plane: 'plane-3',
            iat: now,
            exp: now + 30_000,
            nonce: randomUUID(),
          },
          secret
        ),
      });

      assert.equal(res.status, 'error');
      assert.equal(res.error?.code, 'ERR_INTERNAL');
      const msg = res.error?.message ?? '';
      assert.equal(msg.includes('1098765432'), false);
      assert.equal(msg.includes('+966501234567'), false);
      assert.equal(msg.includes('sample@example.com'), false);
      assert.equal(msg.includes('tok-secret-999'), false);
      assert.equal(msg.includes(secret), false);
    });
  });

  // =========================================================================
  // 2. JTAC-43
  // =========================================================================
  describe('JTAC-43: previousSecrets Rolling Key Rotation', () => {
    it('verifies primary secret first and falls back to previousSecrets in constant-time order', () => {
      const oldSecret1 = 'old-rotated-secret-001-32-bytes!';
      const oldSecret2 = Buffer.from('old-rotated-secret-002-32-bytes!', 'utf8');
      const now = Date.now();
      const base = {
        sessionId: 'sess-rot',
        tenantId: 't-rot',
        callerId: 'u-rot',
        callerRole: 'team' as const,
        plane: 'plane-2' as const,
        iat: now,
        exp: now + 30_000,
      };

      const flatPrimary = createSignedSessionEnvelopeSync({ ...base, nonce: 'n-prim' }, secret);
      const flatPrev1 = createSignedSessionEnvelopeSync({ ...base, nonce: 'n-p1' }, oldSecret1);
      const flatPrev2 = createSignedSessionEnvelopeSync({ ...base, nonce: 'n-p2' }, oldSecret2);
      const flatRogue = createSignedSessionEnvelopeSync({ ...base, nonce: 'n-rogue' }, 'rogue-secret');

      const opts = { now, previousSecrets: ['', oldSecret1, oldSecret2] };
      assert.equal(verifySignedSessionEnvelope(flatPrimary, secret, opts).nonce, 'n-prim');
      assert.equal(verifySignedSessionEnvelope(flatPrev1, secret, opts).nonce, 'n-p1');
      assert.equal(verifySignedSessionEnvelope(flatPrev2, secret, opts).nonce, 'n-p2');
      assert.throws(
        () => verifySignedSessionEnvelope(flatRogue, secret, opts),
        (err: unknown) => err instanceof TaacError && err.code === 'ERR_SIGNATURE_INVALID'
      );

      // Nested J-Agent v:1 envelope rotation
      const nestedPrev = createJAgentSessionEnvelopeSync(
        {
          sessionId: 'sess-nrot',
          tenantId: 't-rot',
          userId: 'u-rot',
          userRole: 'team',
          plane: 'plane-2',
          iat: now,
          exp: now + 30_000,
          nonce: 'n-nested-prev',
        },
        oldSecret1
      );
      assert.equal(verifySignedSessionEnvelope(nestedPrev, secret, opts).nonce, 'n-nested-prev');
    });

    it('threads previousSecrets end-to-end from createResidentServer -> dispatch -> verifySignedSessionEnvelope', async () => {
      const oldSecret = 'legacy-secret-during-rotation-32b';
      const { runtime } = await makeBasicRuntime();
      const server = await createResidentServer({
        runtime,
        socketPath,
        secret,
        previousSecrets: [oldSecret],
      });
      activeServers.push(server);

      const oldClient = await createResidentClient({
        socketPath,
        secret: oldSecret,
        callerRole: 'user',
        plane: 'plane-3',
      });
      const rogueClient = await createResidentClient({
        socketPath,
        secret: 'attacker-wrong-secret-key-0000',
        callerRole: 'user',
        plane: 'plane-3',
      });
      activeClients.push(oldClient, rogueClient);

      const okRes = await oldClient.executeTool('w3.echo', { text: 'rotated-ok' });
      assert.equal(okRes.ok, true);
      assert.deepEqual(okRes.data, { text: 'rotated-ok' });

      const deniedRes = await rogueClient.executeTool('w3.echo', { text: 'rogue' });
      assert.equal(deniedRes.ok, false);
      assert.equal(deniedRes.error?.code, 'ERR_SIGNATURE_INVALID');
      assert.equal(deniedRes.error?.status, 403);
    });
  });

  // =========================================================================
  // 3. JTAC-44
  // =========================================================================
  describe('JTAC-44: Lazy Runtime Dir, sun_path Validation, Windows Pipes & stop() Drain', () => {
    it('performs zero fs.mkdirSync side effects at module import or path resolution time', () => {
      const pkgDir = path.resolve(import.meta.dirname, '..');
      const script = `
        import fs from 'node:fs';
        delete process.env.XDG_RUNTIME_DIR;
        let mkdirCount = 0;
        const origMkdir = fs.mkdirSync;
        fs.mkdirSync = (...args) => { mkdirCount++; return origMkdir.apply(fs, args); };
        const mod = await import('./src/server.ts');
        mod.resolveTaacAppSocketPath('lazy-test');
        mod.resolveJAgentResidentSocketPath();
        console.log(JSON.stringify({ mkdirCount }));
      `;
      const run = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
        cwd: pkgDir,
        encoding: 'utf8',
      });
      assert.equal(run.status, 0, run.stderr);
      const parsed = JSON.parse(run.stdout.trim());
      assert.equal(parsed.mkdirCount, 0);
    });

    it('creates runtimeDir lazily ONLY on server.start(), never in constructor', async () => {
      const { runtime } = await makeBasicRuntime();
      const lazyDir = path.join(tmpDir, 'lazy-runtime-dir');
      assert.equal(fs.existsSync(lazyDir), false);

      const server = new ResidentServer({
        runtime,
        secret,
        appId: 'lazy-app',
        runtimeDir: lazyDir,
      });
      activeServers.push(server);
      assert.equal(fs.existsSync(lazyDir), false);

      await server.start();
      assert.equal(fs.existsSync(lazyDir), true);
      assert.equal(fs.lstatSync(lazyDir).mode & 0o777, 0o700);
    });

    it('validates UDS sun_path byte limits on darwin (103B) and linux (107B) before listen()', async () => {
      const exact107 = '/' + 'a'.repeat(106);
      const over107 = '/' + 'a'.repeat(107);
      const exact103 = '/' + 'a'.repeat(102);
      const over103 = '/' + 'a'.repeat(103);

      validateSocketPathForPlatform(exact107, 'linux');
      assert.throws(
        () => validateSocketPathForPlatform(over107, 'linux'),
        (err: unknown) => err instanceof TaacError && err.code === 'ERR_INVALID_HOST_ID'
      );

      validateSocketPathForPlatform(exact103, 'darwin');
      assert.throws(
        () => validateSocketPathForPlatform(over103, 'darwin'),
        (err: unknown) => err instanceof TaacError && err.code === 'ERR_INVALID_HOST_ID'
      );

      // Multi-byte UTF-8 path check (length < 107 chars, byteLength > 107 bytes)
      const utf8Path = '/' + 'م'.repeat(60); // 61 chars, 121 UTF-8 bytes
      assert.throws(
        () => validateSocketPathForPlatform(utf8Path, 'linux'),
        (err: unknown) => err instanceof TaacError && err.code === 'ERR_INVALID_HOST_ID'
      );

      // Server.start() must reject before creating parent directory
      const { runtime } = await makeBasicRuntime();
      const longParentDir = path.join(tmpDir, 'long_' + 'x'.repeat(90));
      const tooLongSock = path.join(longParentDir, 'too-long.sock');
      assert.ok(Buffer.byteLength(tooLongSock, 'utf8') > 107);
      const server = new ResidentServer({ runtime, socketPath: tooLongSock, secret });
      await assert.rejects(
        () => server.start(),
        (err: unknown) => err instanceof TaacError && err.code === 'ERR_INVALID_HOST_ID'
      );
      assert.equal(fs.existsSync(longParentDir), false);
    });

    it('validates Windows named pipe paths vs POSIX paths without crashing on process.getuid', () => {
      assert.equal(isWindowsNamedPipePath('\\\\.\\pipe\\j-taac-app-default'), true);
      assert.equal(isWindowsNamedPipePath('/tmp/j-taac.sock'), false);
      assert.equal(isWindowsNamedPipePath('\\\\.\\pipe\\bad\\..\\escape'), false);

      validateSocketPathForPlatform('\\\\.\\pipe\\j-taac-app-default', 'win32');
      assert.throws(
        () => validateSocketPathForPlatform('/tmp/j-taac-app-default.sock', 'win32'),
        (err: unknown) => err instanceof TaacError && err.code === 'ERR_INVALID_HOST_ID'
      );
      assert.throws(
        () => validateSocketPathForPlatform('\\\\.\\pipe\\j-taac-app-default', 'linux'),
        (err: unknown) => err instanceof TaacError && err.code === 'ERR_INVALID_HOST_ID'
      );
    });

    it('closes net.Server cleanly if listen() fails with an error', async () => {
      const { runtime } = await makeBasicRuntime();
      // Force listen() error by binding inside a path whose non-existent parent is blocked or by using an unbindable path
      // Read-only parent directory forces EACCES on listen() without failing ensureParentRuntimeDirectory
      const roDir = path.join(tmpDir, 'ro-parent');
      fs.mkdirSync(roDir, { mode: 0o500 });
      const roSock = path.join(roDir, 'denied.sock');
      const server = new ResidentServer({ runtime, socketPath: roSock, secret });
      try {
        await assert.rejects(() => server.start());
        assert.equal(server.listening, false);
      } finally {
        fs.chmodSync(roDir, 0o700);
      }
    });

    it('stop() stops accepting new connections and drains in-flight frameQueue up to stopDrainTimeoutMs', async () => {
      const slowTool = defineTool({
        id: 'w3.slow',
        version: '1.0.0',
        summary: 'Slow op for drain test',
        mutates: false,
        policy: { minRole: 'user', plane: 'plane-3' },
        input: z.object({ delayMs: z.number().int().min(0) }),
        output: z.object({ done: z.boolean() }),
        execute: async (inp) => {
          await new Promise((r) => setTimeout(r, inp.delayMs));
          return { data: { done: true } };
        },
        goldenTests: [
          { name: 'gt', input: { delayMs: 0 }, expectOutput: (o) => o.done === true },
        ],
      });

      const { runtime } = await makeBasicRuntime([slowTool]);

      // 1. Drain succeeds when task completes inside stopDrainTimeoutMs
      const server1 = await createResidentServer({
        runtime,
        socketPath,
        secret,
        stopDrainTimeoutMs: 2_000,
      });
      const client1 = await createResidentClient({ socketPath, secret });
      activeClients.push(client1);

      const inFlightPromise = client1.executeTool('w3.slow', { delayMs: 80 });
      await new Promise((r) => setTimeout(r, 15));

      const stopPromise = server1.stop();
      // New connection while draining/stopping must fail
      await assert.rejects(() => createResidentClient({ socketPath, secret, timeoutMs: 200 }));

      const res = await inFlightPromise;
      assert.equal(res.ok, true);
      assert.deepEqual(res.data, { done: true });
      await stopPromise;

      // 2. Drain bounds waiting by stopDrainTimeoutMs when task exceeds deadline
      const sock2 = path.join(tmpDir, 'w3-drain-cap.sock');
      const server2 = await createResidentServer({
        runtime,
        socketPath: sock2,
        secret,
        stopDrainTimeoutMs: 80,
      });
      const client2 = await createResidentClient({ socketPath: sock2, secret });
      activeClients.push(client2);

      const hangingReq = client2.executeTool('w3.slow', { delayMs: 1_500 }).catch((e) => e);
      await new Promise((r) => setTimeout(r, 15));

      const t0 = performance.now();
      await server2.stop();
      const elapsed = performance.now() - t0;
      assert.ok(elapsed < 400, `stop() should honor 80 ms drain timeout, took ${elapsed.toFixed(1)} ms`);
      await hangingReq;
    });
  });

  // =========================================================================
  // 4. JTAC-39
  // =========================================================================
  describe('JTAC-39: Non-Socket Guard, Wrapper Token Stripping & Type Guards', () => {
    it('recoverStaleSocket rejects regular files, symlinks, and directories without unlinking them', async () => {
      const { runtime } = await makeBasicRuntime();

      const regFile = path.join(tmpDir, 'regular.sock');
      fs.writeFileSync(regFile, 'do-not-delete');
      await assert.rejects(
        () => new ResidentServer({ runtime, socketPath: regFile, secret }).start(),
        (err: unknown) => err instanceof TaacError && err.code === 'ERR_INVALID_HOST_ID'
      );
      assert.equal(fs.readFileSync(regFile, 'utf8'), 'do-not-delete');

      const dirSock = path.join(tmpDir, 'dir.sock');
      fs.mkdirSync(dirSock);
      await assert.rejects(
        () => new ResidentServer({ runtime, socketPath: dirSock, secret }).start(),
        (err: unknown) => err instanceof TaacError && err.code === 'ERR_INVALID_HOST_ID'
      );
      assert.equal(fs.existsSync(dirSock), true);

      const symSock = path.join(tmpDir, 'sym.sock');
      fs.symlinkSync(regFile, symSock);
      await assert.rejects(
        () => new ResidentServer({ runtime, socketPath: symSock, secret }).start(),
        (err: unknown) => err instanceof TaacError && err.code === 'ERR_INVALID_HOST_ID'
      );
      assert.equal(fs.lstatSync(symSock).isSymbolicLink(), true);
      assert.equal(fs.existsSync(regFile), true);
    });

    it('eject.ts refuses to unlink symlinks and directories while unlinking sockets & mock regular files', () => {
      const target = path.join(tmpDir, 'precious.txt');
      const symlinkSock = path.join(tmpDir, 'sym-eject.sock');
      const dirSock = path.join(tmpDir, 'dir-eject.sock');
      fs.writeFileSync(target, 'keep');
      fs.symlinkSync(target, symlinkSock);
      fs.mkdirSync(dirSock);

      const symRes = ejectResidentBridge({ hostId: 'hostA', socketPath: symlinkSock, shmDir: tmpDir });
      assert.equal(symRes.success, true);
      assert.equal(symRes.unlinkedPaths.includes(symlinkSock), false);
      assert.equal(fs.lstatSync(symlinkSock).isSymbolicLink(), true);
      assert.equal(fs.existsSync(target), true);

      const dirRes = ejectResidentBridge({ hostId: 'hostA', socketPath: dirSock, shmDir: tmpDir });
      assert.equal(dirRes.success, true);
      assert.equal(dirRes.unlinkedPaths.includes(dirSock), false);
      assert.equal(fs.existsSync(dirSock), true);
    });

    it('session.ts Branch A enforces explicit string types before string ops', () => {
      const now = Date.now();
      const valid = createSignedSessionEnvelopeSync(
        {
          sessionId: 's1',
          tenantId: 't1',
          callerId: 'u1',
          callerRole: 'user',
          plane: 'plane-3',
          iat: now,
          exp: now + 30_000,
          nonce: 'n1',
        },
        secret
      );

      for (const badField of [
        { sessionId: 123 },
        { tenantId: ['t1'] },
        { callerId: { toString: () => 'u1' } },
        { callerRole: 999 },
        { plane: true },
        { nonce: '   ' },
        { iat: Number.NaN },
        { exp: Number.POSITIVE_INFINITY },
        { metadata: ['not-an-object'] },
      ]) {
        assert.throws(
          () => verifySignedSessionEnvelope({ ...valid, ...badField } as any, secret, { now }),
          (err: unknown) => err instanceof TaacError && err.code === 'ERR_SESSION_INVALID'
        );
      }
    });

    it('dispatch.ts strips dryRunApprovalToken in usedMetaWrapper nested frames for .strict() tools', async () => {
      const strictTool = defineTool({
        id: 'w3.strictMut',
        version: '1.0.0',
        summary: 'Strict mutator',
        mutates: true,
        policy: { minRole: 'team', plane: 'plane-2', requireDryRunBeforeExecute: true },
        input: z.object({ count: z.number().int() }).strict(),
        output: z.object({ next: z.number().int() }),
        dryRun: async (inp) => ({
          canExecute: true,
          reversible: true,
          preconditionStateHash: `h:${inp.count}`,
        }),
        execute: async (inp) => ({ data: { next: inp.count + 1 }, undoPayload: {} }),
        undo: async () => {},
        goldenTests: [
          {
            name: 'gt',
            input: { count: 1 },
            mockPorts: () => ({ computeStateHash: async () => 'h:1' }),
            verifyUndo: false,
            expectOutput: (o) => o.next === 2,
          },
        ],
      });

      const { runtime } = await makeBasicRuntime([strictTool]);
      const server = await createResidentServer({ runtime, socketPath, secret });
      activeServers.push(server);
      const client = await createResidentClient({
        socketPath,
        secret,
        callerRole: 'team',
        plane: 'plane-2',
      });
      activeClients.push(client);

      const dryRes = await client.send({
        id: 'meta-dry',
        type: 'dispatch',
        payload: {
          actionId: 'taac.dryRun',
          toolId: 'w3.strictMut',
          args: { input: { count: 4 } },
          session: client.createJAgentEnvelope({ userRole: 'team', plane: 'plane-2' }),
          plane: 'plane-2',
        },
      } as any);
      assert.equal(dryRes.ok, true);
      assert.ok(dryRes.dryRunApprovalToken);

      // Normalization strips dryRunApprovalToken and callerCredentials from inner input
      const normalized = normalizeResidentMessage(
        {
          id: 'meta-norm',
          type: 'dispatch',
          payload: {
            actionId: 'taac.execute',
            toolId: 'w3.strictMut',
            args: {
              input: {
                count: 4,
                dryRunApprovalToken: dryRes.dryRunApprovalToken,
                callerCredentials: { authorization: 'Bearer ignored' },
              },
            },
            session: client.createJAgentEnvelope({ userRole: 'team', plane: 'plane-2' }),
            plane: 'plane-2',
          },
        } as any,
        runtime.registry
      );
      assert.equal(normalized.dryRunApprovalToken, dryRes.dryRunApprovalToken);
      assert.deepEqual(normalized.args, { count: 4 });

      const execRes = await client.send({
        id: 'meta-exec',
        type: 'dispatch',
        payload: {
          actionId: 'taac.execute',
          toolId: 'w3.strictMut',
          args: {
            input: {
              count: 4,
              dryRunApprovalToken: dryRes.dryRunApprovalToken,
            },
          },
          session: client.createJAgentEnvelope({ userRole: 'team', plane: 'plane-2' }),
          plane: 'plane-2',
        },
      } as any);
      assert.equal(execRes.ok, true);
      assert.deepEqual(execRes.data, { next: 5 });
    });

    it('router.ts clamps NaN / Infinity / <= 0 maxTokens so budget cap cannot be bypassed', async () => {
      const tools: ToolDefinition[] = Array.from({ length: 60 }, (_, i) => ({
        id: `bulk.tool_${i}`,
        version: '1.0.0',
        summary: 'Search ledger records',
        mutates: false,
        policy: { minRole: 'user', plane: 'plane-3' },
        input: z.object({ q: z.string() }),
        output: z.object({ ok: z.boolean() }),
        execute: async () => ({ data: { ok: true } }),
        goldenTests: [{ name: 'gt', input: { q: 'x' }, expectOutput: () => true }],
      }));
      const registry = await createRegistry({ tools });
      const router = createMrlProbeToolRouter({
        dimensions: 4,
        embed: () => [1, 0, 0, 0],
      });

      for (const badMax of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 0, -100, 9999]) {
        const cat = await getFilteredZoneACatalog(registry, 'search ledger', {
          router,
          maxTokens: badMax,
          limit: 60,
        });
        assert.ok(cat.length > 0);
        assert.ok(
          estimateTokenCount(cat) <= 248,
          `Budget cap exceeded for maxTokens=${String(badMax)}: ${estimateTokenCount(cat)} tokens`
        );
      }
    });
  });

  // =========================================================================
  // 5. JTAC-60
  // =========================================================================
  describe('JTAC-60: Golden Fixture Scrubbing, Verified Receipt & Transport Fallback', () => {
    it('exportGoldenTestFixtures scrubs Saudi PII, schema fields, and credentials (0.0 B leak)', async () => {
      const piiTool = defineTool({
        id: 'w3.payout',
        version: '1.0.0',
        summary: 'Transfer payout for customer',
        mutates: true,
        policy: { minRole: 'team', plane: 'plane-2' },
        input: z.object({
          nationalId: pii(z.string(), { category: 'national_id' }),
          iban: pii(z.string(), { category: 'iban' }),
          note: z.string(),
          apiKey: z.string(),
        }),
        output: z.object({ ok: z.boolean() }),
        execute: async () => ({ data: { ok: true }, undoPayload: {} }),
        undo: async () => {},
        goldenTests: [
          {
            name: 'payout for 1012345678 Bearer top-secret-jwt',
            input: {
              nationalId: '1012345678',
              iban: 'SA0380000000608010167519',
              note: 'Notify +966501234567 and finance@example.com with sk-live-secret-99999999',
              apiKey: 'raw-api-key-value-888',
            },
            output: {
              receiptNote: 'Paid SA0380000000608010167519 for 1012345678',
            },
            summary: 'Golden payout test for finance@example.com',
            expectOutput: () => true,
          } as any,
        ],
      });

      const registry = await createRegistry({ tools: [piiTool] });
      const fixtures = exportGoldenTestFixtures(registry);
      assert.equal(fixtures.length, 1);

      const serialized = JSON.stringify(fixtures);
      for (const secretOrPii of [
        '1012345678',
        'SA0380000000608010167519',
        '+966501234567',
        'finance@example.com',
        'top-secret-jwt',
        'sk-live-secret-99999999',
        'raw-api-key-value-888',
      ]) {
        assert.equal(
          serialized.includes(secretOrPii),
          false,
          `Exported fixture leaked raw PII/secret: ${secretOrPii}`
        );
      }
    });

    it('isTrajectoryEligible requires explicit boolean verified === true', () => {
      const baseReceipt: ExecutionReceipt & { verified?: unknown } = {
        tenantId: 't1',
        callerId: 'u1',
        toolId: 'w3.echo',
        idempotencyKey: 'k1',
        inputHash: 'in-hash',
        outputHash: 'out-hash',
        data: {},
        executedAtUnixMs: Date.now(),
        piiScrubbed: true,
        plane: 'plane-3',
      };
      assert.equal(isTrajectoryEligible(baseReceipt).eligible, false);
      assert.equal(isTrajectoryEligible({ ...baseReceipt, verified: false } as any).eligible, false);
      assert.equal(isTrajectoryEligible({ ...baseReceipt, verified: 1 } as any).eligible, false);
      assert.equal(isTrajectoryEligible({ ...baseReceipt, verified: true } as any).eligible, true);
    });

    it('bindDomainPortToUds invokes fallback ONLY for transport/socket errors', async () => {
      for (const transportCode of [
        'ERR_UDS_DISCONNECTED',
        'ERR_TIMEOUT',
        'ECONNREFUSED',
        'ENOENT',
        'ECONNRESET',
        'EPIPE',
        'ECONNABORTED',
        'ETIMEDOUT',
      ]) {
        const fakeClient = {
          wireFormat: 'flat',
          createEnvelope: () => ({}),
          send: async () => {
            const err: any = new Error(`transport ${transportCode}`);
            err.code = transportCode;
            throw err;
          },
        } as unknown as ResidentClient;

        const port = bindDomainPortToUds<{ run: (x: { v: number }) => Promise<string> }>(
          'svc',
          fakeClient,
          { run: async (x) => `fallback-${x.v}` }
        );
        assert.equal(await port.run({ v: 7 }), 'fallback-7');
      }

      for (const rejected of [
        new TaacError('ERR_RBAC_DENIED', 'Forbidden role', 403),
        new TaacError('ERR_FORBIDDEN', 'Read only', 403),
        new TaacError('ERR_INPUT_VALIDATION_FAILED', 'Bad args', 400),
        new TaacError('ERR_TOOL_NOT_FOUND', 'Missing', 404),
        new TaacError('ERR_DRYRUN_STATE_DRIFT', 'Conflict', 409),
      ]) {
        let called = false;
        const fakeClient = {
          wireFormat: 'flat',
          createEnvelope: () => ({}),
          send: async () => ({
            id: '1',
            ok: false,
            type: 'error',
            status: 'error',
            error: {
              code: rejected.code,
              message: rejected.message,
              status: rejected.statusCode,
            },
            latencyMs: 0,
          }),
        } as unknown as ResidentClient;

        const port = bindDomainPortToUds<{ run: () => Promise<string> }>('svc', fakeClient, {
          run: async () => {
            called = true;
            return 'never';
          },
        });
        await assert.rejects(() => port.run(), (err: unknown) => err instanceof TaacError && err.code === rejected.code);
        assert.equal(called, false);
      }
    });
  });

  // =========================================================================
  // 6. JTAC-64
  // =========================================================================
  describe('JTAC-64: Exact Vector Dimension Match & Float64 maxAbs Normalization', () => {
    it('falls back to BM25 cleanly when vector dimensions mismatch instead of truncating', async () => {
      const targetTool = defineTool({
        id: 'zatca.clearance',
        version: '1.0.0',
        summary: 'Clear ZATCA tax invoice',
        mutates: false,
        policy: { minRole: 'user', plane: 'plane-3' },
        input: z.object({ id: z.string() }),
        output: z.object({ ok: z.boolean() }),
        execute: async () => ({ data: { ok: true } }),
        goldenTests: [{ name: 'gt', input: { id: '1' }, expectOutput: () => true }],
      });
      const otherTool = defineTool({
        id: 'warehouse.stock',
        version: '1.0.0',
        summary: 'Read warehouse inventory',
        mutates: false,
        policy: { minRole: 'user', plane: 'plane-3' },
        input: z.object({ id: z.string() }),
        output: z.object({ ok: z.boolean() }),
        execute: async () => ({ data: { ok: true } }),
        goldenTests: [{ name: 'gt', input: { id: '1' }, expectOutput: () => true }],
      });
      const registry = await createRegistry({ tools: [otherTool, targetTool] });

      // Embed returns 6 dimensions while router requires exact 4 dimensions
      const mismatchRouter = createMrlProbeToolRouter({
        dimensions: 4,
        embed: () => [1, 0, 0, 0, 99, 99],
      });
      const matches = await mismatchRouter.route('Clear ZATCA tax invoice', registry.listTools());
      assert.ok(matches.length >= 1);
      assert.equal(matches[0]!.tool.id, 'zatca.clearance');

      // Short vector (length 2 vs dims 4) also falls back cleanly to BM25
      const shortRouter = createMrlProbeToolRouter({
        dimensions: 4,
        embed: () => [1, 0],
      });
      const shortMatches = await shortRouter.route('warehouse inventory', registry.listTools());
      assert.equal(shortMatches[0]!.tool.id, 'warehouse.stock');
    });

    it('normalizes extreme [1e39, 1] and [1e200, 1e200] vectors in Float64 without Infinity or NaN', async () => {
      const toolA = defineTool({
        id: 'alpha.huge',
        version: '1.0.0',
        summary: 'Alpha huge vector tool',
        mutates: false,
        policy: { minRole: 'user', plane: 'plane-3' },
        input: z.object({}),
        output: z.object({}),
        execute: async () => ({ data: {} }),
        goldenTests: [{ name: 'gt', input: {}, expectOutput: () => true }],
      });
      const toolB = defineTool({
        id: 'beta.ortho',
        version: '1.0.0',
        summary: 'Beta orthogonal vector tool',
        mutates: false,
        policy: { minRole: 'user', plane: 'plane-3' },
        input: z.object({}),
        output: z.object({}),
        execute: async () => ({ data: {} }),
        goldenTests: [{ name: 'gt', input: {}, expectOutput: () => true }],
      });
      const registry = await createRegistry({ tools: [toolB, toolA] });

      const hugeRouter = createMrlProbeToolRouter({
        dimensions: 4,
        vectorWeight: 1.0,
        bm25Weight: 0.0,
        embed: (text) => {
          if (text.includes('Alpha') || text === 'huge-probe') {
            return [1e39, 1, 0, 0];
          }
          if (text === 'huge-200') {
            return [1e200, 1e200, 0, 0];
          }
          return [0, 0, 1e39, 1];
        },
      });

      const matches = await hugeRouter.route('huge-probe', registry.listTools());
      assert.equal(matches.length, 1);
      assert.equal(matches[0]!.tool.id, 'alpha.huge');
      assert.ok(Number.isFinite(matches[0]!.score));
      assert.ok(matches[0]!.score > 0.99);

      const matches200 = await hugeRouter.route('huge-200', registry.listTools());
      assert.equal(matches200.length, 1);
      assert.equal(matches200[0]!.tool.id, 'alpha.huge');
      assert.ok(Number.isFinite(matches200[0]!.score));
    });
  });
});
