// SPDX-License-Identifier: Apache-2.0
/**
 * J-TaaC Error Hierarchy and Canonical Error Codes
 */

export const TAAC_ERROR_CODES = {
  ERR_TOOL_UNVERIFIED: 'ERR_TOOL_UNVERIFIED',
  ERR_RBAC_DENIED: 'ERR_RBAC_DENIED',
  ERR_FORBIDDEN: 'ERR_FORBIDDEN',
  ERR_DRYRUN_INPUT_MISMATCH: 'ERR_DRYRUN_INPUT_MISMATCH',
  ERR_DRYRUN_STATE_DRIFT: 'ERR_DRYRUN_STATE_DRIFT',
  ERR_ALREADY_UNDONE: 'ERR_ALREADY_UNDONE',
  ERR_COMPENSATION_FAILED: 'ERR_COMPENSATION_FAILED',
  ERR_INPUT_VALIDATION_FAILED: 'ERR_INPUT_VALIDATION_FAILED',
  ERR_TOOL_NOT_FOUND: 'ERR_TOOL_NOT_FOUND',
  ERR_DRYRUN_TOKEN_EXPIRED: 'ERR_DRYRUN_TOKEN_EXPIRED',
  ERR_DRYRUN_TOKEN_INVALID: 'ERR_DRYRUN_TOKEN_INVALID',
  ERR_IDEMPOTENCY_CONFLICT: 'ERR_IDEMPOTENCY_CONFLICT',
  ERR_UNDO_EXPIRED: 'ERR_UNDO_EXPIRED',
  ERR_UNDO_TOKEN_NOT_FOUND: 'ERR_UNDO_TOKEN_NOT_FOUND',
  ERR_UNKNOWN_PII_REF: 'ERR_UNKNOWN_PII_REF',
  ERR_CRYPTO_INVALID_KEY: 'ERR_CRYPTO_INVALID_KEY',
  ERR_PLANE_ISOLATION_VIOLATION: '403_PLANE_ISOLATION_VIOLATION',
  ERR_ABORTED: 'ERR_ABORTED',
  ERR_TRANSACTION_CLOSED: 'ERR_TRANSACTION_CLOSED',
  ERR_IRREVERSIBLE_IN_TRANSACTION: 'ERR_IRREVERSIBLE_IN_TRANSACTION',
  ERR_REVERSIBILITY_UNDECLARED: 'ERR_REVERSIBILITY_UNDECLARED',
  ERR_NEEDS_UNDO_HANDLER: 'ERR_NEEDS_UNDO_HANDLER',
  ERR_LEDGER_CORRUPT: 'ERR_LEDGER_CORRUPT',
} as const;

/** Union of canonical error codes defined in `TAAC_ERROR_CODES`. */
export type TaacErrorCode = (typeof TAAC_ERROR_CODES)[keyof typeof TAAC_ERROR_CODES];

/** Typed fail-closed error carrying a canonical `code`, HTTP `statusCode`, and optional `details`. */
export class TaacError extends Error {
  public readonly code: string;
  public readonly statusCode: number;
  public readonly details?: unknown;

  constructor(codeOrMessage: string, messageOrCode: string, statusCode = 500, details?: unknown) {
    let code = codeOrMessage;
    let message = messageOrCode;
    if (
      codeOrMessage &&
      !codeOrMessage.startsWith('ERR_') &&
      messageOrCode &&
      messageOrCode.startsWith('ERR_')
    ) {
      code = messageOrCode;
      message = codeOrMessage;
    }
    const formattedMessage =
      message && code && !message.includes(code) ? `[${code}] ${message}` : (message ?? code);
    super(formattedMessage);
    this.name = 'TaacError';
    this.code = code;
    this.statusCode = statusCode;
    this.details = details;
    Object.setPrototypeOf(this, new.target.prototype);
  }

  static toolUnverified(toolId: string, reason: string, details?: unknown): TaacError {
    return new TaacError(
      TAAC_ERROR_CODES.ERR_TOOL_UNVERIFIED,
      `Tool '${toolId}' is unverified: ${reason}`,
      400,
      details
    );
  }

