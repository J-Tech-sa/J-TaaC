/**
 * Privacy masking helpers for Saudi PDPL Article 29 dry-run summaries.
 * Ensures zero raw PII appears in human-readable preview summaries before vault scrubbing.
 */

/**
 * Masks a personal or customer display name by keeping only the first character of each word.
 */
export function maskDisplayName(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) {
    return '***';
  }
  return trimmed
    .split(/\s+/)
    .map((part) => (part.length > 0 ? `${part[0]}***` : '***'))
    .join(' ');
}

/**
 * Masks a 10-digit Saudi National ID or Iqama (e.g. "1******890").
 */
export function maskNationalId(nationalId: string): string {
  const trimmed = nationalId.trim();
  if (trimmed.length === 10) {
    return `${trimmed[0]}******${trimmed.slice(-3)}`;
  }
  if (trimmed.length > 4) {
    return `${trimmed[0]}${'*'.repeat(trimmed.length - 4)}${trimmed.slice(-3)}`;
  }
  return '**********';
}
