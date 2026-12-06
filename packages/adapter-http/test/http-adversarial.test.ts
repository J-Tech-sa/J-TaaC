/**
 * @j-tech-sa/taac-http Adversarial Security & Reliability Test Suite
 *
 * Verifies 8 constitutional failure modes:
 * 1. RBAC: Auditor blocked on mutations with 403, allowed on dryRun
 * 2. TOCTOU: State hash drift triggers 409 ERR_DRYRUN_STATE_DRIFT
 * 3. Parameter Swap: Mismatched input triggers 403 ERR_DRYRUN_INPUT_MISMATCH
 * 4. Double-Undo: Second undo call triggers 409 ERR_ALREADY_UNDONE
 * 5. Expired Tokens: dryRun token expiration (401), undo token expiration (410)
 * 6. Compensation Failure: Returns 500 ERR_COMPENSATION_FAILED
 * 7. PDPL PII Verification: 0.0 B raw PII in AI response, masked in human response
 * 8. Zero CDN: Verify openapi.json contains no external URLs
 */

import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';

if (!globalThis.crypto || !(globalThis.crypto as any).subtle) {
  (globalThis as any).crypto = webcrypto;
}

import { z } from 'zod';

import {
  ToolRegistry,
  createRuntime,
  InMemoryUndoLedger,
  WebCryptoProvider,
  PiiSessionVault,
  pii,
  TAAC_ERROR_CODES,
} from '@j-tech-sa/taac';
import type { ToolDefinition } from '@j-tech-sa/taac';

import { createHttpAdapter } from '../src/adapter.ts';
import { createTaacClient } from '../src/client.ts';

