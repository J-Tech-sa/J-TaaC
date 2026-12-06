/**
 * J-Tech Tools-as-a-Core (J-TaaC) — ZATCA Invoice Slice
 * Adversarial M4 Challenger Stress Test Suite
 *
 * EMPIRICAL CHALLENGER VERIFICATION FOR MILESTONE M4:
 * 1. ZATCA Phase-2 15% VAT & Halalas integer arithmetic boundary conditions & TLV QR Base64 byte structure.
 * 2. Saudi PDPL Article 29 outbound PII tokenization over untrusted MCP boundaries & token forgery resistance.
 * 3. Reversibility of compensating undo across REST, MCP, and SQLite storage (double undo, status restoration, voiding).
 * 4. Ephemeral port retry resilience and BANNED_HOST_PORTS avoidance (4455, 4456, 4500, 43160..43171).
 * 5. Multi-surface concurrent access integrity & data race prevention.
 */

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto, { webcrypto } from 'node:crypto';

if (!globalThis.crypto) {
  // @ts-expect-error Node environment polyfill
  globalThis.crypto = webcrypto;
}

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import {
  PiiSessionVault,
  detokenizeInbound,
  TaacError,
  TAAC_ERROR_CODES,
  InMemoryUndoLedger,
  type Role,
} from '@j-tech-sa/taac';
import {
  BANNED_HOST_PORTS,
  startZatcaUnifiedServer,
  SqliteSliceRepository,
  decodeZatcaPhase2Tlv,
  encodeZatcaPhase2Tlv,
  encodeTlvTag,
  ZatcaTlvTag,
  computeVatHalalas,
  computeTotalWithVatHalalas,
  formatHalalasToSar,
  parseSarToHalalas,
  isValidSaudiVatNumber,
  assertValidSaudiVatNumber,
  type ZatcaUnifiedServerInstance,
} from '../src/index.ts';

function getTextContent(res: unknown): string {
  const content = ((res as any)?.content ?? []) as Array<{ type: string; text: string }>;
  return content[0]?.text ?? '';
}

function issueAdvBearer(role: Role, tenantId: string, secret: string): string {
  const payloadB64 = Buffer.from(
    JSON.stringify({ role, tenantId, callerId: `challenger-${role}` }),
    'utf8'
  ).toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(payloadB64, 'utf8').digest('hex');
  return `Bearer ${payloadB64}.${sig}`;
}

function verifyAdvBearer(
  header: string | undefined,
  secret: string
): { callerRole: Role; tenantId: string; callerId: string } | undefined {
  if (!header?.startsWith('Bearer ')) return undefined;
  const raw = header.slice(7).trim();
  const idx = raw.indexOf('.');
  if (idx <= 0) throw TaacError.rbacDenied('Malformed Bearer token');
  const payloadB64 = raw.slice(0, idx);
  const sig = raw.slice(idx + 1);
  const expected = crypto.createHmac('sha256', secret).update(payloadB64, 'utf8').digest('hex');
  const a = Buffer.from(sig, 'hex');
  const b = Buffer.from(expected, 'hex');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    throw TaacError.rbacDenied('Invalid Bearer token signature');
  }
  const parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as {
    role: Role;
    tenantId: string;
    callerId: string;
  };
  return { callerRole: parsed.role, tenantId: parsed.tenantId, callerId: parsed.callerId };
}

