// SPDX-License-Identifier: Apache-2.0
/**
 * J-TaaC Ephemeral Caller Credentials Port (`CallerCredentialsPort`)
 *
 * Holds per-request HTTP credentials (`authorization`, `cookie`, and allowlisted extra headers)
 * inside a private closure with zero enumerable secret properties, non-serializable `toJSON()`,
 * CRLF/NUL injection guards, hop-by-hop / identity-spoofing header blocking, and deep scrubbing
 * across receipts, ledgers, telemetry, and errors.
 *
 * 100% browser-bundler-safe. Zero node:* imports.
 */

import { TaacError } from '../errors.ts';

/** Brand symbol identifying authentic `CallerCredentialsPort` instances. */
export const CALLER_CREDENTIALS_SYMBOL = Symbol.for('@j-tech-sa/taac.callerCredentials');

/** Default outbound allowlist of forwarded extra credential headers (`['x-api-key']`). */
export const DEFAULT_ALLOWED_CREDENTIAL_HEADERS: readonly string[] = Object.freeze([
  'x-api-key',
]);

const FORBIDDEN_PROTO_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const FORBIDDEN_EXTRA_CREDENTIAL_HEADERS = new Set<string>([
  'host',
  'content-length',
  'transfer-encoding',
  'connection',
  'keep-alive',
  'upgrade',
  'te',
  'trailer',
  'proxy-connection',
  'proxy-authenticate',
  'proxy-authorization',
  'forwarded',
  'x-real-ip',
  'x-dryrun-approval-token',
  'x-state-hash',
  'x-precondition-state-hash',
  'x-undo-token',
  'x-session-id',
  'idempotency-key',
  'x-idempotency-key',
  'mcp-session-id',
  'x-caller-role',
  'x-role',
  'x-tenant-id',
  'x-taac-tenant-id',
  'x-caller-id',
  'x-user-id',
  'x-recipient',
  'x-taac-recipient',
  'x-step-up-confirmed',
  'x-taac-step-up-confirmed',
  'x-irreversible-confirmed',
  'x-taac-irreversible-confirmed',
  'x-attested-irreversible',
  'x-taac-attested-irreversible',
]);

/**
 * Returns true if a normalized (trimmed, lowercased) header name is forbidden
 * in caller credential allowlists, `extraHeaders`, or outbound credential forwarding.
 */
export function isForbiddenCredentialHeader(normName: string): boolean {
  const norm = typeof normName === 'string' ? normName.trim().toLowerCase() : '';
  if (!norm) {
    return true;
  }
  if (FORBIDDEN_PROTO_KEYS.has(norm) || FORBIDDEN_EXTRA_CREDENTIAL_HEADERS.has(norm)) {
    return true;
  }
  return (
    norm.startsWith('x-taac-') ||
    norm.startsWith('x-forwarded-') ||
    norm.startsWith('proxy-')
  );
}

const HEADER_NAME_TOKEN_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const CONTROL_CHAR_RE = /[\r\n\0]/;
const CUSTOM_INSPECT_SYMBOL = Symbol.for('nodejs.util.inspect.custom');
const MIN_SECRET_LENGTH = 3;
const MIN_GENERIC_COOKIE_SECRET_LENGTH = 6;
const TRIVIAL_AUTH_SCHEMES = new Set(['basic', 'bearer', 'digest']);
const STANDARD_COOKIE_ATTR_NAMES = new Set([
  'path',
  'domain',
  'samesite',
  'httponly',
  'secure',
  'max-age',
  'expires',
]);
const STANDARD_COOKIE_ATTR_VALUES = new Set(['lax', 'strict', 'none']);
const CREDENTIAL_COOKIE_NAME_RE =
  /(?:^|[-_])(sid|sess|session|token|auth|jwt|secret|key|csrf|xsrf|pwd|pass|cred)/i;

/** Raw credential snapshot containing optional `authorization`, `cookie`, and `extraHeaders`. */
export interface CallerCredentialsSnapshot {
  readonly authorization?: string | undefined;
  readonly cookie?: string | undefined;
  readonly extraHeaders?: Readonly<Record<string, string>> | undefined;
}

