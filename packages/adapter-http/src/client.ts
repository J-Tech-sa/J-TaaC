// SPDX-License-Identifier: Apache-2.0
/**
 * @j-tech-sa/taac-http — Typed Client Helper (createTaacClient)
 *
 * Lightweight, zero-runtime-byte typed client (`InferToolMap<TTools>`) for consuming
 * J-TaaC HTTP adapter endpoints (including SSE/NDJSON progress streaming, per-request
 * timeoutMs, & multi-tool transactions).
 * 100% isomorphic. Zero node:* imports. Compatible with browser fetch and Hono app.request.
 */

import { TaacError } from '@j-tech-sa/taac';
import type {
  AnyToolMap,
  DryRunReceipt,
  ExecutionReceipt,
  ToolProgressEvent,
  TransactionBatchStep,
  TransactionCommitReceipt,
} from '@j-tech-sa/taac';
import type {
  TaacClientOptions,
  ClientRequestOptions,
  ExecuteOptions,
  ExecuteStreamOptions,
  TransactionClientOptions,
  UndoResponse,
  TaacHttpClient,
  UntypedTaacHttpClient,
  CatalogResponse,
  CatalogQueryOptions,
} from './types.ts';

export type {
  TaacClientOptions,
  ClientRequestOptions,
  ExecuteOptions,
  ExecuteStreamOptions,
  TransactionClientOptions,
  UndoResponse,
  TaacHttpClient,
  TypedTaacHttpClient,
  UntypedTaacHttpClient,
  TaacHttpClientCommon,
  CatalogResponse,
  CatalogQueryOptions,
  CatalogToolSummary,
  HttpErrorPayload,
  HttpRecipient,
} from './types.ts';

const DEFAULT_MAX_CLIENT_RESPONSE_BYTES = 10 * 1024 * 1024;

