#!/usr/bin/env node
/**
 * J-TaaC Automated Repository Gate Verifier (Permissive License + Supply Chain + Brand + Hygiene)
 *
 * Enforces:
 * 1. Permissive License Compliance (MIT, Apache-2.0, BSD-2-Clause, BSD-3-Clause, ISC,
 *    0BSD, BlueOak-1.0.0, CC0-1.0, Unlicense) on all third-party dependencies while
 *    requiring Apache-2.0 on all public @j-tech-sa/* packages (UNLICENSED forbidden on public packages).
 * 2. Zero-Trust Non-PRC Supply-Chain Package & Lockfile Denylist (pnpm-lock.yaml audited
 *    directly without requiring node_modules/: sha512- integrity, npmjs-only tarballs,
 *    no exotic URLs, no workspace escapes, expanded PRC domain/package checks).
 * 3. English Latin Brand Policy (requires all 8 canonical marks in governance docs and forbids Arabic
 *    phonetic transliterations of J-Tech, J-TaaC, J-Decision, J-Sigma, J-Airlock, J-Agent, J-Star, J-Cyber).
 * 4. Take-1 Anti-Pattern Guard (forbids .form.json code-dump files and .atom.ts stub files).
 * 5. Publishable Package & Repo Hygiene (LICENSE in pkg.files & on disk; 0 /workspace/, /home/, internal process jargon, or PRC domain leaks).
 * 6. Markdown Link, Heading Anchor, <kbd>, Zero-WAN Badge & SVG Asset Audit (no broken relative links/anchors/assets; no external badge/font CDNs).
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const ALLOWED_THIRD_PARTY_LICENSES = new Set([
  'MIT',
  'Apache-2.0',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'ISC',
  '0BSD',
  'BlueOak-1.0.0',
  'CC0-1.0',
  'Unlicense',
]);

const FORBIDDEN_COPYLEFT_PATTERNS = [
  /GPL/i, // Covers GPL, AGPL, LGPL
  /SSPL/i,
  /EUPL/i,
  /CC-BY-SA/i,
  /OSL/i,
  /CPAL/i,
  /MPL/i,
  /EPL/i,
  /CDDL/i,
  /MS-RL/i,
  /GFDL/i,
  /BUSL/i,
  /Commons[-\s]?Clause/i,
  /Server-Side/i,
];

function isCopyleftLicense(id) {
  const clean = id.trim();
  return FORBIDDEN_COPYLEFT_PATTERNS.some((pat) => pat.test(clean));
}

/**
 * Parses and evaluates compound SPDX license expressions.
 * Rules:
 * - For OR: at least one alternative must be permissive (in ALLOWED_THIRD_PARTY_LICENSES),
 *   and NO alternative may be a viral copyleft license (GPL, AGPL, SSPL, EUPL, CC-BY-SA, etc.).
 * - For AND: ALL alternatives must be permissive and none copyleft.
 * - Cleanly handles parentheses, whitespace, and 'WITH <exception>'.
 * - Strict fail-closed rejection for copyleft or unapproved licenses.
 */
function evaluateLicenseExpression(expr) {
  if (typeof expr !== 'string' || !expr.trim()) {
    return { ok: false, error: 'Empty or non-string license expression' };
  }

  const tokens = [];
  const regex = /\s*(\(|\)|AND|OR|[^\s()]+)\s*/g;
  let match;
  while ((match = regex.exec(expr)) !== null) {
    tokens.push(match[1]);
  }
  if (tokens.length === 0) {
    return { ok: false, error: 'Empty license expression' };
  }

  let pos = 0;
  function peek() {
    return tokens[pos];
  }
  function consume() {
    return tokens[pos++];
  }

  function parseExpression() {
    return parseOr();
  }

  function parseOr() {
    let node = parseAnd();
    while (peek() === 'OR') {
      consume();
      const right = parseAnd();
      const hasCopyleft = node.hasCopyleft || right.hasCopyleft;
      const isPermissive = (node.isPermissive || right.isPermissive) && !hasCopyleft;
      node = {
        type: 'OR',
        hasCopyleft,
        isPermissive,
        ok: isPermissive && !hasCopyleft,
        left: node,
        right,
      };
    }
    return node;
  }

  function parseAnd() {
    let node = parsePrimary();
    while (peek() === 'AND') {
      consume();
      const right = parsePrimary();
      const hasCopyleft = node.hasCopyleft || right.hasCopyleft;
      const isPermissive = node.isPermissive && right.isPermissive && !hasCopyleft;
      node = {
        type: 'AND',
        hasCopyleft,
        isPermissive,
        ok: isPermissive && !hasCopyleft,
        left: node,
        right,
      };
    }
    return node;
  }

  function parsePrimary() {
    const token = peek();
    if (!token) {
      throw new Error('Unexpected end of license expression');
    }
    if (token === '(') {
      consume();
      const node = parseExpression();
      if (peek() !== ')') {
        throw new Error('Missing closing parenthesis in license expression');
      }
      consume();
      return node;
    }
    if (token === 'OR' || token === 'AND' || token === ')') {
      throw new Error(`Unexpected token "${token}" in license expression`);
    }
    consume();

    let fullId = token;
    if (peek() === 'WITH') {
      consume();
      const exc = peek();
      if (!exc || exc === '(' || exc === ')' || exc === 'AND' || exc === 'OR') {
        throw new Error('Missing exception identifier after WITH');
      }
      fullId += ' WITH ' + consume();
    }
    const cleanId = fullId.trim();
    const copyleft = isCopyleftLicense(cleanId);
    let permissive = false;
    if (!copyleft) {
      if (ALLOWED_THIRD_PARTY_LICENSES.has(cleanId)) {
        permissive = true;
      } else if (cleanId.includes(' WITH ')) {
        const [baseLic, exc] = cleanId.split(' WITH ');
        permissive = ALLOWED_THIRD_PARTY_LICENSES.has(baseLic.trim()) && !isCopyleftLicense(exc.trim());
      }
    }
    return {
      type: 'IDENTIFIER',
      id: cleanId,
      hasCopyleft: copyleft,
      isPermissive: permissive,
      ok: permissive && !copyleft,
    };
  }

  try {
    const ast = parseExpression();
    if (pos < tokens.length) {
      return { ok: false, error: `Trailing token "${tokens[pos]}" in license expression` };
    }
    if (ast.hasCopyleft) {
      return { ok: false, error: 'Forbidden viral copyleft license detected in expression' };
    }
    if (!ast.ok || !ast.isPermissive) {
      return { ok: false, error: 'Unapproved or non-permissive license in expression' };
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, error: `SPDX syntax error: ${err.message}` };
  }
}

