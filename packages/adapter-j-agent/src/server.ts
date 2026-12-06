// SPDX-License-Identifier: Apache-2.0
/**
 * J-Tech Tools-as-a-Core (J-TaaC) — Scale 2 Resident UDS Server
 *
 * Implements Mode 0660 Unix Domain Socket server with chunk-list NDJSON (\n) streaming framing,
 * per-UID 0700 runtime directory & symlink hardening, stale socket detection with 1000 ms
 * probe timeout, DoS buffer size protection, and clean teardown.
 */

import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import {
  PiiSessionVault,
  TaacError,
  TAAC_ERROR_CODES,
  scrubCredentialsFromString,
  scrubFreeTextPii,
  type InferToolMap,
  type Runtime,
} from '@j-tech-sa/taac';
import type {
  CompatibleResidentIpcMessage,
  ResidentIpcResponse,
  ResidentServerOptions,
} from './types.ts';
import { NonceReplayCache } from './session.ts';
import {
  dispatchResidentMessage,
  normalizeResidentMessage,
  type DispatchContext,
} from './dispatch.ts';

const SOCKET_APP_ID_REGEX = /^[a-zA-Z0-9_-]+$/;
const STALE_PROBE_TIMEOUT_MS = 1_000;
/**
 * Minimum permitted `maxMessageBytes` threshold enforced on Resident UDS frames (1,024 bytes).
 */
export const MIN_MESSAGE_BYTES = 1024;

/**
 * Default maximum allowed NDJSON frame size in bytes (4 MB DoS guard).
 */
export const DEFAULT_MAX_MESSAGE_BYTES = 4 * 1024 * 1024;

/**
 * Default maximum concurrent active UDS socket connections accepted by `ResidentServer` (128).
 */
export const DEFAULT_MAX_CONNECTIONS = 128;

/**
 * Default idle timeout in milliseconds before `ResidentServer` closes an inactive socket (60,000 ms).
 */
export const DEFAULT_SOCKET_IDLE_TIMEOUT_MS = 60_000;

/**
 * Default graceful shutdown drain timeout in milliseconds for in-flight UDS frames (5,000 ms).
 */
export const DEFAULT_STOP_DRAIN_TIMEOUT_MS = 5_000;

/**
 * Default client IPC request timeout in milliseconds (5,000 ms).
 */
export const DEFAULT_CLIENT_TIMEOUT_MS = 5_000;
const MAX_NODE_TIMER_MS = 2_147_483_647;

/**
 * Returns `true` if `socketPath` is a valid Windows named pipe path (`\\\\.\\pipe\\...`) without traversal segments.
 */
export function isWindowsNamedPipePath(socketPath: string): boolean {
  return (
    typeof socketPath === 'string' &&
    /^\\\\\.\\pipe\\[^\0]+$/i.test(socketPath) &&
    !socketPath.endsWith('\\') &&
    !socketPath.includes('..')
  );
}

/**
 * Validates `maxMessageBytes` as a finite integer >= `MIN_MESSAGE_BYTES`, defaulting to `DEFAULT_MAX_MESSAGE_BYTES`.
 */
export function validateMaxMessageBytes(value: number | undefined): number {
  if (value === undefined) {
    return DEFAULT_MAX_MESSAGE_BYTES;
  }
  if (
    typeof value !== 'number' ||
    !Number.isFinite(value) ||
    !Number.isInteger(value) ||
    value < MIN_MESSAGE_BYTES
  ) {
    throw new TaacError(
      TAAC_ERROR_CODES.ERR_INPUT_VALIDATION_FAILED,
      `Invalid maxMessageBytes (${String(value)}): must be a finite integer >= ${MIN_MESSAGE_BYTES}`,
      400
    );
  }
  return value;
}

/**
 * Validates a positive finite timer value in milliseconds within Node.js timer bounds.
 */
export function validateTimeoutMs(
  value: number | undefined,
  fieldName = 'timeoutMs',
  defaultValue = DEFAULT_CLIENT_TIMEOUT_MS
): number {
  if (value === undefined) {
    return defaultValue;
  }
  if (
    typeof value !== 'number' ||
    !Number.isFinite(value) ||
    value <= 0 ||
    value > MAX_NODE_TIMER_MS
  ) {
    throw new TaacError(
      TAAC_ERROR_CODES.ERR_INPUT_VALIDATION_FAILED,
      `Invalid ${fieldName} (${String(value)}): must be a finite positive number <= ${MAX_NODE_TIMER_MS}`,
      400
    );
  }
  return value;
}

