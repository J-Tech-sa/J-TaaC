/**
 * Track 6B Slice 1 — Event Management & VIP Ticketing Public Barrel & Runtime Factory
 */

import { randomUUID } from 'node:crypto';
import {
  ToolRegistry,
  createRuntime,
  NodeCryptoProvider,
  PiiSessionVault,
  InMemoryUndoLedger,
  type Runtime,
  type ToolDefinition,
  type UndoLedger,
  type ExtendedToolContext,
  type Role,
} from '../shared/deps.ts';
import { createCsprngSecretHex } from '../shared/metrics.ts';
import {
  InMemoryEventPorts,
  SqliteEventPorts,
  type EventSlicePorts,
} from './ports.ts';
import {
  eventCreateTool,
  seatReserveVipTool,
  attendeeCheckInQrTool,
  ticketRefundTool,
  guestExportManifestTool,
} from './tools.ts';

export * from './types.ts';
export * from './ports.ts';
export * from './tools.ts';

export const EVENT_MANAGEMENT_TOOLS: ToolDefinition<any, any, EventSlicePorts>[] = [
  eventCreateTool,
  seatReserveVipTool,
  attendeeCheckInQrTool,
  ticketRefundTool,
  guestExportManifestTool,
];

export async function createEventManagementRegistry(ports?: EventSlicePorts): Promise<ToolRegistry> {
  const registry = new ToolRegistry();
  for (const tool of EVENT_MANAGEMENT_TOOLS) {
    const bound = ports ? { ...tool, ports } : tool;
    await registry.registerTool(bound as unknown as ToolDefinition);
  }
  return registry;
}

export interface EventManagementRuntimeBundle {
  readonly runtime: Runtime;
  readonly registry: ToolRegistry;
  readonly ports: EventSlicePorts;
  readonly undoLedger: UndoLedger;
  readonly piiVault: PiiSessionVault;
  readonly systemSecret: string;
}

export async function createEventManagementRuntime(options?: {
  ports?: EventSlicePorts;
  undoLedger?: UndoLedger;
  piiVault?: PiiSessionVault;
  systemSecret?: string;
  recipient?: 'ai' | 'human' | 'mcp' | 'uds';
}): Promise<EventManagementRuntimeBundle> {
  const ports = options?.ports ?? new InMemoryEventPorts();
  const undoLedger = options?.undoLedger ?? new InMemoryUndoLedger();
  const systemSecret = options?.systemSecret ?? createCsprngSecretHex();
  const piiVault = options?.piiVault ?? new PiiSessionVault(systemSecret);
  const registry = await createEventManagementRegistry(ports);

  const runtime = createRuntime({
    registry,
    undoLedger,
    piiVault,
    systemSecret,
    crypto: new NodeCryptoProvider(),
    recipient: options?.recipient ?? 'ai',
  });

  return { runtime, registry, ports, undoLedger, piiVault, systemSecret };
}

export function createEventToolContext(
  ports: EventSlicePorts,
  overrides?: {
    tenantId?: string;
    callerId?: string;
    callerRole?: Role;
    idempotencyKey?: string;
    dryRunApprovalToken?: string;
  }
): ExtendedToolContext {
  const base: ExtendedToolContext = {
    tenantId: overrides?.tenantId ?? 'tenant-eventify',
    callerId: overrides?.callerId ?? 'coord-01',
    callerRole: overrides?.callerRole ?? 'team',
    idempotencyKey: overrides?.idempotencyKey ?? `idem_${randomUUID()}`,
    ports,
    computeStateHash: (input) => ports.computeStateHash(input),
    nowIso: () => new Date().toISOString(),
    nowMs: () => Date.now(),
  };
  if (overrides?.dryRunApprovalToken !== undefined) {
    base.dryRunApprovalToken = overrides.dryRunApprovalToken;
  }
  return base;
}
