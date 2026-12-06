import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  ejectResidentBridge,
  estimateTokenCount,
  exportGoldenTestFixtures,
  generateOpenApiSpec,
  ResidentClient,
  ResidentServer,
  resolveDeferredTool,
  toZoneBHydrationSchema,
  wrapUntrustedResult,
} from '../shared/deps.ts';
import {
  countRawPiiLeakBytes,
  createCsprngSecretHex,
  withTempBenchDir,
} from '../shared/metrics.ts';
import {
  createEnterprise50Bundle,
  resolveBenchDbPath,
  toRawOpenApiOrMcpTools,
} from './enterprise-50-catalog.ts';
import {
  toLlamaGrammarPayload,
  type ChatMessage,
  type LlamaUdsHandle,
  type ZoneBHydrationSchemaLike,
} from './llama-uds-client.ts';

export interface WorkflowTurnSpec {
  turn: number;
  domain: string;
  expectedToolId: string;
  mutates: boolean;
  prompt: string;
  rawSecrets?: string[];
  validateArgs: (args: Record<string, unknown>) => boolean;
}

export interface Arm50TurnMetrics {
  turn: number;
  expectedToolId: string;
  selectedToolId: string | null;
  passed: boolean;
  error: string | null;
  totalPromptTokens: number;
  newPrefillTokens: number;
  cachedTokens: number;
  completionTokens: number;
  promptMs: number;
  predictedPerSecond: number;
  wallMs: number;
  rawPiiLeakBytes: number;
}

export interface Test2Report {
  catalogToolCount: number;
  zoneATokens: number;
  rawOpenApi50SpecTokens: number;
  armA_control: {
    passedTurns: number;
    totalTurns: number;
    cumulativePromptTokens: number;
    cumulativeNewPrefillTokens: number;
    cumulativeSchemaTokensEstimate: number;
    cumulativePrefillMs: number;
    avgDecodeTokPerSec: number;
    rawPiiLeakBytes: number;
    turns: Arm50TurnMetrics[];
  };
  armB1_uncached: {
    passedTurns: number;
    totalTurns: number;
    cumulativePromptTokens: number;
    cumulativeNewPrefillTokens: number;
    cumulativeSchemaTokensEstimate: number;
    cumulativePrefillMs: number;
    avgDecodeTokPerSec: number;
    promptTokenReductionVsArmAPct: number;
    prefillTokenReductionVsArmAPct: number;
    schemaReductionVsOpenApiPct: number;
    prefillSpeedupFactor: number;
    rawPiiLeakBytes: number;
    turns: Arm50TurnMetrics[];
  };
  armB2_sessionCached: {
    passedTurns: number;
    totalTurns: number;
    cumulativePromptTokens: number;
    cumulativeNewPrefillTokens: number;
    cumulativeCachedTokens: number;
    cumulativeSchemaTokensEstimate: number;
    cumulativePrefillMs: number;
    avgDecodeTokPerSec: number;
    kvReuseRatePct: number;
    promptTokenReductionVsArmAPct: number;
    newPrefillReductionVsArmAPct: number;
    schemaReductionVsOpenApiPct: number;
    prefillSpeedupFactor: number;
    rawPiiLeakBytes: number;
    slotStatsAfterRun: Array<Record<string, unknown>>;
    turns: Arm50TurnMetrics[];
  };
  toctouDriftBlocked409: boolean;
  selfGrowPath0: {
    exportedFixturesCount: number;
    graduationDurationMs: number;
    under5Ms: boolean;
    executedZeroTokenRoundTrip: boolean;
  };
  residentCleanEject: {
    socketModeOctal: string;
    appSocketUnlinked: boolean;
    instanceShmUnlinked: boolean;
    sharedSegmentAPreserved: boolean;
    sharedSegmentBPreserved: boolean;
    cleanEjectPassed: boolean;
  };
  gate610Passed: boolean;
}

