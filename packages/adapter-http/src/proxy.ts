// SPDX-License-Identifier: Apache-2.0
/**
 * @j-tech-sa/taac-http — Guarded Outbound REST Proxy Port & Tool Factory
 *
 * Provides SSRF-protected outbound REST proxy execution (`validateProxyTargetUrl`,
 * `createRestProxyPort`, `defineHttpProxyTool`) with:
 * - Strict `http:`/`https:` & allowlisted host enforcement (`403 ERR_PROXY_SSRF_DENIED`)
 * - Metadata IP, embedded credential, protocol-relative, and path-traversal rejection
 * - Safe `:param` / `{param}` path interpolation (`encodeURIComponent` + separator blocking)
 * - In-RAM `pii_ref:` detokenization (`restoreTokensInRam`) and zero-leak error scrubbing
 * - Ephemeral `CallerCredentialsPort` header forwarding without ever overriding `Host`
 * - Zero fake `undo()` stubs: mutating tools without `undo()` or `irreversibleReason`
 *   default to `reversibility: 'needs_undo_handler'` with fail-closed `dryRun` (`canExecute: false`).
 *
 * 100% browser/web-standard isomorphic (`fetch`, `URL`, `AbortController`). Zero `node:*` imports.
 */

import {
  DEFAULT_ALLOWED_CREDENTIAL_HEADERS,
  definePort,
  defineTool,
  parseTraceparent,
  PiiSessionVault,
  restoreTokensInRam,
  scrubErrorForVault,
  scrubForLedger,
  scrubFreeTextPii,
  scrubCredentialsFromError,
  scrubCredentialsFromString,
  stripCallerCredentialsDeep,
  TaacError,
  type CallerCredentialsPort,
  type DryRunReceipt,
  type GoldenTest,
  type InferSchemaInput,
  type InferSchemaOutput,
  type ToolContext,
  type ToolDefinition,
  type ToolPolicy,
  type ToolReversibility,
  type UiOutputDescriptor,
} from '@j-tech-sa/taac';

/** Allowed HTTP methods for outbound REST proxy operations and OpenAPI drafts. */
export type HttpProxyMethod = 'GET' | 'HEAD' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

const ALLOWED_PROXY_METHODS = new Set<HttpProxyMethod>([
  'GET',
  'HEAD',
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
]);

const FORBIDDEN_PROTO_KEYS = new Set<string>(['__proto__', 'constructor', 'prototype']);
const DEFAULT_MAX_PROXY_RESPONSE_BYTES = 5 * 1024 * 1024;
const MAX_PROXY_ERROR_DATA_CHARS = 2048;
const PROXY_ALLOWED_HOSTS_SYMBOL = Symbol.for('@j-tech-sa/taac-http.proxyAllowedHosts');

/** Default loopback-only allowlist used when `allowedHosts` is omitted from proxy options. */
export const DEFAULT_PROXY_ALLOWED_HOSTS: readonly string[] = Object.freeze([
  '127.0.0.1',
  'localhost',
  '::1',
  '[::1]',
]);

const FORBIDDEN_METADATA_HOSTS = new Set<string>([
  'metadata.google.internal',
  'metadata.goog',
  'metadata.azure.internal',
  'metadata',
]);

const FORBIDDEN_PROXY_OUTBOUND_HEADERS = new Set<string>([
  'host',
  'content-length',
  'transfer-encoding',
  'connection',
  'keep-alive',
  'upgrade',
  'te',
  'trailer',
  'proxy-connection',
  'proxy-authorization',
  'proxy-authenticate',
  'forwarded',
  'x-real-ip',
]);

const CONTROL_CHAR_RE = /[\r\n\0]/;

/** Options controlling host allowlist validation in {@link validateProxyTargetUrl}. */
export interface ValidateProxyTargetUrlOptions {
  /** Explicit allowlisted hostnames or `host:port` values (defaults to {@link DEFAULT_PROXY_ALLOWED_HOSTS}). */
  readonly allowedHosts?: readonly string[] | undefined;
}

/** Validated outbound proxy URL and substituted path parameter keys returned by {@link validateProxyTargetUrl}. */
export interface ValidatedProxyTargetUrl {
  /** Parsed, validated target `URL`. */
  readonly url: URL;
  /** Canonical serialized target URL string. */
  readonly href: string;
  /** Path parameter keys interpolated into the URL path template. */
  readonly substitutedPathKeys: readonly string[];
}

/** Outbound REST proxy request descriptor accepted by {@link RestProxyPort.request}. */
export interface RestProxyRequest {
  /** HTTP method to invoke upstream. */
  readonly method: HttpProxyMethod;
  /** Base origin and optional base path for the upstream service. */
  readonly baseUrl: string;
  /** Path template containing optional `:param` or `{param}` placeholders. */
  readonly pathTemplate: string;
  /** Input parameters distributed across path segments, query string, or JSON body. */
  readonly params?: Readonly<Record<string, unknown>> | undefined;
  /** Explicit parameter keys forced into URL path interpolation. */
  readonly pathParamKeys?: readonly string[] | undefined;
  /** Explicit parameter keys forced into URL query parameters on mutating requests. */
  readonly queryParamKeys?: readonly string[] | undefined;
  /** Additional safe outbound request headers. */
  readonly headers?: Readonly<Record<string, string>> | undefined;
  /** Ephemeral caller credentials port for allowlisted origin forwarding. */
  readonly callerCredentials?: CallerCredentialsPort | undefined;
  /** Origins permitted to receive forwarded caller credentials for this request. */
  readonly allowedCredentialOrigins?: readonly string[] | undefined;
  /** Allow forwarding `cookie` headers from {@link callerCredentials} when origin is allowlisted. */
  readonly allowCookieForwarding?: boolean | undefined;
  /** Optional `AbortSignal` cancelling the outbound request. */
  readonly signal?: AbortSignal | undefined;
  /** Per-request timeout override in milliseconds. */
  readonly timeoutMs?: number | undefined;
  /** Per-request maximum upstream response body bytes. */
  readonly maxResponseBytes?: number | undefined;
  /** Optional `PiiSessionVault` for in-RAM `pii_ref:` detokenization and error scrubbing. */
  readonly piiVault?: PiiSessionVault | undefined;
  /** Tenant identifier scoping vault detokenization and scrubbing. */
  readonly tenantId?: string | undefined;
  /** Optional W3C `traceparent` header forwarded upstream when valid. */
  readonly traceparent?: string | undefined;
}

/** Normalized response returned by {@link RestProxyPort.request}. */
export interface RestProxyResponse<TData = unknown> {
  /** Upstream HTTP status code. */
  readonly status: number;
  /** Whether the upstream HTTP response status was 2xx. */
  readonly ok: boolean;
  /** PDPL- and credential-scrubbed target URL string. */
  readonly url: string;
  /** Lowercased response headers from the upstream server. */
  readonly headers: Record<string, string>;
  /** Parsed JSON body or raw response text. */
  readonly data: TData;
}

/** Port interface for executing SSRF-guarded outbound HTTP calls from proxy tools. */
export interface RestProxyPort {
  /** Executes a validated, SSRF-guarded outbound HTTP request. */
  request<TData = unknown>(req: RestProxyRequest): Promise<RestProxyResponse<TData>>;
}

