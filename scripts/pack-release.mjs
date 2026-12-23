#!/usr/bin/env node
/**
 * J-TaaC Cross-Repo Tarball Pack & Integrity Verifier
 *
 * Produces deterministic, hygiene-audited local tarballs in `.tarballs/` for
 * external workspace consumption by `J-Agent` (`../J-Agent`) and downstream
 * enterprise applications (`Apache-2.0` release tarballs).
 *
 * Usage:
 *   node scripts/pack-release.mjs [--skip-build]
 */

import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  findUnrewrittenDtsSpecifiers,
  rewriteDtsExtensions,
} from './rewrite-dts-extensions.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TARBALLS_DIR = path.join(ROOT, '.tarballs');
const skipBuild = process.argv.slice(2).includes('--skip-build');
const FORBIDDEN_WORKSPACE_PATH_RE = new RegExp('/work' + 'space/|/ho' + 'me/', 'i');

const PACKAGES = [
  {
    dir: 'packages/core',
    name: '@j-tech-sa/taac',
    stableFilename: 'j-tech-sa-taac.tgz',
    requiredEntries: [
      'package/dist/index.js',
      'package/dist/index.d.ts',
      'package/dist/node/index.js',
      'package/dist/node/index.d.ts',
    ],
  },
  {
    dir: 'packages/adapter-http',
    name: '@j-tech-sa/taac-http',
    stableFilename: 'j-tech-sa-taac-http.tgz',
    requiredEntries: [
      'package/dist/index.js',
      'package/dist/index.d.ts',
      'package/dist/client.js',
      'package/dist/client.d.ts',
    ],
  },
  {
    dir: 'packages/adapter-mcp',
    name: '@j-tech-sa/taac-mcp',
    stableFilename: 'j-tech-sa-taac-mcp.tgz',
    requiredEntries: ['package/dist/index.js', 'package/dist/index.d.ts'],
  },
  {
    dir: 'packages/adapter-ui',
    name: '@j-tech-sa/taac-ui',
    stableFilename: 'j-tech-sa-taac-ui.tgz',
    requiredEntries: [
      'package/dist/index.js',
      'package/dist/index.d.ts',
      'package/dist/headless/index.js',
      'package/dist/headless/index.d.ts',
      'package/dist/solid/index.js',
      'package/dist/solid/index.d.ts',
      'package/dist/react/index.js',
      'package/dist/react/index.d.ts',
    ],
  },
  {
    dir: 'packages/adapter-j-agent',
    name: '@j-tech-sa/taac-j-agent',
    stableFilename: 'j-tech-sa-taac-j-agent.tgz',
    requiredEntries: ['package/dist/index.js', 'package/dist/index.d.ts'],
  },
];

function fail(message) {
  console.error(`❌ [pack-release] ${message}`);
  process.exit(1);
}

// 1. Run pnpm build unless --skip-build is passed, and always rewrite .d.ts relative extensions
if (!skipBuild) {
  console.log('🔨 [pack-release] Building all J-TaaC workspaces (`pnpm build`)...');
  execFileSync('pnpm', ['build'], { cwd: ROOT, stdio: 'inherit' });
}
const rewriteSummary = rewriteDtsExtensions();
console.log(
  `🔧 [pack-release] Verified declaration extensions (${rewriteSummary.filesScanned} .d.ts files, ${rewriteSummary.specifiersRewritten} rewritten).`
);

// 2. Clean and recreate .tarballs/
fs.rmSync(TARBALLS_DIR, { recursive: true, force: true });
fs.mkdirSync(TARBALLS_DIR, { recursive: true });

const manifestPackages = [];
const violations = [];