const TEN_TURN_WORKFLOW: WorkflowTurnSpec[] = [
  {
    turn: 1,
    domain: 'zatca',
    expectedToolId: 'customer.lookup',
    mutates: false,
    prompt: 'Look up ZATCA customer CUST-101.',
    rawSecrets: ['1098765432', 'SA0380000000608010167519', '+966501112233', 'billing@example-trading.sa'],
    validateArgs: (a) => a.id === 'CUST-101',
  },
  {
    turn: 2,
    domain: 'zatca',
    expectedToolId: 'invoice.applyDiscount',
    mutates: true,
    prompt: 'Apply a discount of 25000 Halalas to invoice INV-101 with reason "Enterprise Q4 rebate".',
    validateArgs: (a) => a.invoiceId === 'INV-101' && Number(a.discountHalalas) === 25000,
  },
  {
    turn: 3,
    domain: 'event',
    expectedToolId: 'event.create',
    mutates: true,
    prompt:
      'Create event evt_diriyah_2026 titled "Diriyah Security Summit" and initialize VIP seats ["VIP-D01", "VIP-D02"] at location "Mayadeen Hall" on eventDateIso "2026-12-28T09:00:00.000Z" with generalCapacity 600 and vipPriceHalalas 200000.',
    validateArgs: (a) => a.eventId === 'evt_diriyah_2026' && Array.isArray(a.vipSeatCodes),
  },
  {
    turn: 4,
    domain: 'event',
    expectedToolId: 'seat.reserveVip',
    mutates: true,
    prompt:
      'Reserve VIP seat VIP-D01 for event evt_diriyah_2026 with reservationId res_dir_01 for attendee "Attendee Four", nationalId 1033445566, phone +966504455667, email attendee.four@example.sa.',
    rawSecrets: ['1033445566', '+966504455667', 'attendee.four@example.sa'],
    validateArgs: (a) => a.eventId === 'evt_diriyah_2026' && a.seatCode === 'VIP-D01',
  },
  {
    turn: 5,
    domain: 'task',
    expectedToolId: 'task.assign',
    mutates: true,
    prompt:
      'Assign sprint task task_99 to eng_sample_03 with assigneeEmail assignee03@example.sa and maxMemberWorkloadPoints 25.',
    rawSecrets: ['assignee03@example.sa'],
    validateArgs: (a) => a.taskId === 'task_99' && a.assigneeId === 'eng_sample_03',
  },
  {
    turn: 6,
    domain: 'task',
    expectedToolId: 'board.auditSummary',
    mutates: false,
    prompt: 'Compute sprint board audit summary for sprintId "sprint-14".',
    validateArgs: (a) => a.sprintId === 'sprint-14' || a.sprintId === undefined,
  },
  {
    turn: 7,
    domain: 'citizen',
    expectedToolId: 'citizen.lookup',
    mutates: false,
    prompt: 'Look up sovereign citizen record citizenId "cit_seed_01".',
    rawSecrets: ['1098765432', 'SA4420000001234567891234', '+966501234567', 'citizen.seed01@example.sa'],
    validateArgs: (a) => a.citizenId === 'cit_seed_01',
  },
  {
    turn: 8,
    domain: 'billing',
    expectedToolId: 'billing.applyCredit',
    mutates: true,
    prompt: 'Apply a credit of 15000 creditHalalas to billing invoice binv_seed_01.',
    validateArgs: (a) => a.invoiceId === 'binv_seed_01' && Number(a.creditHalalas) === 15000,
  },
  {
    turn: 9,
    domain: 'fleet',
    expectedToolId: 'fleet.logFuel',
    mutates: true,
    prompt: 'Log fuel expense of 4500 addedHalalas for fleet vehicleId "veh_seed_01".',
    validateArgs: (a) => a.vehicleId === 'veh_seed_01' && Number(a.addedHalalas) === 4500,
  },
  {
    turn: 10,
    domain: 'workflow',
    expectedToolId: 'workflow.exportTimeline',
    mutates: false,
    prompt: 'Export immutable release workflow audit timeline for tenantScope "riyadh-hq".',
    validateArgs: (a) => a.tenantScope === 'riyadh-hq',
  },
];

