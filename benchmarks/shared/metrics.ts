/**
 * J-TaaC Phase 6 CPU Benchmark Suite — Deterministic Telemetry, Temp Isolation & PII Leak Scanner
 *
 * Host Coexistence Invariants:
 * - Ephemeral directories strictly under os.tmpdir()/j-taac-bench-*
 * - Zero touches to host shared-memory segments or host-reserved ports (4455, 4456, 4500, 43160..43171)
 * - CSPRNG-only random generation via node:crypto randomBytes / randomUUID
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes, createHash, createHmac } from 'node:crypto';
import { canonicalizeJson } from './deps.ts';

export const BANNED_J_AGENT_HOST_PORTS = new Set<number>([
  4455,
  4456,
  4500,
  43160,
  43161,
  43162,
  43163,
  43164,
  43165,
  43166,
  43167,
  43168,
  43169,
  43170,
  43171,
]);

export interface LatencyStats {
  readonly count: number;
  readonly minMs: number;
  readonly p50Ms: number;
  readonly p95Ms: number;
  readonly p99Ms: number;
  readonly maxMs: number;
  readonly meanMs: number;
}

/**
 * Computes exact order-statistic percentiles (p50, p95, p99) over millisecond latency samples.
 */
export function computeLatencyStats(samplesMs: readonly number[]): LatencyStats {
  if (samplesMs.length === 0) {
    return { count: 0, minMs: 0, p50Ms: 0, p95Ms: 0, p99Ms: 0, maxMs: 0, meanMs: 0 };
  }
  const sorted = [...samplesMs].sort((a, b) => a - b);
  const n = sorted.length;
  const pick = (q: number): number => {
    const idx = Math.min(n - 1, Math.max(0, Math.ceil(q * n) - 1));
    return Number(sorted[idx]!.toFixed(4));
  };
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  return {
    count: n,
    minMs: Number(sorted[0]!.toFixed(4)),
    p50Ms: pick(0.5),
    p95Ms: pick(0.95),
    p99Ms: pick(0.99),
    maxMs: Number(sorted[n - 1]!.toFixed(4)),
    meanMs: Number((sum / n).toFixed(4)),
  };
}

/**
 * Generates a 32-byte CSPRNG hex secret (64 hex chars) via node:crypto randomBytes.
 */
export function createCsprngSecretHex(byteLength = 32): string {
  return randomBytes(byteLength).toString('hex');
}

/**
 * Computes SHA-256 hex digest over canonicalized JSON (RFC 8785 JCS) or raw string/buffer.
 */
export function sha256Hex(value: unknown): string {
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) {
    return createHash('sha256').update(value).digest('hex');
  }
  const serialized = typeof value === 'string' ? value : canonicalizeJson(value);
  return createHash('sha256').update(serialized, 'utf8').digest('hex');
}

/**
 * Computes HMAC-SHA256 hex digest over canonicalized JSON (RFC 8785 JCS).
 */
export function hmacSha256JcsHex(payload: unknown, secret: string | Uint8Array): string {
  const jcs = canonicalizeJson(payload);
  const key = typeof secret === 'string' ? Buffer.from(secret, 'utf8') : Buffer.from(secret);
  return createHmac('sha256', key).update(jcs, 'utf8').digest('hex');
}

/**
 * Creates an isolated temporary benchmark directory under os.tmpdir()/j-taac-bench-*
 * and returns its path + deterministic cleanup callback.
 */
export function createTempBenchDir(prefix = 'j-taac-bench-'): {
  readonly dir: string;
  cleanup: () => void;
} {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  return {
    dir,
    cleanup: () => {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        // Best-effort cleanup on close
      }
    },
  };
}

/**
 * Runs an async callback with an isolated temporary benchmark directory and cleans up in finally.
 */
export async function withTempBenchDir<T>(
  fn: (dir: string) => Promise<T>,
  prefix = 'j-taac-bench-'
): Promise<T> {
  const { dir, cleanup } = createTempBenchDir(prefix);
  try {
    return await fn(dir);
  } finally {
    cleanup();
  }
}

/**
 * Scans a serialized string or structured object for any raw citizen PII values
 * and returns the exact UTF-8 byte count of leaked raw PII occurrences.
 */
export function countRawPiiLeakBytes(
  payload: unknown,
  rawPiiSecrets: readonly string[]
): { leakedBytes: number; matchedValues: string[] } {
  const text = typeof payload === 'string' ? payload : JSON.stringify(payload);
  if (!text) {
    return { leakedBytes: 0, matchedValues: [] };
  }

  let leakedBytes = 0;
  const matchedValues: string[] = [];

  for (const secret of rawPiiSecrets) {
    if (!secret || secret.length === 0) continue;
    let idx = 0;
    let occurrences = 0;
    while ((idx = text.indexOf(secret, idx)) !== -1) {
      occurrences += 1;
      idx += secret.length;
    }
    if (occurrences > 0) {
      leakedBytes += occurrences * Buffer.byteLength(secret, 'utf8');
      matchedValues.push(secret);
    }
  }

  return { leakedBytes, matchedValues };
}
