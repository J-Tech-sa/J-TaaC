// SPDX-License-Identifier: Apache-2.0
/**
 * @j-tech-sa/taac-http — Authoritative Context, Bounded Body Reader & Header Claim Enforcement
 *
 * Enforces authoritative contextFactory identity/role/tenant/recipient claims,
 * bounded HTTP request body sizes (413 Payload Too Large), and fails closed
 * (403 ERR_RBAC_DENIED) on unverified header or body overrides.
 */

import type { Context } from 'hono';
import {
  TaacError,
  VALID_ROLES,
  VALID_RECIPIENTS,
  CLAIM_KEYS,
  ATTESTATION_KEYS,
  STRIPPED_CLAIM_KEYS,
  generateCsprngId,
  getDeclaredInputKeys,
  parseSingleClaim,
  enforceClaim,
  parseBooleanClaim,
  enforceBooleanClaim,
  authorizeAdapterUndo,
  parseTraceparent,
  markAuthoritativeComputeStateHash,
  mergePortObjects,
  createCallerCredentialsPort,
  extractCallerCredentialsFromHeaders,
  isCallerCredentialsPort,
  type CallerCredentialsPort,
  type CallerCredentialsSnapshot,
  type ClaimKey,
  type AttestationKey,
  type Role,
  type Runtime,
  type ExtendedToolContext,
  type ToolDefinition,
} from '@j-tech-sa/taac';
import type { HttpAdapterOptions, HttpRecipient } from './types.ts';

export const authorizeHttpUndo = authorizeAdapterUndo;
/** Default maximum HTTP request body size in bytes (1 MiB) before failing closed with 413 Payload Too Large. */
export const DEFAULT_MAX_HTTP_BODY_BYTES = 1_048_576; // 1 MB default payload cap

export interface ExtractedContext {
  context: ExtendedToolContext;
  recipient: HttpRecipient;
  tokenFromBody?: string | undefined;
  sanitizedBody?: unknown;
}

const EMPTY_KEYS: ReadonlySet<string> = new Set();
const warnedHttpDevOptions = new WeakSet<object>();

function isProductionNodeEnv(): boolean {
  const proc = (
    globalThis as unknown as {
      process?: { env?: Record<string, string | undefined> | undefined } | undefined;
    }
  ).process;
  return proc?.env?.NODE_ENV === 'production';
}

export function warnIfHttpDevClaimsInProduction(
  options?: HttpAdapterOptions,
  forcePerAdapter = false
): void {
  if (options?.allowUnverifiedClaimsForDev !== true || !isProductionNodeEnv()) {
    return;
  }
  if (!forcePerAdapter && warnedHttpDevOptions.has(options)) {
    return;
  }
  warnedHttpDevOptions.add(options);
  console.warn(
    '[J-TaaC HTTP] WARNING: allowUnverifiedClaimsForDev=true is enabled while NODE_ENV=production. Untrusted HTTP headers/body fields can spoof callerRole, tenantId, callerId, and recipient.'
  );
}

