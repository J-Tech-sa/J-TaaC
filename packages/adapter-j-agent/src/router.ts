// SPDX-License-Identifier: Apache-2.0
/**
 * @j-tech-sa/taac-j-agent — Bilingual & 128D MRL Semantic Tool Router (< 200 LOC thin seam)
 *
 * Bridges J-TaaC 500+-tool enterprise catalogs with local embedding probes
 * (128D Matryoshka linear probe, ~0.05 ms)
 * while maintaining a zero-dependency bilingual (AR/EN) BM25 fallback
 * and keeping filtered Zone A catalog slices strictly < 250 tokens.
 */

import {
  estimateTokenCount,
  rankCatalogTools,
  TaacError,
  TAAC_ERROR_CODES,
  toCompactCatalogEntry,
  toFilteredCompactCatalog,
  type RankedToolMatch,
  type ToolDefinition,
  type ToolRegistry,
} from '@j-tech-sa/taac';
import type { ToolRouterOptions, ToolRouterPort } from './types.ts';

function resolveClampedMaxTokens(rawMaxTokens: number | undefined, fallback = 240): number {
  const safe =
    typeof rawMaxTokens === 'number' && Number.isFinite(rawMaxTokens) && rawMaxTokens > 0
      ? rawMaxTokens
      : fallback;
  return Math.min(safe, 248);
}

function resolvePositiveLimit(rawLimit: number | undefined, fallback = 12): number {
  return typeof rawLimit === 'number' && Number.isFinite(rawLimit) && rawLimit > 0
    ? Math.floor(rawLimit)
    : fallback;
}

function normalizeVector(
  raw: Float32Array | readonly number[],
  expectedDims: number
): Float32Array {
  if (!raw || typeof raw.length !== 'number' || raw.length !== expectedDims) {
    throw new Error(
      `Embedding dimension mismatch: expected ${expectedDims}, got ${raw ? raw.length : 'invalid'}`
    );
  }

  const f64 = new Float64Array(expectedDims);
  let maxAbs = 0;
  for (let i = 0; i < expectedDims; i++) {
    const rawVal = Number(raw[i] ?? 0);
    const v = Number.isFinite(rawVal) ? rawVal : 0;
    f64[i] = v;
    const abs = Math.abs(v);
    if (abs > maxAbs) {
      maxAbs = abs;
    }
  }

  const out = new Float32Array(expectedDims);
  if (maxAbs === 0) {
    return out;
  }

  let scaledSumSq = 0;
  for (let i = 0; i < expectedDims; i++) {
    const scaled = f64[i]! / maxAbs;
    scaledSumSq += scaled * scaled;
  }
  const scaledNorm = Math.sqrt(scaledSumSq);
  if (!(scaledNorm > 0) || !Number.isFinite(scaledNorm)) {
    return out;
  }

  for (let i = 0; i < expectedDims; i++) {
    const unitVal = (f64[i]! / maxAbs) / scaledNorm;
    out[i] = Number.isFinite(unitVal) ? unitVal : 0;
  }
  return out;
}

function dotProduct(a: Float32Array, b: Float32Array): number {
  if (a.length !== b.length) {
    throw new Error(`Vector dimension mismatch in dotProduct: ${a.length} !== ${b.length}`);
  }
  let sum = 0;
  for (let i = 0; i < a.length; i++) {
    sum += a[i]! * b[i]!;
  }
  return sum;
}

function buildToolDescriptorText(tool: ToolDefinition<any, any, any, any>): string {
  const parts = [tool.id, tool.summary];
  if (tool.summaryAr) parts.push(tool.summaryAr);
  if (tool.tags && tool.tags.length > 0) parts.push(tool.tags.join(' '));
  return parts.join(' | ');
}

/**
 * Creates a zero-dependency bilingual (Arabic / English) BM25 tool router constrained to `< 250` Zone A tokens.
 */
export function createBilingualBm25Router(defaultOptions?: ToolRouterOptions): ToolRouterPort {
  return {
    async route(query, tools, options) {
      return rankCatalogTools(tools, query, {
        topK: resolvePositiveLimit(options?.limit ?? defaultOptions?.limit, 12),
        maxTokens: resolveClampedMaxTokens(options?.maxTokens ?? defaultOptions?.maxTokens, 240),
      });
    },
  };
}

/**
 * Configuration for `createMrlProbeToolRouter` pairing a Matryoshka vector embedder with bilingual BM25 scoring.
 */
export interface MrlProbeRouterConfig {
  readonly embed: (
    text: string
  ) => Promise<Float32Array | readonly number[]> | Float32Array | readonly number[];
  readonly dimensions?: number | undefined; // default: 128 (128D MRL vector slice)
  readonly vectorWeight?: number | undefined; // default: 0.65
  readonly bm25Weight?: number | undefined; // default: 0.35
}

/**
 * Creates a hybrid 128D MRL cosine probe + bilingual (AR/EN) BM25 tool router with automatic BM25 fallback on embedder failure.
 */