// 3 & 4 & 5. Pack each package, copy to stable alias, and programmatically audit every tarball
for (const spec of PACKAGES) {
  const pkgDir = path.join(ROOT, spec.dir);
  const srcPkgJsonPath = path.join(pkgDir, 'package.json');
  if (!fs.existsSync(srcPkgJsonPath)) {
    fail(`Missing package.json at ${spec.dir}/package.json`);
  }
  const srcPkg = JSON.parse(fs.readFileSync(srcPkgJsonPath, 'utf8'));
  const expectedVersionedFilename = `${spec.name.replace(/^@/, '').replace(/\//g, '-')}-${srcPkg.version}.tgz`;
  const versionedTgzPath = path.join(TARBALLS_DIR, expectedVersionedFilename);
  const stableTgzPath = path.join(TARBALLS_DIR, spec.stableFilename);

  execFileSync('pnpm', ['pack', '--pack-destination', '../../.tarballs'], {
    cwd: pkgDir,
    stdio: 'pipe',
  });

  if (!fs.existsSync(versionedTgzPath)) {
    fail(`Expected packed tarball not found: .tarballs/${expectedVersionedFilename}`);
  }

  // Copy versioned tarball to stable versionless alias
  fs.copyFileSync(versionedTgzPath, stableTgzPath);

  // Inspect tarball file list via `tar -tzf`
  const rawEntryList = execFileSync('tar', ['-tzf', stableTgzPath], { encoding: 'utf8' });
  const entries = rawEntryList
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  const entrySet = new Set(entries);

  // Fail closed if any internal source, test, or private blueprint directory leaked into the tarball,
  // or if declaration files still contain unrewritten .ts/.tsx/.mts/.cts specifiers or machine paths
  for (const entry of entries) {
    if (/^package\/(src|test|SOT)(\/|$)/.test(entry) || /\/(src|test|SOT)\//.test(entry)) {
      violations.push(`[LEAKED-SOURCE] ${spec.stableFilename} leaked source/test/SOT entry: "${entry}"`);
    }
    if (entry.endsWith('.map')) {
      violations.push(`[SOURCEMAP-LEAK] ${spec.stableFilename} shipped sourcemap entry: "${entry}"`);
    }
    if (!entry.endsWith('/') && (/^package\/dist\/.*\.d\.(?:ts|mts|cts)$/.test(entry))) {
      const dtsContent = execFileSync('tar', ['-xzOf', stableTgzPath, entry], { encoding: 'utf8' });
      const unrewritten = findUnrewrittenDtsSpecifiers(dtsContent);
      if (unrewritten.length > 0) {
        violations.push(
          `[DTS-UNREWRITTEN-EXT] ${spec.stableFilename} entry "${entry}" contains unrewritten specifier(s): ${unrewritten.join(', ')}`
        );
      }
      if (FORBIDDEN_WORKSPACE_PATH_RE.test(dtsContent)) {
        violations.push(
          `[LEAKED-WORKSPACE-PATH] ${spec.stableFilename} entry "${entry}" contains machine-local workspace path`
        );
      }
    } else if (
      !entry.endsWith('/') &&
      (entry === 'package/README.md' || entry === 'package/NOTICE' || entry.startsWith('package/dist/'))
    ) {
      const rawBuf = execFileSync('tar', ['-xzOf', stableTgzPath, entry]);
      if (!rawBuf.subarray(0, 8192).includes(0)) {
        const text = rawBuf.toString('utf8');
        if (FORBIDDEN_WORKSPACE_PATH_RE.test(text)) {
          violations.push(
            `[LEAKED-WORKSPACE-PATH] ${spec.stableFilename} entry "${entry}" contains machine-local workspace path`
          );
        }
      }
    }
  }

  // Fail closed if any required dist entrypoint, .d.ts, package.json, or LICENSE file is missing
  for (const reqEntry of spec.requiredEntries) {
    if (!entrySet.has(reqEntry)) {
      violations.push(`[MISSING-ENTRYPOINT] ${spec.stableFilename} is missing required entry: "${reqEntry}"`);
    }
  }
  if (!entrySet.has('package/package.json')) {
    violations.push(`[MISSING-MANIFEST] ${spec.stableFilename} is missing required entry: "package/package.json"`);
  }
  if (!entrySet.has('package/LICENSE')) {
    violations.push(`[MISSING-LICENSE] ${spec.stableFilename} is missing required entry: "package/LICENSE"`);
  }
  if (Array.isArray(srcPkg.files)) {
    if (srcPkg.files.includes('README.md') && !entrySet.has('package/README.md')) {
      violations.push(`[MISSING-README] ${spec.stableFilename} declares "README.md" in pkg.files but is missing "package/README.md"`);
    }
    if (srcPkg.files.includes('NOTICE') && !entrySet.has('package/NOTICE')) {
      violations.push(`[MISSING-NOTICE] ${spec.stableFilename} declares "NOTICE" in pkg.files but is missing "package/NOTICE"`);
    }
  }

  // Extract packed package/package.json via `tar -xzOf` and audit license + workspace:* rewrite
  const packedPkgRaw = execFileSync('tar', ['-xzOf', stableTgzPath, 'package/package.json'], {
    encoding: 'utf8',
  });
  const packedPkg = JSON.parse(packedPkgRaw);

  if (packedPkg.name !== spec.name) {
    violations.push(
      `[NAME-MISMATCH] ${spec.stableFilename} packed name "${packedPkg.name}" !== "${spec.name}"`
    );
  }
  if (packedPkg.license !== 'Apache-2.0' || packedPkg.license !== srcPkg.license) {
    violations.push(
      `[LICENSE-MISMATCH] ${spec.stableFilename} packed license "${packedPkg.license}" must match source "${srcPkg.license}" ("Apache-2.0")`
    );
  }

  const runtimeDepFields = ['dependencies', 'peerDependencies', 'optionalDependencies'];
  for (const field of runtimeDepFields) {
    const depMap = packedPkg[field] ?? {};
    for (const [depName, depRange] of Object.entries(depMap)) {
      if (typeof depRange === 'string' && depRange.includes('workspace:')) {
        violations.push(
          `[UNRESOLVED-WORKSPACE-PROTOCOL] ${spec.stableFilename} retained "${depName}": "${depRange}" in ${field}`
        );
      }
    }
  }

  const tgzBuffer = fs.readFileSync(stableTgzPath);
  const sha256 = crypto.createHash('sha256').update(tgzBuffer).digest('hex');

  manifestPackages.push({
    name: packedPkg.name,
    version: packedPkg.version,
    license: packedPkg.license,
    dir: spec.dir,
    versionedFilename: expectedVersionedFilename,
    stableFilename: spec.stableFilename,
    sizeBytes: tgzBuffer.byteLength,
    sha256,
    entryCount: entries.length,
    dependencies: packedPkg.dependencies ?? {},
    peerDependencies: packedPkg.peerDependencies ?? {},
  });
}

