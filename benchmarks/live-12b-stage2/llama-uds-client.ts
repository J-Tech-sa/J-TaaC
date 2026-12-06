import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, chmodSync, existsSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

export const DEFAULT_LLAMA_SERVER_BIN = process.env.LLAMA_SERVER_BIN ?? 'llama-server';
export const DEFAULT_12B_MODEL_PATH = process.env.JSTAR_12B_MODEL_PATH ?? '';

function resolveExecutableExists(bin: string): boolean {
  if (!bin) return false;
  if (bin.includes('/') || bin.includes('\\')) {
    return existsSync(bin);
  }
  const pathDirs = (process.env.PATH ?? '').split(path.delimiter).filter(Boolean);
  return pathDirs.some((dir) => existsSync(path.join(dir, bin)));
}

export interface GpuDeviceInfo {
  id: string;
  label: string;
  isDiscrete: boolean;
}

export interface LlamaUdsServerOptions {
  modelPath?: string;
  llamaServerBin?: string;
  ctxSize?: number;
  reasoningBudget?: number;
  fitTargetMb?: number;
  threads?: number;
  device?: string;
  cramMb?: number;
  ctxCheckpoints?: number;
  startupTimeoutMs?: number;
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  tool_calls?: OpenAiToolCall[];
  tool_call_id?: string;
  name?: string;
}

export interface OpenAiToolCall {
  id: string;
  type: 'function';
  function: {
    name: string;
    arguments: string;
  };
}

export interface ChatCompletionPayload {
  model?: string;
  messages: ChatMessage[];
  tools?: Array<{
    type: 'function';
    function: {
      name: string;
      description?: string;
      parameters: Record<string, unknown>;
    };
  }>;
  tool_choice?: 'auto' | 'required' | 'none' | { type: 'function'; function: { name: string } };
  parallel_tool_calls?: boolean;
  response_format?: {
    type: 'json_object';
    schema?: Record<string, unknown>;
  };
  temperature?: number;
  max_tokens?: number;
  cache_prompt?: boolean;
  reasoning_budget?: number;
  chat_template_kwargs?: Record<string, unknown>;
  grammar_lazy?: boolean;
  grammar_triggers?: Array<{ type: number; value: string }>;
  seed?: number;
}

export interface LlamaTelemetry {
  totalPromptTokens: number;
  newPrefillTokens: number;
  cachedTokens: number;
  completionTokens: number;
  promptMs: number;
  predictedMs: number;
  predictedPerSecond: number;
  wallMs: number;
  rawTimings: Record<string, unknown> | null;
  rawUsage: Record<string, unknown> | null;
}

export interface ChatCompletionResult {
  status: number;
  id: string | null;
  finishReason: string | null;
  content: string;
  reasoningContent: string;
  toolCalls: OpenAiToolCall[];
  telemetry: LlamaTelemetry;
  rawBody: Record<string, unknown>;
}

export interface LlamaUdsHandle {
  socketPath: string;
  socketMode: string;
  tempDir: string;
  device: string;
  modelPath: string;
  pid: number;
  health(): Promise<{ ok: boolean; status: number; body: unknown }>;
  chatCompletion(payload: ChatCompletionPayload, timeoutMs?: number): Promise<ChatCompletionResult>;
  getSlots(): Promise<Array<Record<string, unknown>>>;
  eraseSlotCache(): Promise<void>;
  stop(): Promise<void>;
}