const FORBIDDEN_PRC_PACKAGE_PATTERNS = [
  /^@qwen/i,
  /^qwen/i,
  /^deepseek/i,
  /^@deepseek/i,
  /^baichuan/i,
  /^@baichuan/i,
  /^chatglm/i,
  /^zhipu/i,
  /^@zhipu/i,
  /^moonshot/i,
  /^@moonshot/i,
  /^kimi-/i,
  /^minimax/i,
  /^@minimax/i,
  /^ernie-/i,
  /^paddle/i,
  /^modelscope/i,
  /^dashscope/i,
  /^volcengine/i,
  /^@volcengine/i,
  /^aliyun/i,
  /^@aliyun/i,
  /^tencentcloud/i,
  /^@tencentcloud/i,
  /^@tencent\//i,
  /^huaweicloud/i,
  /^baidubce/i,
  /^@baidu\//i,
  /^bytedance/i,
  /^@bytedance\//i,
  /^doubao/i,
  /^hunyuan/i,
  /^bigmodel/i,
  /^siliconflow/i,
  /^sensetime/i,
  /^iflytek/i,
  /^stepfun/i,
];

const CANONICAL_BRAND_MARKS = [
  'J-Tech',
  'J-TaaC',
  'J-Decision',
  'J-Sigma',
  'J-Airlock',
  'J-Agent',
  'J-Star',
  'J-Cyber',
];

const REQUIRED_BRAND_MARK_DOCS = [
  'TRADEMARKS.md',
  'NOTICE',
  'AGENTS.md',
  'CONTRIBUTING.md',
  'README.md',
  'README.ar.md',
  '.github/PULL_REQUEST_TEMPLATE.md',
  'packages/core/NOTICE',
  'packages/adapter-http/NOTICE',
  'packages/adapter-mcp/NOTICE',
  'packages/adapter-ui/NOTICE',
  'packages/adapter-j-agent/NOTICE',
];

// Forbidden Arabic phonetic transliterations of J-Tech, J-TaaC, J-Decision, J-Sigma, J-Airlock, J-Agent, J-Star, J-Cyber (plus legacy J-Voice, J-Design)
const FORBIDDEN_ARABIC_BRAND_SPELLINGS = (() => {
  const prefixes = ['جاي', 'جي', 'جيه'];
  const separators = [' ', '-', ''];
  const stems = [
    'تك',
    'تيك',
    'ايجنت',
    'إيجنت',
    'أيجنت',
    'ستار',
    'تاك',
    'ديزاين',
    'ديسيجن',
    'ديسيشن',
    'ديسجن',
    'فويس',
    'سيجما',
    'سيغما',
    'سايبر',
    'ايرلوك',
    'إيرلوك',
    'أيرلوك',
  ];
  const variants = [];
  for (const prefix of prefixes) {
    for (const sep of separators) {
      for (const stem of stems) {
        variants.push(`${prefix}${sep}${stem}`);
      }
    }
  }
  return variants;
})();

function auditArabicBrandSpellings(content, relPath = '') {
  const normRelPath = relPath.replace(/\\/g, '/');
  const outViolations = [];
  if (
    typeof content !== 'string' ||
    normRelPath === 'scripts/verify-gates.mjs' ||
    (normRelPath.startsWith('benchmarks/results/') && isContentScanAllowlisted(normRelPath))
  ) {
    return { ok: true, violations: outViolations };
  }
  for (const forbidden of FORBIDDEN_ARABIC_BRAND_SPELLINGS) {
    if (content.includes(forbidden)) {
      outViolations.push(
        `[BRAND-SPELLING] Forbidden Arabic phonetic brand spelling "${forbidden}" in ${normRelPath || '<inline>'} (use English Latin letters: ${CANONICAL_BRAND_MARKS.join(', ')})`
      );
    }
  }
  return { ok: outViolations.length === 0, violations: outViolations };
}

const REQUIRED_ROOT_FILES = [
  'README.md',
  'AGENTS.md',
  'pnpm-workspace.yaml',
  'package.json',
  'tsconfig.base.json',
  'pnpm-lock.yaml',
  'LICENSE',
];

const IGNORED_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  'build',
  'coverage',
  '.pnpm-store',
  '.agents',
  '.tarballs',
]);

const FORBIDDEN_PRC_REGISTRY_PATTERNS = [
  /npmmirror\.com/i,
  /taobao\.org/i,
  /cnpmjs\.org/i,
  /aliyuncs\.com/i,
  /alibabacloud\.com/i,
  /myhuaweicloud\.com/i,
  /huaweicloud\.com/i,
  /tencentcloudapi\.com/i,
  /cloud\.tencent\.com/i,
  /deepseek\.com/i,
  /modelscope\.cn/i,
  /volces\.com/i,
  /volcengine\.com/i,
  /baidubce\.com/i,
  /bigmodel\.cn/i,
  /zhipuai\.cn/i,
  /moonshot\.cn/i,
  /baichuan-ai\.com/i,
  /minimax\.chat/i,
  /minimaxi\.com/i,
  /siliconflow\.cn/i,
  /gitee\.com/i,
  /coding\.net/i,
  /bytedance\.com/i,
  /xfyun\.cn/i,
  /sensetime\.com/i,
  /lingyiwanwu\.com/i,
  /stepfun\.com/i,
];

const CONTENT_SCAN_ALLOWLIST_EXACT = new Set([
  'scripts/verify-gates.mjs',
  'benchmarks/test/verify-gates.test.ts',
]);

const CONTENT_SCAN_ALLOWLIST_PREFIXES = [
  'benchmarks/results/g9-goal3-paired-benchmarks/',
];

function isContentScanAllowlisted(relPath) {
  const norm = relPath.replace(/\\/g, '/');
  return (
    CONTENT_SCAN_ALLOWLIST_EXACT.has(norm) ||
    CONTENT_SCAN_ALLOWLIST_PREFIXES.some((prefix) => norm.startsWith(prefix))
  );
}

const EXOTIC_SPEC_PROTOCOL_REGEX = /^(git\+|git:\/\/|ssh:\/\/|https?:|github:|gitlab:|bitbucket:|tarball:)/i;
const EXOTIC_LOCK_KEY_PROTOCOL_REGEX =
  /(^|@)(https?:|git\+|git:\/\/|ssh:\/\/|github:|gitlab:|bitbucket:|file:|tarball:)/i;

function unquoteYamlToken(raw) {
  let s = raw.trim();
  if ((s.startsWith("'") && s.endsWith("'")) || (s.startsWith('"') && s.endsWith('"'))) {
    s = s.slice(1, -1);
  }
  return s;
}

function extractPackageNameFromLockKey(rawKey) {
  const clean = unquoteYamlToken(rawKey);
  if (clean.startsWith('@')) {
    const secondAt = clean.indexOf('@', 1);
    return secondAt > 0 ? clean.slice(0, secondAt) : clean;
  }
  const firstAt = clean.indexOf('@');
  return firstAt > 0 ? clean.slice(0, firstAt) : clean;
}