if (violations.length > 0) {
  console.error('❌ [pack-release] Tarball hygiene verification FAILED:');
  for (const v of violations) {
    console.error(`  - ${v}`);
  }
  process.exit(1);
}

// 6. Write .tarballs/manifest.json with hashes, byte sizes & external pnpm isolated consumer config
const siblingRootDependencies = Object.fromEntries(
  manifestPackages.map((p) => [p.name, `file:../J-TaaC/.tarballs/${p.stableFilename}`])
);
const workspaceSubpackageDependencies = Object.fromEntries(
  manifestPackages.map((p) => [p.name, `file:../../../J-TaaC/.tarballs/${p.stableFilename}`])
);
const totalSizeBytes = manifestPackages.reduce((sum, p) => sum + p.sizeBytes, 0);

function readLockfileOfflineOverrides(lockfilePath) {
  if (!fs.existsSync(lockfilePath)) {
    fail(`Missing lockfile for offline override generation: ${lockfilePath}`);
  }
  const raw = fs.readFileSync(lockfilePath, 'utf8').replace(/\r\n/g, '\n');
  const startMarker = '\npackages:\n';
  const endMarker = '\nsnapshots:\n';
  const start = raw.indexOf(startMarker);
  const end = start === -1 ? -1 : raw.indexOf(endMarker, start + startMarker.length);
  if (start === -1 || end === -1) {
    fail(`Unable to locate packages:/snapshots: sections in ${lockfilePath}`);
  }
  const block = raw.slice(start + startMarker.length, end);
  const byName = new Map();
  const lineRe = /^  ('?)(@?[^@'\s][^@\s]*)@([^':\s]+)\1:\s*$/;
  for (const line of block.split('\n')) {
    const match = lineRe.exec(line);
    if (!match) continue;
    const [, , name, ver] = match;
    if (name.startsWith('@j-tech-sa/taac')) continue;
    let versions = byName.get(name);
    if (!versions) {
      versions = [];
      byName.set(name, versions);
    }
    if (!versions.includes(ver)) {
      versions.push(ver);
    }
  }
  const overrides = {};
  for (const [name, versions] of byName.entries()) {
    if (versions.length === 1) {
      overrides[name] = versions[0];
      continue;
    }
    for (const ver of versions) {
      const [major = '0', minor = '0'] = ver.split('.');
      const key = major === '0' ? `${name}@^0.${minor}.0` : `${name}@${major}`;
      overrides[key] = ver;
    }
  }
  return overrides;
}

const offlineLockfileOverrides = readLockfileOfflineOverrides(path.join(ROOT, 'pnpm-lock.yaml'));

const EXTERNAL_OFFLINE_THIRD_PARTY_PACKAGES = [
  '@hono/node-server',
  '@standard-schema/spec',
  '@tanstack/form-core',
  '@tanstack/store',
  'hono',
  'pkce-challenge',
  'zod',
];

function compareSemverDesc(a, b) {
  const [coreA = '', preA = ''] = a.split('-', 2);
  const [coreB = '', preB = ''] = b.split('-', 2);
  const pa = coreA.split('.').map((n) => Number.parseInt(n, 10) || 0);
  const pb = coreB.split('.').map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const diff = (pb[i] ?? 0) - (pa[i] ?? 0);
    if (diff !== 0) return diff;
  }
  if ((preA.length === 0) !== (preB.length === 0)) {
    return preA.length === 0 ? -1 : 1;
  }
  return b.localeCompare(a);
}

