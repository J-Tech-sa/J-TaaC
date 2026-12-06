import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  encodeZatcaPhase2Tlv,
  decodeZatcaPhase2Tlv,
  decodeZatcaPhase2TlvBytes,
  parseZatcaTlvInvoice,
  createZatcaPhase2CryptoTags,
  encodeTlvTag,
  ZatcaTlvTag,
} from '../src/zatca/tlv.ts';
import {
  isValidSaudiVatNumber,
  assertValidSaudiVatNumber,
  computeVatHalalas,
  computeTotalWithVatHalalas,
  formatHalalasToSar,
  parseSarToHalalas,
  SAUDI_VAT_RATE,
  SAUDI_VAT_REGEX,
} from '../src/zatca/vat.ts';
import { createMockPorts } from '../src/ports/mock.ts';
import { SqliteSliceRepository } from '../src/ports/sqlite.ts';
import { customerRegisterTool } from '../src/tools/customer-register.ts';
import { invoiceIssueTool } from '../src/tools/invoice-issue.ts';
import { invoiceDiscountTool } from '../src/tools/invoice-discount.ts';
import type { SlicePorts } from '../src/ports/interfaces.ts';
import type { ToolContext } from '@j-tech-sa/taac';

function makeToolCtx(ports: SlicePorts): ToolContext<SlicePorts> {
  return {
    tenantId: 'tenant-sa-01',
    callerId: 'test-operator',
    callerRole: 'team',
    idempotencyKey: `idem-${crypto.randomUUID()}`,
    ports,
    computeStateHash: (input?: unknown) =>
      ports.computeStateHash ? ports.computeStateHash(input) : Promise.resolve('static'),
    nowIso: () => '2026-11-21T12:00:00.000Z',
    nowMs: () => 1795262400000,
  };
}

test('ZATCA Engine: Tag 1..5 TLV Encoding and Round-Trip Decoding', () => {
  const invoice = {
    sellerName: 'J-Tech Sovereign Systems',
    vatNumber: '300000000000003',
    timestampIso: '2026-11-08T12:00:00Z',
    totalWithVatHalalas: 11500, // 115.00 SAR
    vatHalalas: 1500,           // 15.00 SAR
  };

  const base64 = encodeZatcaPhase2Tlv(invoice);
  assert.ok(typeof base64 === 'string');
  assert.ok(base64.length > 20, 'Base64 string must be non-trivial');

  const decoded = decodeZatcaPhase2Tlv(base64);
  assert.equal(decoded[ZatcaTlvTag.SELLER_NAME], invoice.sellerName);
  assert.equal(decoded[ZatcaTlvTag.VAT_NUMBER], invoice.vatNumber);
  assert.equal(decoded[ZatcaTlvTag.INVOICE_TIMESTAMP], invoice.timestampIso);
  assert.equal(decoded[ZatcaTlvTag.TOTAL_WITH_VAT], '115.00');
  assert.equal(decoded[ZatcaTlvTag.VAT_TOTAL], '15.00');

  const parsed = parseZatcaTlvInvoice(base64);
  assert.equal(parsed.sellerName, invoice.sellerName);
  assert.equal(parsed.vatNumber, invoice.vatNumber);
  assert.equal(parsed.totalWithVat, '115.00');
  assert.equal(parsed.vatAmount, '15.00');
});

test('ZATCA Engine: Multibyte UTF-8 Arabic Character Handling', () => {
  const arabicSeller = 'شركة أنظمة J-Tech السيادية المحدودة';
  const invoice = {
    sellerName: arabicSeller,
    vatNumber: '310123456700003',
    timestampIso: '2026-11-08T15:30:45Z',
    totalWithVatHalalas: 23000, // 230.00 SAR
    vatHalalas: 3000,           // 30.00 SAR
  };

  // Verify byte length divergence: characters !== UTF-8 bytes
  const utf16Length = arabicSeller.length;
  const utf8ByteLength = Buffer.from(arabicSeller, 'utf8').length;
  assert.ok(utf8ByteLength > utf16Length, 'Arabic UTF-8 byte length must exceed string character count');

  const base64 = encodeZatcaPhase2Tlv(invoice);
  const decoded = decodeZatcaPhase2Tlv(base64);

  assert.equal(
    decoded[ZatcaTlvTag.SELLER_NAME],
    arabicSeller,
    'Arabic seller name must survive round-trip without character boundary corruption'
  );
  assert.equal(decoded[ZatcaTlvTag.VAT_NUMBER], invoice.vatNumber);
  assert.equal(decoded[ZatcaTlvTag.TOTAL_WITH_VAT], '230.00');
  assert.equal(decoded[ZatcaTlvTag.VAT_TOTAL], '30.00');
});

