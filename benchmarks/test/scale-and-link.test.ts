/**
 * Behavioral Test Suite: 50-Tool Enterprise Scale & Cross-Repo Tarball Link Proof
 *
 * Verifies live CPU cold-boot across 50 distinct governed tools (5 domains, 100% goldenTests),
 * Zone A/B token budgets, SQLite WAL dryRun -> execute -> undo cycle with 0.0 B disk PII,
 * and external isolated pnpm workspace consumption across all 6 public entrypoints.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runScaleAndLinkBench } from '../scale-and-link-bench/index.ts';

describe('Phase 6 Section 4 — 50-Tool Cold-Boot Scale & Cross-Repo Tarball Link Proof', () => {
  it('cold-boots 50 distinct governed tools with SQLite WAL and verifies external 6-entrypoint tarball link', async () => {
    const report = await runScaleAndLinkBench();

    // Part A: 50-tool enterprise cold-boot & progressive-disclosure budgets
    assert.equal(report.scale50.totalToolsRegistered, 50);
    assert.equal(report.scale50.distinctDomainsCount, 5);
    assert.ok(report.scale50.totalGoldenTestsExecutedAtBoot >= 50);
    assert.ok(report.scale50.coldBootRegistry50ToolsMs > 0);
    assert.ok(report.scale50.coldBootRuntimeAndSqliteWalMs > 0);
    assert.equal(report.scale50.sqliteJournalMode, 'wal');

    assert.ok(report.scale50.zoneA50CatalogTokens <= 750);
    assert.ok(report.scale50.maxZoneATokensPerTool <= 15);
    assert.ok(report.scale50.staticReductionVsJsonSchemaPct > 90);
    assert.ok(report.scale50.staticReductionVsOpenApiPct > 95);

    assert.equal(report.scale50.zoneBHydrationLatencyMs.count, 50);
    assert.ok(report.scale50.maxZoneBHydratedTokens <= 850);
    assert.equal(report.scale50.strictOpenAiSchemasCompiledCount, 50);

    assert.equal(report.scale50.sqliteWalDryRunExecuteUndoLatencyMs.count, 50);
    assert.equal(report.scale50.sqliteWalDiskPiiLeakBytes, 0);

    // Part B: External sibling-repo consumer workspace over .tarballs/j-tech-sa-taac*.tgz
    assert.equal(report.externalLink.tarballsVerifiedCount, 5);
    assert.ok(report.externalLink.tarballsTotalBytes > 100_000);
    assert.equal(report.externalLink.isolatedNodeLinkerVerified, true);
    assert.equal(report.externalLink.zeroRegistryFetchForJTech, true);
    assert.equal(report.externalLink.entrypointsVerified.length, 6);
    assert.equal(report.externalLink.all6EntrypointsImported, true);
    assert.equal(report.externalLink.udsModeOctal, '0660');
    assert.equal(report.externalLink.forwardAndReverseSocketsDistinct, true);
    assert.equal(report.externalLink.udsFlatDryRunExecuteUndoPassed, true);
    assert.equal(report.externalLink.udsNestedJAgentV1Passed, true);
    assert.equal(report.externalLink.httpContextFactoryExecuteUndoPassed, true);
    assert.equal(report.externalLink.httpUnauthenticatedBlocked403, true);
    assert.equal(report.externalLink.outboundAndSqlitePiiLeakBytes, 0);

    assert.equal(report.allInvariantsPassed, true);
  });
});
