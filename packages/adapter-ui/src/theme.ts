// SPDX-License-Identifier: Apache-2.0
/**
 * @j-tech-sa/taac-ui — Brand-Neutral Default Theme, Presets & J-Design CSS Bridge
 *
 * Visual Token Contract:
 * - Ships brand-neutral `NEUTRAL_THEME` (`DEFAULT_TAAC_THEME`) out of the box
 *   with clean 70/20/10 hierarchy, WCAG AA contrast, and offline system fonts.
 * - Preserves `JTECH_THEME` and `JTECH_CSS_VARS` strictly as an opt-in preset.
 * - Emits `--taac-*` CSS custom properties reading `var(--jd-*, <fallback>)` so
 *   `@j-tech/design` (`J-Design`) surfaces inherit seamlessly with 0 coupling.
 * - 0 external CDN calls. 0 purple gradients or rainbow bloat.
 */

/** Visual badge colors and bilingual labels for a single dry-run risk level. */
export interface TaacRiskBadgeStyle {
  readonly background: string;
  readonly color: string;
  readonly border: string;
  readonly labelEn: string;
  readonly labelAr: string;
}

/** Complete color, typography, risk badge, and optional CSS variable bridge definition for Auto-UI themes. */
export interface TaacUiTheme {
  readonly colors: {
    readonly neutralVoidDark: string;
    readonly neutralDeepVoid: string;
    readonly slateSurface: string;
    readonly slateBorder: string;
    readonly slateBorderHover: string;
    readonly slateTextMuted: string;
    readonly slateTextSecondary: string;
    readonly slateTextPrimary: string;
    readonly signalCyan: string;
    readonly signalBlue: string;
    readonly statusSuccess: string;
    readonly statusWarning: string;
    readonly statusError: string;
    readonly statusInfo: string;
  };
  readonly fonts: {
    readonly ui: string;
    readonly mono: string;
  };
  readonly riskBadges: {
    readonly low: TaacRiskBadgeStyle;
    readonly medium: TaacRiskBadgeStyle;
    readonly high: TaacRiskBadgeStyle;
    readonly critical: TaacRiskBadgeStyle;
  };
  readonly cssVars?: string | undefined;
}

const NEUTRAL_UI_FONT =
  "system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Noto Sans Arabic', sans-serif";
const NEUTRAL_MONO_FONT =
  "ui-monospace, 'SFMono-Regular', Menlo, Monaco, Consolas, 'Liberation Mono', monospace";

/**
 * Brand-neutral light 70/20/10 default theme for open-source adopters.
 * Guaranteed WCAG AA text (>= 4.5:1) and border (>= 3.0:1) contrast with 0 CDN calls.
 */
export const NEUTRAL_THEME: TaacUiTheme = {
  colors: {
    neutralVoidDark: '#F8FAFC',
    neutralDeepVoid: '#F1F5F9',
    slateSurface: '#FFFFFF',
    slateBorder: '#64748B',
    slateBorderHover: '#475569',
    slateTextMuted: '#475569',
    slateTextSecondary: '#334155',
    slateTextPrimary: '#0F172A',
    signalCyan: '#2563EB',
    signalBlue: '#1D4ED8',
    statusSuccess: '#15803D',
    statusWarning: '#B45309',
    statusError: '#B91C1C',
    statusInfo: '#1D4ED8',
  },
  fonts: {
    ui: NEUTRAL_UI_FONT,
    mono: NEUTRAL_MONO_FONT,
  },
  riskBadges: {
    low: {
      background: '#F0FDF4',
      color: '#15803D',
      border: '#15803D',
      labelEn: 'Low Risk',
      labelAr: 'مخاطر منخفضة',
    },
    medium: {
      background: '#FFFBEB',
      color: '#B45309',
      border: '#B45309',
      labelEn: 'Medium Risk',
      labelAr: 'مخاطر متوسطة',
    },
    high: {
      background: '#FFF7ED',
      color: '#C2410C',
      border: '#C2410C',
      labelEn: 'High Risk',
      labelAr: 'مخاطر عالية',
    },
    critical: {
      background: '#FEF2F2',
      color: '#B91C1C',
      border: '#B91C1C',
      labelEn: 'Critical Risk',
      labelAr: 'مخاطر حرجة',
    },
  },
};

/**
 * Brand-neutral dark 70/20/10 preset theme.
 */
export const NEUTRAL_DARK_THEME: TaacUiTheme = {
  colors: {
    neutralVoidDark: '#0F172A',
    neutralDeepVoid: '#131C2E',
    slateSurface: '#1E293B',
    slateBorder: '#78879B',
    slateBorderHover: '#94A3B8',
    slateTextMuted: '#94A3B8',
    slateTextSecondary: '#CBD5E1',
    slateTextPrimary: '#F8FAFC',
    signalCyan: '#60A5FA',
    signalBlue: '#93C5FD',
    statusSuccess: '#4ADE80',
    statusWarning: '#FBBF24',
    statusError: '#FCA5A5',
    statusInfo: '#60A5FA',
  },
  fonts: {
    ui: NEUTRAL_UI_FONT,
    mono: NEUTRAL_MONO_FONT,
  },
  riskBadges: {
    low: {
      background: 'rgba(74, 222, 128, 0.14)',
      color: '#4ADE80',
      border: 'rgba(74, 222, 128, 0.55)',
      labelEn: 'Low Risk',
      labelAr: 'مخاطر منخفضة',
    },
    medium: {
      background: 'rgba(251, 191, 36, 0.14)',
      color: '#FBBF24',
      border: 'rgba(251, 191, 36, 0.55)',
      labelEn: 'Medium Risk',
      labelAr: 'مخاطر متوسطة',
    },
    high: {
      background: 'rgba(251, 146, 60, 0.14)',
      color: '#FB923C',
      border: 'rgba(251, 146, 60, 0.55)',
      labelEn: 'High Risk',
      labelAr: 'مخاطر عالية',
    },
    critical: {
      background: 'rgba(252, 165, 165, 0.14)',
      color: '#FCA5A5',
      border: 'rgba(252, 165, 165, 0.55)',
      labelEn: 'Critical Risk',
      labelAr: 'مخاطر حرجة',
    },
  },
};

/**
 * Opt-in J-Tech Alexandria Dark Glass 70/20/10 preset theme.
 * Opt-in J-Tech Alexandria Dark Glass 70/20/10 visual token preset.
 */
export const JTECH_THEME = {
  colors: {
    // 70% Neutral Ground
    neutralVoidDark: '#05070D',
    neutralDeepVoid: '#070B14',

    // 20% Supporting Structure
    slateSurface: '#0B1017',
    slateBorder: '#64748B',
    slateBorderHover: '#7E90A4',
    slateTextMuted: '#94A3B8',
    slateTextSecondary: '#BDCBD6',
    slateTextPrimary: '#EAF2F7',

    // 10% High-Leverage Signal
    signalCyan: '#09C4FD',
    signalBlue: '#38BDF8',

    // Status Colors
    statusSuccess: '#46B890',
    statusWarning: '#E8B84A',
    statusError: '#F47070',
    statusInfo: '#22A7E0',
  },

  fonts: {
    ui: "'Alexandria', system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', 'Noto Sans Arabic', sans-serif",
    mono: "'JetBrains Mono', 'Alexandria', ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
  },

  riskBadges: {
    low: {
      background: 'rgba(70, 184, 144, 0.12)',
      color: '#46B890',
      border: 'rgba(70, 184, 144, 0.55)',
      labelEn: 'Low Risk',
      labelAr: 'مخاطر منخفضة',
    },
    medium: {
      background: 'rgba(232, 184, 74, 0.12)',
      color: '#E8B84A',
      border: 'rgba(232, 184, 74, 0.55)',
      labelEn: 'Medium Risk',
      labelAr: 'مخاطر متوسطة',
    },
    high: {
      background: 'rgba(245, 158, 11, 0.14)',
      color: '#F59E0B',
      border: 'rgba(245, 158, 11, 0.55)',
      labelEn: 'High Risk',
      labelAr: 'مخاطر عالية',
    },
    critical: {
      background: 'rgba(244, 112, 112, 0.14)',
      color: '#F47070',
      border: 'rgba(244, 112, 112, 0.55)',
      labelEn: 'Critical Risk',
      labelAr: 'مخاطر حرجة',
    },
  },
} as const;

/**
 * Opt-in J-Tech Light Mode preset matching 09-J-TECH-THEME-AND-DESIGN-SYSTEM.md.
 */
