/**
 * J-TaaC v0.4.2 Linear-Time Security Hardening Regression Tests (@j-tech-sa/taac-ui)
 *
 * Verifies O(N) runtime on 50 KB adversarial inputs in sanitizeUiErrorMessage
 * and parseBridgeCssVarDeclarations (via toTaacThemeCssVars).
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';

import {
  DEFAULT_TAAC_THEME,
  resolveComponentStyleTokens,
  sanitizeUiErrorMessage,
} from '../src/index.ts';

describe('J-TaaC v0.4.2 UI Adapter Linear-Time Hardening', () => {
  it('sanitizes 50 KB adversarial stack/whitespace error strings in linear time (< 50 ms)', () => {
    // Warm up JIT
    sanitizeUiErrorMessage('Database failed at runQuery (/app/db.ts:10:2)');

    const adversarialInputs = [
      'Error' + ' '.repeat(50_000),
      'Error' + ' at ! ('.repeat(7_500),
      'Error' + ' at ! (('.repeat(6_500),
      'Error' + ' at ! ()'.repeat(6_500),
      'Error' + ' at ! (()'.repeat(6_000),
    ];

    for (const msg of adversarialInputs) {
      const t0 = performance.now();
      const out = sanitizeUiErrorMessage(new Error(msg));
      const elapsedMs = performance.now() - t0;

      assert.ok(
        elapsedMs < 50,
        `sanitizeUiErrorMessage took ${elapsedMs.toFixed(2)} ms on len=${msg.length}`
      );
      assert.ok(out.length > 0);
    }

    // Functional stack-frame stripping & PDPL preservation
    assert.strictEqual(
      sanitizeUiErrorMessage(new Error('Database failed at runQuery (/app/db.ts:42:5)')),
      'Database failed'
    );
    assert.strictEqual(
      sanitizeUiErrorMessage(new Error('Line 1\r\n    at internal (/app/secret.ts:1:1)')),
      'Line 1'
    );
    assert.strictEqual(
      sanitizeUiErrorMessage(new Error('Check at foo () at bar (/app/x.ts:9)')),
      'Check at foo ()'
    );
    assert.strictEqual(
      sanitizeUiErrorMessage(new Error('Only empty parens at fn ()')),
      'Only empty parens at fn ()'
    );
  });

  it('parses 50 KB adversarial CSS bridge inputs in linear time (< 50 ms) while preserving safe --jd-* bridges', () => {
    resolveComponentStyleTokens(DEFAULT_TAAC_THEME);

    const adversarialCss1 = '--taac--:' + ' '.repeat(50_000);
    const adversarialCss2 =
      '--taac-bg: ' +
      ' '.repeat(50_000) +
      '\n--taac-text-primary: var(--jd-text, #111111);\n--taac-evil: url(https://evil.test/x.png);';

    for (const cssVars of [adversarialCss1, adversarialCss2]) {
      const t0 = performance.now();
      const tokens = resolveComponentStyleTokens({
        ...DEFAULT_TAAC_THEME,
        cssVars,
      });
      const elapsedMs = performance.now() - t0;

      assert.ok(
        elapsedMs < 50,
        `resolveComponentStyleTokens took ${elapsedMs.toFixed(2)} ms on len=${cssVars.length}`
      );
      assert.strictEqual(tokens.rootCssVarOverrides['--taac-evil'], undefined);
    }

    const tokens2 = resolveComponentStyleTokens({
      ...DEFAULT_TAAC_THEME,
      cssVars: adversarialCss2,
    });
    assert.strictEqual(
      tokens2.rootCssVarOverrides['--taac-text-primary'],
      'var(--jd-text, #111111)'
    );

    // Valid multi-line CSS custom properties (e.g. Prettier-formatted) must remain supported,
    // while malformed inline/cross-line declarations must not corrupt neighboring `--taac-*` tokens.
    const formattedAndMalformedCss = [
      ':root {',
      '  --taac-surface-primary:',
      '    var(--jd-surface-primary, #FFFFFF);',
      '  --taac-a: --taac-b: var(--jd-b, #000000);',
      '  --taac-c:',
      '    --other-var: var(--jd-x, #123456);',
      '}',
    ].join('\n');
    const tokens3 = resolveComponentStyleTokens({
      ...DEFAULT_TAAC_THEME,
      cssVars: formattedAndMalformedCss,
    });
    assert.strictEqual(
      tokens3.rootCssVarOverrides['--taac-surface-primary'],
      'var(--jd-surface-primary, #FFFFFF)'
    );
    assert.strictEqual(tokens3.rootCssVarOverrides['--taac-a'], undefined);
    assert.strictEqual(tokens3.rootCssVarOverrides['--taac-b'], 'var(--jd-b, #000000)');
    assert.strictEqual(tokens3.rootCssVarOverrides['--taac-c'], undefined);
  });
});
