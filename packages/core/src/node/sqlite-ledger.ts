// SPDX-License-Identifier: Apache-2.0
/**
 * Node-Accelerated SQLite WAL Undo Ledger
 *
 * Utilizes native Node.js 22+ node:sqlite (DatabaseSync) with WAL journal mode,
 * NORMAL synchronous setting, and busy_timeout = 5000ms.
 * Enforces atomic CAS transitions, idempotency deduplication, and compensation logging.
 */

import { chmodSync } from 'node:fs';
import type { DatabaseSync, StatementSync } from 'node:sqlite';
import type { ExecutionReceipt } from '../types.ts';
import type { UndoLedger, UndoRecord, UndoRecordStatus } from '../ledger/types.ts';
import { TaacError, TAAC_ERROR_CODES } from '../errors.ts';

const ERR_LEDGER_CORRUPT_CODE =
  (TAAC_ERROR_CODES as Record<string, string>).ERR_LEDGER_CORRUPT ?? 'ERR_LEDGER_CORRUPT';

function loadSqliteModule(): typeof import('node:sqlite') {
  const sqliteModule =
    typeof process.getBuiltinModule === 'function'
      ? (process.getBuiltinModule('node:sqlite') as typeof import('node:sqlite') | undefined)
      : undefined;
  if (!sqliteModule || typeof sqliteModule.DatabaseSync !== 'function') {
    throw new TaacError(
      'ERR_SQLITE_UNAVAILABLE',
      'node:sqlite is unavailable in this Node.js runtime (requires Node.js 22.5+ with sqlite support)',
      500
    );
  }
  return sqliteModule;
}

function normalizeIdempotencyKey(key: string | undefined | null): string | null {
  if (typeof key !== 'string' || key.trim() === '') {
    return null;
  }
  return key;
}

function isInMemoryDbPath(dbPath: string): boolean {
  if (dbPath === ':memory:') return true;
  if (dbPath.startsWith('file::memory:')) return true;
  if (dbPath.startsWith('file:') && /[?&]mode=memory(?:&|$)/.test(dbPath)) return true;
  return false;
}

function resolveFileBackedDbPath(db: DatabaseSync, explicitDbPath?: string): string | undefined {
  if (explicitDbPath !== undefined && (explicitDbPath === '' || isInMemoryDbPath(explicitDbPath))) {
    return undefined;
  }
  try {
    const rows = db.prepare('PRAGMA database_list;').all() as Array<{ name?: string; file?: string }>;
    const mainDb = rows.find((r) => r.name === 'main');
    if (mainDb && typeof mainDb.file === 'string' && mainDb.file.length > 0) {
      return mainDb.file;
    }
  } catch {
    // Fall back to explicit path if PRAGMA database_list is unavailable
  }
  if (explicitDbPath && !isInMemoryDbPath(explicitDbPath) && !explicitDbPath.startsWith('file:')) {
    return explicitDbPath;
  }
  return undefined;
}

function parseLedgerJson<T>(raw: string, undoToken: string, label: string): T {
  try {
    return JSON.parse(raw) as T;
  } catch {
    throw new TaacError(
      ERR_LEDGER_CORRUPT_CODE,
      `Corrupt ${label} JSON in ledger record '${undoToken}'`,
      500,
      { undoToken }
    );
  }
}

/** Configuration options for `SqliteWalUndoLedger`. */
export interface SqliteWalUndoLedgerOptions {
  /** Database file path (e.g. '/path/to/ledger.db' or ':memory:') */
  dbPath?: string | undefined;
  /** Existing DatabaseSync instance */
  db?: DatabaseSync | undefined;
  /** Busy timeout in milliseconds (default: 5000) */
  busyTimeoutMs?: number | undefined;
  /** Optional upper bound on retained records in SQLite storage */
  maxRecords?: number | undefined;
}

