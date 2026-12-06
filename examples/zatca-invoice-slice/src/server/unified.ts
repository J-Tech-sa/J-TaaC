/**
 * J-Tech Tools-as-a-Core (J-TaaC) — ZATCA Invoice Slice
 * Unified Multi-Surface Server
 *
 * Runs REST/OpenAPI, Model Context Protocol (MCP), and 70/20/10 Human Auto-UI
 * simultaneously from a single process on an ephemeral kernel-assigned port (127.0.0.1:0).
 */

import crypto from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { Hono, type MiddlewareHandler } from 'hono';
import {
  type Runtime,
  type Role,
  VALID_ROLES,
  InMemoryUndoLedger,
  PiiSessionVault,
} from '@j-tech-sa/taac';
import type { HttpAdapterOptions } from '@j-tech-sa/taac-http';
import type { McpAdapterOptions } from '@j-tech-sa/taac-mcp';
import type { SlicePorts } from '../ports/interfaces.ts';
import { SqliteSliceRepository } from '../ports/sqlite.ts';
import { createZatcaRuntime } from '../registry.ts';
import {
  createZatcaHttpApp,
  BANNED_HOST_PORTS,
} from './http.ts';
import {
  createZatcaMcpServer,
  type ZatcaMcpServerInstance,
} from './mcp.ts';
import { mountUiRoutes } from './ui.ts';
import {
  createZatcaJAgentServer,
  type ZatcaJAgentServerInstance,
} from './j-agent.ts';

/**
 * Options for configuring and starting the Unified Multi-Surface Server.
 */
export interface ZatcaUnifiedServerOptions {
  /** Ephemeral port. Defaults to 0 */
  port?: number;
  /** Host to bind. Defaults to '127.0.0.1' */
  host?: string;
  /** API base path. Defaults to '/taac' */
  basePath?: string;
  /** Pre-configured or mock ports */
  ports?: SlicePorts | undefined;
  /** File path for SQLite database or ':memory:' */
  dbPath?: string | undefined;
  /** Pre-configured Runtime instance */
  runtime?: Runtime | undefined;
  /** MCP exposure mode. Defaults to 'both' */
  mcpMode?: ('progressive' | 'direct' | 'both') | undefined;
  /** Default tenant ID */
  defaultTenantId?: string | undefined;
  /** Default caller role */
  defaultCallerRole?: Role | undefined;
  /** Surfaces advertised in /health */
  surfaces?: string[] | undefined;
  /** Socket path for J-Agent UDS server */
  jAgentSocketPath?: string | undefined;
  /** Secret for J-Agent UDS SignedSessionEnvelope HMAC (>= 32 chars/bytes; defaults to CSPRNG 32 bytes) */
  jAgentSecret?: (string | Uint8Array) | undefined;
  /** Whether to enable J-Agent UDS server */
  enableJAgent?: boolean | undefined;
  /** Cryptographic secret for Runtime approval/receipt signing (>= 32 chars/bytes; defaults to CSPRNG 32 bytes) */
  systemSecret?: (string | Uint8Array) | undefined;
  /** Explicit opt-in to trust unverified HTTP/MCP claim headers/args for local dev (defaults to false / fail-closed) */
  allowUnverifiedClaimsForDev?: boolean | undefined;
  /** Authoritative HTTP context factory for verified session/identity claims */
  httpContextFactory?: HttpAdapterOptions['contextFactory'];
  /** Authoritative MCP context factory for verified session/identity claims */
  mcpContextFactory?: McpAdapterOptions['contextFactory'];
  /** Maximum request body size in bytes (defaults to 1 MB = 1,048,576 bytes) */
  maxBodyBytes?: number | undefined;
  /** Enable HMAC-SHA256 signed /ui session cookie auth (defaults to true when httpContextFactory is omitted) */
  enableUiSessionAuth?: boolean | undefined;
  /** Role bound to the /ui session cookie (defaults to 'admin' if defaultCallerRole is 'admin', else 'team') */
  uiSessionRole?: Role | undefined;
}

const UI_SESSION_COOKIE_NAME = 'taac_ui_session';

interface UiSessionPayload {
  tenantId: string;
  callerId: string;
  callerRole: Role;
  nonce: string;
}

function signUiSessionCookie(payload: UiSessionPayload, secret: string | Uint8Array): string {
  const payloadB64Url = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sigHex = crypto
    .createHmac('sha256', secret)
    .update(payloadB64Url, 'utf8')
    .digest('hex');
  return `${payloadB64Url}.${sigHex}`;
}

