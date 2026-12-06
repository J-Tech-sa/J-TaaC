// SPDX-License-Identifier: Apache-2.0
/**
 * J-TaaC v0.4.1 Hardening Suite (P14-02 & P14-03)
 *
 * Covers:
 * - Generalized in-RAM strict restoration error messaging (`restoreTokensInRam`)
 * - `minRole: 'user'` step-up floor (`options.verifyStepUp` + wire `stepUpConfirmed`)
 * - Rejection of `supervisorAttested` (`irreversibleConfirmed`/`attestedIrreversible`) fallback for `'user'`
 * - Root (`@j-tech-sa/taac`) and Node (`@j-tech-sa/taac/node`) re-exports (`collectPiiHandlesFromValue`, `toAsciiDigits`)
 * - Saudi ZATCA TIN (`zatca_tin`) and payment card (`credit_card`) masking, placeholder generation, and free-text scrubbing
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  z,
  defineTool,
  pii,
  ToolRegistry,
  InMemoryUndoLedger,
  createRuntime,
  PiiSessionVault,
  restoreTokensInRam,
  scrubFreeTextPii,
  toUiFormDescriptor,
  collectPiiHandlesFromValue as rootCollectPiiHandlesFromValue,
  toAsciiDigits as rootToAsciiDigits,
  TaacError,
  TAAC_ERROR_CODES,
  type ToolContext,
} from '../src/index.ts';
import {
  collectPiiHandlesFromValue as nodeCollectPiiHandlesFromValue,
  toAsciiDigits as nodeToAsciiDigits,
} from '../src/node/index.ts';

function makeContext(overrides?: Partial<ToolContext>): ToolContext {
  return {
    tenantId: 'tenant-v041',
    callerId: 'caller-v041',
    callerRole: 'user',
    computeStateHash: async () => 'state-v041-1',
    nowMs: () => 1_763_000_000_000,
    ...overrides,
  };
}

describe('J-TaaC v0.4.1 Core Hardening (P14-02 & P14-03)', () => {
  describe('1. Generalized Strict In-RAM Token Restoration', () => {
    it('throws 400 ERR_UNKNOWN_PII_REF with generalized in-RAM message (without undo-only wording)', () => {
      const vault = new PiiSessionVault('v041-strict-ram-secret-key-01');
      assert.throws(
        () => restoreTokensInRam({ token: 'pii_ref:0123456789abcdef' }, vault, 'tenant-a', { strict: true }),
        (err: unknown) => {
          assert.ok(err instanceof TaacError);
          assert.equal(err.code, TAAC_ERROR_CODES.ERR_UNKNOWN_PII_REF);
          assert.equal(err.statusCode, 400);
          assert.equal(err.message.includes('during undo restoration'), false);
          assert.ok(err.message.includes('during in-RAM token restoration'));
          return true;
        }
      );

      assert.throws(
        () =>
          restoreTokensInRam(
            { text: 'inline pii_ref:fedcba9876543210 ref' },
            vault,
            'tenant-a',
            { strict: true }
          ),
        (err: unknown) => {
          assert.ok(err instanceof TaacError);
          assert.equal(err.code, TAAC_ERROR_CODES.ERR_UNKNOWN_PII_REF);
          assert.equal(err.statusCode, 400);
          assert.equal(err.message.includes('during undo restoration'), false);
          assert.ok(err.message.includes('during in-RAM token restoration'));
          return true;
        }
      );
    });
  });

  describe('2. minRole: "user" Step-Up Verification Floor', () => {
    it('allows callerRole "user" via verifyStepUp or stepUpConfirmed while rejecting supervisor-only fallbacks', async () => {
      let executions = 0;
      const userStepUpTool = defineTool({
        id: 'account.user.confirmAction',
        version: '1.0.0',
        summary: 'User-tier action guarded by step-up confirmation',
        mutates: true,
        policy: {
          minRole: 'user',
          requiresStepUp: true,
          stepUpReason: 'Confirm account action',
        },
        input: z.object({ actionCode: z.string() }),
        output: z.object({ executed: z.boolean(), code: z.string() }),
        execute: async (input) => {
          executions += 1;
          return { data: { executed: true, code: input.actionCode }, undoPayload: input.actionCode };
        },
        undo: async () => ({ reverted: true }),
        goldenTests: [
          {
            name: 'user step-up boot test',
            input: { actionCode: 'BOOT' },
            expectOutput: (out) => out.executed === true,
          },
        ],
      });

      const teamStepUpTool = defineTool({
        id: 'account.team.confirmAction',
        version: '1.0.0',
        summary: 'Team-tier action guarded by step-up confirmation',
        mutates: true,
        policy: {
          minRole: 'team',
          requiresStepUp: true,
          stepUpReason: 'Supervisor approval required',
        },
        input: z.object({ actionCode: z.string() }),
        output: z.object({ executed: z.boolean() }),
        execute: async () => ({ data: { executed: true }, undoPayload: 'team' }),
        undo: async () => ({ reverted: true }),
        goldenTests: [
          {
            name: 'team step-up boot test',
            input: { actionCode: 'BOOT' },
            expectOutput: (out) => out.executed === true,
          },
        ],
      });

      const registry = new ToolRegistry();
      await registry.registerTool(userStepUpTool);
      await registry.registerTool(teamStepUpTool);
      executions = 0;

      const runtime = createRuntime({
        registry,
        undoLedger: new InMemoryUndoLedger(),
        systemSecret: 'v041-stepup-secret-key-0001',
      });

      // Unconfirmed user call fails closed
      await assert.rejects(
        () => runtime.execute(userStepUpTool.id, makeContext({ callerRole: 'user' }), { actionCode: 'A1' }),
        (err: unknown) => err instanceof TaacError && err.code === TAAC_ERROR_CODES.ERR_RBAC_DENIED && err.statusCode === 403
      );

      // Supervisor-only attestation (irreversibleConfirmed / attestedIrreversible) must NOT satisfy user step-up
      await assert.rejects(
        () =>
          runtime.execute(
            userStepUpTool.id,
            makeContext({ callerRole: 'user', irreversibleConfirmed: true, attestedIrreversible: true }),
            { actionCode: 'A2' },
            { irreversibleConfirmed: true, attestedIrreversible: true }
          ),
        (err: unknown) => err instanceof TaacError && err.code === TAAC_ERROR_CODES.ERR_RBAC_DENIED && err.statusCode === 403
      );

      // Auditor cannot mutate even with stepUpConfirmed
      await assert.rejects(
        () =>
          runtime.execute(
            userStepUpTool.id,
            makeContext({ callerRole: 'auditor', stepUpConfirmed: true }),
            { actionCode: 'A3' }
          ),
        (err: unknown) => err instanceof TaacError && err.code === TAAC_ERROR_CODES.ERR_FORBIDDEN && err.statusCode === 403
      );

      // Team-level tool still rejects callerRole 'user' even with stepUpConfirmed
      await assert.rejects(
        () =>
          runtime.execute(
            teamStepUpTool.id,
            makeContext({ callerRole: 'user', stepUpConfirmed: true }),
            { actionCode: 'A4' }
          ),
        (err: unknown) => err instanceof TaacError && err.code === TAAC_ERROR_CODES.ERR_RBAC_DENIED && err.statusCode === 403
      );

      // verifyStepUp returning false rejects
      await assert.rejects(
        () =>
          runtime.execute(
            userStepUpTool.id,
            makeContext({ callerRole: 'user' }),
            { actionCode: 'A5' },
            { verifyStepUp: async () => false }
          ),
        (err: unknown) => err instanceof TaacError && err.code === TAAC_ERROR_CODES.ERR_RBAC_DENIED && err.statusCode === 403
      );

      assert.equal(executions, 0);

      // Succeeds with verifyStepUp returning true
      const verifiedReceipt = await runtime.execute(
        userStepUpTool.id,
        makeContext({ callerRole: 'user' }),
        { actionCode: 'OK-VERIFY' },
        { verifyStepUp: async ({ context }) => context.callerRole === 'user' }
      );
      assert.equal(verifiedReceipt.data.executed, true);
      assert.equal(verifiedReceipt.data.code, 'OK-VERIFY');

      // Succeeds with wire-verified context.stepUpConfirmed === true
      const wireReceipt = await runtime.execute(
        userStepUpTool.id,
        makeContext({ callerRole: 'user', stepUpConfirmed: true }),
        { actionCode: 'OK-WIRE' }
      );
      assert.equal(wireReceipt.data.executed, true);
      assert.equal(wireReceipt.data.code, 'OK-WIRE');
      assert.equal(executions, 2);
    });
  });

  describe('3. Root & /node Exports (collectPiiHandlesFromValue, toAsciiDigits)', () => {
    it('exports collectPiiHandlesFromValue and toAsciiDigits identically from root and /node', () => {
      assert.strictEqual(rootCollectPiiHandlesFromValue, nodeCollectPiiHandlesFromValue);
      assert.strictEqual(rootToAsciiDigits, nodeToAsciiDigits);

      const collected = rootCollectPiiHandlesFromValue({
        id: 'pii_ref:0123456789abcdef',
        nested: ['text pii_ref:fedcba9876543210 end'],
      });
      assert.deepEqual([...collected].sort(), [
        'pii_ref:0123456789abcdef',
        'pii_ref:fedcba9876543210',
      ]);

      assert.equal(rootToAsciiDigits('٣٠٠٠٠٠٠٠٠٠٠٠٠٠٣'), '300000000000003');
      assert.equal(rootToAsciiDigits('۴۱۱۱-۲۲۲۲'), '4111-2222');
    });
  });

  describe('4. ZATCA TIN & Credit Card PDPL Masking, Form Placeholders & Free-Text Scrubbing', () => {
    it('masks zatca_tin and credit_card idempotently (ASCII + Arabic-Indic) and builds form placeholders', () => {
      const vault = new PiiSessionVault('v041-masking-secret-key-01');

      assert.equal(vault.fallbackCategoryMask('zatca_tin'), '3***********000');
      assert.equal(vault.fallbackCategoryMask('credit_card'), '************0000');

      const maskedTin = vault.mask('300000000000003', 'zatca_tin');
      assert.equal(maskedTin, '3***********003');
      assert.equal(vault.mask(maskedTin, 'zatca_tin'), '3***********003');
      assert.equal(vault.mask('٣٠٠٠٠٠٠٠٠٠٠٠٠٠٣', 'zatca_tin'), '3***********003');
      assert.equal(vault.mask('300-000000000-003', 'zatca_tin'), '3***********003');

      assert.equal(vault.mask('4111222233331234', 'credit_card'), '************1234');
      assert.equal(vault.mask('4111-2222-3333-1234', 'credit_card'), '************1234');
      assert.equal(vault.mask('************1234', 'credit_card'), '************1234');
      assert.equal(vault.mask('3782 822463 10005', 'credit_card'), '***********0005');
      assert.equal(vault.mask('٤١١١-٢٢٢٢-٣٣٣٣-١٢٣٤', 'credit_card'), '************1234');

      const tool = defineTool({
        id: 'tax.registerSeller',
        version: '1.0.0',
        summary: 'Register seller VAT TIN',
        mutates: false,
        policy: { minRole: 'user' },
        input: z.object({
          sellerTin: pii(z.string(), { category: 'zatca_tin', redaction: 'mask' }),
        }),
        output: z.object({ ok: z.boolean() }),
        execute: async () => ({ data: { ok: true } }),
      });
      const descriptor = toUiFormDescriptor(tool);
      assert.equal(descriptor.fields[0]?.maskedPlaceholder, '3***********003');
    });

    it('scrubs zatca_tin before credit_card and redacts ASCII + Arabic-Indic payment cards without false positives', () => {
      const vault = new PiiSessionVault('v041-freetext-secret-key-01');
      const tenantId = 'tenant-ksa';

      // ZATCA TIN (including one whose 2nd digit is 4, which would otherwise look like 15-digit Amex)
      const tinSample = 'Seller VAT 345678901234563 and Arabic ٣٠٠٠٠٠٠٠٠٠٠٠٠٠٣';
      const tinAi = scrubFreeTextPii(tinSample, vault, 'ai', tenantId);
      assert.equal(tinAi.includes('345678901234563'), false);
      assert.equal(tinAi.includes('٣٠٠٠٠٠٠٠٠٠٠٠٠٠٣'), false);
      const tinHandles = [...rootCollectPiiHandlesFromValue(tinAi)];
      assert.equal(tinHandles.length, 2);
      assert.equal(vault.detokenize(tinHandles[0]!, tenantId), '345678901234563');
      assert.equal(vault.detokenize(tinHandles[1]!, tenantId), '300000000000003');
      assert.equal(
        scrubFreeTextPii(tinSample, vault, 'human', tenantId),
        'Seller VAT 3***********563 and Arabic 3***********003'
      );

      // Credit card variants: 4-4-4-4 hyphen/space, Amex 4-6-5, compact 16, compact 15 Amex, Arabic-Indic
      const cardMessage =
        'Cards: 4111-2222-3333-1234, 5412 7512 3412 3456, 3782-822463-10005, 4111222233339876, 378282246310005, ٤١١١-٢٢٢٢-٣٣٣٣-٥٥٥٥';
      const cardAi = scrubFreeTextPii(cardMessage, vault, 'ai', tenantId);
      for (const secret of [
        '4111-2222-3333-1234',
        '5412 7512 3412 3456',
        '3782-822463-10005',
        '4111222233339876',
        '378282246310005',
        '٤١١١-٢٢٢٢-٣٣٣٣-٥٥٥٥',
      ]) {
        assert.equal(cardAi.includes(secret), false, `Expected ${secret} to be redacted`);
      }
      const cardHandleMatches = cardAi.match(/pii_ref:[0-9a-f]{16}/g) ?? [];
      assert.equal(cardHandleMatches.length, 6);
      const cardHandles = [...rootCollectPiiHandlesFromValue(cardAi)];
      assert.equal(cardHandles.length, 5); // 3782-822463-10005 & 378282246310005 normalize deterministically to one handle
      assert.equal(vault.detokenize(cardHandles[0]!, tenantId), '4111222233331234');
      assert.equal(vault.detokenize(cardHandles[2]!, tenantId), '378282246310005');
      assert.equal(vault.detokenize(cardHandles[4]!, tenantId), '4111222233335555');

      assert.equal(
        scrubFreeTextPii(cardMessage, vault, 'human', tenantId),
        'Cards: ************1234, ************3456, ***********0005, ************9876, ***********0005, ************5555'
      );

      // Non-PII controls must remain untouched
      const safeMessage =
        'ts=1800000000000 date=2026-11-22 uuid=12345678-4111-2222-3333-123456789012 uuid2=550e8400-1234-41d4-8123-446655440000 five=4111-2222-3333-4444-5555';
      assert.equal(scrubFreeTextPii(safeMessage, vault, 'ai', tenantId), safeMessage);
      assert.equal(scrubFreeTextPii(safeMessage, vault, 'human', tenantId), safeMessage);
    });
  });
});
