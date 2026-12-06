// SPDX-License-Identifier: Apache-2.0
/**
 * @j-tech-sa/taac-http — Global Error Mapping
 *
 * Maps TaacError (400, 401, 403, 404, 409, 410, 500),
 * Zod validation errors, and unhandled errors to standard HTTP JSON responses.
 */

import type { Context } from 'hono';
import {
  TaacError,
  TAAC_ERROR_CODES,
  PiiSessionVault,
  scrubErrorForVault,
  scrubFreeTextPii,
  scrubCredentialsFromError,
  scrubCredentialsFromString,
  extractCallerCredentialsFromHeaders,
  isCallerCredentialsPort,
  type CallerCredentialsPort,
} from '@j-tech-sa/taac';

/** Configuration options for {@link createErrorHandler}. */
export interface HttpErrorHandlerOptions {
  /** Redact raw messages and details on HTTP 5xx responses to `'Internal server error'` (default: `false`). */
  readonly redactInternalErrors?: boolean | undefined;
}

/**
 * Creates a Hono error handler that scrubs Saudi PDPL Article 29 PII and caller
 * credentials before mapping `TaacError`, `ZodError`, and unexpected throws to JSON responses.
 */
export function createErrorHandler(
  piiVault?: PiiSessionVault,
  options?: HttpErrorHandlerOptions
) {
  const redactInternalErrors = options?.redactInternalErrors === true;

  return (err: Error, c: Context) => {
    const incoming: unknown = err;
    const honoGet = (c as unknown as { get?: (key: string) => unknown }).get;
    const resolvedRecipient = honoGet?.call(c, 'taacRecipient');
    const recipient = resolvedRecipient === 'human' ? 'human' : 'ai';
    const resolvedTenantId = honoGet?.call(c, 'taacTenantId');
    const tenantId =
      typeof resolvedTenantId === 'string' && resolvedTenantId ? resolvedTenantId : undefined;
    const resolvedCreds = honoGet?.call(c, 'taacCallerCredentials');
    let activeCreds: CallerCredentialsPort | undefined = isCallerCredentialsPort(resolvedCreds)
      ? resolvedCreds
      : undefined;
    if (!activeCreds) {
      try {
        activeCreds = extractCallerCredentialsFromHeaders(c.req.raw?.headers ?? c.req.header(), {
          includeCookie: true,
          includeCsrf: true,
        });
      } catch {
        // Malformed header errors must not mask original HTTP error
      }
    }

    const activeVault = piiVault ?? new PiiSessionVault();
    const scrubText = (raw: string): string => {
      const piiClean = scrubFreeTextPii(raw, activeVault, recipient, tenantId);
      return activeCreds ? scrubCredentialsFromString(piiClean, activeCreds) : piiClean;
    };

    const piiSafeErr = scrubErrorForVault(incoming, activeVault, recipient, tenantId);
    const safeErr: unknown = activeCreds
      ? scrubCredentialsFromError(piiSafeErr, activeCreds)
      : piiSafeErr;

    // 1. TaacError: 1:1 mapping of statusCode & code
    if (safeErr instanceof TaacError) {
      const status = safeErr.statusCode;
      const shouldRedact = redactInternalErrors && status >= 500;
      return c.json(
        {
          error: {
            code: safeErr.code,
            message: shouldRedact ? 'Internal server error' : safeErr.message,
            ...(!shouldRedact && safeErr.details !== undefined
              ? { details: safeErr.details }
              : {}),
          },
        },
        status as any
      );
    }

    // 2. Non-object throws (null, undefined, string, number, boolean, symbol, bigint)
    if (safeErr === null || typeof safeErr !== 'object') {
      const message = redactInternalErrors
        ? 'Internal server error'
        : safeErr === null || safeErr === undefined
          ? 'An unexpected error occurred'
          : scrubText(typeof safeErr === 'string' ? safeErr : String(safeErr)) ||
            'An unexpected error occurred';

      return c.json(
        {
          error: {
            code: 'INTERNAL_SERVER_ERROR',
            message,
          },
        },
        500
      );
    }

    // 3. ZodError: mapped to 400 ERR_INPUT_VALIDATION_FAILED
    const rawErr = safeErr as Record<string, unknown>;
    if (
      rawErr.name === 'ZodError' ||
      ('issues' in rawErr && Array.isArray(rawErr.issues))
    ) {
      const msg =
        typeof rawErr.message === 'string' && rawErr.message
          ? rawErr.message
          : 'Input validation failed';
      return c.json(
        {
          error: {
            code: TAAC_ERROR_CODES.ERR_INPUT_VALIDATION_FAILED,
            message: msg,
            details: rawErr.issues,
          },
        },
        400
      );
    }

    // 4. Fallback for unexpected object errors
    const rawStatus = rawErr.status ?? rawErr.statusCode;
    const finalStatus =
      typeof rawStatus === 'number' &&
      Number.isInteger(rawStatus) &&
      rawStatus >= 400 &&
      rawStatus < 600
        ? rawStatus
        : 500;
    const shouldRedact = redactInternalErrors && finalStatus >= 500;
    const message = shouldRedact
      ? 'Internal server error'
      : typeof rawErr.message === 'string' && rawErr.message
        ? rawErr.message
        : 'An unexpected error occurred';

    return c.json(
      {
        error: {
          code: (typeof rawErr.code === 'string' && rawErr.code) || 'INTERNAL_SERVER_ERROR',
          message,
        },
      },
      finalStatus as any
    );
  };
}
