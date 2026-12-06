/**
 * Track 6B Slice 2 — Task & Sprint Management Public Barrel & Runtime Factory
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
  InMemoryTaskSprintPorts,
  SqliteTaskSprintPorts,
  type TaskSprintPorts,
} from './ports.ts';
import {
  taskCreateTool,
  taskAssignTool,
  sprintBulkMoveTool,
  milestoneCloseTool,
  boardAuditSummaryTool,
} from './tools.ts';

export * from './types.ts';
export * from './ports.ts';
export * from './tools.ts';

export const TASK_SPRINT_TOOLS: ToolDefinition<any, any, TaskSprintPorts>[] = [
  taskCreateTool,
  taskAssignTool,
  sprintBulkMoveTool,
  milestoneCloseTool,
  boardAuditSummaryTool,
];

export async function createTaskSprintRegistry(ports?: TaskSprintPorts): Promise<ToolRegistry> {
  const registry = new ToolRegistry();
  for (const tool of TASK_SPRINT_TOOLS) {
    const bound = ports ? { ...tool, ports } : tool;
    await registry.registerTool(bound as unknown as ToolDefinition);
  }
  return registry;
}

export interface TaskSprintRuntimeBundle {
  readonly runtime: Runtime;
  readonly registry: ToolRegistry;
  readonly ports: TaskSprintPorts;
  readonly undoLedger: UndoLedger;
  readonly piiVault: PiiSessionVault;
  readonly systemSecret: string;
}

export async function createTaskSprintRuntime(options?: {
  ports?: TaskSprintPorts;
  undoLedger?: UndoLedger;
  piiVault?: PiiSessionVault;
  systemSecret?: string;
  recipient?: 'ai' | 'human' | 'mcp' | 'uds';
}): Promise<TaskSprintRuntimeBundle> {
  const ports = options?.ports ?? new InMemoryTaskSprintPorts();
  const undoLedger = options?.undoLedger ?? new InMemoryUndoLedger();
  const systemSecret = options?.systemSecret ?? createCsprngSecretHex();
  const piiVault = options?.piiVault ?? new PiiSessionVault(systemSecret);
  const registry = await createTaskSprintRegistry(ports);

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

export function createTaskToolContext(
  ports: TaskSprintPorts,
  overrides?: {
    tenantId?: string;
    callerId?: string;
    callerRole?: Role;
    idempotencyKey?: string;
    dryRunApprovalToken?: string;
  }
): ExtendedToolContext {
  const base: ExtendedToolContext = {
    tenantId: overrides?.tenantId ?? 'tenant-pmo',
    callerId: overrides?.callerId ?? 'pm-lead-01',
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
