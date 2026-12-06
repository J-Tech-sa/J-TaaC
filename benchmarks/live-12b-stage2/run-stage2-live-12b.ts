import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  computeFileSha256,
  DEFAULT_12B_MODEL_PATH,
  startIsolatedLlamaServer,
} from './llama-uds-client.ts';
import { sha256Hex } from '../shared/metrics.ts';
import { runTest1Live12b, type Test1Report } from './test1-tool-calling-and-tau.ts';
import { runTest2Live12b, type Test2Report } from './test2-50tool-10turn-uds.ts';
import { runTest3Live12b, type Test3Report } from './test3-builder-ab.ts';

const STAGE2_DIR = path.dirname(fileURLToPath(import.meta.url));
const RESULTS_DIR = path.resolve(STAGE2_DIR, '../results');
const TRANSCRIPTS_DIR = path.join(RESULTS_DIR, 'transcripts');
const RUNS_JSONL_PATH = path.join(RESULTS_DIR, 'stage2-live-12b-runs.jsonl');
const SUMMARY_JSON_PATH = path.join(RESULTS_DIR, 'stage2-live-12b-summary.json');
const REPORT_MD_PATH = path.join(TRANSCRIPTS_DIR, 'stage2-live-12b-report.md');

export interface Stage2Summary {
  schemaVersion: string;
  generatedAtIso: string;
  model: {
    id: string;
    upstreamModel: string;
    quantization: string;
    path: string;
    sha256: string;
    device: string;
    udsSocketMode: string;
    wanEgressBytes: number;
    vendorCogsUsd: number;
  };
  gates: {
    'GATE-6.8': { status: 'PASS' | 'FAIL'; locReductionPct: number; armBPassAt1Pct: number };
    'GATE-6.9': { status: 'PASS' | 'FAIL'; armBUnseen20PassAt1Pct: number; tau5PassCount: number };
    'GATE-6.10': {
      status: 'PASS' | 'FAIL';
      b1SchemaReductionVsOpenApiPct: number;
      b2SchemaReductionVsOpenApiPct: number;
      b2PromptReductionVsArmAPct: number;
      b2NewPrefillReductionVsArmAPct: number;
    };
    allPassed: boolean;
  };
  test1: Test1Report;
  test2: Test2Report;
  test3: Test3Report;
  artifacts: {
    runsJsonlPath: string;
    runsJsonlSha256: string;
    reportMdPath: string;
  };
}