/** Options accepted by `createCallerCredentialsPort`. */
export interface CreateCallerCredentialsOptions extends CallerCredentialsSnapshot {
  readonly allowedHeaders?: readonly string[] | undefined;
}

/** Options controlling `CallerCredentialsPort.toOutboundHeaders` serialization. */
export interface ToOutboundHeadersOptions {
  readonly includeCookie?: boolean | undefined;
}

/** Options configuring header extraction in `extractCallerCredentialsFromHeaders`. */
export interface ExtractCallerCredentialsOptions {
  readonly allowedHeaders?: readonly string[] | undefined;
  readonly includeCookie?: boolean | undefined;
  readonly includeCsrf?: boolean | undefined;
}

/** Ephemeral closure-backed port holding caller credentials without exposing serializable secret fields. */
export interface CallerCredentialsPort {
  readonly [CALLER_CREDENTIALS_SYMBOL]: true;
  readonly hasAuthorization: boolean;
  readonly hasCookie: boolean;
  hasCredentials(): boolean;
  getAuthorization(): string | undefined;
  getCookie(): string | undefined;
  getExtraHeader(name: string): string | undefined;
  getExtraHeaderNames(): readonly string[];
  toOutboundHeaders(
    allowedExtraHeaders?: readonly string[] | undefined,
    options?: ToOutboundHeadersOptions | undefined
  ): Record<string, string>;
  getSensitiveValues(): readonly string[];
  toJSON(): undefined;
  toString(): string;
}

/** Accepted input source types for collecting and scrubbing credential secrets. */
export type CredentialScrubSource =
  | CallerCredentialsPort
  | CallerCredentialsSnapshot
  | readonly string[]
  | { readonly callerCredentials?: CallerCredentialsPort | CallerCredentialsSnapshot | undefined }
  | null
  | undefined;

function assertSafeHeaderName(rawName: string): string {
  if (typeof rawName !== 'string' || CONTROL_CHAR_RE.test(rawName)) {
    throw TaacError.inputValidationFailed('Credential header name contains forbidden control characters');
  }
  const normalized = rawName.trim().toLowerCase();
  if (!normalized || !HEADER_NAME_TOKEN_RE.test(normalized)) {
    throw TaacError.inputValidationFailed(`Invalid credential header name: '${rawName.slice(0, 64)}'`);
  }
  return normalized;
}