/**
 * Validates `maxConnections` as a finite integer >= 1, defaulting to `DEFAULT_MAX_CONNECTIONS`.
 */
export function validateMaxConnections(value: number | undefined): number {
  if (value === undefined) {
    return DEFAULT_MAX_CONNECTIONS;
  }
  if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isInteger(value) || value < 1) {
    throw new TaacError(
      TAAC_ERROR_CODES.ERR_INPUT_VALIDATION_FAILED,
      `Invalid maxConnections (${String(value)}): must be a finite positive integer >= 1`,
      400
    );
  }
  return value;
}

/**
 * Validates that a Unix domain socket path or Windows named pipe path is well-formed and within platform `sun_path` byte limits.
 */
export function validateSocketPathForPlatform(
  socketPath: string,
  platform: NodeJS.Platform = process.platform
): void {
  if (!socketPath || typeof socketPath !== 'string' || socketPath.trim().length === 0 || socketPath.includes('\0')) {
    throw new TaacError(
      'ERR_INVALID_HOST_ID',
      'Invalid socketPath: must be a non-empty string without null bytes',
      400
    );
  }

  if (platform === 'win32') {
    if (!isWindowsNamedPipePath(socketPath)) {
      throw new TaacError(
        'ERR_INVALID_HOST_ID',
        `Invalid Windows socketPath '${socketPath}': expected a Windows named pipe (\\\\.\\pipe\\...)`,
        400
      );
    }
    return;
  }

  if (isWindowsNamedPipePath(socketPath)) {
    throw new TaacError(
      'ERR_INVALID_HOST_ID',
      `Windows named pipe path '${socketPath}' is not supported on platform '${platform}'`,
      400
    );
  }

  const byteLen = Buffer.byteLength(socketPath, 'utf8');
  const maxSunPathBytes = platform === 'linux' ? 107 : 103;
  if (byteLen > maxSunPathBytes) {
    throw new TaacError(
      'ERR_INVALID_HOST_ID',
      `UDS socket path exceeds ${platform} sun_path limit (${byteLen} > ${maxSunPathBytes} bytes): '${socketPath}'`,
      400
    );
  }
}

function getFallbackRuntimeDir(platform: NodeJS.Platform = process.platform): string {
  if (platform === 'win32') {
    return '\\\\.\\pipe';
  }
  const uid = typeof process.getuid === 'function' ? process.getuid() : 'default';
  return `/tmp/j-taac-${uid}`;
}

function resolveRuntimeBaseDir(
  runtimeDir?: string,
  platform: NodeJS.Platform = process.platform
): string {
  const explicit = runtimeDir || process.env.XDG_RUNTIME_DIR;
  if (explicit) {
    let end = explicit.length;
    while (end > 0) {
      const code = explicit.charCodeAt(end - 1);
      if (code !== 0x2f && code !== 0x5c) break;
      end--;
    }
    const stripped = end === explicit.length ? explicit : explicit.slice(0, end);
    return stripped || (platform === 'win32' ? '\\\\.\\pipe' : '/tmp');
  }
  return getFallbackRuntimeDir(platform);
}

/**
 * Resolves the forward J-TaaC application UDS socket path:
 * `${runtimeDir || process.env.XDG_RUNTIME_DIR || '/tmp/j-taac-<uid>'}/j-taac-app-${appId}.sock`.
 * Validates `appId` strictly against `/^[a-zA-Z0-9_-]+$/`, failing closed with `400 ERR_INVALID_HOST_ID`.
 */
export function resolveTaacAppSocketPath(appId: string, runtimeDir?: string): string {
  const rawAppId: unknown = appId;
  let appIdDisplay: string;
  try {
    appIdDisplay = typeof rawAppId === 'symbol' ? rawAppId.toString() : String(rawAppId);
  } catch {
    appIdDisplay = typeof rawAppId;
  }

  if (!appId || typeof appId !== 'string' || !SOCKET_APP_ID_REGEX.test(appId)) {
    throw new TaacError(
      'ERR_INVALID_HOST_ID',
      `Invalid appId "${appIdDisplay}": must be a non-empty alphanumeric string matching /^[a-zA-Z0-9_-]+$/ without path traversal or separators`,
      400
    );
  }

  const baseDir = resolveRuntimeBaseDir(runtimeDir);
  if (baseDir.startsWith('\\\\.\\pipe')) {
    return `${baseDir}\\j-taac-app-${appId}`;
  }
  return `${baseDir}/j-taac-app-${appId}.sock`;
}

