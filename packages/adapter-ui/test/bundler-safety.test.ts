/**
 * @j-tech-sa/taac-ui — Runtime Module-Graph Browser Bundler Safety Suite
 *
 * Uses Node's ESM module loader hook (`node:module` `register`) with a live
 * `MessageChannel` telemetry port to intercept every real module resolution
 * originating from `@j-tech-sa/taac-ui` entrypoints (`index`, `headless`, `solid`, `react`)
 * at evaluation time — purely behavioral ESM loader verification.
 *
 * Verifies:
 * 1. Every public entrypoint loads cleanly in ESM.
 * 2. Zero `node:*` built-in specifiers are imported by any `@j-tech-sa/taac-ui` module.
 * 3. Zero bare Node built-in specifiers (`fs`, `path`, `crypto`, `os`, `sqlite`, etc.) are imported.
 * 4. Zero `@j-tech-sa/taac/node` server-only subpath imports occur.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { builtinModules, register } from 'node:module';
import { MessageChannel } from 'node:worker_threads';

interface ResolutionEvent {
  specifier: string;
  parentURL: string;
}

const resolvedFromAdapterUi: ResolutionEvent[] = [];
const { port1, port2 } = new MessageChannel();

port1.on('message', (evt: ResolutionEvent) => {
  resolvedFromAdapterUi.push(evt);
});
port1.unref();

const loaderSource = `
let telemetryPort;
export function initialize(data) {
  telemetryPort = data.port;
}
export async function resolve(specifier, context, nextResolve) {
  if (context.parentURL && context.parentURL.includes('/packages/adapter-ui/')) {
    telemetryPort?.postMessage({ specifier, parentURL: context.parentURL });
  }
  return nextResolve(specifier, context);
}
`;

register(
  `data:text/javascript;base64,${Buffer.from(loaderSource, 'utf8').toString('base64')}`,
  {
    parentURL: import.meta.url,
    data: { port: port2 },
    transferList: [port2],
  }
);

const bareBuiltins = new Set(
  builtinModules.map((mod) => (mod.startsWith('node:') ? mod.slice(5) : mod))
);

describe('Browser Bundler Safety Assurance for @j-tech-sa/taac-ui (Module Loader Telemetry)', () => {
  test('evaluates all @j-tech-sa/taac-ui entrypoints with 0 node:* or server-only module imports', async () => {
    const [rootMod, headlessMod, solidMod, reactMod] = await Promise.all([
      import('../dist/index.js'),
      import('../dist/headless/index.js'),
      import('../dist/solid/index.js'),
      import('../dist/react/index.js'),
    ]);

    assert.equal(typeof rootMod.createToolFormController, 'function');
    assert.equal(typeof headlessMod.ToolFormController, 'function');
    assert.equal(typeof headlessMod.toTaacThemeCssVars, 'function');
    assert.equal(typeof solidMod.ToolActionFlow, 'function');
    assert.equal(typeof solidMod.createToolFormController, 'function');
    assert.equal(typeof solidMod.toTaacThemeCssVars, 'function');
    assert.equal(typeof reactMod.ToolActionFlow, 'function');
    assert.equal(typeof reactMod.createToolFormController, 'function');
    assert.equal(typeof reactMod.toTaacThemeCssVars, 'function');
    assert.equal(headlessMod.NEUTRAL_THEME.colors.signalCyan, '#2563EB');
    assert.equal(reactMod.NEUTRAL_THEME.colors.signalCyan, '#2563EB');
    assert.equal(solidMod.NEUTRAL_THEME.colors.signalCyan, '#2563EB');
    assert.equal(reactMod.PRESET_THEMES.neutral, reactMod.NEUTRAL_THEME);
    assert.equal(solidMod.PRESET_THEMES.neutral, solidMod.NEUTRAL_THEME);
    assert.equal(typeof reactMod.toUiFormDescriptor, 'function');
    assert.equal(typeof solidMod.toUiFormDescriptor, 'function');

    // Give the cross-thread loader MessagePort microtask turn to flush all events
    await new Promise((resolve) => setTimeout(resolve, 25));

    // Only inspect resolutions originating from production dist/ modules (excluding this test file)
    const prodEvents = resolvedFromAdapterUi.filter((evt) =>
      evt.parentURL.includes('/packages/adapter-ui/dist/')
    );

    assert.ok(
      prodEvents.length >= 8,
      `Expected module loader hook to capture >= 8 internal/upstream resolutions, got ${prodEvents.length}`
    );

    // Ensure React subpath never pulls solid-js, Solid subpath never pulls react, and Root/Headless pull neither
    const crossFrameworkLeaks = prodEvents.filter(({ specifier, parentURL }) => {
      if (parentURL.includes('/dist/react/') && specifier.startsWith('solid-js')) return true;
      if (parentURL.includes('/dist/solid/') && (specifier === 'react' || specifier.startsWith('react/') || specifier.startsWith('react-dom'))) return true;
      if (
        (parentURL.includes('/dist/headless/') ||
          parentURL.endsWith('/dist/index.js') ||
          parentURL.endsWith('/dist/theme.js') ||
          parentURL.endsWith('/dist/mask.js')) &&
        (specifier === 'react' ||
          specifier.startsWith('react/') ||
          specifier === 'react-dom' ||
          specifier.startsWith('react-dom/') ||
          specifier === 'solid-js' ||
          specifier.startsWith('solid-js/'))
      ) {
        return true;
      }
      if (
        parentURL.endsWith('/dist/index.js') &&
        (specifier.includes('/react/') || specifier.includes('/solid/'))
      ) {
        return true;
      }
      return false;
    });
    assert.deepEqual(
      crossFrameworkLeaks,
      [],
      `Detected cross-framework leak in subpath exports:\n${JSON.stringify(crossFrameworkLeaks, null, 2)}`
    );

    const violations = prodEvents.filter(({ specifier }) => {
      if (specifier.startsWith('node:')) return true;
      if (bareBuiltins.has(specifier)) return true;
      if (specifier === '@j-tech-sa/taac/node' || specifier.startsWith('@j-tech-sa/taac/node/')) {
        return true;
      }
      return false;
    });

    assert.deepEqual(
      violations,
      [],
      `Detected Node-only imports in browser UI bundle:\n${JSON.stringify(violations, null, 2)}`
    );
  });
});
