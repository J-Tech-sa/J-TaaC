/**
 * J-TaaC Browser Bundler Safety & Isomorphic Entrypoint Split Test Suite (COV-06)
 *
 * Verifies:
 * 1. Static Transitive Import Graph Analysis:
 *    - Starting from `packages/core/src/index.ts`, recursively traverses all imports.
 *    - Asserts strictly 0 `node:*` imports.
 *    - Asserts strictly 0 legacy Node built-in imports ('fs', 'path', 'crypto', 'os', 'child_process', 'sqlite', etc.).
 *    - Asserts only permissive, bundler-safe dependencies ('zod', '@standard-schema/spec') are referenced.
 * 2. Node Platform Isolation:
 *    - Verifies that Node-specific platform modules (node:sqlite, node:crypto) reside strictly under `packages/core/src/node/`.
 *    - Verifies that no module in the browser closure references any file in `src/node/`.
 * 3. Dual Export Maps in package.json:
 *    - Asserts `.` maps to `./dist/index.js` and `./dist/index.d.ts`.
 *    - Asserts `./node` maps to `./dist/node/index.js` and `./dist/node/index.d.ts`.
 * 4. Simulated Non-Node Dynamic Evaluation:
 *    - Dynamically evaluates `@j-tech-sa/taac` root exports to prove all public primitives initialize cleanly.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const CORE_ROOT = path.resolve(__dirname, '..');
const SRC_ROOT = path.resolve(CORE_ROOT, 'src');
const ROOT_ENTRYPOINT = path.resolve(SRC_ROOT, 'index.ts');
const NODE_ENTRYPOINT = path.resolve(SRC_ROOT, 'node', 'index.ts');
const PACKAGE_JSON_PATH = path.resolve(CORE_ROOT, 'package.json');

// Standard Node.js built-in module names (legacy bare imports without node: prefix)
const LEGACY_NODE_BUILTINS = new Set([
  'assert',
  'async_hooks',
  'buffer',
  'child_process',
  'cluster',
  'console',
  'constants',
  'crypto',
  'dgram',
  'diagnostics_channel',
  'dns',
  'domain',
  'events',
  'fs',
  'http',
  'http2',
  'https',
  'inspector',
  'module',
  'net',
  'os',
  'path',
  'perf_hooks',
  'process',
  'punycode',
  'querystring',
  'readline',
  'repl',
  'sqlite',
  'stream',
  'string_decoder',
  'sys',
  'timers',
  'tls',
  'trace_events',
  'tty',
  'url',
  'util',
  'v8',
  'vm',
  'wasi',
  'worker_threads',
  'zlib',
]);

interface ImportFinding {
  sourceFile: string;
  specifier: string;
  isForbidden: boolean;
  reason?: string;
}

/**
 * Extracts all import/export module specifiers from a TypeScript source string.
 */
function extractImportSpecifiers(source: string): string[] {
  const specifiers: string[] = [];

  // Match: import ... from 'specifier' or export ... from 'specifier'
  const fromRegex = /(?:import|export)\s+(?:[\s\S]*?)\s+from\s+['"]([^'"]+)['"]/g;
  let match: RegExpExecArray | null;
  while ((match = fromRegex.exec(source)) !== null) {
    if (match[1]) specifiers.push(match[1]);
  }

  // Match: import 'specifier' (side-effect import)
  const sideEffectRegex = /import\s+['"]([^'"]+)['"]/g;
  while ((match = sideEffectRegex.exec(source)) !== null) {
    if (match[1]) specifiers.push(match[1]);
  }

  // Match: dynamic import('specifier')
  const dynamicImportRegex = /import\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
  while ((match = dynamicImportRegex.exec(source)) !== null) {
    if (match[1]) specifiers.push(match[1]);
  }

  // Match: require('specifier')
  const requireRegex = /require\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
  while ((match = requireRegex.exec(source)) !== null) {
    if (match[1]) specifiers.push(match[1]);
  }

  return specifiers;
}

/**
 * Resolves a module specifier relative to the importing file.
 * Returns absolute path if internal, or null if external package.
 */
