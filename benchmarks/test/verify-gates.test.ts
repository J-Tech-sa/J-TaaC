/**
 * Behavioral Supply-Chain, License & Publish Hygiene Verification Tests (`P1-OSS-05`)
 *
 * Exercises exported Gate J, pnpm-lock.yaml auditing, package.json allowlist
 * enforcement, and publishable leak scanners directly in memory.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  auditArabicBrandSpellings,
  auditBenchmarkIsolation,
  auditMarkdownLinksAndAssets,
  auditPnpmLockfile,
  auditPackageJsonObject,
  auditPublishableContent,
  auditUiRuleD,
  evaluateLicenseExpression,
  isContentScanAllowlisted,
} from '../../scripts/verify-gates.mjs';

const VALID_LOCKFILE_SNIPPET = `lockfileVersion: '9.0'

importers:

  .: {}

  examples/zatca-invoice-slice:
    dependencies:
      '@j-tech-sa/taac':
        specifier: workspace:*
        version: link:../../packages/core
      zod:
        specifier: ^4.0.0
        version: 4.6.7

packages:

  zod@4.6.7:
    resolution: {integrity: sha512-g8W2D2kU6a8untc053fX1uVBKzM7yqAxW/3zwk83+6RyF2+SKOuV+c0wBDhUwzV1PaGapmZH+rmcUzPf+3CGwg==}

snapshots:

  zod@4.6.7: {}
`;

describe('Hardened Constitutional Supply-Chain & Gate J Verifier (P1-OSS-05)', () => {
  it('audits pnpm-lock.yaml integrity, registry URLs, PRC packages, and link boundaries without node_modules', () => {
    const clean = auditPnpmLockfile(VALID_LOCKFILE_SNIPPET, {
      rootDir: '/tmp/taac-workspace',
      relPath: 'pnpm-lock.yaml',
    });
    assert.equal(clean.ok, true, `Expected clean lockfile, got: ${clean.violations.join('; ')}`);

    const missingSha512 = auditPnpmLockfile(
      VALID_LOCKFILE_SNIPPET.replace(
        'integrity: sha512-g8W2D2kU6a8untc053fX1uVBKzM7yqAxW/3zwk83+6RyF2+SKOuV+c0wBDhUwzV1PaGapmZH+rmcUzPf+3CGwg==',
        'integrity: sha1-AAAAAAAAAAAAAAAAAAAAAAAAAAA='
      ),
      { rootDir: '/tmp/taac-workspace' }
    );
    assert.equal(missingSha512.ok, false);
    assert.ok(missingSha512.violations.some((v: string) => v.includes('sha1')));

    const exoticTarball = auditPnpmLockfile(
      VALID_LOCKFILE_SNIPPET.replace(
        'zod@4.6.7:\n    resolution: {integrity: sha512-g8W2D2kU6a8untc053fX1uVBKzM7yqAxW/3zwk83+6RyF2+SKOuV+c0wBDhUwzV1PaGapmZH+rmcUzPf+3CGwg==}',
        'zod@4.6.7:\n    resolution: {integrity: sha512-g8W2D2kU6a8untc053fX1uVBKzM7yqAxW/3zwk83+6RyF2+SKOuV+c0wBDhUwzV1PaGapmZH+rmcUzPf+3CGwg==, tarball: https://evil.example.com/zod.tgz}'
      ),
      { rootDir: '/tmp/taac-workspace' }
    );
    assert.equal(exoticTarball.ok, false);
    assert.ok(exoticTarball.violations.some((v: string) => v.includes('Non-npmjs tarball URL')));

    const gitUrlLock = auditPnpmLockfile(
      `lockfileVersion: '9.0'\nimporters:\n  .:\n    dependencies:\n      evil:\n        specifier: git+ssh://git@github.com/evil/pkg.git\n        version: git+ssh://git@github.com/evil/pkg.git\npackages:\n  'evil@git+ssh://git@github.com/evil/pkg.git':\n    resolution: {type: git, repo: ssh://git@github.com/evil/pkg.git, commit: deadbeef}\nsnapshots:\n  'evil@git+ssh://git@github.com/evil/pkg.git': {}\n`,
      { rootDir: '/tmp/taac-workspace' }
    );
    assert.equal(gitUrlLock.ok, false);
    assert.ok(gitUrlLock.violations.some((v: string) => v.includes('[SUPPLY-CHAIN]')));

    const prcPkg = auditPnpmLockfile(
      VALID_LOCKFILE_SNIPPET.replace(
        'packages:\n\n  zod@4.6.7:',
        "packages:\n\n  '@qwen/agent@1.0.0':\n    resolution: {integrity: sha512-g8W2D2kU6a8untc053fX1uVBKzM7yqAxW/3zwk83+6RyF2+SKOuV+c0wBDhUwzV1PaGapmZH+rmcUzPf+3CGwg==}\n\n  zod@4.6.7:"
      ),
      { rootDir: '/tmp/taac-workspace' }
    );
    assert.equal(prcPkg.ok, false);
    assert.ok(prcPkg.violations.some((v: string) => v.includes('[ERR_PRC_ORIGIN_DENIED]')));

    const prcMirror = auditPnpmLockfile(
      VALID_LOCKFILE_SNIPPET.replace(
        'zod@4.6.7:\n    resolution: {integrity: sha512-g8W2D2kU6a8untc053fX1uVBKzM7yqAxW/3zwk83+6RyF2+SKOuV+c0wBDhUwzV1PaGapmZH+rmcUzPf+3CGwg==}',
        'zod@4.6.7:\n    resolution: {integrity: sha512-g8W2D2kU6a8untc053fX1uVBKzM7yqAxW/3zwk83+6RyF2+SKOuV+c0wBDhUwzV1PaGapmZH+rmcUzPf+3CGwg==, tarball: https://registry.npmmirror.com/zod/-/zod-4.6.7.tgz}'
      ),
      { rootDir: '/tmp/taac-workspace' }
    );
    assert.equal(prcMirror.ok, false);
    assert.ok(prcMirror.violations.some((v: string) => v.includes('[ERR_PRC_ORIGIN_DENIED]')));

    const escapedLink = auditPnpmLockfile(
      VALID_LOCKFILE_SNIPPET.replace('link:../../packages/core', 'link:../../../outside-repo'),
      { rootDir: '/tmp/taac-workspace' }
    );
    assert.equal(escapedLink.ok, false);
    assert.ok(escapedLink.violations.some((v: string) => v.includes('[WORKSPACE-ISOLATION]')));
  });

  it('enforces LICENSE in publishable package files allowlists and LICENSE on disk', () => {
    const tmpPkgDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jtaac-pkg-hygiene-'));
    try {
      const missingFilesEntry = auditPackageJsonObject(
        { name: '@j-tech-sa/taac', license: 'Apache-2.0', files: ['dist'] },
        { relPath: 'packages/core/package.json', pkgDir: tmpPkgDir }
      );
      assert.equal(missingFilesEntry.ok, false);
      assert.ok(missingFilesEntry.violations.some((v: string) => v.includes('containing "LICENSE"')));
      assert.ok(missingFilesEntry.violations.some((v: string) => v.includes('missing LICENSE file')));

      const missingDistEntry = auditPackageJsonObject(
        { name: '@j-tech-sa/taac', license: 'Apache-2.0', files: ['LICENSE'] },
        { relPath: 'packages/core/package.json', pkgDir: tmpPkgDir }
      );
      assert.equal(missingDistEntry.ok, false);
      assert.ok(missingDistEntry.violations.some((v: string) => v.includes('containing "dist"')));

      fs.writeFileSync(path.join(tmpPkgDir, 'LICENSE'), 'Apache-2.0\n', 'utf8');
      const validPkg = auditPackageJsonObject(
        { name: '@j-tech-sa/taac', license: 'Apache-2.0', files: ['dist', 'LICENSE'] },
        { relPath: 'packages/core/package.json', pkgDir: tmpPkgDir }
      );
      assert.equal(validPkg.ok, true, `Expected valid package, got: ${validPkg.violations.join('; ')}`);

      const unlicensedPublicPkg = auditPackageJsonObject(
        { name: '@j-tech-sa/taac', license: 'UNLICENSED', files: ['dist', 'LICENSE'] },
        { relPath: 'packages/core/package.json', pkgDir: tmpPkgDir }
      );
      assert.equal(unlicensedPublicPkg.ok, false);
      assert.ok(
        unlicensedPublicPkg.violations.some((v: string) => v.includes('[PUBLIC-LICENSE]') && v.includes('UNLICENSED'))
      );

      const missingLicenseThirdParty = auditPackageJsonObject(
        { name: 'third-party-pkg', version: '1.0.0' },
        { relPath: 'vendor/third-party-pkg/package.json' }
      );
      assert.equal(missingLicenseThirdParty.ok, false);
      assert.ok(
        missingLicenseThirdParty.violations.some((v: string) => v.includes('Missing required "license"'))
      );

      const prcDepPkg = auditPackageJsonObject(
        { name: 'consumer-pkg', license: 'MIT', dependencies: { '@volcengine/sdk': '1.0.0' } },
        { relPath: 'package.json' }
      );
      assert.equal(prcDepPkg.ok, false);
      assert.ok(prcDepPkg.violations.some((v: string) => v.includes('[ERR_PRC_ORIGIN_DENIED]')));
    } finally {
      fs.rmSync(tmpPkgDir, { recursive: true, force: true });
    }
  });

  it('flags /workspace/ and SOT/ leaks in publishable package sources and READMEs', () => {
    const cleanSrc = auditPublishableContent('export const ok = true;\n', 'packages/core/src/index.ts');
    assert.equal(cleanSrc.ok, true);

    const leakedPath = auditPublishableContent(
      '// Built from /workspace/local-machine/J-TaaC\n',
      'packages/core/src/index.ts'
    );
    assert.equal(leakedPath.ok, false);
    assert.ok(leakedPath.violations.some((v: string) => v.includes('[PUBLISH-HYGIENE]')));

    const leakedHomePath = auditPublishableContent(
      '// Built from /ho' + 'me/dev/J-TaaC\n',
      'packages/core/src/index.ts'
    );
    assert.equal(leakedHomePath.ok, false);
    assert.ok(leakedHomePath.violations.some((v: string) => v.includes('[PUBLISH-HYGIENE]')));

    const leakedSwarm = auditPublishableContent(
      'Run /sw' + 'arm audit before merge.\n',
      'README.md'
    );
    assert.equal(leakedSwarm.ok, false);
    assert.ok(leakedSwarm.violations.some((v: string) => v.includes('[README-SELF-CONTAINED]')));

    const leakedControl = auditPublishableContent(
      'Synced with Cent' + 'ral Con' + 'trol docs.\n',
      'README.md'
    );
    assert.equal(leakedControl.ok, false);
    assert.ok(leakedControl.violations.some((v: string) => v.includes('[README-SELF-CONTAINED]')));

    const leakedGateJ = auditPublishableContent(
      'Checked by Ga' + 'te J rules.\n',
      'README.md'
    );
    assert.equal(leakedGateJ.ok, false);
    assert.ok(leakedGateJ.violations.some((v: string) => v.includes('[README-SELF-CONTAINED]')));

    const leakedSot = auditPublishableContent(
      'See SOT/FINAL-PHASE.md for internal notes.\n',
      'packages/core/README.md'
    );
    assert.equal(leakedSot.ok, false);
    assert.ok(leakedSot.violations.some((v: string) => v.includes('[PUBLISH-HYGIENE]')));

    const prcDomainLeak = auditPublishableContent(
      'const endpoint = "https://api.deepseek.com/v1";\n',
      'packages/core/src/index.ts'
    );
    assert.equal(prcDomainLeak.ok, false);
    assert.ok(prcDomainLeak.violations.some((v: string) => v.includes('[ERR_PRC_ORIGIN_DENIED]')));

    const pdplArt29Ok = auditPublishableContent(
      'Enforces Saudi PDPL Article 29 (Art. 29) PII masking and residency.\n',
      'packages/core/src/policy/pdpl.ts'
    );
    assert.equal(pdplArt29Ok.ok, true);

    const pdplWrongArticleFull = auditPublishableContent(
      'Enforces Saudi PDPL ' + 'Art' + 'icle 3' + '3 PII masking.\n',
      'packages/core/src/policy/pdpl.ts'
    );
    assert.equal(pdplWrongArticleFull.ok, false);
    assert.ok(
      pdplWrongArticleFull.violations.some((v: string) => v.includes('Article 29'))
    );

    const pdplWrongArticleShort = auditPublishableContent(
      'Enforces PDPL ' + 'Art.' + ' 3' + '3 masking.\n',
      'README.md'
    );
    assert.equal(pdplWrongArticleShort.ok, false);
    assert.ok(
      pdplWrongArticleShort.violations.some((v: string) => v.includes('[README-SELF-CONTAINED]'))
    );

    assert.equal(isContentScanAllowlisted('scripts/verify-gates.mjs'), true);
    assert.equal(isContentScanAllowlisted('benchmarks/test/verify-gates.test.ts'), true);
    assert.equal(
      isContentScanAllowlisted('benchmarks/results/g9-goal3-paired-benchmarks/transcripts/foo.md'),
      true
    );
    assert.equal(isContentScanAllowlisted('benchmarks/results/stage2-live-12b-summary.json'), false);
    assert.equal(isContentScanAllowlisted('examples/zatca-invoice-slice/src/index.ts'), false);
  });

  it('evaluates reconciled permissive licenses and rejects copyleft/BSL expressions', () => {
    for (const lic of ['0BSD', 'BlueOak-1.0.0', 'CC0-1.0', 'Unlicense', '(MIT OR Apache-2.0)']) {
      assert.equal(evaluateLicenseExpression(lic).ok, true, `Expected ${lic} to pass`);
    }
    for (const bad of ['(MIT OR GPL-3.0-only)', 'BUSL-1.1', 'Commons-Clause']) {
      assert.equal(evaluateLicenseExpression(bad).ok, false, `Expected ${bad} to fail`);
    }
  });

  it('Batch 7 (NEW-OSS-01 & R2-OSS-01): rejects orphaned pnpm-lock.yaml packages/snapshots and cross-package node_modules imports in benchmarks/', () => {
    const orphanPkgAndSnap = auditPnpmLockfile(
      VALID_LOCKFILE_SNIPPET.replace(
        'packages:\n\n  zod@4.6.7:',
        "packages:\n\n  '@hono/zod-openapi@1.2.0':\n    resolution: {integrity: sha512-g8W2D2kU6a8untc053fX1uVBKzM7yqAxW/3zwk83+6RyF2+SKOuV+c0wBDhUwzV1PaGapmZH+rmcUzPf+3CGwg==}\n\n  zod@4.6.7:"
      ).replace(
        'snapshots:\n\n  zod@4.6.7: {}',
        "snapshots:\n\n  '@hono/zod-openapi@1.2.0(zod@4.6.7)': {}\n\n  zod@4.6.7: {}"
      ),
      { rootDir: '/tmp/taac-workspace', relPath: 'pnpm-lock.yaml' }
    );
    assert.equal(orphanPkgAndSnap.ok, false);
    assert.ok(
      orphanPkgAndSnap.violations.some((v: string) => v.includes('Orphaned lockfile snapshot')),
      `Expected orphaned snapshot violation, got: ${orphanPkgAndSnap.violations.join('; ')}`
    );
    assert.ok(
      orphanPkgAndSnap.violations.some((v: string) => v.includes('Orphaned lockfile package')),
      `Expected orphaned package violation, got: ${orphanPkgAndSnap.violations.join('; ')}`
    );

    // Transitive child dependency reachable from importer -> snapshot -> dependencies passes cleanly
    const reachableTransitive = auditPnpmLockfile(
      `lockfileVersion: '9.0'

importers:

  .:
    devDependencies:
      hono:
        specifier: 4.13.17
        version: 4.13.17

packages:

  hono@4.13.17:
    resolution: {integrity: sha512-g8W2D2kU6a8untc053fX1uVBKzM7yqAxW/3zwk83+6RyF2+SKOuV+c0wBDhUwzV1PaGapmZH+rmcUzPf+3CGwg==}

  zod@4.6.7:
    resolution: {integrity: sha512-g8W2D2kU6a8untc053fX1uVBKzM7yqAxW/3zwk83+6RyF2+SKOuV+c0wBDhUwzV1PaGapmZH+rmcUzPf+3CGwg==}

snapshots:

  hono@4.13.17:
    dependencies:
      zod: 4.6.7

  zod@4.6.7: {}
`,
      { rootDir: '/tmp/taac-workspace', relPath: 'pnpm-lock.yaml' }
    );
    assert.equal(
      reachableTransitive.ok,
      true,
      `Expected reachable transitive lockfile to pass, got: ${reachableTransitive.violations.join('; ')}`
    );

    const badImportPath = [
      '..',
      '..',
      'packages',
      'adapter-http',
      'node_modules',
      '@hono',
      'zod-openapi',
      'dist',
      'index.mjs',
    ].join('/');
    const badBenchImport = auditBenchmarkIsolation(
      `import { z } from '${badImportPath}';\n`,
      'benchmarks/shared/deps.ts'
    );
    assert.equal(badBenchImport.ok, false);
    assert.ok(
      badBenchImport.violations.some((v: string) => v.includes('[WORKSPACE-ISOLATION]')),
      `Expected WORKSPACE-ISOLATION violation, got: ${badBenchImport.violations.join('; ')}`
    );

    const benignNodeModules = ['packages', 'consumer-host', 'node_modules', '@j-tech-sa', 'taac-j-agent'].join('/');
    const benignComment = auditBenchmarkIsolation(
      `// Checks (\`${benignNodeModules}\` exists)\n`,
      'benchmarks/scale-and-link-bench/index.ts'
    );
    assert.equal(benignComment.ok, true);
  });

  it('Goal 1: enforces ZERO-COUPLING against @j-tech/design* and pointer-first (<kbd> / keydown) guards in adapter-ui', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jtaac-zero-coupling-'));
    try {
      fs.writeFileSync(path.join(tmpDir, 'LICENSE'), 'Apache-2.0\n', 'utf8');
      const coupled = auditPackageJsonObject(
        {
          name: '@j-tech-sa/taac-ui',
          license: 'Apache-2.0',
          files: ['dist', 'LICENSE'],
          dependencies: { '@j-tech/design': '0.2.0' },
        },
        { relPath: 'packages/adapter-ui/package.json', pkgDir: tmpDir }
      );
      assert.equal(coupled.ok, false);
      assert.ok(coupled.violations.some((v: string) => v.includes('[ZERO-COUPLING]')));
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }

    const kbdBad = auditUiRuleD('<kbd>Cmd+K</kbd>', 'packages/adapter-ui/src/react/ToolActionForm.tsx');
    assert.equal(kbdBad.ok, false);
    assert.ok(kbdBad.violations.some((v: string) => v.includes('[RULE-D-NO-KBD]')));

    const keyDownBad = auditUiRuleD(
      'window.addEventListener("keydown", handler);',
      'packages/adapter-ui/src/headless/helpers.ts'
    );
    assert.equal(keyDownBad.ok, false);
    assert.ok(keyDownBad.violations.some((v: string) => v.includes('[RULE-D-NO-KEYDOWN]')));

    const cleanUi = auditUiRuleD(
      'export function ok() { return "<button type=button>Confirm</button>"; }',
      'packages/adapter-ui/src/solid/ToolActionFlow.tsx'
    );
    assert.equal(cleanUi.ok, true);

    const benignComments = auditUiRuleD(
      '/** Enforces Zero Keyboard Shortcuts Law: 0 <kbd> tags. */\n// 0 addEventListener("keydown", fn)\nexport function clean() { return "<button type=button>Confirm</button>"; }',
      'packages/adapter-ui/src/react/ToolActionFlow.tsx'
    );
    assert.equal(benignComments.ok, true);
  });

  it('rejects unspaced and hyphenated Arabic phonetic brand spellings while allowing Latin brand names', () => {
    const unspacedTech = 'شركة أنظمة ' + 'جي' + 'تك' + ' للتقنية';
    const resUnspaced = auditArabicBrandSpellings(unspacedTech, 'examples/sample.ts');
    assert.equal(resUnspaced.ok, false);
    assert.ok(resUnspaced.violations.length >= 1);

    const variants = [
      'جاي' + 'تك',
      'جي' + 'تيك',
      'جاي' + 'تيك',
      'جي' + ' ' + 'تك',
      'جاي' + ' ' + 'تك',
      'جي' + '-تك',
      'جاي' + '-تك',
      'جي' + 'ايجنت',
      'جاي' + 'ايجنت',
      'جي' + 'إيجنت',
      'جاي' + 'إيجنت',
      'جاي' + '-إيجنت',
      'جي' + '-إيجنت',
      'جي' + 'ستار',
      'جاي' + 'ستار',
      'جي' + 'تاك',
      'جاي' + 'تاك',
      'جي' + 'ديزاين',
      'جاي' + 'ديزاين',
      'جيه' + 'ديسيجن',
      'جي' + ' ' + 'ديسيجن',
      'جاي' + '-ديسيشن',
      'جي' + 'ديسجن',
      'جي' + ' ' + 'فويس',
      'جيه' + '-فويس',
      'جاي' + 'فويس',
      'جي' + 'سيجما',
      'جاي' + '-سيغما',
      'جي' + 'إيرلوك',
      'جاي' + 'ايرلوك',
      'جي' + ' ' + 'أيرلوك',
      'جي' + 'سايبر',
      'جاي' + '-سايبر',
    ];
    for (const v of variants) {
      const check = auditArabicBrandSpellings(`// ${v}`, 'examples/demo.ts');
      assert.equal(check.ok, false, `Expected variant to fail`);
    }

    const legitimateArabic = auditArabicBrandSpellings(
      'نظام خارجي سيبراني مستقل وموثوق',
      'examples/demo.ts'
    );
    assert.equal(legitimateArabic.ok, true);

    const cleanLatin = auditArabicBrandSpellings(
      'شركة أنظمة J-Tech للتقنية · J-TaaC · J-Decision · J-Sigma · J-Airlock · J-Agent · J-Star · J-Cyber',
      'examples/demo.ts'
    );
    assert.equal(cleanLatin.ok, true);

    const skippedAllowlisted = auditArabicBrandSpellings(
      unspacedTech,
      'benchmarks/results/g9-goal3-paired-benchmarks/archive.json'
    );
    assert.equal(skippedAllowlisted.ok, true);
  });

  it('audits relative markdown links, heading anchors, HTML assets, and forbids external badge CDNs', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'jtaac-md-links-'));
    try {
      fs.mkdirSync(path.join(tmpRoot, 'brand', 'assets'), { recursive: true });
      fs.mkdirSync(path.join(tmpRoot, 'docs'), { recursive: true });
      fs.mkdirSync(path.join(tmpRoot, 'benchmarks', 'results', 'g9-goal3-paired-benchmarks'), {
        recursive: true,
      });

      fs.writeFileSync(path.join(tmpRoot, 'LICENSE'), 'Apache-2.0\n', 'utf8');
      fs.writeFileSync(path.join(tmpRoot, 'brand', 'assets', 'badge-license.svg'), '<svg/>\n', 'utf8');
      fs.writeFileSync(path.join(tmpRoot, 'brand', 'assets', 'logo-cyan.png'), 'png', 'utf8');
      fs.writeFileSync(path.join(tmpRoot, 'brand', 'assets', 'logo-cyan-rev.png'), 'png', 'utf8');

      fs.writeFileSync(
        path.join(tmpRoot, 'docs', 'BENCHMARKS.md'),
        '# Benchmarks\n\n## Overview & Results\n\nBack to [README](../README.md#why-j-taac).\n',
        'utf8'
      );
      fs.writeFileSync(
        path.join(tmpRoot, 'README.md'),
        [
          '<picture>',
          '  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/logo-cyan-rev.png">',
          '  <img src="brand/assets/logo-cyan.png" alt="J-TaaC">',
          '</picture>',
          '<a href="LICENSE"><img src="brand/assets/badge-license.svg" alt="License"></a>',
          '',
          '## Why J-TaaC',
          '',
          'See [Benchmarks](docs/BENCHMARKS.md#overview--results) and [Arabic](README.ar.md#لماذا-j-taac).',
          '',
        ].join('\n'),
        'utf8'
      );
      fs.writeFileSync(
        path.join(tmpRoot, 'README.ar.md'),
        '# J-TaaC\n\n## لماذا J-TaaC\n\nراجع [النتائج](docs/BENCHMARKS.md#overview--results).\n',
        'utf8'
      );
      // Historical archived receipt directory is skipped
      fs.writeFileSync(
        path.join(tmpRoot, 'benchmarks', 'results', 'g9-goal3-paired-benchmarks', 'old.md'),
        '[missing](./does-not-exist.md) https://img.shields.io/badge/x-y-blue.svg\n',
        'utf8'
      );

      const clean = auditMarkdownLinksAndAssets(tmpRoot);
      assert.equal(clean.ok, true, `Expected clean docs, got: ${clean.violations.join('; ')}`);

      fs.writeFileSync(
        path.join(tmpRoot, 'docs', 'BROKEN.md'),
        [
          '# Broken',
          'Missing link: [Missing](./nope.md)',
          'Missing anchor: [Bad Anchor](../README.md#missing-section)',
          'Missing img: <img src="../brand/assets/nope.svg">',
          'CDN badge 1: <img src="https://img.shields.io/badge/License-Apache--2.0-09C4FD.svg">',
          'CDN badge 2: ![WAN](https://badgen.net/badge/WAN/0.0B/green)',
          'CDN badge 3: ![Coverage](https://codecov.io/gh/x/y/badge.svg)',
          'Font CDN: https://fonts.googleapis.com/css2?family=Inter',
          'Keyboard tag: Press <kbd>Cmd+K</kbd> now.',
          '',
        ].join('\n'),
        'utf8'
      );

      const broken = auditMarkdownLinksAndAssets(tmpRoot);
      assert.equal(broken.ok, false);
      assert.ok(broken.violations.some((v: string) => v.includes('[DOC-LINK-404]') && v.includes('./nope.md')));
      assert.ok(broken.violations.some((v: string) => v.includes('[DOC-ANCHOR-404]') && v.includes('#missing-section')));
      assert.ok(broken.violations.some((v: string) => v.includes('[DOC-LINK-404]') && v.includes('nope.svg')));
      assert.ok(broken.violations.some((v: string) => v.includes('[ZERO-WAN-BADGE]') && v.includes('img.shields.io')));
      assert.ok(broken.violations.some((v: string) => v.includes('[ZERO-WAN-BADGE]') && v.includes('badgen.net')));
      assert.ok(broken.violations.some((v: string) => v.includes('[ZERO-WAN-BADGE]') && v.includes('codecov.io')));
      assert.ok(broken.violations.some((v: string) => v.includes('[ZERO-WAN-BADGE]') && v.includes('fonts.googleapis.com')));
      assert.ok(broken.violations.some((v: string) => v.includes('[DOC-NO-KBD]')));
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('strips inline HTML tags in markdown headings linearly without polynomial backtracking', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'j-taac-md-slug-linear-'));
    try {
      const adversarialHeading = '# ' + '<'.repeat(50_000) + 'Safe Heading';
      fs.writeFileSync(
        path.join(tmpRoot, 'README.md'),
        [
          '# <code>API</code> & <span>Security</span>',
          '',
          '## Latency < 50 ms',
          '',
          adversarialHeading,
          '',
          '- [API](#api--security)',
          '- [Latency](#latency--50-ms)',
          '- [Safe](#safe-heading)',
          '',
        ].join('\n'),
        'utf8'
      );

      const t0 = performance.now();
      const res = auditMarkdownLinksAndAssets(tmpRoot);
      const elapsedMs = performance.now() - t0;

      assert.equal(res.ok, true, `Expected valid heading slugs, got: ${res.violations.join('; ')}`);
      assert.ok(elapsedMs < 150, `Expected linear heading slugging (< 150 ms), took ${elapsedMs.toFixed(2)} ms`);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