test('ZATCA Engine: Phase-2 Optional Cryptographic Tags 6..8 (String Compatibility)', () => {
  const invoiceWithCrypto = {
    sellerName: 'J-Tech Systems',
    vatNumber: '300000000000003',
    timestampIso: '2026-11-08T12:00:00Z',
    totalWithVatHalalas: 11500,
    vatHalalas: 1500,
    invoiceHash: 'NWZkYjNhOTI2ODQwMmQ5...',
    digitalSignature: 'MEUCIQDxv17yZ3L...',
    publicKey: 'MFkwEwYHKoZIzj0CAQY...',
  };

  const base64 = encodeZatcaPhase2Tlv(invoiceWithCrypto);
  const decoded = decodeZatcaPhase2Tlv(base64);

  assert.equal(decoded[ZatcaTlvTag.INVOICE_HASH], invoiceWithCrypto.invoiceHash);
  assert.equal(decoded[ZatcaTlvTag.DIGITAL_SIGNATURE], invoiceWithCrypto.digitalSignature);
  assert.equal(decoded[ZatcaTlvTag.PUBLIC_KEY], invoiceWithCrypto.publicKey);
});

test('ZATCA Engine: Phase-2 Tags 1..9 Raw Binary Uint8Array Round-Trip & Real ECDSA P-256 Verification', () => {
  const payload = 'inv-phase2-001|J-Tech Systems|300000000000003|2026-11-21T12:00:00Z|115.00|15.00';
  const cryptoTags = createZatcaPhase2CryptoTags(payload);

  assert.equal(Buffer.byteLength(cryptoTags.invoiceHash, 'utf8'), 44);
  assert.equal(cryptoTags.publicKey.byteLength, 91);
  assert.ok(cryptoTags.digitalSignature.byteLength >= 68 && cryptoTags.digitalSignature.byteLength <= 75);
  assert.ok(cryptoTags.cryptographicStampId.byteLength >= 68 && cryptoTags.cryptographicStampId.byteLength <= 75);

  // Verify real ECDSA P-256 signature against SPKI DER publicKey
  const pubKeyObj = crypto.createPublicKey({
    key: Buffer.from(cryptoTags.publicKey),
    format: 'der',
    type: 'spki',
  });
  assert.equal(
    crypto.verify(
      'sha256',
      Buffer.from(payload, 'utf8'),
      pubKeyObj,
      Buffer.from(cryptoTags.digitalSignature)
    ),
    true
  );

  // Also test explicit non-UTF-8 binary octets (0x80..0xff) to verify zero U+FFFD corruption
  const rawHashBytes = new Uint8Array([0xff, 0xfe, 0x80, 0x91, 0x00, 0xab, 0xcd, 0xef]);
  const rawSigBytes = new Uint8Array([0x30, 0x45, 0x02, 0x21, 0x00, 0xf1, 0xc3, 0x9b]);
  const rawKeyBytes = new Uint8Array([0x30, 0x59, 0x81, 0xff, 0xee, 0xdd, 0x10]);
  const rawStampBytes = new Uint8Array([0xde, 0xad, 0xbe, 0xef, 0x80, 0x99, 0x01]);

  const binaryTlvBase64 = encodeZatcaPhase2Tlv({
    sellerName: 'شركة التقنية السعودية',
    vatNumber: '300000000000003',
    timestampIso: '2026-11-21T12:00:00Z',
    totalWithVatHalalas: 11500,
    vatHalalas: 1500,
    invoiceHash: rawHashBytes,
    digitalSignature: rawSigBytes,
    publicKey: rawKeyBytes,
    cryptographicStampId: rawStampBytes,
  });

  const decodedBytes = decodeZatcaPhase2TlvBytes(binaryTlvBase64);
  assert.deepStrictEqual(decodedBytes[ZatcaTlvTag.INVOICE_HASH], rawHashBytes);
  assert.deepStrictEqual(decodedBytes[ZatcaTlvTag.DIGITAL_SIGNATURE], rawSigBytes);
  assert.deepStrictEqual(decodedBytes[ZatcaTlvTag.PUBLIC_KEY], rawKeyBytes);
  assert.deepStrictEqual(decodedBytes[ZatcaTlvTag.CRYPTOGRAPHIC_STAMP_ID], rawStampBytes);

  // Full Tags 1..9 parseZatcaTlvInvoice round-trip with real ECDSA crypto tags
  const fullBase64 = encodeZatcaPhase2Tlv({
    sellerName: 'J-Tech Phase 2',
    vatNumber: '310123456700003',
    timestampIso: '2026-11-21T12:00:00Z',
    totalWithVatHalalas: 11500,
    vatHalalas: 1500,
    ...cryptoTags,
  });
  const parsed = parseZatcaTlvInvoice(fullBase64);
  assert.equal(parsed.invoiceHash, cryptoTags.invoiceHash);
  assert.deepStrictEqual(
    parsed.rawTagBytes[ZatcaTlvTag.INVOICE_HASH],
    new TextEncoder().encode(cryptoTags.invoiceHash)
  );
  assert.deepStrictEqual(parsed.rawTagBytes[ZatcaTlvTag.DIGITAL_SIGNATURE], cryptoTags.digitalSignature);
  assert.deepStrictEqual(parsed.rawTagBytes[ZatcaTlvTag.PUBLIC_KEY], cryptoTags.publicKey);
  assert.deepStrictEqual(parsed.rawTagBytes[ZatcaTlvTag.CRYPTOGRAPHIC_STAMP_ID], cryptoTags.cryptographicStampId);
  assert.deepStrictEqual(parsed.cryptographicStampIdBytes, cryptoTags.cryptographicStampId);
});