export function listAvailableDevices(llamaServerBin: string = DEFAULT_LLAMA_SERVER_BIN): GpuDeviceInfo[] {
  const out = execFileSync(llamaServerBin, ['--list-devices'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const devices: GpuDeviceInfo[] = [];
  for (const rawLine of out.split(/\r?\n/)) {
    const line = rawLine.trim();
    const match = /^([A-Za-z0-9_]+):\s*(.+)$/.exec(line);
    if (!match) {
      continue;
    }
    const id = match[1] ?? '';
    const label = match[2] ?? '';
    if (!/^(Vulkan|CUDA|Metal|ROCm|SYCL)\d+$/i.test(id)) {
      continue;
    }
    const isDiscrete =
      /\b(NVIDIA|GeForce|RTX|GTX|Quadro|Tesla|Radeon\s+RX|Intel.*Arc|Apple)\b/i.test(label) &&
      !/llvmpipe|CPU/i.test(label);
    devices.push({ id, label, isDiscrete });
  }
  return devices;
}

export function discoverDiscreteGpuDevice(llamaServerBin: string = DEFAULT_LLAMA_SERVER_BIN): string {
  const devices = listAvailableDevices(llamaServerBin);
  const discrete = devices.find((d) => d.isDiscrete);
  if (discrete) {
    return discrete.id;
  }
  const vulkan1 = devices.find((d) => d.id === 'Vulkan1');
  if (vulkan1) {
    return vulkan1.id;
  }
  const first = devices[0];
  return first ? first.id : 'none';
}

export async function computeFileSha256(filePath: string): Promise<string> {
  return await new Promise<string>((resolve, reject) => {
    const hash = createHash('sha256');
    const stream = createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

function udsHttpRequest(
  socketPath: string,
  reqPath: string,
  method: 'GET' | 'POST',
  body?: unknown,
  timeoutMs: number = 120_000,
): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const encoded = body !== undefined ? Buffer.from(JSON.stringify(body), 'utf8') : undefined;
    const req = http.request(
      {
        socketPath,
        path: reqPath,
        method,
        headers: encoded
          ? {
              'content-type': 'application/json',
              'content-length': String(encoded.byteLength),
            }
          : undefined,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          resolve({
            status: res.statusCode ?? 0,
            text: Buffer.concat(chunks).toString('utf8'),
          });
        });
      },
    );
    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error(`UDS request ${method} ${reqPath} timed out after ${timeoutMs}ms`));
    });
    req.on('error', reject);
    if (encoded) {
      req.write(encoded);
    }
    req.end();
  });
}

