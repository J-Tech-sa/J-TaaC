# `@j-tech-sa/taac-ui`

> **Turn any `@j-tech-sa/taac` tool contract into accessible, bilingual (`EN`/`AR`), brand-neutral React 19 or SolidJS 1.9 workflows (`Input -> Preview Diff -> Receipt & Undo`) with zero boilerplate and `0` `node:*` imports.**

`@j-tech-sa/taac-ui` wraps `@tanstack/form-core` and `@tanstack/store` behind a `< 200`-line headless controller seam (`ToolFormController`) with framework-isolated React, SolidJS, and Headless entrypoints.

---

## Key Capabilities & Outcomes

- **Framework-Isolated & Browser-Bundler-Safe (`0` `node:*`, `0` CDN Calls, `v0.7.0` Curated Barrels):**
  - `@j-tech-sa/taac-ui/react`: React 19 / 18 components (`100` curated exports, Line-1 `'use client';`, `0` `solid-js` imports).
  - `@j-tech-sa/taac-ui/solid`: SolidJS 1.9 components (`100` curated exports, `0` `react` imports) + unified JSX/SSR runtime (`@j-tech-sa/taac-ui/solid/jsx-runtime`, camelCase style normalization & 0-arg callback SSR preservation).
  - `@j-tech-sa/taac-ui/headless`: Pure state machine (`ToolFormController` & `createTypedToolFormController`, promise-identity race guards & stale-lookup reset on descriptor swap, `90` curated exports).
  - `@j-tech-sa/taac-ui`: Strictly framework-neutral root barrel exporting `types`, `theme`, `mask`, and `headless` controllers (`90` curated exports, `100%` JSDoc, `0` `react` or `solid-js` imports). React and SolidJS components live exclusively on `@j-tech-sa/taac-ui/react` and `@j-tech-sa/taac-ui/solid`.