function assertSafeHeaderValue(rawValue: unknown, headerName: string): string | undefined {
  if (rawValue === undefined || rawValue === null) {
    return undefined;
  }
  if (typeof rawValue !== 'string') {
    throw TaacError.inputValidationFailed(`Credential header '${headerName}' must be a string`);
  }
  if (CONTROL_CHAR_RE.test(rawValue)) {
    throw TaacError.inputValidationFailed(
      `Credential header '${headerName}' contains forbidden CR, LF, or NUL characters`
    );
  }
  const trimmed = rawValue.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function normalizeAllowedHeaderSet(allowedHeaders?: readonly string[]): Set<string> | undefined {
  if (allowedHeaders === undefined) {
    return undefined;
  }
  const seen = Object.create(null) as Record<string, true>;
  for (const h of allowedHeaders) {
    const norm = assertSafeHeaderName(h);
    if (FORBIDDEN_PROTO_KEYS.has(norm) || isForbiddenCredentialHeader(norm)) {
      throw TaacError.inputValidationFailed(
        `Header '${norm}' is forbidden in credential forwarding allowlist`
      );
    }
    if (norm !== 'authorization' && norm !== 'cookie') {
      seen[norm] = true;
    }
  }
  return new Set<string>(Object.keys(seen));
}

function isSafeNonTrivialSecret(
  candidate: string,
  minLen: number,
  skipCookieAttrs = false
): boolean {
  if (candidate.length < minLen) {
    return false;
  }
  const lower = candidate.toLowerCase();
  if (FORBIDDEN_PROTO_KEYS.has(lower) || TRIVIAL_AUTH_SCHEMES.has(lower)) {
    return false;
  }
  if (
    skipCookieAttrs &&
    (STANDARD_COOKIE_ATTR_NAMES.has(lower) || STANDARD_COOKIE_ATTR_VALUES.has(lower))
  ) {
    return false;
  }
  return true;
}

function isAuthSchemeCode(code: number): boolean {
  return (
    (code >= 0x41 && code <= 0x5a) || // A-Z
    (code >= 0x61 && code <= 0x7a) || // a-z
    (code >= 0x30 && code <= 0x39) || // 0-9
    code === 0x2e || // .
    code === 0x5f || // _
    code === 0x2d // -
  );
}

function isUnicodeWhitespaceChar(ch: string): boolean {
  const code = ch.charCodeAt(0);
  if (code === 0x20 || code === 0x09 || code === 0x0d || code === 0x0a || code === 0x0b || code === 0x0c) {
    return true;
  }
  if (code < 0x80) {
    return false;
  }
  return ch.trim().length === 0;
}

/**
 * Linear O(N) parser for `<scheme><ws+><payload>` Authorization header values.
 * Avoids polynomial backtracking on long whitespace runs or Unicode line separators.
 */
function parseAuthorizationSchemeAndPayload(
  authVal: string
): { scheme: string; payload: string } | undefined {
  const len = authVal.length;
  let schemeEnd = 0;
  while (schemeEnd < len && isAuthSchemeCode(authVal.charCodeAt(schemeEnd))) {
    schemeEnd++;
  }
  if (schemeEnd === 0 || schemeEnd >= len) {
    return undefined;
  }
  let payloadStart = schemeEnd;
  while (payloadStart < len && isUnicodeWhitespaceChar(authVal[payloadStart]!)) {
    payloadStart++;
  }
  if (payloadStart === schemeEnd) {
    return undefined;
  }
  const payload = authVal.slice(payloadStart).trim();
  if (payload.length === 0) {
    return undefined;
  }
  return {
    scheme: authVal.slice(0, schemeEnd),
    payload,
  };
}

function computeSensitiveValues(
  authVal: string | undefined,
  cookieVal: string | undefined,
  extraMap: ReadonlyMap<string, string>
): readonly string[] {
  const secrets = new Set<string>();

  if (authVal !== undefined && authVal.length > 0) {
    const parsedAuth = parseAuthorizationSchemeAndPayload(authVal);
    if (parsedAuth) {
      const schemeLower = parsedAuth.scheme.toLowerCase();
      const payload = parsedAuth.payload;
      if (!FORBIDDEN_PROTO_KEYS.has(schemeLower)) {
        if (isSafeNonTrivialSecret(authVal, MIN_SECRET_LENGTH)) {
          secrets.add(authVal);
        }
        if (isSafeNonTrivialSecret(payload, MIN_SECRET_LENGTH)) {
          secrets.add(payload);
        }
      }
    } else if (isSafeNonTrivialSecret(authVal, MIN_SECRET_LENGTH)) {
      secrets.add(authVal);
    }
  }

  if (cookieVal !== undefined && cookieVal.length > 0) {
    let addedCookieSecret = false;
    const parts = cookieVal.split(';');
    for (const rawPart of parts) {
      const part = rawPart.trim();
      if (!part) continue;
      const eqIdx = part.indexOf('=');
      if (eqIdx > 0) {
        const cookieName = part.slice(0, eqIdx).trim().toLowerCase();
        if (!cookieName || FORBIDDEN_PROTO_KEYS.has(cookieName) || STANDARD_COOKIE_ATTR_NAMES.has(cookieName)) {
          continue;
        }
        const isCredentialCookie = CREDENTIAL_COOKIE_NAME_RE.test(cookieName);
        const minLen = isCredentialCookie ? MIN_SECRET_LENGTH : MIN_GENERIC_COOKIE_SECRET_LENGTH;

        if (isSafeNonTrivialSecret(part, minLen, true)) {
          secrets.add(part);
          addedCookieSecret = true;
        }

        const rawVal = part.slice(eqIdx + 1).trim();
        if (isSafeNonTrivialSecret(rawVal, minLen, true)) {
          secrets.add(rawVal);
          addedCookieSecret = true;
        }
        if (
          (rawVal.startsWith('"') && rawVal.endsWith('"')) ||
          (rawVal.startsWith("'") && rawVal.endsWith("'"))
        ) {
          const unquoted = rawVal.slice(1, -1).trim();
          if (isSafeNonTrivialSecret(unquoted, minLen, true)) {
            secrets.add(unquoted);
            addedCookieSecret = true;
          }
        }
      } else {
        const partLower = part.toLowerCase();
        if (
          FORBIDDEN_PROTO_KEYS.has(partLower) ||
          STANDARD_COOKIE_ATTR_NAMES.has(partLower) ||
          STANDARD_COOKIE_ATTR_VALUES.has(partLower) ||
          TRIVIAL_AUTH_SCHEMES.has(partLower)
        ) {
          continue;
        }
        if (isSafeNonTrivialSecret(part, MIN_GENERIC_COOKIE_SECRET_LENGTH, true)) {
          secrets.add(part);
          addedCookieSecret = true;
        }
      }
    }

    if (addedCookieSecret && isSafeNonTrivialSecret(cookieVal, MIN_SECRET_LENGTH, true)) {
      secrets.add(cookieVal);
    }
  }

  for (const val of extraMap.values()) {
    if (isSafeNonTrivialSecret(val, MIN_SECRET_LENGTH)) {
      secrets.add(val);
    }
  }

  return Object.freeze(
    Array.from(secrets).sort(
      (a, b) => b.length - a.length || (a < b ? -1 : a > b ? 1 : 0)
    )
  );
}

/**
 * Creates an ephemeral, closure-isolated `CallerCredentialsPort`.
 * Secrets are never stored as enumerable properties and `toJSON()` always returns `undefined`.
 */
export function createCallerCredentialsPort(
  options: CreateCallerCredentialsOptions = {}
): CallerCredentialsPort {
  let authValue = assertSafeHeaderValue(options.authorization, 'authorization');
  let cookieValue = assertSafeHeaderValue(options.cookie, 'cookie');
  const allowedSet = normalizeAllowedHeaderSet(options.allowedHeaders);
  const extraMap = new Map<string, string>();

  if (options.extraHeaders && typeof options.extraHeaders === 'object') {
    const cleanExtra = Object.create(null) as Record<string, string>;
    for (const [rawKey, rawVal] of Object.entries(options.extraHeaders)) {
      const key = assertSafeHeaderName(rawKey);
      if (FORBIDDEN_PROTO_KEYS.has(key) || isForbiddenCredentialHeader(key)) {
        throw TaacError.inputValidationFailed(
          `Header '${key}' is forbidden in callerCredentials extraHeaders`
        );
      }
      const cleanVal = assertSafeHeaderValue(rawVal, key);
      if (cleanVal === undefined) continue;
      if (key === 'authorization') {
        authValue ??= cleanVal;
        continue;
      }
      if (key === 'cookie') {
        cookieValue ??= cleanVal;
        continue;
      }
      if (allowedSet !== undefined && !allowedSet.has(key)) {
        continue;
      }
      cleanExtra[key] = cleanVal;
    }
    for (const [k, v] of Object.entries(cleanExtra)) {
      extraMap.set(k, v);
    }
  }

  const cachedSecrets = computeSensitiveValues(authValue, cookieValue, extraMap);

  const port: Record<PropertyKey, unknown> = {
    get hasAuthorization(): boolean {
      return authValue !== undefined;
    },
    get hasCookie(): boolean {
      return cookieValue !== undefined;
    },
    hasCredentials(): boolean {
      return authValue !== undefined || cookieValue !== undefined || extraMap.size > 0;
    },
    getAuthorization(): string | undefined {
      return authValue;
    },
    getCookie(): string | undefined {
      return cookieValue;
    },
    getExtraHeader(name: string): string | undefined {
      const cleanName = typeof name === 'string' ? name.trim().toLowerCase() : '';
      if (!cleanName || FORBIDDEN_PROTO_KEYS.has(cleanName) || isForbiddenCredentialHeader(cleanName)) {
        return undefined;
      }
      return extraMap.get(cleanName);
    },
    getExtraHeaderNames(): readonly string[] {
      return Array.from(extraMap.keys());
    },
    toOutboundHeaders(
      allowedExtraHeaders?: readonly string[],
      outboundOptions?: ToOutboundHeadersOptions
    ): Record<string, string> {
      const out: Record<string, string> = {};
      if (authValue !== undefined) {
        out.authorization = authValue;
      }
      if (cookieValue !== undefined && outboundOptions?.includeCookie !== false) {
        out.cookie = cookieValue;
      }
      if (allowedExtraHeaders !== undefined) {
        for (const rawAllowed of allowedExtraHeaders) {
          const norm = assertSafeHeaderName(rawAllowed);
          if (FORBIDDEN_PROTO_KEYS.has(norm) || isForbiddenCredentialHeader(norm)) continue;
          if (norm === 'authorization' || norm === 'cookie') continue;
          const val = extraMap.get(norm);
          if (val !== undefined && !Object.prototype.hasOwnProperty.call(out, norm)) {
            out[norm] = val;
          }
        }
      } else {
        for (const [k, v] of extraMap.entries()) {
          if (FORBIDDEN_PROTO_KEYS.has(k) || isForbiddenCredentialHeader(k)) continue;
          if (k === 'authorization' || k === 'cookie') continue;
          if (!Object.prototype.hasOwnProperty.call(out, k)) {
            out[k] = v;
          }
        }
      }
      return out;
    },
    getSensitiveValues(): readonly string[] {
      return cachedSecrets;
    },
    toJSON(): undefined {
      return undefined;
    },
    toString(): string {
      return '[CallerCredentialsPort <redacted>]';
    },
  };

  Object.defineProperty(port, CALLER_CREDENTIALS_SYMBOL, {
    value: true,
    writable: false,
    enumerable: false,
    configurable: false,
  });

  Object.defineProperty(port, CUSTOM_INSPECT_SYMBOL, {
    value: () => '[CallerCredentialsPort <redacted>]',
    writable: false,
    enumerable: false,
    configurable: false,
  });

  return Object.freeze(port) as unknown as CallerCredentialsPort;
}

/** Type guard returning `true` when `value` is a `CallerCredentialsPort` instance. */
export function isCallerCredentialsPort(value: unknown): value is CallerCredentialsPort {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const rec = value as Record<PropertyKey, unknown>;
  return (
    rec[CALLER_CREDENTIALS_SYMBOL] === true &&
    typeof rec.toOutboundHeaders === 'function' &&
    typeof rec.getSensitiveValues === 'function'
  );
}

type HeaderBagInput =
  | Headers
  | Readonly<Record<string, string | readonly string[] | undefined>>
  | Iterable<readonly [string, string]>
  | null
  | undefined;

function readHeaderValues(headers: HeaderBagInput): Map<string, string> {
  const map = new Map<string, string>();
  if (!headers || typeof headers !== 'object') {
    return map;
  }

  const recordValue = (rawKey: string, rawVal: unknown): void => {
    if (typeof rawKey !== 'string') return;
    const key = rawKey.trim().toLowerCase();
    if (!key || FORBIDDEN_PROTO_KEYS.has(key)) return;
    const normalizedVal = Array.isArray(rawVal)
      ? rawVal.filter((v): v is string => typeof v === 'string').join(', ')
      : typeof rawVal === 'string'
        ? rawVal
        : undefined;
    if (normalizedVal !== undefined && normalizedVal.trim().length > 0) {
      map.set(key, normalizedVal);
    }
  };

  if (typeof (headers as Headers).forEach === 'function' && typeof (headers as Headers).get === 'function') {
    (headers as Headers).forEach((val, key) => recordValue(key, val));
    return map;
  }

  if (Symbol.iterator in headers && typeof (headers as Iterable<unknown>)[Symbol.iterator] === 'function') {
    for (const entry of headers as Iterable<readonly [string, string]>) {
      if (Array.isArray(entry) && entry.length >= 2) {
        recordValue(entry[0], entry[1]);
      }
    }
    return map;
  }

  for (const [k, v] of Object.entries(headers as Record<string, unknown>)) {
    recordValue(k, v);
  }
  return map;
}

/**
 * Extracts an ephemeral `CallerCredentialsPort` from incoming HTTP request headers.
 * Returns `undefined` when no credentials (`authorization`, opt-in `cookie`, or allowlisted extra headers) are present.
 */
export function extractCallerCredentialsFromHeaders(
  headers: HeaderBagInput,
  options?: ExtractCallerCredentialsOptions | readonly string[]
): CallerCredentialsPort | undefined {
  const optsObj = Array.isArray(options) ? undefined : (options as ExtractCallerCredentialsOptions | undefined);
  const allowedList =
    (Array.isArray(options) ? options : optsObj?.allowedHeaders) ??
    DEFAULT_ALLOWED_CREDENTIAL_HEADERS;
  const allowedSet = normalizeAllowedHeaderSet(allowedList) ?? new Set<string>();
  const includeCookie = optsObj?.includeCookie === true;
  const includeCsrf = optsObj?.includeCsrf === true;
  if (includeCsrf) {
    allowedSet.add('x-csrf-token');
    allowedSet.add('x-xsrf-token');
  }

  const headerMap = readHeaderValues(headers);
  const rawAuth = headerMap.get('authorization');
  const rawCookie = includeCookie ? headerMap.get('cookie') : undefined;
  const extraHeaders = Object.create(null) as Record<string, string>;

  for (const headerName of allowedSet) {
    if (FORBIDDEN_PROTO_KEYS.has(headerName) || isForbiddenCredentialHeader(headerName)) {
      continue;
    }
    if (!includeCsrf && !Array.isArray(options) && optsObj?.allowedHeaders === undefined) {
      if (headerName === 'x-csrf-token' || headerName === 'x-xsrf-token') continue;
    }
    const val = headerMap.get(headerName);
    if (val !== undefined) {
      extraHeaders[headerName] = val;
    }
  }

  const hasExtra = Object.keys(extraHeaders).length > 0;
  if (rawAuth === undefined && rawCookie === undefined && !hasExtra) {
    return undefined;
  }

  const port = createCallerCredentialsPort({
    ...(rawAuth !== undefined ? { authorization: rawAuth } : {}),
    ...(rawCookie !== undefined ? { cookie: rawCookie } : {}),
    ...(hasExtra ? { extraHeaders, allowedHeaders: Array.from(allowedSet) } : {}),
  });

  return port.hasCredentials() ? port : undefined;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) {
    return false;
  }
  if (v instanceof Date || v instanceof RegExp || v instanceof Uint8Array || v instanceof Error) {
    return false;
  }
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

function collectSecretsFromSnapshot(snapshot: CallerCredentialsSnapshot): readonly string[] {
  const authVal =
    typeof snapshot.authorization === 'string' && snapshot.authorization.trim().length > 0
      ? snapshot.authorization.trim()
      : undefined;
  const cookieVal =
    typeof snapshot.cookie === 'string' && snapshot.cookie.trim().length > 0
      ? snapshot.cookie.trim()
      : undefined;
  const extraMap = new Map<string, string>();
  if (snapshot.extraHeaders && typeof snapshot.extraHeaders === 'object') {
    for (const [k, v] of Object.entries(snapshot.extraHeaders)) {
      const normKey = k.trim().toLowerCase();
      if (!normKey || FORBIDDEN_PROTO_KEYS.has(normKey)) continue;
      if (typeof v === 'string' && v.trim().length > 0) {
        extraMap.set(normKey, v.trim());
      }
    }
  }
  return computeSensitiveValues(authVal, cookieVal, extraMap);
}

/**
 * Collects deduplicated credential secrets sorted longest-first from a `CallerCredentialsPort`,
 * snapshot, context wrapper, or string list.
 */
export function collectCredentialSecrets(source: CredentialScrubSource): readonly string[] {
  if (!source) return [];

  if (Array.isArray(source)) {
    const set = new Set<string>();
    for (const item of source) {
      if (typeof item === 'string' && item.length > 0) {
        set.add(item);
      }
    }
    return Array.from(set).sort(
      (a, b) => b.length - a.length || (a < b ? -1 : a > b ? 1 : 0)
    );
  }

  if (isCallerCredentialsPort(source)) {
    return source.getSensitiveValues();
  }

  if (typeof source === 'object') {
    const maybeWrapped = (source as { callerCredentials?: unknown }).callerCredentials;
    if (maybeWrapped !== undefined) {
      return collectCredentialSecrets(maybeWrapped as CredentialScrubSource);
    }
    return collectSecretsFromSnapshot(source as CallerCredentialsSnapshot);
  }

  return [];
}

/**
 * Redacts all credential secret substrings from an arbitrary string in a single longest-first pass.
 */
export function scrubCredentialsFromString(
  text: string,
  source: CredentialScrubSource
): string {
  if (!text || typeof text !== 'string') {
    return text;
  }
  const secrets = collectCredentialSecrets(source);
  if (secrets.length === 0) {
    return text;
  }

  let out = '';
  let lastCopy = 0;
  let i = 0;
  const len = text.length;

  while (i < len) {
    let matched = false;
    for (let s = 0; s < secrets.length; s++) {
      const secret = secrets[s]!;
      if (text.startsWith(secret, i)) {
        if (i > lastCopy) {
          out += text.slice(lastCopy, i);
        }
        out += '[REDACTED]';
        i += secret.length;
        lastCopy = i;
        matched = true;
        break;
      }
    }
    if (!matched) {
      i += 1;
    }
  }

  if (lastCopy === 0) {
    return text;
  }
  if (lastCopy < len) {
    out += text.slice(lastCopy);
  }
  return out;
}

function stripDeepInternal(
  value: unknown,
  secrets: readonly string[],
  visited: WeakSet<object>
): unknown {
  if (value === null || value === undefined) {
    return value;
  }

  if (typeof value === 'string') {
    return secrets.length > 0 ? scrubCredentialsFromString(value, secrets) : value;
  }

  if (isCallerCredentialsPort(value)) {
    return undefined;
  }

  if (typeof value !== 'object') {
    return value;
  }

  if (visited.has(value)) {
    return '[Circular]';
  }
  visited.add(value);

  if (value instanceof Error) {
    return scrubErrorInternal(value, secrets, visited);
  }

  if (Array.isArray(value)) {
    let changed = false;
    const out = value.map((item) => {
      if (isCallerCredentialsPort(item)) {
        changed = true;
        return '[REDACTED]';
      }
      const next = stripDeepInternal(item, secrets, visited);
      if (next !== item) changed = true;
      return next;
    });
    return changed ? out : value;
  }

  if (!isPlainObject(value)) {
    return value;
  }

  let changed = false;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    if (FORBIDDEN_PROTO_KEYS.has(k)) {
      changed = true;
      continue;
    }
    if (k === 'callerCredentials' || isCallerCredentialsPort(v)) {
      changed = true;
      continue;
    }
    const next = stripDeepInternal(v, secrets, visited);
    if (next !== v) {
      changed = true;
    }
    out[k] = next;
  }

  return changed ? out : value;
}

