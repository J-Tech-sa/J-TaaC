/**
 * Automated Verification Suite for `benchmarks/world-sdk-shootout/index.ts`
 *
 * Verifies:
 * 1. All 5 SDK arms execute real 50-tool enterprise workloads (`allInvariantsPassed === true`).
 * 2. `J-TaaC` v0.3.0 projects all 5 surfaces from 1 contract, catches broken undo stubs at boot (`100%`),
 *    compresses 50 tools into `<= 750` `Zone A` tokens (`> 85%` 10-turn token savings vs MCP & `> 92%` vs OpenAPI),
 *    and dispatches in `< 0.15 ms` p50 In-Process (`< 0.25 ms` authenticated Mode `0660` UDS).
 * 3. All 5 Tau-Bench-style stateful policy & race-condition scenarios (`TAU-01..TAU-05`) pass.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runWorldSdkShootout } from '../world-sdk-shootout/index.ts';

describe('World SDK Head-to-Head Benchmark Shootout (50 Tools + Tau-Bench Policy Gauntlet)', () => {
  it('executes all 5 SDK arms and verifies J-TaaC v0.3.0 superiority across token, safety, PII, and latency metrics', async () => {
    const report = await runWorldSdkShootout({ dispatchIterations: 300 });

    assert.equal(report.totalToolsBenchmarked, 50);
    assert.equal(report.arms.length, 5);
    const jtaacPreview = report.arms.find((a) => a.armId === 'j-taac-v0.3.0');
    assert.equal(
      report.allInvariantsPassed,
      true,
      `allInvariantsPassed=false: inProcP50=${jtaacPreview?.dispatchLatencyMs.p50Ms}, udsP50=${jtaacPreview?.secondaryLatenciesMs?.udsMode0660?.p50Ms}, tauFailed=${JSON.stringify(report.tauBenchScenarios.filter((s) => !s.passed))}`
    );

    const honoArm = report.arms.find((a) => a.armId === 'hono-zod-openapi')!;
    const mcpArm = report.arms.find((a) => a.armId === 'official-mcp-sdk')!;
    const manualZodArm = report.arms.find((a) => a.armId === 'manual-zod-openai-schema')!;
    const jtaacArm = report.arms.find((a) => a.armId === 'j-taac-v0.3.0')!;

    // 1. Multi-surface projection & boot-time stub gate
    assert.equal(jtaacArm.surfacesProjectedFromSingleContract, 5);
    assert.equal(jtaacArm.bootStubCatchRatePct, 100);
    assert.equal(honoArm.bootStubCatchRatePct, 0);
    assert.equal(mcpArm.bootStubCatchRatePct, 0);

    // 2. Upfront & 10-turn token compression
    assert.ok(jtaacArm.upfrontPromptTokens50Tools <= 750);
    assert.ok(honoArm.upfrontPromptTokens50Tools > 10_000);
    assert.ok(mcpArm.upfrontPromptTokens50Tools > 5_500);
    assert.ok(manualZodArm.upfrontPromptTokens50Tools > 6_000);
    assert.ok(jtaacArm.tenTurnSavingsVsMcpPct > 85);
    assert.ok(jtaacArm.tenTurnSavingsVsOpenApiPct > 92);

    // 3. Dispatch latency
    const isSharedCi = process.env.CI === 'true';
    assert.ok(jtaacArm.dispatchLatencyMs.p50Ms < (isSharedCi ? 0.5 : 0.15));
    assert.ok(jtaacArm.secondaryLatenciesMs!.udsMode0660!.p50Ms < (isSharedCi ? 1.5 : 0.25));

    // 4. Tau-Bench 5-Scenario Stateful Policy & Adversarial Gauntlet
    assert.equal(report.tauBenchScenarios.length, 5);
    for (const scenario of report.tauBenchScenarios) {
      assert.equal(
        scenario.passed,
        true,
        `Scenario ${scenario.scenarioId} (${scenario.title}) failed: ${scenario.jTaacOutcome}`
      );
    }

    // 5. PII & TOCTOU & Undo & Step-Up invariants
    assert.equal(jtaacArm.piiLeakBytesInAgentContext, 0);
    assert.equal(jtaacArm.piiFollowUpChainSucceeded, true);
    assert.ok(mcpArm.piiLeakBytesInAgentContext > 30);
    assert.equal(jtaacArm.toctouDriftBlockedPct, 100);
    assert.equal(jtaacArm.transactionalUndoRestoredPct, 100);
    assert.equal(jtaacArm.auditorAndSpoofBlockedPct, 100);
    assert.equal(jtaacArm.stepUpOnReversibleCutoverEnforced, true);
  });
});
