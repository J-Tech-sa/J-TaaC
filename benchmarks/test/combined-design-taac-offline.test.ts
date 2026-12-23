/**
 * Goal 1 Offline Combined Tarball Composition Test (`J-TaaC` + `J-Design`)
 *
 * Installs all 5 `@j-tech-sa/taac*` tarballs + all 4 `@j-tech/design*` tarballs via
 * `pnpm install --offline --ignore-scripts --store-dir <pnpmStoreDir>` (`0` network fetches,
 * `nodeLinker: isolated`, `blockExoticSubdeps: true`), verifies strict TypeScript compilation
 * under `exactOptionalPropertyTypes: true`, and executes React 19 + SolidJS 1.9 + Solid SSR
 * across LTR/RTL, light/dark presets (`neutral`, `neutral-dark`, `jtech`, `jtech-light`),
 * inherited `--jd-*` styling (`theme={undefined}`), and a full `dryRun -> returnToEdit ->
 * execute -> undo` lifecycle with Saudi PDPL `pii()` masking (`0.0 B` raw PII leaked).
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TAAC_ROOT = path.resolve(HERE, '../..');
const DESIGN_ROOT = path.resolve(TAAC_ROOT, '../J-Design');
const TAAC_TARBALLS_DIR = path.join(TAAC_ROOT, '.tarballs');
const DESIGN_TARBALLS_DIR = process.env.J_DESIGN_TARBALLS_DIR
  ? path.resolve(process.env.J_DESIGN_TARBALLS_DIR)
  : path.join(DESIGN_ROOT, '.tarballs');

const TAAC_TARBALLS = [
  'j-tech-sa-taac.tgz',
  'j-tech-sa-taac-http.tgz',
  'j-tech-sa-taac-j-agent.tgz',
  'j-tech-sa-taac-mcp.tgz',
  'j-tech-sa-taac-ui.tgz',
] as const;

const DESIGN_TARBALLS = [
  'j-tech-design.tgz',
  'j-tech-design-icons.tgz',
  'j-tech-design-react.tgz',
  'j-tech-design-solid.tgz',
] as const;

describe('Combined 9-Tarball Offline Composition (J-TaaC + J-Design)', () => {
  it('installs all 9 tarballs strictly --offline under isolated linker, passes strict TS (exactOptionalPropertyTypes), and runs React 19 + SolidJS 1.9 + SSR parity', (t) => {
    for (const tgz of TAAC_TARBALLS) {
      assert.equal(fs.existsSync(path.join(TAAC_TARBALLS_DIR, tgz)), true, `Missing ${tgz}`);
    }
    const missingDesignTarballs = DESIGN_TARBALLS.filter(
      (tgz) => !fs.existsSync(path.join(DESIGN_TARBALLS_DIR, tgz))
    );
    if (missingDesignTarballs.length > 0) {
      t.skip(
        `Optional sibling @j-tech/design* tarballs not found in ${DESIGN_TARBALLS_DIR} (set J_DESIGN_TARBALLS_DIR or place ../J-Design/.tarballs to run combined 9-tarball suite)`
      );
      return;
    }

    const pnpmStoreDir = execFileSync('pnpm', ['store', 'path'], {
      cwd: TAAC_ROOT,
      encoding: 'utf8',
    }).trim();

    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'jtech-combined-offline-'));
    try {
      const tarballsDir = path.join(tempRoot, 'tarballs');
      const srcDir = path.join(tempRoot, 'src');
      fs.mkdirSync(tarballsDir, { recursive: true });
      fs.mkdirSync(srcDir, { recursive: true });

      for (const tgz of TAAC_TARBALLS) {
        fs.copyFileSync(path.join(TAAC_TARBALLS_DIR, tgz), path.join(tarballsDir, tgz));
      }
      for (const tgz of DESIGN_TARBALLS) {
        fs.copyFileSync(path.join(DESIGN_TARBALLS_DIR, tgz), path.join(tarballsDir, tgz));
      }

      const manifestPath = path.join(TAAC_TARBALLS_DIR, 'manifest.json');
      const manifestData = fs.existsSync(manifestPath)
        ? (JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
            externalPnpmConfig?: {
              pnpmWorkspaceYaml?: {
                offlineLockfileOverrides?: Record<string, string>;
              };
            };
          })
        : {};
      const offlineLockfileOverrides =
        manifestData.externalPnpmConfig?.pnpmWorkspaceYaml?.offlineLockfileOverrides ?? {};
      const compareSemverDesc = (a: string, b: string): number => {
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
      };
      const pickOfflineOverrideVersion = (pkgName: string, fallback: string): string => {
        const exact = offlineLockfileOverrides[pkgName];
        if (typeof exact === 'string' && exact.length > 0) {
          return exact;
        }
        const prefix = `${pkgName}@`;
        const matches = Object.entries(offlineLockfileOverrides)
          .filter(([key, value]) => key.startsWith(prefix) && typeof value === 'string' && value.length > 0)
          .map(([, value]) => value)
          .sort(compareSemverDesc);
        return matches[0] ?? fallback;
      };
      const mergedOverrides: Record<string, string> = {
        ...offlineLockfileOverrides,
        '@j-tech/design': 'file:./tarballs/j-tech-design.tgz',
        '@j-tech/design-icons': 'file:./tarballs/j-tech-design-icons.tgz',
        '@j-tech/design-react': 'file:./tarballs/j-tech-design-react.tgz',
        '@j-tech/design-solid': 'file:./tarballs/j-tech-design-solid.tgz',
        '@j-tech-sa/taac': 'file:./tarballs/j-tech-sa-taac.tgz',
        '@j-tech-sa/taac-http': 'file:./tarballs/j-tech-sa-taac-http.tgz',
        '@j-tech-sa/taac-j-agent': 'file:./tarballs/j-tech-sa-taac-j-agent.tgz',
        '@j-tech-sa/taac-mcp': 'file:./tarballs/j-tech-sa-taac-mcp.tgz',
        '@j-tech-sa/taac-ui': 'file:./tarballs/j-tech-sa-taac-ui.tgz',
      };

      const workspaceYaml = [
        'packages:',
        '  - .',
        '',
        'nodeLinker: isolated',
        'packageImportMethod: clone-or-copy',
        'verifyDepsBeforeRun: false',
        'blockExoticSubdeps: true',
        'minimumReleaseAge: 0',
        '',
        'overrides:',
        ...Object.entries(mergedOverrides).map(([k, v]) => `  "${k}": "${v}"`),
        '',
      ].join('\n');
      fs.writeFileSync(path.join(tempRoot, 'pnpm-workspace.yaml'), workspaceYaml, 'utf8');

      const pkgJson = {
        name: 'jtech-goal1-combined-consumer',
        version: '0.0.0',
        private: true,
        license: 'Apache-2.0',
        type: 'module',
        dependencies: {
          '@j-tech/design': 'file:./tarballs/j-tech-design.tgz',
          '@j-tech/design-icons': 'file:./tarballs/j-tech-design-icons.tgz',
          '@j-tech/design-react': 'file:./tarballs/j-tech-design-react.tgz',
          '@j-tech/design-solid': 'file:./tarballs/j-tech-design-solid.tgz',
          '@j-tech-sa/taac': 'file:./tarballs/j-tech-sa-taac.tgz',
          '@j-tech-sa/taac-http': 'file:./tarballs/j-tech-sa-taac-http.tgz',
          '@j-tech-sa/taac-j-agent': 'file:./tarballs/j-tech-sa-taac-j-agent.tgz',
          '@j-tech-sa/taac-mcp': 'file:./tarballs/j-tech-sa-taac-mcp.tgz',
          '@j-tech-sa/taac-ui': 'file:./tarballs/j-tech-sa-taac-ui.tgz',
          '@types/node': pickOfflineOverrideVersion('@types/node', '22.20.8'),
          '@types/react': pickOfflineOverrideVersion('@types/react', '19.3.4'),
          '@types/react-dom': pickOfflineOverrideVersion('@types/react-dom', '19.3.0'),
          'happy-dom': pickOfflineOverrideVersion('happy-dom', '21.0.4'),
          react: pickOfflineOverrideVersion('react', '19.3.1'),
          'react-dom': pickOfflineOverrideVersion('react-dom', '19.3.1'),
          'solid-js': pickOfflineOverrideVersion('solid-js', '1.9.21'),
          typescript: pickOfflineOverrideVersion('typescript', '5.9.3'),
          zod: pickOfflineOverrideVersion('zod', '4.6.7'),
        },
      };
      fs.writeFileSync(path.join(tempRoot, 'package.json'), JSON.stringify(pkgJson, null, 2) + '\n', 'utf8');

      const tsconfigJson = {
        compilerOptions: {
          target: 'ES2023',
          module: 'NodeNext',
          moduleResolution: 'NodeNext',
          strict: true,
          exactOptionalPropertyTypes: true,
          jsx: 'react-jsx',
          jsxImportSource: 'react',
          rootDir: 'src',
          outDir: 'dist-check',
          lib: ['ES2023', 'DOM', 'DOM.Iterable'],
          skipLibCheck: true,
        },
        include: ['src/**/*'],
      };
      fs.writeFileSync(path.join(tempRoot, 'tsconfig.json'), JSON.stringify(tsconfigJson, null, 2) + '\n', 'utf8');

      const sharedToolTs = `
import { z, defineTool, pii, createRegistry, createRuntime, InMemoryUndoLedger } from '@j-tech-sa/taac';
import { toUiFormDescriptor, createToolFormController } from '@j-tech-sa/taac-ui';
import type { ToolRuntimeClient } from '@j-tech-sa/taac-ui';

export const RAW_NAT_ID = '1098765432';
export const RAW_IBAN = 'SA0380000000608010167519';

export const accountTool = defineTool({
  id: 'resident.updateProfile',
  version: '1.0.0',
  summary: 'Update resident profile safely',
  summaryAr: 'تحديث بيانات الحساب بأمان',
  mutates: true,
  policy: { minRole: 'team', requireDryRunBeforeExecute: true },
  input: z.object({
    fullName: z.string().min(2),
    nationalId: pii(z.string().length(10), { category: 'national_id' }),
    iban: pii(z.string().min(10), { category: 'saudi_iban' }),
    tier: z.enum(['core', 'resident']).default('core'),
    confirmed: z.boolean().default(true),
  }),
  output: z.object({ referenceId: z.string(), status: z.string(), maskedHolder: z.string() }),
  outputDescriptor: {
    kind: 'kv',
    title: 'Profile Updated',
    titleAr: 'تم تحديث الحساب',
    columns: [
      { key: 'referenceId', label: 'Reference', labelAr: 'المرجع', mono: true },
      { key: 'status', label: 'Status', labelAr: 'الحالة' },
      { key: 'maskedHolder', label: 'Account Owner', labelAr: 'صاحب الحساب' },
    ],
  },
  dryRun: async (inp) => ({
    canExecute: true,
    preconditionStateHash: 'pre-profile-hash-001',
    summary: 'Apply update for ' + inp.fullName + ' (' + inp.nationalId + ')',
    diff: {
      before: { fullName: 'Previous Name', nationalId: inp.nationalId, tier: 'core' },
      after: { fullName: inp.fullName, nationalId: inp.nationalId, iban: inp.iban, tier: inp.tier },
    },
    affectedRecords: 1,
  }),
  execute: async (inp) => ({
    data: { referenceId: 'PROF-778', status: 'applied', maskedHolder: inp.fullName },
    undoPayload: { restored: true },
  }),
  undo: async () => {},
  goldenTests: [{
    name: 'profile-golden',
    mockPorts: () => ({ computeStateHash: async () => 'pre-profile-hash-001' }),
    input: { fullName: 'Example User', nationalId: RAW_NAT_ID, iban: RAW_IBAN, tier: 'resident', confirmed: true },
    expectOutput: (out) => out.referenceId === 'PROF-778',
  }],
});

export async function createProfileFixture() {
  const registry = await createRegistry({ tools: [accountTool] });
  let seq = 0;
  const runtime = createRuntime({ registry, undoLedger: new InMemoryUndoLedger(), computeStateHash: async () => 'pre-profile-hash-001' });
  const makeCtx = (opts?: { idempotencyKey?: string | undefined; dryRunApprovalToken?: string | undefined }) => ({
    tenantId: 'tenant-1',
    callerId: 'op-1',
    callerRole: 'admin' as const,
    idempotencyKey: opts?.idempotencyKey ?? ('combined-' + (++seq)),
    ...(opts?.dryRunApprovalToken !== undefined ? { dryRunApprovalToken: opts.dryRunApprovalToken } : {}),
    recipient: 'human' as const,
    ports: {},
    computeStateHash: async () => 'pre-profile-hash-001',
    nowIso: () => '2026-11-18T12:00:00.000Z',
    nowMs: () => 1795000000000,
  });
  const runtimeClient: ToolRuntimeClient = {
    dryRun: (id, inp) => runtime.dryRun(id, makeCtx(), inp),
    execute: (id, inp, opts) => runtime.execute(id, makeCtx(opts), inp, opts),
    undo: (tok) => runtime.undo(tok, makeCtx()),
  };
  const descriptor = toUiFormDescriptor(accountTool);
  const controller = createToolFormController({
    tool: accountTool,
    runtime: runtimeClient,
    initialValues: {
      fullName: 'Example User Account',
      nationalId: RAW_NAT_ID,
      iban: RAW_IBAN,
      tier: 'resident',
      confirmed: true,
    },
  });
  return { descriptor, controller, outputDescriptor: accountTool.outputDescriptor! };
}
`;
      fs.writeFileSync(path.join(srcDir, 'shared-tool.ts'), sharedToolTs, 'utf8');

      const reactCheckTsx = `
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Window } from 'happy-dom';
import { defineDesignMode, toTaacUiTheme } from '@j-tech/design';
import { DesignModeProvider, createTaacDesignSlots } from '@j-tech/design-react';
import { ToolActionFlow, ToolOutputView } from '@j-tech-sa/taac-ui/react';
import { createProfileFixture, RAW_IBAN, RAW_NAT_ID } from './shared-tool.js';

const win = new Window({ url: 'http://localhost:3000' });
Object.assign(globalThis, {
  window: win,
  document: win.document,
  Element: win.Element,
  HTMLElement: win.HTMLElement,
  HTMLInputElement: win.HTMLInputElement,
  HTMLSelectElement: win.HTMLSelectElement,
  HTMLButtonElement: win.HTMLButtonElement,
  IS_REACT_ACT_ENVIRONMENT: true,
});

try {
  const configs = [
    { preset: 'neutral' as const, surface: 'light' as const },
    { preset: 'neutral' as const, surface: 'dark' as const },
    { preset: 'j-tech' as const, surface: 'dark' as const },
    { preset: 'j-tech' as const, surface: 'light' as const },
  ];
  const slots = createTaacDesignSlots();
  for (const cfg of configs) {
    for (const locale of ['en', 'ar'] as const) {
      const mode = defineDesignMode(cfg);
      const theme = toTaacUiTheme(mode);
      const { descriptor, controller, outputDescriptor } = await createProfileFixture();
      const { controller: inheritedController } = await createProfileFixture();
      const rawMount = win.document.createElement('div');
      win.document.body.appendChild(rawMount);
      const mount = rawMount as unknown as HTMLElement;
      const root = createRoot(mount);

      await act(async () => {
        root.render(
          <DesignModeProvider mode={mode} locale={locale}>
            <div data-testid="themed-flow-host">
              <ToolActionFlow
                descriptor={descriptor}
                controller={controller}
                locale={locale}
                theme={theme}
                components={slots}
                compact={true}
              />
            </div>
            <ToolActionFlow
              descriptor={descriptor}
              controller={inheritedController}
              locale={locale}
              components={slots}
            />
            <ToolOutputView
              descriptor={outputDescriptor}
              data={{ referenceId: 'PROF-778', status: 'ok', maskedHolder: 'Example User' }}
              locale={locale}
              components={slots}
            />
          </DesignModeProvider>
        );
      });

      const provider = mount.querySelector('[data-jd-provider="true"]');
      assert.equal(provider?.getAttribute('dir'), locale === 'ar' ? 'rtl' : 'ltr');
      assert.ok(mount.querySelector('[data-jd-taac-slot="card"]'));
      assert.equal(/<kbd\\b/i.test(mount.innerHTML), false, 'React combined DOM must contain 0 <kbd> tags');

      if (cfg.preset === 'j-tech' && cfg.surface === 'dark' && locale === 'ar') {
        const waitForStatus = async (ctrl: typeof controller, expected: string, timeoutMs = 2000) => {
          const deadline = Date.now() + timeoutMs;
          while (ctrl.state.status !== expected && Date.now() < deadline) {
            await new Promise((r) => setTimeout(r, 5));
          }
        };
        const themedHost = mount.querySelector('[data-testid="themed-flow-host"]') as unknown as HTMLElement;
        const submitBtn = themedHost.querySelector('[data-testid="form-submit-btn"]') as unknown as HTMLButtonElement;
        await act(async () => {
          submitBtn.click();
          await waitForStatus(controller, 'preview');
        });
        assert.equal(controller.state.status, 'preview');
        assert.equal(themedHost.innerHTML.includes(RAW_NAT_ID), false, 'Raw National ID must not leak in React preview DOM');
        assert.equal(themedHost.innerHTML.includes(RAW_IBAN), false, 'Raw IBAN must not leak in React preview DOM');

        const cancelBtn = themedHost.querySelector('[data-testid="diff-cancel-btn"]') as unknown as HTMLButtonElement;
        await act(async () => {
          cancelBtn.click();
          await waitForStatus(controller, 'idle');
        });
        assert.equal(controller.state.status, 'idle');

        await act(async () => {
          (themedHost.querySelector('[data-testid="form-submit-btn"]') as unknown as HTMLButtonElement).click();
          await waitForStatus(controller, 'preview');
        });
        await act(async () => {
          (themedHost.querySelector('[data-testid="diff-confirm-btn"]') as unknown as HTMLButtonElement).click();
          await waitForStatus(controller, 'executed');
        });
        assert.equal(controller.state.status, 'executed');

        await act(async () => {
          (themedHost.querySelector('[data-testid="receipt-undo-btn"]') as unknown as HTMLButtonElement).click();
          await waitForStatus(controller, 'undone');
        });
        assert.equal(controller.state.status, 'undone');

        await act(async () => {
          (themedHost.querySelector('[data-testid="flow-reset-btn"]') as unknown as HTMLButtonElement).click();
          await waitForStatus(controller, 'idle');
        });
        assert.equal(controller.state.status, 'idle');
      }

      await act(async () => {
        root.unmount();
      });
      mount.remove();
    }
  }
  console.log(JSON.stringify({ reactOk: true, presetsTested: configs.length }));
} finally {
  win.close();
}
`;
      fs.writeFileSync(path.join(srcDir, 'react-check.tsx'), reactCheckTsx, 'utf8');

      const solidCheckTsx = `/** @jsxImportSource @j-tech/design-solid */
import assert from 'node:assert/strict';
import { render as solidRender } from 'solid-js/web';
import { Window } from 'happy-dom';
import { defineDesignMode, toTaacUiTheme } from '@j-tech/design';
import { DesignModeProvider, createTaacDesignSlots } from '@j-tech/design-solid';
import { ToolActionFlow, ToolOutputView } from '@j-tech-sa/taac-ui/solid';
import { createProfileFixture, RAW_IBAN, RAW_NAT_ID } from './shared-tool.js';

const win = new Window({ url: 'http://localhost:3000' });
Object.assign(globalThis, {
  window: win,
  document: win.document,
  Element: win.Element,
  SVGElement: win.SVGElement,
  HTMLElement: win.HTMLElement,
  HTMLInputElement: win.HTMLInputElement,
  HTMLSelectElement: win.HTMLSelectElement,
  HTMLButtonElement: win.HTMLButtonElement,
});

try {
  const slots = createTaacDesignSlots();
  const mode = defineDesignMode({ preset: 'neutral', surface: 'dark' });
  const { descriptor, controller, outputDescriptor } = await createProfileFixture();
  const rawMount = win.document.createElement('div');
  win.document.body.appendChild(rawMount);
  const mount = rawMount as unknown as HTMLElement;

  const dispose = solidRender(
    () => (
      <DesignModeProvider mode={mode} locale="ar">
        <ToolActionFlow
          descriptor={descriptor}
          controller={controller}
          locale="ar"
          theme={toTaacUiTheme(mode)}
          components={slots}
          compact={true}
        />
        <ToolOutputView
          descriptor={outputDescriptor}
          data={{ referenceId: 'PROF-778', status: 'ok', maskedHolder: 'Example User' }}
          locale="ar"
          components={slots}
        />
      </DesignModeProvider>
    ),
    mount
  );
  const waitForStatus = async (ctrl: typeof controller, expected: string, timeoutMs = 2000) => {
    const deadline = Date.now() + timeoutMs;
    while (ctrl.state.status !== expected && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 5));
    }
  };
  await new Promise((r) => setTimeout(r, 15));

  assert.equal(mount.querySelector('[data-jd-provider="true"]')?.getAttribute('dir'), 'rtl');
  assert.ok(mount.querySelector('[data-jd-taac-slot="card"]'));
  assert.equal(mount.querySelectorAll('[data-testid="pdpl-badge"]').length, 2);

  (mount.querySelector('[data-testid="form-submit-btn"]') as unknown as HTMLButtonElement).click();
  await waitForStatus(controller, 'preview');
  assert.equal(controller.state.status, 'preview');
  assert.equal(mount.innerHTML.includes(RAW_NAT_ID), false, 'Raw National ID must not leak in Solid DOM');
  assert.equal(mount.innerHTML.includes(RAW_IBAN), false, 'Raw IBAN must not leak in Solid DOM');

  (mount.querySelector('[data-testid="diff-cancel-btn"]') as unknown as HTMLButtonElement).click();
  await waitForStatus(controller, 'idle');
  assert.equal(controller.state.status, 'idle');

  (mount.querySelector('[data-testid="form-submit-btn"]') as unknown as HTMLButtonElement).click();
  await waitForStatus(controller, 'preview');
  (mount.querySelector('[data-testid="diff-confirm-btn"]') as unknown as HTMLButtonElement).click();
  await waitForStatus(controller, 'executed');
  assert.equal(controller.state.status, 'executed');

  (mount.querySelector('[data-testid="receipt-undo-btn"]') as unknown as HTMLButtonElement).click();
  await waitForStatus(controller, 'undone');
  assert.equal(controller.state.status, 'undone');

  (mount.querySelector('[data-testid="flow-reset-btn"]') as unknown as HTMLButtonElement).click();
  await waitForStatus(controller, 'idle');
  assert.equal(controller.state.status, 'idle');

  dispose();
  mount.remove();
  console.log(JSON.stringify({ solidClientOk: true }));
} finally {
  win.close();
}
`;
      fs.writeFileSync(path.join(srcDir, 'solid-check.tsx'), solidCheckTsx, 'utf8');

      const solidSsrTsx = `/** @jsxImportSource @j-tech/design-solid */
import assert from 'node:assert/strict';
import { isServer, renderToString } from 'solid-js/web';
import { defineDesignMode, toTaacUiTheme } from '@j-tech/design';
import { DesignModeProvider, createTaacDesignSlots } from '@j-tech/design-solid';
import { ToolActionFlow, ToolOutputView } from '@j-tech-sa/taac-ui/solid';
import { createProfileFixture } from './shared-tool.js';

assert.equal(isServer, true);
assert.equal(typeof document, 'undefined');

const mode = defineDesignMode({ preset: 'j-tech', surface: 'light' });
const { descriptor, controller, outputDescriptor } = await createProfileFixture();
const slots = createTaacDesignSlots();

const html = renderToString(() => (
  <DesignModeProvider mode={mode} locale="en">
    <ToolActionFlow
      descriptor={descriptor}
      controller={controller}
      locale="en"
      theme={toTaacUiTheme(mode)}
      components={slots}
      compact={true}
    />
    <ToolOutputView
      descriptor={outputDescriptor}
      data={{ referenceId: 'PROF-778', status: 'ok', maskedHolder: 'Example User' }}
      locale="en"
      components={slots}
    />
  </DesignModeProvider>
));
assert.ok(html.includes('data-jd-provider="true"'));
assert.ok(html.includes('data-jd-taac-slot="card"'));
assert.ok(html.includes('data-testid="tool-action-flow"'));
assert.ok(html.includes('data-testid="tool-output-view"'));
console.log(JSON.stringify({ solidSsrOk: true }));
`;
      fs.writeFileSync(path.join(srcDir, 'solid-ssr-check.tsx'), solidSsrTsx, 'utf8');

      const solidViteCheckTsx = `/** @jsxImportSource solid-js */
import { defineDesignMode, toTaacUiTheme } from '@j-tech/design';
import { DesignModeProvider, createTaacDesignSlots } from '@j-tech/design-solid';
import { ToolActionFlow, ToolOutputView } from '@j-tech-sa/taac-ui/solid';
import { createProfileFixture } from './shared-tool.js';

export async function verifySolidJsxTypes() {
  const mode = defineDesignMode({ preset: 'j-tech', surface: 'dark' });
  const slots = createTaacDesignSlots();
  const { descriptor, controller, outputDescriptor } = await createProfileFixture();
  return () => (
    <DesignModeProvider mode={mode} locale="ar">
      <ToolActionFlow
        descriptor={descriptor}
        controller={controller}
        locale="ar"
        theme={toTaacUiTheme(mode)}
        components={slots}
        compact={true}
      />
      <ToolOutputView
        descriptor={outputDescriptor}
        data={{ referenceId: 'PROF-778', status: 'ok', maskedHolder: 'Example User' }}
        locale="ar"
        components={slots}
      />
    </DesignModeProvider>
  );
}
`;
      fs.writeFileSync(path.join(srcDir, 'solid-vite-check.tsx'), solidViteCheckTsx, 'utf8');

      execFileSync(
        'pnpm',
        ['install', '--offline', '--ignore-scripts', '--store-dir', pnpmStoreDir],
        {
          cwd: tempRoot,
          stdio: 'pipe',
          env: { ...process.env, CI: 'true' },
        }
      );

      const lockText = fs.readFileSync(path.join(tempRoot, 'pnpm-lock.yaml'), 'utf8');
      for (const tgz of [...TAAC_TARBALLS, ...DESIGN_TARBALLS]) {
        assert.ok(lockText.includes(tgz), `Expected ${tgz} resolved locally in pnpm-lock.yaml`);
      }

      const tscBin = path.join(tempRoot, 'node_modules', '.bin', 'tsc');
      execFileSync(tscBin, ['-p', 'tsconfig.json', '--noEmit'], { cwd: tempRoot, stdio: 'pipe' });
      execFileSync(tscBin, ['-p', 'tsconfig.json'], { cwd: tempRoot, stdio: 'pipe' });

      const reactOut = JSON.parse(
        execFileSync(process.execPath, [path.join(tempRoot, 'dist-check', 'react-check.js')], {
          cwd: tempRoot,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
        }).trim()
      );
      assert.equal(reactOut.reactOk, true);
      assert.equal(reactOut.presetsTested, 4);

      const solidClientOut = JSON.parse(
        execFileSync(
          process.execPath,
          ['--conditions=browser', path.join(tempRoot, 'dist-check', 'solid-check.js')],
          {
            cwd: tempRoot,
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'pipe'],
          }
        ).trim()
      );
      assert.equal(solidClientOut.solidClientOk, true);

      const solidSsrOut = JSON.parse(
        execFileSync(process.execPath, [path.join(tempRoot, 'dist-check', 'solid-ssr-check.js')], {
          cwd: tempRoot,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
        }).trim()
      );
      assert.equal(solidSsrOut.solidSsrOk, true);
    } finally {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });
});