/** Configuration options for {@link createRestProxyPort}. */
export interface RestProxyPortOptions {
  /** Explicit allowlisted upstream hostnames or `host:port` values (defaults to {@link DEFAULT_PROXY_ALLOWED_HOSTS}). */
  readonly allowedHosts?: readonly string[] | undefined;
  /** Origins allowed to receive ephemeral forwarded caller credentials. */
  readonly allowedCredentialOrigins?: readonly string[] | undefined;
  /** Whether forwarded `cookie` credentials are permitted on allowlisted origins (default: `false`). */
  readonly allowCookieForwarding?: boolean | undefined;
  /** Extra allowlisted header names forwarded from `CallerCredentialsPort`. */
  readonly allowedForwardHeaders?: readonly string[] | undefined;
  /** Default upstream timeout in milliseconds (default: `30_000`). */
  readonly timeoutMs?: number | undefined;
  /** Default maximum upstream response size in bytes (default: 5 MiB). */
  readonly maxResponseBytes?: number | undefined;
  /** Custom DNS resolver used for DNS-rebinding verification. */
  readonly dnsLookup?:
    | ((hostname: string) => Promise<readonly string[]> | readonly string[])
    | undefined;
  /** Enable DNS-rebinding IP checks on non-literal hostnames (default: `true` unless custom `fetch` is supplied). */
  readonly checkDnsRebinding?: boolean | undefined;
  /** Permit DNS resolution to private or loopback IPs when explicitly intended (default: `false`). */
  readonly allowPrivateResolvedIps?: boolean | undefined;
  /** Default `PiiSessionVault` used for in-RAM detokenization and error scrubbing. */
  readonly piiVault?: PiiSessionVault | undefined;
  /** Custom Fetch implementation for testing or alternative transports. */
  readonly fetch?: ((input: string | URL | Request, init?: RequestInit) => Promise<Response>) | undefined;
}

/** Canonical J-TaaC port contract (`id: 'restProxy'`) for guarded outbound REST proxy execution. */
export const REST_PROXY_PORT = definePort<RestProxyPort>({
  id: 'restProxy',
  summary: 'SSRF-guarded outbound REST proxy port',
});

function ssrfDenied(message: string, details?: unknown): TaacError {
  return new TaacError('ERR_PROXY_SSRF_DENIED', message, 403, details);
}

function normalizeAndValidateMethod(raw: unknown): HttpProxyMethod {
  if (typeof raw !== 'string') {
    throw TaacError.inputValidationFailed('HTTP proxy method must be a non-empty string');
  }
  const upper = raw.trim().toUpperCase() as HttpProxyMethod;
  if (!ALLOWED_PROXY_METHODS.has(upper)) {
    throw TaacError.inputValidationFailed(
      `Unsupported HTTP proxy method '${raw}': expected one of GET, HEAD, POST, PUT, PATCH, DELETE`
    );
  }
  return upper;
}

function isForbiddenProxyOutboundHeader(lowerName: string): boolean {
  return (
    FORBIDDEN_PROXY_OUTBOUND_HEADERS.has(lowerName) ||
    lowerName.startsWith('x-forwarded-')
  );
}

function stripTrailingChar(value: string, charCode: number): string {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === charCode) {
    end--;
  }
  return end === value.length ? value : value.slice(0, end);
}

function unbracketIpv6(host: string): string {
  const lower = stripTrailingChar(host.toLowerCase().trim(), 0x2e);
  return lower.startsWith('[') && lower.endsWith(']') ? lower.slice(1, -1) : lower;
}

function parseIpv4Octets(host: string): [number, number, number, number] | undefined {
  const clean = stripTrailingChar(host.trim(), 0x2e);
  const parts = clean.split('.');
  if (parts.length !== 4) return undefined;
  const octets: number[] = [];
  for (const part of parts) {
    if (!/^(?:0|[1-9]\d{0,2})$/.test(part)) return undefined;
    const val = Number(part);
    if (!Number.isInteger(val) || val < 0 || val > 255) return undefined;
    octets.push(val);
  }
  return [octets[0]!, octets[1]!, octets[2]!, octets[3]!];
}

function parseIpv6HextetSide(side: string, allowEmbeddedIpv4: boolean): number[] | undefined {
  if (side === '') return [];
  const parts = side.split(':');
  let embeddedOctets: [number, number, number, number] | undefined;
  if (allowEmbeddedIpv4 && parts[parts.length - 1]?.includes('.')) {
    const tail = parts.pop()!;
    embeddedOctets = parseIpv4Octets(tail);
    if (!embeddedOctets) return undefined;
  }
  const words: number[] = [];
  for (const part of parts) {
    if (!/^[0-9a-f]{1,4}$/i.test(part)) return undefined;
    words.push(parseInt(part, 16));
  }
  if (embeddedOctets) {
    words.push(((embeddedOctets[0] << 8) | embeddedOctets[1]) >>> 0);
    words.push(((embeddedOctets[2] << 8) | embeddedOctets[3]) >>> 0);
  }
  return words;
}

function parseIpv6Words(host: string): number[] | undefined {
  let clean = unbracketIpv6(host);
  const pctIdx = clean.indexOf('%');
  if (pctIdx >= 0) {
    clean = clean.slice(0, pctIdx);
  }
  if (!clean.includes(':')) return undefined;
  const doubleColonIdx = clean.indexOf('::');
  if (doubleColonIdx >= 0) {
    if (clean.indexOf('::', doubleColonIdx + 2) >= 0) {
      return undefined;
    }
    const left = parseIpv6HextetSide(clean.slice(0, doubleColonIdx), false);
    const right = parseIpv6HextetSide(clean.slice(doubleColonIdx + 2), true);
    if (!left || !right) return undefined;
    const missing = 8 - (left.length + right.length);
    if (missing < 1) return undefined;
    return [...left, ...new Array<number>(missing).fill(0), ...right];
  }
  const words = parseIpv6HextetSide(clean, true);
  if (!words || words.length !== 8) return undefined;
  return words;
}

function wordsToIpv4Octets(hi: number, lo: number): [number, number, number, number] {
  return [(hi >> 8) & 0xff, hi & 0xff, (lo >> 8) & 0xff, lo & 0xff];
}

function extractEmbeddedIpv4FromIpv6(
  words: readonly number[]
): [number, number, number, number] | undefined {
  const w0 = words[0]!;
  const w1 = words[1]!;
  const w2 = words[2]!;
  const w3 = words[3]!;
  const w4 = words[4]!;
  const w5 = words[5]!;
  const w6 = words[6]!;
  const w7 = words[7]!;

  // IPv4-mapped ::ffff:0:0/96
  if (w0 === 0 && w1 === 0 && w2 === 0 && w3 === 0 && w4 === 0 && w5 === 0xffff) {
    return wordsToIpv4Octets(w6, w7);
  }
  // IPv4-compatible ::/96 (excluding :: and ::1)
  if (
    w0 === 0 &&
    w1 === 0 &&
    w2 === 0 &&
    w3 === 0 &&
    w4 === 0 &&
    w5 === 0 &&
    !(w6 === 0 && (w7 === 0 || w7 === 1))
  ) {
    return wordsToIpv4Octets(w6, w7);
  }
  // NAT64 well-known 64:ff9b::/96
  if (w0 === 0x0064 && w1 === 0xff9b && w2 === 0 && w3 === 0 && w4 === 0 && w5 === 0) {
    return wordsToIpv4Octets(w6, w7);
  }
  // NAT64 local-use 64:ff9b:1::/48
  if (w0 === 0x0064 && w1 === 0xff9b && w2 === 0x0001) {
    if (w6 === 0 && w7 === 0 && (w3 !== 0 || w4 !== 0 || w5 !== 0)) {
      return [(w3 >> 8) & 0xff, w3 & 0xff, (w4 >> 8) & 0xff, (w5 >> 8) & 0xff];
    }
    return wordsToIpv4Octets(w6, w7);
  }
  // Teredo 2001:0000::/32 (last 32 bits inverted per RFC 4380)
  if (w0 === 0x2001 && w1 === 0x0000) {
    return wordsToIpv4Octets(w6 ^ 0xffff, w7 ^ 0xffff);
  }
  // 6to4 2002::/16 (bits 16..47 = words[1], words[2])
  if (w0 === 0x2002) {
    return wordsToIpv4Octets(w1, w2);
  }
  return undefined;
}