- **Brand-Neutral Default Theme, Carbon Black / Paper White Opt-In Presets, Strict-CSP Class Mode (`stylingMode: 'classes'`) & `--jt-* -> --jd-* -> --taac-*` CSS Bridge:** Ships `NEUTRAL_THEME` (`DEFAULT_TAAC_THEME`, WCAG 2.1 AA contrast, clean light `70/20/10` hierarchy, offline system fonts) out of the box alongside `NEUTRAL_DARK_THEME` and opt-in Carbon Black (`JTECH_THEME`) / Paper White (`JTECH_LIGHT_THEME`) presets (`PRESET_THEMES = { neutral, 'neutral-dark', jtech, 'jtech-light' }`, featuring monochrome primary CTAs, `#FFFFFF` light editable inputs, `1px` neutral hairlines, dual `[data-theme]`/`[data-theme-mode]`/`:host(...)` selectors, and `0` purple/blur/glow). `toTaacThemeCssVars()` emits semantic `--taac-*` variables reading `var(--jt-*, var(--jd-*, <fallback>))` (including monochrome CTA tokens, `#FFFFFF` light `--taac-input-bg`, adaptive sizing `--jt-ctl-h: 30px` / `--jt-input-h: 32px` / `--jt-row-h: 38px` expanding to `>= 44x44 px` touch targets under `@media (max-width: 1023px), (pointer: coarse)`, `:focus-visible`, and `[dir="rtl"] pre, code` isolation), while `stylingMode: 'classes'` (`TaacStylingMode`) paired with `toTaacUiStylesheet(theme, options)` (`TaacUiStylesheetOptions`: `{ includeVars?: boolean; layer?: string | boolean }`, unlayered by default when `layer` is omitted or `false`, or wrapping rules in `@layer` when `layer` is `true` or a sanitized layer identifier) / `TAAC_UI_COMPONENT_CSS` emits static `.taac-*` classes and `data-taac-*` attributes with **zero inline `style=` attributes** for strict Content-Security-Policy headers (`style-src 'self'; style-src-attr 'none'`), letting host portals and desktop interfaces inherit branding with **`0` external design-system dependency**.
- **Structured Forms, Hardened `BlobUploadPort`, Accessibility & `10/10` Slots:** `<ToolActionForm />` renders keyed 12+-row repeating array items without index collisions, nested object groups with valid `aria-labelledby`/`aria-describedby`/`aria-invalid` wiring, WCAG 2.1 AA contrast across all `4` theme presets (`neutral`, `neutral-dark`, `jtech`, `jtech-light`) with hardened CSS/bridge token sanitization (`sanitizeCssTokenValue()` and linear `theme.cssVars` parsing admitting both `var(--jt-...)` and `var(--jd-...)` declarations), declarative `lookupToolId` async `<select>` loaders, MIME/extension/SVG-safe `BlobUploadPort` uploads (`blob:sha256:<64hex>`, `10 MiB`/`50 MiB` caps, `0` Base64 bloat), `<ToolOutputView />` (`table` | `kv` | `cards`), compact `Action ID` & `onDismiss` support in `<ExecutionReceiptBar />`, logical `'end'` alignment & zero-remount Solid step memoization in `<ToolActionFlow />`, and `components?: TaacComponentSlots` (`Input`, `Select`, `Checkbox`, `Button`, `Badge`, `Card`, each supporting `className` and `dataAttributes`) across all `10/10` React & SolidJS components.
- **Human-in-the-Loop Preview Deltas & PDPL-Scrubbed Revisions:** `<DryRunDiffCard />` renders field-level `Added` / `Updated` / `Removed` deltas (`computeDryRunFieldChanges`) with `1px` neutral hairlines and `6px` semantic dots (`.taac-diff-change-dot`), masks PII (`maskPii`) even on raw diff fallbacks, supports non-destructive `"Back to Edit"` (`controller.returnToEdit()`), and emits PDPL-scrubbed `DryRunRevisionFeedback` (`controller.rejectPreview()` / `compileDryRunFeedback()`).
- **Accessible UI Discipline & Paired Full-Stack Parity:** Zero keyboard-shortcut hijacking, single primary CTA per step, and plain outcome-first labels in English and Arabic (`dir="ltr" | "rtl"` auto-derived from `locale`). Verified across `N = 4` paired full-stack scenarios (`16` runs, frozen `v0.3.0` receipt alongside archived `v0.2.0` styling tokens) with `100%` React 19, SolidJS 1.9, Node SSR `renderToString()`, and `0.0 B` raw PII leakage (`Pass (<= 1 repair)` `1/4 -> 3/4` on `gemini-3-flash-preview` [recorded as `gemini-3.8-flash` / fallback `gemini-3-flash-preview`] and `0/4 -> 3/4` on offline `J-Agent B1: 12B`, `Turn-1 Pass@1` `1/4` vs `0/4` Control, upfront `-43.30%`, `meanPromptTokens` `+188.8%` / `+237.4%`, `12B` wall time `+23.66%`, `FS-01` `65.22% -> 0%`).

---

## Installation

```bash
pnpm add @j-tech-sa/taac-ui @j-tech-sa/taac @tanstack/form-core @tanstack/store
```

Install `react` (`^19.0.0 || ^18.0.0`) or `solid-js` (`^1.9.0`) according to your chosen subpath. Workspace development and verification target **`@types/react ^19.3.4`** and **`solid-js ^1.9.21`**.

---

## Quickstart: React 19, SolidJS 1.9 & Headless Controller

### 1. React 19 Workflow (`@j-tech-sa/taac-ui/react`)

