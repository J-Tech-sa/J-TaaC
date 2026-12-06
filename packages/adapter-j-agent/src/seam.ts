// SPDX-License-Identifier: Apache-2.0
/**
 * J-Tech Tools-as-a-Core (J-TaaC) — 4-Capability Zero-Bloat Seam Helpers
 *
 * Implements:
 * 1. Zone A Compact Catalog Index (<= 15 tok/tool)
 * 2. Zone B Deferred Hydration Schema (<= 850 tok, grammar_lazy: true, draft-2020-12)
 * 3. Untrusted Result Envelope (<tool_result trust="untrusted">, <= 512 tok cap)
 * 4. BlobStore Handle Pass-Through (blob:sha256:<64hex>, 0 Base64)
 * 5. GoldenTest Fixture Exporter (deterministic workflow synthesis)
 * 6. Verified Trajectory Eligibility (verified && notUndone && piiScrubbed)
 * 7. Optional UDS Port Binder for co-located J-Agent domain ports
 */

import { randomBytes, randomUUID } from 'node:crypto';
import {
  toCompactCatalog,
  toZoneBHydrationSchema,
  estimateTokenCount,
  isValidBlobHandle,
  formatBlobHandle,
  PiiSessionVault,
  projectOutboundForRecipient,
  scrubCredentialsFromString,
  scrubFreeTextPii,
  TaacError,
  type CredentialScrubSource,
  type ToolRegistry,
  type ExecutionReceipt,
  type LlamaServerToolSchema,
} from '@j-tech-sa/taac';
import type {
  GoldenTestFixtureDescriptor,
  TrajectoryEligibilityResult,
} from './types.ts';
import type { ResidentClient } from './client.ts';

export { isValidBlobHandle, formatBlobHandle };

const SENSITIVE_FIXTURE_KEYS = new Set([
  'password',
  'passwd',
  'secret',
  'apikey',
  'api_key',
  'accesstoken',
  'access_token',
  'refreshtoken',
  'refresh_token',
  'privatekey',
  'private_key',
  'authorization',
  'cookie',
  'set-cookie',
  'x-api-key',
  'callercredentials',
  'credentials',
  'token',
]);

