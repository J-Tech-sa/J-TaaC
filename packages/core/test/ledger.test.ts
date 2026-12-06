/**
 * J-TaaC Dual Undo Ledgers & Compensation Engine Tests
 *
 * Verifies InMemoryUndoLedger and SqliteWalUndoLedger:
 * - Full lifecycle: recordUndo -> getUndoRecord -> markUndone
 * - Atomic Compare-And-Swap (CAS) transitions (ACTIVE -> UNDONE | EXPIRED | COMPENSATION_FAILED)
 * - Replay deduplication on (tenantId, toolId, idempotencyKey)
 * - Double-undo rejection (returns false on second undo attempt)
 * - Expiration pruning
 * - Compensation failure recording and structured dead-letter logging
 * - WAL mode verification in SQLite
 * - Strict cross-ledger behavioral and contract parity
 * - Browser bundler safety (0 node:* imports in root export)
 */

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

import {
  InMemoryUndoLedger,
  type UndoRecord,
  type ExecutionReceipt,
  TaacError,
} from '../src/index.ts';
import { SqliteWalUndoLedger } from '../src/node/index.ts';

function createSampleReceipt(overrides: Partial<ExecutionReceipt> = {}): ExecutionReceipt {
  return {
    tenantId: 'tenant-sa-01',
    callerId: 'agent-core-01',
    toolId: 'payment_refund',
    idempotencyKey: 'idemp-refund-999',
    inputHash: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    outputHash: 'a1b2c3d4e5f67890123456789abcdef0123456789abcdef0123456789abcdef0',
    data: { refundId: 'ref_123', amount: 500, currency: 'SAR', status: 'succeeded' },
    undoToken: 'undo-tok-001',
    executedAtUnixMs: 1731000000000,
    piiScrubbed: true,
    plane: 'plane-2',
    ...overrides,
  };
}

function createSampleRecord(overrides: Partial<UndoRecord> = {}): UndoRecord {
  const receipt = createSampleReceipt();
  return {
    undoToken: 'undo-tok-001',
    tenantId: 'tenant-sa-01',
    callerId: 'agent-core-01',
    toolId: 'payment_refund',
    executionId: 'exec-refund-001',
    idempotencyKey: 'idemp-refund-999',
    createdAtMs: 1731000000000,
    expiresAtMs: 1731000000000 + 86400000, // +24 hours
    status: 'ACTIVE',
    undoData: { originalBalance: 5000, debitAccount: 'SA123456789' },
    receiptData: receipt,
    ...overrides,
  };
}