/**
 * Resolves the reverse J-Agent Resident host specialist UDS socket path:
 * `${runtimeDir || process.env.XDG_RUNTIME_DIR || '/tmp/j-taac-<uid>'}/j-agent-resident.sock`.
 */
export function resolveJAgentResidentSocketPath(runtimeDir?: string): string {
  const baseDir = resolveRuntimeBaseDir(runtimeDir);
  if (baseDir.startsWith('\\\\.\\pipe')) {
    return `${baseDir}\\j-agent-resident`;
  }
  return `${baseDir}/j-agent-resident.sock`;
}

/**
 * Default reverse J-Agent Resident specialist socket path for the current runtime environment.
 */
export const DEFAULT_SOCKET_PATH = resolveJAgentResidentSocketPath();

/**
 * Alias for `DEFAULT_SOCKET_PATH` pointing to the reverse J-Agent Resident specialist socket path.
 */
export const DEFAULT_J_AGENT_RESIDENT_SOCKET_PATH = DEFAULT_SOCKET_PATH;

/**
 * Default forward J-TaaC application UDS socket path (`appId = 'default'`).
 */
export const DEFAULT_TAAC_APP_SOCKET_PATH = resolveTaacAppSocketPath('default');

/**
 * Mode `0660` Unix Domain Socket (and Windows named pipe) IPC server exposing a governed J-TaaC `Runtime` to J-Agent.
 */
export class ResidentServer<TTools = any> {
  /** Phantom type carrier enabling `InferToolMap<typeof server>`. */
  declare readonly __toolMap?: InferToolMap<TTools> | undefined;
  private server: net.Server | null = null;
  private readonly options: ResidentServerOptions<any>;
  private readonly socketPath: string;
  private readonly maxMessageBytes: number;
  private readonly maxConnections: number;
  private readonly socketIdleTimeoutMs: number;
  private readonly stopDrainTimeoutMs: number;
  private readonly nonceCache: NonceReplayCache;
  private readonly fallbackPiiVault: PiiSessionVault;
  private readonly activeSockets = new Set<net.Socket>();
  private readonly inFlightFrames = new Set<Promise<void>>();
  private isListening = false;
  private isDraining = false;
  private stopPromise: Promise<void> | null = null;

  /**
   * Initializes a `ResidentServer` bound to `options.socketPath` (or `resolveTaacAppSocketPath(options.appId ?? 'default')`).
   */
  constructor(options: ResidentServerOptions<TTools>) {
    this.options = options as unknown as ResidentServerOptions<any>;
    const defaultAppSocketPath = resolveTaacAppSocketPath(
      options.appId ?? 'default',
      options.runtimeDir
    );
    this.socketPath = options.socketPath ?? defaultAppSocketPath;
    this.maxMessageBytes = validateMaxMessageBytes(options.maxMessageBytes);
    this.maxConnections = validateMaxConnections(options.maxConnections);
    this.socketIdleTimeoutMs = validateTimeoutMs(
      options.socketIdleTimeoutMs,
      'socketIdleTimeoutMs',
      DEFAULT_SOCKET_IDLE_TIMEOUT_MS
    );
    this.stopDrainTimeoutMs = validateTimeoutMs(
      options.stopDrainTimeoutMs,
      'stopDrainTimeoutMs',
      DEFAULT_STOP_DRAIN_TIMEOUT_MS
    );
    this.nonceCache = new NonceReplayCache(options.nonceCacheCapacity ?? 10_000);
    this.fallbackPiiVault = options.piiVault ?? new PiiSessionVault(options.secret);
  }

  /**
   * Configured UDS socket path or Windows named pipe path for this server instance.
   */
  get path(): string {
    return this.socketPath;
  }

  /**
   * Indicates whether the underlying socket server is currently bound and listening.
   */
  get listening(): boolean {
    return this.isListening;
  }

