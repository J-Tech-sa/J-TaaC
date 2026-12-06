/**
 * Phase 13 Track II Wave 3 Stage 3.1 — Ledger Hardening Tests
 *
 * Verifies:
 * - JTAC-12: Empty/whitespace idempotencyKey coercion, corrupt JSON ERR_LEDGER_CORRUPT (500),
 *            and POSIX 0o600 permissions on SQLite DB / -wal / -shm.
 * - JTAC-13: UNDO_PENDING state machine, atomic CAS contention, idempotency lock preservation,
 *            markCompensationFailed parity & UNIQUE-safe transition from UNDONE,
 *            and automatic legacy SQLite schema migration.
 * - JTAC-46: WAL checkpoint (TRUNCATE) on close(), lock-safe close under concurrent reader,
 *            and lazy-loading of node:sqlite with 0 ExperimentalWarning lines on import.
 */

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  InMemoryUndoLedger,
  TaacError,
  type ExecutionReceipt,
  type UndoRecord,
} from '../src/index.ts';
import { SqliteWalUndoLedger } from '../src/node/index.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const CORE_DIR = path.resolve(__dirname, '..');

function makeReceipt(overrides: Partial<ExecutionReceipt> = {}): ExecutionReceipt {
  return {
    tenantId: 'tenant-p31',
    callerId: 'caller-p31',
    toolId: 'ledger.testTool',
    idempotencyKey: 'idem-p31-default',
    inputHash: 'in-hash-001',
    outputHash: 'out-hash-001',
    data: { ok: true, seq: 1 },
    undoToken: 'undo-p31-default',
    executedAtUnixMs: 1_735_000_000_000,
    piiScrubbed: true,
    plane: 'plane-2',
    ...overrides,
  };
}

function makeRecord(overrides: Partial<UndoRecord> = {}): UndoRecord {
  const undoToken = overrides.undoToken ?? 'undo-p31-default';
  const idempotencyKey =
    'idempotencyKey' in overrides ? overrides.idempotencyKey : 'idem-p31-default';
  return {
    undoToken,
    tenantId: 'tenant-p31',
    callerId: 'caller-p31',
    toolId: 'ledger.testTool',
    executionId: `exec-${undoToken}`,
    idempotencyKey,
    createdAtMs: 1_735_000_000_000,
    expiresAtMs: 1_735_086_400_000,
    status: 'ACTIVE',
    undoData: { revert: undoToken },
    receiptData: makeReceipt({
      undoToken,
      ...(idempotencyKey !== undefined ? { idempotencyKey } : {}),
    }),
    ...overrides,
  };
}

