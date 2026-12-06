/**
 * Saudi ZATCA VAT & Currency Math Engine
 *
 * Implements 15-digit VAT validation and integer Halalas arithmetic to prevent
 * IEEE-754 floating point rounding errors across invoicing workflows.
 *
 * All amounts are computed in integer Halalas (1 SAR = 100 Halalas).
 * Example: 100.00 SAR = 10,000 Halalas.
 */

/** Standard VAT Rate in the Kingdom of Saudi Arabia (15%) */
export const SAUDI_VAT_RATE = 0.15;

/**
 * ZATCA 15-digit Saudi VAT Identification Number (TIN) Regex.
 * - Starts with 3
 * - Contains 13 numeric digits
 * - Ends with 3
 * - Total length: exactly 15 digits
 */
export const SAUDI_VAT_REGEX = /^[3][0-9]{13}[3]$/;

/**
 * Validates whether a given string is an authentic 15-digit Saudi VAT number.
 *
 * @param vatNumber Candidate VAT number string
 * @returns boolean indicating validity
 */
export function isValidSaudiVatNumber(vatNumber: unknown): boolean {
  if (typeof vatNumber !== 'string') {
    return false;
  }
  return SAUDI_VAT_REGEX.test(vatNumber);
}

/**
 * Asserts that a value is a valid 15-digit Saudi VAT number, throwing an error if invalid.
 *
 * @param vatNumber Candidate VAT number
 * @throws RangeError if invalid
 */
export function assertValidSaudiVatNumber(vatNumber: unknown): asserts vatNumber is string {
  if (!isValidSaudiVatNumber(vatNumber)) {
    throw new RangeError(
      `Invalid Saudi VAT Registration Number: must be exactly 15 digits starting and ending with 3 (got "${String(
        vatNumber
      )}")`
    );
  }
}

/**
 * Computes the 15% VAT amount in integer Halalas given a subtotal in Halalas.
 * Uses Math.round to handle odd half-halala rounding deterministically.
 *
 * @param subtotalHalalas Subtotal before tax in integer Halalas (non-negative)
 * @returns VAT amount in integer Halalas
 */
export function computeVatHalalas(subtotalHalalas: number): number {
  if (typeof subtotalHalalas !== 'number' || !Number.isFinite(subtotalHalalas) || subtotalHalalas < 0) {
    throw new RangeError(`subtotalHalalas must be a non-negative finite number (got ${subtotalHalalas})`);
  }
  const integerSubtotal = Math.round(subtotalHalalas);
  if (!Number.isSafeInteger(integerSubtotal)) {
    throw new RangeError(`subtotalHalalas exceeds safe integer bounds (got ${subtotalHalalas})`);
  }
  const vatBig = (BigInt(integerSubtotal) * 15n + 50n) / 100n;
  const vatNum = Number(vatBig);
  if (!Number.isSafeInteger(vatNum)) {
    throw new RangeError(`Computed VAT exceeds safe integer bounds (got ${vatBig.toString()})`);
  }
  return vatNum;
}

/**
 * Computes the total invoice amount including 15% VAT in integer Halalas.
 *
 * @param subtotalHalalas Subtotal before tax in integer Halalas
 * @returns Total amount including VAT in integer Halalas
 */
export function computeTotalWithVatHalalas(subtotalHalalas: number): number {
  const integerSubtotal = Math.round(subtotalHalalas);
  const vat = computeVatHalalas(integerSubtotal);
  const total = integerSubtotal + vat;
  if (!Number.isSafeInteger(total)) {
    throw new RangeError(`Total with VAT exceeds safe integer bounds (got ${total})`);
  }
  return total;
}

/**
 * Formats an amount in integer Halalas into an authentic SAR decimal string with 2 decimal places.
 * Example: 11500 Halalas -> "115.00"
 * Example: 5 Halalas -> "0.05"
 * Example: 0 Halalas -> "0.00"
 *
 * @param halalas Integer amount in Halalas
 * @returns Two-decimal formatted SAR string (e.g. "115.00")
 */
export function formatHalalasToSar(halalas: number): string {
  if (typeof halalas !== 'number' || !Number.isFinite(halalas)) {
    throw new RangeError(`halalas must be a finite number (got ${halalas})`);
  }
  const intHalalas = Math.round(halalas);
  if (!Number.isSafeInteger(intHalalas)) {
    throw new RangeError(`halalas must be a safe integer (got ${halalas})`);
  }
  const sign = intHalalas < 0 ? '-' : '';
  const abs = BigInt(Math.abs(intHalalas));
  const whole = abs / 100n;
  const frac = (abs % 100n).toString().padStart(2, '0');
  return `${sign}${whole.toString()}.${frac}`;
}

/**
 * Parses a SAR decimal string or number into integer Halalas.
 * Example: "115.00" -> 11500
 * Example: 115 -> 11500
 *
 * @param sar Amount in SAR as string or number
 * @returns Integer Halalas
 */
export function parseSarToHalalas(sar: string | number): number {
  if (typeof sar === 'string') {
    const trimmed = sar.trim();
    if (!/^\d+(?:\.\d{1,2})?$/.test(trimmed)) {
      throw new RangeError(
        `SAR amount string must be a valid non-negative decimal with at most 2 decimal places (got "${sar}")`
      );
    }
    const [wholePart, fracPart = ''] = trimmed.split('.');
    const halalasBig = BigInt(wholePart!) * 100n + BigInt(fracPart.padEnd(2, '0'));
    const halalasNum = Number(halalasBig);
    if (!Number.isSafeInteger(halalasNum)) {
      throw new RangeError(`SAR amount exceeds safe integer Halalas bounds (got "${sar}")`);
    }
    return halalasNum;
  }
  if (typeof sar !== 'number' || !Number.isFinite(sar) || sar < 0) {
    throw new RangeError(`SAR amount must be a non-negative number (got ${sar})`);
  }
  if (sar === 0) {
    return 0;
  }

  const decimalMatch = /^(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/i.exec(sar.toString());
  if (!decimalMatch) {
    throw new RangeError(`SAR amount must be a finite non-negative decimal number (got ${sar})`);
  }

  const intPart = decimalMatch[1]!;
  const fracPart = decimalMatch[2] ?? '';
  const exp = decimalMatch[3] ? Number.parseInt(decimalMatch[3], 10) : 0;
  const digits = `${intPart}${fracPart}`;
  const digitsBig = BigInt(digits);
  if (digitsBig === 0n) {
    return 0;
  }

  const shift = exp - fracPart.length + 2;
  let halalasBig: bigint;

  if (shift >= 0) {
    if (shift > 20) {
      throw new RangeError(`SAR amount exceeds safe integer Halalas bounds (got ${sar})`);
    }
    halalasBig = digitsBig * 10n ** BigInt(shift);
  } else {
    const negShift = -shift;
    if (negShift > digits.length + 2) {
      return 0;
    }
    const denom = 10n ** BigInt(negShift);
    const half = denom / 2n;
    halalasBig = (digitsBig + half) / denom;
  }

  if (halalasBig > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new RangeError(`SAR amount exceeds safe integer Halalas bounds (got ${sar})`);
  }
  const result = Number(halalasBig);
  if (!Number.isSafeInteger(result)) {
    throw new RangeError(`SAR amount exceeds safe integer Halalas bounds (got ${sar})`);
  }
  return result;
}