function parseCookieHeaderValue(cookieHeader: string | undefined, name: string): string | undefined {
  if (!cookieHeader) {
    return undefined;
  }
  const parts = cookieHeader.split(';');
  for (const part of parts) {
    const eqIdx = part.indexOf('=');
    if (eqIdx <= 0) continue;
    if (part.slice(0, eqIdx).trim() === name) {
      return part.slice(eqIdx + 1).trim();
    }
  }
  return undefined;
}

function verifyUiSessionCookie(
  rawCookie: string | undefined,
  secret: string | Uint8Array,
  expectedNonce: string
): UiSessionPayload | undefined {
  if (!rawCookie) {
    return undefined;
  }
  const dotIdx = rawCookie.indexOf('.');
  if (dotIdx <= 0 || rawCookie.indexOf('.', dotIdx + 1) !== -1) {
    return undefined;
  }
  const payloadB64Url = rawCookie.slice(0, dotIdx);
  const sigHex = rawCookie.slice(dotIdx + 1);
  if (!/^[a-f0-9]{64}$/i.test(sigHex)) {
    return undefined;
  }

  const expectedSigHex = crypto
    .createHmac('sha256', secret)
    .update(payloadB64Url, 'utf8')
    .digest('hex');
  const providedBuf = Buffer.from(sigHex, 'hex');
  const expectedBuf = Buffer.from(expectedSigHex, 'hex');
  if (providedBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(providedBuf, expectedBuf)) {
    return undefined;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(payloadB64Url, 'base64url').toString('utf8'));
  } catch {
    return undefined;
  }
  if (!parsed || typeof parsed !== 'object') {
    return undefined;
  }
  const rec = parsed as Record<string, unknown>;
  if (
    typeof rec.tenantId !== 'string' ||
    !rec.tenantId ||
    typeof rec.callerId !== 'string' ||
    !rec.callerId ||
    typeof rec.nonce !== 'string' ||
    rec.nonce !== expectedNonce ||
    typeof rec.callerRole !== 'string' ||
    !VALID_ROLES.has(rec.callerRole as Role)
  ) {
    return undefined;
  }
  return {
    tenantId: rec.tenantId,
    callerId: rec.callerId,
    callerRole: rec.callerRole as Role,
    nonce: rec.nonce,
  };
}

/**
 * Running instance of the Unified Multi-Surface Server.
 */
export interface ZatcaUnifiedServerInstance {
  server: http.Server;
  app: Hono;
  runtime: Runtime;
  ports: SlicePorts;
  mcp: ZatcaMcpServerInstance;
  jAgent?: ZatcaJAgentServerInstance;
  jAgentSocketPath?: string;
  jAgentSecret?: string | Uint8Array;
  port: number;
  host: string;
  url: string;
  uiUrl: string;
  apiUrl: string;
  openApiUrl: string;
  catalogUrl: string;
  close: () => Promise<void>;
}

/**
 * Starts the unified server process mounting all 3 surfaces on ephemeral 127.0.0.1:0.
 */