function isAlwaysBlockedIpv4(octets: readonly [number, number, number, number]): boolean {
  const [o0, o1, o2, o3] = octets;
  if (o0 === 0) return true; // 0.0.0.0/8 this-network
  if (o0 === 169 && o1 === 254) return true; // 169.254.0.0/16 link-local / cloud metadata
  if (o0 === 100 && o1 === 100 && o2 === 100 && o3 === 200) return true; // Alibaba metadata
  if ((o0 & 0xf0) === 0xe0) return true; // 224.0.0.0/4 multicast
  if ((o0 & 0xf0) === 0xf0) return true; // 240.0.0.0/4 reserved / broadcast
  return false;
}

function isLoopbackIpv4(octets: readonly [number, number, number, number]): boolean {
  return octets[0] === 127;
}

function isPrivateOrLoopbackOrCgnatIpv4(octets: readonly [number, number, number, number]): boolean {
  if (isAlwaysBlockedIpv4(octets)) return true;
  const [o0, o1] = octets;
  if (o0 === 127) return true; // 127.0.0.0/8 loopback
  if (o0 === 10) return true; // 10.0.0.0/8 private
  if (o0 === 172 && o1 >= 16 && o1 <= 31) return true; // 172.16.0.0/12 private
  if (o0 === 192 && o1 === 168) return true; // 192.168.0.0/16 private
  if (o0 === 100 && o1 >= 64 && o1 <= 127) return true; // 100.64.0.0/10 CGNAT
  return false;
}

