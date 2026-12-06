/**
 * J-TaaC 0-Residue Clean Eject & Workstation SHM Safety Invariant Test Suite
 *
 * Verifies:
 * - hostId alphanumeric validation and path traversal injection rejection
 * - Instance UDS socket clean unlinking
 * - Instance-scoped SHM segment unlinking (/dev/shm/j_agent_resident_${hostId}_*)
 * - PARAMOUNT WORKSTATION SHM SAFETY: Strictly preserves workstation segments matching `preservePatterns`
 * - Safe handling of nonexistent or empty shm directories
 * - Idempotent re-eject execution
 */

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TaacError } from '@j-tech-sa/taac';
import { DEFAULT_PRESERVE_PATTERNS, ejectResidentBridge } from '../src/eject.ts';

describe('0-Residue Clean Eject & Workstation SHM Safety (eject.ts)', () => {
  let tmpDir: string;
  let mockShmDir: string;
  let mockSocketPath: string;

  beforeEach(() => {
    // Strictly isolate all tests inside os.tmpdir()/j-taac-eject-*
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'j-taac-eject-'));
    mockShmDir = path.join(tmpDir, 'mock_shm');
    mockSocketPath = path.join(tmpDir, 'resident.sock');
    fs.mkdirSync(mockShmDir, { recursive: true });
  });

  afterEach(() => {
    try {
      if (fs.existsSync(tmpDir)) {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    } catch {}
  });

  describe('Host ID Security & Input Validation', () => {
    it('rejects missing or non-object options parameter', () => {
      assert.throws(
        () => ejectResidentBridge(null as any),
        (err: unknown) => {
          assert.ok(err instanceof TaacError);
          assert.equal(err.code, 'ERR_INVALID_HOST_ID');
          assert.equal(err.statusCode, 400);
          return true;
        }
      );

      assert.throws(
        () => ejectResidentBridge(undefined as any),
        (err: unknown) => {
          assert.ok(err instanceof TaacError);
          assert.equal(err.code, 'ERR_INVALID_HOST_ID');
          return true;
        }
      );
    });

    it('rejects invalid or dangerous hostId values (path traversal, wildcards, separators)', () => {
      const dangerousHostIds = [
        '',
        '   ',
        '../host',
        '../../etc',
        '/root/escape',
        'host/sub',
        '*',
        'host*',
        'host?id',
        'host id',
        'host$id',
        'host;rm',
      ];

      for (const badHostId of dangerousHostIds) {
        assert.throws(
          () => ejectResidentBridge({ hostId: badHostId, shmDir: mockShmDir }),
          (err: unknown) => {
            assert.ok(err instanceof TaacError);
            assert.equal(err.code, 'ERR_INVALID_HOST_ID');
            assert.equal(err.statusCode, 400);
            return true;
          },
          `Expected hostId "${badHostId}" to be rejected`
        );
      }
    });

    it('accepts valid alphanumeric, hyphen, and underscore hostIds', () => {
      const validHostIds = ['host123', 'host-alpha_01', 'NODE_ZATCA-42'];
      for (const goodHostId of validHostIds) {
        const result = ejectResidentBridge({ hostId: goodHostId, shmDir: mockShmDir });
        assert.equal(result.success, true);
      }
    });
  });

  describe('Socket File Clean Unlinking', () => {
    it('unlinks instance socket file if it exists and records in unlinkedPaths', () => {
      fs.writeFileSync(mockSocketPath, 'fake-socket-data');
      assert.equal(fs.existsSync(mockSocketPath), true);

      const result = ejectResidentBridge({
        hostId: 'hostA',
        socketPath: mockSocketPath,
        shmDir: mockShmDir,
      });

      assert.equal(result.success, true);
      assert.equal(fs.existsSync(mockSocketPath), false, 'Socket must be unlinked');
      assert.ok(result.unlinkedPaths.includes(mockSocketPath));
    });

    it('handles non-existent socket gracefully without throwing', () => {
      const nonExistentSocket = path.join(tmpDir, 'does-not-exist.sock');
      const result = ejectResidentBridge({
        hostId: 'hostA',
        socketPath: nonExistentSocket,
        shmDir: mockShmDir,
      });

      assert.equal(result.success, true);
      assert.equal(result.unlinkedPaths.includes(nonExistentSocket), false);
    });
  });

  describe('Instance-Scoped SHM Segment Clean Eject', () => {
    it('unlinks ONLY segments belonging to targeted hostId prefix', () => {
      const hostAFile1 = path.join(mockShmDir, 'j_agent_resident_hostA_kv');
      const hostAFile2 = path.join(mockShmDir, 'j_agent_resident_hostA_shm_01');
      const hostBFile1 = path.join(mockShmDir, 'j_agent_resident_hostB_kv');
      const unrelatedFile = path.join(mockShmDir, 'other_random_file.tmp');

      fs.writeFileSync(hostAFile1, 'data');
      fs.writeFileSync(hostAFile2, 'data');
      fs.writeFileSync(hostBFile1, 'data');
      fs.writeFileSync(unrelatedFile, 'data');

      const result = ejectResidentBridge({
        hostId: 'hostA',
        shmDir: mockShmDir,
      });

      assert.equal(result.success, true);
      // hostA files unlinked
      assert.equal(fs.existsSync(hostAFile1), false);
      assert.equal(fs.existsSync(hostAFile2), false);
      assert.ok(result.unlinkedPaths.includes(hostAFile1));
      assert.ok(result.unlinkedPaths.includes(hostAFile2));

      // hostB and unrelated files strictly preserved
      assert.equal(fs.existsSync(hostBFile1), true);
      assert.equal(fs.existsSync(unrelatedFile), true);
    });
  });

  describe('Paramount Workstation SHM Safety Invariant', () => {
    it('strictly preserves workstation-global segments matching DEFAULT_PRESERVE_PATTERNS', () => {
      assert.deepEqual(DEFAULT_PRESERVE_PATTERNS, ['host_shared_', 'workstation_global_']);

      const sharedFile1 = path.join(mockShmDir, 'j_agent_1000_host_shared_kv');
      const globalFile1 = path.join(mockShmDir, 'j_agent_1000_workstation_global_gov');
      const hostAShared = path.join(mockShmDir, 'j_agent_resident_hostA_host_shared_kv');
      const hostAGlobal = path.join(mockShmDir, 'j_agent_resident_hostA_workstation_global_gov');
      const normalHostA = path.join(mockShmDir, 'j_agent_resident_hostA_normal');

      fs.writeFileSync(sharedFile1, 'workstation-kv');
      fs.writeFileSync(globalFile1, 'workstation-gov');
      fs.writeFileSync(hostAShared, 'instance-shared');
      fs.writeFileSync(hostAGlobal, 'instance-global');
      fs.writeFileSync(normalHostA, 'instance-normal');

      const result = ejectResidentBridge({
        hostId: 'hostA',
        shmDir: mockShmDir,
      });

      assert.equal(result.success, true);

      // Normal instance segment unlinked
      assert.equal(fs.existsSync(normalHostA), false);
      assert.ok(result.unlinkedPaths.includes(normalHostA));

      // Workstation segments must be intact on disk
      assert.equal(fs.existsSync(sharedFile1), true, 'host_shared_ must NEVER be deleted');
      assert.equal(fs.existsSync(globalFile1), true, 'workstation_global_ must NEVER be deleted');
      assert.equal(fs.existsSync(hostAShared), true, 'host_shared_ must NEVER be deleted');
      assert.equal(fs.existsSync(hostAGlobal), true, 'workstation_global_ must NEVER be deleted');

      // Preserved paths must be reported
      assert.ok(result.preservedPaths.includes(sharedFile1));
      assert.ok(result.preservedPaths.includes(globalFile1));
      assert.ok(result.preservedPaths.includes(hostAShared));
      assert.ok(result.preservedPaths.includes(hostAGlobal));
      assert.equal(result.unlinkedPaths.includes(sharedFile1), false);
      assert.equal(result.unlinkedPaths.includes(globalFile1), false);
    });

    it('supports custom preservePatterns (substring, glob wildcards, instance collisions, socketPath, and empty opt-out)', () => {
      const hostCache = path.join(mockShmDir, 'host_1000_shared_cache');
      const hostGov = path.join(mockShmDir, 'host_1000_shared_gov');
      const instanceShared = path.join(mockShmDir, 'j_agent_resident_hostA_shared_cache');
      const instanceDisposable = path.join(mockShmDir, 'j_agent_resident_hostA_ephemeral');
      const protectedSock = path.join(tmpDir, 'host_1000_control.sock');

      fs.writeFileSync(hostCache, 'shared-cache');
      fs.writeFileSync(hostGov, 'shared-gov');
      fs.writeFileSync(instanceShared, 'collision-shared');
      fs.writeFileSync(instanceDisposable, 'ephemeral');
      fs.writeFileSync(protectedSock, 'protected-sock');

      const res = ejectResidentBridge({
        hostId: 'hostA',
        socketPath: protectedSock,
        shmDir: mockShmDir,
        preservePatterns: ['host_1000_*', 'shared_cache'],
      });

      assert.equal(res.success, true);
      assert.equal(fs.existsSync(instanceDisposable), false);
      assert.ok(res.unlinkedPaths.includes(instanceDisposable));

      assert.equal(fs.existsSync(hostCache), true);
      assert.equal(fs.existsSync(hostGov), true);
      assert.equal(fs.existsSync(instanceShared), true);
      assert.equal(fs.existsSync(protectedSock), true);
      assert.ok(res.preservedPaths.includes(hostCache));
      assert.ok(res.preservedPaths.includes(hostGov));
      assert.ok(res.preservedPaths.includes(instanceShared));
      assert.ok(res.preservedPaths.includes(protectedSock));

      // Explicit empty preservePatterns opts out of default preservation for instance-prefixed segments
      const hostDefaultSeg = path.join(mockShmDir, 'j_agent_resident_hostA_host_shared_tmp');
      fs.writeFileSync(hostDefaultSeg, 'opt-out');
      const resOptOut = ejectResidentBridge({
        hostId: 'hostA',
        shmDir: mockShmDir,
        preservePatterns: [],
      });
      assert.equal(resOptOut.success, true);
      assert.equal(fs.existsSync(hostDefaultSeg), false);
      assert.ok(resOptOut.unlinkedPaths.includes(hostDefaultSeg));
    });
  });

  describe('Edge Cases & Idempotence', () => {
    it('handles non-existent shm directory gracefully', () => {
      const nonExistentDir = path.join(tmpDir, 'does_not_exist_shm');
      const result = ejectResidentBridge({
        hostId: 'hostA',
        shmDir: nonExistentDir,
      });

      assert.equal(result.success, true);
      assert.equal(result.unlinkedPaths.length, 0);
      assert.equal(result.preservedPaths.length, 0);
    });

    it('running clean eject twice is idempotent', () => {
      const seg = path.join(mockShmDir, 'j_agent_resident_hostA_kv');
      fs.writeFileSync(seg, 'data');

      const res1 = ejectResidentBridge({ hostId: 'hostA', shmDir: mockShmDir });
      assert.equal(res1.unlinkedPaths.length, 1);

      const res2 = ejectResidentBridge({ hostId: 'hostA', shmDir: mockShmDir });
      assert.equal(res2.success, true);
      assert.equal(res2.unlinkedPaths.length, 0);
    });
  });
});
