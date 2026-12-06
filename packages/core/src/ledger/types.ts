// SPDX-License-Identifier: Apache-2.0
/**
 * J-TaaC Ledger Contracts and Types
 *
 * Domain-neutral undo ledger contracts, lifecycle status states,
 * and compensation engine interfaces.
 * Zero node:* imports.
 */

import type { ExecutionReceipt } from '../types.ts';

/** Lifecycle state of a persisted `UndoRecord`. */
export type UndoRecordStatus =
  | 'ACTIVE'
  | 'UNDO_PENDING'
  | 'UNDONE'
  | 'EXPIRED'
  | 'COMPENSATION_FAILED';

/** Backward-compatibility alias for UndoRecordStatus */
export type UndoStatus = UndoRecordStatus;

/** Persisted idempotency and undo compensation record stored in an `UndoLedger`. */
export interface UndoRecord {
  undoToken: string;
  tenantId: string;
  callerId: string;
  toolId: string;
  executionId: string;
  idempotencyKey?: string | undefined;
  createdAtMs: number;
  expiresAtMs?: number | undefined;
  status: UndoRecordStatus;
  undoData: unknown;
  receiptData: ExecutionReceipt | unknown;
  undoneAtMs?: number | undefined;
  compensationFailureReason?: string | undefined;
}

/** Atomic compare-and-swap persistence contract for undo compensation and idempotency deduplication. */
export interface UndoLedger {
  /**
   * Persists an undo record into the ledger.
   * Throws 409 ERR_IDEMPOTENCY_CONFLICT if undoToken or idempotencyKey already exists.
   */
  recordUndo(record: UndoRecord): Promise<void>;

  /**
   * Retrieves an undo record by its unique undo token.
   * Returns null if no record matches.
   */
  getUndoRecord(undoToken: string): Promise<UndoRecord | null>;

  /**
   * Atomic Compare-And-Swap (CAS) transition from ACTIVE -> UNDO_PENDING.
   * Keeps the idempotency lock active while compensation is in flight.
   * Returns true if the transition succeeded, or false if the record was not in ACTIVE state.
   */
  markUndoPending?(
    undoToken: string,
    options?: { allowCompensationRetry?: boolean | undefined } | undefined
  ): Promise<boolean>;

  /**
   * Atomic Compare-And-Swap (CAS) transition from UNDO_PENDING or ACTIVE -> UNDONE.
   * Releases the idempotency lock only upon UNDONE commit and records undoneAtMs.
   * Returns true if the transition succeeded, or false if the record was not in ACTIVE/UNDO_PENDING state.
   */
  finalizeUndone?(undoToken: string, undoneAtMs: number): Promise<boolean>;

  /**
   * Atomic Compare-And-Swap (CAS) state transition.
   * Transitions status from ACTIVE or UNDO_PENDING -> UNDONE and records undoneAtMs.
   * Returns true if the transition succeeded, or false if the record was not in ACTIVE/UNDO_PENDING state.
   */
  markUndone(undoToken: string, undoneAtMs: number): Promise<boolean>;

  /**
   * Records a compensation failure for an undo record.
   * Transitions status from ACTIVE, UNDO_PENDING, or UNDONE -> COMPENSATION_FAILED,
   * records the failure reason, and retains/restores the idempotency lock.
   * Returns true if updated, false if the record was not found or in an incompatible terminal state.
   */
  markCompensationFailed(undoToken: string, reason: string): Promise<boolean>;

  /**
   * Queries for a cached ExecutionReceipt by (tenantId, toolId, idempotencyKey).
   * Returns the cached ExecutionReceipt if present, or null.
   */
  findByIdempotencyKey(
    tenantId: string,
    toolId: string,
    idempotencyKey: string
  ): Promise<ExecutionReceipt | null>;

  /**
   * Prunes or transitions active records whose expiresAtMs has passed.
   * Updates status to EXPIRED for records where status === 'ACTIVE' and expiresAtMs <= nowMs.
   * Returns the number of records transitioned to EXPIRED.
   */
  expireOldRecords(nowMs?: number | undefined): Promise<number>;

  /**
   * Permanently deletes expired and terminal undone records older than the retention cutoff.
   * Returns the number of purged records removed from storage.
   */
  purgeExpired(olderThanMs?: number | undefined): Promise<number>;

  /**
   * Optional distributed idempotency mutex acquisition hook for multi-worker runtimes.
   * Returns an opaque lock token when acquired, or `null` if the lock is currently held.
   */
  acquireIdempotencyLock?(key: string, ttlMs: number): Promise<string | null>;

  /**
   * Optional distributed idempotency mutex release hook paired with `acquireIdempotencyLock`.
   */
  releaseIdempotencyLock?(key: string, lockToken: string): Promise<void>;

  /**
   * Optional hook allowing composite transaction records to clamp/extend child record expiries
   * so child undo records do not expire or become ineligible before their parent group record.
   */
  extendExpiry?(undoTokens: readonly string[], minExpiresAtMs: number): Promise<void>;

  /**
   * Closes the ledger resources (e.g. database connections, cleanup maps).
   */
  close?(): Promise<void>;
}