test('ZATCA Engine: encodeZatcaPhase2Tlv Enforces 15-Digit Saudi VAT Validation', () => {
  const invalidVats = [
    '100000000000003',
    '300000000000004',
    '30000000000003',
    '3000000000000003',
    '3000000000000A3',
    '12345',
  ];

  for (const badVat of invalidVats) {
    assert.throws(
      () =>
        encodeZatcaPhase2Tlv({
          sellerName: 'J-Tech',
          vatNumber: badVat,
          timestampIso: '2026-11-21T12:00:00Z',
          totalWithVatHalalas: 11500,
          vatHalalas: 1500,
        }),
      RangeError,
      `Expected RangeError for invalid VAT '${badVat}'`
    );
  }
});

test('ZATCA Engine: Malformed & Truncated TLV Error Detection', () => {
  // Empty or non-string yields empty record
  assert.deepEqual(decodeZatcaPhase2Tlv(''), {});
  assert.deepEqual(decodeZatcaPhase2TlvBytes(''), {});

  // 1-byte buffer: truncated headers
  const truncated1Byte = Buffer.from([0x01]).toString('base64');
  assert.throws(() => decodeZatcaPhase2Tlv(truncated1Byte), /Truncated ZATCA TLV buffer/);

  // Header claims 10 bytes value, but only 2 bytes present
  const truncatedValue = Buffer.from([0x01, 0x0a, 0x41, 0x42]).toString('base64');
  assert.throws(() => decodeZatcaPhase2Tlv(truncatedValue), /Truncated ZATCA TLV buffer for tag 1/);

  // Single tag length overflow (> 255 bytes)
  const hugeString = 'X'.repeat(300);
  assert.throws(() => encodeTlvTag(1, hugeString), /exceeds single-byte limit of 255 bytes/);

  const hugeBytes = new Uint8Array(256);
  assert.throws(() => encodeTlvTag(7, hugeBytes), /exceeds single-byte limit of 255 bytes/);
});