  private ensureParentRuntimeDirectory(socketPath: string): void {
    const parentDir = path.dirname(socketPath);
    const fallbackDir = getFallbackRuntimeDir();

    if (!fs.existsSync(parentDir)) {
      fs.mkdirSync(parentDir, { recursive: true, mode: 0o700 });
      if (process.platform !== 'win32') {
        fs.chmodSync(parentDir, 0o700);
      }
      return;
    }

    const parentStat = fs.lstatSync(parentDir);
    if (parentStat.isSymbolicLink() || !parentStat.isDirectory()) {
      throw new TaacError(
        'ERR_INVALID_HOST_ID',
        `Refusing to bind socket inside symlink or non-directory parent '${parentDir}'`,
        400
      );
    }

    if (parentDir === fallbackDir && process.platform !== 'win32') {
      if (typeof process.getuid === 'function' && parentStat.uid !== process.getuid()) {
        throw new TaacError(
          'ERR_INVALID_HOST_ID',
          `Fallback runtime directory '${parentDir}' is not owned by the current UID`,
          403
        );
      }
      fs.chmodSync(parentDir, 0o700);
    }
  }

  /**
   * Probes for a stale socket and starts the Mode 0660 UDS server (or Windows named pipe).
   */
  async start(): Promise<void> {
    if (this.isListening) {
      return;
    }

    validateSocketPathForPlatform(this.socketPath);
    const isPipe = isWindowsNamedPipePath(this.socketPath);

    if (!isPipe) {
      // 1. Lazily ensure parent directory exists, is not a symlink, and has secure 0700 permissions
      this.ensureParentRuntimeDirectory(this.socketPath);

      // 2. Stale Socket Detection & Recovery (with 1000 ms probe timeout & strict stat.isSocket() check)
      await this.recoverStaleSocket(this.socketPath);
    }

    const dispatchContext: DispatchContext = {
      runtime: this.options.runtime,
      secret: this.options.secret,
      previousSecrets: this.options.previousSecrets,
      toolRouter: this.options.toolRouter,
      nonceCache: this.nonceCache,
      clockSkewToleranceMs: this.options.clockSkewToleranceMs,
      maxTtlMs: this.options.maxTtlMs,
      piiVault: this.options.piiVault ?? this.options.runtime.piiVault ?? this.fallbackPiiVault,
      contextOverrides: this.options.contextOverrides,
      allowedCredentialHeaders: this.options.allowedCredentialHeaders,
      allowFrameCallerCredentials: this.options.allowFrameCallerCredentials,
      allowCookieForwarding: this.options.allowCookieForwarding,
    };

    return new Promise((resolve, reject) => {
      const server = net.createServer((socket) => {
        this.handleConnection(socket, dispatchContext);
      });

      const prevUmask =
        !isPipe && typeof process.umask === 'function' ? process.umask(0o117) : undefined;
      let umaskRestored = false;
      let settled = false;
      const restoreUmask = () => {
        if (!umaskRestored && prevUmask !== undefined && typeof process.umask === 'function') {
          umaskRestored = true;
          process.umask(prevUmask);
        }
      };
      const closeFailedServer = () => {
        try {
          server.close();
        } catch {
          // Best-effort cleanup of failed net.Server instance
        }
        if (this.server === server) {
          this.server = null;
        }
      };
      const failStart = (err: unknown) => {
        restoreUmask();
        closeFailedServer();
        if (!settled) {
          settled = true;
          reject(err);
        }
      };

      server.on('error', (err: NodeJS.ErrnoException) => {
        if (!this.isListening) {
          failStart(err);
        }
      });

      try {
        server.listen(this.socketPath, () => {
          restoreUmask();
          try {
            if (!isPipe) {
              const sockStat = fs.lstatSync(this.socketPath);
              if (sockStat.isSymbolicLink() || !sockStat.isSocket()) {
                throw new TaacError(
                  'ERR_INVALID_HOST_ID',
                  `Bound path '${this.socketPath}' is not a valid Unix domain socket`,
                  400
                );
              }
              // 3. Set file permissions strictly to Mode 0660 (rw-rw----)
              fs.chmodSync(this.socketPath, 0o660);
            }
            this.server = server;
            this.isListening = true;
            this.isDraining = false;
            if (!settled) {
              settled = true;
              resolve();
            }
          } catch (err) {
            this.cleanupSocketFile();
            failStart(err);
          }
        });
      } catch (err) {
        failStart(err);
      }
    });
  }