describe('Phase 3.1 Ledger Hardening (JTAC-12, JTAC-13, JTAC-46)', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'j-taac-p31-'));
  });

  afterEach(() => {
    if (fs.existsSync(tmpDir)) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  describe('JTAC-12: Empty Idempotency Keys, Corrupt JSON & 0o600 Permissions', () => {
    it('coerces empty and whitespace-only idempotencyKey on insert and returns null on lookup across both ledgers', async () => {
      const memLedger = new InMemoryUndoLedger();
      const sqliteLedger = new SqliteWalUndoLedger({
        dbPath: path.join(tmpDir, 'empty-idem.db'),
      });

      try {
        for (const [label, ledger] of [
          ['memory', memLedger] as const,
          ['sqlite', sqliteLedger] as const,
        ]) {
          await ledger.recordUndo(
            makeRecord({ undoToken: `${label}-empty-1`, idempotencyKey: '' })
          );
          await ledger.recordUndo(
            makeRecord({ undoToken: `${label}-empty-2`, idempotencyKey: '' })
          );
          await ledger.recordUndo(
            makeRecord({ undoToken: `${label}-ws-1`, idempotencyKey: '   \t\n ' })
          );
          await ledger.recordUndo(
            makeRecord({ undoToken: `${label}-ws-2`, idempotencyKey: '  ' })
          );

          const recEmpty = await ledger.getUndoRecord(`${label}-empty-1`);
          const recWs = await ledger.getUndoRecord(`${label}-ws-1`);
          assert.ok(recEmpty);
          assert.ok(recWs);
          assert.equal(recEmpty.idempotencyKey, undefined);
          assert.equal(recWs.idempotencyKey, undefined);
          assert.equal('idempotencyKey' in recEmpty, false);
          assert.equal('idempotencyKey' in recWs, false);

          assert.equal(
            await ledger.findByIdempotencyKey('tenant-p31', 'ledger.testTool', ''),
            null
          );
          assert.equal(
            await ledger.findByIdempotencyKey('tenant-p31', 'ledger.testTool', '   \t '),
            null
          );
        }

        const rawRows = sqliteLedger.db
          .prepare('SELECT idempotency_key FROM undo_records')
          .all() as Array<{ idempotency_key: string | null }>;
        assert.equal(rawRows.length, 4);
        assert.ok(rawRows.every((r) => r.idempotency_key === null));
      } finally {
        await memLedger.close();
        await sqliteLedger.close();
      }
    });

    it('throws 500 ERR_LEDGER_CORRUPT with { undoToken } on corrupt receipt_json or undo_data', async () => {
      const sqliteLedger = new SqliteWalUndoLedger({
        dbPath: path.join(tmpDir, 'corrupt.db'),
      });

      try {
        await sqliteLedger.recordUndo(
          makeRecord({ undoToken: 'tok-bad-receipt', idempotencyKey: 'idem-bad-receipt' })
        );
        await sqliteLedger.recordUndo(
          makeRecord({ undoToken: 'tok-empty-receipt', idempotencyKey: 'idem-empty-receipt' })
        );
        await sqliteLedger.recordUndo(
          makeRecord({ undoToken: 'tok-bad-undo', idempotencyKey: 'idem-bad-undo' })
        );

        sqliteLedger.db
          .prepare('UPDATE undo_records SET receipt_data = ? WHERE undo_token = ?')
          .run('{not-json', 'tok-bad-receipt');
        sqliteLedger.db
          .prepare('UPDATE undo_records SET receipt_data = ? WHERE undo_token = ?')
          .run('', 'tok-empty-receipt');
        sqliteLedger.db
          .prepare('UPDATE undo_records SET undo_data = ? WHERE undo_token = ?')
          .run('{broken-undo', 'tok-bad-undo');

        await assert.rejects(
          () => sqliteLedger.getUndoRecord('tok-bad-receipt'),
          (err: unknown) =>
            err instanceof TaacError &&
            err.code === 'ERR_LEDGER_CORRUPT' &&
            err.statusCode === 500 &&
            (err.details as { undoToken?: string } | undefined)?.undoToken === 'tok-bad-receipt'
        );

        await assert.rejects(
          () =>
            sqliteLedger.findByIdempotencyKey(
              'tenant-p31',
              'ledger.testTool',
              'idem-bad-receipt'
            ),
          (err: unknown) =>
            err instanceof TaacError &&
            err.code === 'ERR_LEDGER_CORRUPT' &&
            err.statusCode === 500 &&
            (err.details as { undoToken?: string } | undefined)?.undoToken === 'tok-bad-receipt'
        );

        await assert.rejects(
          () =>
            sqliteLedger.findByIdempotencyKey(
              'tenant-p31',
              'ledger.testTool',
              'idem-empty-receipt'
            ),
          (err: unknown) =>
            err instanceof TaacError &&
            err.code === 'ERR_LEDGER_CORRUPT' &&
            err.statusCode === 500 &&
            (err.details as { undoToken?: string } | undefined)?.undoToken === 'tok-empty-receipt'
        );

        await assert.rejects(
          () => sqliteLedger.getUndoRecord('tok-bad-undo'),
          (err: unknown) =>
            err instanceof TaacError &&
            err.code === 'ERR_LEDGER_CORRUPT' &&
            err.statusCode === 500 &&
            (err.details as { undoToken?: string } | undefined)?.undoToken === 'tok-bad-undo'
        );
      } finally {
        await sqliteLedger.close();
      }
    });

    it('enforces 0o600 POSIX permissions on file-backed DB, -wal, and -shm while skipping in-memory modes', async (t) => {
      if (process.platform === 'win32') {
        t.skip('POSIX chmod 0o600 test is skipped on Windows');
        return;
      }

      const dbPath = path.join(tmpDir, 'secure-perms.db');
      const ledger = new SqliteWalUndoLedger({ dbPath });
      try {
        assert.equal(fs.statSync(dbPath).mode & 0o777, 0o600);

        await ledger.recordUndo(makeRecord({ undoToken: 'perm-tok-1', idempotencyKey: 'perm-1' }));

        for (const candidate of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`]) {
          if (fs.existsSync(candidate)) {
            assert.equal(
              fs.statSync(candidate).mode & 0o777,
              0o600,
              `Expected ${path.basename(candidate)} to have 0o600 permissions`
            );
          }
        }
      } finally {
        await ledger.close();
      }

      // Widening permissions externally is re-tightened to 0o600 on reopen
      fs.chmodSync(dbPath, 0o644);
      assert.equal(fs.statSync(dbPath).mode & 0o777, 0o644);
      const reopened = new SqliteWalUndoLedger({ dbPath });
      try {
        assert.equal(fs.statSync(dbPath).mode & 0o777, 0o600);
      } finally {
        await reopened.close();
      }

      // In-memory modes must initialize cleanly without touching disk
      const memUriLedger = new SqliteWalUndoLedger({ dbPath: 'file::memory:?cache=shared' });
      const memColonLedger = new SqliteWalUndoLedger({ dbPath: ':memory:' });
      await memUriLedger.close();
      await memColonLedger.close();
    });
  });

  describe('JTAC-13: UNDO_PENDING State, Idempotency Lock Preservation & Schema Migration', () => {
    it('enforces atomic markUndoPending contention, preserves idempotency lock during UNDO_PENDING, and releases on finalizeUndone', async () => {
      const memLedger = new InMemoryUndoLedger();
      const sqliteLedger = new SqliteWalUndoLedger({
        dbPath: path.join(tmpDir, 'pending-cas.db'),
      });

      try {
        for (const [label, ledger] of [
          ['memory', memLedger] as const,
          ['sqlite', sqliteLedger] as const,
        ]) {
          const token = `${label}-cas-tok`;
          const idemKey = `${label}-cas-idem`;
          await ledger.recordUndo(makeRecord({ undoToken: token, idempotencyKey: idemKey }));

          // Concurrent markUndoPending race: exactly 1 succeeds
          const pendingAttempts = await Promise.all(
            Array.from({ length: 8 }, () => ledger.markUndoPending(token))
          );
          assert.equal(pendingAttempts.filter(Boolean).length, 1);
          assert.equal(pendingAttempts.filter((ok) => !ok).length, 7);

          const pendingRecord = await ledger.getUndoRecord(token);
          assert.equal(pendingRecord?.status, 'UNDO_PENDING');

          // Idempotency lock stays active while in UNDO_PENDING
          const replayed = await ledger.findByIdempotencyKey(
            'tenant-p31',
            'ledger.testTool',
            idemKey
          );
          assert.equal(replayed?.undoToken, token);

          await assert.rejects(
            () =>
              ledger.recordUndo(
                makeRecord({ undoToken: `${label}-concurrent-exec`, idempotencyKey: idemKey })
              ),
            (err: unknown) => err instanceof TaacError && err.code === 'ERR_IDEMPOTENCY_CONFLICT'
          );

          // In-flight UNDO_PENDING record is NOT expired or purged even past expiresAtMs
          const farFuture = 2_000_000_000_000;
          assert.equal(await ledger.expireOldRecords(farFuture), 0);
          assert.equal(await ledger.purgeExpired(farFuture), 0);
          assert.equal((await ledger.getUndoRecord(token))?.status, 'UNDO_PENDING');

          // finalizeUndone transitions UNDO_PENDING -> UNDONE and releases idempotency lock
          assert.equal(await ledger.finalizeUndone(token, 1_735_000_050_000), true);
          assert.equal(await ledger.finalizeUndone(token, 1_735_000_050_001), false);
          assert.equal((await ledger.getUndoRecord(token))?.status, 'UNDONE');
          assert.equal(
            await ledger.findByIdempotencyKey('tenant-p31', 'ledger.testTool', idemKey),
            null
          );

          // After UNDONE commit, same idempotencyKey can be recorded fresh
          await ledger.recordUndo(
            makeRecord({ undoToken: `${label}-fresh-after-undo`, idempotencyKey: idemKey })
          );
          assert.ok(
            await ledger.findByIdempotencyKey('tenant-p31', 'ledger.testTool', idemKey)
          );
        }
      } finally {
        await memLedger.close();
        await sqliteLedger.close();
      }
    });

    it('maintains markUndone compatibility from both ACTIVE and UNDO_PENDING, and handles markCompensationFailed parity + UNIQUE safety', async () => {
      const memLedger = new InMemoryUndoLedger();
      const sqliteLedger = new SqliteWalUndoLedger({
        dbPath: path.join(tmpDir, 'comp-fail-parity.db'),
      });

      try {
        for (const [label, ledger] of [
          ['memory', memLedger] as const,
          ['sqlite', sqliteLedger] as const,
        ]) {
          // A: markUndone works from UNDO_PENDING
          await ledger.recordUndo(
            makeRecord({ undoToken: `${label}-compat`, idempotencyKey: `${label}-k-compat` })
          );
          assert.equal(await ledger.markUndoPending(`${label}-compat`), true);
          assert.equal(await ledger.markUndone(`${label}-compat`, 1_735_000_010_000), true);
          assert.equal((await ledger.getUndoRecord(`${label}-compat`))?.status, 'UNDONE');

          // B: UNDO_PENDING -> COMPENSATION_FAILED preserves idempotency lock
          await ledger.recordUndo(
            makeRecord({ undoToken: `${label}-pend-fail`, idempotencyKey: `${label}-k-pend-fail` })
          );
          assert.equal(await ledger.markUndoPending(`${label}-pend-fail`), true);
          assert.equal(await ledger.markCompensationFailed(`${label}-pend-fail`, 'upstream 503'), true);
          assert.equal(
            (await ledger.findByIdempotencyKey('tenant-p31', 'ledger.testTool', `${label}-k-pend-fail`))
              ?.undoToken,
            `${label}-pend-fail`
          );
          await assert.rejects(
            () =>
              ledger.recordUndo(
                makeRecord({
                  undoToken: `${label}-pend-fail-dup`,
                  idempotencyKey: `${label}-k-pend-fail`,
                })
              ),
            (err: unknown) => err instanceof TaacError && err.code === 'ERR_IDEMPOTENCY_CONFLICT'
          );

          // C: UNDONE -> COMPENSATION_FAILED restores idempotency lock when unclaimed
          await ledger.recordUndo(
            makeRecord({ undoToken: `${label}-undone-fail`, idempotencyKey: `${label}-k-undone-fail` })
          );
          assert.equal(await ledger.markUndone(`${label}-undone-fail`, 1_735_000_020_000), true);
          assert.equal(
            await ledger.markCompensationFailed(`${label}-undone-fail`, 'late rollback err'),
            true
          );
          assert.equal(
            (
              await ledger.findByIdempotencyKey(
                'tenant-p31',
                'ledger.testTool',
                `${label}-k-undone-fail`
              )
            )?.undoToken,
            `${label}-undone-fail`
          );

          // D: UNDONE -> COMPENSATION_FAILED after another active record claimed the key
          //    must succeed cleanly without throwing SQLite UNIQUE constraint errors
          await ledger.recordUndo(
            makeRecord({ undoToken: `${label}-race-1`, idempotencyKey: `${label}-k-race` })
          );
          assert.equal(await ledger.markUndone(`${label}-race-1`, 1_735_000_030_000), true);
          await ledger.recordUndo(
            makeRecord({ undoToken: `${label}-race-2`, idempotencyKey: `${label}-k-race` })
          );
          assert.equal(
            await ledger.markCompensationFailed(`${label}-race-1`, 'stale compensation failure'),
            true
          );
          assert.equal((await ledger.getUndoRecord(`${label}-race-1`))?.status, 'COMPENSATION_FAILED');
          assert.equal(
            (await ledger.findByIdempotencyKey('tenant-p31', 'ledger.testTool', `${label}-k-race`))
              ?.undoToken,
            `${label}-race-2`
          );

          // E: EXPIRED cannot transition via markUndoPending or markCompensationFailed
          await ledger.recordUndo(
            makeRecord({
              undoToken: `${label}-expired-rec`,
              idempotencyKey: `${label}-k-exp`,
              status: 'EXPIRED',
            })
          );
          assert.equal(await ledger.markUndoPending(`${label}-expired-rec`), false);
          assert.equal(await ledger.markCompensationFailed(`${label}-expired-rec`, 'no-op'), false);
        }
      } finally {
        await memLedger.close();
        await sqliteLedger.close();
      }
    });

    it('safely migrates pre-existing SQLite databases whose table DDL lacks UNDO_PENDING', async () => {
      const legacyDbPath = path.join(tmpDir, 'legacy-v031.db');
      const sqliteMod = process.getBuiltinModule?.('node:sqlite') as
        | typeof import('node:sqlite')
        | undefined;
      assert.ok(sqliteMod, 'node:sqlite must be available on Node 22+');

      const rawDb = new sqliteMod.DatabaseSync(legacyDbPath);
      rawDb.exec(`
        CREATE TABLE undo_records (
          undo_token TEXT PRIMARY KEY,
          tenant_id TEXT NOT NULL,
          caller_id TEXT NOT NULL,
          tool_id TEXT NOT NULL,
          execution_id TEXT NOT NULL,
          idempotency_key TEXT,
          created_at_ms INTEGER NOT NULL,
          expires_at_ms INTEGER,
          status TEXT NOT NULL CHECK(status IN ('ACTIVE', 'UNDONE', 'EXPIRED', 'COMPENSATION_FAILED')),
          undo_data TEXT NOT NULL,
          receipt_data TEXT NOT NULL,
          undone_at_ms INTEGER,
          compensation_failure_reason TEXT
        );
        CREATE UNIQUE INDEX idx_undo_idempotency
          ON undo_records (tenant_id, tool_id, idempotency_key)
          WHERE idempotency_key IS NOT NULL AND status = 'ACTIVE';
      `);
      rawDb
        .prepare(
          `INSERT INTO undo_records (
            undo_token, tenant_id, caller_id, tool_id, execution_id, idempotency_key,
            created_at_ms, expires_at_ms, status, undo_data, receipt_data, undone_at_ms, compensation_failure_reason
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          'legacy-active-1',
          'tenant-p31',
          'caller-p31',
          'ledger.testTool',
          'exec-legacy-1',
          'legacy-idem-1',
          1_735_000_000_000,
          1_735_086_400_000,
          'ACTIVE',
          JSON.stringify({ step: 1 }),
          JSON.stringify(makeReceipt({ undoToken: 'legacy-active-1', idempotencyKey: 'legacy-idem-1' })),
          null,
          null
        );
      rawDb.close();

      const migratedLedger = new SqliteWalUndoLedger({ dbPath: legacyDbPath });
      try {
        const ddlRow = migratedLedger.db
          .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'undo_records';")
          .get() as { sql?: string } | undefined;
        assert.ok(ddlRow?.sql?.includes("'UNDO_PENDING'"));
        assert.ok(ddlRow?.sql?.includes("'EXPIRED'"));

        const existing = await migratedLedger.getUndoRecord('legacy-active-1');
        assert.ok(existing);
        assert.equal(existing.status, 'ACTIVE');

        // Pre-existing row can now transition to UNDO_PENDING cleanly
        assert.equal(await migratedLedger.markUndoPending('legacy-active-1'), true);
        assert.equal((await migratedLedger.getUndoRecord('legacy-active-1'))?.status, 'UNDO_PENDING');

        // Migrated partial unique index rejects duplicate idempotency key during UNDO_PENDING
        await assert.rejects(
          () =>
            migratedLedger.recordUndo(
              makeRecord({ undoToken: 'legacy-dup-1', idempotencyKey: 'legacy-idem-1' })
            ),
          (err: unknown) => err instanceof TaacError && err.code === 'ERR_IDEMPOTENCY_CONFLICT'
        );
      } finally {
        await migratedLedger.close();
      }
    });
  });

  describe('JTAC-46: WAL Checkpoint on close() & Zero-Warning Lazy node:sqlite Loading', () => {
    it('checkpoints and truncates WAL on close(), and closes safely even under concurrent reader lock', async () => {
      const dbPath = path.join(tmpDir, 'wal-truncate.db');
      const walPath = `${dbPath}-wal`;
      const ledger = new SqliteWalUndoLedger({ dbPath });

      for (let i = 0; i < 20; i++) {
        await ledger.recordUndo(
          makeRecord({
            undoToken: `wal-tok-${i}`,
            idempotencyKey: `wal-idem-${i}`,
            undoData: { payload: 'x'.repeat(256), index: i },
          })
        );
      }

      assert.equal(fs.existsSync(walPath), true);
      assert.ok(fs.statSync(walPath).size > 0, 'WAL file should be non-empty before close()');

      await ledger.close();
      if (fs.existsSync(walPath)) {
        assert.equal(fs.statSync(walPath).size, 0, 'WAL file must be truncated to 0 bytes on close()');
      }

      // Now verify close() does not throw if another reader holds an open snapshot lock
      const lockedDbPath = path.join(tmpDir, 'wal-locked.db');
      const lockedLedger = new SqliteWalUndoLedger({ dbPath: lockedDbPath, busyTimeoutMs: 50 });
      await lockedLedger.recordUndo(
        makeRecord({ undoToken: 'locked-tok-1', idempotencyKey: 'locked-idem-1' })
      );

      const sqliteMod = process.getBuiltinModule?.('node:sqlite') as
        | typeof import('node:sqlite')
        | undefined;
      assert.ok(sqliteMod);
      const readerDb = new sqliteMod.DatabaseSync(lockedDbPath);
      readerDb.exec('BEGIN; SELECT COUNT(*) FROM undo_records;');

      try {
        await lockedLedger.close();
      } finally {
        try {
          readerDb.exec('COMMIT;');
        } finally {
          readerDb.close();
        }
      }
    });

    it('emits zero ExperimentalWarning lines on stderr when importing packages/core/src/node/index.ts', () => {
      const nodeEntryUrl = new URL('../src/node/index.ts', import.meta.url).href;
      const script = `import(${JSON.stringify(nodeEntryUrl)}).then((m) => { if (typeof m.SqliteWalUndoLedger !== 'function') process.exit(2); });`;

      const child = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
        cwd: CORE_DIR,
        encoding: 'utf8',
      });

      assert.equal(child.status, 0, `Child process exited with ${child.status}: ${child.stderr}`);
      assert.equal(
        /ExperimentalWarning|SQLite is an experimental feature/i.test(child.stderr),
        false,
        `Expected 0 ExperimentalWarning lines on stderr, got:\n${child.stderr}`
      );
      assert.equal(child.stderr.trim(), '', `Expected empty stderr on bare import, got:\n${child.stderr}`);
    });
  });
});