test('VAT Engine: 15-Digit Saudi VAT Number Validation Matrix', () => {
  // Valid Saudi VAT Numbers: starts with 3, ends with 3, exactly 15 digits
  assert.equal(isValidSaudiVatNumber('300000000000003'), true);
  assert.equal(isValidSaudiVatNumber('310123456700003'), true);
  assert.equal(isValidSaudiVatNumber('399999999999993'), true);
  assert.doesNotThrow(() => assertValidSaudiVatNumber('300000000000003'));

  // Invalid: Starts with non-3
  assert.equal(isValidSaudiVatNumber('100000000000003'), false);
  assert.equal(isValidSaudiVatNumber('200000000000003'), false);
  assert.equal(isValidSaudiVatNumber('400000000000003'), false);

  // Invalid: Ends with non-3
  assert.equal(isValidSaudiVatNumber('300000000000001'), false);
  assert.equal(isValidSaudiVatNumber('300000000000002'), false);
  assert.equal(isValidSaudiVatNumber('300000000000000'), false);

  // Invalid: Wrong lengths
  assert.equal(isValidSaudiVatNumber('30000000000003'), false, '14 digits rejected');
  assert.equal(isValidSaudiVatNumber('3000000000000003'), false, '16 digits rejected');
  assert.equal(isValidSaudiVatNumber('33'), false);

  // Invalid: Non-numeric characters & whitespace
  assert.equal(isValidSaudiVatNumber('30000000000000A'), false);
  assert.equal(isValidSaudiVatNumber(' 300000000000003 '), false);
  assert.equal(isValidSaudiVatNumber('300-00000000003'), false);

  // Invalid: Non-string / null / empty
  assert.equal(isValidSaudiVatNumber(''), false);
  assert.equal(isValidSaudiVatNumber(null), false);
  assert.equal(isValidSaudiVatNumber(undefined), false);
  assert.equal(isValidSaudiVatNumber(300000000000003), false);

  assert.throws(() => assertValidSaudiVatNumber('12345'), /Invalid Saudi VAT Registration Number/);
});

test('VAT Engine: Integer Halalas Currency Mathematics, Exact Decimal Parsing & Rounding', () => {
  // Constant verification
  assert.equal(SAUDI_VAT_RATE, 0.15);
  assert.equal(SAUDI_VAT_REGEX.test('300000000000003'), true);

  // Zero case
  assert.equal(computeVatHalalas(0), 0);
  assert.equal(computeTotalWithVatHalalas(0), 0);
  assert.equal(formatHalalasToSar(0), '0.00');

  // Standard benchmark: 100.00 SAR (10000 Halalas)
  assert.equal(computeVatHalalas(10000), 1500); // 15.00 SAR
  assert.equal(computeTotalWithVatHalalas(10000), 11500); // 115.00 SAR
  assert.equal(formatHalalasToSar(10000), '100.00');
  assert.equal(formatHalalasToSar(11500), '115.00');
  assert.equal(formatHalalasToSar(1500), '15.00');

  // Odd Halalas rounding boundary tests
  assert.equal(computeVatHalalas(1), 0);
  assert.equal(computeTotalWithVatHalalas(1), 1);
  assert.equal(computeVatHalalas(3), 0);
  assert.equal(computeVatHalalas(4), 1);
  assert.equal(computeTotalWithVatHalalas(4), 5);
  assert.equal(computeVatHalalas(7), 1);
  assert.equal(computeTotalWithVatHalalas(7), 8);
  assert.equal(computeVatHalalas(10), 2);
  assert.equal(computeTotalWithVatHalalas(10), 12);

  // Small fractional SAR formatting
  assert.equal(formatHalalasToSar(5), '0.05');
  assert.equal(formatHalalasToSar(50), '0.50');
  assert.equal(formatHalalasToSar(99), '0.99');
  assert.equal(formatHalalasToSar(123456), '1234.56');

  // Exact decimal parsing for numbers (zero IEEE-754 sar * 100 precision loss)
  assert.equal(parseSarToHalalas('115.00'), 11500);
  assert.equal(parseSarToHalalas(115), 11500);
  assert.equal(parseSarToHalalas('0.05'), 5);
  assert.equal(parseSarToHalalas(1.005), 101);
  assert.equal(parseSarToHalalas(35.855), 3586);
  assert.equal(parseSarToHalalas(0), 0);
  assert.equal(parseSarToHalalas(0.005), 1);
  assert.equal(parseSarToHalalas(0.004), 0);
  assert.equal(parseSarToHalalas(1e-2), 1);
  assert.equal(parseSarToHalalas(1.25e3), 125000);
  assert.equal(parseSarToHalalas(1e-7), 0);
  assert.throws(() => parseSarToHalalas('10.999'), RangeError);

  // Negative & invalid input protection
  assert.throws(() => computeVatHalalas(-100), /subtotalHalalas must be a non-negative finite number/);
  assert.throws(() => parseSarToHalalas(-10), /SAR amount must be a non-negative number/);
  assert.throws(() => parseSarToHalalas(Number.POSITIVE_INFINITY), RangeError);
  assert.throws(() => parseSarToHalalas(1e21), RangeError);
});