function isAlwaysBlockedIpv6(words: readonly number[]): boolean {
  if (words.every((w) => w === 0)) return true; // ::/128 unspecified
  const w0 = words[0]!;
  if ((w0 & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((w0 & 0xfe00) === 0xfc00) return true; // fc00::/7 ULA
  if ((w0 & 0xff00) === 0xff00) return true; // ff00::/8 multicast
  const embedded = extractEmbeddedIpv4FromIpv6(words);
  return embedded ? isAlwaysBlockedIpv4(embedded) : false;
}

function isLoopbackIpv6(words: readonly number[]): boolean {
  if (
    words[0] === 0 &&
    words[1] === 0 &&
    words[2] === 0 &&
    words[3] === 0 &&
    words[4] === 0 &&
    words[5] === 0 &&
    words[6] === 0 &&
    words[7] === 1
  ) {
    return true;
  }
  const embedded = extractEmbeddedIpv4FromIpv6(words);
  return embedded ? isLoopbackIpv4(embedded) : false;
}

function isPrivateOrLoopbackOrCgnatIpv6(words: readonly number[]): boolean {
  if (isAlwaysBlockedIpv6(words) || isLoopbackIpv6(words)) return true;
  const embedded = extractEmbeddedIpv4FromIpv6(words);
  return embedded ? isPrivateOrLoopbackOrCgnatIpv4(embedded) : false;
}

/**
 * Returns true if the hostname or IP literal belongs to an always-blocked SSRF target
 * (cloud metadata hosts, unspecified, link-local, ULA, multicast, reserved, or embedded IPv4 transitions).
 */
export function isAlwaysBlockedSsrfHost(hostname: string): boolean {
  const clean = stripTrailingChar(hostname.toLowerCase().trim(), 0x2e);
  const unbracketed = unbracketIpv6(clean);
  if (FORBIDDEN_METADATA_HOSTS.has(clean) || FORBIDDEN_METADATA_HOSTS.has(unbracketed)) {
    return true;
  }
  const ipv4 = parseIpv4Octets(unbracketed);
  if (ipv4) return isAlwaysBlockedIpv4(ipv4);
  const ipv6 = parseIpv6Words(unbracketed);
  if (ipv6) return isAlwaysBlockedIpv6(ipv6);
  return false;
}

export function isHostAllowlisted(url: URL, allowedHosts: readonly string[]): boolean {
  const targetHost = url.host.toLowerCase();
  const targetHostname = unbracketIpv6(url.hostname);
  for (const rawAllowed of allowedHosts) {
    if (typeof rawAllowed !== 'string') continue;
    const entry = rawAllowed.trim().toLowerCase();
    if (!entry || entry === '*') continue;
    if (entry === targetHost || unbracketIpv6(entry) === targetHostname) {
      return true;
    }
  }
  return false;
}

interface BuiltinNodeDns {
  promises?: {
    lookup(
      hostname: string,
      options: { all: true }
    ): Promise<Array<{ address: string; family: number }>>;
  };
}

function getBuiltinNodeDns(): BuiltinNodeDns | undefined {
  const g = globalThis as {
    process?: { getBuiltinModule?: (id: string) => unknown };
  };
  return g.process?.getBuiltinModule?.('node:dns') as BuiltinNodeDns | undefined;
}

async function enforceDnsRebindingCheck(
  hostname: string,
  options: RestProxyPortOptions
): Promise<void> {
  const cleanHost = unbracketIpv6(hostname);
  if (parseIpv4Octets(cleanHost) || parseIpv6Words(cleanHost)) {
    return;
  }

  const shouldCheck =
    Boolean(options.dnsLookup) || (options.checkDnsRebinding !== false && !options.fetch);
  if (!shouldCheck) {
    return;
  }

  let resolvedIps: readonly string[] | undefined;
  if (options.dnsLookup) {
    try {
      resolvedIps = await options.dnsLookup(cleanHost);
    } catch {
      throw ssrfDenied(`DNS resolution failed for proxy host '${cleanHost}'`);
    }
  } else {
    const dnsMod = getBuiltinNodeDns();
    if (!dnsMod?.promises?.lookup) {
      return;
    }
    try {
      const records = await dnsMod.promises.lookup(cleanHost, { all: true });
      resolvedIps = records.map((r) => r.address);
    } catch {
      throw ssrfDenied(`DNS resolution failed for proxy host '${cleanHost}'`);
    }
  }

  if (!Array.isArray(resolvedIps) || resolvedIps.length === 0) {
    throw ssrfDenied(`DNS resolution returned no IP addresses for proxy host '${cleanHost}'`);
  }

  const isLocalhostName = cleanHost === 'localhost' || cleanHost.endsWith('.localhost');
  for (const rawIp of resolvedIps) {
    if (typeof rawIp !== 'string' || !rawIp.trim()) {
      throw ssrfDenied(`Invalid DNS-resolved IP address for proxy host '${cleanHost}'`);
    }
    const cleanIp = unbracketIpv6(rawIp);
    const ipv4 = parseIpv4Octets(cleanIp);
    const ipv6 = ipv4 ? undefined : parseIpv6Words(cleanIp);
    if (!ipv4 && !ipv6) {
      throw ssrfDenied(`Unparseable DNS-resolved IP '${rawIp}' for proxy host '${cleanHost}'`);
    }

    if ((ipv4 && isAlwaysBlockedIpv4(ipv4)) || (ipv6 && isAlwaysBlockedIpv6(ipv6))) {
      throw ssrfDenied(
        `DNS resolution for '${cleanHost}' resolved to forbidden IP '${rawIp}'`
      );
    }

    if (options.allowPrivateResolvedIps !== true) {
      if (isLocalhostName) {
        const isLoopback =
          (ipv4 !== undefined && isLoopbackIpv4(ipv4)) ||
          (ipv6 !== undefined && isLoopbackIpv6(ipv6));
        if (!isLoopback) {
          throw ssrfDenied(
            `Localhost '${cleanHost}' resolved to non-loopback IP '${rawIp}'`
          );
        }
      } else if (
        (ipv4 && isPrivateOrLoopbackOrCgnatIpv4(ipv4)) ||
        (ipv6 && isPrivateOrLoopbackOrCgnatIpv6(ipv6))
      ) {
        throw ssrfDenied(
          `DNS rebinding blocked: '${cleanHost}' resolved to private/loopback IP '${rawIp}'`
        );
      }
    }
  }
}

function assertSafePathSegments(rawPathOnly: string): void {
  if (!rawPathOnly) return;
  if (CONTROL_CHAR_RE.test(rawPathOnly) || rawPathOnly.includes('\\')) {
    throw ssrfDenied('Proxy path template contains forbidden characters');
  }
  const segments = rawPathOnly.split('/');
  for (const seg of segments) {
    if (!seg) continue;
    let decoded = seg;
    try {
      decoded = decodeURIComponent(seg);
    } catch {
      // Keep raw segment if invalid percent encoding
    }
    if (
      seg === '.' ||
      seg === '..' ||
      decoded === '.' ||
      decoded === '..' ||
      decoded.includes('/') ||
      decoded.includes('\\') ||
      decoded.includes('..')
    ) {
      throw ssrfDenied(`Path traversal is forbidden in proxy target path: '${seg}'`);
    }
  }
}

function validateAndEncodePathParam(key: string, value: unknown): string {
  if (value === undefined || value === null || value === '') {
    throw TaacError.inputValidationFailed(`Missing required path parameter '${key}'`);
  }
  const str = String(value);
  if (
    CONTROL_CHAR_RE.test(str) ||
    str.includes('/') ||
    str.includes('\\') ||
    str.includes('..') ||
    str.includes('?') ||
    str.includes('#') ||
    str === '.'
  ) {
    throw ssrfDenied(`Unsafe path parameter value for '${key}'`);
  }
  try {
    const decoded = decodeURIComponent(str);
    if (
      decoded.includes('/') ||
      decoded.includes('\\') ||
      decoded.includes('..') ||
      decoded === '.'
    ) {
      throw ssrfDenied(`Unsafe encoded path parameter value for '${key}'`);
    }
  } catch (err) {
    if (err instanceof TaacError) throw err;
  }
  return encodeURIComponent(str);
}

/**
 * Validates an outbound REST proxy target URL and interpolates `:param` / `{param}` path segments
 * safely, failing closed with `403 ERR_PROXY_SSRF_DENIED` on SSRF or traversal attempts.
 */
export function validateProxyTargetUrl(
  baseUrl: string,
  pathTemplate = '',
  params?: Readonly<Record<string, unknown>>,
  options?: ValidateProxyTargetUrlOptions
): ValidatedProxyTargetUrl {
  if (typeof baseUrl !== 'string' || !baseUrl.trim() || CONTROL_CHAR_RE.test(baseUrl)) {
    throw ssrfDenied('Invalid proxy baseUrl');
  }

  let parsedBase: URL;
  try {
    parsedBase = new URL(baseUrl);
  } catch {
    throw ssrfDenied(`Malformed proxy baseUrl: '${baseUrl}'`);
  }

  if (parsedBase.protocol !== 'http:' && parsedBase.protocol !== 'https:') {
    throw ssrfDenied(`Unsupported proxy URL scheme '${parsedBase.protocol}': only http: and https: are allowed`);
  }

  if (parsedBase.username !== '' || parsedBase.password !== '') {
    throw ssrfDenied('Embedded URL credentials are forbidden in proxy target URL');
  }

  if (isAlwaysBlockedSsrfHost(parsedBase.hostname)) {
    throw ssrfDenied(`Access to forbidden metadata, unspecified, link-local, or reserved host '${parsedBase.hostname}' is denied`);
  }

  const allowedHosts = options?.allowedHosts ?? DEFAULT_PROXY_ALLOWED_HOSTS;
  if (!isHostAllowlisted(parsedBase, allowedHosts)) {
    throw ssrfDenied(`Proxy target host '${parsedBase.hostname}' is not in allowedHosts`);
  }

  if (typeof pathTemplate !== 'string' || CONTROL_CHAR_RE.test(pathTemplate)) {
    throw ssrfDenied('Invalid proxy path template');
  }

  const trimmedTemplate = pathTemplate.trim();
  if (
    trimmedTemplate.startsWith('//') ||
    /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmedTemplate) ||
    trimmedTemplate.includes('\\') ||
    trimmedTemplate.includes('@')
  ) {
    throw ssrfDenied('Protocol-relative, absolute, backslash, or credential path templates are forbidden');
  }

  const qIdx = trimmedTemplate.indexOf('?');
  const rawTemplatePath = qIdx >= 0 ? trimmedTemplate.slice(0, qIdx) : trimmedTemplate;
  const rawTemplateQuery = qIdx >= 0 ? trimmedTemplate.slice(qIdx + 1) : '';
  if (rawTemplatePath.includes('#') || rawTemplateQuery.includes('#')) {
    throw ssrfDenied('Fragment identifiers are forbidden in proxy path template');
  }

  assertSafePathSegments(parsedBase.pathname);
  assertSafePathSegments(rawTemplatePath);

  const substitutedSet = new Set<string>();
  const substitutedPathKeys: string[] = [];
  const recordPathKey = (key: string): void => {
    if (!substitutedSet.has(key)) {
      substitutedSet.add(key);
      substitutedPathKeys.push(key);
    }
  };
  const readSafeParam = (key: string): unknown =>
    params && !FORBIDDEN_PROTO_KEYS.has(key) && Object.hasOwn(params, key) ? params[key] : undefined;

  // Replace `{param}` segments
  let interpolatedPath = rawTemplatePath.replace(/\{([A-Za-z0-9_.-]+)\}/g, (_m, key: string) => {
    recordPathKey(key);
    return validateAndEncodePathParam(key, readSafeParam(key));
  });

  // Replace `:param` segments
  interpolatedPath = interpolatedPath.replace(
    /(^|\/):([A-Za-z0-9_.-]+)(?=\/|$)/g,
    (_m, slash: string, key: string) => {
      recordPathKey(key);
      return `${slash}${validateAndEncodePathParam(key, readSafeParam(key))}`;
    }
  );

  assertSafePathSegments(interpolatedPath);

  const basePathClean = parsedBase.pathname === '/' ? '' : stripTrailingChar(parsedBase.pathname, 0x2f);
  const relPathClean = interpolatedPath
    ? interpolatedPath.startsWith('/')
      ? interpolatedPath
      : `/${interpolatedPath}`
    : '';
  const combinedPath = `${basePathClean}${relPathClean}` || '/';
  let querySuffix = '';
  if (rawTemplateQuery) {
    const mergedParams = new URLSearchParams();
    for (const [k, v] of parsedBase.searchParams.entries()) {
      if (FORBIDDEN_PROTO_KEYS.has(k)) continue;
      mergedParams.append(k, v);
    }
    const templateParams = new URLSearchParams(rawTemplateQuery);
    for (const [k, v] of templateParams.entries()) {
      if (FORBIDDEN_PROTO_KEYS.has(k)) continue;
      mergedParams.append(k, v);
    }
    const merged = mergedParams.toString();
    querySuffix = merged ? `?${merged}` : '';
  } else {
    querySuffix = parsedBase.search;
  }

  let finalUrl: URL;
  try {
    finalUrl = new URL(`${parsedBase.origin}${combinedPath}${querySuffix}`);
  } catch {
    throw ssrfDenied('Resolved proxy target URL is invalid');
  }

  if (
    finalUrl.origin !== parsedBase.origin ||
    finalUrl.username !== '' ||
    finalUrl.password !== '' ||
    isAlwaysBlockedSsrfHost(finalUrl.hostname) ||
    !isHostAllowlisted(finalUrl, allowedHosts)
  ) {
    throw ssrfDenied('Resolved proxy target escaped allowlisted origin');
  }

  return {
    url: finalUrl,
    href: finalUrl.toString(),
    substitutedPathKeys,
  };
}

function appendQueryParam(searchParams: URLSearchParams, key: string, value: unknown): void {
  if (value === undefined || FORBIDDEN_PROTO_KEYS.has(key)) return;
  if (Array.isArray(value)) {
    for (const item of value) {
      if (item !== undefined) {
        searchParams.append(key, typeof item === 'object' ? JSON.stringify(item) : String(item));
      }
    }
    return;
  }
  if (value !== null && typeof value === 'object') {
    searchParams.set(key, JSON.stringify(value));
    return;
  }
  searchParams.set(key, String(value));
}

function scrubProxyText(
  text: string,
  creds: CallerCredentialsPort | undefined,
  vault: PiiSessionVault,
  tenantId: string | undefined
): string {
  let safe = scrubFreeTextPii(text, vault, 'ai', tenantId);
  if (creds) {
    safe = scrubCredentialsFromString(safe, creds);
  }
  return safe;
}

function scrubProxyError(
  err: unknown,
  creds: CallerCredentialsPort | undefined,
  vault: PiiSessionVault,
  tenantId: string | undefined
): unknown {
  let safe = scrubErrorForVault(err, vault, 'ai', tenantId);
  if (creds) {
    safe = scrubCredentialsFromError(safe, creds);
  }
  return safe;
}

function scrubProxyUrl(
  targetUrl: URL,
  creds: CallerCredentialsPort | undefined,
  vault: PiiSessionVault,
  tenantId: string | undefined
): string {
  const safeUrl = new URL(targetUrl.toString());
  const scrubbedPath = safeUrl.pathname
    .split('/')
    .map((seg) => {
      if (!seg) return seg;
      let decoded = seg;
      try {
        decoded = decodeURIComponent(seg);
      } catch {
        return scrubProxyText(seg, creds, vault, tenantId);
      }
      const scrubbed = scrubProxyText(decoded, creds, vault, tenantId);
      return scrubbed === decoded ? seg : encodeURIComponent(scrubbed);
    })
    .join('/');
  safeUrl.pathname = scrubbedPath;

  if (safeUrl.search) {
    const cleanParams = new URLSearchParams();
    for (const [k, v] of safeUrl.searchParams.entries()) {
      cleanParams.append(k, scrubProxyText(v, creds, vault, tenantId));
    }
    safeUrl.search = cleanParams.toString();
  }

  return scrubProxyText(safeUrl.toString(), creds, vault, tenantId);
}

function scrubProxyDataValue(
  value: unknown,
  creds: CallerCredentialsPort | undefined,
  vault: PiiSessionVault,
  tenantId: string | undefined,
  visited = new WeakSet<object>()
): unknown {
  if (typeof value === 'string') {
    return scrubProxyText(value, creds, vault, tenantId);
  }
  if (value === null || value === undefined || typeof value !== 'object') {
    return value;
  }
  if (visited.has(value)) {
    return '[Circular]';
  }
  visited.add(value);
  if (Array.isArray(value)) {
    return value.map((item) => scrubProxyDataValue(item, creds, vault, tenantId, visited));
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    if (FORBIDDEN_PROTO_KEYS.has(k) || k === 'callerCredentials') continue;
    out[k] = scrubProxyDataValue(v, creds, vault, tenantId, visited);
  }
  return out;
}

function fitStringToSerializedLimit(str: string, maxChars: number): string {
  if (str.length <= maxChars && JSON.stringify(str).length <= maxChars) {
    return str;
  }
  const suffix = '...[truncated]';
  let cut = Math.max(0, maxChars - suffix.length);
  while (cut > 0) {
    const candidate = `${str.slice(0, cut)}${suffix}`;
    if (candidate.length <= maxChars && JSON.stringify(candidate).length <= maxChars) {
      return candidate;
    }
    cut = Math.floor(cut * 0.9);
  }
  return suffix.slice(0, maxChars);
}

function boundSerializedErrorData(data: unknown, maxChars = MAX_PROXY_ERROR_DATA_CHARS): unknown {
  if (typeof data === 'string') {
    return fitStringToSerializedLimit(data, maxChars);
  }
  let serialized: string;
  try {
    serialized = JSON.stringify(data) ?? String(data);
  } catch {
    serialized = String(data);
  }
  if (serialized.length <= maxChars) {
    return data;
  }
  return fitStringToSerializedLimit(serialized, maxChars);
}

async function readBoundedResponseText(response: Response, maxBytes: number): Promise<string> {
  const rawCl = response.headers.get('content-length');
  if (rawCl !== null && rawCl.trim().length > 0) {
    const declared = Number(rawCl);
    if (Number.isFinite(declared) && declared > maxBytes) {
      await response.body?.cancel().catch(() => {});
      throw new TaacError(
        'ERR_PAYLOAD_TOO_LARGE',
        `Upstream REST proxy response (${declared} bytes) exceeds maximum allowed size of ${maxBytes} bytes`,
        502
      );
    }
  }

  const stream = response.body;
  if (!stream) {
    const text = await response.text();
    if (new TextEncoder().encode(text).byteLength > maxBytes) {
      throw new TaacError(
        'ERR_PAYLOAD_TOO_LARGE',
        `Upstream REST proxy response exceeds maximum allowed size of ${maxBytes} bytes`,
        502
      );
    }
    return text;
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
        if (totalBytes > maxBytes) {
          await reader.cancel().catch(() => {});
          throw new TaacError(
            'ERR_PAYLOAD_TOO_LARGE',
            `Upstream REST proxy response exceeds maximum allowed size of ${maxBytes} bytes`,
            502
          );
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }

  if (totalBytes === 0) return '';
  if (chunks.length === 1) {
    return new TextDecoder().decode(chunks[0]!);
  }
  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(combined);
}

function normalizeAllowedCredentialOrigins(origins?: readonly string[]): Set<string> | undefined {
  if (origins === undefined) {
    return undefined;
  }
  const out = new Set<string>();
  for (const raw of origins) {
    if (typeof raw !== 'string') continue;
    const trimmed = raw.trim();
    if (!trimmed || trimmed === '*') continue;
    try {
      const parsed = new URL(trimmed);
      if ((parsed.protocol === 'http:' || parsed.protocol === 'https:') && parsed.origin !== 'null') {
        out.add(parsed.origin.toLowerCase());
      }
    } catch {
      // Ignore invalid origin strings
    }
  }
  return out;
}

function isCredentialOriginAllowed(
  targetOrigin: string,
  portOrigins?: readonly string[],
  reqOrigins?: readonly string[]
): boolean {
  const portSet = normalizeAllowedCredentialOrigins(portOrigins);
  const reqSet = normalizeAllowedCredentialOrigins(reqOrigins);
  if (!portSet && !reqSet) {
    return false;
  }
  const normalizedTarget = targetOrigin.toLowerCase();
  if (portSet && !portSet.has(normalizedTarget)) {
    return false;
  }
  if (reqSet && !reqSet.has(normalizedTarget)) {
    return false;
  }
  return true;
}

/**
 * Creates a guarded outbound `RestProxyPort` enforcing SSRF checks, DNS-rebinding guards,
 * in-RAM PDPL detokenization, ephemeral `CallerCredentialsPort` forwarding, bounded response
 * reads, abort/timeout composition, `redirect: 'error'`, and credential + PII error scrubbing.
 */
export function createRestProxyPort(options: RestProxyPortOptions = {}): RestProxyPort {
  const fetchFn = options.fetch ?? globalThis.fetch.bind(globalThis);
  const defaultTimeoutMs =
    typeof options.timeoutMs === 'number' && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
      ? options.timeoutMs
      : 30_000;
  const defaultMaxResponseBytes =
    typeof options.maxResponseBytes === 'number' &&
    Number.isFinite(options.maxResponseBytes) &&
    options.maxResponseBytes > 0
      ? options.maxResponseBytes
      : DEFAULT_MAX_PROXY_RESPONSE_BYTES;

  const port: RestProxyPort = {
    async request<TData = unknown>(req: RestProxyRequest): Promise<RestProxyResponse<TData>> {
      if (req.signal?.aborted) {
        throw TaacError.aborted('Upstream REST proxy request was aborted');
      }

      const method = normalizeAndValidateMethod(req.method);
      const activeVault = req.piiVault ?? options.piiVault;
      const scrubVault = activeVault ?? new PiiSessionVault();
      const activeCreds = req.callerCredentials;

      let detokenizedParams = req.params ?? {};
      if (activeVault) {
        if (activeVault.hasStore) {
          await activeVault.hydrateTokensFromValue(detokenizedParams, req.tenantId);
        }
        detokenizedParams = restoreTokensInRam(
          detokenizedParams,
          activeVault,
          req.tenantId,
          { strict: true }
        ) as Record<string, unknown>;
      }

      const validated = validateProxyTargetUrl(req.baseUrl, req.pathTemplate, detokenizedParams, {
        allowedHosts: options.allowedHosts,
      });

      const targetUrl = new URL(validated.href);
      await enforceDnsRebindingCheck(targetUrl.hostname, options);

      if (req.signal?.aborted) {
        throw TaacError.aborted('Upstream REST proxy request was aborted');
      }

      const pathKeys = new Set<string>([
        ...validated.substitutedPathKeys,
        ...(req.pathParamKeys ?? []),
      ]);
      const explicitQueryKeys = new Set<string>(req.queryParamKeys ?? []);
      const isReadMethod = method === 'GET' || method === 'HEAD';
      const bodyPayload = Object.create(null) as Record<string, unknown>;

      for (const [k, v] of Object.entries(detokenizedParams)) {
        if (v === undefined || pathKeys.has(k) || FORBIDDEN_PROTO_KEYS.has(k)) continue;
        if (isReadMethod || explicitQueryKeys.has(k)) {
          appendQueryParam(targetUrl.searchParams, k, v);
        } else {
          bodyPayload[k] = v;
        }
      }

      const headers = new Headers();
      if (req.headers) {
        for (const [rawK, rawV] of Object.entries(req.headers)) {
          if (typeof rawV !== 'string') continue;
          const k = rawK.trim().toLowerCase();
          if (!k || isForbiddenProxyOutboundHeader(k)) continue;
          if (CONTROL_CHAR_RE.test(k) || CONTROL_CHAR_RE.test(rawV)) {
            throw TaacError.inputValidationFailed(`Invalid header '${k}' in proxy request`);
          }
          headers.set(k, rawV);
        }
      }

      if (
        !headers.has('traceparent') &&
        typeof req.traceparent === 'string' &&
        parseTraceparent(req.traceparent)
      ) {
        headers.set('traceparent', req.traceparent.trim());
      }

      if (
        activeCreds &&
        isCredentialOriginAllowed(
          targetUrl.origin,
          options.allowedCredentialOrigins,
          req.allowedCredentialOrigins
        )
      ) {
        const allowCookie =
          options.allowCookieForwarding === false
            ? false
            : options.allowCookieForwarding === true || req.allowCookieForwarding === true;
        const allowedExtra = options.allowedForwardHeaders ?? DEFAULT_ALLOWED_CREDENTIAL_HEADERS;
        const explicitExtraSet = new Set(
          allowedExtra.map((h) => h.trim().toLowerCase()).filter(Boolean)
        );
        const outboundCredHeaders = activeCreds.toOutboundHeaders(allowedExtra, {
          includeCookie: allowCookie,
        });
        for (const [k, v] of Object.entries(outboundCredHeaders)) {
          const lower = k.toLowerCase();
          if (isForbiddenProxyOutboundHeader(lower)) continue;
          if (lower === 'cookie' && !allowCookie) continue;
          if ((lower === 'x-csrf-token' || lower === 'x-xsrf-token') && !explicitExtraSet.has(lower)) {
            continue;
          }
          headers.set(k, v);
        }
      }

      let body: string | undefined;
      if (!isReadMethod) {
        const hasBodyKeys = Object.keys(bodyPayload).length > 0;
        if (method !== 'DELETE' || hasBodyKeys) {
          body = JSON.stringify(bodyPayload);
          if (!headers.has('content-type')) {
            headers.set('content-type', 'application/json');
          }
        }
      }

      const effectiveTimeoutMs =
        typeof req.timeoutMs === 'number' && Number.isFinite(req.timeoutMs) && req.timeoutMs > 0
          ? req.timeoutMs
          : defaultTimeoutMs;
      const effectiveMaxBytes =
        typeof req.maxResponseBytes === 'number' &&
        Number.isFinite(req.maxResponseBytes) &&
        req.maxResponseBytes > 0
          ? req.maxResponseBytes
          : defaultMaxResponseBytes;

      const controller = new AbortController();
      let timedOut = false;
      let onExternalAbort: (() => void) | undefined;

      if (req.signal) {
        onExternalAbort = () => controller.abort(req.signal?.reason);
        req.signal.addEventListener('abort', onExternalAbort, { once: true });
      }

      const timer = setTimeout(() => {
        timedOut = true;
        controller.abort(
          new TaacError('ERR_TIMEOUT', `Upstream REST proxy timed out after ${effectiveTimeoutMs} ms`, 504)
        );
      }, effectiveTimeoutMs);

      try {
        const response = await fetchFn(targetUrl.toString(), {
          method,
          headers,
          redirect: 'error',
          signal: controller.signal,
          ...(body !== undefined ? { body } : {}),
        });

        const contentType = (response.headers.get('content-type') ?? '').toLowerCase();
        const rawText = await readBoundedResponseText(response, effectiveMaxBytes);
        let parsedData: unknown = rawText;
        if (rawText.length === 0) {
          parsedData = method === 'HEAD' || response.status === 204 ? null : {};
        } else if (contentType.includes('application/json') || contentType.includes('+json')) {
          try {
            parsedData = JSON.parse(rawText);
          } catch {
            parsedData = rawText;
          }
        }

        const respHeaders: Record<string, string> = {};
        response.headers.forEach((v, k) => {
          respHeaders[k.toLowerCase()] = v;
        });

        const safeUrl = scrubProxyUrl(targetUrl, activeCreds, scrubVault, req.tenantId);

        if (!response.ok) {
          const credScrubbedData = stripCallerCredentialsDeep(parsedData, activeCreds);
          const ledgerScrubbedData = scrubForLedger(
            credScrubbedData,
            scrubVault,
            undefined,
            req.tenantId
          );
          const fullyScrubbedData = scrubProxyDataValue(
            ledgerScrubbedData,
            activeCreds,
            scrubVault,
            req.tenantId
          );
          const boundedData = boundSerializedErrorData(fullyScrubbedData, MAX_PROXY_ERROR_DATA_CHARS);
          const rawErrDetail =
            typeof fullyScrubbedData === 'string'
              ? fullyScrubbedData
              : JSON.stringify(fullyScrubbedData) ?? '';
          const safeErrDetail = scrubProxyText(rawErrDetail, activeCreds, scrubVault, req.tenantId);
          const status = response.status >= 400 && response.status < 600 ? response.status : 502;
          throw new TaacError(
            'ERR_PROXY_UPSTREAM_ERROR',
            `Upstream REST proxy ${method} ${safeUrl} failed with HTTP ${response.status}: ${safeErrDetail.slice(0, 500)}`,
            status,
            {
              status: response.status,
              url: safeUrl,
              data: boundedData,
            }
          );
        }

        return {
          status: response.status,
          ok: true,
          url: safeUrl,
          headers: respHeaders,
          data: parsedData as TData,
        };
      } catch (err: unknown) {
        if (timedOut) {
          throw new TaacError(
            'ERR_TIMEOUT',
            `Upstream REST proxy timed out after ${effectiveTimeoutMs} ms`,
            504
          );
        }
        if (req.signal?.aborted) {
          throw TaacError.aborted('Upstream REST proxy request was aborted');
        }
        if (err instanceof TaacError) {
          throw scrubProxyError(err, activeCreds, scrubVault, req.tenantId);
        }
        const safeErr = scrubProxyError(err, activeCreds, scrubVault, req.tenantId);
        const msg = safeErr instanceof Error ? safeErr.message : String(safeErr);
        throw new TaacError(
          'ERR_PROXY_REQUEST_FAILED',
          `Upstream REST proxy request failed: ${msg}`,
          502
        );
      } finally {
        clearTimeout(timer);
        if (onExternalAbort && req.signal) {
          req.signal.removeEventListener('abort', onExternalAbort);
        }
      }
    },
  };

  Object.defineProperty(port, PROXY_ALLOWED_HOSTS_SYMBOL, {
    value: options.allowedHosts,
    enumerable: false,
    writable: false,
    configurable: false,
  });

  return port;
}

/** Configuration descriptor accepted by {@link defineHttpProxyTool}. */
export interface HttpProxyToolConfig<
  TInputSchema = any,
  TOutputSchema = any,
  TId extends string = string,
> {
  /** Unique tool identifier. */
  readonly id: TId;
  /** Semantic tool version string (default: `'1.0.0'`). */
  readonly version?: string | undefined;
  /** Concise Zone A-bounded English tool summary. */
  readonly summary: string;
  /** Optional Arabic tool summary. */
  readonly summaryAr?: string | undefined;
  /** Optional discovery tags. */
  readonly tags?: readonly string[] | undefined;
  /** Upstream HTTP method to invoke. */
  readonly method: HttpProxyMethod;
  /** Upstream service base URL validated against `allowedHosts`. */
  readonly baseUrl: string;
  /** Upstream path template (preferred alias for {@link pathTemplate}). */
  readonly path?: string | undefined;
  /** Upstream path template supporting `:param` and `{param}` placeholders. */
  readonly pathTemplate?: string | undefined;
  /** Whether the operation mutates state (defaults to `true` for non-`GET`/`HEAD` methods). */
  readonly mutates?: boolean | undefined;
  /** Optional governance policy overrides (`minRole`, `plane`, `riskLevel`, etc.). */
  readonly policy?: Partial<ToolPolicy> | undefined;
  /** Explicit reversibility classification override. */
  readonly reversibility?: ToolReversibility | undefined;
  /** Explicit reason why this mutating tool cannot be rolled back automatically. */
  readonly irreversibleReason?: string | undefined;
  /** Marks a mutating tool whose `undo()` handler still needs implementation. */
  readonly scaffolded?: boolean | undefined;
  /** Zod or Standard JSON Schema input validator. */
  readonly input: TInputSchema;
  /** Optional Zod or Standard JSON Schema output validator. */
  readonly output?: TOutputSchema | undefined;
  /** Optional UI output descriptor (`table` or `kv`) for `@j-tech-sa/taac-ui`. */
  readonly outputDescriptor?: UiOutputDescriptor | undefined;
  /** Explicit input keys forced into URL path interpolation. */
  readonly pathParamKeys?: readonly string[] | undefined;
  /** Explicit input keys forced into query parameters on mutating calls. */
  readonly queryParamKeys?: readonly string[] | undefined;
  /** Static safe outbound request headers merged into upstream proxy requests. */
  readonly headers?: Readonly<Record<string, string>> | undefined;
  /** Origins allowed to receive forwarded caller credentials for this tool. */
  readonly allowedCredentialOrigins?: readonly string[] | undefined;
  /** Allow forwarding `cookie` headers from `ctx.callerCredentials` when origin is allowlisted. */
  readonly allowCookieForwarding?: boolean | undefined;
  /** Per-tool upstream request timeout in milliseconds. */
  readonly timeoutMs?: number | undefined;
  /** Fallback {@link RestProxyPort} instance when `ctx.ports.restProxy` is not injected. */
  readonly restProxy?: RestProxyPort | undefined;
  /** Fallback `PiiSessionVault` for RAM detokenization and error scrubbing. */
  readonly piiVault?: PiiSessionVault | undefined;
  /** Custom dry-run handler overriding the default URL-preview dry-run. */
  readonly dryRun?:
    | ((input: InferSchemaOutput<TInputSchema>, ctx: ToolContext<any>) => Promise<DryRunReceipt>)
    | undefined;
  /** Compensating undo handler invoked during rollback. */
  readonly undo?: ((undoPayload: any, ctx: ToolContext<any>) => Promise<unknown>) | undefined;
  /** Custom builder deriving the scrubbed `undoPayload` from input and upstream response data. */
  readonly buildUndoPayload?:
    | ((
        input: InferSchemaOutput<TInputSchema>,
        responseData: InferSchemaOutput<TOutputSchema>,
        ctx: ToolContext<any>
      ) => unknown)
    | undefined;
  /** Self-testing golden fixtures required by `createRegistry()`. */
  readonly goldenTests?:
    | GoldenTest<
        InferSchemaInput<TInputSchema> | InferSchemaOutput<TInputSchema>,
        InferSchemaOutput<TOutputSchema>,
        any
      >[]
    | undefined;
}

/**
 * Defines a governed J-TaaC tool backed by an injected `RestProxyPort` (`ctx.ports?.restProxy ?? config.restProxy`).
 * - Read methods (`GET`/`HEAD` or `mutates: false`) emit zero `dryRun`/`undo` hooks.
 * - Mutating methods default to `reversibility: 'needs_undo_handler'` with fail-closed `dryRun`
 *   (`canExecute: false`) whenever no real `undo` or `irreversibleReason` is supplied (0 fake undo stubs).
 */
export function defineHttpProxyTool<
  TInputSchema = any,
  TOutputSchema = any,
  const TId extends string = string,
>(
  config: HttpProxyToolConfig<TInputSchema, TOutputSchema, TId>
): ToolDefinition<
  InferSchemaInput<TInputSchema>,
  InferSchemaOutput<TOutputSchema>,
  any,
  TId
> {
  const method = normalizeAndValidateMethod(config.method);
  const pathTemplate = config.path ?? config.pathTemplate ?? '';
  const mutates = config.mutates ?? (method !== 'GET' && method !== 'HEAD');
  const hasUndo = typeof config.undo === 'function';
  const rawIrrev = config.policy?.irreversibleReason ?? config.irreversibleReason;
  const irreversibleReason =
    typeof rawIrrev === 'string' && rawIrrev.trim().length > 0 ? rawIrrev.trim() : undefined;

  const explicitRev = config.policy?.reversibility ?? config.reversibility;
  const reversibility: ToolReversibility | undefined = mutates
    ? explicitRev ??
      (hasUndo ? 'reversible' : irreversibleReason ? 'irreversible' : 'needs_undo_handler')
    : explicitRev;

  const explicitScaffolded = config.policy?.scaffolded ?? config.scaffolded;
  const scaffolded =
    explicitScaffolded ??
    (mutates && reversibility === 'needs_undo_handler' ? true : undefined);

  const policy: ToolPolicy = {
    minRole: config.policy?.minRole ?? (mutates ? 'team' : 'user'),
    ...(config.policy?.requireDryRunBeforeExecute !== undefined
      ? { requireDryRunBeforeExecute: config.policy.requireDryRunBeforeExecute }
      : {}),
    ...(config.policy?.auditClassification !== undefined
      ? { auditClassification: config.policy.auditClassification }
      : {}),
    ...(config.policy?.plane !== undefined ? { plane: config.policy.plane } : {}),
    ...(reversibility !== undefined ? { reversibility } : {}),
    ...(scaffolded !== undefined ? { scaffolded } : {}),
    ...(irreversibleReason !== undefined ? { irreversibleReason } : {}),
    ...(config.policy?.requiresStepUp !== undefined
      ? { requiresStepUp: config.policy.requiresStepUp }
      : {}),
    ...(config.policy?.stepUpReason !== undefined
      ? { stepUpReason: config.policy.stepUpReason }
      : {}),
    ...(config.policy?.riskLevel !== undefined ? { riskLevel: config.policy.riskLevel } : {}),
  };

  const resolveProxy = (ctx: ToolContext<any>): RestProxyPort => {
    const proxy = (ctx.ports as Record<string, unknown> | undefined)?.restProxy ?? config.restProxy;
    if (!proxy || typeof (proxy as RestProxyPort).request !== 'function') {
      throw new TaacError(
        'ERR_PORT_MISSING',
        `RestProxyPort ('restProxy') must be injected in ports or config for HTTP proxy tool '${config.id}'`,
        500
      );
    }
    return proxy as RestProxyPort;
  };

  const execute = async (input: InferSchemaOutput<TInputSchema>, ctx: ToolContext<any>) => {
    const proxy = resolveProxy(ctx);
    const res = await proxy.request<InferSchemaOutput<TOutputSchema>>({
      method,
      baseUrl: config.baseUrl,
      pathTemplate,
      params:
        input && typeof input === 'object' && !Array.isArray(input)
          ? (input as Record<string, unknown>)
          : undefined,
      pathParamKeys: config.pathParamKeys,
      queryParamKeys: config.queryParamKeys,
      headers: config.headers,
      callerCredentials: ctx.callerCredentials,
      ...(config.allowedCredentialOrigins !== undefined
        ? { allowedCredentialOrigins: config.allowedCredentialOrigins }
        : {}),
      ...(config.allowCookieForwarding !== undefined
        ? { allowCookieForwarding: config.allowCookieForwarding }
        : {}),
      signal: ctx.signal,
      timeoutMs: config.timeoutMs,
      piiVault: config.piiVault,
      tenantId: ctx.tenantId,
      ...(typeof ctx.traceparent === 'string' && parseTraceparent(ctx.traceparent)
        ? { traceparent: ctx.traceparent.trim() }
        : {}),
    });

    if (!mutates) {
      return { data: res.data };
    }

    const undoPayload =
      typeof config.buildUndoPayload === 'function'
        ? config.buildUndoPayload(input, res.data, ctx)
        : hasUndo
          ? { input, response: res.data }
          : undefined;

    return {
      data: res.data,
      ...(undoPayload !== undefined ? { undoPayload } : {}),
    };
  };

  const dryRun = mutates
    ? config.dryRun ??
      (async (input: InferSchemaOutput<TInputSchema>, ctx: ToolContext<any>): Promise<DryRunReceipt> => {
        const preconditionStateHash = await ctx.computeStateHash(input);
        const paramObj =
          input && typeof input === 'object' && !Array.isArray(input)
            ? (input as Record<string, unknown>)
            : undefined;
        const proxy = (ctx.ports as Record<string, unknown> | undefined)?.restProxy ?? config.restProxy;
        const allowedHosts =
          (proxy as { [PROXY_ALLOWED_HOSTS_SYMBOL]?: readonly string[] | undefined } | undefined)?.[
            PROXY_ALLOWED_HOSTS_SYMBOL
          ] ?? DEFAULT_PROXY_ALLOWED_HOSTS;
        const previewUrl = validateProxyTargetUrl(config.baseUrl, pathTemplate, paramObj, {
          allowedHosts,
        }).href;
        const canExecute = reversibility !== 'needs_undo_handler';
        return {
          canExecute,
          preconditionStateHash,
          summary: `${method} ${previewUrl}`,
          reversible: reversibility === 'reversible',
          ...(reversibility !== undefined ? { reversibility } : {}),
          ...(scaffolded !== undefined ? { scaffolded } : {}),
          ...(irreversibleReason !== undefined ? { irreversibleReason } : {}),
          ...(reversibility === 'needs_undo_handler' || irreversibleReason !== undefined
            ? { requiresSupervisorConfirmation: true }
            : {}),
          diff: {
            before: null,
            after: {
              method,
              url: previewUrl,
              params: paramObj ?? input,
            },
          },
        };
      })
    : undefined;

  return defineTool({
    id: config.id,
    version: config.version ?? '1.0.0',
    summary: config.summary,
    ...(config.summaryAr !== undefined ? { summaryAr: config.summaryAr } : {}),
    ...(config.tags !== undefined ? { tags: config.tags } : {}),
    ...(config.outputDescriptor !== undefined ? { outputDescriptor: config.outputDescriptor } : {}),
    mutates,
    policy,
    ...(reversibility !== undefined ? { reversibility } : {}),
    ...(scaffolded !== undefined ? { scaffolded } : {}),
    ...(irreversibleReason !== undefined ? { irreversibleReason } : {}),
    input: config.input,
    output: config.output as TOutputSchema,
    ...(dryRun !== undefined ? { dryRun } : {}),
    execute,
    ...(mutates && hasUndo ? { undo: config.undo } : {}),
    ...(config.goldenTests !== undefined ? { goldenTests: config.goldenTests } : {}),
  }) as unknown as ToolDefinition<
    InferSchemaInput<TInputSchema>,
    InferSchemaOutput<TOutputSchema>,
    any,
    TId
  >;
}