function pickOfflineOverrideVersion(overrides, pkgName, fallback) {
  if (Object.hasOwn(overrides, pkgName) && typeof overrides[pkgName] === 'string' && overrides[pkgName].length > 0) {
    return overrides[pkgName];
  }
  const prefix = `${pkgName}@`;
  const matchingVersions = Object.entries(overrides)
    .filter(([key, value]) => key.startsWith(prefix) && typeof value === 'string' && value.length > 0)
    .map(([, value]) => value)
    .sort(compareSemverDesc);
  return matchingVersions[0] ?? fallback;
}

function selectOfflineOverrides(overrides, packageNames) {
  const selected = {};
  for (const pkgName of packageNames) {
    if (Object.hasOwn(overrides, pkgName)) {
      selected[pkgName] = overrides[pkgName];
      continue;
    }
    const prefix = `${pkgName}@`;
    for (const [key, value] of Object.entries(overrides)) {
      if (key.startsWith(prefix)) {
        selected[key] = value;
      }
    }
  }
  return selected;
}

const EXTERNAL_OFFLINE_THIRD_PARTY_OVERRIDES = selectOfflineOverrides(
  offlineLockfileOverrides,
  EXTERNAL_OFFLINE_THIRD_PARTY_PACKAGES
);

const manifest = {
  schemaVersion: 1,
  generator: 'scripts/pack-release.mjs',
  generatedAt: new Date().toISOString(),
  license: manifestPackages[0]?.license ?? 'Apache-2.0',
  totalPackages: manifestPackages.length,
  totalSizeBytes,
  packages: manifestPackages,
  externalPnpmConfig: {
    pnpmWorkspaceYaml: {
      nodeLinker: 'isolated',
      blockExoticSubdeps: true,
      overrides: {
        ...siblingRootDependencies,
        ...EXTERNAL_OFFLINE_THIRD_PARTY_OVERRIDES,
      },
      offlineLockfileOverrides,
    },
    rootPackageJson: {
      dependencies: siblingRootDependencies,
    },
    subpackageDependenciesFromPackagesDir: workspaceSubpackageDependencies,
  },
};

const manifestPath = path.join(TARBALLS_DIR, 'manifest.json');
fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');

console.log(`✅ [pack-release] Packed & verified ${manifestPackages.length}/5 Apache-2.0 J-TaaC tarballs (${totalSizeBytes} B total):`);
for (const p of manifestPackages) {
  console.log(
    `  - ${p.name}@${p.version} -> .tarballs/${p.stableFilename} (${p.sizeBytes} B, ${p.entryCount} files, sha256:${p.sha256.slice(0, 12)}...)`
  );
}

