/**
 * J-Tech Tools-as-a-Core (J-TaaC) — ZATCA Invoice Slice
 * REST & OpenAPI 3.1 Wire Surface
 *
 * Mounts @j-tech-sa/taac-http on ephemeral 127.0.0.1:0
 * Guarantees zero host benchmark collision (BANNED_HOST_PORTS).
 */

import crypto from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { Hono } from 'hono';
import {
  type Runtime,
  type UndoLedger,
  InMemoryUndoLedger,
  PiiSessionVault,
} from '@j-tech-sa/taac';
import {
  createHttpAdapter,
  type HttpAdapterOptions,
} from '@j-tech-sa/taac-http';
import type { SlicePorts } from '../ports/interfaces.ts';
import { createZatcaRuntime } from '../registry.ts';

/**
 * Host workstation benchmark ports that must NEVER be bound by any test or adapter.
 */
export const BANNED_HOST_PORTS = new Set<number>([
  4455, 4456, 4500,
  43160, 43161, 43162, 43163, 43164, 43165,
  43166, 43167, 43168, 43169, 43170, 43171,
]);

/**
 * Options for configuring and starting the ZATCA HTTP server.
 */
export interface ZatcaHttpServerOptions extends HttpAdapterOptions {
  /** Port to listen on. Defaults to 0 (kernel-assigned ephemeral port) */
  port?: number;
  /** Host to bind. Defaults to '127.0.0.1' */
  host?: string;
  /** Optional pre-configured Runtime instance */
  runtime?: Runtime;
  /** Optional domain ports implementation (e.g. SqliteSliceRepository) */
  ports?: SlicePorts;
  /** Optional UndoLedger instance (defaults to InMemoryUndoLedger) */
  undoLedger?: UndoLedger;
  /** Optional PiiSessionVault instance */
  piiVault?: PiiSessionVault;
  /** Optional cryptographic secret (>= 32 chars/bytes; defaults to CSPRNG 32 bytes) */
  systemSecret?: string | Uint8Array | undefined;
  /** Explicit opt-in to trust unverified dev claim headers (defaults to false / fail-closed) */
  allowUnverifiedClaimsForDev?: boolean | undefined;
  /** Maximum request body size in bytes (defaults to 1 MB = 1,048,576 bytes) */
  maxBodyBytes?: number | undefined;
}

/**
 * Running instance of the ZATCA HTTP server with lifecycle controls.
 */
export interface ZatcaHttpServerInstance {
  server: http.Server;
  app: Hono;
  runtime: Runtime;
  port: number;
  host: string;
  baseUrl: string;
  apiUrl: string;
  close: () => Promise<void>;
}

export interface ZatcaHttpAppOptions extends HttpAdapterOptions {
  surfaces?: string[];
  ports?: SlicePorts;
  allowUnverifiedClaimsForDev?: boolean | undefined;
}

/**
 * Creates the Hono application exposing the ZATCA HTTP / REST surface.
 */
export function createZatcaHttpApp(runtime: Runtime, options?: ZatcaHttpAppOptions): Hono {
  const basePath = options?.basePath ?? '/taac';

  const explicitPortOverride =
    options?.ports && options.ports !== runtime.ports ? options.ports : undefined;

  const app = createHttpAdapter(runtime, {
    basePath,
    openApiTitle: 'ZATCA Phase-2 Invoicing API',
    openApiVersion: '1.0.0',
    defaultTenantId: 'tenant-sa-01',
    defaultCallerRole: 'user',
    ...options,
    contextFactory: async (c) => {
      const custom = options?.contextFactory ? await options.contextFactory(c) : {};
      return {
        ...(explicitPortOverride ? { ports: explicitPortOverride } : {}),
        ...custom,
      };
    },
  });

  // Health check endpoint
  app.get('/health', (c) => {
    const tools = runtime.registry?.listTools() ?? [];
    return c.json({
      status: 'ok',
      surfaces: options?.surfaces ?? ['http'],
      toolsCount: tools.length,
    });
  });

  return app;
}

/**
 * Starts a native Node.js HTTP server bridging to the Hono REST application
 * bound strictly to an ephemeral kernel-assigned port (127.0.0.1:0).
 */
export async function startZatcaHttpServer(
  options?: ZatcaHttpServerOptions
): Promise<ZatcaHttpServerInstance> {
  const systemSecret = options?.systemSecret ?? crypto.randomBytes(32).toString('hex');
  const undoLedger = options?.undoLedger ?? new InMemoryUndoLedger();
  const piiVault =
    options?.piiVault ?? new PiiSessionVault(crypto.randomBytes(32).toString('hex'));

  const runtime =
    options?.runtime ??
    (await createZatcaRuntime({
      ...(options?.ports ? { ports: options.ports } : {}),
      undoLedger,
      piiVault,
      systemSecret,
    }));
  const app = createZatcaHttpApp(runtime, options);

  const requestedHost = options?.host ?? '127.0.0.1';
  const requestedPort = options?.port ?? 0;
  const maxBodyBytes = options?.maxBodyBytes ?? 1024 * 1024;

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
        res.setHeader(k, v);
      });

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
  let boundPort = 0;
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

  const rawBasePath = options?.basePath ?? '/taac';
  let basePathEnd = rawBasePath.length;
  while (basePathEnd > 0 && rawBasePath.charCodeAt(basePathEnd - 1) === 0x2f) {
    basePathEnd--;
  }
  const basePath = basePathEnd === rawBasePath.length ? rawBasePath : rawBasePath.slice(0, basePathEnd);
  const baseUrl = `http://${requestedHost}:${boundPort}`;
  const apiUrl = `${baseUrl}${basePath}`;

  let isClosed = false;
  const close = async (): Promise<void> => {
    if (isClosed) return;
    isClosed = true;
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  };

  return {
    server,
    app,
    runtime,
    port: boundPort,
    host: requestedHost,
    baseUrl,
    apiUrl,
    close,
  };
}