test('PDPL & BlobUploadPort: Masked dryRun.summary and Tag 1..9 Blob Storage across Mock and SQLite Ports', async () => {
  const mockPorts = createMockPorts();
  const sqlitePorts = new SqliteSliceRepository(':memory:');

  try {
    for (const ports of [mockPorts, sqlitePorts]) {
      const ctx = makeToolCtx(ports);
      const customerInput = {
        id: 'cust-tlv-blob-01',
        name: 'Merchant Alpha',
        nationalId: '1098765890',
        iban: 'SA4420000001234567891234',
        phone: '+966501234567',
        email: 'merchant.alpha@example.sa',
      };

      const regDry = await customerRegisterTool.dryRun!(customerInput, ctx);
      assert.equal(regDry.summary?.includes('Merchant'), false, 'Raw customer name must not leak into dryRun.summary');
      assert.equal(regDry.summary?.includes('Alpha'), false, 'Raw surname must not leak into dryRun.summary');
      assert.equal(regDry.summary?.includes('1098765890'), false, 'Raw nationalId must not leak into dryRun.summary');
      assert.ok(regDry.summary?.includes('1******890'), 'Masked nationalId must appear in dryRun.summary');
      assert.ok(regDry.summary?.includes('M*** A***'), 'Masked name must appear in dryRun.summary');

      await customerRegisterTool.execute(customerInput, ctx);

      const invInput = {
        invoiceId: 'inv-tlv-blob-01',
        sellerName: 'J-Tech Sovereign LLC',
        vatNumber: '300000000000003',
        customerId: customerInput.id,
        subtotalHalalas: 10000,
      };

      const invDry = await invoiceIssueTool.dryRun!(invInput, ctx);
      assert.equal(invDry.summary?.includes('Merchant'), false, 'Raw customer name must not leak into invoice dryRun.summary');
      assert.equal(invDry.summary?.includes('Alpha'), false, 'Raw surname must not leak into invoice dryRun.summary');
      assert.ok(invDry.summary?.includes('M*** A***'), 'Masked customer name must appear in invoice dryRun.summary');

      const invExec = await invoiceIssueTool.execute(invInput, ctx);
      const savedInv = await ports.invoiceRepo.findById(invInput.invoiceId);
      assert.ok(savedInv);

      const expectedHash = crypto.createHash('sha256').update(savedInv.zatcaTlvBase64).digest('hex');
      assert.equal(invExec.data.zatcaTlvBlob, `blob:sha256:${expectedHash}`);

      const storedBytes = ports.blobStore.getBytes(invExec.data.zatcaTlvBlob);
      assert.ok(storedBytes, 'Issued TLV payload must be retrievable from ports.blobStore');
      assert.equal(new TextDecoder().decode(storedBytes), savedInv.zatcaTlvBase64);

      const decodedTags = decodeZatcaPhase2TlvBytes(savedInv.zatcaTlvBase64);
      for (const tag of [1, 2, 3, 4, 5, 6, 7, 8, 9]) {
        assert.ok(decodedTags[tag] && decodedTags[tag].byteLength > 0, `Missing ZATCA Tag ${tag} in issued invoice`);
      }

      const discExec = await invoiceDiscountTool.execute(
        {
          invoiceId: invInput.invoiceId,
          discountHalalas: 1000,
          reason: 'Loyalty discount',
        },
        ctx
      );
      assert.ok(discExec.data.newZatcaTlvBlob);
      const storedDiscBytes = ports.blobStore.getBytes(discExec.data.newZatcaTlvBlob);
      assert.ok(storedDiscBytes, 'Discounted TLV payload must be retrievable from ports.blobStore');
      assert.equal(new TextDecoder().decode(storedDiscBytes), discExec.data.newZatcaTlvBase64);

      const discountedTags = decodeZatcaPhase2TlvBytes(discExec.data.newZatcaTlvBase64);
      for (const tag of [1, 2, 3, 4, 5, 6, 7, 8, 9]) {
        assert.ok(discountedTags[tag] && discountedTags[tag].byteLength > 0, `Missing ZATCA Tag ${tag} in discounted invoice`);
      }
    }
  } finally {
    sqlitePorts.close();
  }
});
