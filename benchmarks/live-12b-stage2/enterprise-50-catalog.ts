import path from 'node:path';
import {
  createRuntime,
  estimateTokenCount,
  NodeCryptoProvider,
  PiiSessionVault,
  SqliteWalUndoLedger,
  ToolRegistry,
  toCompactCatalog,
  toZoneBHydrationSchema,
  zatcaSlice,
  type Runtime,
  type ToolDefinition,
} from '../shared/deps.ts';
import { createCsprngSecretHex } from '../shared/metrics.ts';
import {
  createGoldenMockEventPorts,
  EVENT_MANAGEMENT_TOOLS,
  getGoldenReservationBlobHandle,
  type InMemoryEventPorts,
} from '../event-management-slice/index.ts';
import {
  createGoldenMockTaskPorts,
  TASK_SPRINT_TOOLS,
  type InMemoryTaskSprintPorts,
} from '../task-sprint-slice/index.ts';
import {
  buildEnterprise30Tools,
  createSeededEnterprisePorts,
  type EnterpriseOpsPorts,
} from '../track-6d-harness/tools-30.ts';
import {
  buildReleaseWorkflow5Tools,
  createReleaseWorkflowPorts,
  type ReleaseWorkflowPorts,
} from '../scale-and-link-bench/index.ts';

const { createMockPorts, ZATCA_DOMAIN_TOOLS } = zatcaSlice;

export type EnterpriseUnifiedPorts = ReturnType<typeof createMockPorts> &
  InMemoryEventPorts &
  InMemoryTaskSprintPorts &
  EnterpriseOpsPorts &
  ReleaseWorkflowPorts;

export interface Enterprise50Bundle {
  registry: ToolRegistry;
  runtime: Runtime;
  undoLedger: SqliteWalUndoLedger;
  piiVault: PiiSessionVault;
  secret: string;
  ports: {
    zatcaPorts: ReturnType<typeof createMockPorts>;
    evtPorts: InMemoryEventPorts;
    taskPorts: InMemoryTaskSprintPorts;
    entPorts: EnterpriseOpsPorts;
    workflowPorts: ReleaseWorkflowPorts;
    unifiedPorts: EnterpriseUnifiedPorts;
  };
  tools15: ToolDefinition<any, any, any>[];
  tools50: ToolDefinition<any, any, any>[];
  zoneA50Tokens: number;
  goldenReservationBlobHandle: string;
}