/**
 * Recursively removes `CallerCredentialsPort` instances, `callerCredentials` properties,
 * and credential secret strings from any JSON-like structure.
 */
export function stripCallerCredentialsDeep<T>(
  value: T,
  source?: CredentialScrubSource
): T {
  const secrets = collectCredentialSecrets(source);
  return stripDeepInternal(value, secrets, new WeakSet<object>()) as T;
}

function scrubErrorInternal(
  err: unknown,
  secrets: readonly string[],
  visited: WeakSet<object>
): unknown {
  if (err === null || err === undefined) {
    return err;
  }

  if (typeof err === 'string') {
    return scrubCredentialsFromString(err, secrets);
  }

  if (isCallerCredentialsPort(err)) {
    return undefined;
  }

  if (err instanceof TaacError) {
    const safeMsg = scrubCredentialsFromString(err.message, secrets);
    const safeDetails =
      err.details !== undefined
        ? stripDeepInternal(err.details, secrets, visited)
        : undefined;
    const rawCause = (err as { cause?: unknown }).cause;
    const safeCause =
      rawCause !== undefined ? scrubErrorInternal(rawCause, secrets, visited) : undefined;
    if (safeMsg === err.message && safeDetails === err.details && safeCause === rawCause) {
      return err;
    }
    const nextErr = new TaacError(err.code, safeMsg, err.statusCode, safeDetails);
    if (safeCause !== undefined) {
      Object.defineProperty(nextErr, 'cause', {
        value: safeCause,
        writable: true,
        enumerable: false,
        configurable: true,
      });
    }
    return nextErr;
  }

  if (err instanceof Error) {
    const safeMsg = scrubCredentialsFromString(err.message, secrets);
    const rawIssues = (err as { issues?: unknown }).issues;
    const safeIssues = Array.isArray(rawIssues)
      ? stripDeepInternal(rawIssues, secrets, visited)
      : undefined;
    const rawCause = (err as { cause?: unknown }).cause;
    const safeCause =
      rawCause !== undefined ? scrubErrorInternal(rawCause, secrets, visited) : undefined;
    const rawStack = err.stack;
    const safeStack =
      typeof rawStack === 'string' ? scrubCredentialsFromString(rawStack, secrets) : undefined;

    let extraChanged = false;
    const extraEntries: Array<[string, unknown]> = [];
    for (const k of Object.keys(err)) {
      if (k === 'issues' || k === 'cause' || k === 'stack' || FORBIDDEN_PROTO_KEYS.has(k)) {
        continue;
      }
      const rawProp = (err as unknown as Record<string, unknown>)[k];
      if (k === 'callerCredentials' || isCallerCredentialsPort(rawProp)) {
        extraChanged = true;
        continue;
      }
      const safeProp = stripDeepInternal(rawProp, secrets, visited);
      if (safeProp !== rawProp) extraChanged = true;
      extraEntries.push([k, safeProp]);
    }

    if (
      safeMsg === err.message &&
      safeIssues === rawIssues &&
      safeCause === rawCause &&
      safeStack === rawStack &&
      !extraChanged
    ) {
      return err;
    }

    const safeErr = new Error(safeMsg);
    safeErr.name = err.name;
    const rec = err as unknown as Record<string, unknown>;
    const outRec = safeErr as unknown as Record<string, unknown>;
    if (typeof rec.code === 'string') outRec.code = rec.code;
    if (typeof rec.status === 'number') outRec.status = rec.status;
    if (typeof rec.statusCode === 'number') outRec.statusCode = rec.statusCode;
    if (safeStack !== undefined) safeErr.stack = safeStack;
    if (safeIssues !== undefined) outRec.issues = safeIssues;
    if (safeCause !== undefined) {
      Object.defineProperty(safeErr, 'cause', {
        value: safeCause,
        writable: true,
        enumerable: false,
        configurable: true,
      });
    }
    for (const [k, v] of extraEntries) {
      outRec[k] = v;
    }
    return safeErr;
  }

  if (typeof err === 'object') {
    return stripDeepInternal(err, secrets, visited);
  }

  return err;
}

/**
 * Scrubs credential secrets and `CallerCredentialsPort` references from thrown errors,
 * causes, details, issues, and custom properties.
 */
export function scrubCredentialsFromError<T>(
  err: T,
  source?: CredentialScrubSource
): T {
  if (err === null || err === undefined) {
    return err;
  }
  const secrets = collectCredentialSecrets(source);
  return scrubErrorInternal(err, secrets, new WeakSet<object>()) as T;
}