describe('HTTP Adapter — Adversarial Security & Failure Modes', () => {
  let app: ReturnType<typeof createHttpAdapter>;
  let registry: ToolRegistry;
  let ledger: InMemoryUndoLedger;
  let vault: PiiSessionVault;
  let runtime: ReturnType<typeof createRuntime>;
  let client: ReturnType<typeof createTaacClient>;

  let simulatedStateHash = 'state-v100-initial';

  // 1. Mutating bank transfer tool
  const transferTool: ToolDefinition = {
    id: 'bank.account.transfer',
    version: '1.0.0',
    summary: 'Transfer funds between accounts',
    mutates: true,
    policy: { minRole: 'auditor', requireDryRunBeforeExecute: true },
    input: z.object({
      recipientIban: z.string(),
      amountHalalas: z.number().int().positive(),
    }),
    output: z.object({
      txId: z.string(),
      amount: z.number(),
    }),
    dryRun: async (input) => {
      const inp = input as { amountHalalas: number };
      return {
        canExecute: true,
        preconditionStateHash: simulatedStateHash,
        diff: { before: { balance: 100000 }, after: { balance: 100000 - inp.amountHalalas } },
      };
    },
    execute: async (input) => {
      const inp = input as { amountHalalas: number };
      return {
        data: { txId: 'TX-2026-999', amount: inp.amountHalalas },
        undoPayload: { txId: 'TX-2026-999', amount: inp.amountHalalas },
      };
    },
    undo: async () => {},
    goldenTests: [
      {
        name: 'transfer test',
        input: { recipientIban: 'SA1234567890123456789012', amountHalalas: 500 },
        expectOutput: (o) => (o as { txId: string }).txId === 'TX-2026-999',
      },
    ],
  };

  // 2. Tool with compensation failure on undo
  const failingCompensationTool: ToolDefinition = {
    id: 'core.external.charge',
    version: '1.0.0',
    summary: 'Charge external gateway',
    mutates: true,
    policy: { minRole: 'user' },
    input: z.object({ chargeId: z.string() }),
    output: z.object({ charged: z.boolean() }),
    execute: async () => ({
      data: { charged: true },
      undoPayload: { chargeId: 'ch-fail-123' },
    }),
    undo: async () => {
      throw new Error('Saudi Core Banking Network timeout');
    },
    goldenTests: [
      {
        name: 'charge test',
        input: { chargeId: 'ch-01' },
        expectOutput: (o) => (o as { charged: boolean }).charged === true,
      },
    ],
  };

  // 3. Citizen profile tool with Saudi PDPL PII annotations
  const profileTool: ToolDefinition = {
    id: 'citizen.profile.view',
    version: '1.0.0',
    summary: 'View citizen record',
    mutates: false,
    policy: { minRole: 'user' },
    input: z.object({
      nationalId: pii(z.string().regex(/^[12]\d{9}$/), {
        category: 'saudi_national_id',
        redaction: 'mask',
      }),
      email: pii(z.string().email(), {
        category: 'email',
        redaction: 'mask',
      }),
      iban: pii(z.string().startsWith('SA'), {
        category: 'saudi_iban',
        redaction: 'mask',
      }),
    }),
    output: z.object({
      nationalId: pii(z.string(), { category: 'saudi_national_id', redaction: 'mask' }),
      email: pii(z.string(), { category: 'email', redaction: 'mask' }),
      iban: pii(z.string(), { category: 'saudi_iban', redaction: 'mask' }),
      fullName: z.string(),
    }),
    execute: async (input) => {
      const inp = input as { nationalId: string; email: string; iban: string };
      return {
        data: {
          nationalId: inp.nationalId,
          email: inp.email,
          iban: inp.iban,
          fullName: 'Example Citizen',
        },
      };
    },
    goldenTests: [
      {
        name: 'profile view test',
        input: {
          nationalId: '1089234567',
          email: 'user@example.sa',
          iban: 'SA1234567890123456789012',
        },
        expectOutput: (o) => (o as { fullName: string }).fullName.includes('Example'),
      },
    ],
  };

  before(async () => {
    registry = new ToolRegistry();
    await registry.registerTool(transferTool);
    await registry.registerTool(failingCompensationTool);
    await registry.registerTool(profileTool);

    ledger = new InMemoryUndoLedger();
    vault = new PiiSessionVault('adversarial-vault-secret-999');

    runtime = createRuntime({
      registry,
      undoLedger: ledger,
      piiVault: vault,
      systemSecret: 'adversarial-system-secret-999',
      crypto: new WebCryptoProvider(),
    });

    app = createHttpAdapter(runtime, {
      basePath: '/taac',
      allowUnverifiedClaimsForDev: true,
      contextFactory: () => ({
        computeStateHash: async () => simulatedStateHash,
      }),
    });

    client = createTaacClient('http://localhost/taac', {
      fetch: (url, init) => app.request(url, init),
    });
  });

  /* ------------------------------------------------------------------------- */
  /* 1. Adversarial RBAC: Auditor Block vs DryRun Allow                        */
  /* ------------------------------------------------------------------------- */
  describe('1. Adversarial RBAC — Auditor Invariants', () => {
    it('auditor is ALLOWED on dryRun (HTTP 200 OK)', async () => {
      const res = await app.request('/taac/tools/bank.account.transfer/dry-run', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-caller-role': 'auditor',
        },
        body: JSON.stringify({
          recipientIban: 'SA1234567890123456789012',
          amountHalalas: 5000,
        }),
      });

      assert.equal(res.status, 200);
      const receipt = (await res.json()) as { canExecute: boolean; dryRunApprovalToken?: string };
      assert.equal(receipt.canExecute, true);
      assert.ok(receipt.dryRunApprovalToken);
    });

    it('auditor is BLOCKED on execute with 403 ERR_FORBIDDEN', async () => {
      const res = await app.request('/taac/tools/bank.account.transfer/execute', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-caller-role': 'auditor',
        },
        body: JSON.stringify({
          recipientIban: 'SA1234567890123456789012',
          amountHalalas: 5000,
        }),
      });

      assert.equal(res.status, 403);
      const body = (await res.json()) as { error: { code: string; message: string } };
      assert.equal(body.error.code, TAAC_ERROR_CODES.ERR_FORBIDDEN);
      assert.ok(body.error.message.includes('Auditors are strictly read-only'));
    });

    it('auditor is BLOCKED on undo with 403 ERR_FORBIDDEN', async () => {
      const res = await app.request('/taac/undo', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-caller-role': 'auditor',
        },
        body: JSON.stringify({ undoToken: 'undo_test_token' }),
      });

      assert.equal(res.status, 403);
      const body = (await res.json()) as { error: { code: string } };
      assert.equal(body.error.code, TAAC_ERROR_CODES.ERR_FORBIDDEN);
    });

    it('invalid caller role fails closed with 403 ERR_RBAC_DENIED', async () => {
      const res = await app.request('/taac/catalog', {
        headers: { 'x-caller-role': 'superadmin' },
      });

      assert.equal(res.status, 403);
      const body = (await res.json()) as { error: { code: string } };
      assert.equal(body.error.code, TAAC_ERROR_CODES.ERR_RBAC_DENIED);
    });
  });

  /* ------------------------------------------------------------------------- */
  /* 2. Adversarial TOCTOU: State Drift Defense                                */
  /* ------------------------------------------------------------------------- */
  describe('2. Adversarial TOCTOU — Precondition State Drift Defense', () => {
    it('triggers 409 ERR_DRYRUN_STATE_DRIFT when underlying state alters', async () => {
      simulatedStateHash = 'state-v100-initial';

      // 1. Issue token under state-v100
      const dryReceipt = await client.dryRun('bank.account.transfer', {
        recipientIban: 'SA1234567890123456789012',
        amountHalalas: 10000,
      });
      assert.ok(dryReceipt.dryRunApprovalToken);

      // 2. Underlying state drifts before execute
      simulatedStateHash = 'state-v101-drifted';

      // 3. Execute with stale token
      await assert.rejects(
        async () =>
          client.execute(
            'bank.account.transfer',
            { recipientIban: 'SA1234567890123456789012', amountHalalas: 10000 },
            { dryRunApprovalToken: dryReceipt.dryRunApprovalToken }
          ),
        (err: any) => {
          assert.equal(err.code, TAAC_ERROR_CODES.ERR_DRYRUN_STATE_DRIFT);
          assert.equal(err.statusCode, 409);
          assert.ok(err.message.includes('Precondition state drift detected'));
          return true;
        }
      );

      // Restore
      simulatedStateHash = 'state-v100-initial';
    });
  });

  /* ------------------------------------------------------------------------- */
  /* 3. Adversarial Parameter Swap Attack                                      */
  /* ------------------------------------------------------------------------- */
  describe('3. Adversarial Parameter Swap Defense', () => {
    it('triggers 403 ERR_DRYRUN_INPUT_MISMATCH on tampered input parameters', async () => {
      // 1. Dry run with legitimate amount (1,000 halalas)
      const dryReceipt = await client.dryRun('bank.account.transfer', {
        recipientIban: 'SA1234567890123456789012',
        amountHalalas: 1000,
      });
      assert.ok(dryReceipt.dryRunApprovalToken);

      // 2. Attacker uses token to execute with 99,999,999 halalas
      await assert.rejects(
        async () =>
          client.execute(
            'bank.account.transfer',
            { recipientIban: 'SA1234567890123456789012', amountHalalas: 99999999 },
            { dryRunApprovalToken: dryReceipt.dryRunApprovalToken }
          ),
        (err: any) => {
          assert.equal(err.code, TAAC_ERROR_CODES.ERR_DRYRUN_INPUT_MISMATCH);
          assert.equal(err.statusCode, 403);
          assert.ok(err.message.includes('Input hash mismatch'));
          return true;
        }
      );
    });
  });

  /* ------------------------------------------------------------------------- */
  /* 4. Adversarial Double-Undo Defense                                        */
  /* ------------------------------------------------------------------------- */
  describe('4. Adversarial Double-Undo Defense', () => {
    it('second undo call triggers 409 ERR_ALREADY_UNDONE', async () => {
      const dryReceipt = await client.dryRun('bank.account.transfer', {
        recipientIban: 'SA1234567890123456789012',
        amountHalalas: 2500,
      });

      const execReceipt = await client.execute(
        'bank.account.transfer',
        { recipientIban: 'SA1234567890123456789012', amountHalalas: 2500 },
        { dryRunApprovalToken: dryReceipt.dryRunApprovalToken }
      );
      assert.ok(execReceipt.undoToken);

      // 1. First undo succeeds
      const undo1 = await client.undo(execReceipt.undoToken!);
      assert.equal(undo1.status, 'UNDONE');

      // 2. Second undo fails closed
      await assert.rejects(
        async () => client.undo(execReceipt.undoToken!),
        (err: any) => {
          assert.equal(err.code, TAAC_ERROR_CODES.ERR_ALREADY_UNDONE);
          assert.equal(err.statusCode, 409);
          assert.ok(err.message.includes('already in UNDONE state'));
          return true;
        }
      );
    });
  });

  /* ------------------------------------------------------------------------- */
  /* 5. Adversarial Expired Tokens (dryRun 401, undo 410)                       */
  /* ------------------------------------------------------------------------- */
  describe('5. Adversarial Expired Tokens', () => {
    it('expired dryRun token triggers 401 ERR_DRYRUN_TOKEN_EXPIRED', async () => {
      let testTime = 1731000000000;

      const timeApp = createHttpAdapter(runtime, {
        basePath: '/taac-time',
        allowUnverifiedClaimsForDev: true,
        contextFactory: () => ({
          computeStateHash: async () => simulatedStateHash,
          nowMs: () => testTime,
        }),
      });

      // Issue token
      const dryRes = await timeApp.request('/taac-time/tools/bank.account.transfer/dry-run', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-caller-role': 'user' },
        body: JSON.stringify({ recipientIban: 'SA1234567890123456789012', amountHalalas: 100 }),
      });
      const dryData = (await dryRes.json()) as { dryRunApprovalToken: string };

      // Fast forward time past expiration (10 minutes later)
      testTime += 600_000;

      const execRes = await timeApp.request('/taac-time/tools/bank.account.transfer/execute', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-caller-role': 'user',
          'x-dryrun-approval-token': dryData.dryRunApprovalToken,
        },
        body: JSON.stringify({ recipientIban: 'SA1234567890123456789012', amountHalalas: 100 }),
      });

      assert.equal(execRes.status, 401);
      const body = (await execRes.json()) as { error: { code: string } };
      assert.equal(body.error.code, TAAC_ERROR_CODES.ERR_DRYRUN_TOKEN_EXPIRED);
    });

    it('expired UndoRecord triggers 410 ERR_UNDO_EXPIRED', async () => {
      // Create a manual expired record in ledger
      const expiredToken = 'undo-token-expired-999';
      await ledger.recordUndo({
        undoToken: expiredToken,
        tenantId: 'default',
        toolId: 'bank.account.transfer',
        callerId: 'user-01',
        status: 'EXPIRED',
        expiresAtMs: Date.now() - 10000,
        createdAtMs: Date.now() - 20000,
        undoData: {},
      });

      const res = await app.request('/taac/undo', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ undoToken: expiredToken }),
      });

      assert.equal(res.status, 410);
      const body = (await res.json()) as { error: { code: string } };
      assert.equal(body.error.code, TAAC_ERROR_CODES.ERR_UNDO_EXPIRED);
    });
  });

  /* ------------------------------------------------------------------------- */
  /* 6. Adversarial Compensation Failure                                       */
  /* ------------------------------------------------------------------------- */
  describe('6. Adversarial Compensation Failure', () => {
    it('returns 500 ERR_COMPENSATION_FAILED and marks record in ledger', async () => {
      const execRes = await app.request('/taac/tools/core.external.charge/execute', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-caller-role': 'user' },
        body: JSON.stringify({ chargeId: 'ch-fail-123' }),
      });
      const execData = (await execRes.json()) as { undoToken: string };
      assert.ok(execData.undoToken);

      // Undo attempt will crash inside tool.undo()
      const undoRes = await app.request('/taac/undo', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ undoToken: execData.undoToken }),
      });

      assert.equal(undoRes.status, 500);
      const body = (await undoRes.json()) as { error: { code: string; message: string } };
      assert.equal(body.error.code, TAAC_ERROR_CODES.ERR_COMPENSATION_FAILED);
      assert.ok(body.error.message.includes('Saudi Core Banking Network timeout'));

      // Verify ledger record transition
      const record = await ledger.getUndoRecord(execData.undoToken);
      assert.equal(record?.status, 'COMPENSATION_FAILED');
    });
  });

  /* ------------------------------------------------------------------------- */
  /* 7. Saudi PDPL PII Verification (0.0 B AI vs Masked Human)                 */
  /* ------------------------------------------------------------------------- */
  describe('7. Saudi PDPL PII Verification (Article 29)', () => {
    const rawNationalId = '1089234567';
    const rawEmail = 'citizen@j-tech.sa';
    const rawIban = 'SA1234567890123456789012';

    it('AI recipient mode guarantees 0.0 B raw PII in output (tokenized into pii_ref handles)', async () => {
      const res = await app.request('/taac/tools/citizen.profile.view/execute', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-recipient': 'ai',
        },
        body: JSON.stringify({
          nationalId: rawNationalId,
          email: rawEmail,
          iban: rawIban,
        }),
      });

      assert.equal(res.status, 200);
      const rawText = await res.text();

      // Zero raw PII in response text
      assert.ok(!rawText.includes(rawNationalId), 'National ID must not leak');
      assert.ok(!rawText.includes(rawEmail), 'Email must not leak');
      assert.ok(!rawText.includes(rawIban), 'IBAN must not leak');

      const data = JSON.parse(rawText);
      assert.ok(data.data.nationalId.startsWith('pii_ref:'));
      assert.ok(data.data.email.startsWith('pii_ref:'));
      assert.ok(data.data.iban.startsWith('pii_ref:'));
    });

    it('human recipient mode emits privacy-safe formatted masks', async () => {
      const res = await app.request('/taac/tools/citizen.profile.view/execute', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-recipient': 'human',
        },
        body: JSON.stringify({
          nationalId: rawNationalId,
          email: rawEmail,
          iban: rawIban,
        }),
      });

      assert.equal(res.status, 200);
      const rawText = await res.text();

      // Zero raw PII in response text
      assert.ok(!rawText.includes(rawNationalId));
      assert.ok(!rawText.includes(rawEmail));
      assert.ok(!rawText.includes(rawIban));

      const data = JSON.parse(rawText);
      assert.equal(data.data.nationalId, '1******567');
      assert.equal(data.data.email, 'c***@j-tech.sa');
      assert.equal(data.data.iban, 'SA******************9012');
    });

    it('inbound RAM detokenization restores raw value before Zod validation', async () => {
      // 1. Model obtains a pii_ref handle
      const handle = vault.tokenize(rawNationalId, 'saudi_national_id');

      // 2. Model passes pii_ref back into input
      const res = await app.request('/taac/tools/citizen.profile.view/execute', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-recipient': 'human',
        },
        body: JSON.stringify({
          nationalId: handle, // Passing handle instead of raw
          email: rawEmail,
          iban: rawIban,
        }),
      });

      assert.equal(res.status, 200);
      const data = (await res.json()) as { data: { nationalId: string } };
      assert.equal(data.data.nationalId, '1******567');
    });

    it('inbound unknown handle triggers 400 ERR_UNKNOWN_PII_REF', async () => {
      const res = await app.request('/taac/tools/citizen.profile.view/execute', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          nationalId: 'pii_ref:deadbeefcafebabe',
          email: rawEmail,
          iban: rawIban,
        }),
      });

      assert.equal(res.status, 400);
      const body = (await res.json()) as { error: { code: string } };
      assert.equal(body.error.code, TAAC_ERROR_CODES.ERR_UNKNOWN_PII_REF);
    });
  });

  /* ------------------------------------------------------------------------- */
  /* 8. Zero CDN / Zero External URL Verification                              */
  /* ------------------------------------------------------------------------- */
  describe('8. Zero CDN Verification (Supply Chain Policy)', () => {
    it('verifies openapi.json contains zero external CDN or WAN URLs', async () => {
      const res = await app.request('/taac/openapi.json');
      assert.equal(res.status, 200);
      const text = await res.text();

      // Prohibit external CDNs, fonts, and trackers
      const BANNED_PATTERNS = [
        /cdn\.jsdelivr\.net/i,
        /unpkg\.com/i,
        /cdnjs\.cloudflare\.com/i,
        /fonts\.googleapis\.com/i,
        /fonts\.gstatic\.com/i,
        /swagger\.io/i,
        /posthog/i,
        /sentry/i,
      ];

      for (const pattern of BANNED_PATTERNS) {
        assert.ok(
          !pattern.test(text),
          `OpenAPI specification must not contain external URL pattern ${pattern}`
        );
      }

      // Check for any rogue http:// or https:// external links (excluding official json-schema.org schema URI)
      const externalUrlMatch = text.match(/https?:\/\/(?!127\.0\.0\.1|localhost|json-schema\.org)[^\s"'>]+/g);
      assert.equal(
        externalUrlMatch,
        null,
        `Found unexpected external URLs: ${JSON.stringify(externalUrlMatch)}`
      );
    });
  });
});
