// SPDX-License-Identifier: Apache-2.0
/**
 * Browser-Safe In-Memory Undo Ledger
 *
 * Pure TypeScript, zero node:* imports.
 * Provides Map-based storage with atomic CAS transitions, idempotency deduplication,
 * double-undo rejection, and TTL expiration pruning.
 */

import type { ExecutionReceipt } from '../types.ts';
import type { UndoLedger, UndoRecord } from './types.ts';
import { TaacError, TAAC_ERROR_CODES } from '../errors.ts';

const FORBIDDEN_LEDGER_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function normalizeIdempotencyKey(key: string | undefined): string | undefined {
  if (typeof key !== 'string' || key.trim() === '') {
    return undefined;
  }
  return key;
}

function cloneLedgerValue<T>(value: T): T {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => cloneLedgerValue(item)) as unknown as T;
  }
  if (value instanceof Date || value instanceof Uint8Array || value instanceof RegExp) {
    return value;
  }
  const cloned: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (FORBIDDEN_LEDGER_KEYS.has(k)) continue;
    cloned[k] = cloneLedgerValue(v);
  }
  return cloned as T;
}

/** Default maximum record cap (`10_000`) retained by `InMemoryUndoLedger`. */
export const DEFAULT_IN_MEMORY_LEDGER_MAX_RECORDS = 10_000;

/** Configuration options for `InMemoryUndoLedger`. */
export interface InMemoryUndoLedgerOptions {
  /** Maximum retained records in memory before bounded eviction (default: 10_000) */
  maxRecords?: number | undefined;
}

/** Browser-safe in-memory `UndoLedger` with atomic CAS transitions and bounded capacity eviction. */
export class InMemoryUndoLedger implements UndoLedger {
  private readonly records = new Map<string, UndoRecord>();
  private readonly idempotencyIndex = new Map<string, string>(); // JSON.stringify([tenantId, toolId, idempotencyKey]) -> undoToken
  private readonly groupChildCounts = new Map<string, number>();
  private readonly groupChildrenByParent = new Map<string, readonly string[]>();
  private readonly maxRecords: number;

  constructor(options?: InMemoryUndoLedgerOptions) {
    if (
      options?.maxRecords !== undefined &&
      (!Number.isInteger(options.maxRecords) || options.maxRecords <= 0)
    ) {
      throw TaacError.inputValidationFailed(
        `InMemoryUndoLedger maxRecords must be a positive integer, received: ${String(options.maxRecords)}`
      );
    }
    this.maxRecords = options?.maxRecords ?? DEFAULT_IN_MEMORY_LEDGER_MAX_RECORDS;
  }

  private getIdempotencyKey(tenantId: string, toolId: string, idempotencyKey: string): string {
    return JSON.stringify([tenantId, toolId, idempotencyKey]);
  }

  private registerGroupChildrenIfPresent(parentToken: string, undoData: unknown, parentExpiresAtMs?: number): void {
    if (
      !undoData ||
      typeof undoData !== 'object' ||
      (undoData as Record<string, unknown>).__taacTransactionGroup !== true ||
      !Array.isArray((undoData as Record<string, unknown>).steps)
    ) {
      return;
    }
    const childTokens: string[] = [];
    for (const step of (undoData as { steps: unknown[] }).steps) {
      if (step && typeof step === 'object' && typeof (step as Record<string, unknown>).undoToken === 'string') {
        const tok = (step as Record<string, unknown>).undoToken as string;
        if (tok.length > 0) {
          childTokens.push(tok);
          this.groupChildCounts.set(tok, (this.groupChildCounts.get(tok) ?? 0) + 1);
          if (parentExpiresAtMs !== undefined) {
            const childRec = this.records.get(tok);
            if (
              childRec &&
              (childRec.expiresAtMs === undefined || childRec.expiresAtMs < parentExpiresAtMs)
            ) {
              childRec.expiresAtMs = parentExpiresAtMs;
            }
          }
        }
      }
    }
    if (childTokens.length > 0) {
      this.groupChildrenByParent.set(parentToken, childTokens);
    }
  }