export async function getHealthOverUds(socketPath: string): Promise<{ ok: boolean; status: number; body: unknown }> {
  try {
    const res = await udsHttpRequest(socketPath, '/health', 'GET', undefined, 5_000);
    let parsed: unknown = res.text;
    try {
      parsed = JSON.parse(res.text);
    } catch {
      // plain text fallback
    }
    return {
      ok: res.status === 200,
      status: res.status,
      body: parsed,
    };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      body: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function getSlotStatsOverUds(socketPath: string): Promise<Array<Record<string, unknown>>> {
  const res = await udsHttpRequest(socketPath, '/slots', 'GET', undefined, 10_000);
  if (res.status !== 200) {
    throw new Error(`GET /slots failed with status ${res.status}: ${res.text}`);
  }
  const parsed = JSON.parse(res.text) as unknown;
  return Array.isArray(parsed) ? (parsed as Array<Record<string, unknown>>) : [];
}

/**
 * Flushes slot 0 KV prefix cache between benchmark arms via `POST /slots/0?action=erase`,
 * falling back to a single-token `cache_prompt: false` reset if the server build disables `/slots`.
 */
export async function eraseSlotCacheOverUds(socketPath: string): Promise<void> {
  try {
    const res = await udsHttpRequest(socketPath, '/slots/0?action=erase', 'POST', undefined, 10_000);
    if (res.status >= 200 && res.status < 300) {
      return;
    }
  } catch {
    // Fall through to single-token cache_prompt=false reset
  }
  await chatCompletionOverUds(
    socketPath,
    {
      messages: [{ role: 'user', content: '.' }],
      max_tokens: 1,
      cache_prompt: false,
      chat_template_kwargs: { enable_thinking: false },
    },
    30_000,
  );
}

export async function chatCompletionOverUds(
  socketPath: string,
  payload: ChatCompletionPayload,
  timeoutMs: number = 180_000,
): Promise<ChatCompletionResult> {
  const started = performance.now();
  const res = await udsHttpRequest(
    socketPath,
    '/v1/chat/completions',
    'POST',
    {
      model: 'j-star-12b',
      temperature: 0,
      cache_prompt: true,
      ...payload,
    },
    timeoutMs,
  );
  const wallMs = performance.now() - started;

  let rawBody: Record<string, unknown>;
  try {
    rawBody = JSON.parse(res.text) as Record<string, unknown>;
  } catch {
    throw new Error(`Invalid JSON from llama-server (${res.status}): ${res.text.slice(0, 500)}`);
  }

  if (res.status < 200 || res.status >= 300) {
    throw new Error(`llama-server HTTP ${res.status}: ${res.text.slice(0, 600)}`);
  }

  const choices = Array.isArray(rawBody.choices) ? (rawBody.choices as Array<Record<string, unknown>>) : [];
  const firstChoice = choices[0] ?? {};
  const msg = (firstChoice.message as Record<string, unknown> | undefined) ?? {};
  const rawTimings = (rawBody.timings as Record<string, unknown> | undefined) ?? null;
  const rawUsage = (rawBody.usage as Record<string, unknown> | undefined) ?? null;
  const promptDetails = (rawUsage?.prompt_tokens_details as Record<string, unknown> | undefined) ?? undefined;

  const newPrefillTokens = Number(rawTimings?.prompt_n ?? rawUsage?.prompt_tokens ?? 0);
  const cachedTokens = Number(rawTimings?.cache_n ?? promptDetails?.cached_tokens ?? 0);
  const totalPromptTokens = Number(rawUsage?.prompt_tokens ?? newPrefillTokens + cachedTokens);
  const completionTokens = Number(rawTimings?.predicted_n ?? rawUsage?.completion_tokens ?? 0);
  const promptMs = Number(rawTimings?.prompt_ms ?? 0);
  const predictedMs = Number(rawTimings?.predicted_ms ?? 0);
  const predictedPerSecond = Number(
    rawTimings?.predicted_per_second ??
      (predictedMs > 0 ? completionTokens / (predictedMs / 1000) : 0),
  );

  const toolCalls = Array.isArray(msg.tool_calls) ? (msg.tool_calls as OpenAiToolCall[]) : [];

  return {
    status: res.status,
    id: typeof rawBody.id === 'string' ? rawBody.id : null,
    finishReason: typeof firstChoice.finish_reason === 'string' ? firstChoice.finish_reason : null,
    content: typeof msg.content === 'string' ? msg.content : '',
    reasoningContent: typeof msg.reasoning_content === 'string' ? msg.reasoning_content : '',
    toolCalls,
    telemetry: {
      totalPromptTokens,
      newPrefillTokens,
      cachedTokens,
      completionTokens,
      promptMs,
      predictedMs,
      predictedPerSecond,
      wallMs,
      rawTimings,
      rawUsage,
    },
    rawBody,
  };
}

export interface ZoneBHydrationSchemaLike {
  type: 'function';
  function: {
    name: string;
    description?: string;
    parameters: Record<string, unknown>;
  };
  grammar_lazy?: boolean;
  grammar_triggers?: string[];
}

export function toLlamaGrammarPayload(
  hydration: ZoneBHydrationSchemaLike,
  options?: {
    useGrammarLazy?: boolean;
    toolChoice?: ChatCompletionPayload['tool_choice'];
  },
): Pick<ChatCompletionPayload, 'tools' | 'tool_choice' | 'grammar_lazy' | 'grammar_triggers'> {
  const base: Pick<ChatCompletionPayload, 'tools' | 'tool_choice' | 'grammar_lazy' | 'grammar_triggers'> = {
    tools: [
      {
        type: 'function',
        function: {
          name: hydration.function.name,
          ...(hydration.function.description !== undefined
            ? { description: hydration.function.description }
            : {}),
          parameters: hydration.function.parameters,
        },
      },
    ],
    tool_choice: options?.toolChoice ?? 'auto',
  };
  if (options?.useGrammarLazy && hydration.grammar_lazy && Array.isArray(hydration.grammar_triggers)) {
    base.grammar_lazy = true;
    base.grammar_triggers = hydration.grammar_triggers.map((value) => ({ type: 1, value }));
  }
  return base;
}

export async function startIsolatedLlamaServer(
  options: LlamaUdsServerOptions = {},
): Promise<LlamaUdsHandle> {
  const llamaServerBin = options.llamaServerBin ?? DEFAULT_LLAMA_SERVER_BIN;
  const modelPath = options.modelPath ?? DEFAULT_12B_MODEL_PATH;
  const ctxSize = options.ctxSize ?? 32_768;
  const reasoningBudget = options.reasoningBudget ?? 128;
  const fitTargetMb = options.fitTargetMb ?? 256;
  const threads = options.threads ?? 8;
  const cramMb = options.cramMb ?? 1024;
  const ctxCheckpoints = options.ctxCheckpoints ?? 4;
  const startupTimeoutMs = options.startupTimeoutMs ?? 120_000;

  if (!resolveExecutableExists(llamaServerBin)) {
    throw new Error(
      `llama-server binary not found: "${llamaServerBin}". Set LLAMA_SERVER_BIN=/path/to/llama-server or ensure llama-server is on PATH.`,
    );
  }
  if (!modelPath || !existsSync(modelPath)) {
    throw new Error(
      `12B GGUF model not found: "${modelPath || '<unset>'}". Set JSTAR_12B_MODEL_PATH=/path/to/model.gguf.`,
    );
  }

  const device = options.device ?? discoverDiscreteGpuDevice(llamaServerBin);
  const tempDir = mkdtempSync(path.join(os.tmpdir(), 'j-taac-llama-'));
  const socketPath = path.join(tempDir, 'j-taac-12b-brain.sock');

  const args = [
    '-m',
    modelPath,
    '--jinja',
    '-c',
    String(ctxSize),
    '-np',
    '1',
    '--slots',
    '-cram',
    String(cramMb),
    '--ctx-checkpoints',
    String(ctxCheckpoints),
    '--reasoning-budget',
    String(reasoningBudget),
    '--device',
    device,
    '--fit',
    'on',
    '--fit-target',
    String(fitTargetMb),
    '-fa',
    'on',
    '-ctk',
    'q8_0',
    '-ctv',
    'q8_0',
    '-t',
    String(threads),
    '--no-webui',
    '-lv',
    '4',
    '--host',
    socketPath,
  ];

  const logChunks: string[] = [];
  const child: ChildProcess = spawn(llamaServerBin, args, {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
    },
  });

  const appendLog = (buf: Buffer) => {
    logChunks.push(buf.toString('utf8'));
    if (logChunks.length > 60) {
      logChunks.shift();
    }
  };
  child.stdout?.on('data', appendLog);
  child.stderr?.on('data', appendLog);

  let exited = false;
  let exitCode: number | null = null;
  let exitSignal: NodeJS.Signals | null = null;
  child.on('exit', (code, signal) => {
    exited = true;
    exitCode = code;
    exitSignal = signal;
  });

  const stop = async () => {
    if (!exited && child.pid !== undefined) {
      child.kill('SIGTERM');
      const deadline = Date.now() + 5_000;
      while (!exited && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 100));
      }
      if (!exited && child.pid !== undefined) {
        child.kill('SIGKILL');
        await new Promise((r) => setTimeout(r, 200));
      }
    }
    rmSync(tempDir, { recursive: true, force: true });
  };

  const startMs = Date.now();
  try {
    while (Date.now() - startMs < startupTimeoutMs) {
      if (exited) {
        throw new Error(
          `llama-server exited early (code=${exitCode}, signal=${exitSignal}):\n${logChunks.join('')}`,
        );
      }
      if (existsSync(socketPath)) {
        try {
          chmodSync(socketPath, 0o660);
        } catch {
          // Wait until bound cleanly
        }
        const h = await getHealthOverUds(socketPath);
        if (h.ok) {
          chmodSync(socketPath, 0o660);
          const modeBits = statSync(socketPath).mode & 0o777;
          const socketMode = `0${modeBits.toString(8)}`;
          if (modeBits !== 0o660) {
            throw new Error(`Expected Mode 0660 on ${socketPath}, got ${socketMode}`);
          }
          return {
            socketPath,
            socketMode,
            tempDir,
            device,
            modelPath,
            pid: child.pid ?? -1,
            health: () => getHealthOverUds(socketPath),
            chatCompletion: (payload, timeoutMs) => chatCompletionOverUds(socketPath, payload, timeoutMs),
            getSlots: () => getSlotStatsOverUds(socketPath),
            eraseSlotCache: () => eraseSlotCacheOverUds(socketPath),
            stop,
          };
        }
      }
      await new Promise((r) => setTimeout(r, 250));
    }
    throw new Error(`Timed out waiting ${startupTimeoutMs}ms for llama-server UDS:\n${logChunks.join('')}`);
  } catch (err) {
    await stop();
    throw err;
  }
}
