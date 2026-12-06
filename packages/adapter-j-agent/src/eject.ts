// SPDX-License-Identifier: Apache-2.0
/**
 * J-Tech Tools-as-a-Core (J-TaaC) — 0-Residue Clean Eject Helper
 *
 * Implements safe, instance-scoped ejection of the Resident UDS bridge.
 * Unlinks ONLY the instance socket and instance-scoped shared memory segments
 * (/dev/shm/j_agent_resident_${hostId}_*).
 *
 * CRITICAL WORKSTATION SHM SAFETY GUARD:
 * Strictly preserves shared workstation-global segments matching `preservePatterns`
 * (defaulting to `DEFAULT_PRESERVE_PATTERNS`).
 */

import fs from 'node:fs';
import path from 'node:path';
import { TaacError } from '@j-tech-sa/taac';
import type { EjectOptions, EjectResult } from './types.ts';
import { isWindowsNamedPipePath } from './server.ts';

const HOST_ID_REGEX = /^[a-zA-Z0-9_-]+$/;

/**
 * Default shared segment patterns preserved untouched during clean eject so
 * co-located workstation-global shared memory segments are never unlinked.
 */
export const DEFAULT_PRESERVE_PATTERNS: readonly string[] = [
  'host_shared_',
  'workstation_global_',
];

function matchesPreservePattern(
  fullPath: string,
  baseName: string,
  patterns: readonly string[]
): boolean {
  for (const pat of patterns) {
    if (!pat) continue;
    const target = pat.includes('/') ? fullPath : baseName;
    if (pat.includes('*')) {
      const collapsed = pat.replace(/\*+/g, '*');
      const escaped = collapsed
        .split('*')
        .map((segment) => segment.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
        .join('.*');
      if (new RegExp(`^${escaped}$`).test(target)) {
        return true;
      }
    } else if (target.includes(pat)) {
      return true;
    }
  }
  return false;
}

/**
 * Performs 0-residue clean eject of an instance-scoped Resident UDS bridge socket and `/dev/shm/j_agent_resident_${hostId}_*` segments,
 * strictly preserving shared workstation segments matching `options.preservePatterns` (or `DEFAULT_PRESERVE_PATTERNS`) and rejecting symlinks or invalid host IDs.
 */
export function ejectResidentBridge(options: EjectOptions): EjectResult {
  if (!options || typeof options !== 'object') {
    throw new TaacError('ERR_INVALID_HOST_ID', 'Eject options object is required', 400);
  }

  const { hostId, socketPath, shmDir = '/dev/shm', preservePatterns } = options;
  const activePatterns =
    preservePatterns !== undefined ? preservePatterns : DEFAULT_PRESERVE_PATTERNS;

  const rawHostId: unknown = (options as any)?.hostId;
  let hostIdDisplay: string;
  try {
    hostIdDisplay = typeof rawHostId === 'symbol' ? rawHostId.toString() : String(rawHostId);
  } catch {
    hostIdDisplay = typeof rawHostId;
  }

  if (!hostId || typeof hostId !== 'string' || !HOST_ID_REGEX.test(hostId)) {
    throw new TaacError(
      'ERR_INVALID_HOST_ID',
      `Invalid hostId "${hostIdDisplay}": must be a non-empty alphanumeric string without wildcards or path separators`,
      400
    );
  }

  const unlinkedPaths: string[] = [];
  const preservedPaths: string[] = [];

  // 1. Unlink UDS socket if provided, exists, and IS NOT A PRESERVED SEGMENT, symlink, or directory
  if (socketPath && typeof socketPath === 'string') {
    if (matchesPreservePattern(socketPath, path.basename(socketPath), activePatterns)) {
      if (!preservedPaths.includes(socketPath)) {
        preservedPaths.push(socketPath);
      }
    } else if (!isWindowsNamedPipePath(socketPath)) {
      try {
        const stat = fs.lstatSync(socketPath);
        if (!stat.isSymbolicLink() && !stat.isDirectory() && (stat.isSocket() || stat.isFile())) {
          fs.unlinkSync(socketPath);
          unlinkedPaths.push(socketPath);
        }
      } catch {
        // ENOENT or best-effort unlinking
      }
    }
  }

  // 2. Scan shmDir for instance-scoped segments
  if (fs.existsSync(shmDir)) {
    try {
      const entries = fs.readdirSync(shmDir);
      const instancePrefix = `j_agent_resident_${hostId}_`;

      for (const entry of entries) {
        const fullPath = path.join(shmDir, entry);

        // STRICT SAFETY INVARIANT: Never touch preserved shared workstation segments!
        if (matchesPreservePattern(fullPath, entry, activePatterns)) {
          if (!preservedPaths.includes(fullPath)) {
            preservedPaths.push(fullPath);
          }
          continue;
        }

        // Unlink ONLY non-symlink, non-directory instance-scoped segments matching this hostId
        if (entry.startsWith(instancePrefix)) {
          try {
            const entryStat = fs.lstatSync(fullPath);
            if (!entryStat.isSymbolicLink() && !entryStat.isDirectory()) {
              fs.unlinkSync(fullPath);
              unlinkedPaths.push(fullPath);
            }
          } catch {
            // Segment may already have been cleaned up by another thread
          }
        }
      }
    } catch {
      // If directory is unreadable, report non-fatal
    }
  }

  return {
    success: true,
    unlinkedPaths,
    preservedPaths,
  };
}