/** Persistent Node.js 22+ `node:sqlite` WAL-mode `UndoLedger` with atomic CAS transitions and idempotency locking. */
export class SqliteWalUndoLedger implements UndoLedger {
  public readonly db: DatabaseSync;
  private readonly insertStmt: StatementSync;
  private readonly getStmt: StatementSync;
  private readonly markUndoPendingStmt: StatementSync;
  private readonly markUndoPendingRetryStmt: StatementSync;
  private readonly markUndoneStmt: StatementSync;
  private readonly markCompensationFailedStmt: StatementSync;
  private readonly markCompensationFailedDetachedIdempStmt: StatementSync;
  private readonly findByIdempotencyStmt: StatementSync;
  private readonly expireOldStmt: StatementSync;
  private readonly purgeExpiredStmt: StatementSync;
  private readonly maxEpochStmt: StatementSync;
  private readonly trimExcessStmt: StatementSync;
  private readonly countStmt: StatementSync;
  private readonly extendExpiryStmt: StatementSync;
  private readonly maxRecords: number | undefined;
  private readonly fileBackedDbPath: string | undefined;
  private isClosed = false;

  constructor(optionsOrPath?: string | SqliteWalUndoLedgerOptions | undefined) {
    let database: DatabaseSync;
    let explicitDbPath: string | undefined;
    let busyTimeout = 5000;
    let maxRecords: number | undefined;

    if (typeof optionsOrPath === 'string') {
      explicitDbPath = optionsOrPath;
      const { DatabaseSync } = loadSqliteModule();
      database = new DatabaseSync(explicitDbPath);
    } else if (optionsOrPath && typeof optionsOrPath === 'object') {
      if (optionsOrPath.db) {
        database = optionsOrPath.db;
        explicitDbPath = optionsOrPath.dbPath;
      } else {
        explicitDbPath = optionsOrPath.dbPath ?? ':memory:';
        const { DatabaseSync } = loadSqliteModule();
        database = new DatabaseSync(explicitDbPath);
      }
      if (typeof optionsOrPath.busyTimeoutMs === 'number') {
        busyTimeout = optionsOrPath.busyTimeoutMs;
      }
      if (optionsOrPath.maxRecords !== undefined) {
        if (!Number.isInteger(optionsOrPath.maxRecords) || optionsOrPath.maxRecords <= 0) {
          throw TaacError.inputValidationFailed(
            `SqliteWalUndoLedger maxRecords must be a positive integer, received: ${String(optionsOrPath.maxRecords)}`
          );
        }
        maxRecords = optionsOrPath.maxRecords;
      }
    } else {
      explicitDbPath = ':memory:';
      const { DatabaseSync } = loadSqliteModule();
      database = new DatabaseSync(':memory:');
    }

    this.db = database;
    this.maxRecords = maxRecords;
    this.fileBackedDbPath = resolveFileBackedDbPath(this.db, explicitDbPath);

    const safeBusyTimeout =
      Number.isFinite(busyTimeout) && busyTimeout >= 0 ? Math.floor(busyTimeout) : 5000;

    // Configure busy_timeout FIRST before WAL transition and schema DDL
    this.db.exec(`PRAGMA busy_timeout = ${safeBusyTimeout};`);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA synchronous = NORMAL;');

    // Initialize table schema and migrate legacy databases missing UNDO_PENDING
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS undo_records (
        undo_token TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        caller_id TEXT NOT NULL,
        tool_id TEXT NOT NULL,
        execution_id TEXT NOT NULL,
        idempotency_key TEXT,
        created_at_ms INTEGER NOT NULL,
        expires_at_ms INTEGER,
        status TEXT NOT NULL CHECK(status IN ('ACTIVE', 'UNDO_PENDING', 'UNDONE', 'EXPIRED', 'COMPENSATION_FAILED')),
        undo_data TEXT NOT NULL,
        receipt_data TEXT NOT NULL,
        receipt_json TEXT GENERATED ALWAYS AS (receipt_data) VIRTUAL,
        undone_at_ms INTEGER,
        compensation_failure_reason TEXT
      );
    `);

    this.migrateLegacySchemaIfNeeded();

    const existingIdx = this.db
      .prepare(
        "SELECT sql FROM sqlite_master WHERE type = 'index' AND name = 'idx_undo_idempotency';"
      )
      .get() as { sql?: string } | undefined;
    if (existingIdx?.sql && !existingIdx.sql.includes("status != 'UNDONE'")) {
      this.db.exec('DROP INDEX IF EXISTS idx_undo_idempotency;');
    }

    this.db.exec(`
      CREATE UNIQUE INDEX IF NOT EXISTS idx_undo_idempotency 
        ON undo_records (tenant_id, tool_id, idempotency_key) 
        WHERE idempotency_key IS NOT NULL AND status != 'UNDONE';

      CREATE INDEX IF NOT EXISTS idx_undo_expires 
        ON undo_records (expires_at_ms);

      CREATE INDEX IF NOT EXISTS idx_undo_tenant_tool 
        ON undo_records (tenant_id, tool_id, status);
    `);

    const columns = this.db.prepare('PRAGMA table_xinfo(undo_records);').all() as Array<{ name?: string }>;
    if (!columns.some((col) => col.name === 'receipt_json')) {
      this.db.exec(
        'ALTER TABLE undo_records ADD COLUMN receipt_json TEXT GENERATED ALWAYS AS (receipt_data) VIRTUAL;'
      );
    }

    this.enforceSecureFilePermissions();

    // Prepare compiled statements
    this.insertStmt = this.db.prepare(`
      INSERT INTO undo_records (
        undo_token,
        tenant_id,
        caller_id,
        tool_id,
        execution_id,
        idempotency_key,
        created_at_ms,
        expires_at_ms,
        status,
        undo_data,
        receipt_data,
        undone_at_ms,
        compensation_failure_reason
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    this.getStmt = this.db.prepare(`
      SELECT * FROM undo_records WHERE undo_token = ?
    `);

    this.markUndoPendingStmt = this.db.prepare(`
      UPDATE undo_records
      SET status = 'UNDO_PENDING'
      WHERE undo_token = ? AND status = 'ACTIVE'
    `);

    this.markUndoPendingRetryStmt = this.db.prepare(`
      UPDATE undo_records
      SET status = 'UNDO_PENDING'
      WHERE undo_token = ? AND status IN ('ACTIVE', 'COMPENSATION_FAILED')
    `);

    this.markUndoneStmt = this.db.prepare(`
      UPDATE undo_records
      SET status = 'UNDONE', undone_at_ms = ?
      WHERE undo_token = ? AND status IN ('ACTIVE', 'UNDO_PENDING')
    `);

    this.markCompensationFailedStmt = this.db.prepare(`
      UPDATE undo_records
      SET status = 'COMPENSATION_FAILED', compensation_failure_reason = ?
      WHERE undo_token = ? AND status IN ('ACTIVE', 'UNDO_PENDING', 'UNDONE')
    `);

    this.markCompensationFailedDetachedIdempStmt = this.db.prepare(`
      UPDATE undo_records
      SET status = 'COMPENSATION_FAILED', compensation_failure_reason = ?, idempotency_key = NULL
      WHERE undo_token = ? AND status IN ('ACTIVE', 'UNDO_PENDING', 'UNDONE')
    `);

    this.findByIdempotencyStmt = this.db.prepare(`
      SELECT undo_token, receipt_data FROM undo_records
      WHERE tenant_id = ? AND tool_id = ? AND idempotency_key = ? AND status != 'UNDONE'
      ORDER BY created_at_ms DESC
      LIMIT 1
    `);

    this.expireOldStmt = this.db.prepare(`
      UPDATE undo_records
      SET status = 'EXPIRED'
      WHERE status = 'ACTIVE' AND expires_at_ms IS NOT NULL AND expires_at_ms <= ?
    `);

    this.purgeExpiredStmt = this.db.prepare(`
      DELETE FROM undo_records
      WHERE (status = 'EXPIRED' AND (expires_at_ms IS NULL OR expires_at_ms <= ?))
         OR (status NOT IN ('COMPENSATION_FAILED', 'UNDO_PENDING') AND expires_at_ms IS NOT NULL AND expires_at_ms <= ?)
         OR (status = 'UNDONE' AND COALESCE(undone_at_ms, created_at_ms) <= ?)
    `);

    this.maxEpochStmt = this.db.prepare(`
      SELECT MAX(COALESCE(expires_at_ms, created_at_ms)) as max_ts FROM undo_records
    `);

    this.trimExcessStmt = this.db.prepare(`
      DELETE FROM undo_records
      WHERE undo_token IN (
        SELECT undo_token FROM undo_records
        ORDER BY CASE
          WHEN status IN ('EXPIRED', 'UNDONE') THEN 0
          WHEN status = 'ACTIVE' THEN 1
          ELSE 2
        END ASC, created_at_ms ASC
        LIMIT ?
      )
    `);

    this.countStmt = this.db.prepare(`
      SELECT COUNT(*) as count FROM undo_records
    `);

    this.extendExpiryStmt = this.db.prepare(`
      UPDATE undo_records
      SET expires_at_ms = CASE
        WHEN expires_at_ms IS NULL OR expires_at_ms < ? THEN ?
        ELSE expires_at_ms
      END
      WHERE undo_token = ?
    `);
  }

  private migrateLegacySchemaIfNeeded(): void {
    const existingTable = this.db
      .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'undo_records';")
      .get() as { sql?: string } | undefined;
    if (!existingTable?.sql || existingTable.sql.includes("'UNDO_PENDING'")) {
      return;
    }

    this.db.exec('BEGIN IMMEDIATE;');
    try {
      const recheckTable = this.db
        .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'undo_records';")
        .get() as { sql?: string } | undefined;
      if (recheckTable?.sql && !recheckTable.sql.includes("'UNDO_PENDING'")) {
        this.db.exec(`
          DROP TABLE IF EXISTS undo_records_migrated;
          CREATE TABLE undo_records_migrated (
            undo_token TEXT PRIMARY KEY,
            tenant_id TEXT NOT NULL,
            caller_id TEXT NOT NULL,
            tool_id TEXT NOT NULL,
            execution_id TEXT NOT NULL,
            idempotency_key TEXT,
            created_at_ms INTEGER NOT NULL,
            expires_at_ms INTEGER,
            status TEXT NOT NULL CHECK(status IN ('ACTIVE', 'UNDO_PENDING', 'UNDONE', 'EXPIRED', 'COMPENSATION_FAILED')),
            undo_data TEXT NOT NULL,
            receipt_data TEXT NOT NULL,
            receipt_json TEXT GENERATED ALWAYS AS (receipt_data) VIRTUAL,
            undone_at_ms INTEGER,
            compensation_failure_reason TEXT
          );
          INSERT INTO undo_records_migrated (
            undo_token,
            tenant_id,
            caller_id,
            tool_id,
            execution_id,
            idempotency_key,
            created_at_ms,
            expires_at_ms,
            status,
            undo_data,
            receipt_data,
            undone_at_ms,
            compensation_failure_reason
          )
          SELECT
            undo_token,
            tenant_id,
            caller_id,
            tool_id,
            execution_id,
            idempotency_key,
            created_at_ms,
            expires_at_ms,
            status,
            undo_data,
            receipt_data,
            undone_at_ms,
            compensation_failure_reason
          FROM undo_records;
          DROP TABLE undo_records;
          ALTER TABLE undo_records_migrated RENAME TO undo_records;
        `);
      }
      this.db.exec('COMMIT;');
    } catch (err) {
      try {
        this.db.exec('ROLLBACK;');
      } catch {
        // Ignore rollback errors if transaction was already aborted
      }
      throw err;
    }
  }

  private enforceSecureFilePermissions(): void {
    if (process.platform === 'win32' || !this.fileBackedDbPath) {
      return;
    }
    for (const targetPath of [
      this.fileBackedDbPath,
      `${this.fileBackedDbPath}-wal`,
      `${this.fileBackedDbPath}-shm`,
    ]) {
      try {
        chmodSync(targetPath, 0o600);
      } catch (err: unknown) {
        const code = (err as { code?: string } | undefined)?.code;
        if (code !== 'ENOENT') {
          throw err;
        }
      }
    }
  }

  /**
   * Persists an undo record into SQLite WAL storage.
   * Throws 409 ERR_IDEMPOTENCY_CONFLICT if undoToken or idempotencyKey violates unique constraint.
   */
  async recordUndo(record: UndoRecord): Promise<void> {
    const normalizedIdempotencyKey = normalizeIdempotencyKey(record.idempotencyKey);
    try {
      this.insertStmt.run(
        record.undoToken,
        record.tenantId,
        record.callerId,
        record.toolId,
        record.executionId,
        normalizedIdempotencyKey,
        record.createdAtMs,
        record.expiresAtMs ?? null,
        record.status,
        JSON.stringify(record.undoData !== undefined ? record.undoData : null),
        JSON.stringify(record.receiptData !== undefined ? record.receiptData : null),
        record.undoneAtMs ?? null,
        record.compensationFailureReason ?? null
      );
    } catch (err: any) {
      if (
        err &&
        (typeof err.message === 'string' && err.message.includes('UNIQUE constraint failed'))
      ) {
        throw new TaacError(
          TAAC_ERROR_CODES.ERR_IDEMPOTENCY_CONFLICT,
          `Record conflict: ${err.message}`,
          409,
          err
        );
      }
      throw err;
    }

    if (this.maxRecords !== undefined && this.size() > this.maxRecords) {
      await this.purgeExpired();
      const currentSize = this.size();
      if (currentSize > this.maxRecords) {
        this.trimExcessStmt.run(currentSize - this.maxRecords);
      }
    }

    this.enforceSecureFilePermissions();
  }

  /**
   * Retrieves an undo record by its unique undo token.
   */
  async getUndoRecord(undoToken: string): Promise<UndoRecord | null> {
    const row = this.getStmt.get(undoToken) as Record<string, unknown> | undefined;
    if (!row) return null;

    const record: UndoRecord = {
      undoToken: row.undo_token as string,
      tenantId: row.tenant_id as string,
      callerId: row.caller_id as string,
      toolId: row.tool_id as string,
      executionId: row.execution_id as string,
      createdAtMs: Number(row.created_at_ms),
      status: row.status as UndoRecordStatus,
      undoData:
        row.undo_data != null
          ? parseLedgerJson<unknown>(row.undo_data as string, undoToken, 'undo payload')
          : undefined,
      receiptData:
        row.receipt_data != null
          ? parseLedgerJson<unknown>(row.receipt_data as string, undoToken, 'receipt')
          : undefined,
    };

    if (row.idempotency_key != null) {
      record.idempotencyKey = row.idempotency_key as string;
    }
    if (row.expires_at_ms != null) {
      record.expiresAtMs = Number(row.expires_at_ms);
    }
    if (row.undone_at_ms != null) {
      record.undoneAtMs = Number(row.undone_at_ms);
    }
    if (row.compensation_failure_reason != null) {
      record.compensationFailureReason = row.compensation_failure_reason as string;
    }

    return record;
  }

  /**
   * Atomic CAS state transition from ACTIVE to UNDO_PENDING.
   * Keeps the idempotency lock active while compensation is in flight.
   */
  async markUndoPending(
    undoToken: string,
    options?: { allowCompensationRetry?: boolean | undefined } | undefined
  ): Promise<boolean> {
    const stmt =
      options?.allowCompensationRetry === true
        ? this.markUndoPendingRetryStmt
        : this.markUndoPendingStmt;
    const result = stmt.run(undoToken);
    const changed = Number(result.changes) === 1;
    if (changed) {
      this.enforceSecureFilePermissions();
    }
    return changed;
  }

  /**
   * Atomic CAS state transition from ACTIVE or UNDO_PENDING to UNDONE.
   * Releases the idempotency lock only upon UNDONE commit.
   */
  async finalizeUndone(undoToken: string, undoneAtMs: number): Promise<boolean> {
    const safeUndoneAtMs = Number.isFinite(undoneAtMs) ? Math.floor(undoneAtMs) : Date.now();
    const result = this.markUndoneStmt.run(safeUndoneAtMs, undoToken);
    const changed = Number(result.changes) === 1;
    if (changed) {
      this.enforceSecureFilePermissions();
    }
    return changed;
  }

  /**
   * Atomic CAS state transition from ACTIVE or UNDO_PENDING to UNDONE.
   * Returns true if 1 row was affected, false if the record was not ACTIVE/UNDO_PENDING.
   */
  async markUndone(undoToken: string, undoneAtMs: number): Promise<boolean> {
    return this.finalizeUndone(undoToken, undoneAtMs);
  }

  /**
   * Records compensation failure for an undo record (from ACTIVE, UNDO_PENDING, or UNDONE).
   * Retains the idempotency lock unless another non-UNDONE record already claimed the key.
   */
  async markCompensationFailed(undoToken: string, reason: string): Promise<boolean> {
    try {
      const result = this.markCompensationFailedStmt.run(reason, undoToken);
      const changed = Number(result.changes) === 1;
      if (changed) {
        this.enforceSecureFilePermissions();
      }
      return changed;
    } catch (err: unknown) {
      const message = (err as { message?: unknown } | undefined)?.message;
      if (typeof message === 'string' && message.includes('UNIQUE constraint failed')) {
        const fallbackResult = this.markCompensationFailedDetachedIdempStmt.run(reason, undoToken);
        const changed = Number(fallbackResult.changes) === 1;
        if (changed) {
          this.enforceSecureFilePermissions();
        }
        return changed;
      }
      throw err;
    }
  }

  /**
   * Queries for a cached ExecutionReceipt by (tenantId, toolId, idempotencyKey).
   */
  async findByIdempotencyKey(
    tenantId: string,
    toolId: string,
    idempotencyKey: string
  ): Promise<ExecutionReceipt | null> {
    const normalizedKey = normalizeIdempotencyKey(idempotencyKey);
    if (normalizedKey === null) {
      return null;
    }

    const row = this.findByIdempotencyStmt.get(tenantId, toolId, normalizedKey) as
      | { undo_token?: string; receipt_data?: string }
      | undefined;

    if (!row || row.receipt_data == null) {
      return null;
    }

    const undoToken = typeof row.undo_token === 'string' ? row.undo_token : '';
    const parsed = parseLedgerJson<ExecutionReceipt | null>(
      row.receipt_data,
      undoToken,
      'receipt'
    );
    return parsed == null ? null : parsed;
  }

  /**
   * Transitions active records where expiresAtMs <= nowMs to EXPIRED.
   * Returns count of expired records.
   */
  async expireOldRecords(nowMs: number = Date.now()): Promise<number> {
    const result = this.expireOldStmt.run(nowMs);
    const changed = Number(result.changes);
    if (changed > 0) {
      this.enforceSecureFilePermissions();
    }
    return changed;
  }

  private resolvePurgeCutoffMs(olderThanMs?: number): number {
    const now = Date.now();
    if (olderThanMs === undefined || olderThanMs <= 0) {
      return now;
    }
    if (olderThanMs >= 100_000_000_000) {
      return olderThanMs;
    }
    const row = this.maxEpochStmt.get() as { max_ts?: number | bigint | null } | undefined;
    const maxTs = row?.max_ts != null ? Number(row.max_ts) : 0;
    return maxTs >= 100_000_000_000 ? now - olderThanMs : olderThanMs;
  }

  /**
   * Extends `expiresAtMs` on child undo records inside an atomic transaction
   * so active group children do not expire before their parent composite record.
   */
  async extendExpiry(undoTokens: readonly string[], minExpiresAtMs: number): Promise<void> {
    if (!Number.isFinite(minExpiresAtMs) || undoTokens.length === 0) return;
    this.db.exec('BEGIN IMMEDIATE;');
    try {
      for (const tok of undoTokens) {
        if (typeof tok === 'string' && tok.length > 0) {
          this.extendExpiryStmt.run(minExpiresAtMs, minExpiresAtMs, tok);
        }
      }
      this.db.exec('COMMIT;');
    } catch (err) {
      try {
        this.db.exec('ROLLBACK;');
      } catch {
        // Ignore rollback errors if already rolled back
      }
      throw err;
    }
    this.enforceSecureFilePermissions();
  }

  /**
   * Permanently deletes expired and terminal undone records at or before the cutoff.
   * Returns count of deleted records.
   */
  async purgeExpired(olderThanMs?: number | undefined): Promise<number> {
    this.db.exec('BEGIN IMMEDIATE;');
    let changed = 0;
    try {
      const cutoffMs = this.resolvePurgeCutoffMs(olderThanMs);
      this.expireOldStmt.run(cutoffMs);
      const result = this.purgeExpiredStmt.run(cutoffMs, cutoffMs, cutoffMs);
      changed = Number(result.changes);
      this.db.exec('COMMIT;');
    } catch (err) {
      try {
        this.db.exec('ROLLBACK;');
      } catch {
        // Ignore rollback errors if transaction was already aborted
      }
      throw err;
    }
    if (changed > 0) {
      this.enforceSecureFilePermissions();
    }
    return changed;
  }

  /**
   * Returns current configured SQLite journal mode.
   */
  getJournalMode(): string {
    const row = this.db.prepare('PRAGMA journal_mode;').get() as
      | { journal_mode?: string }
      | undefined;
    return row?.journal_mode ?? 'unknown';
  }

  /**
   * Checkpoints WAL (TRUNCATE) and closes database connection safely.
   */
  async close(): Promise<void> {
    if (!this.isClosed) {
      this.isClosed = true;
      try {
        this.db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
      } catch {
        // Ignore checkpoint lock errors when another reader holds a snapshot lock
      }
      this.enforceSecureFilePermissions();
      this.db.close();
    }
  }

  /**
   * Returns total count of records in the ledger.
   */
  size(): number {
    const row = this.countStmt.get() as { count: number | bigint };
    return Number(row.count);
  }
}