export async function startZatcaUnifiedServer(
  options?: ZatcaUnifiedServerOptions
): Promise<ZatcaUnifiedServerInstance> {
  let ownedRepo: SqliteSliceRepository | null = null;
  let ports: SlicePorts;

  if (options?.ports) {
    ports = options.ports;
  } else {
    ownedRepo = new SqliteSliceRepository({ dbPath: options?.dbPath ?? ':memory:' });
    ports = ownedRepo;
  }

  const systemSecret = options?.systemSecret ?? crypto.randomBytes(32).toString('hex');
  const piiVault = new PiiSessionVault(crypto.randomBytes(32).toString('hex'));

  const runtime =
    options?.runtime ??
    (await createZatcaRuntime({
      ports,
      undoLedger: new InMemoryUndoLedger(),
      piiVault,
      systemSecret,
    }));

  const mcpInstance = await createZatcaMcpServer({
    runtime,
    mode: options?.mcpMode ?? 'both',
    ports,
    defaultTenantId: options?.defaultTenantId ?? 'tenant-sa-01',
    defaultCallerRole: options?.defaultCallerRole ?? 'user',
    ...(options?.allowUnverifiedClaimsForDev !== undefined
      ? { allowUnverifiedClaimsForDev: options.allowUnverifiedClaimsForDev }
      : {}),
    ...(options?.mcpContextFactory ? { contextFactory: options.mcpContextFactory } : {}),
  });

  const shouldEnableJAgent = options?.enableJAgent ?? Boolean(options?.jAgentSocketPath);
  let jAgentInstance: ZatcaJAgentServerInstance | undefined;
  const resolvedJAgentSecret = options?.jAgentSecret ?? crypto.randomBytes(32).toString('hex');

  if (shouldEnableJAgent) {
    jAgentInstance = await createZatcaJAgentServer({
      runtime,
      ports,
      socketPath: options?.jAgentSocketPath,
      secret: resolvedJAgentSecret,
    });
  }

  const defaultSurfaces = jAgentInstance ? ['ui', 'http', 'mcp', 'j-agent'] : ['ui', 'http', 'mcp'];
  const advertisedSurfaces = options?.surfaces ?? defaultSurfaces;

  const requestedHost = options?.host ?? '127.0.0.1';
  const requestedPort = options?.port ?? 0;
  const maxBodyBytes = options?.maxBodyBytes ?? 1024 * 1024;
  let boundPort = requestedPort;

  const defaultTenantId = options?.defaultTenantId ?? 'tenant-sa-01';
  const uiSessionAuthEnabled = !options?.httpContextFactory && options?.enableUiSessionAuth !== false;
  const uiSessionRole: Role =
    options?.uiSessionRole ?? (options?.defaultCallerRole === 'admin' ? 'admin' : 'team');
  const uiSessionNonce = crypto.randomBytes(16).toString('hex');
  const uiSessionCookieToken = uiSessionAuthEnabled
    ? signUiSessionCookie(
        {
          tenantId: defaultTenantId,
          callerId: 'zatca-ui-operator',
          callerRole: uiSessionRole,
          nonce: uiSessionNonce,
        },
        systemSecret
      )
    : '';

  const rawBasePath = options?.basePath ?? '/taac';
  let basePathEnd = rawBasePath.length;
  while (basePathEnd > 0 && rawBasePath.charCodeAt(basePathEnd - 1) === 0x2f) {
    basePathEnd--;
  }
  const basePath = basePathEnd === rawBasePath.length ? rawBasePath : rawBasePath.slice(0, basePathEnd);
  const app = createZatcaHttpApp(runtime, {
    basePath,
    defaultTenantId,
    defaultCallerRole: options?.defaultCallerRole ?? 'user',
    surfaces: advertisedSurfaces,
    ...(options?.allowUnverifiedClaimsForDev !== undefined
      ? { allowUnverifiedClaimsForDev: options.allowUnverifiedClaimsForDev }
      : {}),
    contextFactory: options?.httpContextFactory
      ? options.httpContextFactory
      : (c) => {
          if (!uiSessionAuthEnabled) {
            return {};
          }
          const rawCookie = parseCookieHeaderValue(
            c.req.header('cookie'),
            UI_SESSION_COOKIE_NAME
          );
          const verified = verifyUiSessionCookie(rawCookie, systemSecret, uiSessionNonce);
          if (!verified) {
            return {};
          }
          const secFetchSite = c.req.header('sec-fetch-site')?.trim().toLowerCase();
          if (secFetchSite === 'cross-site') {
            return {};
          }
          const rawOrigin = c.req.header('origin');
          if (rawOrigin !== undefined) {
            const trimmedOrigin = rawOrigin.trim();
            if (!trimmedOrigin || trimmedOrigin.toLowerCase() === 'null') {
              return {};
            }
            let parsedOrigin: URL;
            try {
              parsedOrigin = new URL(trimmedOrigin);
            } catch {
              return {};
            }
            if (parsedOrigin.protocol !== 'http:' && parsedOrigin.protocol !== 'https:') {
              return {};
            }
            const reqUrl = new URL(c.req.url);
            const hostHeader = c.req.header('host')?.trim().toLowerCase();
            const safeReqHost =
              requestedHost.includes(':') && !requestedHost.startsWith('[')
                ? `[${requestedHost}]`
                : requestedHost;
            const fallbackOriginHost = new URL(
              `http://${safeReqHost}:${boundPort || requestedPort}`
            ).host.toLowerCase();
            const originHost = parsedOrigin.host.toLowerCase();
            if (hostHeader) {
              if (originHost !== hostHeader) {
                return {};
              }
            } else if (originHost !== reqUrl.host.toLowerCase() && originHost !== fallbackOriginHost) {
              return {};
            }
          }
          return {
            tenantId: verified.tenantId,
            callerId: verified.callerId,
            callerRole: verified.callerRole,
            recipient: 'human',
          };
        },
  });

  if (uiSessionAuthEnabled) {
    const attachUiSessionCookie: MiddlewareHandler = async (c, next) => {
      await next();
      if (c.req.method.toUpperCase() === 'GET') {
        c.header(
          'Set-Cookie',
          `${UI_SESSION_COOKIE_NAME}=${uiSessionCookieToken}; HttpOnly; SameSite=Lax; Path=/`,
          { append: true }
        );
      }
    };
    app.use('/', attachUiSessionCookie);
    app.use('/ui', attachUiSessionCookie);
    app.use('/dashboard', attachUiSessionCookie);
  }

  // Mount 70/20/10 Human Auto-UI Dashboard at /, /ui, /dashboard
  mountUiRoutes(app, runtime, {
    basePath,
    apiUrl: basePath,
  });

  if (requestedPort !== 0 && BANNED_HOST_PORTS.has(requestedPort)) {
    throw new Error(`Port collision with banned host benchmark port: ${requestedPort}`);
  }

  const server = http.createServer(async (req, res) => {
    try {
      const address = server.address() as AddressInfo | null;
      const port = address ? address.port : requestedPort;
      const url = `http://${requestedHost}:${port}${req.url}`;

      const headers = new Headers();
      for (const [key, value] of Object.entries(req.headers)) {
        if (Array.isArray(value)) {
          for (const v of value) headers.append(key, v);
        } else if (value !== undefined) {
          headers.set(key, value);
        }
      }

      let body: Buffer | undefined;
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        const chunks: Buffer[] = [];
        let totalBytes = 0;
        for await (const chunk of req) {
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          totalBytes += buf.length;
          if (totalBytes > maxBodyBytes) {
            res.statusCode = 413;
            res.setHeader('content-type', 'application/json');
            res.end(
              JSON.stringify({
                error: {
                  code: 'ERR_PAYLOAD_TOO_LARGE',
                  message: `Request body exceeds maximum allowed size (${maxBodyBytes} bytes)`,
                },
              })
            );
            return;
          }
          chunks.push(buf);
        }
        body = Buffer.concat(chunks);
      }

      const init: RequestInit & { duplex?: 'half' } = {
        method: req.method ?? 'GET',
        headers,
        duplex: 'half',
      };
      if (body && body.length > 0) {
        init.body = new Uint8Array(body);
      }

      const webReq = new Request(url, init);

      const webRes = await app.fetch(webReq);

      res.statusCode = webRes.status;
      webRes.headers.forEach((v, k) => {
        if (k.toLowerCase() !== 'set-cookie') {
          res.setHeader(k, v);
        }
      });
      if (typeof webRes.headers.getSetCookie === 'function') {
        const setCookies = webRes.headers.getSetCookie();
        if (setCookies.length > 0) {
          res.setHeader('set-cookie', setCookies);
        }
      } else {
        const setCookie = webRes.headers.get('set-cookie');
        if (setCookie) {
          res.setHeader('set-cookie', setCookie);
        }
      }

      const arrayBuf = await webRes.arrayBuffer();
      res.end(Buffer.from(arrayBuf));
    } catch (err: unknown) {
      res.statusCode = 500;
      res.setHeader('content-type', 'application/json');
      res.end(
        JSON.stringify({
          error: {
            code: 'INTERNAL_SERVER_ERROR',
            message: (err as Error).message,
          },
        })
      );
    }
  });

  const maxRetries = requestedPort === 0 ? 5 : 1;
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(requestedPort, requestedHost, () => {
        server.removeListener('error', reject);
        resolve();
      });
    });

    const address = server.address() as AddressInfo;
    boundPort = address.port;

    if (BANNED_HOST_PORTS.has(boundPort)) {
      await new Promise<void>((res) => server.close(() => res()));
      if (attempt < maxRetries) {
        continue;
      }
      throw new Error(`Port collision with banned host benchmark port: ${boundPort}`);
    }
    if (requestedPort === 0 && boundPort <= 1024) {
      await new Promise<void>((res) => server.close(() => res()));
      if (attempt < maxRetries) {
        continue;
      }
      throw new Error(`Invalid non-ephemeral port allocated: ${boundPort}`);
    }
    break;
  }

  const url = `http://${requestedHost}:${boundPort}`;
  const uiUrl = `${url}/ui`;
  const apiUrl = `${url}${basePath}`;
  const openApiUrl = `${apiUrl}/openapi.json`;
  const catalogUrl = `${apiUrl}/catalog`;

  let isClosed = false;
  const close = async (): Promise<void> => {
    if (isClosed) return;
    isClosed = true;
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
    await mcpInstance.close();
    if (jAgentInstance) {
      await jAgentInstance.close();
    }
    if (ownedRepo) {
      ownedRepo.close();
    }
  };

  return {
    server,
    app,
    runtime,
    ports,
    mcp: mcpInstance,
    ...(jAgentInstance
      ? {
          jAgent: jAgentInstance,
          jAgentSocketPath: jAgentInstance.socketPath,
          jAgentSecret: jAgentInstance.secret,
        }
      : {}),
    port: boundPort,
    host: requestedHost,
    url,
    uiUrl,
    apiUrl,
    openApiUrl,
    catalogUrl,
    close,
  };
}
