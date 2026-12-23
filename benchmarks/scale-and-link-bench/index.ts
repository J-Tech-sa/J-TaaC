/**
 * J-TaaC Phase 6 Section 4 Benchmark:
 * 50-Tool Cold-Boot Enterprise Scale & Cross-Repo Sibling Tarball Link Proof
 *
 * Strictly CPU-only (`0` GPU, `0` llama-server, `0` real `/dev/shm/j_agent_*` access,
 * `0` reserved host ports, CSPRNG-only secrets, isolated `os.tmpdir()` directories).
 *
 * Evaluates two falsifiable engineering proofs:
 * - Part A: 50-Tool Enterprise Scale, Cold-Boot Latency, Zone A/B Budgets & SQLite WAL Cycle
 * - Part B: External Multi-Package `pnpm` Workspace (`nodeLinker: isolated`, `blockExoticSubdeps: true`)
 *   consuming `.tarballs/j-tech-sa-taac*.tgz` across all 6 public entrypoints (`@j-tech-sa/taac`,
 *   `@j-tech-sa/taac/node`, `@j-tech-sa/taac-http`, `@j-tech-sa/taac-mcp`, `@j-tech-sa/taac-ui`, `@j-tech-sa/taac-j-agent`).
 */

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import {
  z,
  defineTool,
  pii,
  ToolRegistry,
  createRuntime,
  SqliteWalUndoLedger,
  NodeCryptoProvider,
  PiiSessionVault,
  estimateTokenCount,
  toCompactCatalog,
  toCompactCatalogEntry,
  toToolJsonSchema,
  toZoneBHydrationSchema,
  toStrictOpenAiToolSchema,
  resolveDeferredTool,
  generateOpenApiSpec,
  zatcaSlice,
  type ToolDefinition,
  type ExtendedToolContext,
} from '../shared/deps.ts';
import {
  computeLatencyStats,
  countRawPiiLeakBytes,
  createCsprngSecretHex,
  withTempBenchDir,
  type LatencyStats,
} from '../shared/metrics.ts';
import {
  EVENT_MANAGEMENT_TOOLS,
  createGoldenMockEventPorts,
} from '../event-management-slice/index.ts';
import {
  TASK_SPRINT_TOOLS,
  createGoldenMockTaskPorts,
} from '../task-sprint-slice/index.ts';
import {
  buildEnterprise30Tools,
  createSeededEnterprisePorts,
} from '../track-6d-harness/tools-30.ts';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(THIS_DIR, '..', '..');
const TARBALLS_DIR = path.join(REPO_ROOT, '.tarballs');

const REQUIRED_STABLE_TARBALLS = [
  'j-tech-sa-taac.tgz',
  'j-tech-sa-taac-http.tgz',
  'j-tech-sa-taac-mcp.tgz',
  'j-tech-sa-taac-ui.tgz',
  'j-tech-sa-taac-j-agent.tgz',
] as const;

export interface Scale50Telemetry {
  readonly totalToolsRegistered: number;
  readonly distinctDomainsCount: number;
  readonly totalGoldenTestsExecutedAtBoot: number;
  readonly coldBootRegistry50ToolsMs: number;
  readonly coldBootRuntimeAndSqliteWalMs: number;
  readonly sqliteJournalMode: string;
  readonly zoneA50CatalogTokens: number;
  readonly maxZoneATokensPerTool: number;
  readonly rawJsonSchema50ToolsTokens: number;
  readonly rawOpenApi50ToolsTokens: number;
  readonly staticReductionVsJsonSchemaPct: number;
  readonly staticReductionVsOpenApiPct: number;
  readonly zoneBHydrationLatencyMs: LatencyStats;
  readonly maxZoneBHydratedTokens: number;
  readonly strictOpenAiSchemasCompiledCount: number;
  readonly sqliteWalDryRunExecuteUndoLatencyMs: LatencyStats;
  readonly sqliteWalDiskPiiLeakBytes: number;
}

export interface ExternalConsumerSmokeResult {
  readonly tarballsVerifiedCount: number;
  readonly tarballsTotalBytes: number;
  readonly pnpmInstallDurationMs: number;
  readonly consumerSmokeDurationMs: number;
  readonly isolatedNodeLinkerVerified: boolean;
  readonly zeroRegistryFetchForJTech: boolean;
  readonly entrypointsVerified: readonly string[];
  readonly all6EntrypointsImported: boolean;
  readonly udsModeOctal: string;
  readonly forwardAndReverseSocketsDistinct: boolean;
  readonly udsFlatDryRunExecuteUndoPassed: boolean;
  readonly udsNestedJAgentV1Passed: boolean;
  readonly httpContextFactoryExecuteUndoPassed: boolean;
  readonly httpUnauthenticatedBlocked403: boolean;
  readonly outboundAndSqlitePiiLeakBytes: number;
}

export interface ScaleAndLinkBenchReport {
  readonly evaluatedAtIso: string;
  readonly scale50: Scale50Telemetry;
  readonly externalLink: ExternalConsumerSmokeResult;
  readonly allInvariantsPassed: boolean;
}

export interface ReleaseWorkflowPorts {
  intents: Map<
    string,
    {
      intentId: string;
      prompt: string;
      submitterNationalId: string;
      submitterPhone: string;
      submitterEmail: string;
      voiceBlob?: string | undefined;
    }
  >;
  plans: Map<string, { planId: string; selectedOption: 'A' | 'B'; version: number }>;
  lenses: { active: 'admin' | 'team' | 'user' | 'auditor' };
  releases: Map<string, { releaseId: string; planId: string; status: 'APPLIED' }>;
  computeStateHash: (input?: unknown) => Promise<string>;
}

export function createReleaseWorkflowPorts(): ReleaseWorkflowPorts {
  const intents = new Map<
    string,
    {
      intentId: string;
      prompt: string;
      submitterNationalId: string;
      submitterPhone: string;
      submitterEmail: string;
      voiceBlob?: string | undefined;
    }
  >();
  const plans = new Map<string, { planId: string; selectedOption: 'A' | 'B'; version: number }>([
    ['plan_01', { planId: 'plan_01', selectedOption: 'A', version: 1 }],
  ]);
  const lenses: { active: 'admin' | 'team' | 'user' | 'auditor' } = { active: 'team' };
  const releases = new Map<string, { releaseId: string; planId: string; status: 'APPLIED' }>();

  return {
    intents,
    plans,
    lenses,
    releases,
    async computeStateHash(input?: unknown): Promise<string> {
      return JSON.stringify({
        input,
        intents: [...intents.entries()],
        plans: [...plans.entries()],
        lens: lenses.active,
        releases: [...releases.entries()],
      });
    },
  };
}

