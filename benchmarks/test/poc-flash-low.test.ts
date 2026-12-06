/**
 * Head-to-Head Behavioral Test Suite: gemini-3-flash-preview (Low) PoC
 * Control Arm (`without-sdk/`) vs. Treatment Arm (`with-taac/`)
 *
 * Exercises both unmodified gemini-3-flash-preview (Low) artifacts across all 3 real-world
 * use cases and verifies surface projection, cross-surface schema drift, adversarial
 * security/undo probes, startup goldenTests, and progressive-disclosure token budgets.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { evaluatePocFlashLow } from '../poc-flash-low/evaluate-poc.ts';

describe('gemini-3-flash-preview (Low) Head-to-Head PoC — Without SDK vs With J-TaaC', () => {
  it('executes both raw builder workflows cleanly and proves 5-surface projection with 0 glue files', async () => {
    const report = await evaluatePocFlashLow();

    // Both builder arms complete their own 9-turn functional workflows
    assert.equal(report.withoutSdkRun.turns.length, 9);
    assert.equal(report.withoutSdkRun.verification.seatUndoRestored, true);
    assert.equal(report.withoutSdkRun.verification.invoiceUndoRestored, true);
    assert.equal(report.withoutSdkRun.verification.taskBatchUndoRestored, true);

    assert.equal(report.withTaacRun.codeMetrics.all4SurfacesProjected, true);
    assert.equal(report.withTaacRun.codeMetrics.duplicateSchemaFiles, 0);
    assert.equal(report.withTaacRun.executionResults.invoiceDiscountUndone, true);
    assert.equal(report.withTaacRun.executionResults.seatReserveUndone, true);
    assert.equal(report.withTaacRun.executionResults.taskBulkMoveUndone, true);

    // Architecture & duplicate glue audit
    assert.equal(report.builderTelemetry.withoutSdk.duplicateSurfaceGlueFiles, 4);
    assert.ok(report.builderTelemetry.withoutSdk.duplicateSurfaceGlueLoc >= 800);
    assert.equal(report.builderTelemetry.withoutSdk.surfacesCoveredCount, 3);

    assert.equal(report.builderTelemetry.withTaac.duplicateSurfaceGlueFiles, 0);
    assert.equal(report.builderTelemetry.withTaac.duplicateSurfaceGlueLoc, 0);
    assert.equal(report.builderTelemetry.withTaac.surfacesCoveredCount, 5);
  });

  it('catches 6 real cross-surface schema drift defects in without-sdk while proving 0 drift in with-taac', async () => {
    const { schemaDrift } = await evaluatePocFlashLow();

    assert.equal(schemaDrift.withoutSdkMissingUiFormsCount, 5);
    assert.equal(schemaDrift.withoutSdkAgentToolsMissingRegexCount, 2);
    assert.equal(schemaDrift.withoutSdkBulkMoveUiTypeMismatchFailed404, true);
    assert.equal(schemaDrift.withoutSdkTaskColumnRequiredMismatch, true);
    assert.equal(schemaDrift.withoutSdkRuntimeAcceptsInvalidEmailAndPhone, true);
    assert.equal(schemaDrift.withoutSdkRawQueryBackdoorExists, true);
    assert.equal(schemaDrift.withoutSdkTotalDriftDefects, 6);

    assert.equal(schemaDrift.withTaacUiFormsCount, 9);
    assert.equal(schemaDrift.withTaacTotalOperations, 9);
    assert.equal(schemaDrift.withTaacRegexPreservedInZoneB, true);
    assert.equal(schemaDrift.withTaacBulkMoveUiFieldType, 'array');
    assert.equal(schemaDrift.withTaacRuntimeRejectsInvalidEmailAndPhone, true);
    assert.equal(schemaDrift.withTaacTotalDriftDefects, 0);
  });

  it('proves adversarial resilience across PII round-trip, RBAC spoofing, preview binding, undo replay, and boot gates', async () => {
    const { adversarialProbes, tokenEfficiency } = await evaluatePocFlashLow();

    // Probe A: Bidirectional PII round-trip + raw leak + QR handle
    assert.equal(adversarialProbes.probeA_PiiAndQr.withoutSdkAiFollowUpWithReturnedIdSucceeded, false);
    assert.ok(adversarialProbes.probeA_PiiAndQr.withoutSdkHttpRawBackdoorLeakedBytes > 0);
    assert.equal(adversarialProbes.probeA_PiiAndQr.withTaacAiOutboundRawPiiBytes, 0);
    assert.equal(adversarialProbes.probeA_PiiAndQr.withTaacAiFollowUpWithPiiRefSucceeded, true);
    assert.equal(adversarialProbes.probeA_PiiAndQr.withTaacHumanViewMasked, true);
    assert.equal(adversarialProbes.probeA_PiiAndQr.withTaacUdsRoundTripZeroPii, true);
    assert.equal(adversarialProbes.probeA_PiiAndQr.withTaacQrUsesBlobHandle, true);

    // Probe B: Header spoofing & RBAC enforcement
    assert.equal(adversarialProbes.probeB_HeaderSpoofAndRbac.withoutSdkUnauthenticatedDefaultsToAdmin, true);
    assert.equal(adversarialProbes.probeB_HeaderSpoofAndRbac.withoutSdkHeaderSpoofAdminSucceeded, true);
    assert.equal(adversarialProbes.probeB_HeaderSpoofAndRbac.withoutSdkLowRoleUserSelfConfirmedIrreversibleSms, true);
    assert.equal(adversarialProbes.probeB_HeaderSpoofAndRbac.withoutSdkLowRoleUserUndidAdminInvoice, true);

    assert.equal(adversarialProbes.probeB_HeaderSpoofAndRbac.withTaacUnauthenticatedBlocked403, true);
    assert.equal(adversarialProbes.probeB_HeaderSpoofAndRbac.withTaacHeaderSpoofBlocked403, true);
    assert.equal(adversarialProbes.probeB_HeaderSpoofAndRbac.withTaacRecipientSpoofBlocked403, true);
    assert.equal(adversarialProbes.probeB_HeaderSpoofAndRbac.withTaacLowRoleUserBlockedOnSms403, true);
    assert.equal(adversarialProbes.probeB_HeaderSpoofAndRbac.withTaacLowRoleUserBlockedOnTeamUndo403, true);

    // Probe C: Preview approval binding & optimistic state drift
    assert.equal(adversarialProbes.probeC_PreviewTokenAndConcurrency.withoutSdkPostPreviewAmountTamperSucceeded, true);
    assert.equal(adversarialProbes.probeC_PreviewTokenAndConcurrency.withoutSdkOmittedVersionBypassedConflict, true);

    assert.equal(adversarialProbes.probeC_PreviewTokenAndConcurrency.withTaacMissingPreviewTokenBlocked403, true);
    assert.equal(adversarialProbes.probeC_PreviewTokenAndConcurrency.withTaacPostPreviewAmountTamperBlocked403, true);
    assert.equal(adversarialProbes.probeC_PreviewTokenAndConcurrency.withTaacPostPreviewStripVersionBlocked403, true);
    assert.equal(adversarialProbes.probeC_PreviewTokenAndConcurrency.withTaacForgedPreviewTokenBlocked403, true);
    assert.equal(adversarialProbes.probeC_PreviewTokenAndConcurrency.withTaacConcurrentDriftBlocked409, true);
    assert.equal(adversarialProbes.probeC_PreviewTokenAndConcurrency.withTaacRawPortsOmittedBothDetectedDrift, false);
    assert.equal(adversarialProbes.probeC_PreviewTokenAndConcurrency.withTaacStoreStateHashOmittedBothBlocked409, true);

    // Probe D: Double-undo replay & apples-to-apples first-time stale seat undo
    assert.equal(adversarialProbes.probeD_DoubleUndoAndStaleSnapshot.withoutSdkDoubleUndoStatus, 400);
    assert.equal(adversarialProbes.probeD_DoubleUndoAndStaleSnapshot.withoutSdkOutOfOrderDiscountUndoOverwroteNewer, true);
    assert.equal(adversarialProbes.probeD_DoubleUndoAndStaleSnapshot.withoutSdkFirstTimeStaleSeatUndoDeletedSecondAttendeeSeat, true);
    assert.equal(adversarialProbes.probeD_DoubleUndoAndStaleSnapshot.withTaacDoubleUndoStatus, 409);
    assert.equal(adversarialProbes.probeD_DoubleUndoAndStaleSnapshot.withTaacDoubleUndoCode, 'ERR_ALREADY_UNDONE');
    assert.equal(adversarialProbes.probeD_DoubleUndoAndStaleSnapshot.withTaacRawSnapshotOutOfOrderDiscountUndoOverwroteNewer, true);
    assert.equal(adversarialProbes.probeD_DoubleUndoAndStaleSnapshot.withTaacFirstTimeStaleSeatUndoPreservedSecondAttendeeSeat, true);

    // Probe E: Boot-time goldenTests gate
    assert.equal(adversarialProbes.probeE_BootGoldenTestsGate.withoutSdkStartupSelfTestsCount, 0);
    assert.equal(adversarialProbes.probeE_BootGoldenTestsGate.withTaacStartupVerifiedToolsCount, 9);
    assert.equal(adversarialProbes.probeE_BootGoldenTestsGate.withTaacRejectsZeroGoldenTestTool, true);
    assert.equal(adversarialProbes.probeE_BootGoldenTestsGate.withTaacRejectsBrokenUndoSymmetryTool, true);

    // Token efficiency: >85% upfront reduction and >75% prefix-cached 9-turn reduction
    assert.equal(tokenEfficiency.withTaacUpfrontZoneATokens, 114);
    assert.ok(tokenEfficiency.upfrontReductionVsAgentToolsPct > 85);
    assert.ok(tokenEfficiency.upfrontReductionVsOpenApiPct > 90);
    assert.ok(tokenEfficiency.nineTurnPrefixCachedReductionVsAgentToolsPct > 75);
  });
});