export const JTECH_LIGHT_THEME = {
  colors: {
    // 70% Neutral Ground
    neutralVoidDark: '#FFFFFF',
    neutralDeepVoid: '#F8FAFC',

    // 20% Supporting Structure
    slateSurface: '#F8FAFC',
    slateBorder: '#64748B',
    slateBorderHover: '#475569',
    slateTextMuted: '#475569',
    slateTextSecondary: '#334155',
    slateTextPrimary: '#0F172A',

    // 10% High-Leverage Signal
    signalCyan: '#0369A1',
    signalBlue: '#0369A1',

    // Status Colors
    statusSuccess: '#15803D',
    statusWarning: '#B45309',
    statusError: '#B91C1C',
    statusInfo: '#0369A1',
  },

  fonts: {
    ui: "'Alexandria', system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', 'Noto Sans Arabic', sans-serif",
    mono: "'JetBrains Mono', 'Alexandria', ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
  },

  riskBadges: {
    low: {
      background: '#F0FDF4',
      color: '#15803D',
      border: '#15803D',
      labelEn: 'Low Risk',
      labelAr: 'مخاطر منخفضة',
    },
    medium: {
      background: '#FFFBEB',
      color: '#B45309',
      border: '#B45309',
      labelEn: 'Medium Risk',
      labelAr: 'مخاطر متوسطة',
    },
    high: {
      background: '#FFF7ED',
      color: '#B45309',
      border: '#B45309',
      labelEn: 'High Risk',
      labelAr: 'مخاطر عالية',
    },
    critical: {
      background: '#FEF2F2',
      color: '#B91C1C',
      border: '#B91C1C',
      labelEn: 'Critical Risk',
      labelAr: 'مخاطر حرجة',
    },
  },
} as const;

/** Type of the opt-in J-Tech Alexandria Dark Glass preset theme (`JTECH_THEME`). */
export type JTechTheme = typeof JTECH_THEME;

/** Type of the opt-in J-Tech light mode preset theme (`JTECH_LIGHT_THEME`). */
export type JTechLightTheme = typeof JTECH_LIGHT_THEME;

/** Brand-neutral light default theme used when no explicit `theme` prop is provided. */
export const DEFAULT_TAAC_THEME: TaacUiTheme = NEUTRAL_THEME;

/** Registry of built-in brand-neutral and opt-in J-Tech theme presets. */
export const PRESET_THEMES = {
  neutral: NEUTRAL_THEME,
  'neutral-dark': NEUTRAL_DARK_THEME,
  jtech: JTECH_THEME,
  'jtech-light': JTECH_LIGHT_THEME,
} as const satisfies Record<string, TaacUiTheme>;

/** Union of built-in preset theme identifiers accepted by `PRESET_THEMES`. */
export type TaacPresetThemeId = keyof typeof PRESET_THEMES;