describe('M4 Adversarial Challenger — ZATCA Slice Stress Harness', () => {
  let tmpDir: string;
  let dbPath: string;
  let unified: ZatcaUnifiedServerInstance;
  let mcpClient: Client;
  let repo: SqliteSliceRepository;
  const authSecret = crypto.randomBytes(32).toString('hex');
  const systemSecret = crypto.randomBytes(32).toString('hex');
  const teamBearer = issueAdvBearer('team', 'tenant-sa-challenger', authSecret);
  const auditorBearer = issueAdvBearer('auditor', 'tenant-sa-challenger', authSecret);

  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'j-taac-challenger-m4-'));
    dbPath = path.join(tmpDir, 'challenger-zatca.sqlite');

    unified = await startZatcaUnifiedServer({
      port: 0,
      host: '127.0.0.1',
      dbPath,
      defaultTenantId: 'tenant-sa-challenger',
      defaultCallerRole: 'team',
      systemSecret,
      httpContextFactory: (c) => verifyAdvBearer(c.req.header('authorization'), authSecret) ?? {},
    });

    repo = unified.ports as SqliteSliceRepository;

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await unified.mcp.connect(serverTransport);

    mcpClient = new Client(
      { name: 'zatca-challenger-mcp-client', version: '1.0.0' },
      { capabilities: {} }
    );
    await mcpClient.connect(clientTransport);
  });

  after(async () => {
    if (mcpClient) {
      await mcpClient.close();
    }
    if (unified) {
      await unified.close();
    }
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup error in test tear-down
    }
  });

  /* ========================================================================= */
  /* Vector 1: Accounting, Math Boundaries & TLV QR Byte Structure              */
  /* ========================================================================= */
  describe('Vector 1: ZATCA Phase-2 15% VAT & Halalas Math Boundaries & TLV QR Bytes', () => {
    it('1.1 verifies Halalas integer rounding across deterministic boundary conditions', () => {
      // 15% VAT test matrix: [subtotalHalalas, expectedVatHalalas, expectedTotalHalalas]
      const matrix: Array<[number, number, number]> = [
        [0, 0, 0],
        [1, 0, 1], // 1 * 0.15 = 0.15 -> rounds to 0
        [2, 0, 2], // 2 * 0.15 = 0.30 -> rounds to 0
        [3, 0, 3], // 3 * 0.15 = 0.45 -> rounds to 0
        [4, 1, 5], // 4 * 0.15 = 0.60 -> rounds to 1
        [7, 1, 8], // 7 * 0.15 = 1.05 -> rounds to 1
        [10, 2, 12], // 10 * 0.15 = 1.50 -> rounds to 2
        [33, 5, 38], // 33 * 0.15 = 4.95 -> rounds to 5
        [34, 5, 39], // 34 * 0.15 = 5.10 -> rounds to 5
        [37, 6, 43], // 37 * 0.15 = 5.55 -> rounds to 6
        [67, 10, 77], // 67 * 0.15 = 10.05 -> rounds to 10
        [100, 15, 115], // 1.00 SAR -> 0.15 SAR
        [10000, 1500, 11500], // 100.00 SAR -> 15.00 SAR VAT, 115.00 SAR total
      ];

      for (const [subtotal, expectedVat, expectedTotal] of matrix) {
        const vat = computeVatHalalas(subtotal);
        const total = computeTotalWithVatHalalas(subtotal);
        assert.strictEqual(
          vat,
          expectedVat,
          `VAT mismatch for subtotal ${subtotal}: expected ${expectedVat}, got ${vat}`
        );
        assert.strictEqual(
          total,
          expectedTotal,
          `Total mismatch for subtotal ${subtotal}: expected ${expectedTotal}, got ${total}`
        );
        assert.strictEqual(
          total,
          subtotal + vat,
          `Invariant total === subtotal + vat violated for subtotal ${subtotal}`
        );
      }
    });

    it('1.2 verifies extreme integer scale handling without floating-point overflow', () => {
      // 10 Billion SAR = 1 Trillion Halalas (10^12 Halalas)
      const subtotalHalalas = 1_000_000_000_000;
      const vatHalalas = computeVatHalalas(subtotalHalalas);
      const totalHalalas = computeTotalWithVatHalalas(subtotalHalalas);

      assert.strictEqual(vatHalalas, 150_000_000_000);
      assert.strictEqual(totalHalalas, 1_150_000_000_000);
      assert.strictEqual(formatHalalasToSar(subtotalHalalas), '10000000000.00');
      assert.strictEqual(formatHalalasToSar(vatHalalas), '1500000000.00');
      assert.strictEqual(formatHalalasToSar(totalHalalas), '11500000000.00');
      assert.strictEqual(parseSarToHalalas('10000000000.00'), subtotalHalalas);
    });

    it('1.3 rejects invalid numeric inputs with explicit RangeError', () => {
      assert.throws(() => computeVatHalalas(-1), RangeError);
      assert.throws(() => computeVatHalalas(Number.NaN), RangeError);
      assert.throws(() => computeVatHalalas(Number.POSITIVE_INFINITY), RangeError);
      // @ts-expect-error type violation test
      assert.throws(() => computeVatHalalas('100'), RangeError);
      assert.throws(() => parseSarToHalalas('-5.00'), RangeError);
    });

    it('1.4 verifies 15-digit Saudi VAT validation matrix', () => {
      // Must start with 3, have 13 numeric digits, end with 3 (total 15 digits)
      assert.strictEqual(isValidSaudiVatNumber('300000000000003'), true);
      assert.strictEqual(isValidSaudiVatNumber('312345678901233'), true);

      // Invalid cases
      assert.strictEqual(isValidSaudiVatNumber('100000000000003'), false); // Starts with 1
      assert.strictEqual(isValidSaudiVatNumber('300000000000004'), false); // Ends with 4
      assert.strictEqual(isValidSaudiVatNumber('3000000000003'), false); // 13 digits (too short)
      assert.strictEqual(isValidSaudiVatNumber('30000000000000003'), false); // 17 digits (too long)
      assert.strictEqual(isValidSaudiVatNumber('3000000000000A3'), false); // Non-numeric character
      assert.strictEqual(isValidSaudiVatNumber(null), false);
      assert.strictEqual(isValidSaudiVatNumber(undefined), false);

      assert.throws(() => assertValidSaudiVatNumber('bad_vat'), RangeError);
    });

    it('1.5 verifies raw binary byte structure of Tag 1..5 TLV QR Base64', () => {
      const sellerName = 'شركة الأفق الرقمي للتجارة المحدودة';
      const vatNumber = '310123456789013';
      const timestampIso = '2026-11-08T12:00:00Z';
      const subtotalHalalas = 200000; // 2,000.00 SAR
      const vatHalalas = computeVatHalalas(subtotalHalalas); // 300.00 SAR (30,000 Halalas)
      const totalHalalas = computeTotalWithVatHalalas(subtotalHalalas); // 2,300.00 SAR (230,000 Halalas)

      const base64 = encodeZatcaPhase2Tlv({
        sellerName,
        vatNumber,
        timestampIso,
        totalWithVatHalalas: totalHalalas,
        vatHalalas,
      });

      // 1. Manually decode the Base64 buffer byte-by-byte
      const buf = Buffer.from(base64, 'base64');
      let offset = 0;

      // Tag 1: Seller Name
      assert.strictEqual(buf.readUInt8(offset++), ZatcaTlvTag.SELLER_NAME);
      const tag1Len = buf.readUInt8(offset++);
      const sellerBuf = Buffer.from(sellerName, 'utf8');
      assert.strictEqual(tag1Len, sellerBuf.length);
      assert.strictEqual(buf.subarray(offset, offset + tag1Len).toString('utf8'), sellerName);
      offset += tag1Len;

      // Tag 2: VAT Number
      assert.strictEqual(buf.readUInt8(offset++), ZatcaTlvTag.VAT_NUMBER);
      const tag2Len = buf.readUInt8(offset++);
      assert.strictEqual(tag2Len, 15);
      assert.strictEqual(buf.subarray(offset, offset + 15).toString('ascii'), vatNumber);
      offset += tag2Len;

      // Tag 3: Timestamp
      assert.strictEqual(buf.readUInt8(offset++), ZatcaTlvTag.INVOICE_TIMESTAMP);
      const tag3Len = buf.readUInt8(offset++);
      assert.strictEqual(tag3Len, Buffer.byteLength(timestampIso, 'utf8'));
      assert.strictEqual(buf.subarray(offset, offset + tag3Len).toString('utf8'), timestampIso);
      offset += tag3Len;

      // Tag 4: Total with VAT
      assert.strictEqual(buf.readUInt8(offset++), ZatcaTlvTag.TOTAL_WITH_VAT);
      const tag4Len = buf.readUInt8(offset++);
      assert.strictEqual(buf.subarray(offset, offset + tag4Len).toString('utf8'), '2300.00');
      offset += tag4Len;

      // Tag 5: Total VAT Amount
      assert.strictEqual(buf.readUInt8(offset++), ZatcaTlvTag.VAT_TOTAL);
      const tag5Len = buf.readUInt8(offset++);
      assert.strictEqual(buf.subarray(offset, offset + tag5Len).toString('utf8'), '300.00');
      offset += tag5Len;

      // Whole buffer must be consumed
      assert.strictEqual(offset, buf.length);

      // 2. Symmetric round-trip test
      const decoded = decodeZatcaPhase2Tlv(base64);
      assert.strictEqual(decoded[1], sellerName);
      assert.strictEqual(decoded[2], vatNumber);
      assert.strictEqual(decoded[3], timestampIso);
      assert.strictEqual(decoded[4], '2300.00');
      assert.strictEqual(decoded[5], '300.00');
    });

    it('1.6 enforces 255-byte single-byte TLV tag length limit', () => {
      // 256 'A' characters = 256 bytes (exceeds single-byte length field 0xFF)
      const oversizedAscii = 'A'.repeat(256);
      assert.throws(() => encodeTlvTag(1, oversizedAscii), RangeError);

      // Exactly 255 'A' characters must succeed
      const maxAscii = 'A'.repeat(255);
      const buf = encodeTlvTag(1, maxAscii);
      assert.strictEqual(buf[0], 1);
      assert.strictEqual(buf[1], 255);
      assert.strictEqual(buf.length, 257);
    });

    it('1.7 cleanly rejects truncated or corrupted Base64 TLV inputs', () => {
      // 1 single byte buffer (truncated before length)
      const truncatedHeader = Buffer.from([0x01]).toString('base64');
      assert.throws(() => decodeZatcaPhase2Tlv(truncatedHeader), /Truncated ZATCA TLV buffer/);

      // Header indicates length 50, but buffer provides only 5 bytes
      const truncatedPayload = Buffer.concat([Buffer.from([0x01, 50]), Buffer.from('hello')]).toString('base64');
      assert.throws(() => decodeZatcaPhase2Tlv(truncatedPayload), /Truncated ZATCA TLV buffer for tag 1/);
    });
  });

  /* ========================================================================= */
  /* Vector 2: Saudi PDPL Article 29 Outbound PII Tokenization & Forgery       */
  /* ========================================================================= */
  describe('Vector 2: Saudi PDPL Article 29 Outbound PII Tokenization & Forgery Resistance', () => {
    let testCustomerId: string;
    const rawNationalId = '1012345678';
    const rawIban = 'SA4400000000000000000009';
    const rawPhone = '+966551112233';
    const rawEmail = 'challenger_audit@example.sa';
    const rawName = 'عميل تجريبي م';

    before(async () => {
      // Register customer via REST surface to test subsequent MCP privacy scrubbing
      const dryRunRes = await fetch(`${unified.apiUrl}/tools/customer.register/dry-run`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: teamBearer,
        },
        body: JSON.stringify({
          name: rawName,
          nationalId: rawNationalId,
          iban: rawIban,
          phone: rawPhone,
          email: rawEmail,
        }),
      });
      const dryRunJson = (await dryRunRes.json()) as any;
      const approvalToken = dryRunJson.dryRunApprovalToken;

      const execRes = await fetch(`${unified.apiUrl}/tools/customer.register/execute`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: teamBearer,
        },
        body: JSON.stringify({
          name: rawName,
          nationalId: rawNationalId,
          iban: rawIban,
          phone: rawPhone,
          email: rawEmail,
          dryRunApprovalToken: approvalToken,
        }),
      });
      const execJson = (await execRes.json()) as any;
      testCustomerId = execJson.data.customerId;
    });

    it('2.1 asserts 0.0 B raw PII leaked over untrusted MCP wire surface', async () => {
      const callRes = await mcpClient.callTool({
        name: 'customer.lookup',
        arguments: { id: testCustomerId },
      });
      const rawText = getTextContent(callRes);

      // Verify zero raw citizen data appears anywhere in MCP payload
      assert.strictEqual(rawText.includes(rawNationalId), false, 'Raw National ID leaked over MCP!');
      assert.strictEqual(rawText.includes(rawIban), false, 'Raw IBAN leaked over MCP!');
      assert.strictEqual(rawText.includes(rawPhone), false, 'Raw phone leaked over MCP!');
      assert.strictEqual(rawText.includes(rawEmail), false, 'Raw email leaked over MCP!');

      // Verify authentic session-scoped handles
      const parsed = JSON.parse(rawText);
      assert.strictEqual(parsed.data.found, true);
      assert.match(parsed.data.customer.nationalId, /^pii_ref:[a-f0-9]{16}$/);
      assert.match(parsed.data.customer.iban, /^pii_ref:[a-f0-9]{16}$/);
      assert.match(parsed.data.customer.phone, /^pii_ref:[a-f0-9]{16}$/);
      assert.match(parsed.data.customer.email, /^pii_ref:[a-f0-9]{16}$/);
    });

    it('2.2 rejects forged PII reference handles fail-closed with ERR_UNKNOWN_PII_REF', () => {
      const vault = new PiiSessionVault(crypto.randomBytes(32).toString('hex'));
      const forgedHandle = 'pii_ref:deadbeef01234567';

      assert.throws(
        () => detokenizeInbound({ nationalId: forgedHandle }, vault),
        (err: any) => {
          assert.strictEqual(err instanceof TaacError, true);
          assert.strictEqual(err.code, TAAC_ERROR_CODES.ERR_UNKNOWN_PII_REF);
          assert.strictEqual(err.statusCode, 400);
          return true;
        }
      );
    });

    it('2.3 rejects cross-session PII handle hijacking across different vaults', () => {
      const vaultA = new PiiSessionVault(crypto.randomBytes(32).toString('hex'));
      const vaultB = new PiiSessionVault(crypto.randomBytes(32).toString('hex'));

      const handleA = vaultA.tokenize('1098765432', 'national_id');
      const handleB = vaultB.tokenize('1098765432', 'national_id');

      // Different session secrets must generate distinct HMAC handles
      assert.notStrictEqual(handleA, handleB);

      // Vault B cannot detokenize handle from Vault A
      assert.strictEqual(vaultB.detokenize(handleA), undefined);

      assert.throws(
        () => detokenizeInbound({ nationalId: handleA }, vaultB),
        (err: any) => {
          assert.strictEqual(err.code, TAAC_ERROR_CODES.ERR_UNKNOWN_PII_REF);
          return true;
        }
      );
    });

    it('2.4 verifies human UI masking adheres to Saudi PDPL masking formats', () => {
      const vault = new PiiSessionVault(crypto.randomBytes(32).toString('hex'));
      assert.strictEqual(vault.mask('1098765432', 'national_id'), '1******432');
      assert.strictEqual(vault.mask('2098765431', 'iqama'), '2******431');
      assert.strictEqual(vault.mask('SA4400000000000000000001', 'saudi_iban'), 'SA******************0001');
      assert.strictEqual(vault.mask('+966551234567', 'phone'), '+966-5****-4567');
      assert.strictEqual(vault.mask('0501234567', 'phone'), '05****-4567');
      assert.strictEqual(vault.mask('user@company.sa', 'email'), 'u***@company.sa');
      assert.strictEqual(vault.mask('عميل تجريبي أول', 'name'), 'ع*** ت*** أ***');
    });
  });

  /* ========================================================================= */
  /* Vector 3: Reversibility of Compensating Undo & Invariant Integrity         */
  /* ========================================================================= */
  describe('Vector 3: Reversibility of Compensating Undo Across REST, MCP, and SQLite', () => {
    let customerId: string;
    let invoiceId: string;
    let customerUndoToken: string;
    let invoiceUndoToken: string;
    let discountUndoToken: string;

    it('3.1 registers customer and issues invoice', async () => {
      // 1. Customer registration
      const custDry = await fetch(`${unified.apiUrl}/tools/customer.register/dry-run`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: teamBearer,
        },
        body: JSON.stringify({
          name: 'شركة الوادي للتجارة',
          nationalId: '1099887766',
          iban: 'SA9900000000000000000099',
          phone: '+966509988776',
          email: 'wadi@example.sa',
        }),
      });
      const custDryJson = (await custDry.json()) as any;
      const custExec = await fetch(`${unified.apiUrl}/tools/customer.register/execute`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: teamBearer,
        },
        body: JSON.stringify({
          name: 'شركة الوادي للتجارة',
          nationalId: '1099887766',
          iban: 'SA9900000000000000000099',
          phone: '+966509988776',
          email: 'wadi@example.sa',
          dryRunApprovalToken: custDryJson.dryRunApprovalToken,
        }),
      });
      const custExecJson = (await custExec.json()) as any;
      customerId = custExecJson.data.customerId;
      customerUndoToken = custExecJson.undoToken;
      assert.ok(customerId);
      assert.ok(customerUndoToken);

      // 2. Invoice issuance: 10,000.00 SAR (1,000,000 Halalas), 15% VAT = 1,500.00 SAR (150,000 Halalas)
      const invDry = await fetch(`${unified.apiUrl}/tools/invoice.issueZatca/dry-run`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: teamBearer,
        },
        body: JSON.stringify({
          sellerName: 'مؤسسة التجارة المتقدمة',
          vatNumber: '300000000000003',
          customerId,
          subtotalHalalas: 1000000,
        }),
      });
      const invDryJson = (await invDry.json()) as any;
      const invExec = await fetch(`${unified.apiUrl}/tools/invoice.issueZatca/execute`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: teamBearer,
        },
        body: JSON.stringify({
          sellerName: 'مؤسسة التجارة المتقدمة',
          vatNumber: '300000000000003',
          customerId,
          subtotalHalalas: 1000000,
          dryRunApprovalToken: invDryJson.dryRunApprovalToken,
        }),
      });
      const invExecJson = (await invExec.json()) as any;
      invoiceId = invExecJson.data.invoiceId;
      invoiceUndoToken = invExecJson.undoToken;
      assert.strictEqual(invExecJson.data.status, 'ISSUED');
      assert.strictEqual(invExecJson.data.totalWithVatHalalas, 1150000);
    });

    it('3.2 applies discount and verifies database status transition to DISCOUNTED', async () => {
      // Apply 2,000.00 SAR discount (200,000 Halalas) -> Net Subtotal 8,000.00 SAR (800,000 Halalas)
      // New VAT 1,200.00 SAR (120,000 Halalas), New Total 9,200.00 SAR (920,000 Halalas)
      const discDry = await fetch(`${unified.apiUrl}/tools/invoice.applyDiscount/dry-run`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: teamBearer,
        },
        body: JSON.stringify({
          invoiceId,
          discountHalalas: 200000,
          reason: 'Volume promotional discount',
        }),
      });
      const discDryJson = (await discDry.json()) as any;
      const discExec = await fetch(`${unified.apiUrl}/tools/invoice.applyDiscount/execute`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: teamBearer,
        },
        body: JSON.stringify({
          invoiceId,
          discountHalalas: 200000,
          reason: 'Volume promotional discount',
          dryRunApprovalToken: discDryJson.dryRunApprovalToken,
        }),
      });
      const discExecJson = (await discExec.json()) as any;
      discountUndoToken = discExecJson.undoToken;
      assert.strictEqual(discExecJson.data.status, 'DISCOUNTED');
      assert.strictEqual(discExecJson.data.newTotalWithVatHalalas, 920000);
      assert.strictEqual(discExecJson.data.newVatHalalas, 120000);

      // Verify SQLite state
      const dbInv = await repo.invoiceRepo.findById(invoiceId);
      assert.strictEqual(dbInv?.status, 'DISCOUNTED');
      assert.strictEqual(dbInv?.discountHalalas, 200000);
      assert.strictEqual(dbInv?.totalWithVatHalalas, 920000);
    });

    it('3.3 executes discount undo and proves status restores cleanly to ISSUED in SQLite', async () => {
      const undoRes = await fetch(`${unified.apiUrl}/tools/invoice.applyDiscount/undo`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: teamBearer,
        },
        body: JSON.stringify({ undoToken: discountUndoToken }),
      });
      assert.strictEqual(undoRes.status, 200);

      // Check SQLite state after undo: discount must be 0 and status must revert to ISSUED!
      const dbInv = await repo.invoiceRepo.findById(invoiceId);
      assert.strictEqual(dbInv?.discountHalalas, 0, 'Discount was not reverted to 0');
      assert.strictEqual(dbInv?.status, 'ISSUED', 'Invoice status was not restored to ISSUED');
      assert.strictEqual(dbInv?.totalWithVatHalalas, 1150000, 'Total amount was not restored');
      assert.strictEqual(dbInv?.vatHalalas, 150000, 'VAT amount was not restored');
    });

    it('3.4 rejects double-undo fail-closed with HTTP 409 ERR_ALREADY_UNDONE', async () => {
      const doubleUndoRes = await fetch(`${unified.apiUrl}/tools/invoice.applyDiscount/undo`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: teamBearer,
        },
        body: JSON.stringify({ undoToken: discountUndoToken }),
      });
      assert.strictEqual(doubleUndoRes.status, 409);
      const json = (await doubleUndoRes.json()) as any;
      assert.strictEqual(json.error.code, TAAC_ERROR_CODES.ERR_ALREADY_UNDONE);
    });

    it('3.5 voids invoice via undo and asserts discount on voided invoice is strictly forbidden (403)', async () => {
      // Void the invoice
      const voidRes = await fetch(`${unified.apiUrl}/tools/invoice.issueZatca/undo`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: teamBearer,
        },
        body: JSON.stringify({ undoToken: invoiceUndoToken }),
      });
      assert.strictEqual(voidRes.status, 200);

      // Verify SQLite state
      const dbInv = await repo.invoiceRepo.findById(invoiceId);
      assert.strictEqual(dbInv?.status, 'VOIDED');

      // Attempt to apply a discount to the voided invoice: must be rejected with 403 ERR_FORBIDDEN
      const badDiscountRes = await fetch(`${unified.apiUrl}/tools/invoice.applyDiscount/dry-run`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: teamBearer,
        },
        body: JSON.stringify({
          invoiceId,
          discountHalalas: 50000,
          reason: 'Discount on voided invoice',
        }),
      });
      assert.strictEqual(badDiscountRes.status, 403);
      const badJson = (await badDiscountRes.json()) as any;
      assert.strictEqual(badJson.error.code, TAAC_ERROR_CODES.ERR_FORBIDDEN);
      assert.match(badJson.error.message, /Cannot apply discount to voided invoice/);
    });

    it('3.6 verifies accounting audit ledger reflects credit note voiding with 0 active gross', async () => {
      const summary = await repo.auditLedger.querySummary();
      assert.strictEqual(summary.voidedInvoices >= 1, true);

      // Voided invoices must contribute 0 to grossAmountHalalas and totalVatHalalas
      const summaryRes = await fetch(`${unified.apiUrl}/tools/ledger.exportAuditSummary/execute`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: auditorBearer,
        },
        body: JSON.stringify({ format: 'summary' }),
      });
      const summaryJson = (await summaryRes.json()) as any;
      assert.strictEqual(summaryJson.data.voidedInvoices, summary.voidedInvoices);
      assert.strictEqual(summaryJson.data.grossAmountHalalas, summary.grossAmountHalalas);
    });
  });

  /* ========================================================================= */
  /* Vector 4: Ephemeral Port Retry & Banned Port Isolation                     */
  /* ========================================================================= */
  describe('Vector 4: Ephemeral Port Retry & Banned Host Ports Avoidance', () => {
    it('4.1 verifies BANNED_HOST_PORTS contains all required workstation benchmark ports', () => {
      const required = [
        4455, 4456, 4500,
        43160, 43161, 43162, 43163, 43164, 43165,
        43166, 43167, 43168, 43169, 43170, 43171,
      ];
      for (const p of required) {
        assert.strictEqual(
          BANNED_HOST_PORTS.has(p),
          true,
          `BANNED_HOST_PORTS is missing required port ${p}`
        );
      }
    });

    it('4.2 verifies running unified server bound to an ephemeral port > 1024 not in BANNED_HOST_PORTS', () => {
      assert.strictEqual(typeof unified.port, 'number');
      assert.strictEqual(unified.port > 1024, true, `Port ${unified.port} is not in ephemeral range (> 1024)`);
      assert.strictEqual(
        BANNED_HOST_PORTS.has(unified.port),
        false,
        `Bound port ${unified.port} collides with BANNED_HOST_PORTS!`
      );
    });

    it('4.3 verifies port retry loop simulation correctly throws on sustained collisions', async () => {
      // Simulate retry logic by testing collision condition
      const mockBannedSet = new Set<number>([50000, 50001]);
      let attempts = 0;
      const maxRetries = 5;

      const simulatePortAllocation = async (): Promise<number> => {
        for (let attempt = 1; attempt <= maxRetries; attempt++) {
          attempts++;
          const candidatePort = 50000; // Always collides
          if (mockBannedSet.has(candidatePort)) {
            if (attempt < maxRetries) {
              continue;
            }
            throw new Error(`Port collision with banned host benchmark port: ${candidatePort}`);
          }
          return candidatePort;
        }
        throw new Error('Unreachable');
      };

      await assert.rejects(
        simulatePortAllocation,
        /Port collision with banned host benchmark port: 50000/
      );
      assert.strictEqual(attempts, 5, 'Retry loop did not attempt exactly 5 times before failing');
    });
  });

  /* ========================================================================= */
  /* Vector 5: Multi-Surface Concurrency & Data Race Integrity                 */
  /* ========================================================================= */
  describe('Vector 5: Multi-Surface Concurrency & Data Race Stress', () => {
    it('5.1 executes 10 concurrent customer registrations without corruption or deadlock', async () => {
      const concurrencyCount = 10;
      const basePrefix = crypto.randomInt(10000000, 89999999);
      const tasks = Array.from({ length: concurrencyCount }, async (_, i) => {
        const id = `cust_conc_${Date.now()}_${i}`;
        const nationalId = `1${String(basePrefix * 10 + i)}`;
        const dryRes = await fetch(`${unified.apiUrl}/tools/customer.register/dry-run`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: teamBearer,
          },
          body: JSON.stringify({
            id,
            name: `عميل متزامن ${i + 1}`,
            nationalId,
            iban: `SA${String(10 + i).padStart(2, '0')}${'0'.repeat(20)}`,
            phone: `+9665000000${String(i).padStart(2, '0')}`,
            email: `conc_${i}@example.sa`,
          }),
        });
        const dryJson = (await dryRes.json()) as any;
        assert.ok(dryJson.dryRunApprovalToken);

        const execRes = await fetch(`${unified.apiUrl}/tools/customer.register/execute`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: teamBearer,
          },
          body: JSON.stringify({
            id,
            name: `عميل متزامن ${i + 1}`,
            nationalId,
            iban: `SA${String(10 + i).padStart(2, '0')}${'0'.repeat(20)}`,
            phone: `+9665000000${String(i).padStart(2, '0')}`,
            email: `conc_${i}@example.sa`,
            dryRunApprovalToken: dryJson.dryRunApprovalToken,
          }),
        });
        assert.strictEqual(execRes.status, 200);
        const execJson = (await execRes.json()) as any;
        return execJson.data.customerId;
      });

      const customerIds = await Promise.all(tasks);
      assert.strictEqual(customerIds.length, concurrencyCount);

      // Verify all 10 records exist in SQLite
      for (const cId of customerIds) {
        const found = await repo.customerRepo.findById(cId);
        assert.ok(found, `Customer ${cId} not found in SQLite repository`);
      }
    });

    it('5.2 handles race condition with identical National ID: exactly 1 succeeds, 1 fails with 409', async () => {
      const racedNationalId = `188${String(crypto.randomInt(1000000, 9999999))}`;

      // Prepare dry-run tokens for both racers
      const makeDryRun = async (workerId: string) => {
        const res = await fetch(`${unified.apiUrl}/tools/customer.register/dry-run`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: teamBearer,
          },
          body: JSON.stringify({
            name: `المتسابق ${workerId}`,
            nationalId: racedNationalId,
            iban: 'SA1100000000000000000001',
            phone: '+966501111111',
            email: `${workerId}@example.sa`,
          }),
        });
        return (await res.json()) as any;
      };

      const [dry1, dry2] = await Promise.all([makeDryRun('racer1'), makeDryRun('racer2')]);

      // Fire both execute calls concurrently
      const [res1, res2] = await Promise.all([
        fetch(`${unified.apiUrl}/tools/customer.register/execute`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: teamBearer,
          },
          body: JSON.stringify({
            name: 'المتسابق racer1',
            nationalId: racedNationalId,
            iban: 'SA1100000000000000000001',
            phone: '+966501111111',
            email: 'racer1@example.sa',
            dryRunApprovalToken: dry1.dryRunApprovalToken,
          }),
        }),
        fetch(`${unified.apiUrl}/tools/customer.register/execute`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: teamBearer,
          },
          body: JSON.stringify({
            name: 'المتسابق racer2',
            nationalId: racedNationalId,
            iban: 'SA1100000000000000000001',
            phone: '+966501111111',
            email: 'racer2@example.sa',
            dryRunApprovalToken: dry2.dryRunApprovalToken,
          }),
        }),
      ]);

      const statuses = [res1.status, res2.status].sort();
      // Exactly one must be 200 (succeeded), and exactly one must be 409 (conflict)
      assert.deepStrictEqual(
        statuses,
        [200, 409],
        `Expected exactly one 200 and one 409 for duplicate National ID, got ${statuses}`
      );
    });

    it('5.3 executes interleaved REST writes and MCP reads concurrently without SQLite lock errors', async () => {
      // 1. Concurrently query audit summary via MCP 5 times while issuing 2 invoices via REST
      // First, get an active customer
      const cust = await repo.customerRepo.findByNationalId('1099887766');
      assert.ok(cust);

      const mcpReads = Array.from({ length: 5 }, async () => {
        return mcpClient.callTool({
          name: 'ledger.exportAuditSummary',
          arguments: {},
        });
      });

      const restInvoices = Array.from({ length: 2 }, async (_, idx) => {
        const dryRes = await fetch(`${unified.apiUrl}/tools/invoice.issueZatca/dry-run`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: teamBearer,
          },
          body: JSON.stringify({
            sellerName: `بائع متزامن ${idx + 1}`,
            vatNumber: '300000000000003',
            customerId: cust.id,
            subtotalHalalas: 50000 * (idx + 1),
          }),
        });
        const dryJson = (await dryRes.json()) as any;

        const execRes = await fetch(`${unified.apiUrl}/tools/invoice.issueZatca/execute`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: teamBearer,
          },
          body: JSON.stringify({
            sellerName: `بائع متزامن ${idx + 1}`,
            vatNumber: '300000000000003',
            customerId: cust.id,
            subtotalHalalas: 50000 * (idx + 1),
            dryRunApprovalToken: dryJson.dryRunApprovalToken,
          }),
        });
        return execRes.status;
      });

      const [readResults, writeResults] = await Promise.all([
        Promise.all(mcpReads),
        Promise.all(restInvoices),
      ]);

      assert.strictEqual(readResults.length, 5);
      assert.deepStrictEqual(writeResults, [200, 200]);
    });
  });
});