  private scrubFallbackErrorMessage(
    err: unknown,
    parsedMessage: CompatibleResidentIpcMessage | undefined,
    dispatchContext: DispatchContext
  ): string {
    try {
      const rawMsg = err instanceof Error ? err.message : String(err);
      const vault = dispatchContext.piiVault ?? this.fallbackPiiVault;
      let safeMsg = scrubFreeTextPii(rawMsg, vault, 'uds');

      const secretStrings: string[] = [];
      const collectRawSecret = (candidate: string | Uint8Array | undefined) => {
        if (typeof candidate === 'string' && candidate.length > 0) {
          secretStrings.push(candidate);
        } else if (candidate instanceof Uint8Array && candidate.byteLength > 0) {
          secretStrings.push(Buffer.from(candidate).toString('utf8'));
        }
      };
      collectRawSecret(this.options.secret);
      if (Array.isArray(this.options.previousSecrets)) {
        for (const prev of this.options.previousSecrets) {
          collectRawSecret(prev);
        }
      }

      if (dispatchContext.contextOverrides?.callerCredentials) {
        safeMsg = scrubCredentialsFromString(
          safeMsg,
          dispatchContext.contextOverrides.callerCredentials as any
        );
      }
      const rawObj = parsedMessage as unknown as Record<string, unknown> | undefined;
      const topCreds = rawObj?.callerCredentials;
      if (topCreds && typeof topCreds === 'object') {
        safeMsg = scrubCredentialsFromString(safeMsg, topCreds as any);
      }
      const nestedCreds =
        typeof rawObj?.payload === 'object' && rawObj.payload !== null
          ? (rawObj.payload as Record<string, unknown>).callerCredentials
          : undefined;
      if (nestedCreds && typeof nestedCreds === 'object') {
        safeMsg = scrubCredentialsFromString(safeMsg, nestedCreds as any);
      }
      if (secretStrings.length > 0) {
        safeMsg = scrubCredentialsFromString(safeMsg, secretStrings);
      }

      return safeMsg.replace(/\b(Bearer\s+|Basic\s+)[A-Za-z0-9._~+/=-]{4,}/gi, '$1[REDACTED]');
    } catch {
      return 'Internal UDS dispatch error';
    }
  }

