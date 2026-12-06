// SPDX-License-Identifier: Apache-2.0
/**
 * @j-tech-sa/taac-mcp — Streamable HTTP Transport Gateway (< 200 LOC)
 *
 * Mounts @modelcontextprotocol/sdk WebStandardStreamableHTTPServerTransport
 * onto any Web Standard fetch handler or Hono router (`0` extra dependencies),
 * enforcing DNS rebinding protection (403), AsyncLocalStorage request isolation,
 * ephemeral CallerCredentialsPort, session-owner binding (403), unref() idle reaping, and 413 caps.
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import type { Runtime } from '@j-tech-sa/taac';
import { createMcpAdapter } from './adapter.ts';
import { buildScopedMcpAdapterOptions, ensureGlobalWebCrypto, generateCsprngId, jsonRpcErrorResponse, readBoundedMcpRequestBody, resolveMcpHttpSessionOwner, validateMcpHttpHeaders, warnIfMcpDevClaimsInProduction, wrapMcpSseCleanup, type ActiveMcpHttpRequestState } from './tools.ts';
import type { HonoMountableLike, McpAdapter, McpStreamableHttpGateway, McpStreamableHttpHandler, McpStreamableHttpOptions } from './types.ts';
interface ActiveMcpHttpSession {
  adapter: McpAdapter;
  transport: WebStandardStreamableHTTPServerTransport;
  ownerKey: string;
  expiresAtMs: number;
}
const DEFAULT_SESSION_TTL_MS = 1_800_000;

/** Creates a stateful or stateless Streamable HTTP MCP gateway with DNS rebinding protection, session ownership binding, and 413 body limits. */
export function createMcpStreamableHttpGateway(runtime: Runtime<any>, options?: McpStreamableHttpOptions): McpStreamableHttpGateway {
  warnIfMcpDevClaimsInProduction(options?.adapterOptions, true);
  const stateful = options?.stateful !== false;
  const keepAliveMs = options?.keepAliveMs ?? 0;
  const maxSessions = Math.max(1, options?.maxSessions ?? 1024);
  const sessionTtlMs = Math.max(1, options?.sessionTtlMs ?? DEFAULT_SESSION_TTL_MS);
  const sweepIntervalMs = Math.max(10, options?.idleSweepIntervalMs ?? Math.min(sessionTtlMs, 60_000));
  const sessionIdGen = options?.sessionIdGenerator ?? (() => generateCsprngId('mcp-http'));
  const sessions = new Map<string, ActiveMcpHttpSession>();
  const statelessAdapters = new Set<McpAdapter>();
  const reqStorage = new AsyncLocalStorage<ActiveMcpHttpRequestState>();
  let idleSweepTimer: ReturnType<typeof setInterval> | undefined;

  function stopIdleSweepTimer(): void {
    if (idleSweepTimer !== undefined) { clearInterval(idleSweepTimer); idleSweepTimer = undefined; }
  }
  function pruneExpiredSessionsSync(now = Date.now()): McpAdapter[] {
    const expired: McpAdapter[] = [];
    for (const [sid, entry] of sessions.entries()) {
      if (now > entry.expiresAtMs) { sessions.delete(sid); expired.push(entry.adapter); } else break;
    }
    if (sessions.size === 0) stopIdleSweepTimer();
    return expired;
  }
  function ensureIdleSweepTimer(): void {
    if (!stateful || idleSweepTimer !== undefined || sessions.size === 0) return;
    idleSweepTimer = setInterval(() => {
      const expired = pruneExpiredSessionsSync(Date.now());
      if (expired.length > 0) void Promise.allSettled(expired.map((a) => a.close()));
    }, sweepIntervalMs);
    (idleSweepTimer as { unref?: () => void }).unref?.();
  }

  async function handleStateless(req: Request): Promise<Response> {
    const { reqContext, reqCredentials } = await resolveMcpHttpSessionOwner(req, options);
    const reqState: ActiveMcpHttpRequestState = { req, cached: reqContext, creds: reqCredentials };
    const adapter = createMcpAdapter(runtime, buildScopedMcpAdapterOptions(options, () => reqStorage.getStore() ?? {}));
    const transport = new WebStandardStreamableHTTPServerTransport({
      enableJsonResponse: options?.enableJsonResponse ?? true,
      keepAliveMs,
    });
    await adapter.connect(transport);
    let closed = false;
    const closeOnce = async (): Promise<void> => {
      if (closed) return;
      closed = true;
      statelessAdapters.delete(adapter);
      req.signal?.removeEventListener('abort', onAbort);
      await Promise.allSettled([adapter.close()]);
    };
    const onAbort = (): void => { void closeOnce(); };
    statelessAdapters.add(adapter);
    req.signal?.addEventListener('abort', onAbort, { once: true });
    try {
      const res = await reqStorage.run(reqState, () => transport.handleRequest(req));
      const isSse = Boolean(res.headers.get('content-type')?.includes('text/event-stream'));
      if (options?.enableJsonResponse !== false || !isSse || !res.body || req.signal?.aborted) {
        await closeOnce();
        return res;
      }
      return wrapMcpSseCleanup(res, closeOnce);
    } catch (err) { await closeOnce(); throw err; }
  }

  async function handleStateful(req: Request): Promise<Response> {
    const now = Date.now();
    const preEvicted = pruneExpiredSessionsSync(now);
    if (preEvicted.length > 0) await Promise.allSettled(preEvicted.map((a) => a.close()));
    const { ownerKey, reqContext, reqCredentials } = await resolveMcpHttpSessionOwner(req, options);
    const requestedSessionId = req.headers.get('mcp-session-id');

    if (requestedSessionId) {
      const existing = sessions.get(requestedSessionId);
      if (!existing) return jsonRpcErrorResponse(404, -32001, 'Session not found');
      if (now > existing.expiresAtMs) {
        sessions.delete(requestedSessionId);
        if (sessions.size === 0) stopIdleSweepTimer();
        await existing.adapter.close().catch(() => {});
        return jsonRpcErrorResponse(404, -32001, 'Session not found');
      }
      if (existing.ownerKey !== ownerKey) {
        return jsonRpcErrorResponse(403, -32003, 'ERR_RBAC_DENIED: Cross-tenant or cross-caller session access denied');
      }
      existing.expiresAtMs = Date.now() + sessionTtlMs;
      sessions.delete(requestedSessionId);
      sessions.set(requestedSessionId, existing);
      const response = await reqStorage.run({ req, cached: reqContext, creds: reqCredentials }, () => existing.transport.handleRequest(req));
      if (req.method.toUpperCase() === 'DELETE' && response.ok) {
        sessions.delete(requestedSessionId);
        if (sessions.size === 0) stopIdleSweepTimer();
        await existing.adapter.close();
      }
      return response;
    }

    let registeredSessionId: string | undefined;
    let evictedAdapters: McpAdapter[] = [];
    const adapterRef = createMcpAdapter(runtime, buildScopedMcpAdapterOptions(options, () => reqStorage.getStore() ?? {}));
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: sessionIdGen,
      enableJsonResponse: options?.enableJsonResponse ?? false,
      keepAliveMs,
      onsessioninitialized: (sid: string) => {
        registeredSessionId = sid;
        evictedAdapters.push(...pruneExpiredSessionsSync(Date.now()));
        while (sessions.size >= maxSessions) {
          const oldestKey = sessions.keys().next().value;
          if (oldestKey === undefined) break;
          const evicted = sessions.get(oldestKey);
          sessions.delete(oldestKey);
          if (evicted) evictedAdapters.push(evicted.adapter);
        }
        sessions.set(sid, { adapter: adapterRef, transport, ownerKey, expiresAtMs: Date.now() + sessionTtlMs });
        ensureIdleSweepTimer();
      },
      onsessionclosed: async (sid: string) => {
        const closed = sessions.get(sid);
        sessions.delete(sid);
        if (sessions.size === 0) stopIdleSweepTimer();
        if (closed) await closed.adapter.close();
      },
    });

    try {
      await adapterRef.connect(transport);
      return await reqStorage.run({ req, cached: reqContext, creds: reqCredentials }, () => transport.handleRequest(req));
    } finally {
      const toClose = evictedAdapters;
      evictedAdapters = [];
      await Promise.allSettled(toClose.map((a) => a.close()));
      if (!registeredSessionId) await adapterRef.close().catch(() => {});
    }
  }

  const closeAll = async (): Promise<void> => {
    stopIdleSweepTimer();
    const active = [...Array.from(sessions.values(), (e) => e.adapter), ...statelessAdapters];
    sessions.clear();
    statelessAdapters.clear();
    await Promise.allSettled(active.map((a) => a.close()));
  };

  return {
    get activeSessionCount(): number {
      const expired = pruneExpiredSessionsSync(Date.now());
      if (expired.length > 0) void Promise.allSettled(expired.map((a) => a.close()));
      return sessions.size + statelessAdapters.size;
    },
    async handleRequest(rawReq: Request): Promise<Response> {
      const headerErr = validateMcpHttpHeaders(rawReq, options);
      if (headerErr) return headerErr;
      ensureGlobalWebCrypto();
      const bounded = await readBoundedMcpRequestBody(rawReq, options?.maxBodyBytes);
      return bounded.ok ? (stateful ? handleStateful(bounded.req) : handleStateless(bounded.req)) : bounded.response;
    },
    closeAll,
    close: closeAll,
    stop: closeAll,
  };
}

/** Creates a Web Standard `(req: Request) => Promise<Response>` Streamable HTTP MCP handler with attached `gateway` lifecycle controls. */
export function createMcpStreamableHttpHandler(runtime: Runtime<any>, options?: McpStreamableHttpOptions): McpStreamableHttpHandler {
  const gateway = createMcpStreamableHttpGateway(runtime, options);
  const handler = (req: Request): Promise<Response> => gateway.handleRequest(req);
  return Object.assign(handler, { gateway, closeAll: () => gateway.closeAll(), close: () => gateway.close(), stop: () => gateway.stop() });
}
/** Mounts a Streamable HTTP MCP gateway onto a Hono-compatible router at `options.path` (default: `'/mcp'`). */
export function mountMcpStreamableHttp(app: HonoMountableLike, runtime: Runtime<any>, options?: McpStreamableHttpOptions): McpStreamableHttpGateway {
  const gateway = createMcpStreamableHttpGateway(runtime, options);
  app.all(options?.path ?? '/mcp', (c) => gateway.handleRequest(c.req.raw));
  return gateway;
}
