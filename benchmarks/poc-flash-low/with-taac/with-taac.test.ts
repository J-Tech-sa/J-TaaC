import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runWithTaacPoc } from './operator-run.ts';
import { createPocRuntime } from './registry.ts';

describe('Track 6 POC — With J-TaaC SDK Benchmark & Verification Suite', () => {
  it('boots runtime and verifies all 9 tools pass boot-time goldenTests', async () => {
    const { registry, runtime } = await createPocRuntime();
    assert.ok(registry);
    assert.ok(runtime);
    assert.equal(registry.listTools().length, 9);
  });

  it('executes full 9-turn operator run covering all 3 use cases and invariants', async () => {
    const results = await runWithTaacPoc();

    // 1. Code Metrics Verification
    assert.ok(results.codeMetrics.totalFiles >= 4, 'Must have >= 4 source files');
    assert.ok(results.codeMetrics.totalLoc > 0, 'LoC must be non-zero');
    assert.equal(results.codeMetrics.duplicateSchemaFiles, 0, 'Must have 0 duplicate schema files');
    assert.equal(results.codeMetrics.all4SurfacesProjected, true, 'All 4 surfaces projected from single core');

    // 2. Token Metrics Verification
    // Zone A Compact Catalog <= 15 tokens per tool => 9 tools <= 135 tokens
    assert.ok(
      results.tokenMetrics.zoneACompactCatalogTokens <= 135,
      `Zone A compact catalog tokens (${results.tokenMetrics.zoneACompactCatalogTokens}) must be <= 135`
    );
    assert.ok(
      results.tokenMetrics.totalZoneBTokens9Turns > 0,
      'Zone B on-demand hydration tokens must be computed'
    );

    // 3. Execution Results: Use Case 1 (Tax Billing & Customer Data Privacy)
    assert.equal(results.executionResults.customerRegisterData.customerId, 'cust_saudi_01');
    assert.equal(
      results.executionResults.rawPiiLeakedInAiOutput,
      false,
      'Zero raw PII leaked in AI recipient output'
    );
    assert.equal(
      results.executionResults.piiRefTokensUsedInFollowUp,
      true,
      'PII ref tokenized correctly into pii_ref:* handle'
    );
    assert.equal(results.executionResults.invoiceIssueData.invoiceId, 'inv_zatca_001');
    assert.equal(results.executionResults.invoiceIssueData.vatCents, 3000); // 15% of 20000 = 3000
    assert.equal(results.executionResults.invoiceIssueData.totalCents, 23000);
    assert.equal(
      results.executionResults.invoiceDiscountConflictStatus,
      409,
      'Concurrent invoice modification blocked with 409'
    );
    assert.equal(
      results.executionResults.invoiceDiscountConflictCode,
      'ERR_DRYRUN_STATE_DRIFT',
      'Conflict code is ERR_DRYRUN_STATE_DRIFT'
    );
    assert.equal(
      results.executionResults.invoiceDiscountUndone,
      true,
      '1-step undo successfully restored invoice'
    );
    assert.equal(
      results.executionResults.invoiceRestoredTotalCents,
      23000,
      'Restored total cents matches original pre-discount total'
    );

    // 4. Execution Results: Use Case 2 (Seat Booking & Mistake Undo)
    assert.equal(results.executionResults.seatReserveSuccess.seatNumber, 'A-12');
    assert.equal(
      results.executionResults.seatReserveDoubleBookingStatus,
      409,
      'Double-booking A-12 blocked with 409'
    );
    assert.equal(
      results.executionResults.seatReserveDoubleBookingCode,
      'ERR_DRYRUN_STATE_DRIFT',
      'Double-booking blocked with ERR_DRYRUN_STATE_DRIFT'
    );
    assert.equal(
      results.executionResults.seatReserveUndone,
      true,
      'Seat A-12 mistake undone in 1 step'
    );
    assert.equal(
      results.executionResults.seatReserveNewBookingSuccess.seatNumber,
      'B-04',
      'Follow-up booking for seat B-04 succeeded'
    );
    assert.equal(
      results.executionResults.smsSendAuditorBlockedStatus,
      403,
      'Auditor role blocked from mutating SMS tool with 403'
    );
    assert.equal(
      results.executionResults.smsSendUnconfirmedBlockedStatus,
      403,
      'Unconfirmed irreversible carrier SMS blocked with 403'
    );
    assert.equal(
      results.executionResults.smsSendConfirmedSuccess.dispatched,
      true,
      'Supervisor confirmed SMS dispatch succeeded'
    );

    // 5. Execution Results: Use Case 3 (Team Task Board & Auditor Read-Only)
    assert.equal(results.executionResults.taskCreateSuccess.taskId, 'task_infra_01');
    assert.equal(results.executionResults.taskBulkMoveInitialCounts, 10);
    assert.equal(
      results.executionResults.taskBulkMoveUndone,
      true,
      '1-step atomic undo restored all 10 tasks back to This Week'
    );
    assert.equal(results.executionResults.taskBulkMoveRestoredCounts, 10);
    assert.equal(
      typeof results.executionResults.boardSummaryAuditorSuccess.totalTasks,
      'number',
      'Auditor can read board summary'
    );
    assert.equal(
      results.executionResults.auditorMutationBlockedStatus,
      403,
      'Auditor mutation attempt on task.create blocked with 403'
    );

    // 6. Surface Projection Confirmation
    assert.equal(results.executionResults.httpOpenApiAvailable, true);
    assert.ok(results.executionResults.openApiRouteCount > 0);
    assert.equal(results.executionResults.mcpToolsExposed, 9);
    assert.equal(results.executionResults.uiFormDescriptorsCompiled, 9);
    assert.equal(results.executionResults.residentUdsActive, true);
  });
});