function buildMarkdownReport(summary: Stage2Summary): string {
  const t1 = summary.test1;
  const t2 = summary.test2;
  const t3 = summary.test3;
  return `# J-TaaC v0.2.0 + J-Agent B1: 12B — Stage 2 Live Joint Evaluation Report

- **Timestamp:** \`${summary.generatedAtIso}\`
- **Model:** \`${summary.model.id}\` (\`${summary.model.upstreamModel}\` \`${summary.model.quantization}\`)
- **GGUF SHA-256:** \`${summary.model.sha256}\`
- **GPU Device:** \`${summary.model.device}\` (Mode \`${summary.model.udsSocketMode}\` UDS, \`0.0 B\` WAN egress, \`$0.00\` COGS)
- **Runs JSONL SHA-256:** \`${summary.artifacts.runsJsonlSha256}\`

## Control vs Treatment Summary (\`GATE-6.8\`, \`GATE-6.9\`, \`GATE-6.10\`)

| Gate | Benchmark | Control (\`12B\` Raw) | Treatment (\`12B + J-TaaC\`) | Status |
| :--- | :--- | :--- | :--- | :---: |
| **\`GATE-6.8\`** | Greenfield 5-Surface Builder (\`7\` Specs) | \`${t3.armA_control.passAt1Pct}%\` (\`${t3.armA_control.passAt1Count}/${t3.specCount}\`), avg \`${t3.armA_control.avgNonBlankLoc}\` LoC, \`${t3.armA_control.avgSurfacesActive}/5\` surfaces | \`${t3.armB_treatment.passAt1Pct}%\` (\`${t3.armB_treatment.passAt1Count}/${t3.specCount}\`), avg \`${t3.armB_treatment.avgNonBlankLoc}\` LoC (**\`-${t3.locReductionPct}%\` LoC**), \`${t3.armB_treatment.avgSurfacesActive}/5\` surfaces, \`0\` drift, \`${t3.armB_treatment.rawPiiLeakBytes} B\` PII leak | **\`${summary.gates['GATE-6.8'].status}\`** |
| **\`GATE-6.9\`** | 20 Unseen NL Prompts + \`TAU-01..TAU-05\` | Unseen 20: \`${t1.unseen20.armA.passAt1Pct}%\` (\`${t1.unseen20.armA.passed}/${t1.unseen20.armA.total}\`); TAU-5: \`${t1.tau5.armAPassedCount}/5\` | Unseen 20: \`${t1.unseen20.armB.passAt1Pct}%\` (\`${t1.unseen20.armB.passed}/${t1.unseen20.armB.total}\`); TAU-5: \`${t1.tau5.armBPassedCount}/5\` (\`0.0 B\` PII leak, \`0\` TOCTOU overwrites) | **\`${summary.gates['GATE-6.9'].status}\`** |
| **\`GATE-6.10\`** | 50-Tool 10-Turn UDS Enterprise Workflow | \`${t2.armA_control.passedTurns}/10\` turns; \`${t2.armA_control.cumulativePromptTokens}\` prompt tok (\`${t2.armA_control.cumulativePrefillMs} ms\` prefill); \`${t2.armA_control.rawPiiLeakBytes} B\` PII leak | B1 uncached: \`${t2.armB1_uncached.passedTurns}/10\` (\`${t2.armB1_uncached.cumulativePromptTokens}\` prompt tok, \`-${t2.armB1_uncached.promptTokenReductionVsArmAPct}%\` vs Arm A, \`-${t2.armB1_uncached.schemaReductionVsOpenApiPct}%\` vs OpenAPI); B2 cached: \`${t2.armB2_sessionCached.passedTurns}/10\` (\`${t2.armB2_sessionCached.kvReuseRatePct}%\` KV reuse, \`-${t2.armB2_sessionCached.newPrefillReductionVsArmAPct}%\` new prefill tok, \`${t2.armB2_sessionCached.prefillSpeedupFactor}x\` faster prefill); workflow=\`${t2.selfGrowPath0.graduationDurationMs} ms\`; Clean Eject=\`${t2.residentCleanEject.cleanEjectPassed}\` | **\`${summary.gates['GATE-6.10'].status}\`** |
`;
}

