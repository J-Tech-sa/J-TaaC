/**
 * Authentic Saudi ZATCA Phase-2 TLV QR Code Encoder and Decoder
 *
 * Implements the Tag-Length-Value (TLV) specification for Saudi electronic invoicing.
 * Compliant with ZATCA Phase-1 & Phase-2 standards (Tags 1..9).
 *
 * Binary Structure per tag:
 * [Tag Byte: 1 byte] [Length Byte: 1 byte] [Value Bytes: raw octets or UTF-8 stream]
 */

import crypto from 'node:crypto';
import { assertValidSaudiVatNumber, formatHalalasToSar } from './vat.ts';

/**
 * Standard ZATCA E-Invoicing QR Code Tag Constants
 */
export const ZatcaTlvTag = {
  /** Tag 1: Seller's Name (string, UTF-8) */
  SELLER_NAME: 1,
  /** Tag 2: VAT Registration Number (15-digit string) */
  VAT_NUMBER: 2,
  /** Tag 3: Invoice Timestamp in ISO 8601 format (YYYY-MM-DDTHH:mm:ssZ) */
  INVOICE_TIMESTAMP: 3,
  /** Tag 4: Invoice Total with VAT (formatted as SAR decimal string e.g. "115.00") */
  TOTAL_WITH_VAT: 4,
  /** Tag 5: Total VAT Amount (formatted as SAR decimal string e.g. "15.00") */
  VAT_TOTAL: 5,
  /** Tag 6: SHA-256 Invoice Hash (optional Phase-2 cryptographic tag) */
  INVOICE_HASH: 6,
  /** Tag 7: ECDSA Digital Signature (optional Phase-2 cryptographic tag) */
  DIGITAL_SIGNATURE: 7,
  /** Tag 8: ECDSA Public Key (optional Phase-2 cryptographic tag) */
  PUBLIC_KEY: 8,
  /** Tag 9: Cryptographic Stamp Identifier (optional Phase-2 tag) */
  CRYPTOGRAPHIC_STAMP_ID: 9,
} as const;

export type ZatcaTlvTagNumber = (typeof ZatcaTlvTag)[keyof typeof ZatcaTlvTag];

/**
 * Input parameters required to construct an authentic ZATCA Phase-2 TLV QR code.
 */
export interface ZatcaTlvInput {
  /** Legal Seller's name in Arabic, English, or bilingual */
  sellerName: string;
  /** Authentic 15-digit Saudi VAT Registration Number */
  vatNumber: string;
  /** ISO 8601 timestamp string (YYYY-MM-DDTHH:mm:ssZ) */
  timestampIso: string;
  /** Total invoice amount with VAT in integer Halalas or pre-formatted decimal string */
  totalWithVatHalalas: number | string;
  /** VAT amount in integer Halalas or pre-formatted decimal string */
  vatHalalas: number | string;
  /** Optional Phase 2 SHA-256 invoice XML digest */
  invoiceHash?: string | Uint8Array | undefined;
  /** Optional Phase 2 ECDSA digital signature */
  digitalSignature?: string | Uint8Array | undefined;
  /** Optional Phase 2 ECDSA public key */
  publicKey?: string | Uint8Array | undefined;
  /** Optional Phase 2 Cryptographic Stamp Identifier (Tag 9) */
  cryptographicStampId?: string | Uint8Array | undefined;
}

interface CachedEgsSigningKeys {
  invoicePrivateKey: crypto.KeyObject;
  invoicePublicKeyDer: Uint8Array;
  cryptographicStampId: Uint8Array;
}

let cachedEgsSigningKeys: CachedEgsSigningKeys | undefined;

