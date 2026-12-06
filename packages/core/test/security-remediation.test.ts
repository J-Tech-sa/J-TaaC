/**
 * J-TaaC Core Security, Privacy, CSPRNG, Irreversibility & Schema Hardening Suite
 *
 * Behavioral & adversarial tests verifying:
 * 1. PDPL Art. 29 stage-order scrubbing BEFORE UndoLedger persistence (0.0 B raw PII in SQLite/WAL & memory)
 *    and recipient-aware cross-surface idempotency replay (human <-> ai / mcp / uds).
 * 2. CSPRNG per-instance Runtime secrets, module-ephemeral standalone secrets, rejection of
 *    legacy static fallback secret tokens, and empty-key fail-closed validation.
 * 3. Bounded PiiSessionVault with maxEntries LRU eviction, recency refresh on detokenize, and ttlMs expiration.
 * 4. Irreversible tool escalation (DryRunReceipt metadata, token/attestation gate, forged/drifted/expired rejection)
 *    and Zone B <= 850 token hard ceiling in toZoneBHydrationSchema().
 * 5. IFM/Jais-3 + Gemma 4 thought triggers and strictOpenAiTools structured schema mode.
 */

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';

import {
  defineTool,
  ToolRegistry,
  createRuntime,
  executeTool,
  dryRunTool,
  undoTool,
  createDryRunApprovalToken,
  computeInputHash,
  InMemoryUndoLedger,
  PiiSessionVault,
  DEFAULT_PII_VAULT_MAX_ENTRIES,
  DEFAULT_PII_VAULT_TTL_MS,
  detokenizeInbound,
  pii,
  toToolJsonSchema,
  toStrictOpenAiToolSchema,
  toZoneBHydrationSchema,
  toUiFormDescriptor,
  DEFAULT_THOUGHT_TRIGGERS,
  MAX_ZONE_B_HYDRATION_TOKENS,
  WebCryptoProvider,
  generateCsprngHex,
  TaacError,
  TAAC_ERROR_CODES,
  type ToolContext,
} from '../src/index.ts';
import { SqliteWalUndoLedger } from '../src/node/index.ts';

function makeContext(overrides?: Partial<ToolContext>): ToolContext {
  return {
    tenantId: 'tenant-riyadh-01',
    callerId: 'caller-01',
    callerRole: 'admin',
    idempotencyKey: `idem-${generateCsprngHex(8)}`,
    ports: {},
    computeStateHash: async () => 'state-v1',
    nowIso: () => new Date().toISOString(),
    nowMs: () => Date.now(),
    ...overrides,
  };
}