export function buildReleaseWorkflow5Tools(
  defaultPorts: ReleaseWorkflowPorts
): ToolDefinition<any, any, ReleaseWorkflowPorts>[] {
  const submitIntent = defineTool({
    id: 'workflow.submitIntent',
    version: '1.0.0',
    summary: 'Submit intent item',
    mutates: true,
    ports: defaultPorts,
    policy: { minRole: 'user', requireDryRunBeforeExecute: true, plane: 'plane-3' },
    input: z.object({
      intentId: z.string().min(3),
      prompt: z.string().min(3),
      submitterNationalId: pii(z.string().regex(/^[12]\d{9}$/), {
        category: 'saudi_national_id',
      }),
      submitterPhone: pii(z.string().regex(/^(\+9665|05)\d{8}$/), { category: 'phone' }),
      submitterEmail: pii(z.string().email(), { category: 'email' }),
    }),
    output: z.object({
      intentId: z.string(),
      queued: z.boolean(),
      submitterNationalId: pii(z.string(), { category: 'saudi_national_id' }),
    }),
    async dryRun(input, ctx) {
      const p = (ctx.ports as ReleaseWorkflowPorts | undefined) ?? defaultPorts;
      const before = p.intents.get(input.intentId) ?? null;
      return {
        canExecute: true,
        reversible: true,
        preconditionStateHash: await p.computeStateHash(input),
        diff: { before, after: { intentId: input.intentId, queued: true } },
      };
    },
    async execute(input, ctx) {
      const p = (ctx.ports as ReleaseWorkflowPorts | undefined) ?? defaultPorts;
      p.intents.set(input.intentId, {
        intentId: input.intentId,
        prompt: input.prompt,
        submitterNationalId: input.submitterNationalId,
        submitterPhone: input.submitterPhone,
        submitterEmail: input.submitterEmail,
      });
      return {
        data: {
          intentId: input.intentId,
          queued: true,
          submitterNationalId: input.submitterNationalId,
        },
        undoPayload: { intentId: input.intentId },
      };
    },
    async undo(payload: unknown, ctx) {
      const p = (ctx.ports as ReleaseWorkflowPorts | undefined) ?? defaultPorts;
      const { intentId } = payload as { intentId: string };
      p.intents.delete(intentId);
    },
    goldenTests: [
      {
        name: 'queues-and-undoes-workflow-intent',
        mockPorts: () => createReleaseWorkflowPorts(),
        input: {
          intentId: 'int_golden_01',
          prompt: 'Add bilingual seat approval deck',
          submitterNationalId: '1098765432',
          submitterPhone: '+966501234567',
          submitterEmail: 'founder@example.sa',
        },
        expectOutput: (o) => o.queued === true && o.intentId === 'int_golden_01',
        verifyUndo: true,
      },
    ],
  });

  const selectPlanOption = defineTool({
    id: 'workflow.selectOption',
    version: '1.0.0',
    summary: 'Select plan option chip',
    mutates: true,
    ports: defaultPorts,
    policy: { minRole: 'team', requireDryRunBeforeExecute: true, plane: 'plane-2' },
    input: z.object({
      planId: z.string().min(3),
      option: z.enum(['A', 'B']),
    }),
    output: z.object({
      planId: z.string(),
      selectedOption: z.enum(['A', 'B']),
      version: z.number(),
    }),
    async dryRun(input, ctx) {
      const p = (ctx.ports as ReleaseWorkflowPorts | undefined) ?? defaultPorts;
      const prev = p.plans.get(input.planId) ?? null;
      return {
        canExecute: true,
        reversible: true,
        preconditionStateHash: await p.computeStateHash(input),
        diff: { before: prev, after: { planId: input.planId, selectedOption: input.option } },
      };
    },
    async execute(input, ctx) {
      const p = (ctx.ports as ReleaseWorkflowPorts | undefined) ?? defaultPorts;
      const prev = p.plans.get(input.planId) ?? {
        planId: input.planId,
        selectedOption: 'A' as const,
        version: 0,
      };
      const opt: 'A' | 'B' = input.option === 'B' ? 'B' : 'A';
      const next = {
        planId: input.planId,
        selectedOption: opt,
        version: prev.version + 1,
      };
      p.plans.set(input.planId, next);
      return {
        data: next,
        undoPayload: { planId: input.planId, previous: prev },
      };
    },
    async undo(payload: unknown, ctx) {
      const p = (ctx.ports as ReleaseWorkflowPorts | undefined) ?? defaultPorts;
      const { planId, previous } = payload as {
        planId: string;
        previous: { planId: string; selectedOption: 'A' | 'B'; version: number };
      };
      p.plans.set(planId, previous);
    },
    goldenTests: [
      {
        name: 'switches-and-restores-plan-option',
        mockPorts: () => createReleaseWorkflowPorts(),
        input: { planId: 'plan_01', option: 'B' },
        expectOutput: (o) => o.selectedOption === 'B' && o.version === 2,
        verifyUndo: true,
      },
    ],
  });

  const switchLens = defineTool({
    id: 'workflow.switchLens',
    version: '1.0.0',
    summary: 'Switch role lens',
    mutates: true,
    ports: defaultPorts,
    policy: { minRole: 'user', requireDryRunBeforeExecute: true, plane: 'plane-3' },
    input: z.object({
      roleLens: z.enum(['admin', 'team', 'user', 'auditor']),
    }),
    output: z.object({
      activeLens: z.enum(['admin', 'team', 'user', 'auditor']),
    }),
    async dryRun(input, ctx) {
      const p = (ctx.ports as ReleaseWorkflowPorts | undefined) ?? defaultPorts;
      return {
        canExecute: true,
        reversible: true,
        preconditionStateHash: await p.computeStateHash(input),
        diff: { before: { activeLens: p.lenses.active }, after: { activeLens: input.roleLens } },
      };
    },
    async execute(input, ctx) {
      const p = (ctx.ports as ReleaseWorkflowPorts | undefined) ?? defaultPorts;
      const prev = p.lenses.active;
      const nextLens = input.roleLens as 'admin' | 'team' | 'user' | 'auditor';
      p.lenses.active = nextLens;
      return {
        data: { activeLens: p.lenses.active },
        undoPayload: { prev },
      };
    },
    async undo(payload: unknown, ctx) {
      const p = (ctx.ports as ReleaseWorkflowPorts | undefined) ?? defaultPorts;
      p.lenses.active = (payload as { prev: 'admin' | 'team' | 'user' | 'auditor' }).prev;
    },
    goldenTests: [
      {
        name: 'switches-and-restores-workflow-lens',
        mockPorts: () => createReleaseWorkflowPorts(),
        input: { roleLens: 'auditor' },
        expectOutput: (o) => o.activeLens === 'auditor',
        verifyUndo: true,
      },
    ],
  });

  const applyRelease = defineTool({
    id: 'workflow.applyRelease',
    version: '1.0.0',
    summary: 'Apply verified release',
    mutates: true,
    ports: defaultPorts,
    policy: { minRole: 'admin', requireDryRunBeforeExecute: true, plane: 'plane-2' },
    input: z.object({
      releaseId: z.string().min(3),
      planId: z.string().min(3),
    }),
    output: z.object({
      releaseId: z.string(),
      status: z.literal('APPLIED'),
    }),
    async dryRun(input, ctx) {
      const p = (ctx.ports as ReleaseWorkflowPorts | undefined) ?? defaultPorts;
      return {
        canExecute: true,
        reversible: true,
        preconditionStateHash: await p.computeStateHash(input),
        diff: { before: null, after: { releaseId: input.releaseId, status: 'APPLIED' } },
      };
    },
    async execute(input, ctx) {
      const p = (ctx.ports as ReleaseWorkflowPorts | undefined) ?? defaultPorts;
      p.releases.set(input.releaseId, {
        releaseId: input.releaseId,
        planId: input.planId,
        status: 'APPLIED',
      });
      return {
        data: { releaseId: input.releaseId, status: 'APPLIED' as const },
        undoPayload: { releaseId: input.releaseId },
      };
    },
    async undo(payload: unknown, ctx) {
      const p = (ctx.ports as ReleaseWorkflowPorts | undefined) ?? defaultPorts;
      p.releases.delete((payload as { releaseId: string }).releaseId);
    },
    goldenTests: [
      {
        name: 'applies-and-rolls-back-release',
        mockPorts: () => createReleaseWorkflowPorts(),
        input: { releaseId: 'rel_01', planId: 'plan_01' },
        expectOutput: (o) => o.status === 'APPLIED',
        verifyUndo: true,
      },
    ],
  });

  const exportTimeline = defineTool({
    id: 'workflow.exportTimeline',
    version: '1.0.0',
    summary: 'Export receipt counts',
    mutates: false,
    ports: defaultPorts,
    policy: { minRole: 'auditor', plane: 'plane-3' },
    input: z.object({ tenantScope: z.string().min(2) }),
    output: z.object({
      intentsCount: z.number(),
      plansCount: z.number(),
      releasesCount: z.number(),
    }),
    async execute(_input, ctx) {
      const p = (ctx.ports as ReleaseWorkflowPorts | undefined) ?? defaultPorts;
      return {
        data: {
          intentsCount: p.intents.size,
          plansCount: p.plans.size,
          releasesCount: p.releases.size,
        },
      };
    },
    goldenTests: [
      {
        name: 'exports-auditor-safe-timeline-counts',
        mockPorts: () => createReleaseWorkflowPorts(),
        input: { tenantScope: 'riyadh-hq' },
        expectOutput: (o) => o.plansCount === 1 && o.intentsCount === 0,
      },
    ],
  });

  return [
    submitIntent as unknown as ToolDefinition<any, any, ReleaseWorkflowPorts>,
    selectPlanOption as unknown as ToolDefinition<any, any, ReleaseWorkflowPorts>,
    switchLens as unknown as ToolDefinition<any, any, ReleaseWorkflowPorts>,
    applyRelease as unknown as ToolDefinition<any, any, ReleaseWorkflowPorts>,
    exportTimeline as unknown as ToolDefinition<any, any, ReleaseWorkflowPorts>,
  ];
}