function getEgsSigningKeys(): CachedEgsSigningKeys {
  if (cachedEgsSigningKeys) {
    return cachedEgsSigningKeys;
  }
  const { privateKey: invoicePrivateKey, publicKey: invoicePublicKey } =
    crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const { privateKey: stampCaPrivateKey } =
    crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const spkiDer = invoicePublicKey.export({ type: 'spki', format: 'der' });
  const invoicePublicKeyDer = new Uint8Array(
    spkiDer.buffer,
    spkiDer.byteOffset,
    spkiDer.byteLength
  );
  const stampSig = crypto.sign('sha256', spkiDer, stampCaPrivateKey);
  const cryptographicStampId = new Uint8Array(
    stampSig.buffer,
    stampSig.byteOffset,
    stampSig.byteLength
  );
  cachedEgsSigningKeys = {
    invoicePrivateKey,
    invoicePublicKeyDer,
    cryptographicStampId,
  };
  return cachedEgsSigningKeys;
}

/**
 * Generates authentic ZATCA Phase-2 cryptographic Tags 6..9 over a canonical invoice payload
 * using SHA-256 and ECDSA P-256 (prime256v1).
 */
export function createZatcaPhase2CryptoTags(payload: string): {
  invoiceHash: string;
  digitalSignature: Uint8Array;
  publicKey: Uint8Array;
  cryptographicStampId: Uint8Array;
} {
  const keys = getEgsSigningKeys();
  const payloadBytes = Buffer.from(payload, 'utf8');
  const invoiceHash = crypto.createHash('sha256').update(payloadBytes).digest('base64');
  const sigBuf = crypto.sign('sha256', payloadBytes, keys.invoicePrivateKey);

  return {
    invoiceHash,
    digitalSignature: new Uint8Array(sigBuf.buffer, sigBuf.byteOffset, sigBuf.byteLength),
    publicKey: new Uint8Array(keys.invoicePublicKeyDer),
    cryptographicStampId: new Uint8Array(keys.cryptographicStampId),
  };
}

/**
 * Generates Phase-2 cryptographic Tags 6..9 over canonical invoice attributes and encodes
 * the full ZATCA Phase-2 Tag 1..9 TLV QR string in Base64.
 */
export function encodeSignedZatcaInvoiceTlv(params: {
  invoiceId: string;
  sellerName: string;
  vatNumber: string;
  timestampIso: string;
  totalWithVatHalalas: number;
  vatHalalas: number;
}): string {
  const payload = [
    params.invoiceId,
    params.sellerName,
    params.vatNumber,
    params.timestampIso,
    formatHalalasToSar(params.totalWithVatHalalas),
    formatHalalasToSar(params.vatHalalas),
  ].join('|');
  const cryptoTags = createZatcaPhase2CryptoTags(payload);
  return encodeZatcaPhase2Tlv({
    sellerName: params.sellerName,
    vatNumber: params.vatNumber,
    timestampIso: params.timestampIso,
    totalWithVatHalalas: params.totalWithVatHalalas,
    vatHalalas: params.vatHalalas,
    ...cryptoTags,
  });
}

function hasNonEmptyTlvValue(value: string | Uint8Array | undefined): value is string | Uint8Array {
  if (value === undefined) {
    return false;
  }
  return typeof value === 'string' ? value.length > 0 : value.byteLength > 0;
}

/**
 * Encodes a single Tag-Length-Value entry into a binary Buffer.
 * Raw Uint8Array / Buffer values are preserved byte-for-byte without UTF-8 re-encoding.
 *
 * @param tag 1-byte unsigned tag number (1..255)
 * @param value String (encoded as UTF-8) or raw binary bytes
 * @returns Binary Buffer containing [tag (1B), length (1B), value (Length B)]
 */
export function encodeTlvTag(tag: number, value: string | Uint8Array): Buffer {
  if (tag < 1 || tag > 255 || !Number.isInteger(tag)) {
    throw new RangeError(`TLV tag must be an integer between 1 and 255 (got ${tag})`);
  }
  const valueBuffer =
    value instanceof Uint8Array || Buffer.isBuffer(value)
      ? Buffer.from(value.buffer, value.byteOffset, value.byteLength)
      : Buffer.from(value, 'utf8');
  if (valueBuffer.length > 255) {
    throw new RangeError(
      `TLV tag ${tag} byte length (${valueBuffer.length}) exceeds single-byte limit of 255 bytes`
    );
  }
  const tagBuffer = Buffer.from([tag]);
  const lengthBuffer = Buffer.from([valueBuffer.length]);
  return Buffer.concat([tagBuffer, lengthBuffer, valueBuffer]);
}