function checkForbiddenPackageName(pkgName, contextLabel, outViolations) {
  for (const pattern of FORBIDDEN_PRC_PACKAGE_PATTERNS) {
    if (pattern.test(pkgName)) {
      outViolations.push(`[ERR_PRC_ORIGIN_DENIED] Forbidden PRC package "${pkgName}" in ${contextLabel}`);
    }
  }
  if (/^@j-tech(?:-sa)?\/design/.test(pkgName)) {
    outViolations.push(`[ZERO-COUPLING] Runtime/package coupling to "${pkgName}" forbidden in ${contextLabel}`);
  }
}

function validateLockPackageBlock(pkgKey, blockLines, relPath, outViolations) {
  const cleanKey = unquoteYamlToken(pkgKey);
  const pkgName = extractPackageNameFromLockKey(cleanKey);

  if (EXOTIC_LOCK_KEY_PROTOCOL_REGEX.test(cleanKey)) {
    outViolations.push(
      `[SUPPLY-CHAIN] Exotic URL/git/file package key "${cleanKey}" forbidden in ${relPath}`
    );
  }
  checkForbiddenPackageName(pkgName, `${relPath} (${cleanKey})`, outViolations);

  let resolutionText = '';
  let inResolutionBlock = false;
  for (const line of blockLines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const indent = line.length - line.trimStart().length;
    if (indent === 4 && /^resolution\s*:/.test(trimmed)) {
      resolutionText += ' ' + trimmed;
      inResolutionBlock = !trimmed.includes('{');
      continue;
    }
    if (inResolutionBlock) {
      if (indent <= 4) {
        inResolutionBlock = false;
      } else {
        resolutionText += ' ' + trimmed;
      }
    }
  }

  if (!resolutionText.trim()) {
    outViolations.push(
      `[SUPPLY-CHAIN] Lockfile package "${cleanKey}" in ${relPath} is missing resolution metadata`
    );
    return;
  }

  if (/\btype\s*:\s*['"]?(git|directory)['"]?/i.test(resolutionText) || /\brepo\s*:/i.test(resolutionText) || /\bcommit\s*:/i.test(resolutionText)) {
    outViolations.push(
      `[SUPPLY-CHAIN] Exotic git/directory resolution forbidden for "${cleanKey}" in ${relPath}`
    );
  }

  const tarballMatch = resolutionText.match(/\btarball\s*:\s*['"]?([^,'"\s}]+)['"]?/i);
  if (tarballMatch && !tarballMatch[1].startsWith('https://registry.npmjs.org/')) {
    outViolations.push(
      `[SUPPLY-CHAIN] Non-npmjs tarball URL "${tarballMatch[1]}" forbidden for "${cleanKey}" in ${relPath}`
    );
  }

  const urls = resolutionText.match(/https?:\/\/[^\s,}'"]+/gi) ?? [];
  for (const url of urls) {
    if (!url.startsWith('https://registry.npmjs.org/')) {
      outViolations.push(
        `[SUPPLY-CHAIN] Exotic registry/tarball URL "${url}" forbidden for "${cleanKey}" in ${relPath}`
      );
    }
  }

  if (/\bintegrity\s*:\s*['"]?sha1-/i.test(resolutionText)) {
    outViolations.push(
      `[SUPPLY-CHAIN] Weak sha1 integrity digest forbidden for "${cleanKey}" in ${relPath} (sha512- required)`
    );
  } else if (!/\bintegrity\s*:\s*['"]?sha512-[A-Za-z0-9+/=]{20,}['"]?/.test(resolutionText)) {
    outViolations.push(
      `[SUPPLY-CHAIN] Lockfile package "${cleanKey}" in ${relPath} is missing valid sha512- integrity digest`
    );
  }
}

function stripLockPeerSuffix(snapKey) {
  const pIdx = snapKey.indexOf('(');
  return pIdx >= 0 ? snapKey.slice(0, pIdx) : snapKey;
}

function auditPnpmLockfile(yamlContent, options = {}) {
  const rootDir = path.resolve(options.rootDir ?? ROOT);
  const relPath = options.relPath ?? 'pnpm-lock.yaml';
  const outViolations = [];

  if (typeof yamlContent !== 'string' || !yamlContent.trim()) {
    outViolations.push(`[SUPPLY-CHAIN] ${relPath} is empty or unreadable`);
    return { ok: false, violations: outViolations };
  }

  for (const pat of FORBIDDEN_PRC_REGISTRY_PATTERNS) {
    if (pat.test(yamlContent)) {
      outViolations.push(
        `[ERR_PRC_ORIGIN_DENIED] Forbidden PRC registry/mirror URL matching ${pat} detected in ${relPath}`
      );
    }
  }

  const lines = yamlContent.split(/\r?\n/);
  let topSection = '';
  let currentImporter = '.';
  let currentDepSection = '';
  let currentDepName = '';
  let currentPkgKey = '';
  let currentPkgLines = [];
  let currentSnapKey = '';
  let currentSnapSub = '';
  const packageKeys = new Set();
  const importerSeeds = [];
  const snapshotsMap = new Map();

  const flushPkgBlock = () => {
    if (currentPkgKey) {
      packageKeys.add(unquoteYamlToken(currentPkgKey));
      validateLockPackageBlock(currentPkgKey, currentPkgLines, relPath, outViolations);
      currentPkgKey = '';
      currentPkgLines = [];
    }
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const indent = line.length - line.trimStart().length;

    if (indent === 0) {
      flushPkgBlock();
      const colonIdx = trimmed.indexOf(':');
      topSection = colonIdx >= 0 ? trimmed.slice(0, colonIdx).trim() : trimmed;
      currentImporter = '.';
      currentDepSection = '';
      currentDepName = '';
      currentSnapKey = '';
      currentSnapSub = '';
      continue;
    }

    if (topSection === 'importers') {
      if (indent === 2) {
        const keyPart = trimmed.replace(/:\s*(\{\}\s*)?$/, '');
        currentImporter = unquoteYamlToken(keyPart);
        currentDepSection = '';
        currentDepName = '';
      } else if (indent === 4) {
        const sec = trimmed.replace(/:\s*(\{\}\s*)?$/, '');
        currentDepSection =
          sec === 'dependencies' ||
          sec === 'devDependencies' ||
          sec === 'peerDependencies' ||
          sec === 'optionalDependencies'
            ? sec
            : '';
        currentDepName = '';
      } else if (indent === 6 && currentDepSection) {
        const depKey = trimmed.replace(/:\s*$/, '');
        currentDepName = unquoteYamlToken(depKey);
        checkForbiddenPackageName(currentDepName, `${relPath} (${currentImporter})`, outViolations);
      } else if (indent === 8 && currentDepSection && currentDepName) {
        const match = trimmed.match(/^(specifier|version)\s*:\s*(.+)$/);
        if (match) {
          const field = match[1];
          const val = unquoteYamlToken(match[2]);
          if (EXOTIC_SPEC_PROTOCOL_REGEX.test(val)) {
            outViolations.push(
              `[SUPPLY-CHAIN] Exotic URL/git ${field} "${currentDepName}: ${val}" forbidden in ${relPath} (${currentImporter})`
            );
          }
          if (field === 'version') {
            if (val.startsWith('link:')) {
              const linkTarget = val.slice('link:'.length);
              const importerDir = path.resolve(rootDir, currentImporter === '.' ? '.' : currentImporter);
              const resolvedTarget = path.resolve(importerDir, linkTarget);
              const rootWithSep = rootDir.endsWith(path.sep) ? rootDir : rootDir + path.sep;
              if (resolvedTarget !== rootDir && !resolvedTarget.startsWith(rootWithSep)) {
                outViolations.push(
                  `[WORKSPACE-ISOLATION] Relative cross-repo link "${currentDepName}: ${val}" in ${relPath} (${currentImporter}) escapes workspace root`
                );
              }
            } else if (
              currentDepSection === 'dependencies' ||
              currentDepSection === 'devDependencies' ||
              currentDepSection === 'optionalDependencies'
            ) {
              importerSeeds.push(`${currentDepName}@${val}`);
            }
          }
        }
      }
      continue;
    }

    if (topSection === 'packages') {
      if (indent === 2) {
        flushPkgBlock();
        currentPkgKey = trimmed.replace(/:\s*(\{\}\s*)?$/, '');
        currentPkgLines = [];
      } else if (currentPkgKey) {
        currentPkgLines.push(line);
      }
      continue;
    }

    if (topSection === 'snapshots') {
      if (indent === 2) {
        const snapKey = trimmed.replace(/:\s*(\{\}\s*)?$/, '');
        const cleanSnapKey = unquoteYamlToken(snapKey);
        currentSnapKey = cleanSnapKey;
        currentSnapSub = '';
        if (!snapshotsMap.has(cleanSnapKey)) {
          snapshotsMap.set(cleanSnapKey, []);
        }
        if (EXOTIC_LOCK_KEY_PROTOCOL_REGEX.test(cleanSnapKey)) {
          outViolations.push(
            `[SUPPLY-CHAIN] Exotic URL/git/file snapshot key "${cleanSnapKey}" forbidden in ${relPath}`
          );
        }
        const pkgName = extractPackageNameFromLockKey(cleanSnapKey);
        checkForbiddenPackageName(pkgName, `${relPath} snapshots (${cleanSnapKey})`, outViolations);
      } else if (indent === 4 && currentSnapKey) {
        currentSnapSub = trimmed.replace(/:\s*(\{\}\s*)?$/, '');
      } else if (
        indent === 6 &&
        currentSnapKey &&
        (currentSnapSub === 'dependencies' || currentSnapSub === 'optionalDependencies')
      ) {
        const colonIdx = trimmed.indexOf(':');
        if (colonIdx > 0) {
          const childName = unquoteYamlToken(trimmed.slice(0, colonIdx));
          const childVer = unquoteYamlToken(trimmed.slice(colonIdx + 1));
          if (childName && childVer && !childVer.startsWith('link:')) {
            snapshotsMap.get(currentSnapKey).push(`${childName}@${childVer}`);
          }
        }
      }
    }
  }

  flushPkgBlock();

  if (packageKeys.size === 0) {
    outViolations.push(`[SUPPLY-CHAIN] ${relPath} must contain at least 1 resolved package entry under packages:`);
  }

  // BFS reachability from workspace importers through snapshots -> packages (`R2-OSS-01`)
  const reachableSnapshots = new Set();
  const queue = [...importerSeeds];
  while (queue.length > 0) {
    const snapKey = queue.shift();
    if (reachableSnapshots.has(snapKey)) continue;
    reachableSnapshots.add(snapKey);
    const deps = snapshotsMap.get(snapKey);
    if (!deps) {
      outViolations.push(
        `[SUPPLY-CHAIN] Unresolved importer/transitive snapshot "${snapKey}" missing from snapshots in ${relPath}`
      );
      continue;
    }
    for (const childKey of deps) {
      if (!reachableSnapshots.has(childKey)) {
        queue.push(childKey);
      }
    }
  }

  for (const snapKey of snapshotsMap.keys()) {
    if (!reachableSnapshots.has(snapKey)) {
      outViolations.push(
        `[SUPPLY-CHAIN] Orphaned lockfile snapshot "${snapKey}" in ${relPath} is unreachable from workspace importers`
      );
    }
  }

  const reachablePackages = new Set([...reachableSnapshots].map(stripLockPeerSuffix));
  for (const pkgKey of packageKeys) {
    if (!reachablePackages.has(pkgKey)) {
      outViolations.push(
        `[SUPPLY-CHAIN] Orphaned lockfile package "${pkgKey}" in ${relPath} is unreachable from workspace importers`
      );
    }
  }

  return { ok: outViolations.length === 0, violations: outViolations };
}

function auditPackageJsonObject(pkg, options = {}) {
  const relPath = options.relPath ?? 'package.json';
  const normRelPath = relPath.replace(/\\/g, '/');
  const pkgDir = options.pkgDir;
  const outViolations = [];
  const isInternal = typeof pkg?.name === 'string' && (pkg.name.startsWith('@j-tech-sa/') || pkg.name.startsWith('@j-tech/'));

  if (isInternal) {
    const isPublicInternal = /^packages\/[^/]+\/package\.json$/.test(normRelPath) || pkg.private !== true;
    if (isPublicInternal) {
      if (pkg.license !== 'Apache-2.0') {
        outViolations.push(
          `[PUBLIC-LICENSE] Publishable @j-tech-sa/* package ${normRelPath} must declare "license": "Apache-2.0" (UNLICENSED forbidden; found "${pkg.license ?? 'missing'}")`
        );
      }
    } else if (pkg.license !== 'UNLICENSED' && pkg.license !== 'Apache-2.0') {
      outViolations.push(
        `[PRIVATE-LICENSE] Internal @j-tech-sa/* package ${normRelPath} must declare "license": "UNLICENSED" or "Apache-2.0" (found "${pkg.license ?? 'missing'}")`
      );
    }
    if (/^packages\/[^/]+\/package\.json$/.test(normRelPath)) {
      if (!Array.isArray(pkg.files) || !pkg.files.includes('dist')) {
        outViolations.push(
          `[PACK-HYGIENE] Publishable tarball package ${normRelPath} must declare "files" containing "dist"`
        );
      }
      if (!Array.isArray(pkg.files) || !pkg.files.includes('LICENSE')) {
        outViolations.push(
          `[PACK-HYGIENE] Publishable tarball package ${normRelPath} must declare "files" containing "LICENSE"`
        );
      }
      if (pkgDir && !fs.existsSync(path.join(pkgDir, 'LICENSE'))) {
        outViolations.push(
          `[PACK-HYGIENE] Publishable tarball package ${normRelPath} is missing LICENSE file in ${path.dirname(normRelPath)}`
        );
      }
      if (pkgDir && Array.isArray(pkg.files) && pkg.files.includes('NOTICE') && !fs.existsSync(path.join(pkgDir, 'NOTICE'))) {
        outViolations.push(
          `[PACK-HYGIENE] Publishable tarball package ${normRelPath} declares "NOTICE" in files but is missing NOTICE file in ${path.dirname(normRelPath)}`
        );
      }
    }
  } else {
    const lic = typeof pkg?.license === 'string' ? pkg.license : pkg?.license?.type;
    if (!lic || !lic.trim()) {
      outViolations.push(
        `[GATE-J-LICENSE] Missing required "license" field in ${normRelPath} (fail-closed Gate J enforcement)`
      );
    } else {
      const evalRes = evaluateLicenseExpression(lic);
      if (!evalRes.ok) {
        outViolations.push(
          `[GATE-J-LICENSE] Non-permissive license "${lic}" in ${normRelPath} (${evalRes.error || 'unapproved or copyleft'})`
        );
      }
    }
  }

  const metadataUrls = [
    pkg?.homepage,
    typeof pkg?.repository === 'string' ? pkg.repository : pkg?.repository?.url,
    typeof pkg?.bugs === 'string' ? pkg.bugs : pkg?.bugs?.url,
  ].filter((v) => typeof v === 'string');
  for (const metaUrl of metadataUrls) {
    for (const pat of FORBIDDEN_PRC_REGISTRY_PATTERNS) {
      if (pat.test(metaUrl)) {
        outViolations.push(
          `[ERR_PRC_ORIGIN_DENIED] Forbidden PRC domain/origin matching ${pat} in ${normRelPath}`
        );
      }
    }
  }

  const allDeps = {
    ...(pkg?.dependencies ?? {}),
    ...(pkg?.devDependencies ?? {}),
    ...(pkg?.peerDependencies ?? {}),
    ...(pkg?.optionalDependencies ?? {}),
  };
  for (const [depName, spec] of Object.entries(allDeps)) {
    checkForbiddenPackageName(depName, normRelPath, outViolations);
    if (/^packages\/[^/]+\/package\.json$/.test(normRelPath) && /^@j-tech(?:-sa)?\/design\b/.test(depName)) {
      outViolations.push(
        `[ZERO-COUPLING] Runtime/package coupling to "${depName}" forbidden in ${normRelPath}`
      );
    }
    if (typeof spec === 'string' && /(^|:)\.\.\/\.\.\//.test(spec)) {
      outViolations.push(
        `[WORKSPACE-ISOLATION] Relative cross-repo dependency "${depName}: ${spec}" forbidden in ${normRelPath}`
      );
    }
    if (typeof spec === 'string' && EXOTIC_SPEC_PROTOCOL_REGEX.test(spec)) {
      outViolations.push(
        `[SUPPLY-CHAIN] Exotic URL/git dependency "${depName}: ${spec}" forbidden in ${normRelPath}`
      );
    }
    if (typeof spec === 'string') {
      for (const pat of FORBIDDEN_PRC_REGISTRY_PATTERNS) {
        if (pat.test(spec)) {
          outViolations.push(
            `[ERR_PRC_ORIGIN_DENIED] Forbidden PRC registry/mirror URL matching ${pat} in "${depName}: ${spec}" (${normRelPath})`
          );
        }
      }
    }
  }

  return { ok: outViolations.length === 0, violations: outViolations };
}

function auditUiRuleD(content, relPath) {
  const normRelPath = relPath.replace(/\\/g, '/');
  const outViolations = [];
  if (typeof content !== 'string' || !/^packages\/adapter-ui\/src\/.+\.(ts|tsx)$/.test(normRelPath)) {
    return { ok: true, violations: outViolations };
  }
  const stripped = content.replace(
    /("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`)|\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g,
    (_match, strLit) => (strLit ? strLit : ' ')
  );
  if (/<kbd\b/i.test(stripped)) {
    outViolations.push(`[RULE-D-NO-KBD] Forbidden <kbd> keyboard shortcut badge in ${normRelPath}`);
  }
  if (
    /addEventListener\(\s*['"]key(?:down|up|press)['"]/.test(stripped) ||
    /\bonKey(?:Down|Up|Press)\s*=/.test(stripped)
  ) {
    outViolations.push(
      `[RULE-D-NO-KEYDOWN] Forbidden key event listener or JSX key handler in ${normRelPath}`
    );
  }
  return { ok: outViolations.length === 0, violations: outViolations };
}

const FORBIDDEN_PDPL_WRONG_ARTICLE_REGEX = new RegExp('\\bArt(?:\\.|icle)\\s*3' + '3\\b', 'i');
const FORBIDDEN_HOME_PATH_REGEX = new RegExp('/ho' + 'me/', 'i');
const FORBIDDEN_INTERNAL_DIR_REGEX = /\b(?:Phases|Business|Marketing)\//;
const FORBIDDEN_INTERNAL_PROCESS_REGEX = /(?:^|\s)\/swarm\b|\bCentral Control\b|\bRule\s+(?:R18|[RDW])\b/i;
const FORBIDDEN_GATE_J_REGEX = /\bGate[- ]J\b/i;
const FORBIDDEN_WAVE_NUM_REGEX = /\bWave\s+\d/i;

function auditPublishableContent(content, relPath) {
  const normRelPath = relPath.replace(/\\/g, '/');
  const tag = normRelPath === 'README.md' ? '[README-SELF-CONTAINED]' : '[PUBLISH-HYGIENE]';
  const outViolations = [];
  if (typeof content !== 'string') {
    return { ok: true, violations: outViolations };
  }
  if (/\bSOT\//.test(content)) {
    outViolations.push(`${tag} ${normRelPath} must contain 0 SOT/ references or links`);
  }
  if (/\/workspace\//.test(content)) {
    outViolations.push(`${tag} ${normRelPath} must contain 0 /workspace/ machine-local paths`);
  }
  if (FORBIDDEN_HOME_PATH_REGEX.test(content)) {
    outViolations.push(`${tag} ${normRelPath} must contain 0 machine-local home directory paths`);
  }
  if (FORBIDDEN_INTERNAL_DIR_REGEX.test(content)) {
    outViolations.push(`${tag} ${normRelPath} must contain 0 internal directory references (Phases/, Business/, Marketing/)`);
  }
  if (FORBIDDEN_INTERNAL_PROCESS_REGEX.test(content)) {
    outViolations.push(`${tag} ${normRelPath} must contain 0 internal process jargon`);
  }
  if (
    (normRelPath.endsWith('.md') || normRelPath.startsWith('.github/')) &&
    FORBIDDEN_GATE_J_REGEX.test(content)
  ) {
    outViolations.push(`${tag} ${normRelPath} must contain 0 internal Gate-J/Gate J labels`);
  }
  if (
    (normRelPath === 'AGENTS.md' || normRelPath === 'README.md' || normRelPath === 'README.ar.md') &&
    FORBIDDEN_WAVE_NUM_REGEX.test(content)
  ) {
    outViolations.push(`${tag} ${normRelPath} must contain 0 internal Wave numbering references`);
  }
  if (FORBIDDEN_PDPL_WRONG_ARTICLE_REGEX.test(content)) {
    outViolations.push(
      `${tag} ${normRelPath} must cite Saudi PDPL Article 29 for residency & PII masking (deprecated article citation detected)`
    );
  }
  for (const pat of FORBIDDEN_PRC_REGISTRY_PATTERNS) {
    if (pat.test(content)) {
      outViolations.push(
        `[ERR_PRC_ORIGIN_DENIED] Forbidden PRC domain/origin matching ${pat} detected in ${normRelPath}`
      );
    }
  }
  return { ok: outViolations.length === 0, violations: outViolations };
}

function auditBenchmarkIsolation(content, relPath) {
  const normRelPath = relPath.replace(/\\/g, '/');
  const outViolations = [];
  if (typeof content !== 'string') {
    return { ok: true, violations: outViolations };
  }
  if (
    /^benchmarks\/(?!results\/)/.test(normRelPath) &&
    /(?:(?:\.\.\/|\.\/|\/)packages\/[^/\s'"`]+\/node_modules\/|packages\/(?:core|adapter-[^/\s'"`]+)\/node_modules\/)/.test(
      content
    )
  ) {
    outViolations.push(
      `[WORKSPACE-ISOLATION] ${normRelPath} must not reach into packages/*/node_modules/ (declare shared benchmark devDependencies at workspace root)`
    );
  }
  return { ok: outViolations.length === 0, violations: outViolations };
}

const FORBIDDEN_BADGE_CDN_REGEX =
  /https?:\/\/(?:(?:img\.)?shields\.io|badgen\.net|codecov\.io|unpkg\.com|cdn\.jsdelivr\.net|fonts\.googleapis\.com)\/[^\s)"'<>`]*/gi;

function stripHtmlTagsLinear(input) {
  const lastGt = input.lastIndexOf('>');
  let out = '';
  let inTag = false;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (ch === '<') {
      if (i < lastGt) {
        inTag = true;
        continue;
      }
    }
    if (inTag) {
      if (ch === '>') inTag = false;
      continue;
    }
    out += ch;
  }
  return out;
}

function githubHeadingSlug(rawHeading) {
  let t = rawHeading.replace(/\s+#+\s*$/, '');
  t = t.replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1');
  t = t.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1');
  t = stripHtmlTagsLinear(t.replace(/`/g, '')).trim().toLowerCase();
  let out = '';
  for (const ch of t) {
    if (/[\p{L}\p{M}\p{N}_-]/u.test(ch)) {
      out += ch;
    } else if (ch === ' ') {
      out += '-';
    }
  }
  return out;
}

function stripMarkdownCode(raw) {
  const outLines = [];
  let activeFenceChar = '';
  let activeFenceLen = 0;
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    const fenceMatch = trimmed.match(/^(`{3,}|~{3,})(.*)$/);
    if (fenceMatch) {
      const ch = fenceMatch[1][0];
      const len = fenceMatch[1].length;
      const rest = fenceMatch[2];
      if (!activeFenceChar) {
        activeFenceChar = ch;
        activeFenceLen = len;
        continue;
      }
      if (ch === activeFenceChar && len >= activeFenceLen && !rest.trim()) {
        activeFenceChar = '';
        activeFenceLen = 0;
        continue;
      }
    }
    if (!activeFenceChar) {
      outLines.push(line);
    }
  }
  return outLines.join('\n').replace(/`[^`\n]+`/g, '');
}

function extractMarkdownHeadingSlugs(mdText) {
  const slugs = new Set();
  const counts = new Map();
  let activeFenceChar = '';
  let activeFenceLen = 0;
  for (const line of mdText.split(/\r?\n/)) {
    const trimmed = line.trim();
    const fenceMatch = trimmed.match(/^(`{3,}|~{3,})(.*)$/);
    if (fenceMatch) {
      const ch = fenceMatch[1][0];
      const len = fenceMatch[1].length;
      const rest = fenceMatch[2];
      if (!activeFenceChar) {
        activeFenceChar = ch;
        activeFenceLen = len;
        continue;
      }
      if (ch === activeFenceChar && len >= activeFenceLen && !rest.trim()) {
        activeFenceChar = '';
        activeFenceLen = 0;
        continue;
      }
    }
    if (activeFenceChar) continue;
    const m = line.match(/^#{1,6}\s+(.+?)\s*$/);
    if (m) {
      const base = githubHeadingSlug(m[1]);
      if (base) {
        const prev = counts.get(base);
        if (prev === undefined) {
          counts.set(base, 0);
          slugs.add(base);
        } else {
          const nextCount = prev + 1;
          counts.set(base, nextCount);
          slugs.add(`${base}-${nextCount}`);
        }
      }
    }
    for (const hm of line.matchAll(/\b(?:id|name)=["']([^"']+)["']/g)) {
      slugs.add(hm[1]);
    }
  }
  return slugs;
}

function collectMarkdownFiles(rootDir) {
  const files = [];
  function walkMd(dir) {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (IGNORED_DIRS.has(entry.name)) continue;
      const fullPath = path.join(dir, entry.name);
      const relPath = path.relative(rootDir, fullPath).replace(/\\/g, '/');
      if (entry.isDirectory()) {
        if (relPath === 'benchmarks/results/g9-goal3-paired-benchmarks') continue;
        walkMd(fullPath);
        continue;
      }
      if (entry.name.endsWith('.md')) {
        if (relPath.startsWith('benchmarks/results/g9-goal3-paired-benchmarks/')) continue;
        files.push({ fullPath, relPath });
      }
    }
  }
  walkMd(rootDir);
  return files;
}

function auditMarkdownLinksAndAssets(rootDir = ROOT) {
  const resolvedRoot = path.resolve(rootDir);
  const violations = [];
  const mdFiles = collectMarkdownFiles(resolvedRoot);
  const headingCache = new Map();
  const getSlugs = (absMdPath) => {
    let s = headingCache.get(absMdPath);
    if (!s) {
      s = extractMarkdownHeadingSlugs(fs.readFileSync(absMdPath, 'utf8'));
      headingCache.set(absMdPath, s);
    }
    return s;
  };

  for (const file of mdFiles) {
    const raw = fs.readFileSync(file.fullPath, 'utf8');
    const seenCdn = new Set();
    for (const m of raw.matchAll(FORBIDDEN_BADGE_CDN_REGEX)) {
      if (!seenCdn.has(m[0])) {
        seenCdn.add(m[0]);
        violations.push(
          `[ZERO-WAN-BADGE] Forbidden external badge CDN URL "${m[0]}" in ${file.relPath} (use local brand/assets/*.svg)`
        );
      }
    }

    const stripped = stripMarkdownCode(raw);
    if (/<kbd\b/i.test(stripped)) {
      violations.push(`[DOC-NO-KBD] Forbidden <kbd> keyboard shortcut badge in ${file.relPath}`);
    }
    const checkTarget = (rawTarget, kind) => {
      let tgt = rawTarget.trim().replace(/\s+(?:"[^"]*"|'[^']*')\s*$/, '').trim();
      if (tgt.startsWith('<') && tgt.endsWith('>')) tgt = tgt.slice(1, -1).trim();
      if (!tgt || /^(?:https?:|mailto:|tel:|data:)/i.test(tgt)) return;
      const hashIdx = tgt.indexOf('#');
      const rawFilePart = hashIdx >= 0 ? tgt.slice(0, hashIdx) : tgt;
      const filePart = rawFilePart.split('?')[0];
      const frag = hashIdx >= 0 ? tgt.slice(hashIdx + 1) : '';
      const resolvedTarget = filePart
        ? path.resolve(path.dirname(file.fullPath), filePart)
        : file.fullPath;
      if (!fs.existsSync(resolvedTarget)) {
        violations.push(`[DOC-LINK-404] Broken ${kind} "${tgt}" in ${file.relPath}`);
        return;
      }
      if (frag && resolvedTarget.endsWith('.md') && fs.statSync(resolvedTarget).isFile()) {
        const slugs = getSlugs(resolvedTarget);
        let decodedFrag = frag;
        try {
          decodedFrag = decodeURIComponent(frag);
        } catch {
          decodedFrag = frag;
        }
        if (!slugs.has(frag) && !slugs.has(decodedFrag)) {
          violations.push(`[DOC-ANCHOR-404] Broken #${frag} anchor "${tgt}" in ${file.relPath}`);
        }
      }
    };

    for (const m of stripped.matchAll(/!\[[^\]]*\]\(([^)\n]+)\)/g)) {
      checkTarget(m[1], 'markdown image');
    }
    for (const m of stripped.matchAll(/(?<!!)(?<!\\)\[(?:[^\[\]]|!\[[^\]]*\]\([^)\n]*\))*\]\(([^)\n]+)\)/g)) {
      checkTarget(m[1], 'markdown link');
    }
    for (const m of stripped.matchAll(/\b(?:href|src)=["']([^"']+)["']/g)) {
      checkTarget(m[1], 'HTML link/asset');
    }
    for (const m of stripped.matchAll(/\bsrcset=["']([^"']+)["']/g)) {
      for (const candidate of m[1].split(',')) {
        const assetUrl = candidate.trim().split(/\s+/)[0];
        if (assetUrl) checkTarget(assetUrl, 'HTML srcset');
      }
    }
  }

  const brandAssetsDir = path.join(rootDir, 'brand', 'assets');
  if (fs.existsSync(brandAssetsDir) && fs.statSync(brandAssetsDir).isDirectory()) {
    const allowedSvgNs = new Set(['http://www.w3.org/2000/svg', 'http://www.w3.org/1999/xlink']);
    for (const entry of fs.readdirSync(brandAssetsDir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.svg')) continue;
      const svgRel = path.posix.join('brand/assets', entry.name);
      const svgRaw = fs.readFileSync(path.join(brandAssetsDir, entry.name), 'utf8');
      if (/<kbd\b/i.test(svgRaw)) {
        violations.push(`[DOC-NO-KBD] Forbidden <kbd> keyboard shortcut badge in ${svgRel}`);
      }
      for (const m of svgRaw.matchAll(/https?:\/\/[^\s"'<>)]+/gi)) {
        const url = m[0];
        if (!allowedSvgNs.has(url)) {
          violations.push(`[ZERO-WAN-BADGE] Forbidden external URL "${url}" in ${svgRel}`);
        }
      }
    }
  }

  return { ok: violations.length === 0, violations };
}

function runCliVerification(rootDir = ROOT) {
  const violations = [];

  // 1. Check required canonical root files exist and forbid internal SOT/ directory
  for (const rel of REQUIRED_ROOT_FILES) {
    const full = path.join(rootDir, rel);
    if (!fs.existsSync(full)) {
      violations.push(`[ROOT-MISSING] Required canonical file is missing: ${rel}`);
    }
  }
  if (fs.existsSync(path.join(rootDir, 'SOT'))) {
    violations.push('[INTERNAL-LEAK] Internal SOT/ directory must not exist in the public open-source repository');
  }

  // 2. Check pnpm-workspace.yaml enforces isolated linker and blocks exotic subdeps
  const workspaceYamlPath = path.join(rootDir, 'pnpm-workspace.yaml');
  if (fs.existsSync(workspaceYamlPath)) {
    const yaml = fs.readFileSync(workspaceYamlPath, 'utf8');
    if (!yaml.includes('nodeLinker: isolated')) {
      violations.push('[SUPPLY-CHAIN] pnpm-workspace.yaml must enforce "nodeLinker: isolated"');
    }
    if (!yaml.includes('blockExoticSubdeps: true')) {
      violations.push('[SUPPLY-CHAIN] pnpm-workspace.yaml must enforce "blockExoticSubdeps: true"');
    }
  }

  // 2b. Scan pnpm-lock.yaml directly (works even when node_modules/ is absent)
  const lockfilePath = path.join(rootDir, 'pnpm-lock.yaml');
  if (fs.existsSync(lockfilePath)) {
    const lockYaml = fs.readFileSync(lockfilePath, 'utf8');
    const lockAudit = auditPnpmLockfile(lockYaml, { rootDir, relPath: 'pnpm-lock.yaml' });
    violations.push(...lockAudit.violations);
  }

  // 3. Walk workspace files to check package.json dependencies, Take-1 anti-patterns, Brand Law & publish hygiene
  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (IGNORED_DIRS.has(entry.name)) continue;
      const fullPath = path.join(dir, entry.name);
      const relPath = path.relative(rootDir, fullPath);
      const normRelPath = relPath.replace(/\\/g, '/');

      if (entry.isDirectory()) {
        walk(fullPath);
        continue;
      }

      // Ban Take-1 anti-pattern files
      if (entry.name.endsWith('.form.json') || entry.name.endsWith('.atom.ts')) {
        violations.push(`[ANTI-PATTERN] Forbidden Take-1 artifact detected: ${normRelPath}`);
      }

      // Check package.json dependencies against PRC denylist, workspace license & pack hygiene
      if (entry.name === 'package.json') {
        const pkg = JSON.parse(fs.readFileSync(fullPath, 'utf8'));
        const pkgAudit = auditPackageJsonObject(pkg, {
          relPath: normRelPath,
          pkgDir: path.dirname(fullPath),
        });
        violations.push(...pkgAudit.violations);
      }

      // Scan non-binary workspace files for Arabic phonetic brand spellings, repo-wide leaks/PRC domains, UI shortcut guards, and benchmark isolation
      const rawBuf = fs.readFileSync(fullPath);
      const isBinary = rawBuf.subarray(0, 8192).includes(0);
      if (!isBinary) {
        const content = rawBuf.toString('utf8');
        if (
          normRelPath !== 'scripts/verify-gates.mjs' &&
          !(normRelPath.startsWith('benchmarks/results/') && isContentScanAllowlisted(normRelPath))
        ) {
          violations.push(...auditArabicBrandSpellings(content, normRelPath).violations);
        }
        if (!isContentScanAllowlisted(normRelPath)) {
          const pubAudit = auditPublishableContent(content, normRelPath);
          violations.push(...pubAudit.violations);
        }
        if (/^packages\/adapter-ui\/src\/.+\.(ts|tsx)$/.test(normRelPath)) {
          violations.push(...auditUiRuleD(content, normRelPath).violations);
        }
        if (/^benchmarks\/(?!results\/).*\.(ts|tsx|js|mjs|cjs|json)$/.test(normRelPath)) {
          const benchAudit = auditBenchmarkIsolation(content, normRelPath);
          violations.push(...benchAudit.violations);
        }
      }
    }
  }

  walk(rootDir);

  // 4. If node_modules exists, inspect installed third-party package.json licenses
  const nodeModulesDir = path.join(rootDir, 'node_modules');
  if (fs.existsSync(nodeModulesDir)) {
    const pnpmDir = path.join(nodeModulesDir, '.pnpm');
    if (fs.existsSync(pnpmDir)) {
      for (const pkgFolder of fs.readdirSync(pnpmDir)) {
        const nmSub = path.join(pnpmDir, pkgFolder, 'node_modules');
        if (!fs.existsSync(nmSub)) continue;
        for (const entry of fs.readdirSync(nmSub)) {
          const checkTargets = entry.startsWith('@')
            ? fs.readdirSync(path.join(nmSub, entry)).map((sub) => path.join(nmSub, entry, sub))
            : [path.join(nmSub, entry)];
          for (const target of checkTargets) {
            const pkgJsonPath = path.join(target, 'package.json');
            if (!fs.existsSync(pkgJsonPath)) continue;
            const pkg = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8'));
            if (typeof pkg.name === 'string' && (pkg.name.startsWith('@j-tech-sa/') || pkg.name.startsWith('@j-tech/'))) continue;
            const lic = typeof pkg.license === 'string' ? pkg.license : pkg.license?.type;
            if (!lic || !lic.trim()) {
              violations.push(
                `[GATE-J-INSTALLED] Installed package "${pkg.name}@${pkg.version}" is missing a valid "license" field (fail-closed Gate J enforcement)`
              );
            } else {
              const evalRes = evaluateLicenseExpression(lic);
              if (!evalRes.ok) {
                violations.push(
                  `[GATE-J-INSTALLED] Installed package "${pkg.name}@${pkg.version}" has non-Gate-J license "${lic}" (${evalRes.error || 'unapproved or copyleft'})`
                );
              }
            }
          }
        }
      }
    }
  }

  // 5. Enforce 5-package ceiling (GATE-6.12)
  const packagesDir = path.join(rootDir, 'packages');
  if (fs.existsSync(packagesDir)) {
    const pkgDirs = fs
      .readdirSync(packagesDir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
      .sort();
    const expectedPkgs = ['adapter-http', 'adapter-j-agent', 'adapter-mcp', 'adapter-ui', 'core'];
    if (JSON.stringify(pkgDirs) !== JSON.stringify(expectedPkgs)) {
      violations.push(
        `[GATE-6.12] Expected strictly 5 packages (${expectedPkgs.join(', ')}), found: ${pkgDirs.join(', ')}`
      );
    }
  }

  // 6. Enforce relative markdown links, heading anchors, asset paths, <kbd>, and Zero-WAN SVG badges
  violations.push(...auditMarkdownLinksAndAssets(rootDir).violations);

  // 7. Enforce positive 8-mark Latin presence across canonical governance docs & NOTICE files
  for (const rel of REQUIRED_BRAND_MARK_DOCS) {
    const full = path.join(rootDir, rel);
    if (!fs.existsSync(full)) continue;
    const text = fs.readFileSync(full, 'utf8');
    const missing = CANONICAL_BRAND_MARKS.filter((mark) => !text.includes(mark));
    if (missing.length > 0) {
      violations.push(
        `[BRAND-MARKS-MISSING] ${rel} is missing canonical Latin brand mark(s): ${missing.join(', ')}`
      );
    }
  }

  if (violations.length > 0) {
    console.error('❌ J-TaaC Repository Gate Verification FAILED:');
    for (const v of violations) {
      console.error(`  - ${v}`);
    }
    process.exit(1);
  }

  console.log(
    '✅ J-TaaC Gates PASSED (0 Internal SOT/ · Permissive Licenses · Lockfile & Tarball Hygiene · Non-PRC · 8-Mark Brand Naming · Docs & Assets · Anti-Stub Hygiene)'
  );
}

const isMain =
  process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  runCliVerification();
}

export {
  evaluateLicenseExpression,
  isCopyleftLicense,
  ALLOWED_THIRD_PARTY_LICENSES,
  FORBIDDEN_ARABIC_BRAND_SPELLINGS,
  FORBIDDEN_PRC_REGISTRY_PATTERNS,
  isContentScanAllowlisted,
  auditArabicBrandSpellings,
  auditPnpmLockfile,
  auditPackageJsonObject,
  auditPublishableContent,
  auditUiRuleD,
  auditBenchmarkIsolation,
  auditMarkdownLinksAndAssets,
  runCliVerification,
};
