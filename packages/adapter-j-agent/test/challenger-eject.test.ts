/**
 * Empirical Challenger Suite: Eject Safety & Workstation SHM Invariance
 *
 * Adversarially tests:
 * 1. Malicious hostIds: path traversal, wildcards, spaces, null bytes, shell characters, unicode, prototypes
 * 2. Strict preservation of workstation SHM segments under mock /dev/shm
 * 3. Host isolation: ensuring hostA cleanup never deletes hostB or unrelated segments
 * 4. SocketPath safety: testing whether socketPath can target workstation segments or directories
 * 5. Concurrent / idempotent eject execution under stress
 */

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TaacError } from '@j-tech-sa/taac';
import { ejectResidentBridge } from '../src/eject.ts';

describe('Challenger: Eject Safety & Workstation SHM Invariance', () => {
  let tmpDir: string;
  let mockShmDir: string;
  let mockSocketPath: string;

  beforeEach(() => {
    // Strictly isolate inside os.tmpdir()/j-taac-challenger-*
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'j-taac-challenger-eject-'));
    mockShmDir = path.join(tmpDir, 'mock_shm');
    mockSocketPath = path.join(tmpDir, 'test.sock');
    fs.mkdirSync(mockShmDir, { recursive: true });
  });

  afterEach(() => {
    try {
      if (fs.existsSync(tmpDir)) {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    } catch {}
  });

  describe('Vector 1: Host ID Injection Matrix', () => {
    const maliciousHostIds = [
      // Path traversal
      '../../',
      '../',
      '..\\..\\',
      '../../../etc/passwd',
      '/root/escape',
      'host/nested',
      'host\\nested',
      '.',
      '..',
      // Wildcards & regex tokens
      '*',
      '?',
      'host*',
      '*host',
      'host?',
      '.*',
      '[a-z]',
      '+',
      '^',
      '$',
      // Whitespace & delimiter injection
      '   ',
      '\t',
      '\n',
      '\r\n',
      'host id',
      ' host',
      'host ',
      '\thost',
      'host\t',
      '\u200B', // zero-width space
      '\u00A0', // non-breaking space
      // Shell metacharacters & command injection
      'host;rm',
      'host;rm -rf /',
      'host$(whoami)',
      'host`whoami`',
      'host|cat',
      'host&&dir',
      'host>out',
      'host<in',
      'host&id',
      'host$id',
      // Null byte injection
      'host\0id',
      '\0',
      // Unicode / Non-ASCII (Arabic, emoji, accents)
      'مضيف',
      'سيرفر_1',
      'host⚡',
      'hóst',
      '主机',
      // Format strings & quotes
      'host%s',
      'host%x',
      '"host"',
      "'host'",
      '`host`',
    ];

    for (const hostId of maliciousHostIds) {
      it(`rejects malicious hostId: ${JSON.stringify(hostId)}`, () => {
        assert.throws(
          () => ejectResidentBridge({ hostId, shmDir: mockShmDir }),
          (err: unknown) => {
            assert.ok(err instanceof TaacError);
            assert.equal(err.code, 'ERR_INVALID_HOST_ID');
            assert.equal(err.statusCode, 400);
            return true;
          },
          `Expected hostId ${JSON.stringify(hostId)} to be rejected`
        );
      });
    }

    it('rejects non-string and empty hostId types with TaacError', () => {
      const nonStringHostIds: any[] = [
        null,
        undefined,
        12345,
        true,
        false,
        {},
        [],
        () => {},
      ];

      for (const badHost of nonStringHostIds) {
        assert.throws(
          () => ejectResidentBridge({ hostId: badHost, shmDir: mockShmDir }),
          (err: unknown) => {
            assert.ok(err instanceof TaacError);
            assert.equal(err.code, 'ERR_INVALID_HOST_ID');
            assert.equal(err.statusCode, 400);
            return true;
          }
        );
      }
    });

    it('rejects hostId as Symbol with TaacError(ERR_INVALID_HOST_ID, 400)', () => {
      assert.throws(
        () => ejectResidentBridge({ hostId: Symbol('host') as any, shmDir: mockShmDir }),
        (err: unknown) => {
          assert.ok(err instanceof TaacError);
          assert.equal(err.code, 'ERR_INVALID_HOST_ID');
          assert.equal(err.statusCode, 400);
          return true;
        }
      );
    });

    it('accepts valid POSIX-compliant alphanumeric hostIds', () => {
      const validHostIds = [
        'host1',
        'host-123',
        'HOST_NODE_01',
        'a',
        '0',
        'node-zatca_production-99',
      ];

      for (const goodHost of validHostIds) {
        const res = ejectResidentBridge({ hostId: goodHost, shmDir: mockShmDir });
        assert.equal(res.success, true);
      }
    });

    it('handles prototype properties (__proto__, constructor) safely without prototype pollution', () => {
      // Note: '__proto__' matches /^[a-zA-Z0-9_-]+$/
      // Eject should run cleanly without polluting Object prototype
      const res = ejectResidentBridge({ hostId: '__proto__', shmDir: mockShmDir });
      assert.equal(res.success, true);
      assert.equal(({} as any).unlinkedPaths, undefined);
      assert.equal(({} as any).polluted, undefined);
    });
  });

  describe('Vector 2: Workstation SHM Invariance Under Multi-Tenant Contention', () => {
    it('strictly preserves ALL workstation segments regardless of file naming or prefix matches', () => {
      // Populate mock /dev/shm with workstation global segments + hostA instance segments + hostB instance segments
      const workstationSegments = [
        'j_agent_1000_host_shared_kv',
        'j_agent_0_host_shared_kv',
        'j_agent_1000_workstation_global_gov',
        'j_agent_0_workstation_global_gov',
        'j_agent_resident_hostA_host_shared_kv', // Instance-named segment matching default preserve pattern
        'j_agent_resident_hostA_workstation_global_gov',
        'j_agent_resident_hostB_host_shared_kv',
        'j_agent_resident_hostB_workstation_global_gov',
      ];

      const hostAInstanceSegments = [
        'j_agent_resident_hostA_kv',
        'j_agent_resident_hostA_pipe',
        'j_agent_resident_hostA_shm_session_01',
      ];

      const foreignSegments = [
        'j_agent_resident_hostB_kv',
        'j_agent_resident_hostB_pipe',
        'other_service_segment',
        'system_shared_mem_123',
      ];

      for (const name of [...workstationSegments, ...hostAInstanceSegments, ...foreignSegments]) {
        fs.writeFileSync(path.join(mockShmDir, name), `content-of-${name}`);
      }

      // Execute clean eject for hostA
      const result = ejectResidentBridge({
        hostId: 'hostA',
        shmDir: mockShmDir,
      });

      assert.equal(result.success, true);

      // Verify Host A non-workstation instance segments are unlinked
      for (const name of hostAInstanceSegments) {
        const full = path.join(mockShmDir, name);
        assert.equal(fs.existsSync(full), false, `Instance segment ${name} must be unlinked`);
        assert.ok(result.unlinkedPaths.includes(full));
      }

      // Verify ALL workstation segments are strictly preserved
      for (const name of workstationSegments) {
        const full = path.join(mockShmDir, name);
        assert.equal(fs.existsSync(full), true, `Workstation segment ${name} must NEVER be unlinked`);
        assert.ok(result.preservedPaths.includes(full), `Preserved list must contain ${name}`);
        assert.equal(result.unlinkedPaths.includes(full), false, `Unlinked list must NOT contain ${name}`);
      }

      // Verify Foreign segments are untouched
      for (const name of foreignSegments) {
        const full = path.join(mockShmDir, name);
        assert.equal(fs.existsSync(full), true, `Foreign segment ${name} must be untouched`);
        assert.equal(result.unlinkedPaths.includes(full), false);
      }
    });
  });

  describe('Vector 3: SocketPath Safety & Boundary Conditions', () => {
    it('unlinks valid socket file and records in unlinkedPaths', () => {
      fs.writeFileSync(mockSocketPath, 'fake-socket');
      const res = ejectResidentBridge({
        hostId: 'hostA',
        socketPath: mockSocketPath,
        shmDir: mockShmDir,
      });
      assert.equal(res.success, true);
      assert.equal(fs.existsSync(mockSocketPath), false);
      assert.ok(res.unlinkedPaths.includes(mockSocketPath));
    });

    it('safely handles non-existent socket without throwing', () => {
      const res = ejectResidentBridge({
        hostId: 'hostA',
        socketPath: path.join(tmpDir, 'does-not-exist.sock'),
        shmDir: mockShmDir,
      });
      assert.equal(res.success, true);
    });

    it('handles socketPath that is a directory without crashing (EISDIR handled by try/catch)', () => {
      const socketDir = path.join(tmpDir, 'dir-as-socket.sock');
      fs.mkdirSync(socketDir);

      // fs.unlinkSync on a directory throws EISDIR
      const res = ejectResidentBridge({
        hostId: 'hostA',
        socketPath: socketDir,
        shmDir: mockShmDir,
      });
      assert.equal(res.success, true);
      // Directory should still exist because unlinkSync failed safely
      assert.equal(fs.existsSync(socketDir), true);
    });

    it('CRITICAL CHALLENGE: strictly preserves workstation SHM segment when socketPath targets host_shared_ or custom preservePatterns', () => {
      const fakeSharedSegment = path.join(mockShmDir, 'j_agent_1000_host_shared_kv');
      fs.writeFileSync(fakeSharedSegment, 'precious-workstation-kv-data');

      const res = ejectResidentBridge({
        hostId: 'hostA',
        socketPath: fakeSharedSegment,
        shmDir: mockShmDir,
      });

      assert.equal(res.success, true);
      assert.equal(fs.existsSync(fakeSharedSegment), true, 'Workstation segment must NOT be unlinked via socketPath');
      assert.ok(res.preservedPaths.includes(fakeSharedSegment));
      assert.equal(res.unlinkedPaths.includes(fakeSharedSegment), false);

      const customShared = path.join(mockShmDir, 'host_1000_shared_cache');
      const customCollision = path.join(mockShmDir, 'j_agent_resident_hostA_shared_cache');
      fs.writeFileSync(customShared, 'custom-shared');
      fs.writeFileSync(customCollision, 'custom-collision');
      const customRes = ejectResidentBridge({
        hostId: 'hostA',
        socketPath: customShared,
        shmDir: mockShmDir,
        preservePatterns: ['host_1000_*', 'shared_cache'],
      });
      assert.equal(customRes.success, true);
      assert.equal(fs.existsSync(customShared), true);
      assert.equal(fs.existsSync(customCollision), true);
      assert.ok(customRes.preservedPaths.includes(customShared));
      assert.ok(customRes.preservedPaths.includes(customCollision));
    });
  });

  describe('Vector 4: Stress & Concurrency Invariance', () => {
    it('survives 50 rapid sequential and concurrent eject invocations on the same hostId', async () => {
      // Create segment
      const seg = path.join(mockShmDir, 'j_agent_resident_stress_kv');
      fs.writeFileSync(seg, 'data');

      // Run 50 rapid eject calls
      const promises = Array.from({ length: 50 }, (_, i) => {
        return new Promise<void>((resolve) => {
          const res = ejectResidentBridge({
            hostId: 'stress',
            shmDir: mockShmDir,
          });
          assert.equal(res.success, true);
          resolve();
        });
      });

      await Promise.all(promises);
      assert.equal(fs.existsSync(seg), false);
    });
  });
});