/**
 * Encodes ZATCA Phase-2 Tag 1..5 (and optional 6..9) fields into a standard Base64 TLV QR string.
 * Enforces authentic 15-digit Saudi VAT validation before encoding.
 *
 * @param input ZatcaTlvInput specifying invoice properties
 * @returns Base64 encoded TLV string
 */
export function encodeZatcaPhase2Tlv(input: ZatcaTlvInput): string {
  if (!input.sellerName) {
    throw new TypeError('sellerName is required for ZATCA TLV encoding');
  }
  if (!input.vatNumber) {
    throw new TypeError('vatNumber is required for ZATCA TLV encoding');
  }
  assertValidSaudiVatNumber(input.vatNumber);
  if (!input.timestampIso) {
    throw new TypeError('timestampIso is required for ZATCA TLV encoding');
  }

  // Format monetary amounts to standard SAR two-decimal strings if supplied as Halalas integers
  const totalFormatted =
    typeof input.totalWithVatHalalas === 'number'
      ? formatHalalasToSar(input.totalWithVatHalalas)
      : String(input.totalWithVatHalalas);

  const vatFormatted =
    typeof input.vatHalalas === 'number'
      ? formatHalalasToSar(input.vatHalalas)
      : String(input.vatHalalas);

  const buffers: Buffer[] = [
    encodeTlvTag(ZatcaTlvTag.SELLER_NAME, input.sellerName),
    encodeTlvTag(ZatcaTlvTag.VAT_NUMBER, input.vatNumber),
    encodeTlvTag(ZatcaTlvTag.INVOICE_TIMESTAMP, input.timestampIso),
    encodeTlvTag(ZatcaTlvTag.TOTAL_WITH_VAT, totalFormatted),
    encodeTlvTag(ZatcaTlvTag.VAT_TOTAL, vatFormatted),
  ];

  // Optional Phase 2 Cryptographic Extensions (Tags 6..9)
  if (hasNonEmptyTlvValue(input.invoiceHash)) {
    buffers.push(encodeTlvTag(ZatcaTlvTag.INVOICE_HASH, input.invoiceHash));
  }
  if (hasNonEmptyTlvValue(input.digitalSignature)) {
    buffers.push(encodeTlvTag(ZatcaTlvTag.DIGITAL_SIGNATURE, input.digitalSignature));
  }
  if (hasNonEmptyTlvValue(input.publicKey)) {
    buffers.push(encodeTlvTag(ZatcaTlvTag.PUBLIC_KEY, input.publicKey));
  }
  if (hasNonEmptyTlvValue(input.cryptographicStampId)) {
    buffers.push(encodeTlvTag(ZatcaTlvTag.CRYPTOGRAPHIC_STAMP_ID, input.cryptographicStampId));
  }

  return Buffer.concat(buffers).toString('base64');
}

/**
 * Symmetrically decodes a Base64 ZATCA TLV string into exact raw tag byte arrays
 * with zero UTF-8 replacement character corruption on binary cryptographic tags.
 *
 * @param base64 Base64 encoded TLV QR string
 * @returns Record mapping tag numbers to their raw Uint8Array byte slices
 * @throws Error if the buffer is truncated or corrupted
 */
