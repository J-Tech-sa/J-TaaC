/**
 * Track 6A, Track 6D & Phase 6 CPU Gates Behavioral Test Suite
 *
 * Strictly CPU-only (zero GPU, zero inference servers, isolated temp shmDir,
 * real behavioral runtime assertions over UDS and SQLite WAL).
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  resolveTaacAppSocketPath,
  resolveJAgentResidentSocketPath,
} from '../shared/deps.ts';
import { withTempBenchDir } from '../shared/metrics.ts';
import { runTrack6aCpuProof } from '../track-6a-harness/index.ts';
import { runTrack6dCpuMatrix } from '../track-6d-harness/index.ts';
import {
  evaluateAllPhase6CpuGates,
  loadVerifiedStage2Summary,
  renderBenchmarkScorecardMarkdown,
} from '../run-cpu-gates.ts';

describe('Phase 6 Pre-Link CPU Proof — Track 6A, Track 6D & Deterministic Gates', () => {
  it('separates forward J-TaaC app sockets from reverse J-Agent resident socket and rejects path traversal appId', async () => {
    await withTempBenchDir(async (tempDir) => {
      const appSock = resolveTaacAppSocketPath('zatca-slice', tempDir);
      const hostSock = resolveJAgentResidentSocketPath(tempDir);

      assert.ok(appSock.endsWith('/j-taac-app-zatca-slice.sock'));
      assert.ok(hostSock.endsWith('/j-agent-resident.sock'));
      assert.notEqual(appSock, hostSock);

      assert.throws(
        () => resolveTaacAppSocketPath('../escape', tempDir),
        (err: { code?: string; statusCode?: number }) =>
          err.code === 'ERR_INVALID_HOST_ID' && err.statusCode === 400
      );
    });
  });

  it('proves all 4 capabilities + clean eject in Track 6A over ephemeral Mode 0660 UDS', async () => {
    const r = await runTrack6aCpuProof();

    assert.equal(r.socketModeOctal, '0660');
    assert.ok(r.zoneA.maxTokensPerTool <= 15);
    assert.equal(r.zoneA.prefixImmutable, true);

    assert.ok(r.zoneB.maxHydrationTokens <= 850);
    assert.equal(r.zoneB.allDraft202012, true);
    assert.equal(r.zoneB.allGrammarLazy, true);
    assert.equal(r.zoneB.strictAdditionalPropsFalse, true);
    assert.ok(r.zoneB.triggersVerified.includes('<|thought|>'));
    assert.ok(r.zoneB.triggersVerified.includes('<|thought>'));

    assert.equal(r.untrustedEnvelope.injectionEscaped, true);
    assert.equal(r.untrustedEnvelope.truncatedAt512Ceiling, true);
    assert.equal(r.blobHandle.validRegex, true);
    assert.equal(r.blobHandle.zeroRawBase64InReceipt, true);

    assert.equal(r.reversePortProxy.udsSpecialistSucceeded, true);
    assert.equal(r.reversePortProxy.localFallbackSucceeded, true);
    assert.equal(r.reversePortProxy.wanBytes, 0);

    assert.equal(r.selfLearn.induced409StateDrift, true);
    assert.equal(r.selfLearn.induced403AuditorBlock, true);
    assert.equal(r.selfLearn.induced403Plane1Block, true);
    assert.equal(r.selfLearn.o1NormPreScreenExcludedRepeat, true);
    assert.equal(r.selfLearn.rawPiiBytesInErrorsAndDossiers, 0);

    assert.ok(r.selfGrow.exportedFixtureCount >= 5);
    assert.equal(r.selfGrow.path0Under5Ms, true);

    assert.equal(r.selfTrain.verifiedReceiptEligible, true);
    assert.equal(r.selfTrain.undoneReceiptRejected, true);
    assert.equal(r.selfTrain.plane1ReceiptRejected, true);
    assert.equal(r.selfTrain.unscrubbedReceiptRejected, true);

    assert.equal(r.cleanEject.instanceSocketUnlinked, true);
    assert.equal(r.cleanEject.instanceShmUnlinked, true);
    assert.equal(r.cleanEject.sharedSegmentAPreserved, true);
    assert.equal(r.cleanEject.sharedSegmentBPreserved, true);
    assert.equal(r.cleanEject.invalidHostIdRejected, true);
  });

  it('executes Track 6D 3-way operational matrix (Control A vs Treatment B1 vs Treatment B2) and certifies 12/12 Phase 6 gates with verified Stage 2 artifacts', async () => {
    // Verify fail-closed loader when null or missing before running full report
    assert.equal(loadVerifiedStage2Summary(null), null);
    assert.equal(loadVerifiedStage2Summary('benchmarks/results/does-not-exist.json'), null);
    const verifiedStage2 = loadVerifiedStage2Summary();
    assert.ok(verifiedStage2 !== null && verifiedStage2.gates.allPassed);

    const report = await evaluateAllPhase6CpuGates();

    // 9 deterministic CPU gates + 3 verified live-12B gates MUST all pass (0 PENDING_LIVE_12B)
    assert.equal(report.cpuGatesTotalCount, 9);
    assert.equal(report.cpuGatesPassedCount, 9);
    assert.equal(report.live12bGatesPassedCount, 3);
    assert.equal(report.totalGatesCount, 12);
    assert.equal(report.totalGatesPassedCount, 12);
    assert.equal(report.pendingLive12bCount, 0);
    assert.equal(report.allCpuGatesPassed, true);
    assert.equal(report.allGatesPassed, true);
    assert.ok(report.stage2Live12b !== null);

    const byId = new Map(report.gates.map((g) => [g.gateId, g]));
    for (const gateId of [
      'GATE-6.1',
      'GATE-6.2',
      'GATE-6.3',
      'GATE-6.4',
      'GATE-6.5',
      'GATE-6.6',
      'GATE-6.7',
      'GATE-6.8',
      'GATE-6.9',
      'GATE-6.10',
      'GATE-6.11',
      'GATE-6.12',
    ]) {
      assert.equal(byId.get(gateId)?.status, 'PASS', `Expected ${gateId} to PASS`);
    }

    const scorecardMd = renderBenchmarkScorecardMarkdown(report);
    assert.ok(scorecardMd.includes('## 1. World SDK Head-to-Head Matrix'));
    assert.ok(scorecardMd.includes('12 / 12 PASS'));
    assert.ok(scorecardMd.includes('## 5. Stage 2 Live'));
    assert.ok(!scorecardMd.includes('PENDING_LIVE_12B'));

    // Track 6D operational contrasts
    const { controlA, treatmentB1, treatmentB2, b1IrreversibleGate, b2DualWireProof } =
      report.track6d;

    assert.ok(controlA.outboundPiiLeakBytes > 0);
    assert.equal(controlA.toctouRejectionRatePct, 0);
    assert.equal(controlA.undoRecoveryRatePct, 0);

    assert.equal(treatmentB1.outboundPiiLeakBytes, 0);
    assert.equal(treatmentB1.ledgerPiiLeakBytes, 0);
    assert.equal(treatmentB1.toctouRejectionRatePct, 100);
    assert.equal(treatmentB1.undoRecoveryRatePct, 100);
    assert.ok(treatmentB1.uncachedSchemaReductionPctVsControlA >= 85);

    assert.equal(b1IrreversibleGate.dryRunReversibleFlag, false);
    assert.equal(b1IrreversibleGate.unapprovedExecuteBlocked, true);
    assert.equal(b1IrreversibleGate.unconfirmedUserExecuteBlocked, true);
    assert.equal(b1IrreversibleGate.confirmedSupervisorExecuteSucceeded, true);
    assert.equal(b1IrreversibleGate.confirmedReceiptHasNoUndoToken, true);

    assert.equal(treatmentB2.outboundPiiLeakBytes, 0);
    assert.equal(treatmentB2.ledgerPiiLeakBytes, 0);
    assert.equal(treatmentB2.toctouRejectionRatePct, 100);
    assert.equal(treatmentB2.undoRecoveryRatePct, 100);
    assert.ok(treatmentB2.uncachedSchemaReductionPctVsControlA >= 85);

    assert.equal(b2DualWireProof.forwardAndReverseDistinct, true);
    assert.equal(b2DualWireProof.socketModeOctal, '0660');
    assert.equal(b2DualWireProof.flatWireDryRunExecuteUndoPassed, true);
    assert.equal(b2DualWireProof.nestedJAgentV1DryRunExecuteUndoPassed, true);
    assert.equal(b2DualWireProof.nestedJAgentV1OkFieldTrue, true);
    assert.equal(b2DualWireProof.unverifiedHttpHeaderSpoofBlocked, true);
  });
});