function assertSafeToolId(toolId: string): string {
  if (typeof toolId !== 'string' || toolId.trim().length === 0) {
    throw TaacError.inputValidationFailed('toolId must be a non-empty string');
  }
  if (
    toolId === '.' ||
    toolId === '..' ||
    /[\r\n\0/\\?#]/.test(toolId) ||
    /%2f|%5c|%2e%2e/i.test(toolId)
  ) {
    throw TaacError.inputValidationFailed(`Unsafe or invalid toolId '${toolId}'`);
  }
  try {
    const decoded = decodeURIComponent(toolId);
    if (decoded === '.' || decoded === '..' || /[\r\n\0/\\?#]/.test(decoded)) {
      throw TaacError.inputValidationFailed(`Unsafe or invalid encoded toolId '${toolId}'`);
    }
  } catch (err) {
    if (err instanceof TaacError) throw err;
  }
  return toolId;
}

async function readBoundedResponseText(res: Response, maxBytes: number): Promise<string> {
  const rawCl = res.headers.get('content-length');
  if (rawCl !== null && rawCl.trim().length > 0) {
    const declared = Number(rawCl);
    if (Number.isFinite(declared) && declared > maxBytes) {
      await res.body?.cancel().catch(() => {});
      throw new TaacError(
        'ERR_PAYLOAD_TOO_LARGE',
        `HTTP response (${declared} bytes) exceeds maximum allowed size of ${maxBytes} bytes`,
        502
      );
    }
  }

  const stream = res.body;
  if (!stream) {
    const text = await res.text();
    if (new TextEncoder().encode(text).byteLength > maxBytes) {
      throw new TaacError(
        'ERR_PAYLOAD_TOO_LARGE',
        `HTTP response exceeds maximum allowed size of ${maxBytes} bytes`,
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
            `HTTP response exceeds maximum allowed size of ${maxBytes} bytes`,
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

function parseSseEventBlock(block: string): { eventType: string; data: string | undefined } {
  let eventType = 'message';
  const dataLines: string[] = [];
  for (const line of block.split('\n')) {
    if (!line || line.startsWith(':')) continue;
    if (line.startsWith('event:')) {
      let val = line.slice(6);
      if (val.startsWith(' ')) val = val.slice(1);
      eventType = val.trim();
    } else if (line.startsWith('data:')) {
      let val = line.slice(5);
      if (val.startsWith(' ')) val = val.slice(1);
      dataLines.push(val);
    } else if (line === 'data') {
      dataLines.push('');
    }
  }
  return {
    eventType,
    data: dataLines.length > 0 ? dataLines.join('\n') : undefined,
  };
}

function stripLeadingSlashes(value: string): string {
  let start = 0;
  while (start < value.length && value.charCodeAt(start) === 0x2f) {
    start++;
  }
  return start === 0 ? value : value.slice(start);
}

function stripTrailingSlashes(value: string): string {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === 0x2f) {
    end--;
  }
  return end === value.length ? value : value.slice(0, end);
}

function stripEdgeSlashes(value: string): string {
  let start = 0;
  let end = value.length;
  while (start < end && value.charCodeAt(start) === 0x2f) {
    start++;
  }
  while (end > start && value.charCodeAt(end - 1) === 0x2f) {
    end--;
  }
  return start === 0 && end === value.length ? value : value.slice(start, end);
}

/**
 * Creates a browser-safe, zero-`node:*` typed HTTP client (`TaacHttpClient<TTools>`)
 * with compile-time tool ID, input, and output receipt inference for J-TaaC HTTP endpoints.
 */
export function createTaacClient<TTools = AnyToolMap>(
  baseUrl: string,
  clientOptions?: TaacClientOptions
): TaacHttpClient<TTools> {
  const fetchFn = clientOptions?.fetch ?? globalThis.fetch.bind(globalThis);
  const cleanBase = stripTrailingSlashes(baseUrl.split(/[?#]/, 1)[0]!);
  const cleanBasePath = stripEdgeSlashes(clientOptions?.basePath ?? '/taac');
  const basePrefix = cleanBasePath ? `/${cleanBasePath}` : '';
  const pathPrefix = cleanBasePath ? `${cleanBasePath}/` : '';

  function resolveMaxResponseBytes(options?: ClientRequestOptions): number {
    const raw = options?.maxResponseBytes ?? clientOptions?.maxResponseBytes;
    return typeof raw === 'number' && Number.isFinite(raw) && raw > 0
      ? raw
      : DEFAULT_MAX_CLIENT_RESPONSE_BYTES;
  }

  function resolveUrl(path: string): string {
    const cleanPath = stripLeadingSlashes(path);
    if (!cleanBasePath) return cleanPath ? `${cleanBase}/${cleanPath}` : cleanBase;
    if (cleanBase.endsWith(basePrefix) && cleanPath.startsWith(pathPrefix)) {
      return `${cleanBase}/${cleanPath.slice(pathPrefix.length)}`;
    }
    if (!cleanBase.endsWith(basePrefix) && !cleanPath.startsWith(pathPrefix)) {
      return `${cleanBase}${basePrefix}/${cleanPath}`;
    }
    return `${cleanBase}/${cleanPath}`;
  }

  function resolveHeaders(
    reqOpts?: ClientRequestOptions,
    extra?: Record<string, string>
  ): Headers {
    const headers = new Headers();

    if (clientOptions?.headers) {
      for (const [k, v] of Object.entries(clientOptions.headers)) {
        headers.set(k.toLowerCase(), v);
      }
    }

    if (clientOptions?.tenantId) headers.set('x-tenant-id', clientOptions.tenantId);
    if (clientOptions?.callerId) headers.set('x-caller-id', clientOptions.callerId);
    if (clientOptions?.callerRole) headers.set('x-caller-role', clientOptions.callerRole);
    if (clientOptions?.recipient) headers.set('x-recipient', clientOptions.recipient);
    if (clientOptions?.sessionId) headers.set('x-session-id', clientOptions.sessionId);
    if (clientOptions?.traceparent) headers.set('traceparent', clientOptions.traceparent);

    if (reqOpts?.tenantId) headers.set('x-tenant-id', reqOpts.tenantId);
    if (reqOpts?.callerId) headers.set('x-caller-id', reqOpts.callerId);
    if (reqOpts?.callerRole) headers.set('x-caller-role', reqOpts.callerRole);
    if (reqOpts?.recipient) headers.set('x-recipient', reqOpts.recipient);
    if (reqOpts?.sessionId) headers.set('x-session-id', reqOpts.sessionId);
    if (reqOpts?.traceparent) headers.set('traceparent', reqOpts.traceparent);
    if (reqOpts?.idempotencyKey) headers.set('idempotency-key', reqOpts.idempotencyKey);
    if (reqOpts?.dryRunApprovalToken) {
      headers.set('x-dryrun-approval-token', reqOpts.dryRunApprovalToken);
    }

    if (reqOpts?.headers) {
      for (const [k, v] of Object.entries(reqOpts.headers)) {
        headers.set(k.toLowerCase(), v);
      }
    }

    if (extra) {
      for (const [k, v] of Object.entries(extra)) {
        headers.set(k.toLowerCase(), v);
      }
    }

    return headers;
  }

  function createRequestSignalScope(options?: ClientRequestOptions): {
    signal?: AbortSignal | undefined;
    isTimedOut: () => boolean;
    timeoutError: () => TaacError;
    cleanup: () => void;
  } {
    const externalSignal = options?.signal ?? clientOptions?.signal;
    const timeoutMs = options?.timeoutMs ?? clientOptions?.timeoutMs;
    const hasTimeout = typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) && timeoutMs > 0;

    if (!hasTimeout) {
      return {
        signal: externalSignal,
        isTimedOut: () => false,
        timeoutError: () => new TaacError('ERR_TIMEOUT', 'HTTP request timed out', 504),
        cleanup: () => {},
      };
    }

    const ac = new AbortController();
    let timedOut = false;
    const makeTimeoutErr = () =>
      new TaacError(
        'ERR_TIMEOUT',
        `HTTP request timed out after ${timeoutMs} ms`,
        504
      );

    let onExternalAbort: (() => void) | undefined;
    if (externalSignal) {
      if (externalSignal.aborted) {
        ac.abort(externalSignal.reason);
      } else {
        onExternalAbort = () => ac.abort(externalSignal.reason);
        externalSignal.addEventListener('abort', onExternalAbort, { once: true });
      }
    }

    const timer = setTimeout(() => {
      timedOut = true;
      ac.abort(makeTimeoutErr());
    }, timeoutMs);

    return {
      signal: ac.signal,
      isTimedOut: () => timedOut,
      timeoutError: makeTimeoutErr,
      cleanup: () => {
        clearTimeout(timer);
        if (onExternalAbort && externalSignal) {
          externalSignal.removeEventListener('abort', onExternalAbort);
          onExternalAbort = undefined;
        }
      },
    };
  }

  async function executeFetch(
    url: string,
    init: RequestInit,
    options?: ClientRequestOptions
  ): Promise<Response> {
    const scope = createRequestSignalScope(options);
    try {
      const res = await fetchFn(url, {
        ...init,
        ...(scope.signal ? { signal: scope.signal } : {}),
      });
      if (scope.isTimedOut()) {
        throw scope.timeoutError();
      }
      return res;
    } catch (err: unknown) {
      if (scope.isTimedOut()) {
        throw scope.timeoutError();
      }
      throw err;
    } finally {
      scope.cleanup();
    }
  }

  async function handleResponse<T>(res: Response, options?: ClientRequestOptions): Promise<T> {
    const maxBytes = resolveMaxResponseBytes(options);
    const rawText = await readBoundedResponseText(res, maxBytes);

    if (!res.ok) {
      let errPayload: Record<string, unknown> | null = null;
      if (rawText) {
        try {
          errPayload = JSON.parse(rawText) as Record<string, unknown>;
        } catch {
          // Fallback for non-JSON errors
        }
      }
      const errRecord = errPayload?.error as Record<string, unknown> | undefined;
      const code = (typeof errRecord?.code === 'string' && errRecord.code) || `HTTP_${res.status}`;
      const message =
        (typeof errRecord?.message === 'string' && errRecord.message) ||
        res.statusText ||
        'Request failed';
      const details = errRecord?.details;
      throw new TaacError(code, message, res.status, details);
    }

    const contentType = res.headers.get('content-type') ?? '';
    if (contentType.includes('application/json')) {
      return (rawText ? JSON.parse(rawText) : null) as T;
    }
    return rawText as unknown as T;
  }

  const client: UntypedTaacHttpClient = {
    async getCatalog(
      query?: CatalogQueryOptions | 'compact' | 'full',
      options?: ClientRequestOptions
    ) {
      const params = new URLSearchParams();
      if (typeof query === 'string') {
        params.set('mode', query);
      } else if (typeof query === 'object' && query !== null) {
        if (query.mode) params.set('mode', query.mode);
        if (query.q) params.set('q', query.q);
        if (query.maxTokens !== undefined) params.set('maxTokens', String(query.maxTokens));
        if (query.limit !== undefined) params.set('limit', String(query.limit));
      }
      const qs = params.toString();
      const url = resolveUrl(qs ? `catalog?${qs}` : 'catalog');
      const headers = resolveHeaders(options);
      const res = await executeFetch(url, { method: 'GET', headers }, options);
      return handleResponse<CatalogResponse | string>(res, options);
    },

    async listCatalog(query, options) {
      return client.getCatalog(query, options);
    },

    async getOpenApi(options) {
      const url = resolveUrl('openapi.json');
      const headers = resolveHeaders(options);
      const res = await executeFetch(url, { method: 'GET', headers }, options);
      return handleResponse<Record<string, unknown>>(res, options);
    },

    async getOpenApiSpec(options) {
      return client.getOpenApi(options);
    },

    async dryRun(toolId: string, input: any, options?: ClientRequestOptions): Promise<DryRunReceipt> {
      const safeToolId = assertSafeToolId(toolId);
      const url = resolveUrl(`tools/${encodeURIComponent(safeToolId)}/dry-run`);
      const headers = resolveHeaders(options, { 'content-type': 'application/json' });
      const res = await executeFetch(
        url,
        {
          method: 'POST',
          headers,
          body: JSON.stringify(input),
        },
        options
      );
      return handleResponse<DryRunReceipt>(res, options);
    },

    async execute(
      toolId: string,
      input: any,
      options?: ExecuteOptions
    ): Promise<ExecutionReceipt<any>> {
      const safeToolId = assertSafeToolId(toolId);
      const url = resolveUrl(`tools/${encodeURIComponent(safeToolId)}/execute`);
      const extraHeaders: Record<string, string> = { 'content-type': 'application/json' };
      if (options?.dryRunApprovalToken) {
        extraHeaders['x-dryrun-approval-token'] = options.dryRunApprovalToken;
      }
      if (options?.idempotencyKey) {
        extraHeaders['idempotency-key'] = options.idempotencyKey;
      }
      const headers = resolveHeaders(options, extraHeaders);
      const res = await executeFetch(
        url,
        {
          method: 'POST',
          headers,
          body: JSON.stringify(input),
        },
        options
      );
      return handleResponse<ExecutionReceipt<any>>(res, options);
    },

    async executeStream(
      toolId: string,
      input: any,
      options?: ExecuteStreamOptions
    ): Promise<ExecutionReceipt<any>> {
      const safeToolId = assertSafeToolId(toolId);
      const format = options?.format ?? 'ndjson';
      const url = resolveUrl(
        `tools/${encodeURIComponent(safeToolId)}/execute?stream=${encodeURIComponent(format)}`
      );
      const extraHeaders: Record<string, string> = {
        'content-type': 'application/json',
        accept: format === 'sse' ? 'text/event-stream' : 'application/x-ndjson',
      };
      if (options?.dryRunApprovalToken) {
        extraHeaders['x-dryrun-approval-token'] = options.dryRunApprovalToken;
      }
      if (options?.idempotencyKey) {
        extraHeaders['idempotency-key'] = options.idempotencyKey;
      }
      const headers = resolveHeaders(options, extraHeaders);
      const scope = createRequestSignalScope(options);
      const maxBytes = resolveMaxResponseBytes(options);

      let res: Response;
      try {
        res = await fetchFn(url, {
          method: 'POST',
          headers,
          body: JSON.stringify(input),
          ...(scope.signal ? { signal: scope.signal } : {}),
        });
      } catch (err: unknown) {
        scope.cleanup();
        if (scope.isTimedOut()) {
          throw scope.timeoutError();
        }
        throw err;
      }

      if (scope.isTimedOut()) {
        scope.cleanup();
        throw scope.timeoutError();
      }

      if (!res.ok || !res.body) {
        scope.cleanup();
        return handleResponse<ExecutionReceipt<any>>(res, options);
      }

      const rawCl = res.headers.get('content-length');
      if (rawCl !== null && rawCl.trim().length > 0) {
        const declared = Number(rawCl);
        if (Number.isFinite(declared) && declared > maxBytes) {
          scope.cleanup();
          await res.body.cancel().catch(() => {});
          throw new TaacError(
            'ERR_PAYLOAD_TOO_LARGE',
            `HTTP streaming response (${declared} bytes) exceeds maximum allowed size of ${maxBytes} bytes`,
            502
          );
        }
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let totalStreamBytes = 0;
      let finalReceipt: ExecutionReceipt<any> | undefined;
      let streamDone = false;

      const processParsedEvent = (eventType: string, payload: Record<string, any>): void => {
        if (eventType === 'progress' && payload.progress) {
          options?.onProgress?.(payload.progress as ToolProgressEvent);
        } else if (eventType === 'result' && payload.receipt) {
          finalReceipt = payload.receipt as ExecutionReceipt<any>;
        } else if (eventType === 'error' && payload.error) {
          const e = payload.error as Record<string, any>;
          throw new TaacError(
            String(e.code ?? 'ERR_EXECUTION_FAILED'),
            String(e.message ?? 'Streaming execution failed'),
            Number(e.statusCode ?? 500),
            e.details
          );
        }
      };

      const dispatchSseBlock = (block: string): void => {
        if (!block.trim()) return;
        const { eventType, data } = parseSseEventBlock(block);
        if (data !== undefined) {
          processParsedEvent(eventType, JSON.parse(data) as Record<string, any>);
        }
      };

      const drainBuffer = (flush: boolean): void => {
        buffer = flush ? buffer.replace(/\r\n/g, '\n').replace(/\r/g, '\n') : buffer.replace(/\r\n/g, '\n');
        if (format === 'sse') {
          let sepIdx: number;
          while ((sepIdx = buffer.indexOf('\n\n')) !== -1) {
            const block = buffer.slice(0, sepIdx);
            buffer = buffer.slice(sepIdx + 2);
            dispatchSseBlock(block);
          }
          if (flush && buffer.trim()) {
            const tail = buffer;
            buffer = '';
            dispatchSseBlock(tail);
          }
        } else {
          let nlIdx: number;
          while ((nlIdx = buffer.indexOf('\n')) !== -1) {
            const line = buffer.slice(0, nlIdx).trim();
            buffer = buffer.slice(nlIdx + 1);
            if (!line) continue;
            const parsed = JSON.parse(line) as Record<string, any>;
            processParsedEvent(String(parsed.type ?? ''), parsed);
          }
          if (flush && buffer.trim()) {
            const parsed = JSON.parse(buffer.trim()) as Record<string, any>;
            buffer = '';
            processParsedEvent(String(parsed.type ?? ''), parsed);
          }
        }
      };

      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) {
            streamDone = true;
            buffer += decoder.decode();
            drainBuffer(true);
            break;
          }
          if (value && value.byteLength > 0) {
            totalStreamBytes += value.byteLength;
            if (totalStreamBytes > maxBytes) {
              throw new TaacError(
                'ERR_PAYLOAD_TOO_LARGE',
                `HTTP streaming response exceeds maximum allowed size of ${maxBytes} bytes`,
                502
              );
            }
          }
          buffer += decoder.decode(value, { stream: true });
          drainBuffer(false);
        }
      } catch (err: unknown) {
        if (scope.isTimedOut()) {
          throw scope.timeoutError();
        }
        throw err;
      } finally {
        scope.cleanup();
        if (!streamDone) {
          await reader.cancel().catch(() => {});
        }
        reader.releaseLock();
      }

      if (!finalReceipt) {
        throw TaacError.aborted('HTTP stream terminated without a final ExecutionReceipt');
      }
      return finalReceipt;
    },

    async executeTransaction(
      steps: readonly TransactionBatchStep[],
      options?: TransactionClientOptions
    ): Promise<TransactionCommitReceipt<readonly ExecutionReceipt<any>[]>> {
      const url = resolveUrl('transactions');
      const extraHeaders: Record<string, string> = { 'content-type': 'application/json' };
      if (options?.idempotencyKey) {
        extraHeaders['idempotency-key'] = options.idempotencyKey;
      }
      const headers = resolveHeaders(options, extraHeaders);
      const res = await executeFetch(
        url,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({
            steps,
            ...(options?.allowIrreversibleSteps !== undefined
              ? { allowIrreversibleSteps: options.allowIrreversibleSteps }
              : {}),
            ...(options?.autoDryRun !== undefined ? { autoDryRun: options.autoDryRun } : {}),
          }),
        },
        options
      );
      return handleResponse<TransactionCommitReceipt<readonly ExecutionReceipt<any>[]>>(res, options);
    },

    async undo(undoToken: string, options?: ClientRequestOptions & { toolId?: string }) {
      const path =
        options?.toolId !== undefined
          ? `tools/${encodeURIComponent(assertSafeToolId(options.toolId))}/undo`
          : 'undo';
      const url = resolveUrl(path);
      const headers = resolveHeaders(options, { 'content-type': 'application/json' });
      const res = await executeFetch(
        url,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({ undoToken }),
        },
        options
      );
      return handleResponse<UndoResponse>(res, options);
    },
  };

  return client as unknown as TaacHttpClient<TTools>;
}