  /**
   * Handles incoming client connection with chunk-list NDJSON framing and per-line DoS protection.
   */
  private handleConnection(socket: net.Socket, dispatchContext: DispatchContext): void {
    if (this.isDraining || this.activeSockets.size >= this.maxConnections) {
      socket.on('error', () => {
        // Ignore socket write/reset errors during connection rejection
      });
      const rejectFrame: ResidentIpcResponse = {
        id: 'connection-rejected',
        ok: false,
        type: 'error',
        status: 'error',
        error: {
          code: this.isDraining ? 'ERR_SERVER_STOPPING' : 'ERR_MAX_CONNECTIONS',
          message: this.isDraining
            ? 'Resident server is shutting down'
            : `Maximum concurrent connections (${this.maxConnections}) exceeded`,
          status: 503,
        },
        latencyMs: 0,
      };
      const forceDestroyTimer = setTimeout(() => {
        if (!socket.destroyed) socket.destroy();
      }, 25);
      forceDestroyTimer.unref();
      socket.end(JSON.stringify(rejectFrame) + '\n', () => {
        clearTimeout(forceDestroyTimer);
        if (!socket.destroyed) socket.destroy();
      });
      return;
    }

    this.activeSockets.add(socket);
    socket.setTimeout(this.socketIdleTimeoutMs, () => {
      if (!socket.destroyed) {
        socket.destroy();
      }
    });

    const inFlightControllers = new Map<string, AbortController>();
    const preAbortedIds = new Set<string>();
    let pendingChunks: Buffer[] = [];
    let pendingBytes = 0;
    let frameQueue: Promise<void> = Promise.resolve();

    const writeFrame = (frame: string): Promise<void> => {
      if (socket.destroyed || !socket.writable) {
        return Promise.resolve();
      }
      const flushed = socket.write(frame);
      if (flushed) {
        return Promise.resolve();
      }
      socket.pause();
      return new Promise<void>((resolve) => {
        let done = false;
        const cleanup = () => {
          if (done) return;
          done = true;
          socket.off('drain', onDrain);
          socket.off('close', cleanup);
          socket.off('error', cleanup);
          resolve();
        };
        const onDrain = () => {
          if (!socket.destroyed) {
            socket.resume();
          }
          cleanup();
        };
        socket.once('drain', onDrain);
        socket.once('close', cleanup);
        socket.once('error', cleanup);
      });
    };

    const enqueueLine = (fn: () => Promise<void> | void) => {
      let tracked!: Promise<void>;
      tracked = frameQueue
        .then(
          () => fn(),
          () => fn()
        )
        .catch(() => {
          // Individual frame errors are serialized as ResidentIpcResponse
        })
        .finally(() => {
          this.inFlightFrames.delete(tracked);
        });
      this.inFlightFrames.add(tracked);
      frameQueue = tracked;
    };

    const triggerOverflow = (): void => {
      pendingChunks = [];
      pendingBytes = 0;
      const errorResponse: ResidentIpcResponse = {
        id: 'overflow',
        ok: false,
        type: 'error',
        status: 'error',
        error: {
          code: 'ERR_FRAME_OVERFLOW',
          message: `Message exceeds maximum allowed frame size of ${this.maxMessageBytes} bytes`,
          status: 400,
        },
        latencyMs: 0,
      };
      socket.end(JSON.stringify(errorResponse) + '\n');
      socket.destroy();
    };

    const processFrame = async (parsedMessage: CompatibleResidentIpcMessage): Promise<void> => {
      let frameId = 'unknown';
      try {
        try {
          const normalized = normalizeResidentMessage(
            parsedMessage,
            dispatchContext.runtime.registry
          );
          frameId = normalized.id;
        } catch {
          // Let dispatchResidentMessage produce the structured error response
        }

        const abortController = new AbortController();
        if (frameId !== 'unknown') {
          if (preAbortedIds.delete(frameId)) {
            abortController.abort('Cancelled before execution');
          } else {
            inFlightControllers.set(frameId, abortController);
          }
        }

        const response = await dispatchResidentMessage(parsedMessage, {
          ...dispatchContext,
          signal: abortController.signal,
          onProgress: async (progress) => {
            if (!socket.destroyed) {
              const progressFrame: ResidentIpcResponse = {
                id: frameId,
                ok: true,
                type: 'progress',
                status: 'ok',
                progress,
                latencyMs: 0,
              };
              await writeFrame(JSON.stringify(progressFrame) + '\n');
            }
          },
        });
        if (frameId !== 'unknown') {
          inFlightControllers.delete(frameId);
        }
        if (!socket.destroyed) {
          await writeFrame(JSON.stringify(response) + '\n');
        }
      } catch (err: unknown) {
        if (frameId !== 'unknown') {
          inFlightControllers.delete(frameId);
        }
        const fallbackId =
          frameId !== 'unknown'
            ? frameId
            : (parsedMessage as { id?: unknown })?.id &&
                typeof (parsedMessage as { id?: unknown }).id === 'string'
              ? (parsedMessage as { id: string }).id
              : typeof (parsedMessage as any)?.payload?.id === 'string'
                ? (parsedMessage as any).payload.id
                : typeof (parsedMessage as any)?.payload?.requestId === 'string'
                  ? (parsedMessage as any).payload.requestId
                  : 'unknown';
        const fallbackResponse: ResidentIpcResponse = {
          id: fallbackId,
          ok: false,
          type: 'error',
          status: 'error',
          error: {
            code: 'ERR_INTERNAL',
            message: this.scrubFallbackErrorMessage(err, parsedMessage, dispatchContext),
            status: 500,
          },
          latencyMs: 0,
        };
        if (!socket.destroyed) {
          await writeFrame(JSON.stringify(fallbackResponse) + '\n');
        }
      }
    };

    const handleCompleteLine = (lineBuffer: Buffer): void => {
      const line = lineBuffer.toString('utf8').trim();
      if (line.length === 0) {
        return;
      }

      if (this.isDraining) {
        const drainingResponse: ResidentIpcResponse = {
          id: 'server-stopping',
          ok: false,
          type: 'error',
          status: 'error',
          error: {
            code: 'ERR_SERVER_STOPPING',
            message: 'Resident server is shutting down',
            status: 503,
          },
          latencyMs: 0,
        };
        void writeFrame(JSON.stringify(drainingResponse) + '\n');
        return;
      }

      let parsedMessage: CompatibleResidentIpcMessage;
      try {
        parsedMessage = JSON.parse(line);
      } catch (err: unknown) {
        const errText = err instanceof Error ? err.message : String(err);
        enqueueLine(async () => {
          if (!socket.destroyed) {
            const malformedResponse: ResidentIpcResponse = {
              id: 'malformed',
              ok: false,
              type: 'error',
              status: 'error',
              error: {
                code: 'ERR_MALFORMED_MESSAGE',
                message: `Invalid JSON in NDJSON line: ${errText}`,
                status: 400,
              },
              latencyMs: 0,
            };
            await writeFrame(JSON.stringify(malformedResponse) + '\n');
          }
        });
        return;
      }

      // Out-of-band cooperative cancellation: immediately signal in-flight or queued AbortController
      const rawObj = parsedMessage as unknown as Record<string, unknown>;
      const nestedPayload =
        typeof rawObj.payload === 'object' && rawObj.payload !== null
          ? (rawObj.payload as Record<string, unknown>)
          : undefined;
      if (
        rawObj.type === 'abort' ||
        rawObj.type === 'tool.cancel' ||
        nestedPayload?.type === 'abort' ||
        nestedPayload?.type === 'tool.cancel' ||
        nestedPayload?.actionId === 'tool.cancel' ||
        nestedPayload?.actionId === 'abort'
      ) {
        const targetId =
          (typeof rawObj.targetId === 'string' && rawObj.targetId) ||
          (typeof nestedPayload?.targetId === 'string' && nestedPayload.targetId) ||
          (typeof rawObj.id === 'string' && rawObj.id) ||
          '';
        if (targetId) {
          const activeCtrl = inFlightControllers.get(targetId);
          if (activeCtrl) {
            activeCtrl.abort('Cancelled out-of-band');
          } else {
            if (preAbortedIds.size >= 1024) {
              const oldest = preAbortedIds.values().next().value;
              if (oldest !== undefined) preAbortedIds.delete(oldest);
            }
            preAbortedIds.add(targetId);
          }
        }
        return;
      }

      enqueueLine(() => processFrame(parsedMessage));
    };

    const onData = (chunk: Buffer) => {
      let offset = 0;
      let newlineIdx: number;

      while ((newlineIdx = chunk.indexOf(0x0a, offset)) !== -1) {
        const head = chunk.subarray(offset, newlineIdx);
        const lineLength = pendingBytes + head.length;
        if (lineLength > this.maxMessageBytes) {
          triggerOverflow();
          return;
        }

        let lineBuffer: Buffer;
        if (pendingChunks.length === 0) {
          lineBuffer = head;
        } else {
          if (head.length > 0) pendingChunks.push(head);
          lineBuffer = Buffer.concat(pendingChunks, lineLength);
          pendingChunks = [];
          pendingBytes = 0;
        }

        offset = newlineIdx + 1;
        handleCompleteLine(lineBuffer);
        if (socket.destroyed) return;
      }

      if (offset < chunk.length) {
        const tail = chunk.subarray(offset);
        if (pendingBytes + tail.length > this.maxMessageBytes) {
          triggerOverflow();
          return;
        }
        pendingChunks.push(tail);
        pendingBytes += tail.length;
      }
    };

    socket.on('data', onData);

    socket.on('error', () => {
      // Swallowing connection resets or pipe errors on client disconnect
    });

    socket.on('close', () => {
      pendingChunks = [];
      pendingBytes = 0;
      for (const ctrl of inFlightControllers.values()) {
        ctrl.abort();
      }
      inFlightControllers.clear();
      preAbortedIds.clear();
      this.activeSockets.delete(socket);
    });
  }

