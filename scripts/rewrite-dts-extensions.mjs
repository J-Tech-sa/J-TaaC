#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
/**
 * Post-`tsc` Declaration (`.d.ts` / `.d.mts` / `.d.cts`) Extension Rewriter
 *
 * TypeScript's `rewriteRelativeImportExtensions` rewrites `.ts`/`.tsx`/`.mts`/`.cts`
 * relative specifiers inside emitted `.js` files while preserving source extensions
 * inside emitted `.d.ts` files. Downstream `NodeNext` consumers with `skipLibCheck: false`
 * fail unless declaration specifiers point to the emitted `.js`/`.mjs`/`.cjs` artifacts.
 *
 * Usage:
 *   node scripts/rewrite-dts-extensions.mjs [dir ...]
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_DIST_DIRS = [
  'packages/core/dist',
  'packages/adapter-http/dist',
  'packages/adapter-mcp/dist',
  'packages/adapter-ui/dist',
  'packages/adapter-j-agent/dist',
];

const UNREWRITTEN_RELATIVE_SPECIFIER_RE = /^(\.\.?\/[^\r\n]*?)(\.(?:ts|tsx|mts|cts))$/;
const DECLARATION_EXT_SPECIFIER_RE = /\.d\.(?:ts|mts|cts)$/;
const DECLARATION_FILE_RE = /\.d\.(?:ts|mts|cts)$/i;

function isIdentStart(code) {
  return (
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    code === 95 ||
    code === 36
  );
}

function isIdentPart(code) {
  return isIdentStart(code) || (code >= 48 && code <= 57);
}

function isWhitespace(code) {
  return code === 32 || code === 9 || code === 10 || code === 13 || code === 11 || code === 12;
}

function resolveReplacementExtension(ext, stem, filePath) {
  if (ext === '.ts' || ext === '.tsx') {
    return '.js';
  }
  if (ext === '.mts') {
    if (filePath && fs.existsSync(path.resolve(path.dirname(filePath), `${stem}.d.mts`))) {
      return '.mjs';
    }
    return '.js';
  }
  if (ext === '.cts') {
    if (filePath && fs.existsSync(path.resolve(path.dirname(filePath), `${stem}.d.cts`))) {
      return '.cjs';
    }
    return '.js';
  }
  return ext;
}

function scanDeclarationSpecifiers(content, onSpecifier) {
  const len = content.length;
  let i = 0;
  let prev1 = null;
  let prev2 = null;
  let prev3 = null;
  const templateBraceDepths = [];

  const pushToken = (tok) => {
    prev3 = prev2;
    prev2 = prev1;
    prev1 = tok;
  };

  const scanTemplateText = () => {
    while (i < len) {
      const ch = content.charCodeAt(i);
      if (ch === 92 /* \ */) {
        i += 2;
        continue;
      }
      if (ch === 96 /* ` */) {
        i += 1;
        pushToken({ type: 'template' });
        return;
      }
      if (ch === 36 /* $ */ && i + 1 < len && content.charCodeAt(i + 1) === 123 /* { */) {
        i += 2;
        templateBraceDepths.push(0);
        pushToken({ type: 'punct', value: '${' });
        return;
      }
      i += 1;
    }
  };

  while (i < len) {
    const ch = content.charCodeAt(i);

    if (isWhitespace(ch)) {
      i += 1;
      continue;
    }

    // Line comment: // ...
    if (ch === 47 /* / */ && i + 1 < len && content.charCodeAt(i + 1) === 47) {
      i += 2;
      while (i < len && content.charCodeAt(i) !== 10) {
        i += 1;
      }
      continue;
    }

    // Block / JSDoc comment: /* ... */
    if (ch === 47 /* / */ && i + 1 < len && content.charCodeAt(i + 1) === 42 /* * */) {
      i += 2;
      while (i < len) {
        if (
          content.charCodeAt(i) === 42 &&
          i + 1 < len &&
          content.charCodeAt(i + 1) === 47
        ) {
          i += 2;
          break;
        }
        i += 1;
      }
      continue;
    }

    // Template literal text
    if (ch === 96 /* ` */) {
      i += 1;
      scanTemplateText();
      continue;
    }

    // Quoted string literal ('...' or "...")
    if (ch === 39 /* ' */ || ch === 34 /* " */) {
      const quote = content[i];
      const start = i;
      i += 1;
      while (i < len) {
        const cur = content.charCodeAt(i);
        if (cur === 92 /* \ */) {
          i += 2;
          continue;
        }
        if (cur === ch) {
          i += 1;
          break;
        }
        i += 1;
      }
      const end = i;
      const specifier = content.slice(start + 1, end > start + 1 && content[end - 1] === quote ? end - 1 : end);

      const isFrom =
        prev1?.type === 'ident' && prev1.value === 'from' && prev2?.type !== 'dot';
      const isSideEffectImport =
        prev1?.type === 'ident' && prev1.value === 'import' && prev2?.type !== 'dot';
      const isDynamicImport =
        prev1?.type === 'lparen' &&
        prev2?.type === 'ident' &&
        prev2.value === 'import' &&
        prev3?.type !== 'dot';
      const isDeclareModule =
        prev1?.type === 'ident' &&
        prev1.value === 'module' &&
        prev2?.type === 'ident' &&
        prev2.value === 'declare';

      if (
        (isFrom || isSideEffectImport || isDynamicImport || isDeclareModule) &&
        !DECLARATION_EXT_SPECIFIER_RE.test(specifier)
      ) {
        const match = UNREWRITTEN_RELATIVE_SPECIFIER_RE.exec(specifier);
        if (match) {
          onSpecifier({
            start,
            end,
            quote,
            specifier,
            stem: match[1],
            ext: match[2],
          });
        }
      }

      pushToken({ type: 'string' });
      continue;
    }

    // Identifier
    if (isIdentStart(ch)) {
      const start = i;
      i += 1;
      while (i < len && isIdentPart(content.charCodeAt(i))) {
        i += 1;
      }
      pushToken({ type: 'ident', value: content.slice(start, i) });
      continue;
    }

    // Punctuation
    i += 1;
    if (ch === 46 /* . */) {
      pushToken({ type: 'dot', value: '.' });
    } else if (ch === 40 /* ( */) {
      pushToken({ type: 'lparen', value: '(' });
    } else if (ch === 123 /* { */) {
      if (templateBraceDepths.length > 0) {
        templateBraceDepths[templateBraceDepths.length - 1] += 1;
      }
      pushToken({ type: 'punct', value: '{' });
    } else if (ch === 125 /* } */) {
      if (templateBraceDepths.length > 0) {
        const top = templateBraceDepths[templateBraceDepths.length - 1];
        if (top === 0) {
          templateBraceDepths.pop();
          pushToken({ type: 'punct', value: '}' });
          scanTemplateText();
          continue;
        }
        templateBraceDepths[templateBraceDepths.length - 1] = top - 1;
      }
      pushToken({ type: 'punct', value: '}' });
    } else {
      pushToken({ type: 'punct', value: content[i - 1] });
    }
  }
}