export async function createEnterprise50Bundle(options?: {
  dbPath?: string;
  secret?: string;
  only15?: boolean;
}): Promise<Enterprise50Bundle> {
  const zatcaPorts = createMockPorts();
  const evtPorts = createGoldenMockEventPorts('with-reservation');
  const taskPorts = createGoldenMockTaskPorts('with-backlog-15');
  const entPorts = createSeededEnterprisePorts(':memory:');
  const workflowPorts = createReleaseWorkflowPorts();

  // Seed deterministic ZATCA baseline records for unseen NL queries
  await zatcaPorts.customerRepo.insert({
    id: 'CUST-101',
    name: 'Example Commercial Trading Co.',
    nationalId: '1098765432',
    iban: 'SA0380000000608010167519',
    phone: '+966501112233',
    email: 'billing@example-trading.sa',
    status: 'ACTIVE',
    createdAtIso: '2026-11-01T08:00:00.000Z',
  });
  await zatcaPorts.invoiceRepo.insert({
    invoiceId: 'INV-101',
    sellerName: 'Al-Yamamah Cloud Systems LLC',
    vatNumber: '310122393500003',
    customerId: 'CUST-101',
    customerNationalId: '1098765432',
    subtotalHalalas: 500_000,
    discountHalalas: 0,
    vatHalalas: 75_000,
    totalWithVatHalalas: 575_000,
    zatcaTlvBase64: 'AQ1BbC1ZYW1hbWFoIENsAg8zMTAxMjIzOTM1MDAwMDM=',
    status: 'ISSUED',
    createdAtIso: '2026-11-01T09:00:00.000Z',
  });

  // Seed extra event & task records for unseen NL queries
  (evtPorts as any).events.set('evt_jeddah_fin_02', {
    eventId: 'evt_jeddah_fin_02',
    title: 'Jeddah Fintech Infrastructure Forum',
    venue: 'Red Sea Dome Hall B',
    eventDateIso: '2026-12-15T10:00:00.000Z',
    generalCapacity: 800,
    vipPriceHalalas: 180_000,
    createdAtIso: '2026-11-01T08:30:00.000Z',
  });
  for (const seatCode of ['VIP-B01', 'VIP-B02', 'VIP-B03']) {
    (evtPorts as any).seats.set(`evt_jeddah_fin_02::${seatCode}`, {
      eventId: 'evt_jeddah_fin_02',
      seatCode,
      priceHalalas: 180_000,
      status: 'AVAILABLE',
      reservationId: null,
    });
  }
  (taskPorts as any).tasks.set('task_99', {
    taskId: 'task_99',
    title: 'Harden ZATCA credit-note TOCTOU check',
    priority: 'critical',
    storyPoints: 5,
    tags: ['security', 'zatca'],
    sprintId: null,
    milestoneId: 'ms-q4-release',
    assigneeId: null,
    assigneeEmail: null,
    status: 'TODO',
    createdAtIso: '2026-11-01T10:00:00.000Z',
  });
  await taskPorts.boardRepo.upsertMilestone({
    milestoneId: 'ms-q3-security',
    title: 'Q3 Security Audit Seal',
    status: 'OPEN',
    sealedAtIso: null,
    attestationDigest: null,
  });
  await taskPorts.boardRepo.insertTask({
    taskId: 'task_done_01',
    title: 'Q3 PDPL check',
    priority: 'high',
    storyPoints: 3,
    tags: ['security'],
    sprintId: 'sprint-14',
    milestoneId: 'ms-q3-security',
    assigneeId: 'eng_sample',
    assigneeEmail: 'sample@example.sa',
    status: 'DONE',
    createdAtIso: '2026-11-01T08:00:00.000Z',
  });

  const zatca5 = (ZATCA_DOMAIN_TOOLS as unknown as ToolDefinition[]).map((t) => ({
    ...t,
    ports: zatcaPorts,
  }));
  const event5 = (EVENT_MANAGEMENT_TOOLS as unknown as ToolDefinition[]).map((t) => ({
    ...t,
    ports: evtPorts,
  }));
  const task5 = (TASK_SPRINT_TOOLS as unknown as ToolDefinition[]).map((t) => ({
    ...t,
    ports: taskPorts,
  }));
  const ent30 = (buildEnterprise30Tools('b2-greenfield') as unknown as ToolDefinition[]).map((t) => ({
    ...t,
    ports: entPorts,
  }));
  const workflow5 = buildReleaseWorkflow5Tools(workflowPorts) as unknown as ToolDefinition[];

  const tools15 = [...zatca5, ...event5, ...task5];
  const tools50 = [...tools15, ...ent30, ...workflow5];
  const activeTools = options?.only15 ? tools15 : tools50;

  const registry = new ToolRegistry();
  for (const tool of activeTools) {
    await registry.registerTool(tool);
  }

  const secret = options?.secret ?? createCsprngSecretHex();
  const dbPath = options?.dbPath ?? ':memory:';
  const undoLedger = new SqliteWalUndoLedger({ dbPath });
  const piiVault = new PiiSessionVault(secret);

  const compositeComputeStateHash = async (input?: unknown): Promise<string> => {
    const [evtHash, taskHash, entHash, wfHash] = await Promise.all([
      evtPorts.computeStateHash(),
      taskPorts.computeStateHash(),
      entPorts.computeStateHash(input),
      workflowPorts.computeStateHash(input),
    ]);
    const zatcaHash = `c=${zatcaPorts.customerRepo.customers.size}:i=${zatcaPorts.invoiceRepo.invoices.size}:d=${[
      ...zatcaPorts.invoiceRepo.invoices.values(),
    ]
      .map((inv) => `${inv.invoiceId}:${inv.discountHalalas}:${inv.subtotalHalalas}`)
      .join(',')}`;
    return `${zatcaHash}|${evtHash}|${taskHash}|${entHash}|${wfHash}`;
  };

  const unifiedPorts = Object.assign(
    {},
    zatcaPorts,
    evtPorts,
    taskPorts,
    entPorts,
    workflowPorts,
    { computeStateHash: compositeComputeStateHash },
  ) as unknown as EnterpriseUnifiedPorts;

  const runtime = createRuntime({
    registry,
    ports: unifiedPorts,
    undoLedger,
    piiVault,
    systemSecret: secret,
    crypto: new NodeCryptoProvider(),
    recipient: 'uds',
    computeStateHash: compositeComputeStateHash,
  });

  const zoneA50Tokens = estimateTokenCount(toCompactCatalog(registry));

  return {
    registry,
    runtime,
    undoLedger,
    piiVault,
    secret,
    ports: {
      zatcaPorts,
      evtPorts,
      taskPorts,
      entPorts,
      workflowPorts,
      unifiedPorts,
    },
    tools15,
    tools50,
    zoneA50Tokens,
    goldenReservationBlobHandle: getGoldenReservationBlobHandle(),
  };
}

export function toRawOpenApiOrMcpTools(
  tools: ToolDefinition<any, any, any>[],
): Array<{
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}> {
  return tools.map((tool) => {
    const hydrated = toZoneBHydrationSchema(tool);
    return {
      type: 'function',
      function: {
        name: hydrated.function.name,
        description: `${tool.summary}. Policy minRole=${tool.policy?.minRole ?? 'user'}, mutates=${tool.mutates}, reversible=${Boolean(tool.undo)}, openapiPath=/taac/tools/${tool.id}/execute, mcpMethod=tools/call`,
        parameters: hydrated.function.parameters as Record<string, unknown>,
      },
    };
  });
}

export function resolveBenchDbPath(dir: string, filename: string): string {
  return path.join(dir, filename);
}