```tsx
import {
  toUiFormDescriptor,
  createTypedToolFormController,
  ToolActionFlow,
  ToolOutputView,
  PRESET_THEMES,
  toTaacThemeCssVars,
} from '@j-tech-sa/taac-ui/react';
import { createTaacClient } from '@j-tech-sa/taac-http/client';
import type { BillingToolMap } from './tools.js';
import { updatePayoutIbanTool } from './tools.js';

const client = createTaacClient<BillingToolMap>('/api/taac');
const descriptor = toUiFormDescriptor(updatePayoutIbanTool);
const controller = createTypedToolFormController<BillingToolMap, 'billing.update_payout_iban'>({
  tool: updatePayoutIbanTool,
  runtime: client,
});

export const taacThemeStylesheet = toTaacThemeCssVars(PRESET_THEMES.neutral);

export function PayoutEditor() {
  return (
    <ToolActionFlow
      controller={controller}
      descriptor={descriptor}
      theme={PRESET_THEMES.neutral}
      locale="en"
      onComplete={(receipt) => console.log('Applied:', receipt.outputHash)}
      onReturnToEdit={(values) => console.log('Editing preserved values:', values)}
    />
  );
}

export function AuditTable({ data }: { data: unknown }) {
  return (
    <ToolOutputView
      descriptor={{
        kind: 'table',
        title: 'Recent Payout Changes',
        titleAr: 'التعديلات الأخيرة',
        columns: [
          { key: 'accountId', label: 'Account' },
          { key: 'iban', label: 'IBAN', isPii: true, piiCategory: 'saudi_iban', mono: true },
        ],
      }}
      data={data}
    />
  );
}
```

### 2. SolidJS 1.9 Workflow (`@j-tech-sa/taac-ui/solid` + Node SSR `renderToString`)

Configure `tsconfig.json` so TypeScript resolves SolidJS client & SSR JSX cleanly through `@j-tech-sa/taac-ui/solid/jsx-runtime` (or use the per-file `/** @jsxImportSource @j-tech-sa/taac-ui/solid */` pragma shown below):

```json
{
  "compilerOptions": {
    "jsx": "react-jsx",
    "jsxImportSource": "@j-tech-sa/taac-ui/solid"
  }
}
```

```tsx
/** @jsxImportSource @j-tech-sa/taac-ui/solid */
import { renderToString } from 'solid-js/web';
import {
  toUiFormDescriptor,
  createTypedToolFormController,
  ToolActionFlow,
  PRESET_THEMES,
} from '@j-tech-sa/taac-ui/solid';
import { createTaacClient } from '@j-tech-sa/taac-http/client';
import type { BillingToolMap } from './tools.js';
import { updatePayoutIbanTool } from './tools.js';

const client = createTaacClient<BillingToolMap>('/api/taac');
const descriptor = toUiFormDescriptor(updatePayoutIbanTool);
const controller = createTypedToolFormController<BillingToolMap, 'billing.update_payout_iban'>({
  tool: updatePayoutIbanTool,
  runtime: client,
});

export function SolidPayoutEditor() {
  return (
    <ToolActionFlow
      controller={controller}
      descriptor={descriptor}
      theme={PRESET_THEMES['neutral-dark']}
      locale="ar"
      dir="rtl"
    />
  );
}

// Pure Node SSR (0 DOM globals required)
export function renderSolidPayoutEditorHtml(): string {
  return renderToString(() => <SolidPayoutEditor />);
}
```

### 3. Headless Revision Loop (`@j-tech-sa/taac-ui/headless`)

```ts
import { createToolFormController } from '@j-tech-sa/taac-ui/headless';
import { createTaacClient } from '@j-tech-sa/taac-http/client';
import type { BillingToolMap } from './tools.js';
import { updatePayoutIbanTool } from './tools.js';

const client = createTaacClient<BillingToolMap>('/api/taac');
const controller = createToolFormController({ tool: updatePayoutIbanTool, runtime: client });

export async function runHeadlessReview() {
  await controller.dryRun();
  // Return to form without clearing edited fields:
  controller.returnToEdit();
  // Or emit Saudi PDPL-scrubbed feedback for an AI caller:
  const feedback = controller.rejectPreview({
    reason: 'Account IBAN belongs to a different branch',
    adjustments: [{ field: 'iban', note: 'Verify branch IBAN' }],
    recipient: 'ai',
  });
  return feedback;
}
```

---

## License & Repository

Licensed under **`Apache-2.0`** ([`./LICENSE`](./LICENSE) · [`./NOTICE`](./NOTICE)). Built in Saudi Arabia by **`J-Tech`** (`https://github.com/J-Tech-sa/J-TaaC`).