// 7. Clean-room consumer TypeScript check across all 12 exported subpaths (`--skipLibCheck false`)
function runCleanRoomConsumerTypecheck() {
  const rootTscBin = path.join(ROOT, 'node_modules/.bin/tsc');
  const coreTscBin = path.join(ROOT, 'packages/core/node_modules/.bin/tsc');
  const tscBin = fs.existsSync(rootTscBin) ? rootTscBin : coreTscBin;
  if (!fs.existsSync(tscBin)) {
    fail(`Missing TypeScript compiler binary at ${rootTscBin} or ${coreTscBin}`);
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'j-taac-pack-tsc-'));
  try {
    const tarballOverrides = Object.fromEntries(
      manifestPackages.map((p) => [p.name, `file://${path.join(TARBALLS_DIR, p.stableFilename)}`])
    );
    const workspaceYaml = [
      'packages:',
      '  - "."',
      'nodeLinker: isolated',
      'blockExoticSubdeps: true',
      'minimumReleaseAge: 0',
      'overrides:',
      ...Object.entries({
        ...offlineLockfileOverrides,
        ...tarballOverrides,
      }).map(([k, v]) => `  "${k}": "${v}"`),
      '',
    ].join('\n');
    fs.writeFileSync(path.join(tmpDir, 'pnpm-workspace.yaml'), workspaceYaml, 'utf8');

    const consumerPkg = {
      name: 'j-taac-clean-room-consumer-tsc',
      version: '0.0.0',
      private: true,
      type: 'module',
      dependencies: tarballOverrides,
      devDependencies: {
        '@types/node': pickOfflineOverrideVersion(offlineLockfileOverrides, '@types/node', '22.20.8'),
        '@types/react': pickOfflineOverrideVersion(offlineLockfileOverrides, '@types/react', '19.3.4'),
        '@types/react-dom': pickOfflineOverrideVersion(offlineLockfileOverrides, '@types/react-dom', '19.3.0'),
        react: pickOfflineOverrideVersion(offlineLockfileOverrides, 'react', '19.3.1'),
        'react-dom': pickOfflineOverrideVersion(offlineLockfileOverrides, 'react-dom', '19.3.1'),
        'solid-js': pickOfflineOverrideVersion(offlineLockfileOverrides, 'solid-js', '1.9.21'),
      },
    };
    fs.writeFileSync(
      path.join(tmpDir, 'package.json'),
      JSON.stringify(consumerPkg, null, 2) + '\n',
      'utf8'
    );

    const storeDir = execFileSync('pnpm', ['store', 'path'], { cwd: ROOT, encoding: 'utf8' }).trim();
    try {
      execFileSync(
        'pnpm',
        ['--dir', tmpDir, 'install', '--offline', '--ignore-scripts', '--store-dir', storeDir],
        { encoding: 'utf8', stdio: 'pipe' }
      );
    } catch (err) {
      const stdoutText = Buffer.isBuffer(err?.stdout)
        ? err.stdout.toString('utf8')
        : String(err?.stdout ?? '');
      const stderrText = Buffer.isBuffer(err?.stderr)
        ? err.stderr.toString('utf8')
        : String(err?.stderr ?? '');
      console.error('❌ [pack-release] Clean-room consumer pnpm install --offline failed.');
      if (stdoutText.trim()) console.error(`[pack-release] stdout:\n${stdoutText}`);
      if (stderrText.trim()) console.error(`[pack-release] stderr:\n${stderrText}`);
      throw err;
    }

    fs.writeFileSync(
      path.join(tmpDir, 'tsconfig.json'),
      JSON.stringify(
        {
          compilerOptions: {
            target: 'ES2023',
            module: 'NodeNext',
            moduleResolution: 'NodeNext',
            lib: ['ES2023', 'DOM', 'DOM.Iterable'],
            strict: true,
            noEmit: true,
            skipLibCheck: false,
            jsx: 'react-jsx',
            types: ['node'],
          },
          include: ['verify-subpaths.ts', 'verify-solid-jsx.tsx'],
        },
        null,
        2
      ) + '\n',
      'utf8'
    );

    fs.writeFileSync(
      path.join(tmpDir, 'verify-subpaths.ts'),
      [
        "import { defineTool, z, createRuntime, PiiSessionVault, type ToolDefinition, type PiiCategory } from '@j-tech-sa/taac';",
        "import { SqliteWalUndoLedger, NodeCryptoProvider, type SqliteWalUndoLedgerOptions } from '@j-tech-sa/taac/node';",
        "import { createHttpAdapter, createRestProxyPort, type HttpAdapterOptions } from '@j-tech-sa/taac-http';",
        "import { createTaacClient, type TaacHttpClient, type ClientRequestOptions } from '@j-tech-sa/taac-http/client';",
        "import { createMcpAdapter, createMcpStreamableHttpGateway, type McpAdapterOptions } from '@j-tech-sa/taac-mcp';",
        "import { NEUTRAL_THEME, toUiFormDescriptor, type TaacUiTheme, type UiFormDescriptor } from '@j-tech-sa/taac-ui';",
        "import { ToolFormController, createToolFormController, type ToolFormState } from '@j-tech-sa/taac-ui/headless';",
        "import { ToolActionForm as ReactToolActionForm, type ToolActionFormProps as ReactToolActionFormProps } from '@j-tech-sa/taac-ui/react';",
        "import { ToolActionForm as SolidToolActionForm, type ToolActionFormProps as SolidToolActionFormProps } from '@j-tech-sa/taac-ui/solid';",
        "import { jsx as solidJsx, Fragment as SolidFragment, type JSX as SolidJsxNamespace } from '@j-tech-sa/taac-ui/solid/jsx-runtime';",
        "import { jsxDEV as solidJsxDev, type JSX as SolidDevJsxNamespace } from '@j-tech-sa/taac-ui/solid/jsx-dev-runtime';",
        "import { ResidentServer, ResidentClient, type ResidentServerOptions } from '@j-tech-sa/taac-j-agent';",
        '',
        'export const verifiedSubpathValues = {',
        '  defineTool,',
        '  z,',
        '  createRuntime,',
        '  PiiSessionVault,',
        '  SqliteWalUndoLedger,',
        '  NodeCryptoProvider,',
        '  createHttpAdapter,',
        '  createRestProxyPort,',
        '  createTaacClient,',
        '  createMcpAdapter,',
        '  createMcpStreamableHttpGateway,',
        '  NEUTRAL_THEME,',
        '  toUiFormDescriptor,',
        '  ToolFormController,',
        '  createToolFormController,',
        '  ReactToolActionForm,',
        '  SolidToolActionForm,',
        '  solidJsx,',
        '  SolidFragment,',
        '  solidJsxDev,',
        '  ResidentServer,',
        '  ResidentClient,',
        '};',
        '',
        'export type VerifiedSubpathTypes = [',
        '  ToolDefinition,',
        '  PiiCategory,',
        '  SqliteWalUndoLedgerOptions,',
        '  HttpAdapterOptions,',
        '  TaacHttpClient,',
        '  ClientRequestOptions,',
        '  McpAdapterOptions,',
        '  TaacUiTheme,',
        '  UiFormDescriptor,',
        '  ToolFormState,',
        '  ReactToolActionFormProps,',
        '  SolidToolActionFormProps,',
        '  SolidJsxNamespace.Element,',
        '  SolidDevJsxNamespace.Element,',
        '  ResidentServerOptions,',
        '];',
        '',
      ].join('\n'),
      'utf8'
    );

    fs.writeFileSync(
      path.join(tmpDir, 'verify-solid-jsx.tsx'),
      [
        '/** @jsxImportSource @j-tech-sa/taac-ui/solid */',
        "import { ToolActionForm, type ToolFormController, type UiFormDescriptor } from '@j-tech-sa/taac-ui/solid';",
        '',
        'export function renderSolidSmoke(descriptor: UiFormDescriptor, controller: ToolFormController) {',
        '  return <ToolActionForm descriptor={descriptor} controller={controller} />;',
        '}',
        '',
      ].join('\n'),
      'utf8'
    );

    console.log('🧪 [pack-release] Running clean-room consumer TypeScript gate across 12 subpaths (`--skipLibCheck false`)...');
    execFileSync(
      tscBin,
      ['-p', path.join(tmpDir, 'tsconfig.json'), '--noEmit', '--skipLibCheck', 'false'],
      { stdio: 'inherit' }
    );
    console.log('✅ [pack-release] Clean-room consumer 12-subpath TypeScript check PASSED.');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

runCleanRoomConsumerTypecheck();