  private releaseGroupChildren(parentToken: string): void {
    const children = this.groupChildrenByParent.get(parentToken);
    if (!children) return;
    this.groupChildrenByParent.delete(parentToken);
    for (const tok of children) {
      const next = (this.groupChildCounts.get(tok) ?? 0) - 1;
      if (next <= 0) {
        this.groupChildCounts.delete(tok);
      } else {
        this.groupChildCounts.set(tok, next);
      }
    }
  }

  private removeRecordByToken(undoToken: string): boolean {
    const rec = this.records.get(undoToken);
    if (!rec) return false;
    this.releaseGroupChildren(undoToken);
    this.records.delete(undoToken);
    if (rec.idempotencyKey) {
      const idempKey = this.getIdempotencyKey(rec.tenantId, rec.toolId, rec.idempotencyKey);
      if (this.idempotencyIndex.get(idempKey) === undoToken) {
        this.idempotencyIndex.delete(idempKey);
      }
    }
    return true;
  }

  private selectEvictionCandidate(): string | undefined {
    // 1. Expired or already undone (non-protected) oldest first
    for (const [tok, rec] of this.records.entries()) {
      if (
        !this.groupChildCounts.has(tok) &&
        (rec.status === 'EXPIRED' || rec.status === 'UNDONE')
      ) {
        return tok;
      }
    }
    // 2. Unprotected ACTIVE oldest first (preserve COMPENSATION_FAILED & UNDO_PENDING)
    for (const [tok, rec] of this.records.entries()) {
      if (!this.groupChildCounts.has(tok) && rec.status === 'ACTIVE') {
        return tok;
      }
    }
    // 3. Any EXPIRED or UNDONE even if referenced
    for (const [tok, rec] of this.records.entries()) {
      if (rec.status === 'EXPIRED' || rec.status === 'UNDONE') {
        return tok;
      }
    }
    // 4. Any ACTIVE unprotected failed fallback
    for (const [tok, rec] of this.records.entries()) {
      if (rec.status === 'ACTIVE') {
        return tok;
      }
    }
    // 5. Fallback oldest remaining record
    return this.records.keys().next().value;
  }

  /**
   * Extends `expiresAtMs` for specified child undo records so they remain valid
   * at least as long as their parent composite transaction record.
   */
  async extendExpiry(undoTokens: readonly string[], minExpiresAtMs: number): Promise<void> {
    if (!Number.isFinite(minExpiresAtMs)) return;
    for (const tok of undoTokens) {
      const rec = this.records.get(tok);
      if (rec && (rec.expiresAtMs === undefined || rec.expiresAtMs < minExpiresAtMs)) {
        rec.expiresAtMs = minExpiresAtMs;
      }
    }
  }

  /**
   * Persists an undo record into in-memory map storage.
   * Enforces primary key uniqueness on undoToken and partial unique constraint on idempotencyKey.
   */
  async recordUndo(record: UndoRecord): Promise<void> {
    if (this.records.has(record.undoToken)) {
      throw new TaacError(
        TAAC_ERROR_CODES.ERR_IDEMPOTENCY_CONFLICT,
        `Undo token '${record.undoToken}' already exists in ledger`,
        409
      );
    }

    const normalizedIdempotencyKey = normalizeIdempotencyKey(record.idempotencyKey);
    if (normalizedIdempotencyKey !== undefined) {
      const idempKey = this.getIdempotencyKey(
        record.tenantId,
        record.toolId,
        normalizedIdempotencyKey
      );
      const existingToken = this.idempotencyIndex.get(idempKey);
      if (existingToken !== undefined) {
        const existingRecord = this.records.get(existingToken);
        if (existingRecord && existingRecord.status !== 'UNDONE') {
          throw new TaacError(
            TAAC_ERROR_CODES.ERR_IDEMPOTENCY_CONFLICT,
            `Idempotency key '${normalizedIdempotencyKey}' already exists for tool '${record.toolId}' in tenant '${record.tenantId}'`,
            409
          );
        }
      }
      if (record.status !== 'UNDONE') {
        this.idempotencyIndex.set(idempKey, record.undoToken);
      }
    }

    // Store an isolated deep copy to insulate ledger state from caller mutation
    const storedRecord: UndoRecord = {
      ...record,
      undoData: cloneLedgerValue(record.undoData),
      receiptData: cloneLedgerValue(record.receiptData),
    };
    if (normalizedIdempotencyKey !== undefined) {
      storedRecord.idempotencyKey = normalizedIdempotencyKey;
    } else {
      delete storedRecord.idempotencyKey;
    }
    this.records.set(record.undoToken, storedRecord);
    this.registerGroupChildrenIfPresent(record.undoToken, storedRecord.undoData, storedRecord.expiresAtMs);

    if (this.records.size > this.maxRecords) {
      await this.purgeExpired();
      while (this.records.size > this.maxRecords) {
        const candidateToken = this.selectEvictionCandidate();
        if (candidateToken === undefined) break;
        this.removeRecordByToken(candidateToken);
      }
    }
  }

