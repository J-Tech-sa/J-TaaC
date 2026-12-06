// SPDX-License-Identifier: Apache-2.0
/**
 * J-TaaC Bilingual (Arabic + English) Zero-Dependency BM25 Catalog Ranker
 *
 * Keeps Zone A filtered tool catalogs strictly < 250 tokens even when an enterprise
 * estate registers 500+ tools across Arabic and English operator prompts.
 *
 * Features:
 * - Full Arabic orthographic normalization (tashkeel/tatweel strip, Alef/Teh-Marbuta/Yeh unification,
 *   Eastern & Extended Arabic-Indic digit conversion)
 * - Arabic consonantal root-skeleton extraction (matches broken plurals like فواتير <-> فاتورة, عملاء <-> عميل)
 * - CamelCase / dot / hyphen identifier splitting & light English suffix stemming
 * - Field-weighted Okapi BM25 ranking across id, tags, summary, summaryAr, and input field keys
 * - WeakMap document index cache for sub-millisecond ranking on 500+ tool registries
 *
 * 100% browser-bundler-safe. Zero node:* imports. Zero external dependencies.
 */

import { type Role, type ToolDefinition } from '../types.ts';
import { isRoleAuthorized } from '../policy/rbac.ts';
import type { ToolRegistry } from './registry.ts';
import {
  estimateTokenCount,
  extractStandardJsonSchema,
  inlineJsonSchemaRefs,
  toCompactCatalogEntry,
} from './schema.ts';

/** Default Zone A cumulative token budget (`240` tokens, `< 250`) for filtered catalogs. */
export const DEFAULT_FILTERED_ZONE_A_MAX_TOKENS = 240;
/** Default maximum tool count (`15`) returned by `rankCatalogTools` and `toFilteredCompactCatalog`. */
export const DEFAULT_FILTERED_TOP_K = 15;

/** Ranking options controlling top-K slice size, Zone A token budget, and RBAC filtering. */
export interface CatalogRankOptions {
  /** Maximum number of ranked tools to return (default: 15) */
  topK?: number | undefined;
  /** Maximum cumulative Zone A token budget (default: 240, strictly < 250 tokens) */
  maxTokens?: number | undefined;
  /** Optional caller role filter (hides tools exceeding caller's minimum role rank) */
  callerRole?: Role | undefined;
  /** Fallback to top tools in registration order when query matches 0 terms (default: true) */
  includeUnmatchedFallback?: boolean | undefined;
}

/** Single ranked tool entry with its BM25 score, compact Zone A line, and token count. */
export interface RankedToolMatch {
  readonly tool: ToolDefinition;
  readonly score: number;
  readonly entry: string;
  readonly tokens: number;
}

/** Budget-bounded Zone A filtered catalog output produced by `toFilteredCompactCatalog`. */
export interface FilteredCatalogResult {
  readonly catalog: string;
  readonly matches: readonly RankedToolMatch[];
  readonly totalTools: number;
  readonly totalTokens: number;
  readonly query: string;
}

const ARABIC_DIACRITICS_RE = /[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED\u0640\u200B-\u200F\uFEFF]/g;
const ARABIC_CHAR_RE = /[\u0600-\u06FF]/;
const EN_STOP_WORDS = new Set([
  'a',
  'an',
  'and',
  'are',
  'as',
  'at',
  'be',
  'by',
  'for',
  'from',
  'in',
  'into',
  'is',
  'it',
  'of',
  'on',
  'or',
  'please',
  'the',
  'this',
  'to',
  'with',
]);
const AR_STOP_WORDS = new Set([
  'في',
  'من',
  'الي',
  'علي',
  'عن',
  'مع',
  'هذا',
  'هذه',
  'ذلك',
  'او',
  'ثم',
  'كل',
  'تم',
]);

/**
 * Normalizes bilingual Arabic/English text into canonical lowercased search text.
 */