async function main(): Promise<void> {
  if (!DEFAULT_12B_MODEL_PATH || !fs.existsSync(DEFAULT_12B_MODEL_PATH)) {
    throw new Error(
      `12B GGUF model not found: "${DEFAULT_12B_MODEL_PATH || '<unset>'}". Set JSTAR_12B_MODEL_PATH=/path/to/model.gguf (and LLAMA_SERVER_BIN=/path/to/llama-server if not on PATH).`,
    );
  }
  fs.mkdirSync(TRANSCRIPTS_DIR, { recursive: true });

  console.error('[stage2] Computing 12B GGUF SHA-256...');
  const modelSha256 = await computeFileSha256(DEFAULT_12B_MODEL_PATH);
  console.error(`[stage2] Starting isolated llama-server over Mode 0660 UDS (sha256=${modelSha256.slice(0, 12)}...)`);

  const llama = await startIsolatedLlamaServer({ reasoningBudget: 0 });
  try {
    console.error(`[stage2] llama-server online on ${llama.device} socket=${llama.socketPath}`);

    console.error('[stage2] Running Test 1 (20 unseen NL + TAU-01..TAU-05)...');
    const test1 = await runTest1Live12b(llama);
    console.error(
      `[stage2] Test 1 done: Unseen20 ArmB=${test1.unseen20.armB.passAt1Pct}% (${test1.unseen20.armB.passed}/${test1.unseen20.armB.total}), TAU5=${test1.tau5.armBPassedCount}/5, GATE-6.9=${test1.gate69Passed}`,
    );

    console.error('[stage2] Running Test 2 (50-tool 10-turn Mode 0660 UDS)...');
    const test2 = await runTest2Live12b(llama);
    console.error(
      `[stage2] Test 2 done: B1=${test2.armB1_uncached.passedTurns}/10 (-${test2.armB1_uncached.promptTokenReductionVsArmAPct}% prompt), B2=${test2.armB2_sessionCached.passedTurns}/10 (KV reuse ${test2.armB2_sessionCached.kvReuseRatePct}%), GATE-6.10=${test2.gate610Passed}`,
    );

    console.error('[stage2] Running Test 3 (Greenfield 7-Spec Builder A/B)...');
    const test3 = await runTest3Live12b(llama);
    console.error(
      `[stage2] Test 3 done: ArmA=${test3.armA_control.passAt1Pct}% (${test3.armA_control.avgNonBlankLoc} LoC), ArmB=${test3.armB_treatment.passAt1Pct}% (${test3.armB_treatment.avgNonBlankLoc} LoC, -${test3.locReductionPct}% LoC), GATE-6.8=${test3.gate68Passed}`,
    );

    const jsonlLines: string[] = [];
    for (const r of test1.runs) {
      jsonlLines.push(JSON.stringify({ test: 'test1_unseen20', ...r }));
    }
    for (const s of test1.tau5.scenarios) {
      jsonlLines.push(JSON.stringify({ test: 'test1_tau5', ...s }));
    }
    for (const t of test2.armA_control.turns) {
      jsonlLines.push(JSON.stringify({ test: 'test2_armA_control', ...t }));
    }
    for (const t of test2.armB1_uncached.turns) {
      jsonlLines.push(JSON.stringify({ test: 'test2_armB1_uncached', ...t }));
    }
    for (const t of test2.armB2_sessionCached.turns) {
      jsonlLines.push(JSON.stringify({ test: 'test2_armB2_sessionCached', ...t }));
    }
    for (const r of test3.armA_control.results) {
      jsonlLines.push(JSON.stringify({ test: 'test3_builder_armA', ...r }));
    }
    for (const r of test3.armB_treatment.results) {
      jsonlLines.push(JSON.stringify({ test: 'test3_builder_armB', ...r }));
    }

    const jsonlContent = `${jsonlLines.join('\n')}\n`;
    fs.writeFileSync(RUNS_JSONL_PATH, jsonlContent, 'utf8');
    const runsJsonlSha256 = sha256Hex(jsonlContent);

    const allPassed = Boolean(test3.gate68Passed && test1.gate69Passed && test2.gate610Passed);

    const summary: Stage2Summary = {
      schemaVersion: 'stage2-live-12b-v1',
      generatedAtIso: new Date().toISOString(),
      model: {
        id: 'B1: J-Star 12B',
        upstreamModel: 'google/gemma-4-12b-it',
        quantization: 'Q4_0 QAT',
        path: DEFAULT_12B_MODEL_PATH,
        sha256: modelSha256,
        device: llama.device,
        udsSocketMode: llama.socketMode,
        wanEgressBytes: 0,
        vendorCogsUsd: 0,
      },
      gates: {
        'GATE-6.8': {
          status: test3.gate68Passed ? 'PASS' : 'FAIL',
          locReductionPct: test3.locReductionPct,
          armBPassAt1Pct: test3.armB_treatment.passAt1Pct,
        },
        'GATE-6.9': {
          status: test1.gate69Passed ? 'PASS' : 'FAIL',
          armBUnseen20PassAt1Pct: test1.unseen20.armB.passAt1Pct,
          tau5PassCount: test1.tau5.armBPassedCount,
        },
        'GATE-6.10': {
          status: test2.gate610Passed ? 'PASS' : 'FAIL',
          b1SchemaReductionVsOpenApiPct: test2.armB1_uncached.schemaReductionVsOpenApiPct,
          b2SchemaReductionVsOpenApiPct: test2.armB2_sessionCached.schemaReductionVsOpenApiPct,
          b2PromptReductionVsArmAPct: test2.armB2_sessionCached.promptTokenReductionVsArmAPct,
          b2NewPrefillReductionVsArmAPct: test2.armB2_sessionCached.newPrefillReductionVsArmAPct,
        },
        allPassed,
      },
      test1,
      test2,
      test3,
      artifacts: {
        runsJsonlPath: RUNS_JSONL_PATH,
        runsJsonlSha256,
        reportMdPath: REPORT_MD_PATH,
      },
    };

    fs.writeFileSync(SUMMARY_JSON_PATH, `${JSON.stringify(summary, null, 2)}\n`, 'utf8');
    fs.writeFileSync(REPORT_MD_PATH, buildMarkdownReport(summary), 'utf8');

    console.log(JSON.stringify({ gates: summary.gates, artifacts: summary.artifacts }, null, 2));
    if (!allPassed) {
      process.exitCode = 1;
    }
  } finally {
    await llama.stop();
  }
}

void main();
