/**
 * J-Tech Tools-as-a-Core (J-TaaC) — ZATCA Invoice Slice
 * Scale 2 Resident J-Agent UDS Wire Surface
 *
 * Mounts @j-tech-sa/taac-j-agent to expose all 5 ZATCA domain tools over Mode 0660 UDS:
 * - NDJSON (\n) streaming framing
 * - RFC 8785 JCS + HMAC-SHA256 SignedSessionEnvelope verification
 * - Tri-Plane & 4-Tier Sovereign RBAC enforcement
 * - Zero-bloat Zone A compact catalog & Zone B deferred schema hydration
 * - Content-addressed blob handles (blob:sha256:<64hex>) with 0 Base64 prompt expansion
 * - 0-residue clean eject
 */

import crypto from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import {
  type Runtime,
  InMemoryUndoLedger,
  PiiSessionVault,
} from '@j-tech-sa/taac';
import {
  ResidentServer,
  createResidentServer,
} from '@j-tech-sa/taac-j-agent';
import type { SlicePorts } from '../ports/interfaces.ts';
import { createZatcaRuntime } from '../registry.ts';

export interface ZatcaJAgentServerOptions {
  /** Socket path to bind. Defaults to an isolated ephemeral socket under os.tmpdir()/j-taac-* */
  socketPath?: string | undefined;
  /** Secret for SignedSessionEnvelope HMAC verification (>= 32 chars/bytes; defaults to CSPRNG 32 bytes) */
  secret?: string | Uint8Array | undefined;
  /** Optional runtime system secret (>= 32 chars/bytes; defaults to CSPRNG 32 bytes) */
  systemSecret?: string | Uint8Array | undefined;
  /** Optional pre-configured Runtime instance */
  runtime?: Runtime | undefined;
  /** Domain ports (SqliteSliceRepository or MockSlicePorts) */
  ports?: SlicePorts | undefined;
  /** Max message bytes guard (default 4 MB) */
  maxMessageBytes?: number | undefined;
  /** Clock skew tolerance in ms (default 5,000 ms) */
  clockSkewToleranceMs?: number | undefined;
  /** Max TTL in ms (default 60,000 ms) */
  maxTtlMs?: number | undefined;
}

export interface ZatcaJAgentServerInstance {
  server: ResidentServer;
  runtime: Runtime;
  ports: SlicePorts;
  socketPath: string;
  secret: string | Uint8Array;
  close: () => Promise<void>;
}

export async function createZatcaJAgentServer(
  options?: ZatcaJAgentServerOptions
): Promise<ZatcaJAgentServerInstance> {
  const secret = options?.secret ?? crypto.randomBytes(32).toString('hex');
  const systemSecret = options?.systemSecret ?? crypto.randomBytes(32).toString('hex');
  const socketPath =
    options?.socketPath ??
    path.join(os.tmpdir(), `j-taac-zatca-${crypto.randomBytes(6).toString('hex')}.sock`);

  // Runtime setup
  const runtime =
    options?.runtime ??
    (await createZatcaRuntime({
      ...(options?.ports ? { ports: options.ports } : {}),
      undoLedger: new InMemoryUndoLedger(),
      piiVault: new PiiSessionVault(crypto.randomBytes(32).toString('hex')),
      systemSecret,
      recipient: 'uds',
    }));

  // Resolve ports
  const firstToolWithPorts = runtime.registry?.listTools().find((t) => (t as any).ports);
  const resolvedPorts = options?.ports ?? (firstToolWithPorts as any)?.ports;

  const server = await createResidentServer({
    runtime,
    socketPath,
    secret,
    maxMessageBytes: options?.maxMessageBytes,
    clockSkewToleranceMs: options?.clockSkewToleranceMs,
    maxTtlMs: options?.maxTtlMs,
  });

  return {
    server,
    runtime,
    ports: resolvedPorts,
    socketPath,
    secret,
    close: async () => {
      await server.close();
    },
  };
}

export const startZatcaJAgentServer = createZatcaJAgentServer;