const INLINE_CREDENTIAL_PATTERNS: readonly RegExp[] = [
  /\b(Bearer\s+|Basic\s+)[A-Za-z0-9._~+/=-]{4,}/gi,
  /\bsk-[A-Za-z0-9_-]{8,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{12,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /(\b(?:api[_-]?key|secret|password|passwd|access[_-]?token|refresh[_-]?token|authorization)\s*[=:]\s*)([^\s,;'"`]+)/gi,
];

function scrubFixtureString(
  rawText: string,
  vault: PiiSessionVault,
  recipient: 'ai' | 'human' | 'uds',
  credentialSecrets?: CredentialScrubSource
): string {
  if (!rawText) {
    return rawText;
  }
  let scrubbed = scrubFreeTextPii(rawText, vault, recipient);
  if (credentialSecrets) {
    scrubbed = scrubCredentialsFromString(scrubbed, credentialSecrets);
  }
  for (const pattern of INLINE_CREDENTIAL_PATTERNS) {
    if (pattern.source.includes('Bearer')) {
      scrubbed = scrubbed.replace(pattern, '$1[REDACTED]');
    } else if (pattern.source.includes('api[_-]?key')) {
      scrubbed = scrubbed.replace(pattern, '$1[REDACTED]');
    } else {
      scrubbed = scrubbed.replace(pattern, '[REDACTED]');
    }
  }
  return scrubbed;
}

function scrubFixtureValue(
  value: unknown,
  vault: PiiSessionVault,
  recipient: 'ai' | 'human' | 'uds',
  schema?: unknown,
  credentialSecrets?: CredentialScrubSource
): unknown {
  const schemaMasked = schema
    ? projectOutboundForRecipient(value, vault, recipient, schema)
    : value;

  const visit = (node: unknown, visited: WeakSet<object>): unknown => {
    if (node === null || node === undefined) {
      return node;
    }
    if (typeof node === 'string') {
      return scrubFixtureString(node, vault, recipient, credentialSecrets);
    }
    if (typeof node !== 'object') {
      return node;
    }
    if (visited.has(node)) {
      return '[Circular]';
    }
    visited.add(node);

    if (Array.isArray(node)) {
      return node.map((item) => visit(item, visited));
    }

    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
      if (k === '__proto__' || k === 'constructor' || k === 'prototype') {
        continue;
      }
      if (SENSITIVE_FIXTURE_KEYS.has(k.toLowerCase())) {
        out[k] = '[REDACTED]';
        continue;
      }
      out[k] = visit(v, visited);
    }
    return out;
  };

  return visit(schemaMasked, new WeakSet<object>());
}

const TRANSPORT_ERROR_CODES = new Set([
  'ERR_UDS_DISCONNECTED',
  'ERR_TIMEOUT',
  'ECONNREFUSED',
  'ENOENT',
  'ECONNRESET',
  'EPIPE',
  'ECONNABORTED',
  'ETIMEDOUT',
]);

const NON_TRANSPORT_HTTP_STATUSES = new Set([400, 401, 403, 404, 409, 422, 429]);

function isTransportError(err: unknown): boolean {
  if (!err || typeof err !== 'object') {
    return false;
  }
  const errObj = err as {
    code?: unknown;
    statusCode?: unknown;
    status?: unknown;
    cause?: { code?: unknown } | undefined;
  };
  const status =
    typeof errObj.statusCode === 'number'
      ? errObj.statusCode
      : typeof errObj.status === 'number'
        ? errObj.status
        : undefined;
  if (status !== undefined && NON_TRANSPORT_HTTP_STATUSES.has(status)) {
    return false;
  }
  const code = typeof errObj.code === 'string' ? errObj.code : undefined;
  if (code && TRANSPORT_ERROR_CODES.has(code)) {
    return true;
  }
  const causeCode = typeof errObj.cause?.code === 'string' ? errObj.cause.code : undefined;
  return Boolean(causeCode && TRANSPORT_ERROR_CODES.has(causeCode));
}

/**
 * Emits the Zone A compact catalog index ensuring <= 15 tokens per tool.
 */
export function getZoneACatalog(registry: ToolRegistry): string {
  return toCompactCatalog(registry);
}

/**
 * Emits the Zone B on-demand schema with grammar_lazy: true, thought triggers, and <= 850 tok budget.
 */
export function resolveDeferredTool(
  registry: ToolRegistry,
  toolId: string
): LlamaServerToolSchema {
  const tool = registry.getTool(toolId);
  if (!tool) {
    throw TaacError.toolNotFound(toolId);
  }
  return toZoneBHydrationSchema(tool);
}

/**
 * Wraps tool output into an untrusted XML envelope, escaping nested opening/closing tags
 * to defeat delimiter injection and clamping output to <= 512 tokens (~2048 chars).
 */
export function wrapUntrustedResult(result: unknown, maxTokens = 512): string {
  let content = typeof result === 'string' ? result : (JSON.stringify(result, null, 2) ?? 'null');

  // Defeat delimiter injection by escaping nested <tool_result ...> / </tool_result ...> tags and unclosed fragments
  content = content
    .replace(/<(\/?tool_result)\b([^>]*)>/gi, (_m, tag: string, attrs: string) => `&lt;${tag.toLowerCase()}${attrs}&gt;`)
    .replace(/<(\/?tool_result)\b/gi, (_m, tag: string) => `&lt;${tag.toLowerCase()}`);

  const tokens = estimateTokenCount(content);
  if (tokens > maxTokens) {
    const maxChars = maxTokens * 4;
    content = content.slice(0, maxChars) + '\n... [output truncated at 512 token ceiling]';
  }

  return `<tool_result trust="untrusted">\n${content}\n</tool_result>`;
}

/**
 * Options controlling Saudi PDPL Article 29 PII masking and credential scrubbing when exporting golden test fixtures.
 */
export interface ExportGoldenFixturesOptions {
  readonly piiVault?: PiiSessionVault | undefined;
  readonly recipient?: 'ai' | 'human' | 'uds' | undefined;
  readonly credentialSecrets?: CredentialScrubSource | undefined;
  readonly includeSummary?: boolean | undefined;
}

/**
 * Exports all registered tools' goldenTest fixtures for deterministic workflow synthesis.
 * Scrubs all exported fixture inputs, optional outputs, and summaries through Saudi PDPL Article 29
 * schema masking, free-text PII scrubbing, and credential redaction (0.0 B raw PII or secrets exported).
 */
export function exportGoldenTestFixtures(
  registry: ToolRegistry,
  options: ExportGoldenFixturesOptions = {}
): GoldenTestFixtureDescriptor[] {
  const vault = options.piiVault ?? new PiiSessionVault(randomBytes(32));
  const recipient = options.recipient ?? 'human';
  const fixtures: GoldenTestFixtureDescriptor[] = [];
  const tools = registry.listTools();

  for (const tool of tools) {
    const inputSchema = (tool as any).inputSchema ?? tool.input;
    const outputSchema = (tool as any).outputSchema ?? tool.output;
    if (tool.goldenTests && Array.isArray(tool.goldenTests)) {
      for (const gt of tool.goldenTests) {
        const gtExt = gt as unknown as { summary?: unknown; output?: unknown };
        const rawSummary =
          typeof gtExt.summary === 'string'
            ? gtExt.summary
            : options.includeSummary
              ? tool.summary
              : undefined;

        const scrubbedInput = scrubFixtureValue(
          gt.input,
          vault,
          recipient,
          inputSchema,
          options.credentialSecrets
        );
        const scrubbedOutput =
          gtExt.output !== undefined
            ? scrubFixtureValue(
                gtExt.output,
                vault,
                recipient,
                outputSchema,
                options.credentialSecrets
              )
            : undefined;
        const scrubbedSummary =
          rawSummary !== undefined
            ? scrubFixtureString(rawSummary, vault, recipient, options.credentialSecrets)
            : undefined;

        fixtures.push({
          toolId: tool.id,
          version: tool.version,
          testName: scrubFixtureString(gt.name, vault, recipient, options.credentialSecrets),
          ...(scrubbedSummary !== undefined ? { summary: scrubbedSummary } : {}),
          input: scrubbedInput,
          ...(scrubbedOutput !== undefined ? { output: scrubbedOutput } : {}),
          verifyUndo: Boolean(gt.verifyUndo),
          mutates: Boolean(tool.mutates),
          plane: tool.policy?.plane ?? 'plane-3',
        });
      }
    }
  }

  return fixtures;
}

/**
 * Validates whether an execution trajectory is eligible for verified trace / LoRA fine-tuning:
 * strictly requires verified === true, piiScrubbed === true, notUndone === true.
 */
export function isTrajectoryEligible(
  receipt: ExecutionReceipt,
  notUndone = true
): TrajectoryEligibilityResult {
  if (!receipt || typeof receipt !== 'object') {
    return { eligible: false, reason: 'Invalid execution receipt object' };
  }

  if ((receipt as any).plane === 'plane-1') {
    return {
      eligible: false,
      reason: 'Plane-1 host tools are strictly barred from client trajectory training',
    };
  }

  const raw = receipt as unknown as { verified?: unknown };
  if (raw.verified !== true) {
    return { eligible: false, reason: 'Execution was not cryptographically verified' };
  }

  if (receipt.piiScrubbed !== true) {
    return { eligible: false, reason: 'Saudi PDPL PII was not scrubbed from output' };
  }

  if (!notUndone) {
    return { eligible: false, reason: 'Action was undone or compensated' };
  }

  if (!receipt.outputHash || !receipt.inputHash) {
    return { eligible: false, reason: 'Missing cryptographic input or output hash' };
  }

  return { eligible: true };
}

/**
 * Binds an external domain port (OCR, ASR, vision, embeddings) to route over UDS
 * when co-located with J-Agent, falling back to a local implementation ONLY on
 * UDS transport/socket errors (never on server policy, RBAC, or validation rejections).
 */
export function bindDomainPortToUds<T extends Record<string, any>>(
  portName: string,
  client: ResidentClient,
  fallback?: T
): T {
  const handler: ProxyHandler<object> = {
    get(_target, propKey) {
      if (typeof propKey !== 'string' || propKey === 'then') return undefined;

      return async (...args: unknown[]) => {
        try {
          const effectiveRole = client.defaultCallerRole ?? 'team';
          const effectivePlane = client.defaultPlane ?? 'plane-2';
          const envelope =
            client.wireFormat === 'j-agent'
              ? client.createJAgentEnvelope({
                  userRole: effectiveRole,
                  plane: effectivePlane,
                })
              : client.createEnvelope({
                  callerRole: effectiveRole,
                  plane: effectivePlane,
                });

          const response = await client.send({
            id: randomUUID(),
            type: 'dispatch',
            action: 'execute',
            toolId: `${portName}.${propKey}`,
            args: (args[0] as Record<string, unknown>) ?? {},
            plane: effectivePlane,
            envelope,
          });

          if (response.status === 'ok') {
            return response.data;
          }
          throw new TaacError(
            response.error?.code ?? 'ERR_PORT_DISPATCH_FAILED',
            response.error?.message ?? `UDS dispatch failed for ${portName}.${propKey}`,
            response.error?.status ?? 500
          );
        } catch (err) {
          if (fallback && typeof fallback[propKey] === 'function' && isTransportError(err)) {
            return fallback[propKey](...args);
          }
          throw err;
        }
      };
    },
  };

  return new Proxy({}, handler) as T;
}