  static planeIsolationViolation(toolId: string, plane: string, details?: unknown): TaacError {
    return new TaacError(
      TAAC_ERROR_CODES.ERR_PLANE_ISOLATION_VIOLATION,
      `Tool '${toolId}' cannot be registered in '${plane}': Plane 1 is strictly isolated for J-Agent host tools. J-TaaC tools must use 'plane-2' or 'plane-3'.`,
      403,
      details
    );
  }

  static rbacDenied(message: string, details?: unknown): TaacError {
    return new TaacError(TAAC_ERROR_CODES.ERR_RBAC_DENIED, message, 403, details);
  }

  static forbidden(message: string, details?: unknown): TaacError {
    return new TaacError(TAAC_ERROR_CODES.ERR_FORBIDDEN, message, 403, details);
  }

  static dryRunInputMismatch(message: string, details?: unknown): TaacError {
    return new TaacError(TAAC_ERROR_CODES.ERR_DRYRUN_INPUT_MISMATCH, message, 403, details);
  }

  static dryRunStateDrift(message: string, details?: unknown): TaacError {
    return new TaacError(TAAC_ERROR_CODES.ERR_DRYRUN_STATE_DRIFT, message, 409, details);
  }

  static alreadyUndone(undoToken: string, details?: unknown): TaacError {
    return new TaacError(
      TAAC_ERROR_CODES.ERR_ALREADY_UNDONE,
      `UndoRecord '${undoToken}' is already in UNDONE state`,
      409,
      details
    );
  }

  static compensationFailed(undoToken: string, reason: string, details?: unknown): TaacError {
    return new TaacError(
      TAAC_ERROR_CODES.ERR_COMPENSATION_FAILED,
      `Compensation failed for undo record '${undoToken}': ${reason}`,
      500,
      details
    );
  }

  static inputValidationFailed(message: string, details?: unknown): TaacError {
    return new TaacError(TAAC_ERROR_CODES.ERR_INPUT_VALIDATION_FAILED, message, 400, details);
  }

  static toolNotFound(toolId: string, details?: unknown): TaacError {
    return new TaacError(
      TAAC_ERROR_CODES.ERR_TOOL_NOT_FOUND,
      `Tool '${toolId}' not found in registry`,
      404,
      details
    );
  }

  static tokenExpired(message = 'Dry-run approval token has expired', details?: unknown): TaacError {
    return new TaacError(TAAC_ERROR_CODES.ERR_DRYRUN_TOKEN_EXPIRED, message, 401, details);
  }

  static tokenInvalid(message = 'Invalid dry-run approval token', details?: unknown): TaacError {
    return new TaacError(TAAC_ERROR_CODES.ERR_DRYRUN_TOKEN_INVALID, message, 403, details);
  }

  static cryptoInvalidKey(message = 'Secret must not be empty', details?: unknown): TaacError {
    return new TaacError(TAAC_ERROR_CODES.ERR_CRYPTO_INVALID_KEY, message, 400, details);
  }

  static aborted(reason = 'Tool execution was cancelled via AbortSignal', details?: unknown): TaacError {
    return new TaacError(TAAC_ERROR_CODES.ERR_ABORTED, reason, 499, details);
  }

  static transactionClosed(transactionId: string, status: string, details?: unknown): TaacError {
    return new TaacError(
      TAAC_ERROR_CODES.ERR_TRANSACTION_CLOSED,
      `Transaction '${transactionId}' is already '${status}' and cannot accept further steps`,
      409,
      details
    );
  }

  static reversibilityUndeclared(toolId: string, reason?: string, details?: unknown): TaacError {
    const msg = reason
      ? `Tool '${toolId}' reversibility error: ${reason}`
      : `Mutating tool '${toolId}' must declare explicit reversibility ('reversible', 'irreversible', or 'needs_undo_handler')`;
    return new TaacError(TAAC_ERROR_CODES.ERR_REVERSIBILITY_UNDECLARED, msg, 400, details);
  }

  static needsUndoHandler(toolId: string, details?: unknown): TaacError {
    return new TaacError(
      TAAC_ERROR_CODES.ERR_NEEDS_UNDO_HANDLER,
      `Tool '${toolId}' declares reversibility 'needs_undo_handler' (scaffolded) and cannot execute until an undo handler or explicit irreversible classification is provided`,
      403,
      details
    );
  }
}