function hexContrastRatio(hexA: string, hexB: string): number | null {
  const lum = (rawHex: string): number | null => {
    const m = /^#?([0-9a-f]{6})$/i.exec(rawHex.trim());
    if (!m) return null;
    const n = parseInt(m[1]!, 16);
    const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((val) => {
      const s = val / 255;
      return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
  };
  const la = lum(hexA);
  const lb = lum(hexB);
  if (la === null || lb === null) return null;
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/**
 * Sanitizes a single CSS color/font/token value before interpolating it into CSS text or custom properties.
 * Rejects `;`, `{`, `}`, `<`, `>`, `\`, CSS block-comment tokens, NUL, CR, LF, `url(`, `expression(`,
 * `image-set(`, `src(`, `@import`, `http:`/`https:`, unclosed quotes, and unbalanced parentheses.
 */
export function sanitizeCssTokenValue(value: string, fallback: string): string {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim();
  if (!trimmed) return fallback;
  if (
    /[;{}<>\\\u0000\r\n]/.test(trimmed) ||
    trimmed.includes('/*') ||
    trimmed.includes('*/') ||
    /url\s*\(|expression\s*\(|image-set\s*\(|(?:^|[^A-Za-z0-9_-])src\s*\(|@import|https?:/i.test(
      trimmed
    )
  ) {
    return fallback;
  }
  let quote: '' | "'" | '"' = '';
  let parenDepth = 0;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i]!;
    if (quote !== '') {
      if (ch === quote) quote = '';
    } else if (ch === "'" || ch === '"') {
      quote = ch;
    } else if (ch === '(') {
      parenDepth += 1;
    } else if (ch === ')') {
      parenDepth -= 1;
      if (parenDepth < 0) return fallback;
    }
  }
  if (quote !== '' || parenDepth !== 0) {
    return fallback;
  }
  return trimmed;
}

function sanitizeThemeForCss(theme: TaacUiTheme): TaacUiTheme {
  const fb = NEUTRAL_THEME;
  const c = theme?.colors ?? fb.colors;
  const f = theme?.fonts ?? fb.fonts;
  const rb = theme?.riskBadges ?? fb.riskBadges;
  const cleanBadge = (
    badge: TaacRiskBadgeStyle | undefined,
    defBadge: TaacRiskBadgeStyle
  ): TaacRiskBadgeStyle => ({
    background: sanitizeCssTokenValue(badge?.background ?? defBadge.background, defBadge.background),
    color: sanitizeCssTokenValue(badge?.color ?? defBadge.color, defBadge.color),
    border: sanitizeCssTokenValue(badge?.border ?? defBadge.border, defBadge.border),
    labelEn: badge?.labelEn ?? defBadge.labelEn,
    labelAr: badge?.labelAr ?? defBadge.labelAr,
  });
  return {
    colors: {
      neutralVoidDark: sanitizeCssTokenValue(c.neutralVoidDark, fb.colors.neutralVoidDark),
      neutralDeepVoid: sanitizeCssTokenValue(c.neutralDeepVoid, fb.colors.neutralDeepVoid),
      slateSurface: sanitizeCssTokenValue(c.slateSurface, fb.colors.slateSurface),
      slateBorder: sanitizeCssTokenValue(c.slateBorder, fb.colors.slateBorder),
      slateBorderHover: sanitizeCssTokenValue(c.slateBorderHover, fb.colors.slateBorderHover),
      slateTextMuted: sanitizeCssTokenValue(c.slateTextMuted, fb.colors.slateTextMuted),
      slateTextSecondary: sanitizeCssTokenValue(c.slateTextSecondary, fb.colors.slateTextSecondary),
      slateTextPrimary: sanitizeCssTokenValue(c.slateTextPrimary, fb.colors.slateTextPrimary),
      signalCyan: sanitizeCssTokenValue(c.signalCyan, fb.colors.signalCyan),
      signalBlue: sanitizeCssTokenValue(c.signalBlue, fb.colors.signalBlue),
      statusSuccess: sanitizeCssTokenValue(c.statusSuccess, fb.colors.statusSuccess),
      statusWarning: sanitizeCssTokenValue(c.statusWarning, fb.colors.statusWarning),
      statusError: sanitizeCssTokenValue(c.statusError, fb.colors.statusError),
      statusInfo: sanitizeCssTokenValue(c.statusInfo, fb.colors.statusInfo),
    },
    fonts: {
      ui: sanitizeCssTokenValue(f.ui, fb.fonts.ui),
      mono: sanitizeCssTokenValue(f.mono, fb.fonts.mono),
    },
    riskBadges: {
      low: cleanBadge(rb.low, fb.riskBadges.low),
      medium: cleanBadge(rb.medium, fb.riskBadges.medium),
      high: cleanBadge(rb.high, fb.riskBadges.high),
      critical: cleanBadge(rb.critical, fb.riskBadges.critical),
    },
    ...(theme?.cssVars !== undefined ? { cssVars: theme.cssVars } : {}),
  };
}

function extractCssVarAccentFg(cssVars?: string): string | null {
  if (!cssVars) return null;
  const m = /--taac-accent-fg\s*:\s*(?:var\(\s*--jd-accent-fg\s*,\s*)?(#[0-9a-f]{6})\s*\)?/i.exec(
    cssVars
  );
  return m?.[1] ?? null;
}

function isCssWhitespaceChar(ch: string): boolean {
  const code = ch.charCodeAt(0);
  if (code === 0x20 || code === 0x09 || code === 0x0d || code === 0x0a || code === 0x0b || code === 0x0c) {
    return true;
  }
  if (code < 0x80) {
    return false;
  }
  return ch.trim().length === 0;
}

function isCssVarKeyCode(code: number): boolean {
  return (
    (code >= 0x41 && code <= 0x5a) || // A-Z
    (code >= 0x61 && code <= 0x7a) || // a-z
    (code >= 0x30 && code <= 0x39) || // 0-9
    code === 0x2d // -
  );
}

function parseBridgeCssVarDeclarations(cssVars?: string): Record<string, string> {
  if (!cssVars) return {};
  const out: Record<string, string> = {};
  const len = cssVars.length;
  let i = 0;

  while (i < len) {
    const idx = cssVars.indexOf('--', i);
    if (idx === -1) break;

    if (idx > 0) {
      const prev = cssVars[idx - 1]!;
      if (prev !== ';' && prev !== '{' && !isCssWhitespaceChar(prev)) {
        i = idx + 2;
        continue;
      }
    }

    if (idx + 7 >= len || cssVars.slice(idx, idx + 7).toLowerCase() !== '--taac-') {
      i = idx + 2;
      continue;
    }

    let keyEnd = idx + 7;
    while (keyEnd < len && isCssVarKeyCode(cssVars.charCodeAt(keyEnd))) {
      keyEnd++;
    }
    if (keyEnd === idx + 7) {
      i = idx + 7;
      continue;
    }

    const key = cssVars.slice(idx, keyEnd);
    let p = keyEnd;
    while (p < len && isCssWhitespaceChar(cssVars[p]!)) {
      p++;
    }
    if (p >= len || cssVars.charCodeAt(p) !== 0x3a) {
      i = p;
      continue;
    }
    p++; // skip ':'
    while (p < len && isCssWhitespaceChar(cssVars[p]!)) {
      p++;
    }
    // If the next token starts another `--taac-` custom property declaration (e.g.
    // malformed `--taac-bg:   \n--taac-text-primary: var(--jd-text, #111);` or
    // inline `--taac-a: --taac-b: var(--jd-b, #000);`), rewind to `p` so the
    // following declaration is parsed cleanly instead of being swallowed.
    if (p + 7 < len && cssVars.slice(p, p + 7).toLowerCase() === '--taac-') {
      i = p;
      continue;
    }

    const valStart = p;
    let valEnd = valStart;
    while (valEnd < len) {
      const c = cssVars.charCodeAt(valEnd);
      if (
        c === 0x3b || // ;
        c === 0x7b || // {
        c === 0x7d || // }
        c === 0x3c || // <
        c === 0x3e || // >
        c === 0x00 ||
        c === 0x0d ||
        c === 0x0a
      ) {
        break;
      }
      valEnd++;
    }

    if (valEnd < len && cssVars.charCodeAt(valEnd) === 0x3b && valEnd > valStart) {
      const val = cssVars.slice(valStart, valEnd).trim();
      if (
        val &&
        !val.includes(':') &&
        !/url\s*\(|expression\s*\(|@import/i.test(val) &&
        val.includes('var(--jd-')
      ) {
        out[key] = val;
      }
      i = valEnd + 1;
    } else {
      i = valEnd < len ? valEnd + 1 : len;
    }
  }

  return out;
}

function resolvePrimaryAccentForeground(theme: TaacUiTheme): string {
  const fromCssVars = extractCssVarAccentFg(theme.cssVars);
  if (fromCssVars) return sanitizeCssTokenValue(fromCssVars, '#0F172A');
  // Canonical J-Tech Light Mode uses #FFFFFF Ink-on-Cyan over #0369A1 (09-J-TECH §2, 5.93:1 AA)
  if (
    theme.colors.neutralVoidDark.toUpperCase() === '#FFFFFF' &&
    theme.colors.signalCyan.toUpperCase() === '#0369A1'
  ) {
    return '#FFFFFF';
  }
  const darkInk = theme.colors.neutralVoidDark.toUpperCase() === '#05070D' ? '#04222E' : '#0F172A';
  const crWhite = hexContrastRatio('#FFFFFF', theme.colors.signalCyan);
  const crDark = hexContrastRatio(darkInk, theme.colors.signalCyan);
  if (crWhite === null || crDark === null) return sanitizeCssTokenValue(theme.colors.neutralVoidDark, '#0F172A');
  return crWhite >= crDark ? '#FFFFFF' : darkInk;
}

/**
 * Emits `--taac-*` CSS custom properties with `var(--jd-*, <fallback>)` bindings
 * so `@j-tech-sa/taac-ui` surfaces inherit `J-Design` tokens automatically with 0 coupling.
 */
export function toTaacThemeCssVars(theme: TaacUiTheme = DEFAULT_TAAC_THEME): string {
  const safe = sanitizeThemeForCss(theme);
  const c = safe.colors;
  const accentFg = sanitizeCssTokenValue(resolvePrimaryAccentForeground(safe), '#0F172A');
  const isJtechDarkGround = c.neutralVoidDark.toUpperCase() === '#05070D';
  const isJtechLight =
    c.neutralVoidDark.toUpperCase() === '#FFFFFF' &&
    (c.signalCyan.toUpperCase() === '#0369A1' || c.signalCyan.toUpperCase() === '#0284C7');
  const surfaceCardFallback = isJtechDarkGround
    ? '#131B2E'
    : isJtechLight
    ? '#FFFFFF'
    : c.slateSurface;
  const jtechGlassVars = isJtechDarkGround
    ? `
  --taac-glass-primary: var(--jd-glass, rgba(11, 16, 23, 0.75));
  --taac-glass-secondary: var(--jd-glass-2, rgba(16, 24, 38, 0.85));
  --taac-glass-dock: rgba(5, 7, 13, 0.85);
  --taac-glass-border: var(--jd-glass-border, rgba(255, 255, 255, 0.08));
  --taac-backdrop-filter: var(--jd-backdrop, blur(16px) saturate(180%));
  --taac-glow-cyan: var(--jd-glow, 0 0 24px -4px rgba(9, 196, 253, 0.35));`
    : isJtechLight
    ? `
  --taac-glass-primary: var(--jd-glass, rgba(255, 255, 255, 0.85));
  --taac-glass-secondary: var(--jd-glass-2, rgba(248, 250, 252, 0.92));
  --taac-glass-dock: rgba(255, 255, 255, 0.92);
  --taac-glass-border: var(--jd-glass-border, rgba(15, 23, 42, 0.08));
  --taac-backdrop-filter: var(--jd-backdrop, blur(16px) saturate(180%));
  --taac-glow-cyan: var(--jd-glow, 0 0 20px -4px rgba(3, 105, 161, 0.22));`
    : '';
  return `:root {
  --taac-bg: var(--jd-bg, ${c.neutralVoidDark});
  --taac-bg-subtle: var(--jd-bg-subtle, ${c.neutralDeepVoid});
  --taac-surface: var(--jd-surface, ${c.slateSurface});
  --taac-surface-card: var(--jd-surface-elevated, ${surfaceCardFallback});
  --taac-border: var(--jd-border, ${c.slateBorder});
  --taac-border-hover: var(--jd-border-strong, ${c.slateBorderHover});
  --taac-text-primary: var(--jd-text, ${c.slateTextPrimary});
  --taac-text-secondary: var(--jd-text-secondary, ${c.slateTextSecondary});
  --taac-text-muted: var(--jd-text-muted, ${c.slateTextMuted});
  --taac-accent: var(--jd-accent, ${c.signalCyan});
  --taac-accent-fg: var(--jd-accent-fg, ${accentFg});
  --taac-accent-subtle: var(--jd-accent-subtle, ${c.neutralDeepVoid});
  --taac-secondary: var(--jd-secondary, ${c.signalBlue});
  --taac-status-success: var(--jd-success, ${c.statusSuccess});
  --taac-status-warning: var(--jd-warning, ${c.statusWarning});
  --taac-status-error: var(--jd-danger, ${c.statusError});
  --taac-status-info: var(--jd-accent, ${c.statusInfo});
  --taac-radius: var(--jd-radius, 8px);
  --taac-target-min: var(--jd-target-min, 44px);
  --taac-font-ui: var(--jd-font-sans, ${safe.fonts.ui});
  --taac-font-mono: var(--jd-font-mono, ${safe.fonts.mono});
  --taac-bg-void-dark: var(--taac-bg);
  --taac-bg-deep-void: var(--taac-bg-subtle);
  --taac-surface-slate: var(--taac-surface);
  --taac-border-slate: var(--taac-border);
  --taac-signal-cyan: var(--taac-accent);
  --taac-signal-blue: var(--taac-secondary);${jtechGlassVars}
}

:focus-visible {
  outline: 2px solid var(--taac-accent, #2563EB);
  outline-offset: 2px;
}

[dir="rtl"] :is(.tracking-tight, .tracking-wide, .tracking-wider, .tracking-widest):not([dir="ltr"]) {
  letter-spacing: normal;
}

[dir="rtl"] pre,
[dir="rtl"] code {
  direction: ltr;
  unicode-bidi: isolate;
}

[dir="rtl"] pre {
  text-align: left;
}`;
}

/** Precompiled CSS custom property stylesheet for the default brand-neutral theme (`DEFAULT_TAAC_THEME`). */
export const DEFAULT_TAAC_CSS_VARS = toTaacThemeCssVars(DEFAULT_TAAC_THEME);

/** CSS custom property mapping for opt-in J-Tech Alexandria Dark Glass preset styling */
export const JTECH_CSS_VARS = `
:root {
  --font-sans: 'Alexandria', system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', 'Noto Sans Arabic', sans-serif;
  --font-mono: 'JetBrains Mono', 'Alexandria', ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;

  --brand-void: #05070D;
  --brand-panel: #0B1017;
  --brand-hairline: #64748B;
  --brand-text-primary: #EAF2F7;
  --brand-text-secondary: #BDCBD6;
  --brand-text-muted: #94A3B8;
  --brand-quantum-cyan: #09C4FD;
  --brand-signal-blue: #38BDF8;
  --brand-ink-on-cyan: #04222E;
  --brand-success: #46B890;
  --brand-warning: #E8B84A;
  --brand-error: #F47070;
  --brand-info: #22A7E0;
  --brand-change: #4FD4FE;
  --brand-alexandria-gold: #F59E0B;

  --color-bg-canvas: #05070D;
  --color-bg-deep: #070B14;
  --color-bg-surface: #0B0F19;
  --color-bg-card: #131B2E;
  --color-bg-card-hover: #17223B;
  --color-border-muted: #1E293B;
  --color-border-active: #7E90A4;

  --surface-glass-primary: rgba(11, 16, 23, 0.75);
  --surface-glass-secondary: rgba(16, 24, 38, 0.85);
  --surface-glass-dock: rgba(5, 7, 13, 0.85);
  --glass-backdrop-filter: blur(16px) saturate(180%);
  --border-glass-subtle: rgba(255, 255, 255, 0.08);
  --border-glass-medium: rgba(255, 255, 255, 0.16);
  --border-glass-strong: rgba(255, 255, 255, 0.24);
  --border-glass-focus: rgba(9, 196, 253, 0.45);
  --shadow-cyan-glow: 0 0 24px -4px rgba(9, 196, 253, 0.35);
  --target-min: 44px;

  --taac-bg: #05070D;
  --taac-bg-subtle: #070B14;
  --taac-surface: #0B1017;
  --taac-surface-card: #131B2E;
  --taac-border: #64748B;
  --taac-border-hover: #7E90A4;
  --taac-text-muted: #94A3B8;
  --taac-text-secondary: #BDCBD6;
  --taac-text-primary: #EAF2F7;
  --taac-accent: #09C4FD;
  --taac-accent-fg: #04222E;
  --taac-accent-subtle: #0D1E2E;
  --taac-secondary: #38BDF8;
  --taac-status-success: #46B890;
  --taac-status-warning: #E8B84A;
  --taac-status-error: #F47070;
  --taac-status-info: #22A7E0;
  --taac-radius: 8px;
  --taac-target-min: 44px;
  --taac-glass-primary: rgba(11, 16, 23, 0.75);
  --taac-glass-secondary: rgba(16, 24, 38, 0.85);
  --taac-glass-dock: rgba(5, 7, 13, 0.85);
  --taac-glass-border: rgba(255, 255, 255, 0.08);
  --taac-backdrop-filter: blur(16px) saturate(180%);
  --taac-glow-cyan: 0 0 24px -4px rgba(9, 196, 253, 0.35);

  --taac-bg-void-dark: #05070D;
  --taac-bg-deep-void: #070B14;
  --taac-surface-slate: #0B1017;
  --taac-border-slate: #64748B;
  --taac-signal-cyan: #09C4FD;
  --taac-signal-blue: #38BDF8;
  --taac-font-ui: 'Alexandria', system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', 'Noto Sans Arabic', sans-serif;
  --taac-font-mono: 'JetBrains Mono', 'Alexandria', ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
}

:root[data-theme="light"], .light {
  --brand-void: #FFFFFF;
  --brand-panel: #F8FAFC;
  --brand-hairline: #64748B;
  --brand-text-primary: #0F172A;
  --brand-text-secondary: #334155;
  --brand-text-muted: #475569;
  --brand-quantum-cyan: #0369A1;
  --brand-signal-blue: #0369A1;
  --brand-ink-on-cyan: #FFFFFF;
  --brand-success: #15803D;
  --brand-warning: #B45309;
  --brand-error: #B91C1C;
  --brand-info: #0369A1;

  --color-bg-canvas: #FFFFFF;
  --color-bg-deep: #F8FAFC;
  --color-bg-surface: #F8FAFC;
  --color-bg-card: #FFFFFF;
  --color-bg-card-hover: #F1F5F9;
  --color-border-muted: #64748B;
  --color-border-active: #475569;

  --surface-glass-primary: rgba(255, 255, 255, 0.85);
  --surface-glass-secondary: rgba(248, 250, 252, 0.92);
  --surface-glass-dock: rgba(255, 255, 255, 0.92);
  --border-glass-subtle: rgba(15, 23, 42, 0.08);
  --border-glass-medium: rgba(15, 23, 42, 0.16);
  --border-glass-strong: rgba(15, 23, 42, 0.24);
  --border-glass-focus: rgba(3, 105, 161, 0.45);
  --shadow-cyan-glow: 0 0 20px -4px rgba(3, 105, 161, 0.22);

  --taac-bg: #FFFFFF;
  --taac-bg-subtle: #F8FAFC;
  --taac-surface: #F8FAFC;
  --taac-surface-card: #FFFFFF;
  --taac-border: #64748B;
  --taac-border-hover: #475569;
  --taac-text-muted: #475569;
  --taac-text-secondary: #334155;
  --taac-text-primary: #0F172A;
  --taac-accent: #0369A1;
  --taac-accent-fg: #FFFFFF;
  --taac-accent-subtle: #E0F2FE;
  --taac-secondary: #0369A1;
  --taac-status-success: #15803D;
  --taac-status-warning: #B45309;
  --taac-status-error: #B91C1C;
  --taac-status-info: #0369A1;
  --taac-glass-primary: rgba(255, 255, 255, 0.85);
  --taac-glass-secondary: rgba(248, 250, 252, 0.92);
  --taac-glass-dock: rgba(255, 255, 255, 0.92);
  --taac-glass-border: rgba(15, 23, 42, 0.08);
  --taac-glow-cyan: 0 0 20px -4px rgba(3, 105, 161, 0.22);

  --taac-bg-void-dark: #FFFFFF;
  --taac-bg-deep-void: #F8FAFC;
  --taac-surface-slate: #F8FAFC;
  --taac-border-slate: #64748B;
  --taac-signal-cyan: #0369A1;
  --taac-signal-blue: #0369A1;
}

:focus-visible {
  outline: 2px solid var(--taac-accent, #09C4FD);
  outline-offset: 2px;
}

[dir="rtl"] :is(.tracking-tight, .tracking-wide, .tracking-wider, .tracking-widest):not([dir="ltr"]) {
  letter-spacing: normal;
}

[dir="rtl"] pre,
[dir="rtl"] code {
  direction: ltr;
  unicode-bidi: isolate;
}

[dir="rtl"] pre {
  text-align: left;
}
`;

/** Resolved CSS variable expressions and fallback values consumed by React and SolidJS components. */
export interface TaacComponentStyleTokens {
  readonly theme: TaacUiTheme;
  readonly bg: string;
  readonly bgSubtle: string;
  readonly surface: string;
  readonly surfaceCard: string;
  readonly border: string;
  readonly borderHover: string;
  readonly textPrimary: string;
  readonly textSecondary: string;
  readonly textMuted: string;
  readonly accent: string;
  readonly accentFg: string;
  readonly accentSubtle: string;
  readonly secondary: string;
  readonly statusSuccess: string;
  readonly statusWarning: string;
  readonly statusError: string;
  readonly statusInfo: string;
  readonly radius: string;
  readonly targetMin: string;
  readonly backdropFilter: string;
  readonly glow: string;
  readonly badgeSuccessBg: string;
  readonly badgeWarningBg: string;
  readonly badgeErrorBg: string;
  readonly badgeInfoBg: string;
  readonly fontUi: string;
  readonly fontMono: string;
  readonly rootCssVarOverrides: Readonly<Record<string, string>>;
}

/**
 * Resolves CSS variable expressions for React & Solid components.
 * When `explicitTheme` is omitted, reads `--jd-*` first, then `--taac-*`,
 * falling back to `NEUTRAL_THEME` for brand-neutral zero-config rendering.
 */
export function resolveComponentStyleTokens(explicitTheme?: TaacUiTheme): TaacComponentStyleTokens {
  const theme = sanitizeThemeForCss(explicitTheme ?? DEFAULT_TAAC_THEME);
  const c = theme.colors;
  const accentFg = sanitizeCssTokenValue(resolvePrimaryAccentForeground(theme), '#0F172A');
  const bridgeCssDecls = explicitTheme ? parseBridgeCssVarDeclarations(explicitTheme.cssVars) : {};
  const hasJdBridgeVars = Object.keys(bridgeCssDecls).length > 0;
  const v = (jdName: string | null, taacName: string, fallback: string): string =>
    explicitTheme === undefined && jdName
      ? `var(${jdName}, var(${taacName}, ${fallback}))`
      : `var(${taacName}, ${fallback})`;

  const rootCssVarOverrides: Record<string, string> =
    explicitTheme === undefined
      ? {}
      : {
          '--taac-bg': c.neutralVoidDark,
          '--taac-bg-subtle': c.neutralDeepVoid,
          '--taac-surface': c.slateSurface,
          '--taac-surface-card': c.slateSurface,
          '--taac-border': c.slateBorder,
          '--taac-border-hover': c.slateBorderHover,
          '--taac-text-primary': c.slateTextPrimary,
          '--taac-text-secondary': c.slateTextSecondary,
          '--taac-text-muted': c.slateTextMuted,
          '--taac-accent': c.signalCyan,
          '--taac-accent-fg': accentFg,
          '--taac-accent-subtle': c.neutralDeepVoid,
          '--taac-secondary': c.signalBlue,
          '--taac-status-success': c.statusSuccess,
          '--taac-status-warning': c.statusWarning,
          '--taac-status-error': c.statusError,
          '--taac-status-info': c.statusInfo,
          '--taac-target-min': '44px',
          '--taac-font-ui': theme.fonts.ui,
          '--taac-font-mono': theme.fonts.mono,
          ...bridgeCssDecls,
        };

  return {
    theme,
    bg: v('--jd-bg', '--taac-bg', c.neutralVoidDark),
    bgSubtle: v('--jd-bg-subtle', '--taac-bg-subtle', c.neutralDeepVoid),
    surface: v('--jd-surface', '--taac-surface', c.slateSurface),
    surfaceCard:
      explicitTheme === undefined || hasJdBridgeVars
        ? 'var(--jd-surface-elevated, var(--taac-surface-card, ' + c.slateSurface + '))'
        : `var(--taac-surface-card, ${c.slateSurface})`,
    border: v('--jd-border', '--taac-border', c.slateBorder),
    borderHover: v('--jd-border-strong', '--taac-border-hover', c.slateBorderHover),
    textPrimary: v('--jd-text', '--taac-text-primary', c.slateTextPrimary),
    textSecondary: v('--jd-text-secondary', '--taac-text-secondary', c.slateTextSecondary),
    textMuted: v('--jd-text-muted', '--taac-text-muted', c.slateTextMuted),
    accent: v('--jd-accent', '--taac-accent', c.signalCyan),
    accentFg: v('--jd-accent-fg', '--taac-accent-fg', accentFg),
    accentSubtle: v('--jd-accent-subtle', '--taac-accent-subtle', c.neutralDeepVoid),
    secondary: v('--jd-secondary', '--taac-secondary', c.signalBlue),
    statusSuccess: v('--jd-success', '--taac-status-success', c.statusSuccess),
    statusWarning: v('--jd-warning', '--taac-status-warning', c.statusWarning),
    statusError: v('--jd-danger', '--taac-status-error', c.statusError),
    statusInfo: v('--jd-accent', '--taac-status-info', c.statusInfo),
    radius: v('--jd-radius', '--taac-radius', '8px'),
    targetMin:
      explicitTheme === undefined || hasJdBridgeVars
        ? 'var(--jd-target-min, var(--taac-target-min, 44px))'
        : 'var(--taac-target-min, 44px)',
    backdropFilter:
      explicitTheme === undefined || hasJdBridgeVars
        ? 'var(--jd-backdrop, var(--taac-backdrop-filter, none))'
        : 'var(--taac-backdrop-filter, none)',
    glow:
      explicitTheme === undefined || hasJdBridgeVars
        ? 'var(--jd-glow, var(--taac-glow-cyan, none))'
        : 'var(--taac-glow-cyan, none)',
    badgeSuccessBg:
      explicitTheme === undefined
        ? `var(--jd-surface-elevated, var(--taac-badge-success-bg, ${theme.riskBadges.low.background}))`
        : theme.riskBadges.low.background,
    badgeWarningBg:
      explicitTheme === undefined
        ? `var(--jd-surface-elevated, var(--taac-badge-warning-bg, ${theme.riskBadges.medium.background}))`
        : theme.riskBadges.medium.background,
    badgeErrorBg:
      explicitTheme === undefined
        ? `var(--jd-surface-elevated, var(--taac-badge-error-bg, ${theme.riskBadges.critical.background}))`
        : theme.riskBadges.critical.background,
    badgeInfoBg:
      explicitTheme === undefined
        ? `var(--jd-surface-elevated, var(--taac-badge-info-bg, ${c.neutralDeepVoid}))`
        : c.neutralDeepVoid,
    fontUi: v('--jd-font-sans', '--taac-font-ui', theme.fonts.ui),
    fontMono: v('--jd-font-mono', '--taac-font-mono', theme.fonts.mono),
    rootCssVarOverrides,
  };
}

/**
 * Static component stylesheet covering all `@j-tech-sa/taac-ui` `.taac-*` classes and
 * `[data-taac-*]` selectors for strict CSP (`style-src 'self'`) class-based rendering.
 * Reads `var(--jd-*, var(--taac-*, <fallback>))` tokens with zero external URLs and zero purple hues.
 */
export const TAAC_UI_COMPONENT_CSS = `
.taac-action-flow,
.taac-action-form,
.taac-form-container,
.taac-diff-card,
.taac-receipt-bar,
.taac-output-view {
  box-sizing: border-box;
  font-family: var(--jd-font-sans, var(--taac-font-ui, ${NEUTRAL_UI_FONT}));
  color: var(--jd-text, var(--taac-text-primary, #0F172A));
  border-radius: var(--jd-radius, var(--taac-radius, 8px));
  width: 100%;
  text-align: start;
}

.taac-action-flow *,
.taac-action-form *,
.taac-diff-card *,
.taac-receipt-bar *,
.taac-output-view * {
  box-sizing: border-box;
}

.taac-action-flow {
  background: var(--jd-bg, var(--taac-bg, #F8FAFC));
  padding: 24px;
  max-width: 720px;
  margin: 0 auto;
}

.taac-action-form,
.taac-form-container,
.taac-diff-card {
  background: var(--jd-surface, var(--taac-surface, #FFFFFF));
  backdrop-filter: var(--jd-backdrop, var(--taac-backdrop-filter, none));
  border: 1px solid var(--jd-border, var(--taac-border, #64748B));
  padding: 24px;
}

.taac-receipt-bar {
  background: var(--jd-surface, var(--taac-surface, #FFFFFF));
  backdrop-filter: var(--jd-backdrop, var(--taac-backdrop-filter, none));
  border: 1px solid var(--jd-success, var(--taac-status-success, #15803D));
  padding: 20px 24px;
}

.taac-receipt-bar[data-taac-undone="true"] {
  border-color: var(--jd-border, var(--taac-border, #64748B));
}

.taac-output-view {
  background: var(--jd-surface, var(--taac-surface, #FFFFFF));
  backdrop-filter: var(--jd-backdrop, var(--taac-backdrop-filter, none));
  border: 1px solid var(--jd-border, var(--taac-border, #64748B));
  padding: 16px;
}

.taac-action-form[data-taac-has-card-slot="true"],
.taac-diff-card[data-taac-has-card-slot="true"],
.taac-receipt-bar[data-taac-has-card-slot="true"],
.taac-output-view[data-taac-has-card-slot="true"] {
  background: transparent;
  backdrop-filter: none;
  border: none;
  padding: 0;
}

.taac-flow-steps {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 24px;
  padding-bottom: 16px;
  border-bottom: 1px solid var(--jd-border, var(--taac-border, #64748B));
}

.taac-flow-step {
  display: flex;
  align-items: center;
  gap: 8px;
}

.taac-flow-step-circle {
  width: 24px;
  height: 24px;
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 12px;
  font-weight: 700;
  background: var(--jd-bg-subtle, var(--taac-bg-subtle, #F1F5F9));
  color: var(--jd-text-muted, var(--taac-text-muted, #475569));
  border: 1px solid var(--jd-border, var(--taac-border, #64748B));
}

.taac-flow-step-circle[data-taac-step-state="active"],
[data-taac-step-state="active"] .taac-flow-step-circle {
  background: var(--jd-accent, var(--taac-accent, #2563EB));
  color: var(--jd-accent-fg, var(--taac-accent-fg, #FFFFFF));
  border-color: var(--jd-accent, var(--taac-accent, #2563EB));
}

.taac-flow-step-circle[data-taac-step-state="completed"],
[data-taac-step-state="completed"] .taac-flow-step-circle {
  background: var(--jd-accent-subtle, var(--taac-accent-subtle, #F1F5F9));
  color: var(--jd-text, var(--taac-text-primary, #0F172A));
  border-color: var(--jd-accent, var(--taac-accent, #2563EB));
}

.taac-flow-step-circle[data-taac-step-state="pending"],
[data-taac-step-state="pending"] .taac-flow-step-circle {
  background: var(--jd-bg-subtle, var(--taac-bg-subtle, #F1F5F9));
  color: var(--jd-text-muted, var(--taac-text-muted, #475569));
  border-color: var(--jd-border, var(--taac-border, #64748B));
}

.taac-flow-step-label {
  font-size: 13px;
  font-weight: 500;
  color: var(--jd-text-muted, var(--taac-text-muted, #475569));
}

.taac-flow-step-label[data-taac-step-state="active"],
[data-taac-step-state="active"] .taac-flow-step-label {
  font-weight: 700;
  color: var(--jd-text, var(--taac-text-primary, #0F172A));
}

.taac-flow-step-label[data-taac-step-state="completed"],
[data-taac-step-state="completed"] .taac-flow-step-label {
  font-weight: 500;
  color: var(--jd-text-secondary, var(--taac-text-secondary, #334155));
}

.taac-flow-step-label[data-taac-step-state="pending"],
[data-taac-step-state="pending"] .taac-flow-step-label {
  font-weight: 500;
  color: var(--jd-text-muted, var(--taac-text-muted, #475569));
}

.taac-flow-step-connector {
  flex: 1;
  height: 2px;
  margin: 0 12px;
  background: var(--jd-border, var(--taac-border, #64748B));
}

.taac-flow-step-connector[data-taac-step-state="completed"],
.taac-flow-step-connector[data-taac-step-state="active"] {
  background: var(--jd-accent, var(--taac-accent, #2563EB));
}

.taac-flow-step-panel {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.taac-flow-reset-row {
  justify-content: flex-end;
  text-align: end;
}

.taac-header {
  margin-bottom: 16px;
}

.taac-diff-header {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  flex-wrap: wrap;
  gap: 12px;
  margin-bottom: 16px;
}

.taac-title {
  margin: 0 0 6px 0;
  font-size: 18px;
  font-weight: 700;
  color: var(--jd-text, var(--taac-text-primary, #0F172A));
}

.taac-output-title {
  margin: 0 0 12px 0;
  font-size: 14px;
  font-weight: 700;
}

.taac-summary {
  margin: 0;
  font-size: 13px;
  line-height: 1.5;
  color: var(--jd-text-secondary, var(--taac-text-secondary, #334155));
}

.taac-error-banner {
  background: var(--jd-badge-error-bg, var(--taac-badge-error-bg, var(--jd-surface-elevated, #FEF2F2)));
  border: 1px solid var(--jd-danger, var(--taac-status-error, #B91C1C));
  color: var(--jd-danger, var(--taac-status-error, #B91C1C));
  padding: 10px 14px;
  border-radius: 6px;
  font-size: 13px;
  margin-bottom: 16px;
}

.taac-fields {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.taac-field-group {
  display: flex;
  flex-direction: column;
}

.taac-label-row {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 6px;
  font-size: 13px;
  font-weight: 600;
  color: var(--jd-text-secondary, var(--taac-text-secondary, #334155));
}

.taac-array-grid .taac-label-row,
.taac-object-fieldset .taac-label-row {
  margin-bottom: 4px;
  font-size: 12px;
}

.taac-label {
  font-size: 13px;
  font-weight: 600;
  color: var(--jd-text-secondary, var(--taac-text-secondary, #334155));
}

.taac-array-grid .taac-label,
.taac-object-fieldset .taac-label {
  font-size: 12px;
}

.taac-required-mark {
  color: var(--jd-danger, var(--taac-status-error, #B91C1C));
  margin-inline-start: 2px;
}

.taac-input,
.taac-select,
.taac-textarea {
  width: 100%;
  padding: 10px 12px;
  background: var(--jd-bg-subtle, var(--taac-bg-subtle, #F1F5F9));
  border: 1px solid var(--jd-border, var(--taac-border, #64748B));
  border-radius: 6px;
  color: var(--jd-text, var(--taac-text-primary, #0F172A));
  font-family: var(--jd-font-sans, var(--taac-font-ui, ${NEUTRAL_UI_FONT}));
  font-size: 14px;
  min-height: var(--jd-target-min, var(--taac-target-min, 44px));
  transition: border-color 0.15s ease;
}

.taac-select {
  cursor: pointer;
}

.taac-textarea {
  min-height: calc(var(--jd-target-min, var(--taac-target-min, 44px)) * 1.8);
  resize: vertical;
}

.taac-details .taac-textarea {
  margin-top: 6px;
}

.taac-input[data-taac-invalid="true"],
.taac-select[data-taac-invalid="true"],
.taac-textarea[data-taac-invalid="true"],
.taac-array-group[data-taac-invalid="true"],
.taac-object-fieldset[data-taac-invalid="true"],
[data-taac-invalid="true"] {
  border-color: var(--jd-danger, var(--taac-status-error, #B91C1C));
}

.taac-field-group[data-taac-invalid="true"] {
  border-color: transparent;
}

.taac-checkbox-label {
  display: inline-flex;
  align-items: center;
  cursor: pointer;
  gap: 8px;
  min-height: var(--jd-target-min, var(--taac-target-min, 44px));
  color: var(--jd-text, var(--taac-text-primary, #0F172A));
  font-size: 14px;
}

.taac-checkbox,
.taac-input.taac-input-checkbox {
  width: 18px;
  height: 18px;
  min-height: 18px;
  padding: 0;
  accent-color: var(--jd-accent, var(--taac-accent, #2563EB));
  cursor: pointer;
}

.taac-field-desc {
  display: block;
  font-size: 12px;
  color: var(--jd-text-muted, var(--taac-text-muted, #475569));
  margin-top: 4px;
}

.taac-field-error {
  display: block;
  color: var(--jd-danger, var(--taac-status-error, #B91C1C));
  font-size: 12px;
  margin-top: 4px;
  font-weight: 500;
}

.taac-blob-field {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.taac-blob-handle {
  font-size: 12px;
  font-family: var(--jd-font-mono, var(--taac-font-mono, ${NEUTRAL_MONO_FONT}));
  color: var(--jd-accent, var(--taac-accent, #2563EB));
  direction: ltr;
  unicode-bidi: isolate;
  word-break: break-all;
}

.taac-blob-error {
  font-size: 12px;
  color: var(--jd-danger, var(--taac-status-error, #B91C1C));
}

.taac-array-group {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px;
  border: 1px solid var(--jd-border, var(--taac-border, #64748B));
  border-radius: 6px;
  background: var(--jd-surface, var(--taac-surface, #FFFFFF));
}

.taac-array-rows {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.taac-array-row {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px;
  border: 1px solid var(--jd-border, var(--taac-border, #64748B));
  border-radius: 6px;
  background: var(--jd-bg-subtle, var(--taac-bg-subtle, #F1F5F9));
}

.taac-array-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(160px, 1fr));
  gap: 10px;
}

.taac-array-row-actions {
  display: flex;
  justify-content: flex-end;
}

.taac-object-fieldset {
  margin: 0;
  padding: 12px;
  border: 1px solid var(--jd-border, var(--taac-border, #64748B));
  border-radius: 6px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.taac-details {
  margin-bottom: 16px;
}

.taac-object-fieldset .taac-details,
.taac-receipt-bar .taac-details {
  margin-bottom: 0;
}

.taac-details-summary {
  display: inline-flex;
  align-items: center;
  min-height: var(--jd-target-min, var(--taac-target-min, 44px));
  font-size: 12px;
  font-weight: 600;
  color: var(--jd-text-muted, var(--taac-text-muted, #475569));
  cursor: pointer;
  user-select: none;
}

.taac-details-body {
  margin-top: 8px;
}

.taac-submit-row {
  margin-top: 24px;
}

.taac-badges-row {
  display: flex;
  gap: 8px;
  align-items: center;
  flex-wrap: wrap;
}

.taac-badge,
.taac-pdpl-badge,
.taac-risk-badge,
.taac-reversible-badge,
.taac-status-badge {
  display: inline-flex;
  align-items: center;
  font-size: 12px;
  font-weight: 600;
  padding: 4px 8px;
  border-radius: 4px;
  border: 1px solid var(--jd-border, var(--taac-border, #64748B));
  background: var(--jd-surface-elevated, var(--taac-surface-card, #FFFFFF));
  color: var(--jd-text-secondary, var(--taac-text-secondary, #334155));
}

.taac-pdpl-badge {
  font-size: 11px;
  font-weight: 500;
  padding: 1px 5px;
  background: var(--jd-accent-subtle, var(--taac-accent-subtle, #F1F5F9));
  color: var(--jd-text, var(--taac-text-primary, #0F172A));
}

.taac-status-badge {
  font-weight: 700;
  padding: 4px 10px;
}

[data-taac-tone="info"] {
  background: var(--jd-badge-info-bg, var(--taac-badge-info-bg, var(--jd-bg-subtle, var(--taac-bg-subtle, #F1F5F9))));
  color: var(--jd-text-secondary, var(--taac-text-secondary, #334155));
  border-color: var(--jd-border, var(--taac-border, #64748B));
}

[data-taac-tone="success"] {
  background: var(--jd-badge-success-bg, var(--taac-badge-success-bg, var(--jd-surface-elevated, #F0FDF4)));
  color: var(--jd-success, var(--taac-status-success, #15803D));
  border-color: var(--jd-success, var(--taac-status-success, #15803D));
}

[data-taac-tone="warning"] {
  background: var(--jd-badge-warning-bg, var(--taac-badge-warning-bg, var(--jd-surface-elevated, #FFFBEB)));
  color: var(--jd-warning, var(--taac-status-warning, #B45309));
  border-color: var(--jd-warning, var(--taac-status-warning, #B45309));
}

[data-taac-tone="danger"] {
  background: var(--jd-badge-error-bg, var(--taac-badge-error-bg, var(--jd-surface-elevated, #FEF2F2)));
  color: var(--jd-danger, var(--taac-status-error, #B91C1C));
  border-color: var(--jd-danger, var(--taac-status-error, #B91C1C));
}

.taac-risk-badge[data-taac-risk="low"],
.taac-badge[data-taac-risk="low"] {
  background: var(--jd-badge-low-bg, var(--taac-badge-low-bg, var(--jd-surface-elevated, #F0FDF4)));
  color: var(--jd-badge-low-fg, var(--taac-badge-low-fg, var(--jd-success, var(--taac-status-success, #15803D))));
  border-color: var(--jd-badge-low-border, var(--taac-badge-low-border, var(--jd-success, var(--taac-status-success, #15803D))));
}

.taac-risk-badge[data-taac-risk="medium"],
.taac-badge[data-taac-risk="medium"] {
  background: var(--jd-badge-medium-bg, var(--taac-badge-medium-bg, var(--jd-surface-elevated, #FFFBEB)));
  color: var(--jd-badge-medium-fg, var(--taac-badge-medium-fg, var(--jd-warning, var(--taac-status-warning, #B45309))));
  border-color: var(--jd-badge-medium-border, var(--taac-badge-medium-border, var(--jd-warning, var(--taac-status-warning, #B45309))));
}

.taac-risk-badge[data-taac-risk="high"],
.taac-badge[data-taac-risk="high"] {
  background: var(--jd-badge-high-bg, var(--taac-badge-high-bg, var(--jd-surface-elevated, #FFF7ED)));
  color: var(--jd-badge-high-fg, var(--taac-badge-high-fg, var(--jd-danger, var(--taac-status-error, #C2410C))));
  border-color: var(--jd-badge-high-border, var(--taac-badge-high-border, var(--jd-danger, var(--taac-status-error, #C2410C))));
}

.taac-risk-badge[data-taac-risk="critical"],
.taac-badge[data-taac-risk="critical"] {
  background: var(--jd-badge-critical-bg, var(--taac-badge-critical-bg, var(--jd-surface-elevated, #FEF2F2)));
  color: var(--jd-badge-critical-fg, var(--taac-badge-critical-fg, var(--jd-danger, var(--taac-status-error, #B91C1C))));
  border-color: var(--jd-badge-critical-border, var(--taac-badge-critical-border, var(--jd-danger, var(--taac-status-error, #B91C1C))));
}

.taac-reversible-badge[data-taac-reversible="true"] {
  background: var(--jd-surface-elevated, var(--taac-surface-card, #FFFFFF));
  color: var(--jd-text-secondary, var(--taac-text-secondary, #334155));
  border-color: var(--jd-border, var(--taac-border, #64748B));
}

.taac-reversible-badge[data-taac-reversible="false"] {
  background: var(--jd-badge-warning-bg, var(--taac-badge-warning-bg, var(--jd-surface-elevated, #FFFBEB)));
  color: var(--jd-warning, var(--taac-status-warning, #B45309));
  border-color: var(--jd-warning, var(--taac-status-warning, #B45309));
}

.taac-diff-changes {
  background: var(--jd-bg-subtle, var(--taac-bg-subtle, #F1F5F9));
  border: 1px solid var(--jd-border, var(--taac-border, #64748B));
  border-radius: 6px;
  padding: 12px;
  margin-bottom: 12px;
}

.taac-diff-changes-title {
  font-size: 11px;
  font-weight: 700;
  color: var(--jd-text-muted, var(--taac-text-muted, #475569));
  text-transform: uppercase;
  margin-bottom: 8px;
}

.taac-diff-changes-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.taac-diff-change-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  font-size: 12px;
  padding: 6px 8px;
  background: var(--jd-surface, var(--taac-surface, #FFFFFF));
  border: 1px solid var(--jd-border, var(--taac-border, #64748B));
  border-radius: 4px;
}

.taac-diff-change-meta {
  display: flex;
  align-items: center;
  gap: 8px;
}

.taac-diff-change-field {
  font-weight: 600;
  color: var(--jd-text, var(--taac-text-primary, #0F172A));
}

.taac-diff-change-type {
  font-size: 11px;
  font-weight: 600;
}

[data-taac-change="added"] {
  color: var(--jd-success, var(--taac-status-success, #15803D));
}

[data-taac-change="modified"] {
  color: var(--jd-accent, var(--taac-accent, #2563EB));
}

[data-taac-change="removed"] {
  color: var(--jd-danger, var(--taac-status-error, #B91C1C));
}

.taac-diff-change-row[data-taac-change="added"] {
  color: var(--jd-text, var(--taac-text-primary, #0F172A));
  border-inline-start: 3px solid var(--jd-success, var(--taac-status-success, #15803D));
}

.taac-diff-change-row[data-taac-change="modified"] {
  color: var(--jd-text, var(--taac-text-primary, #0F172A));
  border-inline-start: 3px solid var(--jd-accent, var(--taac-accent, #2563EB));
}

.taac-diff-change-row[data-taac-change="removed"] {
  color: var(--jd-text, var(--taac-text-primary, #0F172A));
  border-inline-start: 3px solid var(--jd-danger, var(--taac-status-error, #B91C1C));
}

.taac-diff-panels {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 220px), 1fr));
  gap: 12px;
  margin-bottom: 16px;
}

.taac-diff-panel {
  background: var(--jd-bg-subtle, var(--taac-bg-subtle, #F1F5F9));
  border: 1px solid var(--jd-border, var(--taac-border, #64748B));
  border-radius: 6px;
  padding: 12px;
  min-width: 0;
}

.taac-diff-panel[data-taac-diff-side="before"] {
  border-color: var(--jd-border, var(--taac-border, #64748B));
}

.taac-diff-panel[data-taac-diff-side="after"] {
  border-color: var(--jd-accent, var(--taac-accent, #2563EB));
}

.taac-diff-panel-title {
  font-size: 11px;
  font-weight: 700;
  color: var(--jd-text-muted, var(--taac-text-muted, #475569));
  text-transform: uppercase;
  margin-bottom: 6px;
}

.taac-diff-panel-title[data-taac-diff-side="after"] {
  color: var(--jd-accent, var(--taac-accent, #2563EB));
}

.taac-diff-pre {
  margin: 0;
  font-size: 12px;
  direction: ltr;
  unicode-bidi: isolate;
  text-align: left;
  font-family: var(--jd-font-mono, var(--taac-font-mono, ${NEUTRAL_MONO_FONT}));
  color: var(--jd-text-secondary, var(--taac-text-secondary, #334155));
  white-space: pre-wrap;
  word-break: break-all;
}

.taac-diff-pre[data-taac-diff-side="after"] {
  color: var(--jd-text, var(--taac-text-primary, #0F172A));
}

.taac-meta-bar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  font-size: 12px;
  color: var(--jd-text-muted, var(--taac-text-muted, #475569));
  padding: 8px 12px;
  background: var(--jd-bg, var(--taac-bg, #F8FAFC));
  border-radius: 6px;
  margin-bottom: 20px;
}

.taac-meta-bar[data-taac-compact="true"] {
  margin-bottom: 0;
}

.taac-actions-row {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}

.taac-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 10px 16px;
  min-height: var(--jd-target-min, var(--taac-target-min, 44px));
  border-radius: 6px;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  font-family: var(--jd-font-sans, var(--taac-font-ui, ${NEUTRAL_UI_FONT}));
  border: 1px solid var(--jd-border, var(--taac-border, #64748B));
  background: transparent;
  color: var(--jd-text-secondary, var(--taac-text-secondary, #334155));
  transition: background 0.15s ease, border-color 0.15s ease, opacity 0.15s ease;
}

.taac-btn[data-taac-variant="primary"],
.taac-btn[data-taac-cta="primary"] {
  background: var(--jd-accent, var(--taac-accent, #2563EB));
  color: var(--jd-accent-fg, var(--taac-accent-fg, #FFFFFF));
  border-color: transparent;
  font-size: 14px;
  font-weight: 700;
  padding: 12px 20px;
}

.taac-action-form .taac-btn.taac-primary-cta {
  width: 100%;
}

.taac-diff-card .taac-btn.taac-secondary-cancel {
  flex: 1;
}

.taac-diff-card .taac-btn.taac-primary-confirm {
  flex: 2;
}

.taac-btn[data-taac-variant="secondary"],
.taac-btn[data-taac-cta="secondary"] {
  background: transparent;
  color: var(--jd-text-secondary, var(--taac-text-secondary, #334155));
  border: 1px solid var(--jd-border, var(--taac-border, #64748B));
}

.taac-array-group .taac-btn[data-taac-variant="secondary"] {
  background: var(--jd-bg-subtle, var(--taac-bg-subtle, #F1F5F9));
  color: var(--jd-text, var(--taac-text-primary, #0F172A));
}

.taac-btn[data-taac-variant="danger"] {
  background: var(--jd-badge-error-bg, var(--taac-badge-error-bg, var(--jd-surface-elevated, #FEF2F2)));
  color: var(--jd-danger, var(--taac-status-error, #B91C1C));
  border: 1px solid var(--jd-danger, var(--taac-status-error, #B91C1C));
}

.taac-btn[data-taac-undone="true"],
.taac-receipt-bar[data-taac-undone="true"] .taac-undo-btn {
  background: transparent;
  color: var(--jd-text-muted, var(--taac-text-muted, #475569));
  border-color: var(--jd-border, var(--taac-border, #64748B));
}

.taac-btn:disabled {
  cursor: not-allowed;
  opacity: 0.65;
}

.taac-receipt-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  flex-wrap: wrap;
  gap: 12px;
  margin-bottom: 14px;
}

.taac-receipt-status-group {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.taac-receipt-tool-id {
  font-size: 13px;
  color: var(--jd-text-secondary, var(--taac-text-secondary, #334155));
}

.taac-receipt-actions {
  gap: 8px;
}

.taac-receipt-meta {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
  gap: 8px 16px;
  font-size: 12px;
  padding: 12px;
  background: var(--jd-bg-subtle, var(--taac-bg-subtle, #F1F5F9));
  border-radius: 6px;
  font-family: var(--jd-font-mono, var(--taac-font-mono, ${NEUTRAL_MONO_FONT}));
}

.taac-receipt-compact-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 16px;
  font-size: 12px;
  margin-bottom: 8px;
}

.taac-receipt-meta-label {
  color: var(--jd-text-muted, var(--taac-text-muted, #475569));
}

.taac-receipt-meta-value {
  color: var(--jd-text-secondary, var(--taac-text-secondary, #334155));
}

.taac-output-empty {
  padding: 16px;
  text-align: center;
  color: var(--jd-text-muted, var(--taac-text-muted, #475569));
  font-size: 13px;
}

.taac-output-kv {
  margin: 0;
  display: grid;
  grid-template-columns: minmax(120px, 1fr) 2fr;
  gap: 10px 16px;
  font-size: 13px;
}

.taac-output-kv-term {
  font-weight: 600;
  color: var(--jd-text-secondary, var(--taac-text-secondary, #334155));
}

.taac-output-kv-value {
  margin: 0;
  color: var(--jd-text, var(--taac-text-primary, #0F172A));
}

.taac-output-cards {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
  gap: 12px;
}

.taac-output-card {
  background: var(--jd-bg-subtle, var(--taac-bg-subtle, #F1F5F9));
  border: 1px solid var(--jd-border, var(--taac-border, #64748B));
  border-radius: 6px;
  padding: 12px;
}

.taac-output-card-rows {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.taac-output-card-row {
  display: flex;
  justify-content: space-between;
  gap: 8px;
  font-size: 13px;
}

.taac-output-card-label {
  color: var(--jd-text-secondary, var(--taac-text-secondary, #334155));
  font-weight: 600;
}

.taac-output-card-value {
  color: var(--jd-text, var(--taac-text-primary, #0F172A));
}

.taac-output-table-wrap {
  overflow-x: auto;
}

.taac-output-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 13px;
}

.taac-output-th {
  text-align: start;
  padding: 8px 10px;
  border-bottom: 1px solid var(--jd-border, var(--taac-border, #64748B));
  color: var(--jd-text-secondary, var(--taac-text-secondary, #334155));
  font-weight: 600;
}

.taac-output-td {
  padding: 8px 10px;
  border-bottom: 1px solid var(--jd-border, var(--taac-border, #64748B));
  color: var(--jd-text, var(--taac-text-primary, #0F172A));
}

.taac-mono,
[data-taac-mono="true"] {
  font-family: var(--jd-font-mono, var(--taac-font-mono, ${NEUTRAL_MONO_FONT}));
  direction: ltr;
  unicode-bidi: isolate;
}

.taac-slot-host {
  display: inline-flex;
}

.taac-slot-host-block {
  display: block;
  width: 100%;
}

.taac-slot-host-contents {
  display: contents;
}

.taac-slot-host-flex {
  flex: 1;
  display: flex;
}

.taac-slot-host-flex-2 {
  flex: 2;
  display: flex;
}

.taac-slot-host-flex > *,
.taac-slot-host-flex-2 > *,
.taac-slot-host-block > * {
  width: 100%;
  flex: 1;
}

.taac-action-flow :focus-visible,
.taac-action-form :focus-visible,
.taac-diff-card :focus-visible,
.taac-receipt-bar :focus-visible,
.taac-output-view :focus-visible,
.taac-btn:focus-visible,
.taac-input:focus-visible,
.taac-select:focus-visible,
.taac-textarea:focus-visible,
.taac-details-summary:focus-visible {
  outline: 2px solid var(--jd-accent, var(--taac-accent, #2563EB));
  outline-offset: 2px;
}

[dir="rtl"] .taac-action-flow,
[dir="rtl"] .taac-action-form,
[dir="rtl"] .taac-diff-card,
[dir="rtl"] .taac-receipt-bar,
[dir="rtl"] .taac-output-view {
  direction: rtl;
  text-align: start;
}

[dir="rtl"] .taac-diff-pre,
[dir="rtl"] .taac-mono,
[dir="rtl"] [data-taac-mono="true"] {
  direction: ltr;
  unicode-bidi: isolate;
}

[dir="rtl"] .taac-diff-pre,
[dir="rtl"] pre {
  text-align: left;
}
`;

/**
 * Emits a complete, sanitized CSS stylesheet for `@j-tech-sa/taac-ui` class-based rendering.
 *
 * - When `options?.includeVars !== false` (default), includes `:root` custom properties from
 *   `toTaacThemeCssVars(theme)`, sanitized risk/status badge variables, and `TAAC_UI_COMPONENT_CSS`.
 * - When `options?.includeVars === false`, emits `TAAC_UI_COMPONENT_CSS` alone for hosts providing
 *   their own `--jd-*` / `--taac-*` variables.
 */
export function toTaacUiStylesheet(
  theme?: TaacUiTheme,
  options?: { readonly includeVars?: boolean | undefined }
): string {
  if (options?.includeVars === false) {
    return TAAC_UI_COMPONENT_CSS;
  }

  const effectiveTheme = theme ?? DEFAULT_TAAC_THEME;
  const safe = sanitizeThemeForCss(effectiveTheme);
  const fb = NEUTRAL_THEME.riskBadges;
  const lowBg = sanitizeCssTokenValue(safe.riskBadges.low.background, fb.low.background);
  const lowFg = sanitizeCssTokenValue(safe.riskBadges.low.color, fb.low.color);
  const lowBorder = sanitizeCssTokenValue(safe.riskBadges.low.border, fb.low.border);
  const medBg = sanitizeCssTokenValue(safe.riskBadges.medium.background, fb.medium.background);
  const medFg = sanitizeCssTokenValue(safe.riskBadges.medium.color, fb.medium.color);
  const medBorder = sanitizeCssTokenValue(safe.riskBadges.medium.border, fb.medium.border);
  const highBg = sanitizeCssTokenValue(safe.riskBadges.high.background, fb.high.background);
  const highFg = sanitizeCssTokenValue(safe.riskBadges.high.color, fb.high.color);
  const highBorder = sanitizeCssTokenValue(safe.riskBadges.high.border, fb.high.border);
  const critBg = sanitizeCssTokenValue(safe.riskBadges.critical.background, fb.critical.background);
  const critFg = sanitizeCssTokenValue(safe.riskBadges.critical.color, fb.critical.color);
  const critBorder = sanitizeCssTokenValue(safe.riskBadges.critical.border, fb.critical.border);
  const infoBg = sanitizeCssTokenValue(safe.colors.neutralDeepVoid, NEUTRAL_THEME.colors.neutralDeepVoid);

  const bgFallback = (val: string) =>
    theme === undefined ? `var(--jd-surface-elevated, ${val})` : val;

  const badgeVars = `:root {
  --taac-badge-low-bg: var(--jd-badge-low-bg, ${bgFallback(lowBg)});
  --taac-badge-low-fg: var(--jd-badge-low-fg, var(--jd-success, ${lowFg}));
  --taac-badge-low-border: var(--jd-badge-low-border, var(--jd-success, ${lowBorder}));
  --taac-badge-medium-bg: var(--jd-badge-medium-bg, ${bgFallback(medBg)});
  --taac-badge-medium-fg: var(--jd-badge-medium-fg, var(--jd-warning, ${medFg}));
  --taac-badge-medium-border: var(--jd-badge-medium-border, var(--jd-warning, ${medBorder}));
  --taac-badge-high-bg: var(--jd-badge-high-bg, ${bgFallback(highBg)});
  --taac-badge-high-fg: var(--jd-badge-high-fg, var(--jd-danger, ${highFg}));
  --taac-badge-high-border: var(--jd-badge-high-border, var(--jd-danger, ${highBorder}));
  --taac-badge-critical-bg: var(--jd-badge-critical-bg, ${bgFallback(critBg)});
  --taac-badge-critical-fg: var(--jd-badge-critical-fg, var(--jd-danger, ${critFg}));
  --taac-badge-critical-border: var(--jd-badge-critical-border, var(--jd-danger, ${critBorder}));
  --taac-badge-success-bg: var(--jd-badge-success-bg, ${bgFallback(lowBg)});
  --taac-badge-warning-bg: var(--jd-badge-warning-bg, ${bgFallback(medBg)});
  --taac-badge-error-bg: var(--jd-badge-error-bg, ${bgFallback(critBg)});
  --taac-badge-info-bg: var(--jd-badge-info-bg, ${bgFallback(infoBg)});
}`;

  return `${toTaacThemeCssVars(effectiveTheme)}\n\n${badgeVars}\n${TAAC_UI_COMPONENT_CSS}`;
}
