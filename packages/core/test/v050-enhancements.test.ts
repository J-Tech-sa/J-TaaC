// SPDX-License-Identifier: Apache-2.0
/**
 * J-TaaC v0.5.0 Enhancements & PDPL Re-Entrancy Hardening Suite
 *
 * Covers:
 * - Per-loop non-shared pii_ref regex fixing re-entrancy infinite loop in scrubFreeTextPii
 * - Step-up confirmation enforcement on sensitive `mutates: false` tools
 * - Always-on AWS/JWT scrubbers, opt-in CYBER_INDICATOR_PII_PATTERNS, and DryRunReceipt.blastRadius
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { webcrypto } from 'node:crypto';

if (!globalThis.crypto || !(globalThis.crypto as any).subtle) {
  (globalThis as any).crypto = webcrypto;
}

import {
  z,
  pii,
  defineTool,
  createRegistry,
  ToolRegistry,
  InMemoryUndoLedger,
  createRuntime,
  PiiSessionVault,
  CYBER_INDICATOR_PII_PATTERNS,
  scrubFreeTextPii,
  scrubDryRunReceipt,
  collectPiiHandlesFromValue,
  detokenizeInbound,
  restoreTokensInRam,
  projectOutboundForRecipient,
  toUiFormDescriptor,
  TaacError,
  TAAC_ERROR_CODES,
  type DryRunBlastRadius,
  type ToolContext,
} from '../src/index.ts';
import {
  CYBER_INDICATOR_PII_PATTERNS as nodeCyberPatterns,
  scrubFreeTextPii as nodeScrubFreeTextPii,
} from '../src/node/index.ts';

function makeContext(overrides?: Partial<ToolContext>): ToolContext {
  return {
    tenantId: 'tenant-ops-01',
    callerId: 'operator-01',
    callerRole: 'team',
    idempotencyKey: `idem-${Math.random().toString(36).slice(2)}`,
    ports: {},
    computeStateHash: async () => 'state-hash-ops-01',
    nowIso: () => '2026-12-12T10:00:00.000Z',
    nowMs: () => 1_797_069_600_000,
    ...overrides,
  };
}

describe('J-TaaC v0.5.0 Core Enhancements & Re-Entrancy Fix', () => {
  describe('PDPL scrubFreeTextPii Re-Entrancy Safety', () => {
    it('handles mixed vault-registered PII, existing pii_ref handles, and >= 2 free-text PII patterns without RangeError', () => {
      const vault = new PiiSessionVault('v050-reentrancy-secret-32-bytes!!');
      const tenantId = 'tenant-reentrancy';

      const rawId = '1098765432';
      const rawIban = 'SA0380000000608010167519';
      const existingHandle = vault.tokenize(rawId, 'national_id', tenantId);
      const secondHandle = vault.tokenize('2011223344', 'iqama', tenantId);
      vault.tokenize(rawIban, 'saudi_iban', tenantId);

      const sampleJwt =
        'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c';
      const mixedPayload = [
        `Pre=${rawId}`,
        `Existing=${existingHandle}`,
        `Iban=${rawIban}`,
        `Email=ops.lead@j-tech.sa`,
        `Phone=0551234567`,
        `Card=4111-2222-3333-1234`,
        `Aws=AKIAIOSFODNN7EXAMPLE`,
        `Jwt=${sampleJwt}`,
        `Trailing=${secondHandle}`,
      ].join(' | ');

      const aiStart = performance.now();
      const aiScrubbed = scrubFreeTextPii(mixedPayload, vault, 'ai', tenantId);
      const aiMs = performance.now() - aiStart;

      assert.ok(aiMs < 50, `Expected fast non-reentrant AI scrub, took ${aiMs.toFixed(2)} ms`);
      assert.ok(aiScrubbed.includes(existingHandle));
      assert.ok(aiScrubbed.includes(secondHandle));
      for (const secret of [
        rawId,
        rawIban,
        'ops.lead@j-tech.sa',
        '0551234567',
        '4111-2222-3333-1234',
        'AKIAIOSFODNN7EXAMPLE',
        sampleJwt,
      ]) {
        assert.equal(aiScrubbed.includes(secret), false, `Expected '${secret}' to be tokenized`);
      }

      const handles = [...collectPiiHandlesFromValue(aiScrubbed)];
      assert.equal(handles.length, 8);
      assert.equal(detokenizeInbound(aiScrubbed, vault, undefined, tenantId).includes(rawId), true);
      assert.equal(
        String(restoreTokensInRam(aiScrubbed, vault, tenantId, { strict: true })).includes(sampleJwt),
        true
      );

      const humanStart = performance.now();
      const humanScrubbed = scrubFreeTextPii(mixedPayload, vault, 'human', tenantId);
      const humanMs = performance.now() - humanStart;

      assert.ok(humanMs < 50, `Expected fast non-reentrant human scrub, took ${humanMs.toFixed(2)} ms`);
      for (const secret of [
        rawId,
        rawIban,
        '2011223344',
        'ops.lead@j-tech.sa',
        '0551234567',
        '4111-2222-3333-1234',
        'AKIAIOSFODNN7EXAMPLE',
        sampleJwt,
        'pii_ref:',
      ]) {
        assert.equal(humanScrubbed.includes(secret), false, `Expected '${secret}' to be masked for human`);
      }
      assert.ok(humanScrubbed.includes('1******432'));
      assert.ok(humanScrubbed.includes('2******344'));
      assert.ok(humanScrubbed.includes('o***@j-tech.sa'));
      assert.ok(humanScrubbed.includes('AKIA************MPLE'));
      assert.ok(humanScrubbed.includes('eyJ***.***.***sw5c'));

      const projectedHuman = projectOutboundForRecipient(
        { summary: aiScrubbed },
        vault,
        'human',
        undefined,
        tenantId
      ) as { summary: string };
      assert.equal(projectedHuman.summary.includes('pii_ref:'), false);
    });
  });

  describe('Step-Up Enforcement on Sensitive mutates: false Tools', () => {
    it('enforces requiresStepUp on read-only tools across auditor, user, and team floors without requiring dryRunApprovalToken or writing UndoLedger', async () => {
      let executions = 0;

      const sensitiveReadTeam = defineTool({
        id: 'vault.readSecretTeam',
        version: '1.0.0',
        summary: 'Read sensitive investigation evidence',
        mutates: false,
        policy: {
          minRole: 'team',
          requiresStepUp: true,
          stepUpReason: 'Decrypt forensic payload',
        },
        input: z.object({ caseId: z.string() }),
        output: z.object({ secret: z.string() }),
        execute: async (input) => {
          executions += 1;
          return { data: { secret: `case:${input.caseId}` } };
        },
        goldenTests: [
          {
            name: 'boot team read step-up',
            input: { caseId: 'CASE-01' },
            expectOutput: (o) => o.secret === 'case:CASE-01',
          },
        ],
      });

      const sensitiveReadAuditor = defineTool({
        id: 'audit.exportSensitiveLog',
        version: '1.0.0',
        summary: 'Export sealed audit log slice',
        mutates: false,
        policy: {
          minRole: 'auditor',
          requiresStepUp: true,
          stepUpReason: 'Auditor step-up attestation required',
        },
        input: z.object({ windowId: z.string() }),
        output: z.object({ exported: z.boolean() }),
        execute: async () => {
          executions += 1;
          return { data: { exported: true } };
        },
        goldenTests: [
          {
            name: 'boot auditor read step-up',
            input: { windowId: 'W-01' },
            expectOutput: (o) => o.exported === true,
          },
        ],
      });

      const sensitiveReadUser = defineTool({
        id: 'profile.readCredentialMetadata',
        version: '1.0.0',
        summary: 'Inspect own security metadata',
        mutates: false,
        policy: {
          minRole: 'user',
          requiresStepUp: (input: { includeTokens: boolean }) => input.includeTokens,
          stepUpReason: 'User MFA required for token inspection',
        },
        input: z.object({ includeTokens: z.boolean() }),
        output: z.object({ ok: z.boolean() }),
        execute: async () => {
          executions += 1;
          return { data: { ok: true } };
        },
        goldenTests: [
          {
            name: 'boot user read step-up',
            input: { includeTokens: true },
            expectOutput: (o) => o.ok === true,
          },
        ],
      });

      const ledger = new InMemoryUndoLedger();
      const registry = await createRegistry([
        sensitiveReadTeam,
        sensitiveReadAuditor,
        sensitiveReadUser,
      ]);
      executions = 0;

      const runtime = createRuntime({
        registry,
        undoLedger: ledger,
        systemSecret: 'v050-readonly-stepup-secret-001',
      });

      // dryRun reports requiresStepUp on mutates: false
      const dryReceipt = await runtime.dryRun(
        sensitiveReadTeam.id,
        makeContext({ callerRole: 'team' }),
        { caseId: 'CASE-99' }
      );
      assert.equal(dryReceipt.requiresStepUp, true);
      assert.equal(dryReceipt.stepUpReason, 'Decrypt forensic payload');
      assert.equal(dryReceipt.requiresSupervisorConfirmation, true);

      // Unconfirmed team execution fails closed with 403 ERR_RBAC_DENIED
      await assert.rejects(
        () =>
          runtime.execute(
            sensitiveReadTeam.id,
            makeContext({ callerRole: 'team' }),
            { caseId: 'CASE-99' }
          ),
        (err: unknown) =>
          err instanceof TaacError &&
          err.code === TAAC_ERROR_CODES.ERR_RBAC_DENIED &&
          err.statusCode === 403
      );

      // irreversibleConfirmed alone does NOT satisfy step-up on mutates: false
      await assert.rejects(
        () =>
          runtime.execute(
            sensitiveReadTeam.id,
            makeContext({
              callerRole: 'team',
              irreversibleConfirmed: true,
              attestedIrreversible: true,
            }),
            { caseId: 'CASE-99' },
            { irreversibleConfirmed: true, attestedIrreversible: true }
          ),
        (err: unknown) =>
          err instanceof TaacError &&
          err.code === TAAC_ERROR_CODES.ERR_RBAC_DENIED &&
          err.statusCode === 403
      );

      // verifyStepUp returning false rejects
      await assert.rejects(
        () =>
          runtime.execute(
            sensitiveReadTeam.id,
            makeContext({ callerRole: 'team' }),
            { caseId: 'CASE-99' },
            { verifyStepUp: async () => false }
          ),
        (err: unknown) =>
          err instanceof TaacError &&
          err.code === TAAC_ERROR_CODES.ERR_RBAC_DENIED &&
          err.statusCode === 403
      );

      // Auditor cannot execute team-tier read tool
      await assert.rejects(
        () =>
          runtime.execute(
            sensitiveReadTeam.id,
            makeContext({ callerRole: 'auditor', stepUpConfirmed: true }),
            { caseId: 'CASE-99' }
          ),
        (err: unknown) =>
          err instanceof TaacError &&
          err.code === TAAC_ERROR_CODES.ERR_RBAC_DENIED &&
          err.statusCode === 403
      );

      // Auditor-tier read step-up tool rejects unconfirmed auditor, allows confirmed auditor
      await assert.rejects(
        () =>
          runtime.execute(
            sensitiveReadAuditor.id,
            makeContext({ callerRole: 'auditor' }),
            { windowId: 'W-2' }
          ),
        (err: unknown) =>
          err instanceof TaacError &&
          err.code === TAAC_ERROR_CODES.ERR_RBAC_DENIED &&
          err.statusCode === 403
      );
      const auditorOk = await runtime.execute(
        sensitiveReadAuditor.id,
        makeContext({ callerRole: 'auditor', stepUpConfirmed: true }),
        { windowId: 'W-2' }
      );
      assert.equal(auditorOk.data.exported, true);
      assert.equal(auditorOk.undoToken, undefined);

      // Dynamic predicate: includeTokens=false skips step-up; includeTokens=true enforces it for 'user'
      const userNoStepUp = await runtime.execute(
        sensitiveReadUser.id,
        makeContext({ callerRole: 'user' }),
        { includeTokens: false }
      );
      assert.equal(userNoStepUp.data.ok, true);

      await assert.rejects(
        () =>
          runtime.execute(
            sensitiveReadUser.id,
            makeContext({ callerRole: 'user' }),
            { includeTokens: true }
          ),
        (err: unknown) =>
          err instanceof TaacError &&
          err.code === TAAC_ERROR_CODES.ERR_RBAC_DENIED &&
          err.statusCode === 403
      );

      const userWithVerify = await runtime.execute(
        sensitiveReadUser.id,
        makeContext({ callerRole: 'user' }),
        { includeTokens: true },
        { verifyStepUp: async ({ context }) => context.callerRole === 'user' }
      );
      assert.equal(userWithVerify.data.ok, true);

      // Team execution succeeds with stepUpConfirmed without dryRunApprovalToken or UndoLedger record
      const teamOk = await runtime.execute(
        sensitiveReadTeam.id,
        makeContext({ callerRole: 'team', stepUpConfirmed: true }),
        { caseId: 'CASE-99' }
      );
      assert.equal(teamOk.data.secret, 'case:CASE-99');
      assert.equal(teamOk.undoToken, undefined);
      assert.equal(executions, 4);
      assert.equal(ledger.size(), 0);
    });
  });

  describe('Credential & Network-Indicator PII Recognizers & DryRunReceipt.blastRadius', () => {
    it('scrubs aws_access_key and jwt_bearer by default while keeping ipv4_public and mac_address strictly opt-in', () => {
      assert.strictEqual(CYBER_INDICATOR_PII_PATTERNS, nodeCyberPatterns);
      assert.strictEqual(scrubFreeTextPii, nodeScrubFreeTextPii);

      const vault = new PiiSessionVault('v050-indicator-pii-secret-32b!!');
      const tenantId = 'tenant-ops';
      const jwt =
        'eyJhbGciOiJIUzI1NiJ9.eyJ1c2VySWQiOiIxMjM0NTY3ODkwIn0.dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
      const awsKey = 'AKIAIOSFODNN7EXAMPLE';
      const asiaKey = 'ASIA1234567890ABCDEF';
      const publicIp = '203.0.113.45';
      const publicIp172 = '172.32.0.10';
      const publicIp100 = '100.128.0.5';
      const macColon = '00:1A:2B:3C:4D:5E';
      const macDash = 'aa-bb-cc-dd-ee-ff';
      const nonPublic =
        'rfc1918=10.0.0.1,172.16.5.4,172.31.255.254,192.168.1.50 lo=127.0.0.1 ll=169.254.169.254 cgnat=100.64.1.1,100.127.255.254 zero=0.0.0.1 mcast=224.0.0.1 bcast=255.255.255.255 bad=256.1.1.1 ver=v1.2.3.4';

      const msg = `aws=${awsKey} sts=${asiaKey} jwt=${jwt} src=${publicIp} gw=${publicIp172} peer=${publicIp100} mac=${macColon},${macDash} ${nonPublic}`;

      // Default vault & call: AWS + JWT scrubbed; public IPs and MACs preserved for operational target queries
      const defaultAi = scrubFreeTextPii(msg, vault, 'ai', tenantId);
      assert.equal(defaultAi.includes(awsKey), false);
      assert.equal(defaultAi.includes(asiaKey), false);
      assert.equal(defaultAi.includes(jwt), false);
      assert.equal(defaultAi.includes(publicIp), true);
      assert.equal(defaultAi.includes(macColon), true);
      assert.equal(defaultAi.includes(macDash), true);
      assert.equal(defaultAi.includes(nonPublic), true);

      // Opt-in via scrubFreeTextPii options scrubs public IPv4 & MAC while preserving private/reserved IPs
      const optInAi = scrubFreeTextPii(msg, vault, 'ai', tenantId, {
        includeCyberIndicators: true,
      });
      assert.equal(optInAi.includes(publicIp), false);
      assert.equal(optInAi.includes(publicIp172), false);
      assert.equal(optInAi.includes(publicIp100), false);
      assert.equal(optInAi.includes(macColon), false);
      assert.equal(optInAi.includes(macDash), false);
      assert.equal(optInAi.includes(nonPublic), true);

      const optInHuman = scrubFreeTextPii(msg, vault, 'human', tenantId, {
        includeCyberIndicators: true,
      });
      assert.ok(optInHuman.includes('AKIA************MPLE'));
      assert.ok(optInHuman.includes('eyJ***.***.***EjXk'));
      assert.ok(optInHuman.includes('203.***.***.45'));
      assert.ok(optInHuman.includes('00:**:**:**:**:5E'));
      assert.ok(optInHuman.includes('aa-**-**-**-**-ff'));
      assert.equal(optInHuman.includes(nonPublic), true);

      // Vault-level includeCyberIndicators: true opt-in & per-call override false
      const cyberVault = new PiiSessionVault({
        sessionSecret: 'v050-cyber-vault-secret-32-bytes',
        includeCyberIndicators: true,
      });
      assert.equal(cyberVault.includeCyberIndicators, true);
      const vaultOptIn = scrubFreeTextPii(`Target ${publicIp} / ${macColon}`, cyberVault, 'ai');
      assert.equal(vaultOptIn.includes(publicIp), false);
      assert.equal(vaultOptIn.includes(macColon), false);

      const perCallDisabled = scrubFreeTextPii(
        `Target 198.51.100.77 / 11:22:33:44:55:66`,
        cyberVault,
        'ai',
        undefined,
        { includeCyberIndicators: false }
      );
      assert.equal(perCallDisabled.includes('198.51.100.77'), true);
      assert.equal(perCallDisabled.includes('11:22:33:44:55:66'), true);

      // Masking idempotency, fallback masks, and UI form placeholders
      assert.equal(vault.mask('AKIA************MPLE', 'aws_access_key'), 'AKIA************MPLE');
      assert.equal(vault.mask('eyJ***.***.***EjXk', 'jwt_bearer'), 'eyJ***.***.***EjXk');
      assert.equal(vault.mask('203.***.***.45', 'ipv4_public'), '203.***.***.45');
      assert.equal(vault.mask('00:**:**:**:**:5E', 'mac_address'), '00:**:**:**:**:5E');
      assert.equal(vault.fallbackCategoryMask('ipv4_public'), '***.***.***.***');
      assert.equal(vault.fallbackCategoryMask('mac_address'), '**:**:**:**:**:**');
      assert.equal(vault.fallbackCategoryMask('aws_access_key'), 'AKIA************0000');
      assert.equal(vault.fallbackCategoryMask('jwt_bearer'), 'eyJ***.***.***0000');

      const uiTool = defineTool({
        id: 'ops.inspectIndicators',
        version: '1.0.0',
        summary: 'Inspect network indicator',
        mutates: false,
        input: z.object({
          ip: pii(z.string(), { category: 'ipv4_public' }),
          mac: pii(z.string(), { category: 'mac_address' }),
          key: pii(z.string(), { category: 'aws_access_key' }),
          jwt: pii(z.string(), { category: 'jwt_bearer' }),
        }),
        output: z.object({ ok: z.boolean() }),
        execute: async () => ({ data: { ok: true } }),
      });
      const formDesc = toUiFormDescriptor(uiTool);
      assert.equal(formDesc.fields[0]?.maskedPlaceholder, '203.***.***.45');
      assert.equal(formDesc.fields[1]?.maskedPlaceholder, '00:**:**:**:**:5E');
      assert.equal(formDesc.fields[2]?.maskedPlaceholder, 'AKIA************MPLE');
      assert.equal(formDesc.fields[3]?.maskedPlaceholder, 'eyJ***.***.***5678');

      // Sentence-ending period regression check: public IPv4 at end of sentence is scrubbed while OIDs & hostnames stay intact
      const freshIndicatorVault = new PiiSessionVault({
        sessionSecret: 'v050-ipv4-sentence-end-secret32!',
        includeCyberIndicators: true,
      });
      const sentenceAi = scrubFreeTextPii(
        'Blocked attacker 8.8.8.8.',
        freshIndicatorVault,
        'ai',
        tenantId
      );
      assert.equal(sentenceAi.includes('8.8.8.8'), false);
      assert.match(sentenceAi, /^Blocked attacker pii_ref:[a-f0-9]{16}\.$/);

      const sentenceHuman = scrubFreeTextPii(
        'Blocked attacker 8.8.8.8.',
        freshIndicatorVault,
        'human',
        tenantId
      );
      assert.equal(sentenceHuman, 'Blocked attacker 8.***.***.8.');

      const freshBoundaryVault = new PiiSessionVault({
        sessionSecret: 'v050-ipv4-boundary-secret-32b!!',
        includeCyberIndicators: true,
      });
      assert.equal(
        scrubFreeTextPii('OID 1.2.3.4.5', freshBoundaryVault, 'ai', tenantId),
        'OID 1.2.3.4.5'
      );
      assert.equal(
        scrubFreeTextPii('8.8.8.8.example', freshBoundaryVault, 'ai', tenantId),
        '8.8.8.8.example'
      );
    });

    it('processes 40,000-char adversarial AWS, JWT, IPv4, and MAC payloads in linear time (< 25 ms)', () => {
      const vault = new PiiSessionVault({
        sessionSecret: 'v050-redos-cyber-secret-32-bytes',
        includeCyberIndicators: true,
      });
      scrubFreeTextPii('AKIAIOSFODNN7EXAMPLE 203.0.113.45 00:1A:2B:3C:4D:5E', vault, 'ai');

      const adversarialPayloads = [
        'eyJ' + 'a'.repeat(40_000),
        'eyJaaaaaaaa.'.repeat(3_200),
        'eyJ' + 'a'.repeat(18_000) + '.eyJ' + 'b'.repeat(18_000),
        'AKIA'.repeat(10_000),
        '1.'.repeat(15_000),
        '00:'.repeat(12_000),
      ];

      for (const payload of adversarialPayloads) {
        const start = performance.now();
        const result = scrubFreeTextPii(payload, vault, 'ai');
        const elapsed = performance.now() - start;
        assert.equal(result, payload);
        assert.ok(elapsed < 25, `Expected < 25 ms for len=${payload.length}, took ${elapsed.toFixed(2)} ms`);
      }
    });

    it('preserves and PII-scrubs DryRunReceipt.blastRadius across dryRunTool and scrubDryRunReceipt', async () => {
      const isolateHost = defineTool({
        id: 'network.isolateEndpoint',
        version: '1.0.0',
        summary: 'Isolate endpoint host',
        mutates: true,
        policy: { minRole: 'team', riskLevel: 'critical' },
        input: z.object({ hostId: z.string(), ownerEmail: pii(z.string(), { category: 'email' }) }),
        output: z.object({ isolated: z.boolean() }),
        dryRun: async (input, ctx): Promise<any> => {
          const blastRadius: DryRunBlastRadius = {
            scope: 'subnet',
            estimatedImpactCount: 12,
            criticality: 'tier0',
            summary: `Isolating ${input.hostId} owned by ${input.ownerEmail} (key AKIAIOSFODNN7EXAMPLE)`,
          };
          return {
            canExecute: true,
            preconditionStateHash: await ctx.computeStateHash(input),
            riskLevel: 'critical',
            affectedRecords: 12,
            blastRadius,
            diff: { before: { isolated: false }, after: { isolated: true } },
            reversible: true,
          };
        },
        execute: async () => ({ data: { isolated: true }, undoPayload: { isolated: false } }),
        undo: async () => ({ restored: true }),
        goldenTests: [
          {
            name: 'boot isolate',
            input: { hostId: 'srv-01', ownerEmail: 'admin@j-tech.sa' },
            expectOutput: (o) => o.isolated === true,
          },
        ],
      });

      const registry = await createRegistry([isolateHost]);
      const vault = new PiiSessionVault('v050-blast-radius-secret-32b!!');
      const runtime = createRuntime({
        registry,
        undoLedger: new InMemoryUndoLedger(),
        piiVault: vault,
        systemSecret: 'v050-blast-runtime-secret-32b!',
      });

      const aiReceipt = await runtime.dryRun(
        isolateHost.id,
        makeContext({ recipient: 'ai' }),
        { hostId: 'srv-01', ownerEmail: 'ops@j-tech.sa' }
      );
      assert.equal(aiReceipt.blastRadius?.scope, 'subnet');
      assert.equal(aiReceipt.blastRadius?.estimatedImpactCount, 12);
      assert.equal(aiReceipt.blastRadius?.criticality, 'tier0');
      assert.equal(aiReceipt.blastRadius?.summary?.includes('ops@j-tech.sa'), false);
      assert.equal(aiReceipt.blastRadius?.summary?.includes('AKIAIOSFODNN7EXAMPLE'), false);

      const humanReceipt = scrubDryRunReceipt(
        {
          canExecute: true,
          preconditionStateHash: 'h1',
          riskLevel: 'critical',
          affectedRecords: 3,
          blastRadius: {
            scope: 'principal',
            estimatedImpactCount: 3,
            criticality: 'high',
            summary: 'Revoke access for ops@j-tech.sa',
          },
        },
        vault,
        'human',
        isolateHost,
        'tenant-ops-01'
      );
      assert.equal(humanReceipt.blastRadius?.summary?.includes('ops@j-tech.sa'), false);
      assert.ok(humanReceipt.blastRadius?.summary?.includes('o***@j-tech.sa'));
    });
  });
});