function ensureTarballsPresent(): { count: number; totalBytes: number } {
  const missing = REQUIRED_STABLE_TARBALLS.filter(
    (name) => !fs.existsSync(path.join(TARBALLS_DIR, name))
  );
  if (missing.length > 0) {
    execFileSync(
      process.execPath,
      [path.join(REPO_ROOT, 'scripts', 'pack-release.mjs'), '--skip-build'],
      { cwd: REPO_ROOT, stdio: 'pipe' }
    );
  }
  let totalBytes = 0;
  for (const name of REQUIRED_STABLE_TARBALLS) {
    const full = path.join(TARBALLS_DIR, name);
    if (!fs.existsSync(full)) {
      throw new Error(`Missing required packed tarball: ${full}`);
    }
    totalBytes += fs.statSync(full).size;
  }
  return { count: REQUIRED_STABLE_TARBALLS.length, totalBytes };
}

async function runPartAScale50Benchmark(): Promise<Scale50Telemetry> {
  return withTempBenchDir(async (tempDir) => {
    const zatcaPorts = zatcaSlice.createMockPorts();
    const evtPorts = createGoldenMockEventPorts('with-event');
    const taskPorts = createGoldenMockTaskPorts('with-backlog-15');
    const entPorts = createSeededEnterprisePorts(':memory:');
    const workflowPorts = createReleaseWorkflowPorts();

    const zatca5 = (zatcaSlice.ZATCA_DOMAIN_TOOLS as unknown as ToolDefinition[]).map((t) => ({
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
    const ent30 = (buildEnterprise30Tools('b2-greenfield') as unknown as ToolDefinition[]).map(
      (t) => ({
        ...t,
        ports: entPorts,
      })
    );
    const workflow5 = buildReleaseWorkflow5Tools(workflowPorts) as unknown as ToolDefinition[];

    const fiftyTools: ToolDefinition[] = [...zatca5, ...event5, ...task5, ...ent30, ...workflow5];
    const totalGoldenTestsExecutedAtBoot = fiftyTools.reduce(
      (sum, t) => sum + (t.goldenTests?.length ?? 0),
      0
    );

    // 1. Cold-boot ToolRegistry + 100% goldenTests verification across all 50 tools
    const tBoot0 = performance.now();
    const registry = new ToolRegistry();
    for (const tool of fiftyTools) {
      await registry.registerTool(tool);
    }
    const coldBootRegistry50ToolsMs = Number((performance.now() - tBoot0).toFixed(3));

    // 2. Cold-boot createRuntime() + SqliteWalUndoLedger on disk
    const sqliteDbPath = path.join(tempDir, 'scale50-ledger.db');
    const secret = createCsprngSecretHex();
    const tRt0 = performance.now();
    const sqliteLedger = new SqliteWalUndoLedger({ dbPath: sqliteDbPath });
    const runtime = createRuntime({
      registry,
      undoLedger: sqliteLedger,
      piiVault: new PiiSessionVault(secret),
      systemSecret: secret,
      crypto: new NodeCryptoProvider(),
      recipient: 'ai',
    });
    const sqliteJournalMode = sqliteLedger.getJournalMode().toLowerCase();
    const coldBootRuntimeAndSqliteWalMs = Number((performance.now() - tRt0).toFixed(3));

    try {
      // 3. Zone A 50-tool compact catalog vs 50-tool raw JSON Schema & OpenAPI 3.1 prompt cost
      let maxZoneATokensPerTool = 0;
      for (const tool of fiftyTools) {
        const entryTok = estimateTokenCount(toCompactCatalogEntry(tool));
        if (entryTok > maxZoneATokensPerTool) {
          maxZoneATokensPerTool = entryTok;
        }
      }
      const zoneA50CatalogTokens = estimateTokenCount(toCompactCatalog(registry));
      const rawJsonSchema50ToolsTokens = estimateTokenCount(
        JSON.stringify(fiftyTools.map((t) => toToolJsonSchema(t)))
      );
      const rawOpenApi50ToolsTokens = estimateTokenCount(
        JSON.stringify(generateOpenApiSpec(runtime, { basePath: '/taac' }))
      );
      const pct = (base: number, next: number): number =>
        Number((((base - next) / base) * 100).toFixed(2));

      // 4. Zone B single-tool hydration latency (p50/p95 across all 50 tools) + strict OpenAI check
      const hydrationSamplesMs: number[] = [];
      let maxZoneBHydratedTokens = 0;
      let strictOpenAiSchemasCompiledCount = 0;

      for (const tool of fiftyTools) {
        const tHyd0 = performance.now();
        const hydrated = resolveDeferredTool(registry, tool.id);
        hydrationSamplesMs.push(performance.now() - tHyd0);

        const tok = estimateTokenCount(JSON.stringify(hydrated));
        if (tok > maxZoneBHydratedTokens) {
          maxZoneBHydratedTokens = tok;
        }
        const zbh = toZoneBHydrationSchema(tool);
        const strictSchema = toStrictOpenAiToolSchema(tool);
        if (zbh.grammar_lazy && strictSchema.function.strict === true) {
          strictOpenAiSchemasCompiledCount += 1;
        }
      }
      const zoneBHydrationLatencyMs = computeLatencyStats(hydrationSamplesMs);

      // 5. SQLite WAL full dryRun -> execute -> undo cycle latency (50 iterations) + 0.0 B disk PII check
      const rawSecrets = ['1077665544', '+966504433221', 'workflow.exec@example.sa'];
      const walCycleSamplesMs: number[] = [];

      for (let i = 0; i < 50; i++) {
        const intentId = `int_wal_${String(i).padStart(3, '0')}`;
        const input = {
          intentId,
          prompt: `Add bilingual approval card #${i}`,
          submitterNationalId: rawSecrets[0]!,
          submitterPhone: rawSecrets[1]!,
          submitterEmail: rawSecrets[2]!,
        };
        const ctx: ExtendedToolContext = {
          tenantId: 'tenant-scale50',
          callerId: 'founder-01',
          callerRole: 'team',
          recipient: 'ai',
          idempotencyKey: `scale50-idem-${i}`,
          ports: workflowPorts,
          computeStateHash: (inp) => workflowPorts.computeStateHash(inp),
          nowIso: () => new Date().toISOString(),
          nowMs: () => Date.now(),
        };

        const tCyc0 = performance.now();
        const dry = await runtime.dryRun('workflow.submitIntent', ctx, input);
        const exec = await runtime.execute(
          'workflow.submitIntent',
          { ...ctx, dryRunApprovalToken: dry.dryRunApprovalToken },
          input
        );
        await runtime.undo(exec.undoToken!, { context: ctx });
        walCycleSamplesMs.push(performance.now() - tCyc0);
      }

      const sqliteWalDryRunExecuteUndoLatencyMs = computeLatencyStats(walCycleSamplesMs);

      // Inspect raw SQLite database & WAL files on disk to verify 0.0 B raw citizen PII
      let sqliteWalDiskPiiLeakBytes = 0;
      for (const suffix of ['', '-wal', '-shm']) {
        const candidate = `${sqliteDbPath}${suffix}`;
        if (fs.existsSync(candidate)) {
          const rawLatin1 = fs.readFileSync(candidate).toString('latin1');
          sqliteWalDiskPiiLeakBytes += countRawPiiLeakBytes(rawLatin1, rawSecrets).leakedBytes;
        }
      }

      return {
        totalToolsRegistered: registry.listTools().length,
        distinctDomainsCount: 5,
        totalGoldenTestsExecutedAtBoot,
        coldBootRegistry50ToolsMs,
        coldBootRuntimeAndSqliteWalMs,
        sqliteJournalMode,
        zoneA50CatalogTokens,
        maxZoneATokensPerTool,
        rawJsonSchema50ToolsTokens,
        rawOpenApi50ToolsTokens,
        staticReductionVsJsonSchemaPct: pct(rawJsonSchema50ToolsTokens, zoneA50CatalogTokens),
        staticReductionVsOpenApiPct: pct(rawOpenApi50ToolsTokens, zoneA50CatalogTokens),
        zoneBHydrationLatencyMs,
        maxZoneBHydratedTokens,
        strictOpenAiSchemasCompiledCount,
        sqliteWalDryRunExecuteUndoLatencyMs,
        sqliteWalDiskPiiLeakBytes,
      };
    } finally {
      entPorts.store.close();
      await sqliteLedger.close();
    }
  }, 'j-taac-scale50-');
}

async function runPartBExternalConsumerSmoke(): Promise<ExternalConsumerSmokeResult> {
  const { count: tarballsVerifiedCount, totalBytes: tarballsTotalBytes } = ensureTarballsPresent();

  const pnpmStoreDir = execFileSync('pnpm', ['store', 'path'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
  }).trim();

  return withTempBenchDir(async (tempRoot) => {
    // Mirror exact sibling directory geometry (`../J-TaaC/.tarballs` & `../../../J-TaaC/.tarballs`)
    const siblingTaacDir = path.join(tempRoot, 'J-TaaC');
    fs.mkdirSync(siblingTaacDir, { recursive: true });
    fs.symlinkSync(TARBALLS_DIR, path.join(siblingTaacDir, '.tarballs'), 'dir');

    const rootPkgJson = JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8')
    ) as { license?: string };
    const activeWorkspaceLicense =
      rootPkgJson.license === 'Apache-2.0' ? 'Apache-2.0' : 'UNLICENSED';

    const consumerRepo = path.join(tempRoot, 'J-TaaC-External-Consumer');
    const coreDir = path.join(consumerRepo, 'packages', 'consumer-core');
    const hostDir = path.join(consumerRepo, 'packages', 'consumer-host');
    fs.mkdirSync(coreDir, { recursive: true });
    fs.mkdirSync(hostDir, { recursive: true });

    const manifestPath = path.join(TARBALLS_DIR, 'manifest.json');
    const manifestData = fs.existsSync(manifestPath)
      ? (JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
          externalPnpmConfig?: {
            pnpmWorkspaceYaml?: {
              offlineLockfileOverrides?: Record<string, string>;
            };
          };
        })
      : {};
    const offlineLockfileOverrides =
      manifestData.externalPnpmConfig?.pnpmWorkspaceYaml?.offlineLockfileOverrides ?? {};
    const compareSemverDesc = (a: string, b: string): number => {
      const [coreA = '', preA = ''] = a.split('-', 2);
      const [coreB = '', preB = ''] = b.split('-', 2);
      const pa = coreA.split('.').map((n) => Number.parseInt(n, 10) || 0);
      const pb = coreB.split('.').map((n) => Number.parseInt(n, 10) || 0);
      for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
        const diff = (pb[i] ?? 0) - (pa[i] ?? 0);
        if (diff !== 0) return diff;
      }
      if ((preA.length === 0) !== (preB.length === 0)) {
        return preA.length === 0 ? -1 : 1;
      }
      return b.localeCompare(a);
    };
    const pickOfflineOverrideVersion = (pkgName: string, fallback: string): string => {
      const exact = offlineLockfileOverrides[pkgName];
      if (typeof exact === 'string' && exact.length > 0) {
        return exact;
      }
      const prefix = `${pkgName}@`;
      const matches = Object.entries(offlineLockfileOverrides)
        .filter(([key, value]) => key.startsWith(prefix) && typeof value === 'string' && value.length > 0)
        .map(([, value]) => value)
        .sort(compareSemverDesc);
      return matches[0] ?? fallback;
    };
    const mergedConsumerOverrides: Record<string, string> = {
      ...offlineLockfileOverrides,
      '@j-tech-sa/taac': 'file:../J-TaaC/.tarballs/j-tech-sa-taac.tgz',
      '@j-tech-sa/taac-http': 'file:../J-TaaC/.tarballs/j-tech-sa-taac-http.tgz',
      '@j-tech-sa/taac-mcp': 'file:../J-TaaC/.tarballs/j-tech-sa-taac-mcp.tgz',
      '@j-tech-sa/taac-ui': 'file:../J-TaaC/.tarballs/j-tech-sa-taac-ui.tgz',
      '@j-tech-sa/taac-j-agent': 'file:../J-TaaC/.tarballs/j-tech-sa-taac-j-agent.tgz',
    };

    const workspaceYaml = [
      'packages:',
      "  - 'packages/*'",
      '',
      'nodeLinker: isolated',
      'packageImportMethod: clone-or-copy',
      'verifyDepsBeforeRun: false',
      'blockExoticSubdeps: true',
      'minimumReleaseAge: 0',
      '',
      'overrides:',
      ...Object.entries(mergedConsumerOverrides).map(([k, v]) => `  '${k}': '${v}'`),
      '',
    ].join('\n');
    fs.writeFileSync(path.join(consumerRepo, 'pnpm-workspace.yaml'), workspaceYaml, 'utf8');

    const rootPkg = {
      name: '@j-tech-sa/external-consumer-smoke',
      version: '0.1.0',
      private: true,
      license: activeWorkspaceLicense,
      type: 'module',
    };
    fs.writeFileSync(
      path.join(consumerRepo, 'package.json'),
      JSON.stringify(rootPkg, null, 2),
      'utf8'
    );

    // Subpackage 1: `packages/consumer-core` (isomorphic `@j-tech-sa/taac` + `@j-tech-sa/taac-ui`)
    const consumerCorePkg = {
      name: '@j-tech-sa/consumer-core',
      version: '0.1.0',
      private: true,
      license: activeWorkspaceLicense,
      type: 'module',
      main: './index.mjs',
      dependencies: {
        '@j-tech-sa/taac': 'file:../../../J-TaaC/.tarballs/j-tech-sa-taac.tgz',
        '@j-tech-sa/taac-ui': 'file:../../../J-TaaC/.tarballs/j-tech-sa-taac-ui.tgz',
        react: pickOfflineOverrideVersion('react', '19.3.1'),
        'react-dom': pickOfflineOverrideVersion('react-dom', '19.3.1'),
        'solid-js': pickOfflineOverrideVersion('solid-js', '1.9.21'),
        zod: pickOfflineOverrideVersion('zod', '4.6.7'),
      },
    };
    fs.writeFileSync(
      path.join(coreDir, 'package.json'),
      JSON.stringify(consumerCorePkg, null, 2),
      'utf8'
    );

    const consumerCoreMjs = `
import { z } from 'zod';
import {
  defineTool,
  pii,
  toUiFormDescriptor,
  toCompactCatalogEntry,
  toStrictOpenAiToolSchema,
} from '@j-tech-sa/taac';
import {
  NEUTRAL_THEME,
  DEFAULT_TAAC_THEME,
  PRESET_THEMES,
  toTaacThemeCssVars,
  JTECH_THEME,
  maskPii,
  createToolFormController,
} from '@j-tech-sa/taac-ui';
import { ToolActionForm as SolidToolActionForm } from '@j-tech-sa/taac-ui/solid';
import { ToolActionForm as ReactToolActionForm } from '@j-tech-sa/taac-ui/react';

export function createSmokePorts() {
  const bookings = new Map();
  return {
    bookings,
    async computeStateHash(input) {
      return JSON.stringify({ input, bookings: [...bookings.entries()] });
    },
  };
}

export const smokeDefaultPorts = createSmokePorts();

export const smokeBookingTool = defineTool({
  id: 'smoke.reserveDeck',
  version: '1.0.0',
  summary: 'Reserve paired venue seat',
  mutates: true,
  ports: smokeDefaultPorts,
  policy: { minRole: 'team', requireDryRunBeforeExecute: true, plane: 'plane-2' },
  input: z.object({
    bookingId: z.string().min(3),
    nationalId: pii(z.string().regex(/^[12]\\d{9}$/), { category: 'saudi_national_id' }),
  }),
  output: z.object({
    bookingId: z.string(),
    reserved: z.boolean(),
    nationalId: pii(z.string(), { category: 'saudi_national_id' }),
  }),
  async dryRun(input, ctx) {
    const p = ctx.ports ?? smokeDefaultPorts;
    return {
      before: p.bookings.get(input.bookingId) ?? null,
      after: { bookingId: input.bookingId, reserved: true },
      affectedRecords: 1,
      riskLevel: 'low',
      reversible: true,
    };
  },
  async execute(input, ctx) {
    const p = ctx.ports ?? smokeDefaultPorts;
    p.bookings.set(input.bookingId, { bookingId: input.bookingId, nationalId: input.nationalId });
    return {
      data: { bookingId: input.bookingId, reserved: true, nationalId: input.nationalId },
      undoPayload: { bookingId: input.bookingId },
    };
  },
  async undo(payload, ctx) {
    const p = ctx.ports ?? smokeDefaultPorts;
    p.bookings.delete(payload.bookingId);
  },
  goldenTests: [
    {
      name: 'reserves-and-undoes-paired-seat',
      mockPorts: () => createSmokePorts(),
      input: { bookingId: 'bk_01', nationalId: '1088887777' },
      expectOutput: (o) => o.reserved === true,
      verifyUndo: true,
    },
  ],
});

export function verifyBrowserSafeExports() {
  const formDesc = toUiFormDescriptor(smokeBookingTool);
  const compact = toCompactCatalogEntry(smokeBookingTool);
  const strictSchema = toStrictOpenAiToolSchema(smokeBookingTool);
  const masked = maskPii('1088887777', 'saudi_national_id');
  const hasUiExports =
    typeof createToolFormController === 'function' &&
    typeof SolidToolActionForm === 'function' &&
    typeof ReactToolActionForm === 'function' &&
    DEFAULT_TAAC_THEME === NEUTRAL_THEME &&
    PRESET_THEMES.neutral === NEUTRAL_THEME &&
    PRESET_THEMES.jtech === JTECH_THEME &&
    NEUTRAL_THEME.colors.neutralVoidDark === '#F8FAFC' &&
    toTaacThemeCssVars().includes('var(--jt-bg, var(--jd-bg, #F8FAFC))') &&
    JTECH_THEME.colors.neutralVoidDark === '#000000';
  return {
    formFieldsCount: formDesc.fields.length,
    compactEntry: compact,
    strictMode: strictSchema.function.strict === true,
    maskedValid: masked.includes('*') && !masked.includes('1088887777'),
    hasUiExports,
  };
}
`;
    fs.writeFileSync(path.join(coreDir, 'index.mjs'), consumerCoreMjs, 'utf8');

    // Subpackage 2: `packages/consumer-host` (`@j-tech-sa/taac/node`, `-http`, `-mcp`, `-j-agent`)
    const consumerHostPkg = {
      name: '@j-tech-sa/consumer-host',
      version: '0.1.0',
      private: true,
      license: activeWorkspaceLicense,
      type: 'module',
      dependencies: {
        '@j-tech-sa/consumer-core': 'workspace:*',
        '@j-tech-sa/taac': 'file:../../../J-TaaC/.tarballs/j-tech-sa-taac.tgz',
        '@j-tech-sa/taac-http': 'file:../../../J-TaaC/.tarballs/j-tech-sa-taac-http.tgz',
        '@j-tech-sa/taac-mcp': 'file:../../../J-TaaC/.tarballs/j-tech-sa-taac-mcp.tgz',
        '@j-tech-sa/taac-j-agent': 'file:../../../J-TaaC/.tarballs/j-tech-sa-taac-j-agent.tgz',
        hono: pickOfflineOverrideVersion('hono', '4.13.28'),
        zod: pickOfflineOverrideVersion('zod', '4.6.7'),
      },
    };
    fs.writeFileSync(
      path.join(hostDir, 'package.json'),
      JSON.stringify(consumerHostPkg, null, 2),
      'utf8'
    );

    const smokeRunnerMjs = `
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import {
  smokeBookingTool,
  createSmokePorts,
  verifyBrowserSafeExports,
} from '@j-tech-sa/consumer-core';
import {
  ToolRegistry,
  createRuntime,
  SqliteWalUndoLedger,
  NodeCryptoProvider,
  PiiSessionVault,
} from '@j-tech-sa/taac/node';
import { createHttpAdapter, generateOpenApiSpec } from '@j-tech-sa/taac-http';
import { createMcpAdapter } from '@j-tech-sa/taac-mcp';
import {
  ResidentServer,
  ResidentClient,
  resolveTaacAppSocketPath,
  resolveJAgentResidentSocketPath,
  createSignedSessionEnvelopeSync,
  createJAgentSessionEnvelopeSync,
} from '@j-tech-sa/taac-j-agent';

const runtimeTempDir = process.argv[2];
const secret = randomBytes(32).toString('hex');
const ports = createSmokePorts();
const dbPath = path.join(runtimeTempDir, 'consumer-smoke.db');
const ledger = new SqliteWalUndoLedger({ dbPath });

const registry = new ToolRegistry();
await registry.registerTool({ ...smokeBookingTool, ports });

const runtime = createRuntime({
  registry,
  undoLedger: ledger,
  piiVault: new PiiSessionVault(secret),
  systemSecret: secret,
  crypto: new NodeCryptoProvider(),
  recipient: 'uds',
});

const browserCheck = verifyBrowserSafeExports();
const mcpAdapter = createMcpAdapter(runtime, {
  mode: 'progressive',
  contextFactory: () => ({
    tenantId: 'smoke-tenant',
    callerId: 'mcp-op',
    callerRole: 'team',
    recipient: 'mcp',
    ports,
    computeStateHash: (inp) => ports.computeStateHash(inp),
  }),
});
const openApi = generateOpenApiSpec(runtime, { basePath: '/taac' });

// 1. Default HTTP adapter (no contextFactory) blocks unauthenticated mutating call (403)
const defaultHttp = createHttpAdapter(runtime, { basePath: '/taac' });
const unauthResp = await defaultHttp.request('/taac/tools/smoke.reserveDeck/execute', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ bookingId: 'bk_unauth', nationalId: '1099112233' }),
});
const httpUnauthenticatedBlocked403 = unauthResp.status === 403;

// 2. Authoritative contextFactory HTTP dryRun -> execute -> undo
const authHttp = createHttpAdapter(runtime, {
  basePath: '/taac',
  contextFactory: (c) => ({
    tenantId: 'smoke-tenant',
    callerId: 'http-op',
    callerRole: c.req.header('x-verified-role') ?? 'team',
    recipient: 'ai',
    ports,
    computeStateHash: (inp) => ports.computeStateHash(inp),
  }),
});
const httpDryRes = await (
  await authHttp.request('/taac/tools/smoke.reserveDeck/dry-run', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-verified-role': 'team' },
    body: JSON.stringify({ bookingId: 'bk_http_1', nationalId: '1099112233' }),
  })
).json();
const httpExecRes = await (
  await authHttp.request('/taac/tools/smoke.reserveDeck/execute', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-verified-role': 'team',
      'x-idempotency-key': 'http-idem-1',
      'x-dryrun-approval-token': httpDryRes.dryRunApprovalToken,
    },
    body: JSON.stringify({ bookingId: 'bk_http_1', nationalId: '1099112233' }),
  })
).json();
const httpUndoRes = await authHttp.request('/taac/undo', {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'x-verified-role': 'team' },
  body: JSON.stringify({ undoToken: httpExecRes.undoToken }),
});
const httpContextFactoryExecuteUndoPassed =
  httpUndoRes.status === 200 && ports.bookings.size === 0;

// 3. Mode 0660 UDS: test BOTH flat J-TaaC envelope and nested J-Agent v:1 envelope
const appSock = resolveTaacAppSocketPath('taac-app-smoke', runtimeTempDir);
const hostSock = resolveJAgentResidentSocketPath(runtimeTempDir);
const forwardAndReverseSocketsDistinct = appSock !== hostSock;

const udsServer = new ResidentServer({
  runtime,
  socketPath: appSock,
  secret,
  contextOverrides: {
    ports,
    computeStateHash: (inp) => ports.computeStateHash(inp),
  },
});
await udsServer.start();
const udsClient = new ResidentClient({ socketPath: appSock, timeoutMs: 5000 });

let udsModeOctal = '';
let udsFlatDryRunExecuteUndoPassed = false;
let udsNestedJAgentV1Passed = false;
const rawPiiNid = '1099112233';
let outboundPayloads = [httpExecRes];

try {
  udsModeOctal = '0' + (fs.statSync(appSock).mode & 0o777).toString(8);
  const now = Date.now();

  // (a) Flat J-TaaC ResidentIpcMessage cycle
  const flatEnv1 = createSignedSessionEnvelopeSync(
    {
      sessionId: 'uds-smoke-1',
      tenantId: 'smoke-tenant',
      callerId: 'ja-op',
      callerRole: 'team',
      plane: 'plane-2',
      iat: now,
      exp: now + 60_000,
      nonce: 'flat-n1',
    },
    secret
  );
  const flatDry = await udsClient.send({
    id: 'm1',
    type: 'dispatch',
    action: 'dryRun',
    toolId: 'smoke.reserveDeck',
    plane: 'plane-2',
    args: { bookingId: 'bk_uds_1', nationalId: rawPiiNid },
    envelope: flatEnv1,
  });
  const flatEnv2 = createSignedSessionEnvelopeSync(
    {
      sessionId: 'uds-smoke-1',
      tenantId: 'smoke-tenant',
      callerId: 'ja-op',
      callerRole: 'team',
      plane: 'plane-2',
      iat: now,
      exp: now + 60_000,
      nonce: 'flat-n2',
    },
    secret
  );
  const flatExec = await udsClient.send({
    id: 'm2',
    type: 'dispatch',
    action: 'execute',
    toolId: 'smoke.reserveDeck',
    plane: 'plane-2',
    args: { bookingId: 'bk_uds_1', nationalId: rawPiiNid },
    dryRunApprovalToken: flatDry.result.dryRunApprovalToken,
    idempotencyKey: 'uds-idem-1',
    envelope: flatEnv2,
  });
  outboundPayloads.push(flatExec);

  const flatEnv3 = createSignedSessionEnvelopeSync(
    {
      sessionId: 'uds-smoke-1',
      tenantId: 'smoke-tenant',
      callerId: 'ja-op',
      callerRole: 'team',
      plane: 'plane-2',
      iat: now,
      exp: now + 60_000,
      nonce: 'flat-n3',
    },
    secret
  );
  const flatUndo = await udsClient.send({
    id: 'm3',
    type: 'dispatch',
    action: 'undo',
    toolId: 'smoke.reserveDeck',
    plane: 'plane-2',
    undoToken: flatExec.result.undoToken,
    envelope: flatEnv3,
  });
  udsFlatDryRunExecuteUndoPassed = flatUndo.status === 'ok' && ports.bookings.size === 0;

  // (b) Nested J-Agent v:1 envelope dispatch (catalog / dryRun)
  const nestedEnv = createJAgentSessionEnvelopeSync(
    {
      v: 1,
      sessionId: 'ja-v1-sess',
      userId: 'ja-v1-op',
      userRole: 'team',
      tenantId: 'smoke-tenant',
      plane: 'plane-2',
      iat: now,
      exp: now + 60_000,
      nonce: 'nested-n1',
    },
    secret
  );
  const nestedRes = await udsClient.send({
    id: 'm4',
    type: 'dispatch',
    payload: {
      actionId: 'smoke.reserveDeck',
      phase: 'dryRun',
      args: { bookingId: 'bk_uds_v1', nationalId: rawPiiNid },
      plane: 'plane-2',
      session: nestedEnv,
    },
  });
  udsNestedJAgentV1Passed = nestedRes.status === 'ok' && nestedRes.ok === true;
} finally {
  await udsClient.close();
  await udsServer.close();
  await mcpAdapter.close();
  await ledger.close();
}

let leaked = JSON.stringify(outboundPayloads).includes(rawPiiNid) ? rawPiiNid.length : 0;
for (const suffix of ['', '-wal', '-shm']) {
  const f = dbPath + suffix;
  if (fs.existsSync(f) && fs.readFileSync(f).toString('latin1').includes(rawPiiNid)) {
    leaked += rawPiiNid.length;
  }
}

const entrypointsVerified = [
  '@j-tech-sa/taac',
  '@j-tech-sa/taac/node',
  '@j-tech-sa/taac-http',
  '@j-tech-sa/taac-mcp',
  '@j-tech-sa/taac-ui',
  '@j-tech-sa/taac-j-agent',
];

console.log(
  JSON.stringify({
    all6EntrypointsImported:
      browserCheck.hasUiExports &&
      browserCheck.maskedValid &&
      browserCheck.strictMode &&
      Object.keys(openApi.paths ?? {}).length > 0,
    entrypointsVerified,
    udsModeOctal,
    forwardAndReverseSocketsDistinct,
    udsFlatDryRunExecuteUndoPassed,
    udsNestedJAgentV1Passed,
    httpContextFactoryExecuteUndoPassed,
    httpUnauthenticatedBlocked403,
    outboundAndSqlitePiiLeakBytes: leaked,
  })
);
`;
    fs.writeFileSync(path.join(hostDir, 'smoke.mjs'), smokeRunnerMjs, 'utf8');

    // Run `pnpm install --offline --ignore-scripts` inside the isolated temp workspace
    const runConsumerPnpmInstall = (): void => {
      execFileSync(
        'pnpm',
        ['install', '--offline', '--ignore-scripts', '--store-dir', pnpmStoreDir],
        {
          cwd: consumerRepo,
          encoding: 'utf8',
          stdio: 'pipe',
          env: { ...process.env, CI: 'true' },
        }
      );
    };
    const tInst0 = performance.now();
    try {
      runConsumerPnpmInstall();
    } catch (err: unknown) {
      const execErr = err as { message?: string; stdout?: unknown; stderr?: unknown };
      const combined = [execErr?.message, execErr?.stdout, execErr?.stderr]
        .map((v) => (v == null ? '' : String(v)))
        .join('\n');
      throw new Error(`Consumer pnpm install --offline failed:\n${combined}`);
    }
    const pnpmInstallDurationMs = Number((performance.now() - tInst0).toFixed(2));

    // Verify `pnpm-lock.yaml` resolved all `@j-tech-sa/taac*` packages strictly via `file:` tarballs (`0` registry fetches)
    const lockText = fs.readFileSync(path.join(consumerRepo, 'pnpm-lock.yaml'), 'utf8');
    const zeroRegistryFetchForJTech =
      lockText.includes('j-tech-sa-taac.tgz') &&
      lockText.includes('j-tech-sa-taac-http.tgz') &&
      lockText.includes('j-tech-sa-taac-mcp.tgz') &&
      lockText.includes('j-tech-sa-taac-ui.tgz') &&
      lockText.includes('j-tech-sa-taac-j-agent.tgz');

    // Verify isolated nodeLinker layout (`packages/consumer-host/node_modules/@j-tech-sa/taac-j-agent` exists)
    const isolatedNodeLinkerVerified = fs.existsSync(
      path.join(hostDir, 'node_modules', '@j-tech-sa', 'taac-j-agent', 'package.json')
    );

    // Run the external consumer ESM smoke script!
    const runtimeSockDir = path.join(tempRoot, 'sock');
    fs.mkdirSync(runtimeSockDir, { recursive: true });
    const tSmoke0 = performance.now();
    const smokeStdout = execFileSync(process.execPath, ['smoke.mjs', runtimeSockDir], {
      cwd: hostDir,
      encoding: 'utf8',
    });
    const consumerSmokeDurationMs = Number((performance.now() - tSmoke0).toFixed(2));
    const parsed = JSON.parse(smokeStdout.trim()) as {
      all6EntrypointsImported: boolean;
      entrypointsVerified: string[];
      udsModeOctal: string;
      forwardAndReverseSocketsDistinct: boolean;
      udsFlatDryRunExecuteUndoPassed: boolean;
      udsNestedJAgentV1Passed: boolean;
      httpContextFactoryExecuteUndoPassed: boolean;
      httpUnauthenticatedBlocked403: boolean;
      outboundAndSqlitePiiLeakBytes: number;
    };

    return {
      tarballsVerifiedCount,
      tarballsTotalBytes,
      pnpmInstallDurationMs,
      consumerSmokeDurationMs,
      isolatedNodeLinkerVerified,
      zeroRegistryFetchForJTech,
      entrypointsVerified: parsed.entrypointsVerified,
      all6EntrypointsImported: parsed.all6EntrypointsImported,
      udsModeOctal: parsed.udsModeOctal,
      forwardAndReverseSocketsDistinct: parsed.forwardAndReverseSocketsDistinct,
      udsFlatDryRunExecuteUndoPassed: parsed.udsFlatDryRunExecuteUndoPassed,
      udsNestedJAgentV1Passed: parsed.udsNestedJAgentV1Passed,
      httpContextFactoryExecuteUndoPassed: parsed.httpContextFactoryExecuteUndoPassed,
      httpUnauthenticatedBlocked403: parsed.httpUnauthenticatedBlocked403,
      outboundAndSqlitePiiLeakBytes: parsed.outboundAndSqlitePiiLeakBytes,
    };
  }, 'j-taac-ext-link-');
}