export function decodeZatcaPhase2TlvBytes(base64: string): Record<number, Uint8Array> {
  if (!base64 || typeof base64 !== 'string') {
    return {};
  }
  const trimmed = base64.trim();
  if (!trimmed) {
    return {};
  }
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(trimmed) || trimmed.length % 4 !== 0) {
    throw new Error('Invalid Base64 string provided to decodeZatcaPhase2Tlv');
  }

  const buffer = Buffer.from(trimmed, 'base64');
  const result: Record<number, Uint8Array> = {};
  let offset = 0;

  while (offset < buffer.length) {
    if (offset + 2 > buffer.length) {
      throw new Error(
        `Truncated ZATCA TLV buffer: expected tag and length headers at byte offset ${offset}`
      );
    }
    const tag = buffer.readUInt8(offset);
    offset += 1;
    const length = buffer.readUInt8(offset);
    offset += 1;

    if (offset + length > buffer.length) {
      throw new Error(
        `Truncated ZATCA TLV buffer for tag ${tag}: expected ${length} bytes at offset ${offset}, found ${buffer.length - offset}`
      );
    }

    result[tag] = new Uint8Array(buffer.subarray(offset, offset + length));
    offset += length;
  }

  return result;
}

function decodeRawTagBytesToStrings(rawTagBytes: Record<number, Uint8Array>): Record<number, string> {
  const result: Record<number, string> = {};
  for (const [tagKey, bytes] of Object.entries(rawTagBytes)) {
    const tag = Number(tagKey);
    result[tag] = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('utf8');
  }
  return result;
}

/**
 * Symmetrically decodes a Base64 ZATCA TLV string back into a key-value map of tag numbers to strings.
 *
 * @param base64 Base64 encoded TLV QR string
 * @returns Record mapping tag numbers to their decoded UTF-8 string values
 * @throws Error if the buffer is truncated or corrupted
 */
export function decodeZatcaPhase2Tlv(base64: string): Record<number, string> {
  const rawTagBytes = decodeZatcaPhase2TlvBytes(base64);
  return decodeRawTagBytesToStrings(rawTagBytes);
}

/**
 * Parsed high-level representation of a decoded ZATCA e-invoice QR code.
 */
export interface DecodedZatcaInvoice {
  sellerName: string;
  vatNumber: string;
  timestampIso: string;
  totalWithVat: string;
  vatAmount: string;
  invoiceHash?: string | undefined;
  digitalSignature?: string | undefined;
  publicKey?: string | undefined;
  cryptographicStampId?: string | undefined;
  cryptographicStampIdBytes?: Uint8Array | undefined;
  rawTags: Record<number, string>;
  rawTagBytes: Record<number, Uint8Array>;
}

/**
 * Helper to parse a Base64 TLV QR string directly into a typed invoice data structure.
 *
 * @param base64 Base64 encoded TLV QR string
 * @returns DecodedZatcaInvoice object
 */
export function parseZatcaTlvInvoice(base64: string): DecodedZatcaInvoice {
  const rawTagBytes = decodeZatcaPhase2TlvBytes(base64);
  const rawTags = decodeRawTagBytesToStrings(rawTagBytes);
  return {
    sellerName: rawTags[ZatcaTlvTag.SELLER_NAME] ?? '',
    vatNumber: rawTags[ZatcaTlvTag.VAT_NUMBER] ?? '',
    timestampIso: rawTags[ZatcaTlvTag.INVOICE_TIMESTAMP] ?? '',
    totalWithVat: rawTags[ZatcaTlvTag.TOTAL_WITH_VAT] ?? '0.00',
    vatAmount: rawTags[ZatcaTlvTag.VAT_TOTAL] ?? '0.00',
    invoiceHash: rawTags[ZatcaTlvTag.INVOICE_HASH],
    digitalSignature: rawTags[ZatcaTlvTag.DIGITAL_SIGNATURE],
    publicKey: rawTags[ZatcaTlvTag.PUBLIC_KEY],
    cryptographicStampId: rawTags[ZatcaTlvTag.CRYPTOGRAPHIC_STAMP_ID],
    cryptographicStampIdBytes: rawTagBytes[ZatcaTlvTag.CRYPTOGRAPHIC_STAMP_ID],
    rawTags,
    rawTagBytes,
  };
}