  /**
   * Retrieves an undo record by its unique undo token.
   */
  async getUndoRecord(undoToken: string): Promise<UndoRecord | null> {
    const record = this.records.get(undoToken);
    if (!record) return null;
    return {
      ...record,
      undoData: cloneLedgerValue(record.undoData),
      receiptData: cloneLedgerValue(record.receiptData),
    };
  }

  /**
   * Atomic CAS state transition from ACTIVE to UNDO_PENDING.
   * Keeps the idempotency lock active while compensation is in flight.
   */
  async markUndoPending(
    undoToken: string,
    options?: { allowCompensationRetry?: boolean | undefined } | undefined
  ): Promise<boolean> {
    const record = this.records.get(undoToken);
    if (!record) return false;
    const allowedFromActive = record.status === 'ACTIVE';
    const allowedFromRetry =
      options?.allowCompensationRetry === true && record.status === 'COMPENSATION_FAILED';
    if (!allowedFromActive && !allowedFromRetry) return false;

    record.status = 'UNDO_PENDING';
    return true;
  }

  /**
   * Atomic CAS state transition from ACTIVE or UNDO_PENDING to UNDONE.
   * Releases the idempotency lock only upon UNDONE commit.
   */
  async finalizeUndone(undoToken: string, undoneAtMs: number): Promise<boolean> {
    const record = this.records.get(undoToken);
    if (!record) return false;
    if (record.status !== 'ACTIVE' && record.status !== 'UNDO_PENDING') return false;

    const safeUndoneAtMs = Number.isFinite(undoneAtMs) ? Math.floor(undoneAtMs) : Date.now();
    record.status = 'UNDONE';
    record.undoneAtMs = safeUndoneAtMs;
    this.releaseGroupChildren(undoToken);
    if (record.idempotencyKey) {
      const idempKey = this.getIdempotencyKey(record.tenantId, record.toolId, record.idempotencyKey);
      if (this.idempotencyIndex.get(idempKey) === undoToken) {
        this.idempotencyIndex.delete(idempKey);
      }
    }
    return true;
  }

  /**
   * Atomic CAS state transition from ACTIVE or UNDO_PENDING to UNDONE.
   * Returns true if the transition succeeded, false if the record was not ACTIVE/UNDO_PENDING
   * (e.g. already UNDONE, EXPIRED, COMPENSATION_FAILED, or not found).
   */
  async markUndone(undoToken: string, undoneAtMs: number): Promise<boolean> {
    return this.finalizeUndone(undoToken, undoneAtMs);
  }

  /**
   * Transitions status from ACTIVE, UNDO_PENDING, or UNDONE to COMPENSATION_FAILED,
   * records the failure reason, and restores/retains the idempotency lock when unclaimed.
   */
  async markCompensationFailed(undoToken: string, reason: string): Promise<boolean> {
    const record = this.records.get(undoToken);
    if (!record) return false;
    if (
      record.status !== 'ACTIVE' &&
      record.status !== 'UNDO_PENDING' &&
      record.status !== 'UNDONE'
    ) {
      return false;
    }

    record.status = 'COMPENSATION_FAILED';
    record.compensationFailureReason = reason;

    const normalizedKey = normalizeIdempotencyKey(record.idempotencyKey);
    if (normalizedKey !== undefined) {
      const idempKey = this.getIdempotencyKey(record.tenantId, record.toolId, normalizedKey);
      const existingToken = this.idempotencyIndex.get(idempKey);
      const existingRecord =
        existingToken !== undefined ? this.records.get(existingToken) : undefined;
      if (
        existingToken === undefined ||
        !existingRecord ||
        existingRecord.status === 'UNDONE' ||
        existingToken === undoToken
      ) {
        this.idempotencyIndex.set(idempKey, undoToken);
      }
    }
    return true;
  }