export async function runScaleAndLinkBench(): Promise<ScaleAndLinkBenchReport> {
  const scale50 = await runPartAScale50Benchmark();
  const externalLink = await runPartBExternalConsumerSmoke();

  const allInvariantsPassed =
    scale50.totalToolsRegistered === 50 &&
    scale50.totalGoldenTestsExecutedAtBoot >= 50 &&
    scale50.sqliteJournalMode === 'wal' &&
    scale50.zoneA50CatalogTokens <= 750 &&
    scale50.maxZoneATokensPerTool <= 15 &&
    scale50.maxZoneBHydratedTokens <= 850 &&
    scale50.strictOpenAiSchemasCompiledCount === 50 &&
    scale50.sqliteWalDiskPiiLeakBytes === 0 &&
    externalLink.tarballsVerifiedCount === 5 &&
    externalLink.isolatedNodeLinkerVerified &&
    externalLink.zeroRegistryFetchForJTech &&
    externalLink.all6EntrypointsImported &&
    externalLink.udsModeOctal === '0660' &&
    externalLink.forwardAndReverseSocketsDistinct &&
    externalLink.udsFlatDryRunExecuteUndoPassed &&
    externalLink.udsNestedJAgentV1Passed &&
    externalLink.httpContextFactoryExecuteUndoPassed &&
    externalLink.httpUnauthenticatedBlocked403 &&
    externalLink.outboundAndSqlitePiiLeakBytes === 0;

  return {
    evaluatedAtIso: new Date().toISOString(),
    scale50,
    externalLink,
    allInvariantsPassed,
  };
}

const isMain =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const report = await runScaleAndLinkBench();
  console.log(JSON.stringify(report, null, 2));
  if (!report.allInvariantsPassed) {
    process.exitCode = 1;
  }
}