function normalizeHttpRecipient(raw: unknown): HttpRecipient {
  if (typeof raw === 'string') {
    const norm = raw.trim().toLowerCase();
    if (VALID_RECIPIENTS.has(norm as HttpRecipient)) {
      return norm as HttpRecipient;
    }
  }
  return 'ai';
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function stripClaims(
  rec: Record<string, unknown>,
  declared: ReadonlySet<string>
): Record<string, unknown> {
  let copy: Record<string, unknown> | undefined;
  for (const k of STRIPPED_CLAIM_KEYS) {
    if (!declared.has(k) && k in rec) {
      copy ??= { ...rec };
      delete copy[k];
    }
  }
  return copy ?? rec;
}

function isJsonMediaType(rawContentType: string | undefined): boolean {
  if (!rawContentType) return false;
  const essence = rawContentType.split(';', 1)[0]?.trim().toLowerCase() ?? '';
  if (essence === 'application/json') return true;
  return (
    essence.startsWith('application/') &&
    essence.endsWith('+json') &&
    essence.length > 'application/+json'.length
  );
}

export async function parseBoundedJsonBody(
  c: Context,
  maxBodyBytes: number = DEFAULT_MAX_HTTP_BODY_BYTES
): Promise<unknown> {
  const rawContentType = c.req.header('content-type');
  const isPost = c.req.method?.toUpperCase() === 'POST';
  if ((isPost || rawContentType !== undefined) && !isJsonMediaType(rawContentType)) {
    throw new TaacError(
      'ERR_UNSUPPORTED_MEDIA_TYPE',
      'Content-Type must be application/json',
      415
    );
  }

  const limit = Number.isFinite(maxBodyBytes) && maxBodyBytes > 0 ? maxBodyBytes : DEFAULT_MAX_HTTP_BODY_BYTES;
  const rawContentLength = c.req.header('content-length');
  if (rawContentLength !== undefined && rawContentLength.trim().length > 0) {
    const declaredBytes = Number(rawContentLength);
    if (!Number.isFinite(declaredBytes) || declaredBytes < 0) {
      throw TaacError.inputValidationFailed('Invalid Content-Length header');
    }
    if (declaredBytes > limit) {
      throw new TaacError(
        'ERR_PAYLOAD_TOO_LARGE',
        `Request body (${declaredBytes} bytes) exceeds maximum allowed size of ${limit} bytes`,
        413
      );
    }
  }

  const stream = c.req.raw?.body;
  if (!stream) {
    return {};
  }

  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value && value.byteLength > 0) {
        totalBytes += value.byteLength;
        if (totalBytes > limit) {
          await reader.cancel().catch(() => {});
          throw new TaacError(
            'ERR_PAYLOAD_TOO_LARGE',
            `Request body exceeds maximum allowed size of ${limit} bytes`,
            413
          );
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }

  if (totalBytes === 0) return {};
  if (!isJsonMediaType(rawContentType)) {
    throw new TaacError(
      'ERR_UNSUPPORTED_MEDIA_TYPE',
      'Content-Type must be application/json',
      415
    );
  }

  let combined: Uint8Array;
  if (chunks.length === 1) {
    combined = chunks[0]!;
  } else {
    combined = new Uint8Array(totalBytes);
    let offset = 0;
    for (const chunk of chunks) {
      combined.set(chunk, offset);
      offset += chunk.byteLength;
    }
  }

  const text = new TextDecoder().decode(combined);
  if (!text || text.trim().length === 0) return {};
  try {
    return JSON.parse(text);
  } catch (err: unknown) {
    throw TaacError.inputValidationFailed('Invalid JSON in request body', err);
  }
}

export async function extractToolContext(
  c: Context,
  options?: HttpAdapterOptions,
  body?: unknown,
  tool?: ToolDefinition,
  runtime?: Runtime
): Promise<ExtractedContext> {
  warnIfHttpDevClaimsInProduction(options);
  const allowDev = options?.allowUnverifiedClaimsForDev === true;
  const custom = options?.contextFactory ? await options.contextFactory(c) : undefined;
  const declared = getDeclaredInputKeys(tool);
  const bodyRec = isPlainObject(body) ? body : undefined;
  const isEnv =
    bodyRec !== undefined &&
    typeof bodyRec.dryRunApprovalToken === 'string' &&
    'input' in bodyRec;
  const claims: Record<ClaimKey, unknown[]> = {
    callerRole: [],
    tenantId: [],
    callerId: [],
    recipient: [],
  };
  const attestations: Record<AttestationKey, unknown[]> = {
    stepUpConfirmed: [],
    irreversibleConfirmed: [],
    attestedIrreversible: [],
  };

  let sanitizedBody: unknown = body;
  if (bodyRec) {
    if (!declared.has('callerCredentials') && 'callerCredentials' in bodyRec && bodyRec.callerCredentials !== undefined) {
      throw TaacError.rbacDenied('callerCredentials cannot be supplied in request body');
    }
    if (
      isEnv &&
      isPlainObject(bodyRec.input) &&
      !declared.has('callerCredentials') &&
      'callerCredentials' in bodyRec.input &&
      bodyRec.input.callerCredentials !== undefined
    ) {
      throw TaacError.rbacDenied('callerCredentials cannot be supplied in request body');
    }
    for (const k of CLAIM_KEYS) {
      if ((isEnv || !declared.has(k)) && k in bodyRec && bodyRec[k] !== undefined) {
        claims[k].push(bodyRec[k]);
      }
    }
    for (const k of ATTESTATION_KEYS) {
      if ((isEnv || !declared.has(k)) && k in bodyRec && bodyRec[k] !== undefined) {
        attestations[k].push(bodyRec[k]);
      }
    }
    if (isEnv) {
      const outer = stripClaims(bodyRec, EMPTY_KEYS);
      if (isPlainObject(bodyRec.input)) {
        for (const k of CLAIM_KEYS) {
          if (!declared.has(k) && k in bodyRec.input && bodyRec.input[k] !== undefined) {
            claims[k].push(bodyRec.input[k]);
          }
        }
        for (const k of ATTESTATION_KEYS) {
          if (!declared.has(k) && k in bodyRec.input && bodyRec.input[k] !== undefined) {
            attestations[k].push(bodyRec.input[k]);
          }
        }
        const inner = stripClaims(bodyRec.input, declared);
        sanitizedBody =
          inner === bodyRec.input && outer === bodyRec ? bodyRec : { ...outer, input: inner };
      } else {
        sanitizedBody = outer;
      }
    } else {
      sanitizedBody = stripClaims(bodyRec, declared);
    }
  }

  for (const [k, hdrs] of [
    ['callerRole', ['x-caller-role', 'x-role']],
    ['tenantId', ['x-tenant-id', 'x-taac-tenant-id']],
    ['callerId', ['x-caller-id', 'x-user-id']],
    ['recipient', ['x-recipient', 'x-taac-recipient']],
  ] as const) {
    for (const h of hdrs) {
      const v = c.req.header(h);
      if (v !== undefined) claims[k].push(v);
    }
  }

  for (const [k, hdrs] of [
    ['stepUpConfirmed', ['x-step-up-confirmed', 'x-taac-step-up-confirmed']],
    ['irreversibleConfirmed', ['x-irreversible-confirmed', 'x-taac-irreversible-confirmed']],
    ['attestedIrreversible', ['x-attested-irreversible', 'x-taac-attested-irreversible']],
  ] as const) {
    for (const h of hdrs) {
      const v = c.req.header(h);
      if (v !== undefined) attestations[k].push(v);
    }
  }

  const claimedRole = parseSingleClaim(claims.callerRole, 'callerRole', true, 'request');
  if (claimedRole !== undefined && !VALID_ROLES.has(claimedRole as Role)) {
    throw TaacError.rbacDenied(
      `Invalid caller role: '${claimedRole}'. Allowed roles: admin, team, user, auditor`
    );
  }
  enforceClaim(claimedRole, custom?.callerRole, allowDev, 'callerRole');

  const claimedTenant = parseSingleClaim(claims.tenantId, 'tenantId', false, 'request');
  enforceClaim(claimedTenant, custom?.tenantId, allowDev, 'tenantId');

  const claimedCaller = parseSingleClaim(claims.callerId, 'callerId', false, 'request');
  enforceClaim(claimedCaller, custom?.callerId, allowDev, 'callerId');

  const authoritativeRecipient =
    custom?.recipient !== undefined ? normalizeHttpRecipient(custom.recipient) : undefined;
  const claimedRecipient = parseSingleClaim(claims.recipient, 'recipient', true, 'request');
  if (
    claimedRecipient !== undefined &&
    authoritativeRecipient !== undefined &&
    !VALID_RECIPIENTS.has(claimedRecipient as HttpRecipient)
  ) {
    throw TaacError.rbacDenied(
      'Untrusted recipient claim conflicts with authoritative contextFactory'
    );
  }
  enforceClaim(claimedRecipient, authoritativeRecipient, allowDev, 'recipient');

  const claimedStepUp = parseBooleanClaim(attestations.stepUpConfirmed, 'stepUpConfirmed', 'request');
  enforceBooleanClaim(claimedStepUp, custom?.stepUpConfirmed, allowDev, 'stepUpConfirmed');

  const claimedIrreversible = parseBooleanClaim(
    attestations.irreversibleConfirmed,
    'irreversibleConfirmed',
    'request'
  );
  enforceBooleanClaim(
    claimedIrreversible,
    custom?.irreversibleConfirmed,
    allowDev,
    'irreversibleConfirmed'
  );

  const claimedAttestedIrreversible = parseBooleanClaim(
    attestations.attestedIrreversible,
    'attestedIrreversible',
    'request'
  );
  enforceBooleanClaim(
    claimedAttestedIrreversible,
    custom?.attestedIrreversible,
    allowDev,
    'attestedIrreversible'
  );

  const callerRole: Role =
    custom?.callerRole ??
    (claimedRole as Role | undefined) ??
    options?.defaultCallerRole ??
    'user';
  const tenantId = custom?.tenantId ?? claimedTenant ?? options?.defaultTenantId ?? 'default';
  const callerId = custom?.callerId ?? claimedCaller ?? options?.defaultCallerId ?? 'anonymous';
  const recipient: HttpRecipient =
    authoritativeRecipient ??
    (claimedRecipient !== undefined
      ? normalizeHttpRecipient(claimedRecipient)
      : options?.defaultRecipient !== undefined
        ? normalizeHttpRecipient(options.defaultRecipient)
        : 'ai');

  const idempotencyKey =
    custom?.idempotencyKey ??
    (c.req.header('idempotency-key') ||
      c.req.header('x-idempotency-key') ||
      generateCsprngId('idemp'));
  const tokenFromBody =
    typeof bodyRec?.dryRunApprovalToken === 'string' ? bodyRec.dryRunApprovalToken : undefined;
  const dryRunApprovalToken =
    c.req.header('x-dryrun-approval-token') ||
    c.req.header('x-taac-dryrun-token') ||
    tokenFromBody ||
    custom?.dryRunApprovalToken;
  const sessionId = custom?.sessionId ?? (c.req.header('x-session-id') || undefined);
  const stepUpConfirmed = custom?.stepUpConfirmed ?? (allowDev ? claimedStepUp : undefined);
  const irreversibleConfirmed =
    custom?.irreversibleConfirmed ?? (allowDev ? claimedIrreversible : undefined);
  const attestedIrreversible =
    custom?.attestedIrreversible ?? (allowDev ? claimedAttestedIrreversible : undefined);

  // Place ONLY explicit caller/override ports into context.ports so execution.ts
  // mergePortObjects(runtime.ports, tool.ports, context.ports) lets stepTool.ports override runtime.ports
  const resolvedPorts = mergePortObjects(custom?.ports);
  void runtime;

  const defaultStateHash = async (input: unknown): Promise<string> => {
    if (options?.computeStateHash) return options.computeStateHash(input, c);
    if (allowDev) {
      const hdr = c.req.header('x-state-hash') || c.req.header('x-precondition-state-hash');
      if (hdr) return hdr;
    }
    return '';
  };

  const forwardOpts = options?.forwardCallerCredentials;
  let creds: CallerCredentialsPort | undefined;
  if (custom?.callerCredentials !== undefined) {
    creds = isCallerCredentialsPort(custom.callerCredentials)
      ? custom.callerCredentials
      : createCallerCredentialsPort(custom.callerCredentials as CallerCredentialsSnapshot);
  } else if (forwardOpts === true || (typeof forwardOpts === 'object' && forwardOpts !== null)) {
    const optsObj = typeof forwardOpts === 'object' ? forwardOpts : undefined;
    const rawHeaderBag = c.req.raw?.headers ?? c.req.header();
    creds = extractCallerCredentialsFromHeaders(rawHeaderBag, {
      ...(optsObj?.allowedHeaders !== undefined ? { allowedHeaders: optsObj.allowedHeaders } : {}),
      includeCookie: optsObj?.includeCookie === true,
      includeCsrf: optsObj?.includeCsrf === true,
    });
  }

  const {
    recipient: _ignoredRecipient,
    ports: _ignoredPorts,
    callerCredentials: _ignoredCreds,
    traceparent: _ignoredTraceparent,
    ...customContext
  } = custom ?? {};
  const customTraceparent =
    typeof custom?.traceparent === 'string' && parseTraceparent(custom.traceparent)
      ? custom.traceparent.trim()
      : undefined;
  const rawHeaderTraceparent = c.req.header('traceparent');
  const headerTraceparent =
    customTraceparent === undefined &&
    typeof rawHeaderTraceparent === 'string' &&
    parseTraceparent(rawHeaderTraceparent)
      ? rawHeaderTraceparent.trim()
      : undefined;
  const resolvedTraceparent = customTraceparent ?? headerTraceparent;
  const requestSignal = custom?.signal ?? c.req.raw?.signal;
  const context: ExtendedToolContext = {
    nowIso: () => new Date().toISOString(),
    nowMs: () => Date.now(),
    ...customContext,
    ports: resolvedPorts,
    tenantId,
    callerId,
    callerRole,
    recipient,
    idempotencyKey,
    computeStateHash: custom?.computeStateHash ?? defaultStateHash,
    ...(requestSignal ? { signal: requestSignal } : {}),
    ...(sessionId ? { sessionId } : {}),
    ...(resolvedTraceparent !== undefined ? { traceparent: resolvedTraceparent } : {}),
    ...(dryRunApprovalToken ? { dryRunApprovalToken } : {}),
    ...(stepUpConfirmed !== undefined ? { stepUpConfirmed } : {}),
    ...(irreversibleConfirmed !== undefined ? { irreversibleConfirmed } : {}),
    ...(attestedIrreversible !== undefined ? { attestedIrreversible } : {}),
  };

  if (
    Boolean(
      custom?.computeStateHash ||
        options?.computeStateHash ||
        (allowDev && (c.req.header('x-state-hash') || c.req.header('x-precondition-state-hash')))
    )
  ) {
    markAuthoritativeComputeStateHash(context);
  }

  if (creds) {
    Object.defineProperty(context, 'callerCredentials', {
      value: creds,
      writable: false,
      enumerable: false,
      configurable: true,
    });
  }

  const honoSetter = (c as unknown as { set?: (key: string, val: unknown) => void }).set;
  honoSetter?.call(c, 'taacRecipient', recipient);
  honoSetter?.call(c, 'taacTenantId', tenantId);
  honoSetter?.call(c, 'taacCallerCredentials', creds);

  return { context, recipient, tokenFromBody, sanitizedBody };
}

export function normalizeBasePath(raw?: string): string {
  const trimmed = (raw ?? '/taac').trim();
  let start = 0;
  let end = trimmed.length;
  while (start < end && trimmed.charCodeAt(start) === 0x2f) {
    start++;
  }
  while (end > start && trimmed.charCodeAt(end - 1) === 0x2f) {
    end--;
  }
  const cleanSegs = start === 0 && end === trimmed.length ? trimmed : trimmed.slice(start, end);
  return cleanSegs ? `/${cleanSegs}` : '';
}

export function normalizeAllowedOriginSet(origins?: readonly string[]): Set<string> | undefined {
  if (origins === undefined) return undefined;
  const set = new Set<string>();
  for (const raw of origins) {
    if (typeof raw !== 'string') continue;
    const trimmed = raw.trim();
    if (!trimmed || trimmed === '*' || trimmed.toLowerCase() === 'null') continue;
    try {
      const parsed = new URL(trimmed);
      if ((parsed.protocol === 'http:' || parsed.protocol === 'https:') && parsed.origin !== 'null') {
        set.add(parsed.origin.toLowerCase());
      }
    } catch {
      // Ignore malformed origin entry
    }
  }
  return set;
}

export function enforcePostCsrfGuard(
  c: Context,
  allowedOriginSet: Set<string> | undefined
): void {
  const rawOrigin = c.req.header('origin');
  let originMatchedAllowlist = false;

  if (rawOrigin !== undefined) {
    const trimmed = rawOrigin.trim();
    if (!trimmed || trimmed.toLowerCase() === 'null') {
      throw TaacError.forbidden('Invalid or null Origin header on POST request');
    }
    let parsedOrigin: URL;
    try {
      parsedOrigin = new URL(trimmed);
    } catch {
      throw TaacError.forbidden('Malformed Origin header on POST request');
    }
    if (
      (parsedOrigin.protocol !== 'http:' && parsedOrigin.protocol !== 'https:') ||
      parsedOrigin.origin === 'null'
    ) {
      throw TaacError.forbidden('Unsupported Origin header scheme on POST request');
    }
    const normalizedOrigin = parsedOrigin.origin.toLowerCase();
    if (allowedOriginSet !== undefined) {
      if (!allowedOriginSet.has(normalizedOrigin)) {
        throw TaacError.forbidden(`Origin '${normalizedOrigin}' is not allowed`);
      }
      originMatchedAllowlist = true;
    } else {
      const reqUrl = new URL(c.req.url);
      const reqOrigin = reqUrl.origin.toLowerCase();
      const hostHeader = c.req.header('host')?.trim().toLowerCase();
      const sameOrigin =
        hostHeader && hostHeader !== reqUrl.host.toLowerCase()
          ? parsedOrigin.host.toLowerCase() === hostHeader
          : normalizedOrigin === reqOrigin;
      if (!sameOrigin) {
        throw TaacError.forbidden(`Cross-origin POST from '${normalizedOrigin}' denied`);
      }
    }
  }

  const secFetchSite = c.req.header('sec-fetch-site')?.trim().toLowerCase();
  if (secFetchSite === 'cross-site' && !originMatchedAllowlist) {
    throw TaacError.forbidden('Cross-site POST request blocked');
  }
}