  /**
   * Looks up a cached ExecutionReceipt by compound tuple (tenantId, toolId, idempotencyKey).
   * Ignores UNDONE records so retries after rollback/undo execute fresh.
   */
  async findByIdempotencyKey(
    tenantId: string,
    toolId: string,
    idempotencyKey: string
  ): Promise<ExecutionReceipt | null> {
    const normalizedKey = normalizeIdempotencyKey(idempotencyKey);
    if (normalizedKey === undefined) return null;

    const idempKey = this.getIdempotencyKey(tenantId, toolId, normalizedKey);
    const undoToken = this.idempotencyIndex.get(idempKey);
    if (!undoToken) return null;

    const record = this.records.get(undoToken);
    if (!record || record.status === 'UNDONE' || record.receiptData == null) return null;

    const receipt = record.receiptData as ExecutionReceipt;
    return cloneLedgerValue(receipt);
  }

  /**
   * Prunes old records: transitions active records with expiresAtMs <= nowMs to EXPIRED.
   * Returns the count of transitioned records.
   */
  async expireOldRecords(nowMs: number = Date.now()): Promise<number> {
    let expiredCount = 0;
    for (const [tok, record] of this.records.entries()) {
      if (this.groupChildCounts.has(tok)) {
        continue;
      }
      if (
        record.status === 'ACTIVE' &&
        record.expiresAtMs !== undefined &&
        record.expiresAtMs <= nowMs
      ) {
        record.status = 'EXPIRED';
        expiredCount++;
      }
    }
    return expiredCount;
  }

  private resolvePurgeCutoffMs(olderThanMs?: number): number {
    const now = Date.now();
    if (olderThanMs === undefined || olderThanMs <= 0) {
      return now;
    }
    if (olderThanMs >= 100_000_000_000) {
      return olderThanMs;
    }
    let hasEpochRecords = false;
    for (const r of this.records.values()) {
      if (r.createdAtMs >= 100_000_000_000 || (r.expiresAtMs ?? 0) >= 100_000_000_000) {
        hasEpochRecords = true;
        break;
      }
    }
    return hasEpochRecords ? now - olderThanMs : olderThanMs;
  }

  /**
   * Permanently deletes expired and terminal undone records at or before the cutoff.
   * Returns the count of deleted records.
   */
  async purgeExpired(olderThanMs?: number): Promise<number> {
    const cutoffMs = this.resolvePurgeCutoffMs(olderThanMs);
    await this.expireOldRecords(cutoffMs);

    let purgedCount = 0;
    for (const [undoToken, record] of Array.from(this.records.entries())) {
      if (this.groupChildCounts.has(undoToken)) {
        continue;
      }
      const isExpired =
        record.status === 'EXPIRED' &&
        (record.expiresAtMs === undefined || record.expiresAtMs <= cutoffMs);
      const isPastTtl =
        record.status !== 'COMPENSATION_FAILED' &&
        record.status !== 'UNDO_PENDING' &&
        record.expiresAtMs !== undefined &&
        record.expiresAtMs <= cutoffMs;
      const isOldUndone =
        record.status === 'UNDONE' && (record.undoneAtMs ?? record.createdAtMs) <= cutoffMs;

      if (isExpired || isPastTtl || isOldUndone) {
        if (this.removeRecordByToken(undoToken)) {
          purgedCount++;
        }
      }
    }
    return purgedCount;
  }

  /**
   * Closes in-memory ledger resources by clearing state.
   */
  async close(): Promise<void> {
    this.records.clear();
    this.idempotencyIndex.clear();
    this.groupChildCounts.clear();
    this.groupChildrenByParent.clear();
  }

  /**
   * Returns current count of stored records.
   */
  size(): number {
    return this.records.size;
  }
}