describe('Dual Undo Ledgers & Compensation Engine', () => {
  describe('InMemoryUndoLedger (Browser-Safe Isomorphic Ledger)', () => {
    let ledger: InMemoryUndoLedger;

    beforeEach(() => {
      ledger = new InMemoryUndoLedger();
    });

    afterEach(async () => {
      await ledger.close();
    });

    it('manages full lifecycle: recordUndo -> getUndoRecord -> markUndone', async () => {
      const record = createSampleRecord({ undoToken: 'mem-tok-1' });
      await ledger.recordUndo(record);

      const retrieved = await ledger.getUndoRecord('mem-tok-1');
      assert.ok(retrieved);
      assert.equal(retrieved.undoToken, 'mem-tok-1');
      assert.equal(retrieved.tenantId, 'tenant-sa-01');
      assert.equal(retrieved.toolId, 'payment_refund');
      assert.equal(retrieved.status, 'ACTIVE');
      assert.deepEqual(retrieved.undoData, record.undoData);
      assert.deepEqual(retrieved.receiptData, record.receiptData);

      const undoneTime = Date.now();
      const casSuccess = await ledger.markUndone('mem-tok-1', undoneTime);
      assert.equal(casSuccess, true);

      const afterUndo = await ledger.getUndoRecord('mem-tok-1');
      assert.ok(afterUndo);
      assert.equal(afterUndo.status, 'UNDONE');
      assert.equal(afterUndo.undoneAtMs, undoneTime);
    });

    it('returns null for non-existent undo token in getUndoRecord', async () => {
      const result = await ledger.getUndoRecord('non-existent-token');
      assert.equal(result, null);
    });

    it('supports idempotency replay deduplication', async () => {
      const receipt = createSampleReceipt({ idempotencyKey: 'idemp-replay-mem' });
      const record = createSampleRecord({
        undoToken: 'tok-replay-mem',
        idempotencyKey: 'idemp-replay-mem',
        receiptData: receipt,
      });

      await ledger.recordUndo(record);

      const cached = await ledger.findByIdempotencyKey(
        'tenant-sa-01',
        'payment_refund',
        'idemp-replay-mem'
      );
      assert.ok(cached);
      assert.equal(cached.idempotencyKey, 'idemp-replay-mem');
      assert.equal((cached.data as any).refundId, 'ref_123');

      // Non-matching query returns null
      const nonExistent = await ledger.findByIdempotencyKey(
        'tenant-sa-01',
        'payment_refund',
        'other-key'
      );
      assert.equal(nonExistent, null);

      const otherTenant = await ledger.findByIdempotencyKey(
        'other-tenant',
        'payment_refund',
        'idemp-replay-mem'
      );
      assert.equal(otherTenant, null);
    });

    it('rejects duplicate idempotencyKey and duplicate undoToken with 409 ERR_IDEMPOTENCY_CONFLICT', async () => {
      const record1 = createSampleRecord({
        undoToken: 'tok-conflict-1',
        idempotencyKey: 'dup-key',
      });
      await ledger.recordUndo(record1);

      // Same idempotencyKey, different token
      const record2 = createSampleRecord({
        undoToken: 'tok-conflict-2',
        idempotencyKey: 'dup-key',
      });
      await assert.rejects(
        async () => ledger.recordUndo(record2),
        (err: any) => {
          assert.equal(err instanceof TaacError, true);
          assert.equal(err.code, 'ERR_IDEMPOTENCY_CONFLICT');
          assert.equal(err.statusCode, 409);
          return true;
        }
      );

      // Same token
      await assert.rejects(
        async () => ledger.recordUndo(record1),
        (err: any) => {
          assert.equal(err instanceof TaacError, true);
          assert.equal(err.code, 'ERR_IDEMPOTENCY_CONFLICT');
          assert.equal(err.statusCode, 409);
          return true;
        }
      );
    });

    it('allows multiple records without idempotencyKey', async () => {
      const record1 = createSampleRecord({ undoToken: 'no-idemp-1', idempotencyKey: undefined });
      const record2 = createSampleRecord({ undoToken: 'no-idemp-2', idempotencyKey: undefined });

      await ledger.recordUndo(record1);
      await ledger.recordUndo(record2);

      assert.equal(ledger.size(), 2);
    });

    it('enforces double-undo rejection (returns false on second attempt)', async () => {
      const record = createSampleRecord({ undoToken: 'double-undo-mem' });
      await ledger.recordUndo(record);

      const firstUndo = await ledger.markUndone('double-undo-mem', 1000);
      assert.equal(firstUndo, true);

      // Second attempt must fail closed
      const secondUndo = await ledger.markUndone('double-undo-mem', 2000);
      assert.equal(secondUndo, false);

      // Record remains with original undoneAtMs
      const after = await ledger.getUndoRecord('double-undo-mem');
      assert.ok(after);
      assert.equal(after.status, 'UNDONE');
      assert.equal(after.undoneAtMs, 1000);

      // Non-existent token returns false
      const nonExistent = await ledger.markUndone('ghost-token', 3000);
      assert.equal(nonExistent, false);
    });

    it('prunes and transitions expired records', async () => {
      const now = 1731000000000;
      const expiredRecord = createSampleRecord({
        undoToken: 'expired-tok',
        createdAtMs: now - 100000,
        expiresAtMs: now - 1000, // Expired in past
      });
      const activeRecord = createSampleRecord({
        undoToken: 'active-tok',
        createdAtMs: now,
        expiresAtMs: now + 50000, // Future
        idempotencyKey: 'active-idemp',
      });
      const immortalRecord = createSampleRecord({
        undoToken: 'immortal-tok',
        createdAtMs: now,
        expiresAtMs: undefined, // Never expires
        idempotencyKey: 'immortal-idemp',
      });

      await ledger.recordUndo(expiredRecord);
      await ledger.recordUndo(activeRecord);
      await ledger.recordUndo(immortalRecord);

      const count = await ledger.expireOldRecords(now);
      assert.equal(count, 1);

      const exp = await ledger.getUndoRecord('expired-tok');
      assert.ok(exp);
      assert.equal(exp.status, 'EXPIRED');

      const act = await ledger.getUndoRecord('active-tok');
      assert.ok(act);
      assert.equal(act.status, 'ACTIVE');

      const imm = await ledger.getUndoRecord('immortal-tok');
      assert.ok(imm);
      assert.equal(imm.status, 'ACTIVE');

      // Attempting to mark an expired record undone must return false
      const undoExpired = await ledger.markUndone('expired-tok', now);
      assert.equal(undoExpired, false);
    });

    it('records compensation failure', async () => {
      const record = createSampleRecord({ undoToken: 'comp-fail-mem' });
      await ledger.recordUndo(record);

      const failed = await ledger.markCompensationFailed(
        'comp-fail-mem',
        'Database connection timeout during rollback'
      );
      assert.equal(failed, true);

      const updated = await ledger.getUndoRecord('comp-fail-mem');
      assert.ok(updated);
      assert.equal(updated.status, 'COMPENSATION_FAILED');
      assert.equal(
        updated.compensationFailureReason,
        'Database connection timeout during rollback'
      );

      // Cannot undo a record in COMPENSATION_FAILED status
      const undoFailed = await ledger.markUndone('comp-fail-mem', Date.now());
      assert.equal(undoFailed, false);

      // Non-existent record returns false
      const ghostFail = await ledger.markCompensationFailed('ghost-token', 'reason');
      assert.equal(ghostFail, false);
    });

    it('clears state on close', async () => {
      await ledger.recordUndo(createSampleRecord({ undoToken: 'tok-close-1' }));
      assert.equal(ledger.size(), 1);
      await ledger.close();
      assert.equal(ledger.size(), 0);
    });

    it('supports markUndoPending -> finalizeUndone and retains idempotency lock until UNDONE', async () => {
      const record = createSampleRecord({
        undoToken: 'mem-pending-1',
        idempotencyKey: 'idem-pending-mem',
      });
      await ledger.recordUndo(record);

      assert.equal(await ledger.markUndoPending('mem-pending-1'), true);
      assert.equal(await ledger.markUndoPending('mem-pending-1'), false);

      const pendingRec = await ledger.getUndoRecord('mem-pending-1');
      assert.equal(pendingRec?.status, 'UNDO_PENDING');

      // Idempotency lock remains held while in UNDO_PENDING
      const cached = await ledger.findByIdempotencyKey(
        'tenant-sa-01',
        'payment_refund',
        'idem-pending-mem'
      );
      assert.ok(cached);
      await assert.rejects(
        () =>
          ledger.recordUndo(
            createSampleRecord({
              undoToken: 'mem-pending-dup',
              idempotencyKey: 'idem-pending-mem',
            })
          ),
        (err: any) => err instanceof TaacError && err.code === 'ERR_IDEMPOTENCY_CONFLICT'
      );

      assert.equal(await ledger.finalizeUndone('mem-pending-1', 9001), true);
      assert.equal(await ledger.finalizeUndone('mem-pending-1', 9002), false);
      assert.equal(
        await ledger.findByIdempotencyKey('tenant-sa-01', 'payment_refund', 'idem-pending-mem'),
        null
      );
    });
  });

  describe('SqliteWalUndoLedger (Node-Accelerated WAL Storage)', () => {
    let tmpDir: string;
    let dbPath: string;
    let ledger: SqliteWalUndoLedger;

    beforeEach(() => {
      // Isolate temporary test database strictly under os.tmpdir()/j-taac-*
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'j-taac-test-'));
      dbPath = path.join(tmpDir, 'undo-ledger.db');
      ledger = new SqliteWalUndoLedger({ dbPath });
    });

    afterEach(async () => {
      await ledger.close();
      if (fs.existsSync(tmpDir)) {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    });

    it('verifies SQLite WAL mode and pragmas', () => {
      const journalMode = ledger.getJournalMode();
      assert.equal(journalMode.toLowerCase(), 'wal');

      const syncRow = ledger.db.prepare('PRAGMA synchronous;').get() as { synchronous?: number };
      // 1 = NORMAL in SQLite
      assert.equal(syncRow.synchronous, 1);

      const busyRow = ledger.db.prepare('PRAGMA busy_timeout;').get() as { timeout?: number };
      assert.equal(busyRow.timeout, 5000);
    });

    it('supports constructor with string path or default :memory:', async () => {
      const memDb = new SqliteWalUndoLedger();
      assert.ok(memDb.db);
      await memDb.close();

      const strDb = new SqliteWalUndoLedger(path.join(tmpDir, 'string-init.db'));
      assert.equal(strDb.getJournalMode().toLowerCase(), 'wal');
      await strDb.close();
    });

    it('supports custom busyTimeoutMs configuration', async () => {
      const customDb = new SqliteWalUndoLedger({
        dbPath: path.join(tmpDir, 'custom-busy.db'),
        busyTimeoutMs: 8000,
      });
      const busyRow = customDb.db.prepare('PRAGMA busy_timeout;').get() as { timeout?: number };
      assert.equal(busyRow.timeout, 8000);
      await customDb.close();
    });

    it('manages full lifecycle: recordUndo -> getUndoRecord -> markUndone', async () => {
      const record = createSampleRecord({ undoToken: 'sqlite-tok-1' });
      await ledger.recordUndo(record);

      const retrieved = await ledger.getUndoRecord('sqlite-tok-1');
      assert.ok(retrieved);
      assert.equal(retrieved.undoToken, 'sqlite-tok-1');
      assert.equal(retrieved.tenantId, 'tenant-sa-01');
      assert.equal(retrieved.callerId, 'agent-core-01');
      assert.equal(retrieved.toolId, 'payment_refund');
      assert.equal(retrieved.executionId, 'exec-refund-001');
      assert.equal(retrieved.idempotencyKey, 'idemp-refund-999');
      assert.equal(retrieved.status, 'ACTIVE');
      assert.deepEqual(retrieved.undoData, record.undoData);
      assert.deepEqual(retrieved.receiptData, record.receiptData);

      const undoneTime = Date.now();
      const casSuccess = await ledger.markUndone('sqlite-tok-1', undoneTime);
      assert.equal(casSuccess, true);

      const afterUndo = await ledger.getUndoRecord('sqlite-tok-1');
      assert.ok(afterUndo);
      assert.equal(afterUndo.status, 'UNDONE');
      assert.equal(afterUndo.undoneAtMs, undoneTime);
    });

    it('returns null for non-existent token in getUndoRecord', async () => {
      const result = await ledger.getUndoRecord('ghost-sql-token');
      assert.equal(result, null);
    });

    it('executes atomic CAS under concurrent race conditions', async () => {
      const record = createSampleRecord({ undoToken: 'atomic-cas-race' });
      await ledger.recordUndo(record);

      // Launch 10 simultaneous CAS attempts
      const now = Date.now();
      const results = await Promise.all([
        ledger.markUndone('atomic-cas-race', now),
        ledger.markUndone('atomic-cas-race', now + 1),
        ledger.markUndone('atomic-cas-race', now + 2),
        ledger.markUndone('atomic-cas-race', now + 3),
        ledger.markUndone('atomic-cas-race', now + 4),
        ledger.markUndone('atomic-cas-race', now + 5),
        ledger.markUndone('atomic-cas-race', now + 6),
        ledger.markUndone('atomic-cas-race', now + 7),
        ledger.markUndone('atomic-cas-race', now + 8),
        ledger.markUndone('atomic-cas-race', now + 9),
      ]);

      // Exactly ONE caller must succeed (true), exactly N-1 must fail (false)
      const successCount = results.filter((r) => r === true).length;
      const failCount = results.filter((r) => r === false).length;
      assert.equal(successCount, 1);
      assert.equal(failCount, 9);
    });

    it('supports idempotency replay deduplication', async () => {
      const receipt = createSampleReceipt({ idempotencyKey: 'idemp-replay-sqlite' });
      const record = createSampleRecord({
        undoToken: 'tok-replay-sqlite',
        idempotencyKey: 'idemp-replay-sqlite',
        receiptData: receipt,
      });

      await ledger.recordUndo(record);

      const cached = await ledger.findByIdempotencyKey(
        'tenant-sa-01',
        'payment_refund',
        'idemp-replay-sqlite'
      );
      assert.ok(cached);
      assert.equal(cached.idempotencyKey, 'idemp-replay-sqlite');
      assert.equal((cached.data as any).refundId, 'ref_123');

      // Non-matching query returns null
      const nonExistent = await ledger.findByIdempotencyKey(
        'tenant-sa-01',
        'payment_refund',
        'wrong-idemp'
      );
      assert.equal(nonExistent, null);
    });

    it('rejects duplicate idempotencyKey and duplicate undoToken with 409 ERR_IDEMPOTENCY_CONFLICT', async () => {
      const record1 = createSampleRecord({
        undoToken: 'sql-dup-1',
        idempotencyKey: 'dup-sql-key',
      });
      await ledger.recordUndo(record1);

      // Same idempotencyKey, different token
      const record2 = createSampleRecord({
        undoToken: 'sql-dup-2',
        idempotencyKey: 'dup-sql-key',
      });
      await assert.rejects(
        async () => ledger.recordUndo(record2),
        (err: any) => {
          assert.equal(err instanceof TaacError, true);
          assert.equal(err.code, 'ERR_IDEMPOTENCY_CONFLICT');
          assert.equal(err.statusCode, 409);
          return true;
        }
      );

      // Same token
      await assert.rejects(
        async () => ledger.recordUndo(record1),
        (err: any) => {
          assert.equal(err instanceof TaacError, true);
          assert.equal(err.code, 'ERR_IDEMPOTENCY_CONFLICT');
          assert.equal(err.statusCode, 409);
          return true;
        }
      );
    });

    it('enforces double-undo rejection (returns false on second attempt)', async () => {
      const record = createSampleRecord({ undoToken: 'sql-double-undo' });
      await ledger.recordUndo(record);

      const first = await ledger.markUndone('sql-double-undo', 5000);
      assert.equal(first, true);

      const second = await ledger.markUndone('sql-double-undo', 6000);
      assert.equal(second, false);

      const after = await ledger.getUndoRecord('sql-double-undo');
      assert.ok(after);
      assert.equal(after.status, 'UNDONE');
      assert.equal(after.undoneAtMs, 5000);

      // Non-existent token returns false
      const nonExistent = await ledger.markUndone('ghost-sql-token', 7000);
      assert.equal(nonExistent, false);
    });

    it('prunes and transitions expired records', async () => {
      const now = 1731000000000;
      const expiredRecord = createSampleRecord({
        undoToken: 'sql-exp-tok',
        createdAtMs: now - 50000,
        expiresAtMs: now - 500,
      });
      const activeRecord = createSampleRecord({
        undoToken: 'sql-act-tok',
        createdAtMs: now,
        expiresAtMs: now + 50000,
        idempotencyKey: 'sql-active-idemp',
      });

      await ledger.recordUndo(expiredRecord);
      await ledger.recordUndo(activeRecord);

      const count = await ledger.expireOldRecords(now);
      assert.equal(count, 1);

      const exp = await ledger.getUndoRecord('sql-exp-tok');
      assert.ok(exp);
      assert.equal(exp.status, 'EXPIRED');

      const act = await ledger.getUndoRecord('sql-act-tok');
      assert.ok(act);
      assert.equal(act.status, 'ACTIVE');

      const undoExpired = await ledger.markUndone('sql-exp-tok', now);
      assert.equal(undoExpired, false);
    });

    it('records compensation failure', async () => {
      const record = createSampleRecord({ undoToken: 'sql-comp-fail' });
      await ledger.recordUndo(record);

      const ok = await ledger.markCompensationFailed('sql-comp-fail', 'Payment gateway 502 Bad Gateway');
      assert.equal(ok, true);

      const updated = await ledger.getUndoRecord('sql-comp-fail');
      assert.ok(updated);
      assert.equal(updated.status, 'COMPENSATION_FAILED');
      assert.equal(updated.compensationFailureReason, 'Payment gateway 502 Bad Gateway');

      const undoFailed = await ledger.markUndone('sql-comp-fail', Date.now());
      assert.equal(undoFailed, false);

      // Non-existent record returns false
      const ghostFail = await ledger.markCompensationFailed('ghost-token', 'reason');
      assert.equal(ghostFail, false);
    });

    it('supports markUndoPending -> finalizeUndone and retains partial unique index lock during UNDO_PENDING', async () => {
      const record = createSampleRecord({
        undoToken: 'sql-pending-1',
        idempotencyKey: 'idem-pending-sql',
      });
      await ledger.recordUndo(record);

      assert.equal(await ledger.markUndoPending('sql-pending-1'), true);
      assert.equal(await ledger.markUndoPending('sql-pending-1'), false);

      const pendingRec = await ledger.getUndoRecord('sql-pending-1');
      assert.equal(pendingRec?.status, 'UNDO_PENDING');

      const cached = await ledger.findByIdempotencyKey(
        'tenant-sa-01',
        'payment_refund',
        'idem-pending-sql'
      );
      assert.ok(cached);

      await assert.rejects(
        () =>
          ledger.recordUndo(
            createSampleRecord({
              undoToken: 'sql-pending-dup',
              idempotencyKey: 'idem-pending-sql',
            })
          ),
        (err: any) => err instanceof TaacError && err.code === 'ERR_IDEMPOTENCY_CONFLICT'
      );

      assert.equal(await ledger.finalizeUndone('sql-pending-1', 9500), true);
      assert.equal(await ledger.finalizeUndone('sql-pending-1', 9501), false);
      assert.equal(
        await ledger.findByIdempotencyKey('tenant-sa-01', 'payment_refund', 'idem-pending-sql'),
        null
      );
    });
  });

  describe('Cross-Ledger Behavioral Parity', () => {
    let memLedger: InMemoryUndoLedger;
    let sqliteLedger: SqliteWalUndoLedger;
    let tmpDir: string;

    beforeEach(() => {
      memLedger = new InMemoryUndoLedger();
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'j-taac-parity-'));
      sqliteLedger = new SqliteWalUndoLedger({ dbPath: path.join(tmpDir, 'parity.db') });
    });

    afterEach(async () => {
      await memLedger.close();
      await sqliteLedger.close();
      if (fs.existsSync(tmpDir)) {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    });

    it('produces identical query, CAS, replay, and expiration results on identical workloads', async () => {
      const recordA = createSampleRecord({
        undoToken: 'parity-tok-A',
        idempotencyKey: 'parity-idemp-A',
        createdAtMs: 1000,
        expiresAtMs: 2000,
      });

      const recordB = createSampleRecord({
        undoToken: 'parity-tok-B',
        idempotencyKey: 'parity-idemp-B',
        createdAtMs: 1000,
        expiresAtMs: 5000,
      });

      // 1. Record on both
      await memLedger.recordUndo(recordA);
      await sqliteLedger.recordUndo(recordA);

      await memLedger.recordUndo(recordB);
      await sqliteLedger.recordUndo(recordB);

      // 2. Query record on both
      const memA = await memLedger.getUndoRecord('parity-tok-A');
      const sqlA = await sqliteLedger.getUndoRecord('parity-tok-A');
      assert.deepEqual(memA, sqlA);

      // 3. Idempotency replay on both
      const memReplay = await memLedger.findByIdempotencyKey(
        'tenant-sa-01',
        'payment_refund',
        'parity-idemp-A'
      );
      const sqlReplay = await sqliteLedger.findByIdempotencyKey(
        'tenant-sa-01',
        'payment_refund',
        'parity-idemp-A'
      );
      assert.deepEqual(memReplay, sqlReplay);

      // 4. Mark undone CAS on A
      const memCas1 = await memLedger.markUndone('parity-tok-A', 1500);
      const sqlCas1 = await sqliteLedger.markUndone('parity-tok-A', 1500);
      assert.equal(memCas1, true);
      assert.equal(sqlCas1, true);

      // 5. Double-undo rejection on A
      const memCas2 = await memLedger.markUndone('parity-tok-A', 1600);
      const sqlCas2 = await sqliteLedger.markUndone('parity-tok-A', 1600);
      assert.equal(memCas2, false);
      assert.equal(sqlCas2, false);

      const memAAfter = await memLedger.getUndoRecord('parity-tok-A');
      const sqlAAfter = await sqliteLedger.getUndoRecord('parity-tok-A');
      assert.deepEqual(memAAfter, sqlAAfter);

      // 6. Duplicate idempotency conflict rejection on both
      const dupRecord = createSampleRecord({
        undoToken: 'parity-tok-new',
        idempotencyKey: 'parity-idemp-B',
      });
      await assert.rejects(async () => memLedger.recordUndo(dupRecord));
      await assert.rejects(async () => sqliteLedger.recordUndo(dupRecord));

      // 7. Expiration on both at time 3000 (recordA already undone, recordB expires at 5000 -> 0 expired)
      const memExpCount1 = await memLedger.expireOldRecords(3000);
      const sqlExpCount1 = await sqliteLedger.expireOldRecords(3000);
      assert.equal(memExpCount1, 0);
      assert.equal(sqlExpCount1, 0);

      // Expiration at time 6000 (recordB active with expiresAtMs 5000 -> 1 expired)
      const memExpCount2 = await memLedger.expireOldRecords(6000);
      const sqlExpCount2 = await sqliteLedger.expireOldRecords(6000);
      assert.equal(memExpCount2, 1);
      assert.equal(sqlExpCount2, 1);

      const memBAfter = await memLedger.getUndoRecord('parity-tok-B');
      const sqlBAfter = await sqliteLedger.getUndoRecord('parity-tok-B');
      assert.deepEqual(memBAfter, sqlBAfter);
      assert.equal(memBAfter?.status, 'EXPIRED');

      // 8. Compensation failure parity
      const recordC = createSampleRecord({
        undoToken: 'parity-tok-C',
        idempotencyKey: 'parity-idemp-C',
      });
      await memLedger.recordUndo(recordC);
      await sqliteLedger.recordUndo(recordC);

      const memComp = await memLedger.markCompensationFailed('parity-tok-C', 'Simulated failure');
      const sqlComp = await sqliteLedger.markCompensationFailed('parity-tok-C', 'Simulated failure');
      assert.equal(memComp, true);
      assert.equal(sqlComp, true);

      const memCAfter = await memLedger.getUndoRecord('parity-tok-C');
      const sqlCAfter = await sqliteLedger.getUndoRecord('parity-tok-C');
      assert.deepEqual(memCAfter, sqlCAfter);
      assert.equal(memCAfter?.status, 'COMPENSATION_FAILED');

      // 9. UNDO_PENDING + markCompensationFailed idempotency retention parity
      const recordD = createSampleRecord({
        undoToken: 'parity-tok-D',
        idempotencyKey: 'parity-idemp-D',
      });
      await memLedger.recordUndo(recordD);
      await sqliteLedger.recordUndo(recordD);

      assert.equal(await memLedger.markUndoPending('parity-tok-D'), true);
      assert.equal(await sqliteLedger.markUndoPending('parity-tok-D'), true);

      assert.deepEqual(
        await memLedger.findByIdempotencyKey('tenant-sa-01', 'payment_refund', 'parity-idemp-D'),
        await sqliteLedger.findByIdempotencyKey('tenant-sa-01', 'payment_refund', 'parity-idemp-D')
      );

      assert.equal(await memLedger.finalizeUndone('parity-tok-D', 7000), true);
      assert.equal(await sqliteLedger.finalizeUndone('parity-tok-D', 7000), true);

      assert.deepEqual(
        await memLedger.getUndoRecord('parity-tok-D'),
        await sqliteLedger.getUndoRecord('parity-tok-D')
      );

      // Transitioning UNDONE -> COMPENSATION_FAILED restores idempotency lock identically
      assert.equal(await memLedger.markCompensationFailed('parity-tok-D', 'Late failure'), true);
      assert.equal(await sqliteLedger.markCompensationFailed('parity-tok-D', 'Late failure'), true);

      assert.deepEqual(
        await memLedger.findByIdempotencyKey('tenant-sa-01', 'payment_refund', 'parity-idemp-D'),
        await sqliteLedger.findByIdempotencyKey('tenant-sa-01', 'payment_refund', 'parity-idemp-D')
      );
      assert.ok(
        await memLedger.findByIdempotencyKey('tenant-sa-01', 'payment_refund', 'parity-idemp-D')
      );
    });
  });

  describe('Isomorphic Root Export Behavioral Parity (InMemoryUndoLedger without Node-only exports)', () => {
    it('exports InMemoryUndoLedger without SqliteWalUndoLedger/NodeCryptoProvider and completes full lifecycle', async () => {
      const coreRoot = (await import('../src/index.ts')) as Record<string, unknown>;
      assert.equal(typeof coreRoot.InMemoryUndoLedger, 'function');
      assert.equal('SqliteWalUndoLedger' in coreRoot, false);
      assert.equal('NodeCryptoProvider' in coreRoot, false);

      const ledger = new InMemoryUndoLedger();
      const now = 1_731_000_000_000;
      const rec = createSampleRecord({
        undoToken: 'iso-tok-1',
        idempotencyKey: 'iso-idemp-1',
        createdAtMs: now,
        expiresAtMs: now + 60_000,
      });
      await ledger.recordUndo(rec);
      const found = await ledger.findByIdempotencyKey('tenant-sa-01', 'payment_refund', 'iso-idemp-1');
      assert.equal(found?.data.refundId, 'ref_123');
      assert.equal(await ledger.markUndone('iso-tok-1', now + 100), true);
      const purged = await ledger.purgeExpired(now + 120_000);
      assert.equal(purged, 1);
    });
  });
});
