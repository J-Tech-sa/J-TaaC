// SPDX-License-Identifier: Apache-2.0
/**
 * @j-tech-sa/taac-ui — Saudi PDPL Article 29 Human UI Masking Utility
 *
 * Client-side deterministic privacy masking for human display surfaces:
 * - national_id / saudi_national_id: 1******890 (first digit + 6 asterisks + last 3 digits)
 * - iqama: 2******890 (first digit + 6 asterisks + last 3 digits)
 * - iban / saudi_iban: SA******************1234 (SA + 18 asterisks + last 4 digits)
 * - phone: +966-5****-1234 / 05****-1234
 * - email: i***@domain.com
 * - credit_card: ************1234
 * - name: F*** L***
 *
 * 100% browser-safe. Zero node:* imports.
 */

/**
 * Deterministically masks sensitive PII values for human UI display under Saudi PDPL Article 29.
 */
export function maskPii(value: unknown, category?: string): string {
  if (value === null || value === undefined) {
    return '';
  }
  if (typeof value === 'object' || typeof value === 'symbol') {
    return '********';
  }
  const str = String(value).trim();
  if (!str) {
    return '';
  }

  const cat = (category || 'custom').toLowerCase();

  // 1. National ID & Iqama (10 digits starting with 1 for citizens, 2 for residents)
  if (cat === 'national_id' || cat === 'saudi_national_id' || cat === 'iqama') {
    if (str.length === 10) {
      return `${str[0]}******${str.slice(-3)}`;
    }
    if (str.length > 4) {
      return `${str[0]}${'*'.repeat(str.length - 4)}${str.slice(-3)}`;
    }
    return '*'.repeat(str.length);
  }

  // 2. IBAN (Saudi IBAN: 24 characters starting with SA)
  if (cat === 'iban' || cat === 'saudi_iban') {
    const clean = str.replace(/[\s-]+/g, '').toUpperCase();
    const prefix = clean.slice(0, 2);
    if (clean.length === 24) {
      return `${prefix}${'*'.repeat(18)}${clean.slice(-4)}`;
    }
    if (clean.length > 6) {
      return `${prefix}${'*'.repeat(clean.length - 6)}${clean.slice(-4)}`;
    }
    return `${prefix}${'*'.repeat(Math.max(0, clean.length - 2))}`;
  }

  // 3. Phone Number (Saudi mobile +966-5... / 009665... / 05...)
  if (cat === 'phone' || cat === 'mobile') {
    const clean = str.replace(/[\s\-()]/g, '');
    if (/^(?:\+|00)?9665/i.test(clean)) {
      return `+966-5****-${clean.slice(-4)}`;
    }
    if (/^05/.test(clean) && clean.length >= 7) {
      return `05****-${clean.slice(-4)}`;
    }
    if (clean.length >= 8) {
      return `${clean.slice(0, 3)}****${clean.slice(-4)}`;
    }
    return '****';
  }

  // 4. Email Address
  if (cat === 'email') {
    const at = str.indexOf('@');
    if (at > 0) {
      const local = str.slice(0, at);
      const domain = str.slice(at + 1);
      return `${local[0]}***@${domain}`;
    }
    return str.length > 1 ? `${str[0]}***` : '***';
  }

  // 5. Credit Card
  if (cat === 'credit_card' || cat === 'card_number') {
    if (/^\*{4,}\d{4}$/.test(str)) {
      return str;
    }
    const digits = str.replace(/\D/g, '');
    if (digits.length >= 8) {
      return `${'*'.repeat(digits.length - 4)}${digits.slice(-4)}`;
    }
    return '****';
  }

  // 6. Full Name
  if (cat === 'name') {
    const parts = str.split(/\s+/);
    if (parts.length > 1) {
      return parts.map((p) => (p.length > 0 ? `${p[0]}***` : '***')).join(' ');
    }
    return str.length > 0 ? `${str[0]}***` : '***';
  }

  // 7. Address
  if (cat === 'address') {
    if (str === '***' || (str.length === 6 && str.endsWith('***'))) {
      return str;
    }
    return str.length > 6 ? `${str.slice(0, 3)}***` : '***';
  }

  // Fallback for secret or custom
  return '********';
}

/** Masks a 10-digit Saudi National ID (`1******890`) for human display. */
export const maskSaudiNationalId = (id: string): string => maskPii(id, 'national_id');

/** Masks a 24-character Saudi IBAN (`SA******************1234`) for human display. */
export const maskSaudiIban = (iban: string): string => maskPii(iban, 'saudi_iban');

/** Masks a Saudi mobile or telephone number (`+966-5****-1234` / `05****-1234`) for human display. */
export const maskPhone = (phone: string): string => maskPii(phone, 'phone');

/** Masks an email address (`i***@domain.com`) for human display. */
export const maskEmail = (email: string): string => maskPii(email, 'email');

/** Masks a payment card number (`************1234`) for human display. */
export const maskCreditCard = (cc: string): string => maskPii(cc, 'credit_card');
