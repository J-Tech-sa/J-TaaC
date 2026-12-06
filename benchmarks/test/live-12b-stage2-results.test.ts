/**
 * Offline Stage 2 Live 12B Artifact & Gate Verification Suite
 *
 * Pure CPU / filesystem integrity verification of the persisted live B1: 12B
 * Stage 2 benchmark artifacts under benchmarks/results/ (zero GPU / llama-server spawns).
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Stage2Summary } from '../live-12b-stage2/run-stage2-live-12b.ts';

const RESULTS_DIR = path.resolve(import.meta.dirname, '..', 'results');
const SUMMARY_JSON_PATH = path.join(RESULTS_DIR, 'stage2-live-12b-summary.json');
const RUNS_JSONL_PATH = path.join(RESULTS_DIR, 'stage2-live-12b-runs.jsonl');
const REPORT_MD_PATH = path.join(RESULTS_DIR, 'transcripts', 'stage2-live-12b-report.md');

describe('Stage 2 Live J-Agent B1: 12B + J-TaaC Artifact & Gate Verification', () => {
  it('persists non-empty summary, JSONL telemetry, and Markdown report with matching SHA-256 digest', () => {
    for (const filePath of [SUMMARY_JSON_PATH, RUNS_JSONL_PATH, REPORT_MD_PATH]) {
      assert.equal(fs.existsSync(filePath), true, `Missing artifact: ${filePath}`);
      assert.ok(fs.statSync(filePath).size > 0, `Empty artifact: ${filePath}`);
    }

    const summary = JSON.parse(fs.readFileSync(SUMMARY_JSON_PATH, 'utf8')) as Stage2Summary;
    const jsonlRaw = fs.readFileSync(RUNS_JSONL_PATH, 'utf8');
    const actualSha256 = crypto.createHash('sha256').update(jsonlRaw, 'utf8').digest('hex');

    assert.equal(actualSha256, summary.artifacts.runsJsonlSha256);
    assert.equal(summary.model.id, 'B1: J-Star 12B');
    assert.equal(summary.model.upstreamModel, 'google/gemma-4-12b-it');
    assert.equal(summary.model.udsSocketMode, '0660');
    assert.equal(summary.model.wanEgressBytes, 0);
    assert.equal(summary.model.vendorCogsUsd, 0);

    const rows = jsonlRaw
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    const expectedRowCount =
      summary.test1.runs.length +
      summary.test1.tau5.scenarios.length +
      summary.test2.armA_control.turns.length +
      summary.test2.armB1_uncached.turns.length +
      summary.test2.armB2_sessionCached.turns.length +
      summary.test3.armA_control.results.length +
      summary.test3.armB_treatment.results.length;

    assert.ok(rows.length >= 89, `Expected >= 89 live telemetry rows, got ${rows.length}`);
    assert.equal(rows.length, expectedRowCount);
    for (const row of rows) {
      if ('wanEgressBytes' in row) {
        assert.equal(row.wanEgressBytes, 0);
      }
    }
  });

  it('closes GATE-6.8, GATE-6.9, and GATE-6.10 against all mandatory live 12B thresholds', () => {
    const summary = JSON.parse(fs.readFileSync(SUMMARY_JSON_PATH, 'utf8')) as Stage2Summary;
    assert.equal(summary.gates.allPassed, true);

    // GATE-6.8 — Greenfield Multi-Surface Builder (> 65% fewer LoC, >= 85% Pass@1, 5/5 surfaces, 0 drift)
    const g68 = summary.gates['GATE-6.8'];
    assert.equal(g68.status, 'PASS');
    assert.ok(g68.locReductionPct > 65);
    assert.ok(g68.armBPassAt1Pct >= 85);
    assert.equal(summary.test3.armB_treatment.avgSurfacesActive, 5);
    assert.equal(summary.test3.armB_treatment.totalSchemaDriftCount, 0);
    assert.equal(summary.test3.armB_treatment.bootGoldenTestsPassPct, 100);
    assert.equal(summary.test3.armB_treatment.rawPiiLeakBytes, 0);

    // GATE-6.9 — Unseen NL Pass@1 (> 85%) + 5/5 TAU-01..TAU-05 + 0.0 B PII leak
    const g69 = summary.gates['GATE-6.9'];
    assert.equal(g69.status, 'PASS');
    assert.ok(g69.armBUnseen20PassAt1Pct >= 85);
    assert.equal(g69.tau5PassCount, 5);
    assert.equal(summary.test1.unseen20.armB.rawPiiLeakBytes, 0);
    assert.equal(summary.test1.tau5.rawPiiLeakInArmBBytes, 0);
    assert.equal(summary.test1.tau5.silentToctouOverwrites, 0);

    // GATE-6.10 — 50-Tool 10-Turn UDS Prompt Token Reduction (85% - 98.1%) + Workflow Export + Clean Eject
    const g610 = summary.gates['GATE-6.10'];
    assert.equal(g610.status, 'PASS');
    assert.ok(summary.test2.armB1_uncached.promptTokenReductionVsArmAPct >= 85);
    assert.ok(summary.test2.armB2_sessionCached.newPrefillReductionVsArmAPct >= 85);
    assert.ok(summary.test2.selfGrowPath0.graduationDurationMs < 5);
    assert.equal(summary.test2.residentCleanEject.cleanEjectPassed, true);
    const preservedFlags = Object.entries(summary.test2.residentCleanEject).filter(([k]) =>
      k.endsWith('Preserved')
    );
    assert.ok(preservedFlags.length >= 2);
    for (const [, v] of preservedFlags) {
      assert.equal(v, true);
    }
  });
});