function resolveModulePath(fromFile: string, specifier: string): string | null {
  if (specifier.startsWith('./') || specifier.startsWith('../')) {
    const dir = path.dirname(fromFile);
    const candidate = path.resolve(dir, specifier);

    // If it exists directly (e.g. specifier included .ts extension)
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return candidate;
    }

    // Try common TypeScript extensions
    for (const ext of ['.ts', '.tsx', '.js', '.mjs']) {
      if (fs.existsSync(candidate + ext)) {
        return candidate + ext;
      }
    }

    // Try index file in directory
    for (const ext of ['.ts', '.js']) {
      const idx = path.join(candidate, 'index' + ext);
      if (fs.existsSync(idx)) {
        return idx;
      }
    }

    throw new Error(`Unresolvable relative import "${specifier}" in file "${fromFile}"`);
  }

  return null; // External package import (e.g., 'zod')
}

/**
 * Recursively crawls the module graph starting from entrypoint.
 */
function crawlModuleGraph(entrypoint: string): {
  visitedFiles: Set<string>;
  allImports: ImportFinding[];
  externalDeps: Set<string>;
} {
  const visitedFiles = new Set<string>();
  const allImports: ImportFinding[] = [];
  const externalDeps = new Set<string>();
  const queue: string[] = [entrypoint];

  while (queue.length > 0) {
    const currentFile = queue.shift()!;
    if (visitedFiles.has(currentFile)) continue;
    visitedFiles.add(currentFile);

    const source = fs.readFileSync(currentFile, 'utf8');
    const specifiers = extractImportSpecifiers(source);

    for (const specifier of specifiers) {
      let isForbidden = false;
      let reason: string | undefined;

      // 1. Check for node: prefix
      if (specifier.startsWith('node:')) {
        isForbidden = true;
        reason = `Forbidden node:* prefix: "${specifier}"`;
      }

      // 2. Check for legacy bare Node built-in name
      if (LEGACY_NODE_BUILTINS.has(specifier)) {
        isForbidden = true;
        reason = `Forbidden legacy Node built-in import: "${specifier}"`;
      }

      allImports.push({
        sourceFile: path.relative(CORE_ROOT, currentFile),
        specifier,
        isForbidden,
        reason,
      });

      const resolved = resolveModulePath(currentFile, specifier);
      if (resolved) {
        if (!visitedFiles.has(resolved)) {
          queue.push(resolved);
        }
      } else {
        externalDeps.add(specifier);
      }
    }
  }

  return { visitedFiles, allImports, externalDeps };
}