  /**
   * Tests if socketPath already has an active listener; unlinks dead socket if ECONNREFUSED.
   * Rejects symlinks via lstatSync and enforces a 1000 ms probe timeout.
   */
  private async recoverStaleSocket(socketPath: string): Promise<void> {
    if (isWindowsNamedPipePath(socketPath)) {
      return;
    }

    let existingStat: fs.Stats;
    try {
      existingStat = fs.lstatSync(socketPath);
    } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
        return;
      }
      throw err;
    }

    if (existingStat.isSymbolicLink() || existingStat.isDirectory() || !existingStat.isSocket()) {
      throw new TaacError(
        'ERR_INVALID_HOST_ID',
        `Refusing to bind or unlink non-socket path '${socketPath}'`,
        400
      );
    }

    return new Promise((resolve, reject) => {
      let settled = false;
      const probe = net.connect(socketPath);
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        probe.destroy();
        reject(
          new TaacError(
            'EADDRINUSE',
            `Socket '${socketPath}' probe timed out after ${STALE_PROBE_TIMEOUT_MS} ms`,
            409
          )
        );
      }, STALE_PROBE_TIMEOUT_MS);

      probe.on('connect', () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        probe.destroy();
        reject(
          new TaacError(
            'EADDRINUSE',
            `Socket '${socketPath}' is already actively held by another process`,
            409
          )
        );
      });

      probe.on('error', (err: NodeJS.ErrnoException) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        probe.destroy();
        if (err.code === 'ECONNREFUSED' || err.code === 'ENOENT') {
          try {
            let unlinkStat: fs.Stats | undefined;
            try {
              unlinkStat = fs.lstatSync(socketPath);
            } catch (statErr: unknown) {
              if ((statErr as NodeJS.ErrnoException)?.code === 'ENOENT') {
                resolve();
                return;
              }
              throw statErr;
            }
            if (unlinkStat.isSymbolicLink() || unlinkStat.isDirectory() || !unlinkStat.isSocket()) {
              reject(
                new TaacError(
                  'ERR_INVALID_HOST_ID',
                  `Refusing to unlink non-socket path at '${socketPath}'`,
                  400
                )
              );
              return;
            }
            fs.unlinkSync(socketPath);
            resolve();
          } catch (unlinkErr) {
            reject(unlinkErr);
          }
        } else {
          reject(err);
        }
      });
    });
  }

  private cleanupSocketFile(): void {
    if (isWindowsNamedPipePath(this.socketPath)) {
      return;
    }
    try {
      const stat = fs.lstatSync(this.socketPath);
      if (!stat.isSymbolicLink() && !stat.isDirectory() && stat.isSocket()) {
        fs.unlinkSync(this.socketPath);
      }
    } catch {
      // Best-effort cleanup
    }
  }

  /**
   * Gracefully stops accepting new connections, drains active in-flight `frameQueue` tasks
   * up to `stopDrainTimeoutMs`, destroys remaining sockets, and unlinks the socket file.
   */
  async stop(): Promise<void> {
    if (this.stopPromise) {
      return this.stopPromise;
    }

    this.stopPromise = (async () => {
      this.isListening = false;
      this.isDraining = true;

      const activeServer = this.server;
      const serverClosePromise = activeServer
        ? new Promise<void>((resolve) => {
            activeServer.close(() => resolve());
          })
        : Promise.resolve();

      if (this.inFlightFrames.size > 0) {
        let drainTimer: NodeJS.Timeout | undefined;
        const drainPromise = Promise.allSettled(Array.from(this.inFlightFrames));
        const timeoutPromise = new Promise<void>((resolve) => {
          drainTimer = setTimeout(resolve, this.stopDrainTimeoutMs);
          drainTimer.unref();
        });
        await Promise.race([drainPromise, timeoutPromise]);
        if (drainTimer !== undefined) {
          clearTimeout(drainTimer);
        }
      }

      for (const socket of this.activeSockets) {
        socket.destroy();
      }
      this.activeSockets.clear();
      this.nonceCache.clear();
      this.fallbackPiiVault.clear();

      await serverClosePromise;
      this.server = null;
      this.cleanupSocketFile();
      this.isDraining = false;
      this.stopPromise = null;
    })();

    return this.stopPromise;
  }

  /**
   * Alias for `stop()` maintaining backward compatibility.
   */
  async close(): Promise<void> {
    return this.stop();
  }
}

/**
 * Factory helper to create and start a Resident UDS Server instance.
 * Infers `TTools` directly from `options.runtime` when called without explicit type arguments,
 * while also supporting `createResidentServer<typeof runtime>(...)` and `createResidentServer<typeof tools>(...)`.
 */
export async function createResidentServer<TTools>(
  options: Omit<ResidentServerOptions<TTools>, 'runtime'> & { readonly runtime: Runtime<TTools> }
): Promise<ResidentServer<TTools>>;
export async function createResidentServer<TTools = any>(
  options: ResidentServerOptions<TTools>
): Promise<ResidentServer<TTools>>;
export async function createResidentServer<TTools = any>(
  options: ResidentServerOptions<TTools>
): Promise<ResidentServer<TTools>> {
  const server = new ResidentServer<TTools>(options);
  await server.start();
  return server;
}