export function normalizeBilingualText(text: string): string {
  if (!text) return '';
  let s = text.replace(ARABIC_DIACRITICS_RE, '');

  // Split camelCase / PascalCase before lowercasing
  s = s.replace(/([a-z0-9])([A-Z])/g, '$1 $2');

  let out = '';
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    // Eastern Arabic-Indic digits ٠-٩
    if (code >= 0x0660 && code <= 0x0669) {
      out += String.fromCharCode(48 + (code - 0x0660));
      continue;
    }
    // Extended Arabic-Indic digits ۰-۹
    if (code >= 0x06f0 && code <= 0x06f9) {
      out += String.fromCharCode(48 + (code - 0x06f0));
      continue;
    }
    // Arabic Alef variants (آ أ إ ٱ) -> ا
    if (code === 0x0622 || code === 0x0623 || code === 0x0625 || code === 0x0671) {
      out += '\u0627';
      continue;
    }
    // Alef Maksura (ى) or Yeh with Hamza (ئ) -> ي
    if (code === 0x0649 || code === 0x0626) {
      out += '\u064a';
      continue;
    }
    // Teh Marbuta (ة) -> ه
    if (code === 0x0629) {
      out += '\u0647';
      continue;
    }
    // Waw with Hamza (ؤ) -> و
    if (code === 0x0624) {
      out += '\u0648';
      continue;
    }
    out += s[i]!;
  }

  return out
    .toLowerCase()
    .replace(/[^a-z0-9\u0621-\u064a]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function stemEnglish(token: string): string {
  if (token.length <= 3) return token;
  if (token.endsWith('ies') && token.length > 4) return `${token.slice(0, -3)}y`;
  if (token.endsWith('ing') && token.length > 5) return token.slice(0, -3);
  if (token.endsWith('tion') && token.length > 5) return `${token.slice(0, -4)}t`;
  if (token.endsWith('ments') && token.length > 6) return token.slice(0, -5);
  if (token.endsWith('ment') && token.length > 5) return token.slice(0, -4);
  if (token.endsWith('es') && token.length > 4) return token.slice(0, -2);
  if (token.endsWith('ed') && token.length > 4) return token.slice(0, -2);
  if (token.endsWith('s') && !token.endsWith('ss') && token.length > 3) return token.slice(0, -1);
  return token;
}

const AR_PREFIXES = ['وبال', 'فبال', 'وكال', 'فكال', 'ولل', 'فلل', 'وال', 'بال', 'كال', 'فال', 'لل', 'ال'];
const AR_CLITIC_PREFIXES = ['وب', 'فب', 'ول', 'فل', 'وك', 'فك', 'ب', 'ل', 'و', 'ف', 'ك'];
const AR_SUFFIXES = ['ات', 'ون', 'ين', 'ان', 'يه', 'ها', 'هم', 'كم', 'نا'];

function buildArabicSkeleton(word: string): string | undefined {
  const consonants = word.replace(/[\u0621\u0627\u0648\u064a\u0647]/g, '');
  return consonants.length >= 3 ? `ar_root:${consonants.slice(0, 4)}` : undefined;
}

function stemArabic(token: string): {
  stem: string;
  skeleton?: string | undefined;
  cliticVariants?: readonly string[] | undefined;
} {
  let w = token;
  let strippedDefinitePrefix = false;
  if (w.length >= 4) {
    for (const pre of AR_PREFIXES) {
      if (w.startsWith(pre) && w.length - pre.length >= 3) {
        w = w.slice(pre.length);
        strippedDefinitePrefix = true;
        break;
      }
    }
  }
  if (w.length >= 5) {
    for (const suf of AR_SUFFIXES) {
      if (w.endsWith(suf) && w.length - suf.length >= 3) {
        w = w.slice(0, -suf.length);
        break;
      }
    }
  }
  if (w.endsWith('ه') && w.length >= 4) {
    w = w.slice(0, -1);
  }

  let cliticVariants: string[] | undefined;
  if (!strippedDefinitePrefix && w.length >= 4) {
    for (const clitic of AR_CLITIC_PREFIXES) {
      if (w.startsWith(clitic) && w.length - clitic.length >= 3) {
        const alt = w.slice(clitic.length);
        cliticVariants = [alt];
        const altSkel = buildArabicSkeleton(alt);
        if (altSkel) cliticVariants.push(altSkel);
        break;
      }
    }
  }

  return { stem: w, skeleton: buildArabicSkeleton(w), cliticVariants };
}

/**
 * Tokenizes normalized bilingual text into search terms (including Arabic root skeletons).
 */
export function tokenizeBilingualText(
  text: string,
  options?: { readonly expandArabicClitics?: boolean | undefined }
): string[] {
  const norm = normalizeBilingualText(text);
  if (!norm) return [];
  const rawTokens = norm.split(' ');
  const terms: string[] = [];

  for (const raw of rawTokens) {
    if (!raw) continue;
    if (ARABIC_CHAR_RE.test(raw)) {
      if (AR_STOP_WORDS.has(raw)) continue;
      const { stem, skeleton, cliticVariants } = stemArabic(raw);
      if (stem.length >= 2) terms.push(stem);
      if (skeleton) terms.push(skeleton);
      if (options?.expandArabicClitics && cliticVariants) {
        for (const v of cliticVariants) {
          terms.push(v);
        }
      }
    } else {
      if (EN_STOP_WORDS.has(raw)) continue;
      const stem = stemEnglish(raw);
      if (stem.length >= 2 || /^\d+$/.test(stem)) {
        terms.push(stem);
      }
    }
  }

  return terms;
}

interface IndexedToolDoc {
  readonly weightedTf: Map<string, number>;
  readonly docLength: number;
  readonly rawNormId: string;
  readonly rawNormTags: readonly string[];
}

const INDEX_CACHE = new WeakMap<ToolDefinition, IndexedToolDoc>();

function collectJsonSchemaPropertyKeys(node: unknown, out: Set<string>, depth = 0): void {
  if (!node || typeof node !== 'object' || depth > 3) return;
  const obj = node as Record<string, unknown>;
  if (obj.properties && typeof obj.properties === 'object' && !Array.isArray(obj.properties)) {
    for (const [k, v] of Object.entries(obj.properties as Record<string, unknown>)) {
      out.add(k);
      collectJsonSchemaPropertyKeys(v, out, depth + 1);
    }
  }
  if (obj.items && typeof obj.items === 'object' && !Array.isArray(obj.items)) {
    collectJsonSchemaPropertyKeys(obj.items, out, depth + 1);
  }
  for (const key of ['allOf', 'anyOf', 'oneOf'] as const) {
    const arr = obj[key];
    if (Array.isArray(arr)) {
      for (const branch of arr) collectJsonSchemaPropertyKeys(branch, out, depth + 1);
    }
  }
}

function extractInputFieldHints(tool: ToolDefinition): string {
  const inputSchema = (tool as any).inputSchema ?? tool.input;
  if (!inputSchema || typeof inputSchema !== 'object') return '';
  const shape = typeof inputSchema.shape === 'function' ? inputSchema.shape() : inputSchema.shape;
  if (shape && typeof shape === 'object') {
    return Object.keys(shape).join(' ');
  }
  const stdInput = extractStandardJsonSchema(inputSchema, 'input');
  if (stdInput) {
    const keys = new Set<string>();
    collectJsonSchemaPropertyKeys(stdInput, keys);
    if (keys.size > 0) return [...keys].join(' ');
  }
  const inlined =
    inputSchema.$defs || inputSchema.definitions || typeof inputSchema.$ref === 'string'
      ? inlineJsonSchemaRefs(inputSchema as Record<string, unknown>)
      : inputSchema;
  const keys = new Set<string>();
  collectJsonSchemaPropertyKeys(inlined, keys);
  return [...keys].join(' ');
}

function getIndexedDoc(tool: ToolDefinition): IndexedToolDoc {
  const cached = INDEX_CACHE.get(tool);
  if (cached) return cached;

  const weightedTf = new Map<string, number>();
  let docLength = 0;

  const addField = (value: string | undefined, weight: number): void => {
    if (!value) return;
    const tokens = tokenizeBilingualText(value);
    for (const tok of tokens) {
      const effectiveWeight = tok.startsWith('ar_root:') ? weight * 0.65 : weight;
      weightedTf.set(tok, (weightedTf.get(tok) ?? 0) + effectiveWeight);
      docLength += effectiveWeight;
    }
  };

  addField(tool.id, 3.5);
  if (Array.isArray(tool.tags) && tool.tags.length > 0) {
    addField(tool.tags.join(' '), 3.0);
  }
  addField(tool.summary, 2.0);
  addField(tool.summaryAr, 2.5);
  addField(extractInputFieldHints(tool), 1.2);

  const indexed: IndexedToolDoc = {
    weightedTf,
    docLength: Math.max(1, docLength),
    rawNormId: normalizeBilingualText(tool.id),
    rawNormTags: Array.isArray(tool.tags) ? tool.tags.map(normalizeBilingualText) : [],
  };
  INDEX_CACHE.set(tool, indexed);
  return indexed;
}

function isRoleAllowed(tool: ToolDefinition, callerRole?: Role): boolean {
  if (!callerRole) return true;
  const minRole: Role = ((tool as any).requiredRole ?? tool.policy?.minRole ?? 'user') as Role;
  return isRoleAuthorized(callerRole, minRole, Boolean(tool.mutates));
}

/**
 * Ranks registered tools against an Arabic or English natural-language query using Okapi BM25.
 */
export function rankCatalogTools(
  tools: ToolRegistry | readonly ToolDefinition[],
  query: string,
  options?: CatalogRankOptions
): RankedToolMatch[] {
  const allTools = Array.isArray(tools)
    ? (tools as readonly ToolDefinition[])
    : (tools as ToolRegistry).listTools();
  const visibleTools = options?.callerRole
    ? allTools.filter((t) => isRoleAllowed(t, options.callerRole))
    : allTools;

  if (visibleTools.length === 0) return [];

  const topK = Math.max(1, options?.topK ?? DEFAULT_FILTERED_TOP_K);
  const queryTerms = Array.from(new Set(tokenizeBilingualText(query, { expandArabicClitics: true })));
  const normQuery = normalizeBilingualText(query);

  if (queryTerms.length === 0) {
    if (options?.includeUnmatchedFallback === false) return [];
    return visibleTools.slice(0, topK).map((tool) => {
      const entry = toCompactCatalogEntry(tool);
      return {
        tool,
        score: 0,
        entry,
        tokens: estimateTokenCount(entry),
      };
    });
  }

  const docs = visibleTools.map((tool) => ({ tool, doc: getIndexedDoc(tool) }));
  const N = docs.length;
  const avgDl = docs.reduce((sum, d) => sum + d.doc.docLength, 0) / N;

  // Document frequency per query term
  const df = new Map<string, number>();
  for (const term of queryTerms) {
    let count = 0;
    for (const { doc } of docs) {
      if (doc.weightedTf.has(term)) count += 1;
    }
    df.set(term, count);
  }

  const k1 = 1.5;
  const b = 0.75;
  const scored: Array<{ tool: ToolDefinition; score: number }> = [];

  for (const { tool, doc } of docs) {
    let score = 0;
    for (const term of queryTerms) {
      const tf = doc.weightedTf.get(term) ?? 0;
      if (tf > 0) {
        const n = df.get(term) ?? 0;
        const idf = Math.log(1 + (N - n + 0.5) / (n + 0.5));
        const denom = tf + k1 * (1 - b + b * (doc.docLength / avgDl));
        score += idf * ((tf * (k1 + 1)) / denom);
      } else if (!term.startsWith('ar_root:') && term.length >= 3) {
        // Prefix bonus on tool ID or tags for partial identifier queries
        if (
          doc.rawNormId.includes(term) ||
          doc.rawNormTags.some((tag) => tag.includes(term))
        ) {
          score += 0.65;
        }
      }
    }

    if (normQuery.length >= 3 && doc.rawNormId === normQuery) {
      score += 5.0;
    }

    if (score > 0) {
      scored.push({ tool, score });
    }
  }

  scored.sort((a, b) => b.score - a.score);

  if (scored.length === 0 && options?.includeUnmatchedFallback !== false) {
    return visibleTools.slice(0, topK).map((tool) => {
      const entry = toCompactCatalogEntry(tool);
      return {
        tool,
        score: 0,
        entry,
        tokens: estimateTokenCount(entry),
      };
    });
  }

  return scored.slice(0, topK).map(({ tool, score }) => {
    const entry = toCompactCatalogEntry(tool);
    return {
      tool,
      score,
      entry,
      tokens: estimateTokenCount(entry),
    };
  });
}

/**
 * Compiles a token-budgeted Zone A compact catalog filtered by an Arabic or English query.
 * Guarantees totalTokens <= maxTokens (default: 240, strictly < 250 tokens even at 500+ tools).
 */
export function toFilteredCompactCatalog(
  tools: ToolRegistry | readonly ToolDefinition[],
  query = '',
  options?: CatalogRankOptions
): FilteredCatalogResult {
  const allTools = Array.isArray(tools)
    ? (tools as readonly ToolDefinition[])
    : (tools as ToolRegistry).listTools();
  const maxTokens = Math.max(15, options?.maxTokens ?? DEFAULT_FILTERED_ZONE_A_MAX_TOKENS);
  const ranked = rankCatalogTools(allTools, query, options);

  const selected: RankedToolMatch[] = [];
  const lines: string[] = [];
  let runningTokens = 0;

  for (const item of ranked) {
    const candidateLines = [...lines, item.entry].join('\n');
    const candidateTokens = estimateTokenCount(candidateLines);
    if (candidateTokens > maxTokens) {
      break;
    }
    selected.push(item);
    lines.push(item.entry);
    runningTokens = candidateTokens;
  }

  return {
    catalog: lines.join('\n'),
    matches: selected,
    totalTools: allTools.length,
    totalTokens: runningTokens,
    query,
  };
}