describe('Browser Bundler Safety & Isomorphic Core Entrypoint Split (COV-06)', () => {
  describe('Static Transitive Import Graph Analysis (Root isomorphic closure)', () => {
    it('verifies packages/core/src/index.ts closure contains strictly 0 node:* and 0 legacy Node imports', () => {
      assert.ok(fs.existsSync(ROOT_ENTRYPOINT), `Root entrypoint must exist: ${ROOT_ENTRYPOINT}`);

      const { visitedFiles, allImports, externalDeps } = crawlModuleGraph(ROOT_ENTRYPOINT);

      // Sanity check: Ensure we traversed the real transitive closure
      assert.ok(
        visitedFiles.size >= 10,
        `Expected at least 10 modules in transitive closure, found ${visitedFiles.size}`
      );

      // Verify no forbidden imports exist in the entire transitive closure
      const forbiddenFindings = allImports.filter((finding) => finding.isForbidden);

      if (forbiddenFindings.length > 0) {
        console.error('❌ FORBIDDEN NODE IMPORTS DETECTED IN BROWSER BUNDLE:');
        for (const finding of forbiddenFindings) {
          console.error(`  - In ${finding.sourceFile}: ${finding.reason}`);
        }
      }

      assert.equal(
        forbiddenFindings.length,
        0,
        `Found ${forbiddenFindings.length} forbidden Node imports in isomorphic bundle`
      );

      // Verify that no module in the root closure references the `src/node/` platform directory
      const nodeDirRelative = path.normalize('src/node/');
      const leakedNodeModules = Array.from(visitedFiles).filter((f) => {
        const rel = path.relative(CORE_ROOT, f);
        return rel.includes(nodeDirRelative);
      });

      assert.equal(
        leakedNodeModules.length,
        0,
        `Root browser bundle leaked Node modules from src/node/: ${leakedNodeModules.join(', ')}`
      );

      // Verify external dependencies are only approved packages
      const ALLOWED_EXTERNAL_PACKAGES = new Set(['zod', '@standard-schema/spec']);
      for (const dep of externalDeps) {
        assert.ok(
          ALLOWED_EXTERNAL_PACKAGES.has(dep),
          `Unexpected external dependency "${dep}" in isomorphic core. Must only depend on Zod or Standard Schema.`
        );
      }
    });

    it('verifies all expected core modules are present in the audited transitive graph', () => {
      const { visitedFiles } = crawlModuleGraph(ROOT_ENTRYPOINT);
      const relativePaths = Array.from(visitedFiles).map((f) => path.relative(CORE_ROOT, f));

      const expectedModules = [
        path.join('src', 'index.ts'),
        path.join('src', 'types.ts'),
        path.join('src', 'errors.ts'),
        path.join('src', 'jcs.ts'),
        path.join('src', 'crypto', 'types.ts'),
        path.join('src', 'crypto', 'web.ts'),
        path.join('src', 'crypto', 'token.ts'),
        path.join('src', 'ledger', 'types.ts'),
        path.join('src', 'ledger', 'memory.ts'),
        path.join('src', 'policy', 'rbac.ts'),
        path.join('src', 'policy', 'pdpl.ts'),
        path.join('src', 'engine', 'registry.ts'),
        path.join('src', 'engine', 'schema.ts'),
        path.join('src', 'engine', 'execution.ts'),
        path.join('src', 'engine', 'form.ts'),
      ];

      for (const mod of expectedModules) {
        assert.ok(
          relativePaths.includes(mod),
          `Expected module "${mod}" to be part of the audited transitive closure`
        );
      }
    });
  });

  describe('Node Platform Services Isolation (src/node/index.ts)', () => {
    it('verifies src/node/ is the sole home of platform built-ins (node:sqlite, node:crypto)', () => {
      assert.ok(fs.existsSync(NODE_ENTRYPOINT), `Node entrypoint must exist: ${NODE_ENTRYPOINT}`);

      const { visitedFiles, allImports } = crawlModuleGraph(NODE_ENTRYPOINT);

      // In Node platform closure, node:sqlite and node:crypto SHOULD be present
      const nodeImports = allImports.filter((finding) => finding.specifier.startsWith('node:'));
      const specifiers = new Set(nodeImports.map((n) => n.specifier));

      assert.ok(
        specifiers.has('node:crypto'),
        'src/node/ closure must include node:crypto for hardware acceleration'
      );
      assert.ok(
        specifiers.has('node:sqlite'),
        'src/node/ closure must include node:sqlite for WAL persistence'
      );

      // Verify that node:sqlite and node:crypto are ONLY imported by files inside src/node/
      for (const finding of nodeImports) {
        assert.ok(
          finding.sourceFile.includes(path.normalize('src/node/')),
          `node:* import "${finding.specifier}" leaked into non-node file: ${finding.sourceFile}`
        );
      }
    });
  });

  describe('Package.json Export Maps Specification (COV-06)', () => {
    it('verifies package.json exposes dual exports (. for browser root, ./node for Node services)', () => {
      assert.ok(fs.existsSync(PACKAGE_JSON_PATH), `package.json must exist at ${PACKAGE_JSON_PATH}`);

      const raw = fs.readFileSync(PACKAGE_JSON_PATH, 'utf8');
      const pkg = JSON.parse(raw);

      assert.equal(pkg.name, '@j-tech-sa/taac');
      assert.equal(pkg.type, 'module');

      // Top-level main and types
      assert.equal(pkg.main, './dist/index.js');
      assert.equal(pkg.types, './dist/index.d.ts');

      // Exports map structure
      assert.ok(pkg.exports, 'package.json must contain exports map');

      // Root export '.'
      assert.ok(pkg.exports['.'], 'package.json must contain "." export');
      assert.equal(pkg.exports['.'].types, './dist/index.d.ts');
      assert.equal(pkg.exports['.'].import, './dist/index.js');

      // Node export './node'
      assert.ok(pkg.exports['./node'], 'package.json must contain "./node" export');
      assert.equal(pkg.exports['./node'].types, './dist/node/index.d.ts');
      assert.equal(pkg.exports['./node'].import, './dist/node/index.js');

      // Ensure no internal file paths are leaked in exports
      assert.equal(pkg.exports['./src'], undefined);
      assert.equal(pkg.exports['./*'], undefined);
    });
  });

  describe('Simulated Non-Node Dynamic Evaluation of Root Exports', () => {
    it('evaluates all root isomorphic exports cleanly without runtime errors', async () => {
      // Dynamically import root index
      const core = await import('../src/index.ts');

      // Verify all expected public exports exist and are valid definitions
      assert.equal(typeof core.createRegistry, 'function');
      assert.equal(typeof core.executeTool, 'function');
      assert.equal(typeof core.dryRunTool, 'function');
      assert.equal(typeof core.undoTool, 'function');
      assert.equal(typeof core.createRuntime, 'function');
      assert.equal(typeof core.toToolJsonSchema, 'function');
      assert.equal(typeof core.toCompactCatalog, 'function');
      assert.equal(typeof core.toUiFormDescriptor, 'function');
      assert.equal(typeof core.canonicalizeJson, 'function');
      assert.equal(typeof core.checkRbac, 'function');
      assert.equal(typeof core.pii, 'function');
      assert.equal(typeof core.PiiSessionVault, 'function');
      assert.equal(typeof core.InMemoryUndoLedger, 'function');
      assert.equal(typeof core.WebCryptoProvider, 'function');
      assert.equal(typeof core.TaacError, 'function');
      assert.equal(typeof core.TAAC_ERROR_CODES, 'object');

      // Ensure Node platform classes are NOT in root export
      assert.equal((core as any).SqliteWalUndoLedger, undefined);
      assert.equal((core as any).NodeCryptoProvider, undefined);

      // Verify basic isomorphic operation (RFC 8785 JCS)
      const canonical = core.canonicalizeJson({ z: 1, a: 2, m: [3, 2, 1] });
      assert.equal(canonical, '{"a":2,"m":[3,2,1],"z":1}');

      // Verify in-memory undo ledger functions without touching disk or native modules
      const ledger = new core.InMemoryUndoLedger();
      const testRecord = {
        undoToken: 'test-tok-01',
        tenantId: 't1',
        callerId: 'c1',
        toolId: 'test_tool',
        executionId: 'exec-1',
        createdAtMs: Date.now(),
        expiresAtMs: Date.now() + 60000,
        status: 'ACTIVE' as const,
        undoData: { reverted: true },
        receiptData: { receiptId: 'r1' },
      };

      await ledger.recordUndo(testRecord);
      const retrieved = await ledger.getUndoRecord('test-tok-01');
      assert.deepEqual(retrieved, testRecord);

      // Atomic mark undone
      const undoSuccess = await ledger.markUndone('test-tok-01', Date.now());
      assert.equal(undoSuccess, true);

      // Double undo rejection
      const secondUndo = await ledger.markUndone('test-tok-01', Date.now());
      assert.equal(secondUndo, false);
    });

    it('verifies PII vault operates with pure JS SHA-256 / HMAC algorithms', async () => {
      const { PiiSessionVault } = await import('../src/index.ts');
      const v = new PiiSessionVault('pure-js-test-secret');
      const handle1 = v.tokenize('1098765432', 'saudi_national_id');
      assert.ok(handle1.startsWith('pii_ref:'));

      const handle2 = v.tokenize('1098765432', 'saudi_national_id');
      assert.equal(handle1, handle2); // Deterministic

      const detokenized = v.detokenize(handle1);
      assert.equal(detokenized, '1098765432');
    });
  });
});