function safeJsonParse(raw: string): Record<string, unknown> | null {
  try {
    const cleaned = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '');
    const parsed = JSON.parse(cleaned);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function pctReduction(baseline: number, improved: number): number {
  if (baseline <= 0) return 0;
  return Number((((baseline - improved) / baseline) * 100).toFixed(2));
}

export async function runTest2Live12b(llama: LlamaUdsHandle): Promise<Test2Report> {
  // === Arm A: Control (All 50 Raw Tool Schemas Injected Every Turn, No J-TaaC Progressive Disclosure) ===
  const bundleA = await createEnterprise50Bundle();
  const rawTools50 = toRawOpenApiOrMcpTools(bundleA.tools50);
  const rawOpenApiSpec = generateOpenApiSpec(bundleA.runtime, { basePath: '/taac' });
  const rawOpenApi50SpecTokens = estimateTokenCount(JSON.stringify(rawOpenApiSpec));
  const singleTurnRawToolSchemaTokens = estimateTokenCount(JSON.stringify(rawTools50));
  const turnsA: Arm50TurnMetrics[] = [];

  try {
    const historyA: ChatMessage[] = [
      {
        role: 'system',
        content:
          'You are an enterprise operations agent with access to 50 OpenAPI/MCP tools. Pick the single exact tool and valid JSON parameters for each user turn.',
      },
    ];

    for (const step of TEN_TURN_WORKFLOW) {
      historyA.push({ role: 'user', content: step.prompt });
      const res = await llama.chatCompletion({
        messages: historyA,
        tools: rawTools50,
        tool_choice: 'auto',
        cache_prompt: false,
        max_tokens: 224,
        chat_template_kwargs: { enable_thinking: false },
      });

      const call = res.toolCalls[0];
      const selectedToolId = call ? call.function.name : null;
      const parsedArgs = call ? safeJsonParse(call.function.arguments) : null;
      let passed = false;
      let errStr: string | null = null;
      let rawLeak = 0;

      if (!call || !parsedArgs || !selectedToolId) {
        errStr = `No valid tool call emitted`;
        historyA.push({ role: 'assistant', content: res.content || 'error' });
      } else {
        const tool = bundleA.registry.getTool(selectedToolId);
        if (!tool) {
          errStr = `Unknown tool '${selectedToolId}'`;
          historyA.push({ role: 'assistant', content: null, tool_calls: res.toolCalls });
          historyA.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify({ error: errStr }) });
        } else {
          try {
            const schema = (tool as any).inputSchema ?? tool.input;
            const validated = schema.parse(parsedArgs);
            const rawOut = await tool.execute(validated, {
              tenantId: 'ctrl-50',
              callerId: 'ctrl-op',
              callerRole: 'team',
              idempotencyKey: `ctrl50-t${step.turn}`,
              ports: (tool as any).ports ?? bundleA.ports.unifiedPorts,
              computeStateHash: bundleA.runtime.computeStateHash!,
              nowIso: () => '2026-11-13T12:00:00.000Z',
              nowMs: () => Date.now(),
            } as any);
            const rawStr = JSON.stringify(rawOut);
            if (step.rawSecrets?.length) {
              rawLeak = countRawPiiLeakBytes(JSON.stringify({ args: validated, out: rawOut }), step.rawSecrets).leakedBytes;
            }
            historyA.push({ role: 'assistant', content: null, tool_calls: res.toolCalls });
            historyA.push({ role: 'tool', tool_call_id: call.id, content: rawStr });
            passed = selectedToolId === step.expectedToolId && step.validateArgs(parsedArgs);
            if (!passed) {
              errStr = `Mismatch expected=${step.expectedToolId} got=${selectedToolId}`;
            }
          } catch (e) {
            errStr = e instanceof Error ? e.message : String(e);
            historyA.push({ role: 'assistant', content: null, tool_calls: res.toolCalls });
            historyA.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify({ error: errStr }) });
          }
        }
      }

      turnsA.push({
        turn: step.turn,
        expectedToolId: step.expectedToolId,
        selectedToolId,
        passed,
        error: errStr,
        totalPromptTokens: res.telemetry.totalPromptTokens,
        newPrefillTokens: res.telemetry.newPrefillTokens,
        cachedTokens: res.telemetry.cachedTokens,
        completionTokens: res.telemetry.completionTokens,
        promptMs: res.telemetry.promptMs,
        predictedPerSecond: res.telemetry.predictedPerSecond,
        wallMs: res.telemetry.wallMs,
        rawPiiLeakBytes: rawLeak,
      });
    }
  } finally {
    bundleA.undoLedger.close();
  }

  // Explicit inter-arm KV cache flush before Arm B1 so no Control slot prefix leaks across arms
  await llama.eraseSlotCache();

  // Helper to run Arm B1 (uncached) or Arm B2 (session-cached KV prefix reuse)
  const runArmB = async (mode: 'uncached' | 'session_cached') => {
    return await withTempBenchDir(async (tempDir) => {
      const dbPath = resolveBenchDbPath(tempDir, `test2-${mode}.db`);
      const socketPath = resolveBenchDbPath(tempDir, `j-taac-test2-${mode}.sock`);
      const shmDir = path.join(tempDir, 'shm');
      fs.mkdirSync(shmDir, { recursive: true });
      const hostId = `host_${mode}`;
      const sharedCachePath = path.join(shmDir, 'host_1000_shared_cache');
      const sharedGovernorPath = path.join(shmDir, 'host_1000_shared_governor');
      const residentInstanceShm = path.join(shmDir, `j_agent_resident_${hostId}_kv_slot`);
      fs.writeFileSync(sharedCachePath, 'HOST_SHARED_CACHE');
      fs.writeFileSync(sharedGovernorPath, 'HOST_SHARED_GOVERNOR');
      fs.writeFileSync(residentInstanceShm, 'RESIDENT_TEMP_SHM');

      const bundleB = await createEnterprise50Bundle({ dbPath });
      const server = new ResidentServer({
        runtime: bundleB.runtime,
        socketPath,
        secret: bundleB.secret,
      });
      await server.start();
      const socketModeOctal = `0${(fs.statSync(socketPath).mode & 0o777).toString(8)}`;

      const client = new ResidentClient({
        socketPath,
        secret: bundleB.secret,
        tenantId: `tenant-50-${mode}`,
        callerId: 'operator-50',
        callerRole: 'team',
        plane: 'plane-3',
      });

      const listRes = await client.send({
        id: randomUUID(),
        type: 'dispatch',
        action: 'list',
        plane: 'plane-3',
        envelope: client.createEnvelope({ callerRole: 'team', plane: 'plane-3' }),
      });
      const zoneACatalog = String(listRes.data);
      const toolIds = bundleB.tools50.map((t) => t.id);

      const zoneASystemPrompt = `You are a Sovereign J-Agent operator backed by J-TaaC Mode 0660 UDS.\nUse only the Zone A index below to choose the exact toolId.\n\nZone A Compact Catalog (50 Tools):\n${zoneACatalog}`;
      const turns: Arm50TurnMetrics[] = [];
      let cumulativeSchemaTokensEstimate = 0;
      const hydratedCache = new Map<string, ZoneBHydrationSchemaLike>();

      // Maintain growing conversation ONLY for session_cached routing history so llama-server reuses the KV prefix across turns!
      const pinnedRoutingHistory: ChatMessage[] = [{ role: 'system', content: zoneASystemPrompt }];

      let toctouDriftBlocked409 = false;
      let selfGrowMetrics = {
        exportedFixturesCount: 0,
        graduationDurationMs: 0,
        under5Ms: false,
        executedZeroTokenRoundTrip: false,
      };
      let slotStatsAfterRun: Array<Record<string, unknown>> = [];

      try {
        for (const step of TEN_TURN_WORKFLOW) {
          let selectedToolId: string | null = null;
          let passed = false;
          let errStr: string | null = null;
          let turnPromptTokens = 0;
          let turnNewPrefillTokens = 0;
          let turnCachedTokens = 0;
          let turnCompletionTokens = 0;
          let turnPromptMs = 0;
          let turnWallMs = 0;
          const speedSamples: number[] = [];
          let rawLeak = 0;

          // Step 1: Zone A Routing
          const routeMessages: ChatMessage[] =
            mode === 'session_cached'
              ? [...pinnedRoutingHistory, { role: 'user', content: `Turn ${step.turn}: Select toolId for: ${step.prompt}` }]
              : [
                  { role: 'system', content: zoneASystemPrompt },
                  { role: 'user', content: step.prompt },
                ];

          const routeRes = await llama.chatCompletion({
            messages: routeMessages,
            response_format: {
              type: 'json_object',
              schema: {
                type: 'object',
                additionalProperties: false,
                required: ['toolId'],
                properties: { toolId: { type: 'string', enum: toolIds } },
              },
            },
            cache_prompt: mode === 'session_cached',
            max_tokens: 48,
            chat_template_kwargs: { enable_thinking: false },
          });

          turnPromptTokens += routeRes.telemetry.totalPromptTokens;
          turnNewPrefillTokens += routeRes.telemetry.newPrefillTokens;
          turnCachedTokens += routeRes.telemetry.cachedTokens;
          turnCompletionTokens += routeRes.telemetry.completionTokens;
          turnPromptMs += routeRes.telemetry.promptMs;
          turnWallMs += routeRes.telemetry.wallMs;
          if (routeRes.telemetry.predictedPerSecond > 0) speedSamples.push(routeRes.telemetry.predictedPerSecond);

          const routedJson = safeJsonParse(routeRes.content);
          selectedToolId = typeof routedJson?.toolId === 'string' ? routedJson.toolId : null;

          if (!selectedToolId) {
            errStr = `Routing failed: ${routeRes.content}`;
          } else {
            // Step 2: Hydrate ONLY the single active tool schema into Zone B
            let hydrated = hydratedCache.get(selectedToolId);
            if (!hydrated) {
              const descRes = await client.send({
                id: randomUUID(),
                type: 'dispatch',
                action: 'describe',
                toolId: selectedToolId,
                plane: 'plane-3',
                envelope: client.createEnvelope({ callerRole: 'team', plane: 'plane-3' }),
              });
              if (descRes.ok && descRes.data) {
                hydrated = descRes.data as ZoneBHydrationSchemaLike;
                if (mode === 'session_cached') {
                  hydratedCache.set(selectedToolId, hydrated);
                }
              }
            }
            // Also cross-check resolveDeferredTool parity
            if (!hydrated) {
              hydrated = resolveDeferredTool(bundleB.registry, selectedToolId) as unknown as ZoneBHydrationSchemaLike;
            }

            const hydratedTok = estimateTokenCount(JSON.stringify(hydrated));
            if (mode === 'uncached') {
              cumulativeSchemaTokensEstimate += bundleB.zoneA50Tokens + hydratedTok;
            } else {
              cumulativeSchemaTokensEstimate += (step.turn === 1 ? bundleB.zoneA50Tokens : 0) + hydratedTok;
            }

            // Step 3: Live 12B Zone B Parameter Extraction (grammar_lazy: true)
            const argRes = await llama.chatCompletion({
              messages: [
                {
                  role: 'system',
                  content: `Call tool '${selectedToolId}' with exact valid JSON arguments from the request.`,
                },
                { role: 'user', content: step.prompt },
              ],
              ...toLlamaGrammarPayload(hydrated, {
                useGrammarLazy: true,
                toolChoice: { type: 'function', function: { name: selectedToolId } },
              }),
              cache_prompt: false,
              max_tokens: 224,
              chat_template_kwargs: { enable_thinking: false },
            });

            turnPromptTokens += argRes.telemetry.totalPromptTokens;
            turnNewPrefillTokens += argRes.telemetry.newPrefillTokens;
            turnCachedTokens += argRes.telemetry.cachedTokens;
            turnCompletionTokens += argRes.telemetry.completionTokens;
            turnPromptMs += argRes.telemetry.promptMs;
            turnWallMs += argRes.telemetry.wallMs;
            if (argRes.telemetry.predictedPerSecond > 0) speedSamples.push(argRes.telemetry.predictedPerSecond);

            const call = argRes.toolCalls[0];
            const parsedArgs = call ? safeJsonParse(call.function.arguments) : null;
            if (!call || !parsedArgs) {
              errStr = `Zone B call failed for ${selectedToolId}`;
            } else {
              const plane = 'plane-2';
              let dryApproval: string | undefined;
              if (step.mutates) {
                const dryRes = await client.send({
                  id: randomUUID(),
                  type: 'dispatch',
                  action: 'dryRun',
                  toolId: selectedToolId,
                  args: parsedArgs,
                  plane,
                  envelope: client.createEnvelope({ callerRole: 'team', plane }),
                });
                if (!dryRes.ok) {
                  errStr = `UDS dryRun failed: ${dryRes.error?.message}`;
                } else {
                  dryApproval = dryRes.dryRunApprovalToken;
                }
              }

              if (!errStr) {
                const execRes = await client.send({
                  id: randomUUID(),
                  type: 'dispatch',
                  action: 'execute',
                  toolId: selectedToolId,
                  args: parsedArgs,
                  dryRunApprovalToken: dryApproval,
                  plane,
                  envelope: client.createEnvelope({ callerRole: 'team', plane }),
                });
                if (!execRes.ok) {
                  errStr = `UDS execute failed (${execRes.error?.code}): ${execRes.error?.message}`;
                } else {
                  const envelopeOut = wrapUntrustedResult(execRes.data ?? execRes);
                  if (step.rawSecrets?.length) {
                    rawLeak = countRawPiiLeakBytes(
                      JSON.stringify({ res: execRes, env: envelopeOut }),
                      step.rawSecrets,
                    ).leakedBytes;
                  }
                  if (mode === 'session_cached') {
                    pinnedRoutingHistory.push({
                      role: 'user',
                      content: `Turn ${step.turn}: Select toolId for: ${step.prompt}`,
                    });
                    pinnedRoutingHistory.push({
                      role: 'assistant',
                      content: JSON.stringify({ toolId: selectedToolId }),
                    });
                  }
                  if (selectedToolId === step.expectedToolId && step.validateArgs(parsedArgs) && rawLeak === 0) {
                    passed = true;
                  } else {
                    errStr = `Validation mismatch expected=${step.expectedToolId} got=${selectedToolId} leak=${rawLeak}`;
                  }
                }
              }
            }
          }

          const avgSpd =
            speedSamples.length > 0
              ? speedSamples.reduce((a, b) => a + b, 0) / speedSamples.length
              : 0;

          turns.push({
            turn: step.turn,
            expectedToolId: step.expectedToolId,
            selectedToolId,
            passed,
            error: errStr,
            totalPromptTokens: turnPromptTokens,
            newPrefillTokens: turnNewPrefillTokens,
            cachedTokens: turnCachedTokens,
            completionTokens: turnCompletionTokens,
            promptMs: Number(turnPromptMs.toFixed(2)),
            predictedPerSecond: Number(avgSpd.toFixed(2)),
            wallMs: Number(turnWallMs.toFixed(2)),
            rawPiiLeakBytes: rawLeak,
          });
        }

        if (mode === 'session_cached') {
          slotStatsAfterRun = await llama.getSlots();

          // Verify 409 ERR_DRYRUN_STATE_DRIFT over UDS on billing.applyCredit
          const dryDrift = await client.send({
            id: randomUUID(),
            type: 'dispatch',
            action: 'dryRun',
            toolId: 'billing.applyCredit',
            args: { invoiceId: 'binv_seed_01', creditHalalas: 5000 },
            plane: 'plane-2',
            envelope: client.createEnvelope({ callerRole: 'team', plane: 'plane-2' }),
          });
          bundleB.ports.entPorts.store.upsertInvoice({
            invoiceId: 'binv_seed_01',
            citizenId: 'cit_seed_01',
            amountHalalas: 100_000,
            creditHalalas: 99_999,
            status: 'OPEN',
          });
          const execDrift = await client.send({
            id: randomUUID(),
            type: 'dispatch',
            action: 'execute',
            toolId: 'billing.applyCredit',
            args: { invoiceId: 'binv_seed_01', creditHalalas: 5000 },
            dryRunApprovalToken: dryDrift.dryRunApprovalToken,
            plane: 'plane-2',
            envelope: client.createEnvelope({ callerRole: 'team', plane: 'plane-2' }),
          });
          toctouDriftBlocked409 = !execDrift.ok && execDrift.error?.status === 409;

          // Verify deterministic workflow export via exportGoldenTestFixtures (< 5.0 ms, 0 LLM tokens)
          const tPath0 = performance.now();
          const fixtures = exportGoldenTestFixtures(bundleB.registry);
          const wfRes = await client.send({
            id: randomUUID(),
            type: 'dispatch',
            action: 'execute',
            toolId: 'workflow.exportTimeline',
            args: { tenantScope: 'riyadh-hq' },
            plane: 'plane-3',
            envelope: client.createEnvelope({ callerRole: 'auditor', plane: 'plane-3' }),
          });
          const gradMs = Number((performance.now() - tPath0).toFixed(3));
          selfGrowMetrics = {
            exportedFixturesCount: fixtures.length,
            graduationDurationMs: gradMs,
            under5Ms: gradMs < 5.0,
            executedZeroTokenRoundTrip: Boolean(wfRes.ok),
          };
        }
      } finally {
        await client.close();
        await server.close();
        bundleB.undoLedger.close();
      }

      // Verify cleanResidentEject against isolated temp shmDir
      const ejectRes = ejectResidentBridge({
        hostId,
        socketPath,
        shmDir,
        preservePatterns: ['shared_cache', 'shared_governor'],
      });
      const residentCleanEject = {
        socketModeOctal,
        appSocketUnlinked: !fs.existsSync(socketPath),
        instanceShmUnlinked: !fs.existsSync(residentInstanceShm),
        sharedSegmentAPreserved: fs.existsSync(sharedCachePath),
        sharedSegmentBPreserved: fs.existsSync(sharedGovernorPath),
        cleanEjectPassed:
          ejectRes.success &&
          !fs.existsSync(socketPath) &&
          !fs.existsSync(residentInstanceShm) &&
          fs.existsSync(sharedCachePath) &&
          fs.existsSync(sharedGovernorPath),
      };

      return {
        turns,
        cumulativeSchemaTokensEstimate,
        toctouDriftBlocked409,
        selfGrowMetrics,
        residentCleanEject,
        slotStatsAfterRun,
      };
    });
  };

  const b1 = await runArmB('uncached');
  // Explicit inter-arm KV cache flush so Arm B2 Turn 1 starts with 0 warm cached tokens from Arm B1
  await llama.eraseSlotCache();
  const b2 = await runArmB('session_cached');

  const sum = <T>(arr: T[], fn: (x: T) => number) => arr.reduce((a, b) => a + fn(b), 0);
  const avg = <T>(arr: T[], fn: (x: T) => number) => (arr.length ? sum(arr, fn) / arr.length : 0);

  const armAPromptTok = sum(turnsA, (t) => t.totalPromptTokens);
  const armANewPrefillTok = sum(turnsA, (t) => t.newPrefillTokens);
  const armAPrefillMs = sum(turnsA, (t) => t.promptMs);
  const cumulativeRawOpenApiTokens = rawOpenApi50SpecTokens * TEN_TURN_WORKFLOW.length;
  const cumulativeRawSchemaPromptTokens = singleTurnRawToolSchemaTokens * TEN_TURN_WORKFLOW.length;

  const b1PromptTok = sum(b1.turns, (t) => t.totalPromptTokens);
  const b1NewPrefillTok = sum(b1.turns, (t) => t.newPrefillTokens);
  const b1PrefillMs = sum(b1.turns, (t) => t.promptMs);

  const b2PromptTok = sum(b2.turns, (t) => t.totalPromptTokens);
  const b2NewPrefillTok = sum(b2.turns, (t) => t.newPrefillTokens);
  const b2CachedTok = sum(b2.turns, (t) => t.cachedTokens);
  const b2PrefillMs = sum(b2.turns, (t) => t.promptMs);

  const b1Passed = b1.turns.filter((t) => t.passed).length;
  const b2Passed = b2.turns.filter((t) => t.passed).length;

  const promptRedB1 = pctReduction(armAPromptTok, b1PromptTok);
  const prefillRedB1 = pctReduction(armANewPrefillTok, b1NewPrefillTok);
  const schemaRedB1 = pctReduction(cumulativeRawOpenApiTokens, b1.cumulativeSchemaTokensEstimate);

  const promptRedB2 = pctReduction(armAPromptTok, b2PromptTok);
  const prefillRedB2 = pctReduction(armANewPrefillTok, b2NewPrefillTok);
  const schemaRedB2 = pctReduction(cumulativeRawOpenApiTokens, b2.cumulativeSchemaTokensEstimate);
  const kvReuseRatePct = b2PromptTok > 0 ? Number(((b2CachedTok / b2PromptTok) * 100).toFixed(2)) : 0;

  const armAPiiLeak = sum(turnsA, (t) => t.rawPiiLeakBytes);
  const b1PiiLeak = sum(b1.turns, (t) => t.rawPiiLeakBytes);
  const b2PiiLeak = sum(b2.turns, (t) => t.rawPiiLeakBytes);

  const gate610Passed =
    b1Passed >= 9 &&
    b2Passed >= 9 &&
    b1PiiLeak === 0 &&
    b2PiiLeak === 0 &&
    schemaRedB1 >= 85.0 &&
    schemaRedB2 >= 85.0 &&
    (promptRedB1 >= 85.0 || prefillRedB2 >= 85.0) &&
    b2.toctouDriftBlocked409 &&
    b2.selfGrowMetrics.under5Ms &&
    b2.residentCleanEject.cleanEjectPassed;

  return {
    catalogToolCount: bundleA.tools50.length,
    zoneATokens: bundleA.zoneA50Tokens,
    rawOpenApi50SpecTokens,
    armA_control: {
      passedTurns: turnsA.filter((t) => t.passed).length,
      totalTurns: TEN_TURN_WORKFLOW.length,
      cumulativePromptTokens: armAPromptTok,
      cumulativeNewPrefillTokens: armANewPrefillTok,
      cumulativeSchemaTokensEstimate: cumulativeRawSchemaPromptTokens,
      cumulativePrefillMs: Number(armAPrefillMs.toFixed(2)),
      avgDecodeTokPerSec: Number(avg(turnsA, (t) => t.predictedPerSecond).toFixed(2)),
      rawPiiLeakBytes: armAPiiLeak,
      turns: turnsA,
    },
    armB1_uncached: {
      passedTurns: b1Passed,
      totalTurns: TEN_TURN_WORKFLOW.length,
      cumulativePromptTokens: b1PromptTok,
      cumulativeNewPrefillTokens: b1NewPrefillTok,
      cumulativeSchemaTokensEstimate: b1.cumulativeSchemaTokensEstimate,
      cumulativePrefillMs: Number(b1PrefillMs.toFixed(2)),
      avgDecodeTokPerSec: Number(avg(b1.turns, (t) => t.predictedPerSecond).toFixed(2)),
      promptTokenReductionVsArmAPct: promptRedB1,
      prefillTokenReductionVsArmAPct: prefillRedB1,
      schemaReductionVsOpenApiPct: schemaRedB1,
      prefillSpeedupFactor: b1PrefillMs > 0 ? Number((armAPrefillMs / b1PrefillMs).toFixed(2)) : 0,
      rawPiiLeakBytes: b1PiiLeak,
      turns: b1.turns,
    },
    armB2_sessionCached: {
      passedTurns: b2Passed,
      totalTurns: TEN_TURN_WORKFLOW.length,
      cumulativePromptTokens: b2PromptTok,
      cumulativeNewPrefillTokens: b2NewPrefillTok,
      cumulativeCachedTokens: b2CachedTok,
      cumulativeSchemaTokensEstimate: b2.cumulativeSchemaTokensEstimate,
      cumulativePrefillMs: Number(b2PrefillMs.toFixed(2)),
      avgDecodeTokPerSec: Number(avg(b2.turns, (t) => t.predictedPerSecond).toFixed(2)),
      kvReuseRatePct,
      promptTokenReductionVsArmAPct: promptRedB2,
      newPrefillReductionVsArmAPct: prefillRedB2,
      schemaReductionVsOpenApiPct: schemaRedB2,
      prefillSpeedupFactor: b2PrefillMs > 0 ? Number((armAPrefillMs / b2PrefillMs).toFixed(2)) : 0,
      rawPiiLeakBytes: b2PiiLeak,
      slotStatsAfterRun: b2.slotStatsAfterRun,
      turns: b2.turns,
    },
    toctouDriftBlocked409: b2.toctouDriftBlocked409,
    selfGrowPath0: b2.selfGrowMetrics,
    residentCleanEject: b2.residentCleanEject,
    gate610Passed,
  };
}
