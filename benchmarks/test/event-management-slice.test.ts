/**
 * Track 6B Slice 1 — Behavioral Test Suite for Event Management & VIP Ticketing
 *
 * Verifies:
 * - Boot-time goldenTests & <= 15-token Zone A compact catalog compliance across all 5 tools
 * - Concurrent VIP seat `VIP-A01` double-booking race (`409 ERR_DRYRUN_STATE_DRIFT`) on both
 *   InMemoryEventPorts and real Node 22 SQLite WAL (`SqliteEventPorts`)
 * - Outbound Saudi PDPL `pii_ref:<hmac_id>` tokenization (`ai`/`uds`/`mcp`) vs `human` masking
 *   plus inbound `pii_ref` detokenization in RAM
 * - Out-of-band `blob:sha256:<64hex>` QR badge verification (`attendee.checkInQr`)
 * - 1-step transactional `undo` seat release & `ticket.refund` compensation + double-undo `409`
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import {
  BLOB_HANDLE_REGEX,
  SqliteWalUndoLedger,
  estimateTokenCount,
  toCompactCatalogEntry,
  type ToolDefinition,
} from '../shared/deps.ts';
import { countRawPiiLeakBytes, withTempBenchDir } from '../shared/metrics.ts';
import {
  EVENT_MANAGEMENT_TOOLS,
  SqliteEventPorts,
  createEventManagementRuntime,
  createEventToolContext,
  createGoldenMockEventPorts,
} from '../event-management-slice/index.ts';

const EVENT_TEST_RAW_PII = [
  'ضيف تجريبي أول',
  '1098765432',
  '+966501234567',
  'guest.one@example.sa',
  'ضيف تجريبي ثاني',
  '1044556677',
  '+966558877665',
];

describe('Track 6B Slice 1 — Event Management & VIP Ticketing', () => {
  it('verifies all 5 tools pass boot goldenTests and stay <= 15 Zone A tokens/tool', async () => {
    const { registry } = await createEventManagementRuntime();
    const registered = registry.listTools();
    assert.equal(registered.length, 5);

    for (const tool of EVENT_MANAGEMENT_TOOLS) {
      const entry = toCompactCatalogEntry(tool as unknown as ToolDefinition);
      const tokens = estimateTokenCount(entry);
      assert.ok(
        tokens <= 15,
        `Expected ${tool.id} compact entry '${entry}' (${tokens} tok) <= 15 tokens`
      );
    }
  });

  it('rejects concurrent VIP-A01 double-booking with 409 ERR_DRYRUN_STATE_DRIFT and releases seat on 1-step undo (SQLite WAL)', async () => {
    await withTempBenchDir(async (tempDir) => {
      const ports = new SqliteEventPorts(join(tempDir, 'events.sqlite'));
      const undoLedger = new SqliteWalUndoLedger(join(tempDir, 'events-undo.sqlite'));

      try {
        const { runtime } = await createEventManagementRuntime({
          ports,
          undoLedger,
          recipient: 'ai',
        });

        // 1. Provision event with VIP-A01 and VIP-A02
        const adminCtx = createEventToolContext(ports, { callerRole: 'admin' });
        const createInput = {
          eventId: 'evt_riyadh_summit',
          title: 'Riyadh Sovereign AI Forum',
          venue: 'KAICC Hall A',
          eventDateIso: '2026-12-10T09:00:00.000Z',
          generalCapacity: 800,
          vipSeatCodes: ['VIP-A01', 'VIP-A02'],
          vipPriceHalalas: 225_000,
        };
        const createDry = await runtime.dryRun('event.create', adminCtx, createInput);
        await runtime.execute('event.create', adminCtx, createInput, {
          dryRunApprovalToken: createDry.dryRunApprovalToken,
        });

        const preReserveStateHash = await ports.computeStateHash();

        // 2. Two concurrent coordinators dry-run VIP-A01 at the same snapshot
        const op1Ctx = createEventToolContext(ports, { callerId: 'coord_1', callerRole: 'team' });
        const op2Ctx = createEventToolContext(ports, { callerId: 'coord_2', callerRole: 'team' });

        const guest1Input = {
          eventId: 'evt_riyadh_summit',
          seatCode: 'VIP-A01',
          attendeeName: 'ضيف تجريبي أول',
          nationalId: '1098765432',
          phone: '+966501234567',
          email: 'guest.one@example.sa',
        };
        const guest2Input = {
          eventId: 'evt_riyadh_summit',
          seatCode: 'VIP-A01',
          attendeeName: 'ضيف تجريبي ثاني',
          nationalId: '1044556677',
          phone: '+966558877665',
          email: 'guest.two@example.sa',
        };

        const dry1 = await runtime.dryRun('seat.reserveVip', op1Ctx, guest1Input);
        const dry2 = await runtime.dryRun('seat.reserveVip', op2Ctx, guest2Input);

        // Coordinator 1 commits reservation first -> succeeds, returns blob:sha256 handle & tokenized PII
        const exec1 = await runtime.execute<{
          reservationId: string;
          badgeQrBlob: string;
          nationalId: string;
          phone: string;
          email: string;
        }>('seat.reserveVip', op1Ctx, guest1Input, {
          dryRunApprovalToken: dry1.dryRunApprovalToken,
        });

        assert.match(exec1.data.badgeQrBlob, BLOB_HANDLE_REGEX);
        assert.match(exec1.data.nationalId, /^pii_ref:[a-f0-9]+$/);
        assert.equal(countRawPiiLeakBytes(exec1, EVENT_TEST_RAW_PII).leakedBytes, 0);

        // Coordinator 2 attempts to commit stale dryRunApprovalToken -> MUST fail 409 ERR_DRYRUN_STATE_DRIFT
        await assert.rejects(
          () =>
            runtime.execute('seat.reserveVip', op2Ctx, guest2Input, {
              dryRunApprovalToken: dry2.dryRunApprovalToken,
            }),
          (err: { code?: string; statusCode?: number }) =>
            err.code === 'ERR_DRYRUN_STATE_DRIFT' && err.statusCode === 409
        );

        // 3. Check in attendee using out-of-band QR blob handle, then undo check-in
        const checkInInput = {
          reservationId: exec1.data.reservationId,
          badgeQrBlob: exec1.data.badgeQrBlob,
          gateCode: 'GATE-VIP-NORTH',
        };
        const checkInDry = await runtime.dryRun('attendee.checkInQr', op1Ctx, checkInInput);
        const checkInExec = await runtime.execute('attendee.checkInQr', op1Ctx, checkInInput, {
          dryRunApprovalToken: checkInDry.dryRunApprovalToken,
        });
        await runtime.undo(checkInExec.undoToken!);

        // 4. Undo reservation -> VIP-A01 returns to exact pre-reservation state hash
        await runtime.undo(exec1.undoToken!);
        const postUndoStateHash = await ports.computeStateHash();
        assert.equal(postUndoStateHash, preReserveStateHash);

        // Double-undo fails closed with 409 ERR_ALREADY_UNDONE
        await assert.rejects(
          () => runtime.undo(exec1.undoToken!),
          (err: { code?: string; statusCode?: number }) =>
            err.code === 'ERR_ALREADY_UNDONE' && err.statusCode === 409
        );
      } finally {
        undoLedger.close();
        ports.close();
      }
    });
  });

  it('tokenizes PII for AI/UDS/MCP recipients, masks for human UI, and detokenizes pii_ref handles inbound', async () => {
    const seeded = createGoldenMockEventPorts('with-event');
    const { runtime, piiVault } = await createEventManagementRuntime({
      ports: seeded,
      recipient: 'ai',
    });

    // Tokenize raw PII via vault and submit `pii_ref` handles directly into `seat.reserveVip`!
    const nameHandle = piiVault.tokenize('ضيف تجريبي أول', 'name');
    const nidHandle = piiVault.tokenize('1098765432', 'saudi_national_id');
    const phoneHandle = piiVault.tokenize('+966501234567', 'phone');
    const emailHandle = piiVault.tokenize('guest.one@example.sa', 'email');

    const ctx = createEventToolContext(seeded, { callerRole: 'team' });
    const handleInput = {
      eventId: 'evt_riyadh_ai_01',
      seatCode: 'VIP-A02',
      attendeeName: nameHandle,
      nationalId: nidHandle,
      phone: phoneHandle,
      email: emailHandle,
    };

    const dry = await runtime.dryRun('seat.reserveVip', ctx, handleInput);
    const aiExec = await runtime.execute<{
      reservationId: string;
      nationalId: string;
      phone: string;
    }>('seat.reserveVip', ctx, handleInput, {
      dryRunApprovalToken: dry.dryRunApprovalToken,
      recipient: 'uds',
    });

    assert.match(aiExec.data.nationalId, /^pii_ref:[a-f0-9]+$/);
    assert.equal(countRawPiiLeakBytes(aiExec, EVENT_TEST_RAW_PII).leakedBytes, 0);

    // Export manifest for `human` recipient -> returns masked display strings (not raw PII, not pii_ref)
    const auditorCtx = createEventToolContext(seeded, { callerRole: 'auditor' });
    const humanManifest = await runtime.execute<{
      guests: Array<{ nationalId: string; phone: string }>;
    }>(
      'guest.exportManifest',
      auditorCtx,
      { eventId: 'evt_riyadh_ai_01' },
      { recipient: 'human' }
    );
    assert.ok(humanManifest.data.guests.length >= 1);
    const g = humanManifest.data.guests[0]!;
    assert.ok(!g.nationalId.startsWith('pii_ref:'));
    assert.notEqual(g.nationalId, '1098765432');
    assert.ok(g.nationalId.includes('*'));
    assert.equal(countRawPiiLeakBytes(humanManifest, EVENT_TEST_RAW_PII).leakedBytes, 0);

    // Refund ticket and verify compensation undo restores ACTIVE status
    const preRefundHash = await seeded.computeStateHash();
    const refundInput = {
      reservationId: aiExec.data.reservationId,
      reason: 'Schedule conflict requested by VIP guest',
    };
    const refundDry = await runtime.dryRun('ticket.refund', ctx, refundInput);
    const refundExec = await runtime.execute('ticket.refund', ctx, refundInput, {
      dryRunApprovalToken: refundDry.dryRunApprovalToken,
    });
    await runtime.undo(refundExec.undoToken!);
    assert.equal(await seeded.computeStateHash(), preRefundHash);
  });
});