/**
 * Finds any unrewritten relative `.ts`, `.tsx`, `.mts`, or `.cts` module specifiers
 * in a `.d.ts` / `.d.mts` / `.d.cts` declaration file outside comments.
 */
export function findUnrewrittenDtsSpecifiers(content) {
  if (typeof content !== 'string' || content.length === 0) {
    return [];
  }
  const found = [];
  scanDeclarationSpecifiers(content, (hit) => {
    found.push(hit.specifier);
  });
  return found;
}

/**
 * Rewrites relative `.ts`/`.tsx`/`.mts`/`.cts` module specifiers inside a single
 * declaration source string.
 */
export function rewriteDtsSpecifiersInSource(content, filePath) {
  if (typeof content !== 'string' || content.length === 0) {
    return { content: content ?? '', rewrittenSpecifiers: [] };
  }

  const hits = [];
  scanDeclarationSpecifiers(content, (hit) => {
    hits.push(hit);
  });

  if (hits.length === 0) {
    return { content, rewrittenSpecifiers: [] };
  }

  let out = '';
  let lastIdx = 0;
  const rewrittenSpecifiers = [];
  for (const hit of hits) {
    const nextExt = resolveReplacementExtension(hit.ext, hit.stem, filePath);
    const replacement = `${hit.quote}${hit.stem}${nextExt}${hit.quote}`;
    out += content.slice(lastIdx, hit.start) + replacement;
    lastIdx = hit.end;
    rewrittenSpecifiers.push(`${hit.specifier} -> ${hit.stem}${nextExt}`);
  }
  out += content.slice(lastIdx);

  return { content: out, rewrittenSpecifiers };
}

function collectDeclarationFiles(dirPath, outFiles) {
  if (!fs.existsSync(dirPath)) return;
  const stat = fs.statSync(dirPath);
  if (stat.isFile()) {
    if (DECLARATION_FILE_RE.test(dirPath)) {
      outFiles.push(dirPath);
    }
    return;
  }
  if (!stat.isDirectory()) return;

  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const fullPath = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      collectDeclarationFiles(fullPath, outFiles);
    } else if (entry.isFile() && DECLARATION_FILE_RE.test(entry.name)) {
      outFiles.push(fullPath);
    }
  }
}

/**
 * Recursively rewrites relative `.ts`/`.tsx`/`.mts`/`.cts` specifiers inside all
 * `*.d.ts`, `*.d.mts`, and `*.d.cts` files across the specified target directories.
 * When invoked with no directories (or empty array), defaults to all 5 package `dist/` folders.
 */
export function rewriteDtsExtensions(targetDirs) {
  const resolvedDirs =
    Array.isArray(targetDirs) && targetDirs.length > 0
      ? targetDirs.map((dir) => path.resolve(process.cwd(), dir))
      : DEFAULT_DIST_DIRS.map((rel) => path.join(ROOT, rel));

  const dtsFiles = [];
  for (const dir of resolvedDirs) {
    collectDeclarationFiles(dir, dtsFiles);
  }

  let filesRewritten = 0;
  let specifiersRewritten = 0;

  for (const filePath of dtsFiles) {
    const original = fs.readFileSync(filePath, 'utf8');
    const { content: rewritten, rewrittenSpecifiers } = rewriteDtsSpecifiersInSource(
      original,
      filePath
    );
    if (rewrittenSpecifiers.length > 0 && rewritten !== original) {
      fs.writeFileSync(filePath, rewritten, 'utf8');
      filesRewritten += 1;
      specifiersRewritten += rewrittenSpecifiers.length;
    }
  }

  return {
    filesScanned: dtsFiles.length,
    filesRewritten,
    specifiersRewritten,
  };
}

const isMain =
  process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const cliDirs = process.argv.slice(2);
  const summary = rewriteDtsExtensions(cliDirs);
  console.log(
    `✅ [rewrite-dts-extensions] Scanned ${summary.filesScanned} declaration files, rewrote ${summary.specifiersRewritten} specifiers across ${summary.filesRewritten} files.`
  );
}