export function createMrlProbeToolRouter(config: MrlProbeRouterConfig): ToolRouterPort {
  const dims = config.dimensions ?? 128;
  if (typeof dims !== 'number' || !Number.isInteger(dims) || dims <= 0) {
    throw new TaacError(
      TAAC_ERROR_CODES.ERR_INPUT_VALIDATION_FAILED,
      `Invalid dimensions (${String(dims)}): must be a positive integer`,
      400
    );
  }
  const vecWeight = config.vectorWeight ?? 0.65;
  const lexWeight = config.bm25Weight ?? 0.35;
  const toolVectorCache = new Map<string, Float32Array>();

  const getOrEmbedTool = async (
    tool: ToolDefinition<any, any, any, any>
  ): Promise<Float32Array> => {
    const cacheKey = `${tool.id}@${tool.version}:${tool.summary}:${tool.summaryAr ?? ''}:${(tool.tags ?? []).join(',')}`;
    const hit = toolVectorCache.get(cacheKey);
    if (hit) {
      toolVectorCache.delete(cacheKey);
      toolVectorCache.set(cacheKey, hit);
      return hit;
    }
    const raw = await config.embed(buildToolDescriptorText(tool));
    const vec = normalizeVector(raw, dims);
    if (toolVectorCache.size >= 4096) {
      const oldest = toolVectorCache.keys().next().value;
      if (oldest !== undefined) toolVectorCache.delete(oldest);
    }
    toolVectorCache.set(cacheKey, vec);
    return vec;
  };

  return {
    dimensions: dims,
    embed: config.embed,
    async route(query, tools, options) {
      const trimmed = query.trim();
      if (!trimmed || tools.length === 0) return [];
      const limit = resolvePositiveLimit(options?.limit, 12);
      const maxTokens = resolveClampedMaxTokens(options?.maxTokens, 240);

      try {
        const qVec = normalizeVector(await config.embed(trimmed), dims);
        const bm25Matches = rankCatalogTools(tools, trimmed, {
          topK: tools.length,
          maxTokens: Number.MAX_SAFE_INTEGER,
        });
        const bm25Map = new Map<string, number>();
        let maxBm25 = 0;
        for (const m of bm25Matches) {
          bm25Map.set(m.tool.id, m.score);
          if (m.score > maxBm25) maxBm25 = m.score;
        }

        const scored: RankedToolMatch[] = [];
        for (const tool of tools) {
          const tVec = await getOrEmbedTool(tool);
          const cos = Math.max(0, dotProduct(qVec, tVec));
          const normBm25 = maxBm25 > 0 ? (bm25Map.get(tool.id) ?? 0) / maxBm25 : 0;
          const combined = vecWeight * cos + lexWeight * normBm25;
          if (combined > 0) {
            const entry = toCompactCatalogEntry(tool);
            scored.push({
              tool,
              score: combined,
              entry,
              tokens: estimateTokenCount(entry),
            });
          }
        }

        scored.sort((a, b) => b.score - a.score || a.tool.id.localeCompare(b.tool.id));

        const selected: RankedToolMatch[] = [];
        let usedTokens = 0;
        for (const item of scored) {
          if (selected.length >= limit) break;
          const lineTokens = item.tokens + (selected.length > 0 ? 1 : 0);
          if (usedTokens + lineTokens > maxTokens) continue;
          selected.push(item);
          usedTokens += lineTokens;
        }
        return selected;
      } catch {
        return rankCatalogTools(tools, trimmed, { topK: limit, maxTokens });
      }
    },
  };
}

/**
 * Filters a tool registry or tool slice against `query` and formats a compact Zone A catalog within `maxTokens` (clamped <= 248).
 */
export async function getFilteredZoneACatalog(
  registryOrTools: ToolRegistry | readonly ToolDefinition<any, any, any, any>[],
  query: string,
  options?: {
    readonly router?: ToolRouterPort | undefined;
    readonly maxTokens?: number | undefined;
    readonly limit?: number | undefined;
  }
): Promise<string> {
  const maxTokens = resolveClampedMaxTokens(options?.maxTokens, 240);
  const limit = resolvePositiveLimit(options?.limit, 12);
  const tools: readonly ToolDefinition<any, any, any, any>[] = Array.isArray(registryOrTools)
    ? registryOrTools
    : (registryOrTools as ToolRegistry).listTools();

  if (!options?.router) {
    return toFilteredCompactCatalog(tools, query, { maxTokens, topK: limit }).catalog;
  }

  let matches: RankedToolMatch[];
  try {
    matches = await options.router.route(query, tools, { maxTokens, limit });
  } catch {
    return toFilteredCompactCatalog(tools, query, { maxTokens, topK: limit }).catalog;
  }

  const lines: string[] = [];
  let accTokens = 0;
  for (const m of matches) {
    const entry = m.entry || toCompactCatalogEntry(m.tool);
    const nextCandidate = lines.length === 0 ? entry : `${lines.join('\n')}\n${entry}`;
    const tokCount = estimateTokenCount(nextCandidate);
    if (tokCount > maxTokens) continue;
    lines.push(entry);
    accTokens = tokCount;
    if (lines.length >= limit || accTokens >= maxTokens) break;
  }
  return lines.join('\n');
}