describe('Core Security & PDPL Hardening Suite', () => {
  /* ========================================================================= */
  /* 1. PDPL Art. 29 Stage-Order & Cross-Surface Replay Protection             */
  /* ========================================================================= */
  describe('PDPL Art. 29 Stage-Order Scrubbing & Cross-Surface Replay Isolation', () => {
    let tmpDir: string;
    let dbPath: string;
    let sqliteLedger: SqliteWalUndoLedger;

    const RAW_NATIONAL_ID = '1098765432';
    const RAW_IQAMA = '2234567890';
    const RAW_IBAN = 'SA0380000000608010161234';
    const RAW_PHONE = '+966501231234';
    const RAW_EMAIL = 'citizen@j-tech.sa';
    const RAW_SECRET = 'sk-live-sovereign-998877';

    beforeEach(async () => {
      tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'j-taac-sec-'));
      dbPath = path.join(tmpDir, 'pdpl-audit.db');
      sqliteLedger = new SqliteWalUndoLedger({ dbPath });
    });

    afterEach(async () => {
      await sqliteLedger.close();
      await fs.rm(tmpDir, { recursive: true, force: true });
    });

    it('persists 0.0 B raw PII in SQLite undo_records (receipt_json, receipt_data, undo_data, WAL) on human execution and replays safely across ai/mcp/uds', async () => {
      let executionCalls = 0;
      let capturedUndoPayload: any = null;

      const citizenOnboardTool = defineTool({
        id: 'citizen.onboard',
        version: '1.0.0',
        summary: 'Onboard citizen beneficiary',
        mutates: true,
        policy: { minRole: 'team' },
        input: z.object({
          nationalId: pii(z.string().regex(/^1\d{9}$/), { category: 'saudi_national_id' }),
          iqama: pii(z.string().regex(/^2\d{9}$/), { category: 'iqama' }),
          iban: pii(z.string().regex(/^SA\d{22}$/), { category: 'saudi_iban' }),
          phone: pii(z.string(), { category: 'phone' }),
          email: pii(z.string().email(), { category: 'email' }),
          apiSecret: pii(z.string(), { category: 'secret', redaction: 'omit' }),
        }),
        output: z.object({
          beneficiaryId: z.string(),
          nationalId: pii(z.string(), { category: 'saudi_national_id', redaction: 'mask' }),
          iqama: pii(z.string(), { category: 'iqama', redaction: 'mask' }),
          iban: pii(z.string(), { category: 'saudi_iban', redaction: 'mask' }),
          phone: pii(z.string(), { category: 'phone', redaction: 'mask' }),
          email: pii(z.string(), { category: 'email', redaction: 'mask' }),
          apiSecret: pii(z.string(), { category: 'secret', redaction: 'omit' }).optional(),
          unannotatedNote: z.string(),
        }),
        execute: async (input) => {
          executionCalls += 1;
          return {
            data: {
              beneficiaryId: 'BEN-001',
              nationalId: input.nationalId,
              iqama: input.iqama,
              iban: input.iban,
              phone: input.phone,
              email: input.email,
              apiSecret: input.apiSecret,
              // Unannotated field echoing inbound PII must also be scrubbed!
              unannotatedNote: `Registered ID ${input.nationalId} with IBAN ${input.iban}`,
            },
            undoPayload: {
              beneficiaryId: 'BEN-001',
              rollbackNationalId: input.nationalId,
              rollbackIban: input.iban,
            },
          };
        },
        undo: async (undoData) => {
          capturedUndoPayload = undoData;
        },
        goldenTests: [
          {
            name: 'onboard smoke',
            input: {
              nationalId: RAW_NATIONAL_ID,
              iqama: RAW_IQAMA,
              iban: RAW_IBAN,
              phone: RAW_PHONE,
              email: RAW_EMAIL,
              apiSecret: RAW_SECRET,
            },
            expectOutput: (out) => out.beneficiaryId === 'BEN-001',
          },
        ],
      });

      const registry = new ToolRegistry();
      await registry.registerTool(citizenOnboardTool);
      executionCalls = 0;

      const vault = new PiiSessionVault('vault-pdpl-stage-secret');
      const runtime = createRuntime({
        registry,
        undoLedger: sqliteLedger,
        piiVault: vault,
      });

      const sharedIdemKey = 'idem-cross-surface-001';
      const rawInput = {
        nationalId: RAW_NATIONAL_ID,
        iqama: RAW_IQAMA,
        iban: RAW_IBAN,
        phone: RAW_PHONE,
        email: RAW_EMAIL,
        apiSecret: RAW_SECRET,
      };

      // 1. Initial execution as 'human' UI surface
      const humanReceipt = await runtime.execute<any>(
        citizenOnboardTool.id,
        makeContext({ idempotencyKey: sharedIdemKey, callerRole: 'team', recipient: 'human' }),
        rawInput
      );

      assert.equal(executionCalls, 1);
      assert.equal(humanReceipt.replay, undefined);
      assert.equal(humanReceipt.data.nationalId, '1******432');
      assert.equal(humanReceipt.data.iqama, '2******890');
      assert.equal(humanReceipt.data.iban, 'SA******************1234');
      assert.equal(humanReceipt.data.phone, '+966-5****-1234');
      assert.equal(humanReceipt.data.email, 'c***@j-tech.sa');
      assert.equal(humanReceipt.data.apiSecret, undefined);
      assert.equal(humanReceipt.data.unannotatedNote.includes(RAW_NATIONAL_ID), false);
      assert.equal(humanReceipt.data.unannotatedNote.includes(RAW_IBAN), false);

      // 2. Inspect SQLite undo_records (receipt_json, receipt_data, undo_data) directly
      const inspectorDb = new DatabaseSync(dbPath, { readOnly: true });
      try {
        const rows = inspectorDb
          .prepare('SELECT receipt_json, receipt_data, undo_data FROM undo_records')
          .all() as Array<{ receipt_json: string; receipt_data: string; undo_data: string }>;

        assert.equal(rows.length, 1);
        const row = rows[0]!;
        assert.equal(row.receipt_json, row.receipt_data);

        for (const sensitive of [
          RAW_NATIONAL_ID,
          RAW_IQAMA,
          RAW_IBAN,
          RAW_PHONE,
          RAW_EMAIL,
          RAW_SECRET,
          '1******432',
          'SA******************1234',
        ]) {
          assert.equal(
            row.receipt_json.includes(sensitive),
            false,
            `SQLite receipt_json must not contain "${sensitive}"`
          );
          assert.equal(
            row.undo_data.includes(sensitive),
            false,
            `SQLite undo_data must not contain "${sensitive}"`
          );
        }

        const storedReceipt = JSON.parse(row.receipt_json);
        assert.match(storedReceipt.data.nationalId, /^pii_ref:[0-9a-f]{16}$/);
        assert.match(storedReceipt.data.iban, /^pii_ref:[0-9a-f]{16}$/);
      } finally {
        inspectorDb.close();
      }

      // 3. Scan raw binary bytes of SQLite .db and .db-wal files on disk for 0.0 B raw PII
      const dbBytes = await fs.readFile(dbPath);
      const walBytes = await fs.readFile(`${dbPath}-wal`).catch(() => Buffer.alloc(0));
      const combinedDiskBytes = Buffer.concat([dbBytes, walBytes]);

      for (const rawSecretOrPii of [
        RAW_NATIONAL_ID,
        RAW_IQAMA,
        RAW_IBAN,
        RAW_PHONE,
        RAW_EMAIL,
        RAW_SECRET,
      ]) {
        assert.equal(
          combinedDiskBytes.includes(Buffer.from(rawSecretOrPii, 'utf8')),
          false,
          `Disk persistence leaked raw PII bytes for "${rawSecretOrPii}"`
        );
      }

      // 4. Replay exact same (tenantId, toolId, idempotencyKey) as 'ai', 'mcp', and 'uds'
      for (const machineSurface of ['ai', 'mcp', 'uds'] as const) {
        const replayReceipt = await runtime.execute<any>(
          citizenOnboardTool.id,
          makeContext({ idempotencyKey: sharedIdemKey, callerRole: 'team' }),
          rawInput,
          { recipient: machineSurface }
        );

        assert.equal(executionCalls, 1, 'Replay must not re-run execute()');
        assert.equal(replayReceipt.replay, true);
        assert.match(replayReceipt.data.nationalId, /^pii_ref:[0-9a-f]{16}$/);
        assert.match(replayReceipt.data.iqama, /^pii_ref:[0-9a-f]{16}$/);
        assert.match(replayReceipt.data.iban, /^pii_ref:[0-9a-f]{16}$/);
        assert.match(replayReceipt.data.phone, /^pii_ref:[0-9a-f]{16}$/);
        assert.match(replayReceipt.data.email, /^pii_ref:[0-9a-f]{16}$/);
        assert.equal(replayReceipt.data.apiSecret, undefined);
        assert.equal(replayReceipt.data.unannotatedNote.includes(RAW_NATIONAL_ID), false);
        assert.match(replayReceipt.data.unannotatedNote, /pii_ref:[0-9a-f]{16}/);

        // Handles returned on replay require matching tenantId to detokenize in vault
        assert.equal(vault.detokenize(replayReceipt.data.nationalId), undefined);
        assert.equal(vault.detokenize(replayReceipt.data.iban), undefined);
        assert.equal(
          vault.detokenize(replayReceipt.data.nationalId, 'tenant-riyadh-01'),
          RAW_NATIONAL_ID
        );
        assert.equal(vault.detokenize(replayReceipt.data.iban, 'tenant-riyadh-01'), RAW_IBAN);
      }

      // 5. Undo restores tokenized undoPayload handles in RAM cleanly
      await runtime.undo(humanReceipt.undoToken!);
      assert.deepEqual(capturedUndoPayload, {
        beneficiaryId: 'BEN-001',
        rollbackNationalId: RAW_NATIONAL_ID,
        rollbackIban: RAW_IBAN,
      });
    });

    it('replays ai -> human and rejects tampered idempotency inputs across InMemoryUndoLedger and SqliteWalUndoLedger', async () => {
      const profileTool = defineTool({
        id: 'citizen.updatePhone',
        version: '1.0.0',
        summary: 'Update citizen mobile number',
        mutates: true,
        policy: { minRole: 'user' },
        input: z.object({
          nationalId: pii(z.string().regex(/^1\d{9}$/), { category: 'saudi_national_id' }),
          phone: pii(z.string(), { category: 'phone' }),
        }),
        output: z.object({
          nationalId: pii(z.string(), { category: 'saudi_national_id', redaction: 'mask' }),
          phone: pii(z.string(), { category: 'phone', redaction: 'mask' }),
        }),
        execute: async (input) => ({
          data: { nationalId: input.nationalId, phone: input.phone },
          undoPayload: { nationalId: input.nationalId },
        }),
        undo: async () => {},
        goldenTests: [
          {
            name: 'update smoke',
            input: { nationalId: RAW_NATIONAL_ID, phone: RAW_PHONE },
            expectOutput: (out) => Boolean(out.phone),
          },
        ],
      });

      for (const ledger of [new InMemoryUndoLedger(), sqliteLedger]) {
        const vault = new PiiSessionVault('bidirectional-replay-secret');
        const idemKey = `idem-ai-to-human-${generateCsprngHex(4)}`;

        // 1. Execute as 'ai'
        const aiRes = await executeTool<any>(
          profileTool,
          makeContext({ idempotencyKey: idemKey, callerRole: 'user' }),
          { nationalId: RAW_NATIONAL_ID, phone: RAW_PHONE },
          { undoLedger: ledger, piiVault: vault, recipient: 'ai' }
        );
        assert.match(aiRes.data.nationalId, /^pii_ref:[0-9a-f]{16}$/);
        assert.match(aiRes.data.phone, /^pii_ref:[0-9a-f]{16}$/);

        // Verify InMemoryUndoLedger / SqliteWalUndoLedger holds 0.0 B raw PII
        const savedRecord = await ledger.getUndoRecord(aiRes.undoToken!);
        const serializedRecord = JSON.stringify(savedRecord);
        assert.equal(serializedRecord.includes(RAW_NATIONAL_ID), false);
        assert.equal(serializedRecord.includes(RAW_PHONE), false);

        // 2. Replay as 'human' (even when passing pii_ref handles inbound!)
        const humanReplay = await executeTool<any>(
          profileTool,
          makeContext({ idempotencyKey: idemKey, callerRole: 'user' }),
          { nationalId: aiRes.data.nationalId, phone: aiRes.data.phone },
          { undoLedger: ledger, piiVault: vault, recipient: 'human' }
        );
        assert.equal(humanReplay.replay, true);
        assert.equal(humanReplay.data.nationalId, '1******432');
        assert.equal(humanReplay.data.phone, '+966-5****-1234');

        // 3. Reusing same idempotencyKey with altered payload fails closed with 409 ERR_IDEMPOTENCY_CONFLICT
        await assert.rejects(
          async () =>
            executeTool(
              profileTool,
              makeContext({ idempotencyKey: idemKey, callerRole: 'user' }),
              { nationalId: RAW_NATIONAL_ID, phone: '+966509999999' },
              { undoLedger: ledger, piiVault: vault, recipient: 'ai' }
            ),
          (err: any) => {
            assert.equal(err instanceof TaacError, true);
            assert.equal(err.code, TAAC_ERROR_CODES.ERR_IDEMPOTENCY_CONFLICT);
            assert.equal(err.statusCode, 409);
            return true;
          }
        );
      }
    });
  });

  /* ========================================================================= */
  /* 2. CSPRNG Secrets & Cross-Instance Approval Token Isolation               */
  /* ========================================================================= */
  describe('CSPRNG Ephemeral Secrets & Hardcoded Secret Elimination', () => {
    const guardedTool = defineTool({
      id: 'treasury.disburse',
      version: '1.0.0',
      summary: 'Disburse approved funds',
      mutates: true,
      policy: { minRole: 'admin', requireDryRunBeforeExecute: true },
      input: z.object({ amountHalalas: z.number().int().positive() }),
      output: z.object({ disbursed: z.boolean() }),
      execute: async () => ({ data: { disbursed: true }, undoPayload: {} }),
      undo: async () => {},
      goldenTests: [
        {
          name: 'disburse smoke',
          input: { amountHalalas: 1000 },
          expectOutput: (o) => o.disbursed === true,
        },
      ],
    });

    it('isolates two createRuntime() instances without systemSecret via per-instance 32-byte CSPRNG secrets', async () => {
      const registry = new ToolRegistry();
      await registry.registerTool(guardedTool);

      const runtimeA = createRuntime({ registry });
      const runtimeB = createRuntime({ registry });

      const legacyFallbackKey = ['taac', 'default', 'secret'].join('-');
      assert.equal(typeof runtimeA.systemSecret, 'string');
      assert.equal((runtimeA.systemSecret as string).length, 64);
      assert.notEqual(runtimeA.systemSecret, legacyFallbackKey);
      assert.notEqual(runtimeA.systemSecret, runtimeB.systemSecret);

      const ctx = makeContext();
      const dryA = await runtimeA.dryRun(guardedTool.id, ctx, { amountHalalas: 5000 });
      assert.ok(dryA.dryRunApprovalToken);

      // Cross-instance replay on runtimeB MUST fail closed with 403 ERR_DRYRUN_TOKEN_INVALID
      await assert.rejects(
        async () =>
          runtimeB.execute(
            guardedTool.id,
            { ...ctx, dryRunApprovalToken: dryA.dryRunApprovalToken },
            { amountHalalas: 5000 }
          ),
        (err: any) => {
          assert.equal(err instanceof TaacError, true);
          assert.equal(err.code, TAAC_ERROR_CODES.ERR_DRYRUN_TOKEN_INVALID);
          assert.equal(err.statusCode, 403);
          return true;
        }
      );

      // Legitimate execution on issuing runtimeA succeeds
      const execA = await runtimeA.execute<{ disbursed: boolean }>(
        guardedTool.id,
        { ...ctx, dryRunApprovalToken: dryA.dryRunApprovalToken },
        { amountHalalas: 5000 }
      );
      assert.equal(execA.data.disbursed, true);
    });

    it('rejects tokens forged with legacy static fallback key and rejects empty secrets with ERR_CRYPTO_INVALID_KEY', async () => {
      const crypto = new WebCryptoProvider();
      const ctx = makeContext();
      const input = { amountHalalas: 2500 };
      const legacyFallbackKey = ['taac', 'default', 'secret'].join('-');

      const forgedLegacyToken = await createDryRunApprovalToken(
        {
          tenantId: ctx.tenantId,
          callerId: ctx.callerId,
          toolId: guardedTool.id,
          inputHash: await computeInputHash(input, crypto),
          preconditionStateHash: await ctx.computeStateHash(input),
          expiresAtUnixMs: ctx.nowMs() + 60_000,
        },
        legacyFallbackKey,
        crypto
      );

      // Standalone executeTool without systemSecret uses CSPRNG module secret -> rejects forged legacy token
      await assert.rejects(
        async () =>
          executeTool(guardedTool, { ...ctx, dryRunApprovalToken: forgedLegacyToken }, input),
        (err: any) => {
          assert.equal(err.code, TAAC_ERROR_CODES.ERR_DRYRUN_TOKEN_INVALID);
          assert.equal(err.statusCode, 403);
          return true;
        }
      );

      // Standalone dryRunTool -> executeTool within same process without systemSecret succeeds cleanly
      const legitimateDry = await dryRunTool(guardedTool, ctx, input);
      const legitimateExec = await executeTool<{ disbursed: boolean }>(
        guardedTool,
        { ...ctx, dryRunApprovalToken: legitimateDry.dryRunApprovalToken },
        input
      );
      assert.equal(legitimateExec.data.disbursed, true);

      // Explicit empty secret strings / buffers fail closed with 400 ERR_CRYPTO_INVALID_KEY
      assert.throws(
        () => createRuntime({ systemSecret: '' }),
        (err: any) => err.code === TAAC_ERROR_CODES.ERR_CRYPTO_INVALID_KEY && err.statusCode === 400
      );
      assert.throws(
        () => createRuntime({ systemSecret: new Uint8Array(0) }),
        (err: any) => err.code === TAAC_ERROR_CODES.ERR_CRYPTO_INVALID_KEY && err.statusCode === 400
      );
      assert.throws(
        () => new PiiSessionVault(''),
        (err: any) => err.code === TAAC_ERROR_CODES.ERR_CRYPTO_INVALID_KEY && err.statusCode === 400
      );
      await assert.rejects(
        async () => dryRunTool(guardedTool, ctx, input, { systemSecret: '' }),
        (err: any) => err.code === TAAC_ERROR_CODES.ERR_CRYPTO_INVALID_KEY && err.statusCode === 400
      );
      await assert.rejects(
        async () => executeTool(guardedTool, ctx, input, { systemSecret: '' }),
        (err: any) => err.code === TAAC_ERROR_CODES.ERR_CRYPTO_INVALID_KEY && err.statusCode === 400
      );
    });
  });

  /* ========================================================================= */
  /* 3. Bounded PiiSessionVault (LRU maxEntries + TTL ttlMs)                   */
  /* ========================================================================= */
  describe('Bounded PiiSessionVault (LRU Eviction & TTL Expiration)', () => {
    it('exposes default bounds (maxEntries = 10_000, ttlMs = 3_600_000) and refreshes LRU recency on access', () => {
      const defaultVault = new PiiSessionVault();
      assert.equal(defaultVault.maxEntries, DEFAULT_PII_VAULT_MAX_ENTRIES);
      assert.equal(defaultVault.ttlMs, DEFAULT_PII_VAULT_TTL_MS);

      const clock = 1_000_000;
      const boundedVault = new PiiSessionVault('lru-test-secret', {
        maxEntries: 3,
        ttlMs: 60_000,
        nowMs: () => clock,
      });

      const h1 = boundedVault.tokenize('1000000001', 'saudi_national_id');
      const h2 = boundedVault.tokenize('1000000002', 'saudi_national_id');
      const h3 = boundedVault.tokenize('1000000003', 'saudi_national_id');
      assert.equal(boundedVault.size, 3);

      // Access h1 -> refreshes h1 to MRU tail; h2 is now LRU head
      assert.equal(boundedVault.detokenize(h1), '1000000001');

      // Insert h4 -> evicts h2 (LRU head), keeping h1, h3, h4
      const h4 = boundedVault.tokenize('1000000004', 'saudi_national_id');
      assert.equal(boundedVault.size, 3);
      assert.equal(boundedVault.has(h2), false);
      assert.equal(boundedVault.detokenize(h2), undefined);

      // Evicted handle h2 MUST fail closed on detokenizeInbound with 400 ERR_UNKNOWN_PII_REF
      assert.throws(
        () => detokenizeInbound({ nationalId: h2 }, boundedVault),
        (err: any) => {
          assert.equal(err instanceof TaacError, true);
          assert.equal(err.code, TAAC_ERROR_CODES.ERR_UNKNOWN_PII_REF);
          assert.equal(err.statusCode, 400);
          return true;
        }
      );

      // Live handles h1, h3, h4 resolve cleanly
      assert.deepEqual(detokenizeInbound({ a: h1, b: h3, c: h4 }, boundedVault), {
        a: '1000000001',
        b: '1000000003',
        c: '1000000004',
      });
    });

    it('expires handles after ttlMs via injectable clock and fails closed with 400 ERR_UNKNOWN_PII_REF', () => {
      let now = 5_000_000;
      const ttlVault = new PiiSessionVault({
        secret: 'ttl-vault-secret',
        maxEntries: 100,
        ttlMs: 10_000,
        nowMs: () => now,
      });

      const handle = ttlVault.tokenize('SA0380000000608010161234', 'saudi_iban');
      assert.equal(ttlVault.detokenize(handle), 'SA0380000000608010161234');

      // Advance clock to just before expiration -> still valid
      now += 9_999;
      assert.equal(ttlVault.detokenize(handle), 'SA0380000000608010161234');

      // Advance clock to exact TTL boundary -> expired & evicted
      now += 1;
      assert.equal(ttlVault.has(handle), false);
      assert.equal(ttlVault.detokenize(handle), undefined);
      assert.equal(ttlVault.size, 0);

      assert.throws(
        () => detokenizeInbound({ iban: handle }, ttlVault),
        (err: any) => {
          assert.equal(err instanceof TaacError, true);
          assert.equal(err.code, TAAC_ERROR_CODES.ERR_UNKNOWN_PII_REF);
          assert.equal(err.statusCode, 400);
          return true;
        }
      );
    });
  });

  /* ========================================================================= */
  /* 4. irreversibleReason Escalation & Zone B <= 850 Token Ceiling             */
  /* ========================================================================= */
  describe('irreversibleReason Escalation & Zone B Token Ceiling', () => {
    it('escalates mutating tools without undo declaring irreversibleReason to require dryRunApprovalToken or supervisor attestation', async () => {
      let stateTag = 'zatca-submission-seq-1';
      let transmittedCount = 0;

      const zatcaClearanceTool = defineTool({
        id: 'zatca.clearance.submit',
        version: '1.0.0',
        summary: 'Submit final clearance to ZATCA',
        mutates: true,
        policy: {
          minRole: 'admin',
          irreversibleReason:
            'Statutory government tax clearance transmission cannot be recalled once lodged with ZATCA; corrections require a separate Credit Note.',
        },
        input: z.object({ invoiceId: z.string() }),
        output: z.object({ clearanceUuid: z.string(), submitted: z.boolean() }),
        execute: async (input) => {
          transmittedCount += 1;
          return {
            data: { clearanceUuid: `uuid-${input.invoiceId}`, submitted: true },
          };
        },
        goldenTests: [
          {
            name: 'boot clearance smoke',
            input: { invoiceId: 'INV-BOOT-1' },
            expectOutput: (o) => o.submitted === true,
          },
        ],
      });

      // 1. Boot-time goldenTests registration succeeds cleanly
      const registry = new ToolRegistry();
      await registry.registerTool(zatcaClearanceTool);
      transmittedCount = 0;

      // UiFormDescriptor surfaces irreversibleReason
      const formDesc = toUiFormDescriptor(zatcaClearanceTool);
      assert.ok(formDesc.irreversibleReason?.includes('Credit Note'));

      const runtime = createRuntime({
        registry,
        undoLedger: new InMemoryUndoLedger(),
        systemSecret: 'escalation-secret-key',
      });

      const nowMs = 1_762_819_200_000;
      const makeIrrevCtx = (overrides?: Partial<ToolContext>) =>
        makeContext({
          computeStateHash: async () => stateTag,
          nowMs: () => nowMs,
          ...overrides,
        });

      // 2. DryRunReceipt surfaces reversible: false, irreversibleReason, and requiresSupervisorConfirmation: true
      const dryReceipt = await runtime.dryRun(
        zatcaClearanceTool.id,
        makeIrrevCtx(),
        { invoiceId: 'INV-100' }
      );
      assert.equal(dryReceipt.reversible, false);
      assert.ok(dryReceipt.irreversibleReason?.includes('ZATCA'));
      assert.equal(dryReceipt.requiresSupervisorConfirmation, true);
      assert.ok(dryReceipt.dryRunApprovalToken);

      // 3. Unapproved / tokenless AI or untrusted execute call MUST fail closed with 403 ERR_DRYRUN_TOKEN_INVALID
      await assert.rejects(
        async () =>
          runtime.execute(
            zatcaClearanceTool.id,
            makeIrrevCtx({ recipient: 'ai' }),
            { invoiceId: 'INV-100' }
          ),
        (err: any) => {
          assert.equal(err instanceof TaacError, true);
          assert.equal(err.code, TAAC_ERROR_CODES.ERR_DRYRUN_TOKEN_INVALID);
          assert.equal(err.statusCode, 403);
          return true;
        }
      );
      assert.equal(transmittedCount, 0);

      // 4. Forged / swapped / drifted / expired tokens fail closed EVEN IF irreversibleConfirmed is true
      await assert.rejects(
        async () =>
          runtime.execute(
            zatcaClearanceTool.id,
            makeIrrevCtx({
              dryRunApprovalToken: dryReceipt.dryRunApprovalToken,
              irreversibleConfirmed: true,
            }),
            { invoiceId: 'INV-999-SWAPPED' }
          ),
        (err: any) => err.code === TAAC_ERROR_CODES.ERR_DRYRUN_INPUT_MISMATCH && err.statusCode === 403
      );

      stateTag = 'zatca-submission-seq-2-drifted';
      await assert.rejects(
        async () =>
          runtime.execute(
            zatcaClearanceTool.id,
            makeIrrevCtx({
              dryRunApprovalToken: dryReceipt.dryRunApprovalToken,
              irreversibleConfirmed: true,
            }),
            { invoiceId: 'INV-100' }
          ),
        (err: any) => err.code === TAAC_ERROR_CODES.ERR_DRYRUN_STATE_DRIFT && err.statusCode === 409
      );
      stateTag = 'zatca-submission-seq-1';

      await assert.rejects(
        async () =>
          runtime.execute(
            zatcaClearanceTool.id,
            makeIrrevCtx({
              dryRunApprovalToken: dryReceipt.dryRunApprovalToken,
              nowMs: () => nowMs + 600_000,
            }),
            { invoiceId: 'INV-100' }
          ),
        (err: any) => err.code === TAAC_ERROR_CODES.ERR_DRYRUN_TOKEN_EXPIRED && err.statusCode === 401
      );

      // 5. Valid dryRunApprovalToken succeeds and emits NO undoToken
      const approvedExec = await runtime.execute<{ clearanceUuid: string; submitted: boolean }>(
        zatcaClearanceTool.id,
        makeIrrevCtx({ dryRunApprovalToken: dryReceipt.dryRunApprovalToken }),
        { invoiceId: 'INV-100' }
      );
      assert.equal(approvedExec.data.submitted, true);
      assert.equal(approvedExec.undoToken, undefined);
      assert.equal(transmittedCount, 1);

      // 6. Explicit supervisor attestation (irreversibleConfirmed / attestedIrreversible) succeeds
      const attestedExec1 = await runtime.execute<{ submitted: boolean }>(
        zatcaClearanceTool.id,
        makeIrrevCtx({ irreversibleConfirmed: true }),
        { invoiceId: 'INV-101' }
      );
      assert.equal(attestedExec1.data.submitted, true);

      const attestedExec2 = await runtime.execute<{ submitted: boolean }>(
        zatcaClearanceTool.id,
        makeIrrevCtx({ attestedIrreversible: true }),
        { invoiceId: 'INV-102' }
      );
      assert.equal(attestedExec2.data.submitted, true);
      assert.equal(transmittedCount, 3);
    });

    it('enforces hard <= 850 token ceiling in toZoneBHydrationSchema()', () => {
      const oversizedFields: Record<string, z.ZodTypeAny> = {};
      for (let i = 0; i < 45; i++) {
        oversizedFields[` bloated_enterprise_attribute_field_number_${i} `] = z
          .string()
          .describe(
            `Verbose documentation description number ${i} intentionally inflating schema payload well beyond the 850 token Zone B active hydration budget`
          );
      }

      const oversizedTool = defineTool({
        id: 'erp.bloated',
        version: '1.0.0',
        summary: 'Bloated tool schema',
        mutates: false,
        policy: { minRole: 'user' },
        input: z.object(oversizedFields),
        output: z.object({ ok: z.boolean() }),
        execute: async () => ({ data: { ok: true } }),
        goldenTests: [{ name: 't1', input: {}, expectOutput: () => true }],
      });

      assert.equal(MAX_ZONE_B_HYDRATION_TOKENS, 850);

      assert.throws(
        () => toZoneBHydrationSchema(oversizedTool),
        (err: any) => {
          assert.equal(err instanceof TaacError, true);
          assert.equal(err.code, TAAC_ERROR_CODES.ERR_INPUT_VALIDATION_FAILED);
          assert.equal(err.statusCode, 400);
          assert.match(err.message, /Zone B hydration schema exceeds active budget/);
          return true;
        }
      );
    });
  });

  /* ========================================================================= */
  /* 5. IFM/Jais-3 + Gemma 4 Triggers & strictOpenAiTools Structured Mode      */
  /* ========================================================================= */
  describe('IFM/Jais-3 + Gemma 4 Thought Triggers & strictOpenAiTools Mode', () => {
    it('includes IFM/Jais-3 and Gemma 4 thought triggers while preserving existing triggers', () => {
      const requiredTriggers = [
        '</think>',
        '<|thought|>',
        '<thought|>',
        '</thought>',
        '<channel|>',
        '<|ifm|think|>',
        '</ifm|think>',
        '<|thought>',
      ];

      for (const trigger of requiredTriggers) {
        assert.ok(
          DEFAULT_THOUGHT_TRIGGERS.includes(trigger),
          `Missing thought trigger: ${trigger}`
        );
      }
    });

    it('compiles strict OpenAI structured tool schemas (strict: true, full required, nullable optionals, additionalProperties: false)', () => {
      const invoiceFilterTool = defineTool({
        id: 'invoice.search',
        version: '1.0.0',
        summary: 'Search invoices with filters',
        mutates: false,
        policy: { minRole: 'user' },
        input: z.object({
          tenantCode: z.string(),
          limit: z.number().int().optional(),
          status: z.enum(['ISSUED', 'VOIDED']).optional(),
          filter: z
            .object({
              minHalalas: z.number().int(),
              note: z.string().optional(),
            })
            .optional(),
        }),
        output: z.object({ count: z.number() }),
        execute: async () => ({ data: { count: 0 } }),
        goldenTests: [
          {
            name: 'search smoke',
            input: { tenantCode: 'T1' },
            expectOutput: (o) => o.count === 0,
          },
        ],
      });

      const strictSchema = toZoneBHydrationSchema(invoiceFilterTool, {
        strictOpenAiTools: true,
      });
      const helperSchema = toStrictOpenAiToolSchema(invoiceFilterTool);
      assert.deepEqual(strictSchema, helperSchema);

      assert.equal(strictSchema.function.strict, true);
      assert.ok(strictSchema.grammar_triggers.includes('<|ifm|think|>'));
      assert.ok(strictSchema.grammar_triggers.includes('</ifm|think>'));
      assert.ok(strictSchema.grammar_triggers.includes('<|thought>'));

      const params = strictSchema.function.parameters as Record<string, any>;
      assert.equal(params.type, 'object');
      assert.equal(params.additionalProperties, false);
      assert.deepEqual(params.required, ['tenantCode', 'limit', 'status', 'filter']);

      // Required field stays non-nullable string
      assert.equal(params.properties.tenantCode.type, 'string');

      // Optional primitive becomes nullable union ["integer", "null"] or ["number", "null"]
      assert.ok(Array.isArray(params.properties.limit.type));
      assert.ok(params.properties.limit.type.includes('null'));

      // Optional enum becomes nullable string union and includes null in enum values
      assert.deepEqual(params.properties.status.type, ['string', 'null']);
      assert.deepEqual(params.properties.status.enum, ['ISSUED', 'VOIDED', null]);

      // Optional nested object becomes ["object", "null"] while enforcing strict rules inside!
      const nestedFilter = params.properties.filter;
      assert.deepEqual(nestedFilter.type, ['object', 'null']);
      assert.equal(nestedFilter.additionalProperties, false);
      assert.deepEqual(nestedFilter.required, ['minHalalas', 'note']);
      assert.ok(
        nestedFilter.properties.minHalalas.type === 'integer' ||
          nestedFilter.properties.minHalalas.type === 'number'
      );
      assert.deepEqual(nestedFilter.properties.note.type, ['string', 'null']);
    });
  });
});
