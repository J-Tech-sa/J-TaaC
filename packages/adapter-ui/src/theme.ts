// SPDX-License-Identifier: Apache-2.0
/**
 * @j-tech-sa/taac-ui — Brand-Neutral Default Theme, Presets & CSS Token Bridge
 *
 * Visual Token Contract:
 * - Ships brand-neutral `NEUTRAL_THEME` (`DEFAULT_TAAC_THEME`) out of the box
 *   with clean 70/20/10 hierarchy, WCAG AA contrast, and offline system fonts.
 * - Preserves `JTECH_THEME`, `JTECH_LIGHT_THEME`, and `JTECH_CSS_VARS` strictly as opt-in presets.
 * - Emits `--taac-*` CSS custom properties reading `var(--jt-*, var(--jd-*, <fallback>))` so
 *   host applications defining `--jt-*` or `--jd-*` CSS custom properties inherit seamlessly with 0 external design-system coupling.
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
const NEUTRAL_ARABIC_FONT =
  "system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";

const JTECH_UI_FONT =
  "'Inter', 'Geist', -apple-system, BlinkMacSystemFont, 'Segoe UI', system-ui, sans-serif";
const JTECH_MONO_FONT =
  "'JetBrains Mono', 'Fira Mono', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
const JTECH_ARABIC_FONT =
  "'Alexandria', 'IBM Plex Sans Arabic', sans-serif";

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
 * Opt-in J-Tech Carbon Black 70/20/10 dark preset theme (WCAG 2.1 AA).
 */
export const JTECH_THEME = {
  colors: {
    // 70% Neutral Ground
    neutralVoidDark: '#000000',
    neutralDeepVoid: '#111111',

    // 20% Supporting Structure
    slateSurface: '#0A0A0A',
    slateBorder: '#737373',
    slateBorderHover: '#8A8A8A',
    slateTextMuted: '#9A9A9A',
    slateTextSecondary: '#9A9A9A',
    slateTextPrimary: '#EDEDED',

    // 10% High-Leverage Signal
    signalCyan: '#09C4FD',
    signalBlue: '#09C4FD',

    // Status Colors
    statusSuccess: '#30A46C',
    statusWarning: '#F5A623',
    statusError: '#E5484D',
    statusInfo: '#09C4FD',
  },

  fonts: {
    ui: JTECH_UI_FONT,
    mono: JTECH_MONO_FONT,
  },

  riskBadges: {
    low: {
      background: '#0C1C14',
      color: '#30A46C',
      border: '#30A46C',
      labelEn: 'Low Risk',
      labelAr: 'مخاطر منخفضة',
    },
    medium: {
      background: '#1F170A',
      color: '#F5A623',
      border: '#F5A623',
      labelEn: 'Medium Risk',
      labelAr: 'مخاطر متوسطة',
    },
    high: {
      background: '#1F170A',
      color: '#F5A623',
      border: '#F5A623',
      labelEn: 'High Risk',
      labelAr: 'مخاطر عالية',
    },
    critical: {
      background: '#1F0F10',
      color: '#E5484D',
      border: '#E5484D',
      labelEn: 'Critical Risk',
      labelAr: 'مخاطر حرجة',
    },
  },
} as const;

/**
 * Opt-in J-Tech Paper White 70/20/10 light preset theme (WCAG 2.1 AA).
 */
export const JTECH_LIGHT_THEME = {
  colors: {
    // 70% Neutral Ground
    neutralVoidDark: '#FFFFFF',
    neutralDeepVoid: '#F4F4F5',

    // 20% Supporting Structure
    slateSurface: '#FAFAFA',
    slateBorder: '#71717A',
    slateBorderHover: '#52525B',
    slateTextMuted: '#52525B',
    slateTextSecondary: '#52525B',
    slateTextPrimary: '#111111',

    // 10% High-Leverage Signal
    signalCyan: '#0369A1',
    signalBlue: '#0369A1',

    // Status Colors
    statusSuccess: '#047857',
    statusWarning: '#B45309',
    statusError: '#B91C1C',
    statusInfo: '#0369A1',
  },

  fonts: {
    ui: JTECH_UI_FONT,
    mono: JTECH_MONO_FONT,
  },

  riskBadges: {
    low: {
      background: '#ECFDF5',
      color: '#047857',
      border: '#047857',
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

/** Type of the opt-in J-Tech Carbon Black preset theme (`JTECH_THEME`). */
export type JTechTheme = typeof JTECH_THEME;

/** Type of the opt-in J-Tech Paper White light preset theme (`JTECH_LIGHT_THEME`). */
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

function isValidCssBridgeVarName(name: string): boolean {
  if (!name.startsWith('--jt-') && !name.startsWith('--jd-')) return false;
  if (name.length <= 5) return false;
  for (let i = 5; i < name.length; i++) {
    if (!isCssVarKeyCode(name.charCodeAt(i))) return false;
  }
  return true;
}

function unwrapAccentFgHex(rawExpr: string): string | null {
  let cur = sanitizeCssTokenValue(rawExpr, '');
  if (!cur) return null;
  for (let depth = 0; depth < 3; depth++) {
    if (/^#[0-9a-f]{6}$/i.test(cur)) {
      return cur;
    }
    if (cur.length < 12 || cur.slice(0, 4).toLowerCase() !== 'var(' || !cur.endsWith(')')) {
      return null;
    }
    const inner = cur.slice(4, -1).trim();
    const commaIdx = inner.indexOf(',');
    if (commaIdx === -1) return null;
    const varName = inner.slice(0, commaIdx).trim();
    if (!isValidCssBridgeVarName(varName)) return null;
    cur = inner.slice(commaIdx + 1).trim();
  }
  return null;
}

function extractCssVarAccentFg(cssVars?: string): string | null {
  if (!cssVars) return null;
  const lower = cssVars.toLowerCase();
  const needle = '--taac-accent-fg';
  const needleLen = needle.length;
  const len = cssVars.length;
  let i = 0;

  while (i < len) {
    const idx = lower.indexOf(needle, i);
    if (idx === -1) break;

    if (idx > 0) {
      const prev = cssVars[idx - 1]!;
      if (prev !== ';' && prev !== '{' && !isCssWhitespaceChar(prev)) {
        i = idx + needleLen;
        continue;
      }
    }

    let p = idx + needleLen;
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

    if (valEnd > valStart) {
      const candidate = unwrapAccentFgHex(cssVars.slice(valStart, valEnd));
      if (candidate) return candidate;
    }
    i = valEnd < len ? valEnd + 1 : len;
  }

  return null;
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
        sanitizeCssTokenValue(val, '') === val &&
        (val.includes('var(--jt-') || val.includes('var(--jd-'))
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
  const bgUpper = theme.colors.neutralVoidDark.toUpperCase();
  const cyanUpper = theme.colors.signalCyan.toUpperCase();
  // Canonical Paper White Light Mode uses #FFFFFF Ink-on-Cyan over #0369A1 (5.93:1 AA)
  if (bgUpper === '#FFFFFF' && cyanUpper === '#0369A1') {
    return '#FFFFFF';
  }
  const darkInk = bgUpper === '#000000' || bgUpper === '#05070D' ? '#000000' : '#0F172A';
  const crWhite = hexContrastRatio('#FFFFFF', theme.colors.signalCyan);
  const crDark = hexContrastRatio(darkInk, theme.colors.signalCyan);
  if (crWhite === null || crDark === null) return sanitizeCssTokenValue(theme.colors.neutralVoidDark, '#0F172A');
  return crWhite >= crDark ? '#FFFFFF' : darkInk;
}

/**
 * Emits `--taac-*` CSS custom properties with `var(--jt-*, var(--jd-*, <fallback>))` bindings
 * so `@j-tech-sa/taac-ui` surfaces inherit host `--jt-*` and `--jd-*` CSS tokens automatically with 0 external design-system coupling.
 */
export function toTaacThemeCssVars(theme: TaacUiTheme = DEFAULT_TAAC_THEME): string {
  const safe = sanitizeThemeForCss(theme);
  const c = safe.colors;
  const accentFg = sanitizeCssTokenValue(resolvePrimaryAccentForeground(safe), '#0F172A');
  const bgUpper = c.neutralVoidDark.toUpperCase();
  const cyanUpper = c.signalCyan.toUpperCase();
  const isJtechDarkGround = bgUpper === '#000000' || bgUpper === '#05070D';
  const isJtechLight =
    bgUpper === '#FFFFFF' && (cyanUpper === '#0369A1' || cyanUpper === '#0284C7');
  const surfaceCardFallback = isJtechDarkGround
    ? '#111111'
    : isJtechLight
    ? '#FFFFFF'
    : c.slateSurface;
  const activeFallback = isJtechDarkGround
    ? '#171717'
    : isJtechLight
    ? '#EBEBED'
    : c.neutralDeepVoid;
  const inputBgFallback = isJtechDarkGround
    ? '#0A0A0A'
    : isJtechLight
    ? '#FFFFFF'
    : c.slateSurface.toUpperCase() === '#FFFFFF'
    ? '#FFFFFF'
    : c.neutralDeepVoid;
  const ctaBgCssVal = isJtechDarkGround
    ? 'var(--jt-cta-bg, var(--jd-cta-bg, #FAFAFA))'
    : isJtechLight
    ? 'var(--jt-cta-bg, var(--jd-cta-bg, #111111))'
    : `var(--jt-cta-bg, var(--jd-cta-bg, var(--jt-brand, var(--jd-accent, ${c.signalCyan}))))`;
  const ctaInkCssVal = isJtechDarkGround
    ? 'var(--jt-cta-ink, var(--jd-cta-ink, #000000))'
    : isJtechLight
    ? 'var(--jt-cta-ink, var(--jd-cta-ink, #FFFFFF))'
    : `var(--jt-cta-ink, var(--jd-cta-ink, var(--jd-accent-fg, ${accentFg})))`;
  const accentSubtleFallback = isJtechDarkGround
    ? 'rgba(9, 196, 253, 0.14)'
    : isJtechLight
    ? 'rgba(9, 196, 253, 0.12)'
    : c.neutralDeepVoid;
  const mutedDotFallback = isJtechDarkGround
    ? '#666666'
    : isJtechLight
    ? '#71717A'
    : c.slateTextMuted;
  const shadowToastFallback = isJtechDarkGround
    ? '0 12px 28px rgba(0, 0, 0, 0.45)'
    : '0 10px 24px rgba(15, 23, 42, 0.10)';
  const arabicFontFallback =
    isJtechDarkGround || isJtechLight ? JTECH_ARABIC_FONT : NEUTRAL_ARABIC_FONT;

  return `:root {
  --taac-bg: var(--jt-bg, var(--jd-bg, ${c.neutralVoidDark}));
  --taac-bg-subtle: var(--jt-surface-2, var(--jd-bg-subtle, ${c.neutralDeepVoid}));
  --taac-surface: var(--jt-surface, var(--jd-surface, ${c.slateSurface}));
  --taac-surface-2: var(--jt-surface-2, var(--jd-bg-subtle, ${c.neutralDeepVoid}));
  --taac-surface-card: var(--jt-surface, var(--jd-surface-elevated, ${surfaceCardFallback}));
  --taac-active: var(--jt-active, var(--jd-surface-elevated, ${activeFallback}));
  --taac-input-bg: var(--jt-input-bg, var(--jd-surface-inset, var(--jd-surface, ${inputBgFallback})));
  --taac-border: var(--jt-border, var(--jd-border, ${c.slateBorder}));
  --taac-border-hover: var(--jt-border-strong, var(--jd-border-strong, ${c.slateBorderHover}));
  --taac-text: var(--jt-ink, var(--jd-text, ${c.slateTextPrimary}));
  --taac-text-primary: var(--jt-ink, var(--jd-text, ${c.slateTextPrimary}));
  --taac-text-secondary: var(--jt-ink-2, var(--jd-text-secondary, ${c.slateTextSecondary}));
  --taac-text-muted: var(--jt-ink-3, var(--jd-text-muted, ${c.slateTextMuted}));
  --taac-cta-bg: ${ctaBgCssVal};
  --taac-cta-ink: ${ctaInkCssVal};
  --taac-accent: var(--jt-brand, var(--jd-accent, ${c.signalCyan}));
  --taac-accent-fg: var(--jd-accent-fg, ${accentFg});
  --taac-accent-subtle: var(--jt-brand-tint, var(--jd-accent-subtle, ${accentSubtleFallback}));
  --taac-secondary: var(--jt-brand, var(--jd-secondary, ${c.signalBlue}));
  --taac-status-success: var(--jt-ok, var(--jd-success, ${c.statusSuccess}));
  --taac-status-warning: var(--jt-warn, var(--jd-warning, ${c.statusWarning}));
  --taac-status-error: var(--jt-crit, var(--jd-danger, ${c.statusError}));
  --taac-status-info: var(--jt-brand, var(--jd-accent, ${c.statusInfo}));
  --taac-muted-dot: var(--jt-muted-dot, var(--jd-text-muted, ${mutedDotFallback}));
  --taac-radius: var(--jd-radius, 8px);
  --taac-ctl-h: var(--jt-ctl-h, var(--jd-target-min, 30px));
  --taac-input-h: var(--jt-input-h, var(--jd-target-min, 32px));
  --taac-row-h: var(--jt-row-h, 38px);
  --taac-target-min: var(--jt-ctl-h, var(--jd-target-min, 44px));
  --taac-shadow-toast: var(--jt-shadow-toast, ${shadowToastFallback});
  --taac-backdrop-filter: var(--jd-backdrop, none);
  --taac-glow-cyan: var(--jd-glow, none);
  --taac-font-ui: var(--jt-font-sans, var(--jd-font-sans, ${safe.fonts.ui}));
  --taac-font-arabic: var(--jt-font-ar, var(--jd-font-ar, ${arabicFontFallback}));
  --taac-font-mono: var(--jt-font-mono, var(--jd-font-mono, ${safe.fonts.mono}));
  --taac-bg-void-dark: var(--taac-bg);
  --taac-bg-deep-void: var(--taac-bg-subtle);
  --taac-surface-slate: var(--taac-surface);
  --taac-border-slate: var(--taac-border);
  --taac-signal-cyan: var(--taac-accent);
  --taac-signal-blue: var(--taac-secondary);
}

@media (max-width: 1023px), (pointer: coarse) {
  :root {
    --taac-ctl-h: var(--jt-ctl-h, var(--jd-target-min, 44px));
    --taac-input-h: var(--jt-input-h, var(--jd-target-min, 44px));
    --taac-row-h: var(--jt-row-h, 48px);
    --taac-target-min: var(--jt-ctl-h, var(--jd-target-min, 44px));
  }
}

:focus-visible {
  outline: 2px solid var(--jt-brand, var(--jd-accent, var(--taac-accent, #2563EB)));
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

/** CSS custom property mapping for opt-in J-Tech Carbon Black (dark) & Paper White (light) preset styling. */
export const JTECH_CSS_VARS = `
:root,
[data-theme="dark"],
[data-theme-mode="dark"],
:host,
:host([data-theme="dark"]),
:host([data-theme-mode="dark"]) {
  --jt-font-sans: ${JTECH_UI_FONT};
  --jt-font-ar: ${JTECH_ARABIC_FONT};
  --jt-font-mono: ${JTECH_MONO_FONT};
  --font-sans: ${JTECH_UI_FONT};
  --font-mono: ${JTECH_MONO_FONT};

  --jt-ctl-h: 30px;
  --jt-ctl-sm-h: 26px;
  --jt-input-h: 32px;
  --jt-nav-h: 32px;
  --jt-tab-h: 36px;
  --jt-row-h: 38px;
  --jt-topbar-h: 42px;
  --jt-statusbar-h: 28px;

  --jt-bg: #000000;
  --jt-surface: #0A0A0A;
  --jt-surface-2: #111111;
  --jt-active: #171717;
  --jt-input-bg: #0A0A0A;
  --jt-border: #1F1F1F;
  --jt-border-strong: #2C2C2C;
  --jt-composer-border: #262626;
  --jt-ink: #EDEDED;
  --jt-ink-2: #9A9A9A;
  --jt-ink-3: #666666;
  --jt-brand: #09C4FD;
  --jt-brand-tint: rgba(9, 196, 253, 0.14);
  --jt-cta-bg: #FAFAFA;
  --jt-cta-ink: #000000;
  --jt-crit: #E5484D;
  --jt-crit-soft: #1F0F10;
  --jt-warn: #F5A623;
  --jt-warn-soft: #1F170A;
  --jt-ok: #30A46C;
  --jt-ok-soft: #0C1C14;
  --jt-muted-dot: #666666;
  --jt-shadow-toast: 0 12px 28px rgba(0, 0, 0, 0.45);

  --taac-bg: #000000;
  --taac-bg-subtle: #111111;
  --taac-surface: #0A0A0A;
  --taac-surface-2: #111111;
  --taac-surface-card: #111111;
  --taac-active: #171717;
  --taac-input-bg: #0A0A0A;
  --taac-border: #1F1F1F;
  --taac-border-hover: #2C2C2C;
  --taac-text: #EDEDED;
  --taac-text-primary: #EDEDED;
  --taac-text-secondary: #9A9A9A;
  --taac-text-muted: #666666;
  --taac-cta-bg: #FAFAFA;
  --taac-cta-ink: #000000;
  --taac-accent: #09C4FD;
  --taac-accent-fg: #000000;
  --taac-accent-subtle: rgba(9, 196, 253, 0.14);
  --taac-secondary: #09C4FD;
  --taac-status-success: #30A46C;
  --taac-status-warning: #F5A623;
  --taac-status-error: #E5484D;
  --taac-status-info: #09C4FD;
  --taac-muted-dot: #666666;
  --taac-radius: 8px;
  --taac-ctl-h: 30px;
  --taac-input-h: 32px;
  --taac-row-h: 38px;
  --taac-target-min: 44px;
  --taac-shadow-toast: 0 12px 28px rgba(0, 0, 0, 0.45);
  --taac-backdrop-filter: none;
  --taac-glow-cyan: none;

  --taac-bg-void-dark: #000000;
  --taac-bg-deep-void: #111111;
  --taac-surface-slate: #0A0A0A;
  --taac-border-slate: #1F1F1F;
  --taac-signal-cyan: #09C4FD;
  --taac-signal-blue: #09C4FD;
  --taac-font-ui: ${JTECH_UI_FONT};
  --taac-font-arabic: ${JTECH_ARABIC_FONT};
  --taac-font-mono: ${JTECH_MONO_FONT};
}

:root[data-theme="light"],
:root[data-theme-mode="light"],
:root:where([data-theme="light"], [data-theme-mode="light"], .light, [data-surface="light"]),
[data-theme="light"],
[data-theme-mode="light"],
:host([data-theme="light"]),
:host([data-theme-mode="light"]),
.light {
  --jt-bg: #FFFFFF;
  --jt-surface: #FAFAFA;
  --jt-surface-2: #F4F4F5;
  --jt-active: #EBEBED;
  --jt-input-bg: #FFFFFF;
  --jt-border: #EAEAEA;
  --jt-border-strong: #D4D4D8;
  --jt-composer-border: #D4D4D8;
  --jt-ink: #111111;
  --jt-ink-2: #52525B;
  --jt-ink-3: #71717A;
  --jt-brand: #0284C7;
  --jt-brand-tint: rgba(9, 196, 253, 0.12);
  --jt-cta-bg: #111111;
  --jt-cta-ink: #FFFFFF;
  --jt-crit: #DC2626;
  --jt-crit-soft: #FEF2F2;
  --jt-warn: #D97706;
  --jt-warn-soft: #FFFBEB;
  --jt-ok: #059669;
  --jt-ok-soft: #ECFDF5;
  --jt-muted-dot: #71717A;
  --jt-shadow-toast: 0 10px 24px rgba(15, 23, 42, 0.10);

  --taac-bg: #FFFFFF;
  --taac-bg-subtle: #F4F4F5;
  --taac-surface: #FAFAFA;
  --taac-surface-2: #F4F4F5;
  --taac-surface-card: #FFFFFF;
  --taac-active: #EBEBED;
  --taac-input-bg: #FFFFFF;
  --taac-border: #EAEAEA;
  --taac-border-hover: #D4D4D8;
  --taac-text: #111111;
  --taac-text-primary: #111111;
  --taac-text-secondary: #52525B;
  --taac-text-muted: #71717A;
  --taac-cta-bg: #111111;
  --taac-cta-ink: #FFFFFF;
  --taac-accent: #0284C7;
  --taac-accent-fg: #FFFFFF;
  --taac-accent-subtle: rgba(9, 196, 253, 0.12);
  --taac-secondary: #0284C7;
  --taac-status-success: #059669;
  --taac-status-warning: #D97706;
  --taac-status-error: #DC2626;
  --taac-status-info: #0284C7;
  --taac-muted-dot: #71717A;
  --taac-shadow-toast: 0 10px 24px rgba(15, 23, 42, 0.10);
  --taac-backdrop-filter: none;
  --taac-glow-cyan: none;

  --taac-bg-void-dark: #FFFFFF;
  --taac-bg-deep-void: #F4F4F5;
  --taac-surface-slate: #FAFAFA;
  --taac-border-slate: #EAEAEA;
  --taac-signal-cyan: #0284C7;
  --taac-signal-blue: #0284C7;
}

@media (max-width: 1023px), (pointer: coarse) {
  :root,
  [data-theme="dark"],
  [data-theme-mode="dark"],
  [data-theme="light"],
  [data-theme-mode="light"],
  :host,
  :host([data-theme="dark"]),
  :host([data-theme-mode="dark"]),
  :host([data-theme="light"]),
  :host([data-theme-mode="light"]),
  .light {
    --jt-ctl-h: 44px;
    --jt-ctl-sm-h: 44px;
    --jt-input-h: 44px;
    --jt-nav-h: 44px;
    --jt-tab-h: 44px;
    --jt-row-h: 48px;
    --taac-ctl-h: 44px;
    --taac-input-h: 44px;
    --taac-row-h: 48px;
    --taac-target-min: 44px;
  }
}

:focus-visible {
  outline: 2px solid var(--jt-brand, var(--taac-accent, #09C4FD));
  outline-offset: 2px;
}

[dir="rtl"],
:host([dir="rtl"]) {
  font-family: var(--jt-font-ar, var(--taac-font-arabic, ${JTECH_ARABIC_FONT}));
  line-height: 1.62;
  letter-spacing: 0;
}

[dir="rtl"] :is(.tracking-tight, .tracking-wide, .tracking-wider, .tracking-widest):not([dir="ltr"]) {
  letter-spacing: normal;
}

[dir="rtl"] pre,
[dir="rtl"] code {
  font-family: var(--jt-font-mono, var(--taac-font-mono, ${JTECH_MONO_FONT}));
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
  readonly surface2: string;
  readonly surfaceCard: string;
  readonly active: string;
  readonly inputBg: string;
  readonly border: string;
  readonly borderHover: string;
  readonly textPrimary: string;
  readonly textSecondary: string;
  readonly textMuted: string;
  readonly ctaBg: string;
  readonly ctaInk: string;
  readonly accent: string;
  readonly accentFg: string;
  readonly accentSubtle: string;
  readonly secondary: string;
  readonly statusSuccess: string;
  readonly statusWarning: string;
  readonly statusError: string;
  readonly statusInfo: string;
  readonly mutedDot: string;
  readonly radius: string;
  readonly ctlH: string;
  readonly inputH: string;
  readonly rowH: string;
  readonly targetMin: string;
  readonly shadowToast: string;
  readonly backdropFilter: string;
  readonly glow: string;
  readonly badgeSuccessBg: string;
  readonly badgeWarningBg: string;
  readonly badgeErrorBg: string;
  readonly badgeInfoBg: string;
  readonly fontUi: string;
  readonly fontArabic: string;
  readonly fontMono: string;
  readonly rootCssVarOverrides: Readonly<Record<string, string>>;
}

/**
 * Resolves CSS variable expressions for React & Solid components.
 * When `explicitTheme` is omitted, reads `--jt-*` first, then `--jd-*`, then `--taac-*`,
 * falling back to `NEUTRAL_THEME` for brand-neutral zero-config rendering.
 */
export function resolveComponentStyleTokens(explicitTheme?: TaacUiTheme): TaacComponentStyleTokens {
  const theme = sanitizeThemeForCss(explicitTheme ?? DEFAULT_TAAC_THEME);
  const c = theme.colors;
  const accentFg = sanitizeCssTokenValue(resolvePrimaryAccentForeground(theme), '#0F172A');
  const bridgeCssDecls = explicitTheme ? parseBridgeCssVarDeclarations(explicitTheme.cssVars) : {};
  const hasBridgeVars = Object.keys(bridgeCssDecls).length > 0;
  const bgUpper = c.neutralVoidDark.toUpperCase();
  const cyanUpper = c.signalCyan.toUpperCase();
  const isJtechDarkGround = bgUpper === '#000000' || bgUpper === '#05070D';
  const isJtechLight =
    bgUpper === '#FFFFFF' && (cyanUpper === '#0369A1' || cyanUpper === '#0284C7');
  const surfaceCardFallback = isJtechDarkGround
    ? '#111111'
    : isJtechLight
    ? '#FFFFFF'
    : c.slateSurface;
  const activeFallback = isJtechDarkGround
    ? '#171717'
    : isJtechLight
    ? '#EBEBED'
    : c.neutralDeepVoid;
  const inputBgFallback = isJtechDarkGround
    ? '#0A0A0A'
    : isJtechLight
    ? '#FFFFFF'
    : c.slateSurface.toUpperCase() === '#FFFFFF'
    ? '#FFFFFF'
    : c.neutralDeepVoid;
  const accentSubtleFallback = isJtechDarkGround
    ? 'rgba(9, 196, 253, 0.14)'
    : isJtechLight
    ? 'rgba(9, 196, 253, 0.12)'
    : c.neutralDeepVoid;
  const mutedDotFallback = isJtechDarkGround
    ? '#666666'
    : isJtechLight
    ? '#71717A'
    : c.slateTextMuted;
  const shadowToastFallback = isJtechDarkGround
    ? '0 12px 28px rgba(0, 0, 0, 0.45)'
    : '0 10px 24px rgba(15, 23, 42, 0.10)';
  const arabicFontFallback =
    isJtechDarkGround || isJtechLight ? JTECH_ARABIC_FONT : NEUTRAL_ARABIC_FONT;
  const ctaBgFallback = isJtechDarkGround
    ? '#FAFAFA'
    : isJtechLight
    ? '#111111'
    : c.signalCyan;
  const ctaInkFallback = isJtechDarkGround
    ? '#000000'
    : isJtechLight
    ? '#FFFFFF'
    : accentFg;

  const v = (
    jtName: string | null,
    jdName: string | null,
    taacName: string,
    fallback: string
  ): string => {
    if (explicitTheme !== undefined) {
      return `var(${taacName}, ${fallback})`;
    }
    const parts: string[] = [];
    if (jtName) parts.push(jtName);
    if (jdName) parts.push(jdName);
    parts.push(taacName);
    let expr = fallback;
    for (let i = parts.length - 1; i >= 0; i--) {
      expr = `var(${parts[i]}, ${expr})`;
    }
    return expr;
  };

  const rootCssVarOverrides: Record<string, string> =
    explicitTheme === undefined
      ? {}
      : {
          '--taac-bg': c.neutralVoidDark,
          '--taac-bg-subtle': c.neutralDeepVoid,
          '--taac-surface': c.slateSurface,
          '--taac-surface-2': c.neutralDeepVoid,
          '--taac-surface-card': surfaceCardFallback,
          '--taac-active': activeFallback,
          '--taac-input-bg': inputBgFallback,
          '--taac-border': c.slateBorder,
          '--taac-border-hover': c.slateBorderHover,
          '--taac-text': c.slateTextPrimary,
          '--taac-text-primary': c.slateTextPrimary,
          '--taac-text-secondary': c.slateTextSecondary,
          '--taac-text-muted': c.slateTextMuted,
          '--taac-cta-bg': ctaBgFallback,
          '--taac-cta-ink': ctaInkFallback,
          '--taac-accent': c.signalCyan,
          '--taac-accent-fg': accentFg,
          '--taac-accent-subtle': accentSubtleFallback,
          '--taac-secondary': c.signalBlue,
          '--taac-status-success': c.statusSuccess,
          '--taac-status-warning': c.statusWarning,
          '--taac-status-error': c.statusError,
          '--taac-status-info': c.statusInfo,
          '--taac-muted-dot': mutedDotFallback,
          '--taac-target-min': '44px',
          '--taac-shadow-toast': shadowToastFallback,
          '--taac-font-ui': theme.fonts.ui,
          '--taac-font-arabic': arabicFontFallback,
          '--taac-font-mono': theme.fonts.mono,
          ...bridgeCssDecls,
        };

  return {
    theme,
    bg: v('--jt-bg', '--jd-bg', '--taac-bg', c.neutralVoidDark),
    bgSubtle: v('--jt-surface-2', '--jd-bg-subtle', '--taac-bg-subtle', c.neutralDeepVoid),
    surface: v('--jt-surface', '--jd-surface', '--taac-surface', c.slateSurface),
    surface2: v('--jt-surface-2', '--jd-bg-subtle', '--taac-surface-2', c.neutralDeepVoid),
    surfaceCard:
      explicitTheme === undefined || hasBridgeVars
        ? `var(--jt-surface, var(--jd-surface-elevated, var(--taac-surface-card, ${surfaceCardFallback})))`
        : `var(--taac-surface-card, ${surfaceCardFallback})`,
    active: v('--jt-active', '--jd-surface-elevated', '--taac-active', activeFallback),
    inputBg:
      explicitTheme === undefined
        ? `var(--jt-input-bg, var(--jd-surface-inset, var(--jd-surface, var(--taac-input-bg, ${inputBgFallback}))))`
        : `var(--taac-input-bg, ${inputBgFallback})`,
    border: v('--jt-border', '--jd-border', '--taac-border', c.slateBorder),
    borderHover: v('--jt-border-strong', '--jd-border-strong', '--taac-border-hover', c.slateBorderHover),
    textPrimary: v('--jt-ink', '--jd-text', '--taac-text-primary', c.slateTextPrimary),
    textSecondary: v('--jt-ink-2', '--jd-text-secondary', '--taac-text-secondary', c.slateTextSecondary),
    textMuted: v('--jt-ink-3', '--jd-text-muted', '--taac-text-muted', c.slateTextMuted),
    ctaBg:
      explicitTheme === undefined
        ? `var(--jt-cta-bg, var(--jd-cta-bg, var(--taac-cta-bg, var(--jt-brand, var(--jd-accent, var(--taac-accent, ${c.signalCyan}))))))`
        : `var(--taac-cta-bg, ${ctaBgFallback})`,
    ctaInk:
      explicitTheme === undefined
        ? `var(--jt-cta-ink, var(--jd-cta-ink, var(--taac-cta-ink, var(--jd-accent-fg, var(--taac-accent-fg, ${accentFg})))))`
        : `var(--taac-cta-ink, ${ctaInkFallback})`,
    accent: v('--jt-brand', '--jd-accent', '--taac-accent', c.signalCyan),
    accentFg: v(null, '--jd-accent-fg', '--taac-accent-fg', accentFg),
    accentSubtle: v('--jt-brand-tint', '--jd-accent-subtle', '--taac-accent-subtle', accentSubtleFallback),
    secondary: v('--jt-brand', '--jd-secondary', '--taac-secondary', c.signalBlue),
    statusSuccess: v('--jt-ok', '--jd-success', '--taac-status-success', c.statusSuccess),
    statusWarning: v('--jt-warn', '--jd-warning', '--taac-status-warning', c.statusWarning),
    statusError: v('--jt-crit', '--jd-danger', '--taac-status-error', c.statusError),
    statusInfo: v('--jt-brand', '--jd-accent', '--taac-status-info', c.statusInfo),
    mutedDot: v('--jt-muted-dot', '--jd-text-muted', '--taac-muted-dot', mutedDotFallback),
    radius: v(null, '--jd-radius', '--taac-radius', '8px'),
    ctlH:
      explicitTheme === undefined
        ? 'var(--jt-ctl-h, var(--jd-target-min, var(--taac-ctl-h, 44px)))'
        : 'var(--taac-ctl-h, 44px)',
    inputH:
      explicitTheme === undefined
        ? 'var(--jt-input-h, var(--jd-target-min, var(--taac-input-h, 44px)))'
        : 'var(--taac-input-h, 44px)',
    rowH:
      explicitTheme === undefined
        ? 'var(--jt-row-h, var(--taac-row-h, 38px))'
        : 'var(--taac-row-h, 38px)',
    targetMin:
      explicitTheme === undefined || hasBridgeVars
        ? 'var(--jt-ctl-h, var(--jd-target-min, var(--taac-target-min, 44px)))'
        : 'var(--taac-target-min, 44px)',
    shadowToast:
      explicitTheme === undefined
        ? `var(--jt-shadow-toast, var(--taac-shadow-toast, ${shadowToastFallback}))`
        : `var(--taac-shadow-toast, ${shadowToastFallback})`,
    backdropFilter:
      explicitTheme === undefined || hasBridgeVars
        ? 'var(--jd-backdrop, var(--taac-backdrop-filter, none))'
        : 'var(--taac-backdrop-filter, none)',
    glow:
      explicitTheme === undefined || hasBridgeVars
        ? 'var(--jd-glow, var(--taac-glow-cyan, none))'
        : 'var(--taac-glow-cyan, none)',
    badgeSuccessBg:
      explicitTheme === undefined
        ? `var(--jt-ok-soft, var(--jd-surface-elevated, var(--taac-badge-success-bg, ${theme.riskBadges.low.background})))`
        : theme.riskBadges.low.background,
    badgeWarningBg:
      explicitTheme === undefined
        ? `var(--jt-warn-soft, var(--jd-surface-elevated, var(--taac-badge-warning-bg, ${theme.riskBadges.medium.background})))`
        : theme.riskBadges.medium.background,
    badgeErrorBg:
      explicitTheme === undefined
        ? `var(--jt-crit-soft, var(--jd-surface-elevated, var(--taac-badge-error-bg, ${theme.riskBadges.critical.background})))`
        : theme.riskBadges.critical.background,
    badgeInfoBg:
      explicitTheme === undefined
        ? `var(--jt-brand-tint, var(--jd-surface-elevated, var(--taac-badge-info-bg, ${c.neutralDeepVoid})))`
        : c.neutralDeepVoid,
    fontUi: v('--jt-font-sans', '--jd-font-sans', '--taac-font-ui', theme.fonts.ui),
    fontArabic: v('--jt-font-ar', '--jd-font-ar', '--taac-font-arabic', arabicFontFallback),
    fontMono: v('--jt-font-mono', '--jd-font-mono', '--taac-font-mono', theme.fonts.mono),
    rootCssVarOverrides,
  };
}

/**
 * Static component stylesheet covering all `@j-tech-sa/taac-ui` `.taac-*` classes and
 * `[data-taac-*]` selectors for strict CSP (`style-src 'self'`) class-based rendering.
 * Reads `var(--jt-*, var(--jd-*, var(--taac-*, <fallback>)))` tokens with zero external URLs and zero purple hues.
 */
export const TAAC_UI_COMPONENT_CSS = `
.taac-action-flow,
.taac-action-form,
.taac-form-container,
.taac-diff-card,
.taac-receipt-bar,
.taac-output-view {
  box-sizing: border-box;
  font-family: var(--jt-font-sans, var(--jd-font-sans, var(--taac-font-ui, ${NEUTRAL_UI_FONT})));
  color: var(--jt-ink, var(--jd-text, var(--taac-text-primary, #0F172A)));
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
  background: var(--jt-bg, var(--jd-bg, var(--taac-bg, #F8FAFC)));
  padding: 24px;
  max-width: 720px;
  margin: 0 auto;
}

.taac-action-form,
.taac-form-container,
.taac-diff-card {
  background: var(--jt-surface, var(--jd-surface, var(--taac-surface, #FFFFFF)));
  backdrop-filter: var(--jd-backdrop, var(--taac-backdrop-filter, none));
  border: 1px solid var(--jt-border, var(--jd-border, var(--taac-border, #64748B)));
  padding: 24px;
}

.taac-receipt-bar {
  background: var(--jt-surface, var(--jd-surface, var(--taac-surface, #FFFFFF)));
  backdrop-filter: var(--jd-backdrop, var(--taac-backdrop-filter, none));
  border: 1px solid var(--jt-ok, var(--jd-success, var(--taac-status-success, #15803D)));
  padding: 20px 24px;
}

.taac-receipt-bar[data-taac-undone="true"] {
  border-color: var(--jt-border, var(--jd-border, var(--taac-border, #64748B)));
}

.taac-output-view {
  background: var(--jt-surface, var(--jd-surface, var(--taac-surface, #FFFFFF)));
  backdrop-filter: var(--jd-backdrop, var(--taac-backdrop-filter, none));
  border: 1px solid var(--jt-border, var(--jd-border, var(--taac-border, #64748B)));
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
  border-bottom: 1px solid var(--jt-border, var(--jd-border, var(--taac-border, #64748B)));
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
  background: var(--jt-surface-2, var(--jd-bg-subtle, var(--taac-bg-subtle, #F1F5F9)));
  color: var(--jt-ink-3, var(--jd-text-muted, var(--taac-text-muted, #475569)));
  border: 1px solid var(--jt-border, var(--jd-border, var(--taac-border, #64748B)));
}

.taac-flow-step-circle[data-taac-step-state="active"],
[data-taac-step-state="active"] .taac-flow-step-circle {
  background: var(--jt-cta-bg, var(--jd-cta-bg, var(--taac-cta-bg, var(--jt-brand, var(--jd-accent, var(--taac-accent, #2563EB))))));
  color: var(--jt-cta-ink, var(--jd-cta-ink, var(--taac-cta-ink, var(--jd-accent-fg, var(--taac-accent-fg, #FFFFFF)))));
  border-color: var(--jt-brand, var(--jd-accent, var(--taac-accent, #2563EB)));
}

.taac-flow-step-circle[data-taac-step-state="completed"],
[data-taac-step-state="completed"] .taac-flow-step-circle {
  background: var(--jt-brand-tint, var(--jd-accent-subtle, var(--taac-accent-subtle, #F1F5F9)));
  color: var(--jt-ink, var(--jd-text, var(--taac-text-primary, #0F172A)));
  border-color: var(--jt-brand, var(--jd-accent, var(--taac-accent, #2563EB)));
}

.taac-flow-step-circle[data-taac-step-state="pending"],
[data-taac-step-state="pending"] .taac-flow-step-circle {
  background: var(--jt-surface-2, var(--jd-bg-subtle, var(--taac-bg-subtle, #F1F5F9)));
  color: var(--jt-ink-3, var(--jd-text-muted, var(--taac-text-muted, #475569)));
  border-color: var(--jt-border, var(--jd-border, var(--taac-border, #64748B)));
}

.taac-flow-step-label {
  font-size: 13px;
  font-weight: 500;
  color: var(--jt-ink-3, var(--jd-text-muted, var(--taac-text-muted, #475569)));
}

.taac-flow-step-label[data-taac-step-state="active"],
[data-taac-step-state="active"] .taac-flow-step-label {
  font-weight: 700;
  color: var(--jt-ink, var(--jd-text, var(--taac-text-primary, #0F172A)));
}

.taac-flow-step-label[data-taac-step-state="completed"],
[data-taac-step-state="completed"] .taac-flow-step-label {
  font-weight: 500;
  color: var(--jt-ink-2, var(--jd-text-secondary, var(--taac-text-secondary, #334155)));
}

.taac-flow-step-label[data-taac-step-state="pending"],
[data-taac-step-state="pending"] .taac-flow-step-label {
  font-weight: 500;
  color: var(--jt-ink-3, var(--jd-text-muted, var(--taac-text-muted, #475569)));
}

.taac-flow-step-connector {
  flex: 1;
  height: 2px;
  margin: 0 12px;
  background: var(--jt-border, var(--jd-border, var(--taac-border, #64748B)));
}

.taac-flow-step-connector[data-taac-step-state="completed"],
.taac-flow-step-connector[data-taac-step-state="active"] {
  background: var(--jt-brand, var(--jd-accent, var(--taac-accent, #2563EB)));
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
  color: var(--jt-ink, var(--jd-text, var(--taac-text-primary, #0F172A)));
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
  color: var(--jt-ink-2, var(--jd-text-secondary, var(--taac-text-secondary, #334155)));
}

.taac-error-banner {
  background: var(--jt-crit-soft, var(--jd-badge-error-bg, var(--taac-badge-error-bg, var(--jt-surface, var(--jd-surface-elevated, #FEF2F2)))));
  border: 1px solid var(--jt-crit, var(--jd-danger, var(--taac-status-error, #B91C1C)));
  color: var(--jt-crit, var(--jd-danger, var(--taac-status-error, #B91C1C)));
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
  color: var(--jt-ink-2, var(--jd-text-secondary, var(--taac-text-secondary, #334155)));
}

.taac-array-grid .taac-label-row,
.taac-object-fieldset .taac-label-row {
  margin-bottom: 4px;
  font-size: 12px;
}

.taac-label {
  font-size: 13px;
  font-weight: 600;
  color: var(--jt-ink-2, var(--jd-text-secondary, var(--taac-text-secondary, #334155)));
}

.taac-array-grid .taac-label,
.taac-object-fieldset .taac-label {
  font-size: 12px;
}

.taac-required-mark {
  color: var(--jt-crit, var(--jd-danger, var(--taac-status-error, #B91C1C)));
  margin-inline-start: 2px;
}

.taac-input,
.taac-select,
.taac-textarea {
  width: 100%;
  padding: 6px 12px;
  background: var(--jt-input-bg, var(--jd-surface-inset, var(--jd-surface, var(--taac-input-bg, #FFFFFF))));
  border: 1px solid var(--jt-border-strong, var(--jd-border, var(--taac-border, #64748B)));
  border-radius: 6px;
  color: var(--jt-ink, var(--jd-text, var(--taac-text-primary, #0F172A)));
  font-family: var(--jt-font-sans, var(--jd-font-sans, var(--taac-font-ui, ${NEUTRAL_UI_FONT})));
  font-size: 14px;
  min-height: var(--jt-input-h, var(--jd-target-min, var(--taac-input-h, 32px)));
  transition: border-color 0.15s ease;
}

[data-theme="light"] .taac-input,
[data-theme="light"] .taac-select,
[data-theme="light"] .taac-textarea,
[data-theme-mode="light"] .taac-input,
[data-theme-mode="light"] .taac-select,
[data-theme-mode="light"] .taac-textarea,
:host([data-theme="light"]) .taac-input,
:host([data-theme="light"]) .taac-select,
:host([data-theme="light"]) .taac-textarea,
:host([data-theme-mode="light"]) .taac-input,
:host([data-theme-mode="light"]) .taac-select,
:host([data-theme-mode="light"]) .taac-textarea {
  background: var(--jt-input-bg, #FFFFFF);
}

.taac-select {
  cursor: pointer;
}

.taac-textarea {
  min-height: calc(var(--jt-input-h, var(--jd-target-min, var(--taac-input-h, 32px))) * 1.8);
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
  border-color: var(--jt-crit, var(--jd-danger, var(--taac-status-error, #B91C1C)));
}

.taac-field-group[data-taac-invalid="true"] {
  border-color: transparent;
}

.taac-checkbox-label {
  display: inline-flex;
  align-items: center;
  cursor: pointer;
  gap: 8px;
  min-height: var(--jt-ctl-h, var(--jd-target-min, var(--taac-target-min, 30px)));
  color: var(--jt-ink, var(--jd-text, var(--taac-text-primary, #0F172A)));
  font-size: 14px;
}

.taac-checkbox,
.taac-input.taac-input-checkbox {
  width: 18px;
  height: 18px;
  min-height: 18px;
  padding: 0;
  accent-color: var(--jt-brand, var(--jd-accent, var(--taac-accent, #2563EB)));
  cursor: pointer;
}

.taac-field-desc {
  display: block;
  font-size: 12px;
  color: var(--jt-ink-3, var(--jd-text-muted, var(--taac-text-muted, #475569)));
  margin-top: 4px;
}

.taac-field-error {
  display: block;
  color: var(--jt-crit, var(--jd-danger, var(--taac-status-error, #B91C1C)));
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
  font-family: var(--jt-font-mono, var(--jd-font-mono, var(--taac-font-mono, ${NEUTRAL_MONO_FONT})));
  color: var(--jt-brand, var(--jd-accent, var(--taac-accent, #2563EB)));
  direction: ltr;
  unicode-bidi: isolate;
  word-break: break-all;
}

.taac-blob-error {
  font-size: 12px;
  color: var(--jt-crit, var(--jd-danger, var(--taac-status-error, #B91C1C)));
}

.taac-array-group {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px;
  border: 1px solid var(--jt-border, var(--jd-border, var(--taac-border, #64748B)));
  border-radius: 6px;
  background: var(--jt-surface, var(--jd-surface, var(--taac-surface, #FFFFFF)));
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
  border: 1px solid var(--jt-border, var(--jd-border, var(--taac-border, #64748B)));
  border-radius: 6px;
  background: var(--jt-surface-2, var(--jd-bg-subtle, var(--taac-bg-subtle, #F1F5F9)));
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
  border: 1px solid var(--jt-border, var(--jd-border, var(--taac-border, #64748B)));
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
  min-height: var(--jt-ctl-h, var(--jd-target-min, var(--taac-target-min, 30px)));
  font-size: 12px;
  font-weight: 600;
  color: var(--jt-ink-3, var(--jd-text-muted, var(--taac-text-muted, #475569)));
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
  border: 1px solid var(--jt-border, var(--jd-border, var(--taac-border, #64748B)));
  background: var(--jt-surface, var(--jd-surface-elevated, var(--taac-surface-card, #FFFFFF)));
  color: var(--jt-ink-2, var(--jd-text-secondary, var(--taac-text-secondary, #334155)));
}

.taac-pdpl-badge {
  font-size: 11px;
  font-weight: 500;
  padding: 1px 5px;
  background: var(--jt-brand-tint, var(--jd-accent-subtle, var(--taac-accent-subtle, #F1F5F9)));
  color: var(--jt-ink, var(--jd-text, var(--taac-text-primary, #0F172A)));
}

.taac-status-badge {
  font-weight: 700;
  padding: 4px 10px;
}

[data-taac-tone="info"] {
  background: var(--jt-brand-tint, var(--jd-badge-info-bg, var(--taac-badge-info-bg, var(--jt-surface-2, var(--jd-bg-subtle, var(--taac-bg-subtle, #F1F5F9))))));
  color: var(--jt-ink-2, var(--jd-text-secondary, var(--taac-text-secondary, #334155)));
  border-color: var(--jt-border, var(--jd-border, var(--taac-border, #64748B)));
}

[data-taac-tone="success"] {
  background: var(--jt-ok-soft, var(--jd-badge-success-bg, var(--taac-badge-success-bg, var(--jt-surface, var(--jd-surface-elevated, #F0FDF4)))));
  color: var(--jt-ok, var(--jd-success, var(--taac-status-success, #15803D)));
  border-color: var(--jt-ok, var(--jd-success, var(--taac-status-success, #15803D)));
}

[data-taac-tone="warning"] {
  background: var(--jt-warn-soft, var(--jd-badge-warning-bg, var(--taac-badge-warning-bg, var(--jt-surface, var(--jd-surface-elevated, #FFFBEB)))));
  color: var(--jt-warn, var(--jd-warning, var(--taac-status-warning, #B45309)));
  border-color: var(--jt-warn, var(--jd-warning, var(--taac-status-warning, #B45309)));
}

[data-taac-tone="danger"] {
  background: var(--jt-crit-soft, var(--jd-badge-error-bg, var(--taac-badge-error-bg, var(--jt-surface, var(--jd-surface-elevated, #FEF2F2)))));
  color: var(--jt-crit, var(--jd-danger, var(--taac-status-error, #B91C1C)));
  border-color: var(--jt-crit, var(--jd-danger, var(--taac-status-error, #B91C1C)));
}

.taac-risk-badge[data-taac-risk="low"],
.taac-badge[data-taac-risk="low"] {
  background: var(--jt-ok-soft, var(--jd-badge-low-bg, var(--taac-badge-low-bg, var(--jt-surface, var(--jd-surface-elevated, #F0FDF4)))));
  color: var(--jt-ok, var(--jd-badge-low-fg, var(--taac-badge-low-fg, var(--jd-success, var(--taac-status-success, #15803D)))));
  border-color: var(--jt-ok, var(--jd-badge-low-border, var(--taac-badge-low-border, var(--jd-success, var(--taac-status-success, #15803D)))));
}

.taac-risk-badge[data-taac-risk="medium"],
.taac-badge[data-taac-risk="medium"] {
  background: var(--jt-warn-soft, var(--jd-badge-medium-bg, var(--taac-badge-medium-bg, var(--jt-surface, var(--jd-surface-elevated, #FFFBEB)))));
  color: var(--jt-warn, var(--jd-badge-medium-fg, var(--taac-badge-medium-fg, var(--jd-warning, var(--taac-status-warning, #B45309)))));
  border-color: var(--jt-warn, var(--jd-badge-medium-border, var(--taac-badge-medium-border, var(--jd-warning, var(--taac-status-warning, #B45309)))));
}

.taac-risk-badge[data-taac-risk="high"],
.taac-badge[data-taac-risk="high"] {
  background: var(--jt-warn-soft, var(--jd-badge-high-bg, var(--taac-badge-high-bg, var(--jt-surface, var(--jd-surface-elevated, #FFF7ED)))));
  color: var(--jt-warn, var(--jd-badge-high-fg, var(--taac-badge-high-fg, var(--jd-danger, var(--taac-status-error, #C2410C)))));
  border-color: var(--jt-warn, var(--jd-badge-high-border, var(--taac-badge-high-border, var(--jd-danger, var(--taac-status-error, #C2410C)))));
}

.taac-risk-badge[data-taac-risk="critical"],
.taac-badge[data-taac-risk="critical"] {
  background: var(--jt-crit-soft, var(--jd-badge-critical-bg, var(--taac-badge-critical-bg, var(--jt-surface, var(--jd-surface-elevated, #FEF2F2)))));
  color: var(--jt-crit, var(--jd-badge-critical-fg, var(--taac-badge-critical-fg, var(--jd-danger, var(--taac-status-error, #B91C1C)))));
  border-color: var(--jt-crit, var(--jd-badge-critical-border, var(--taac-badge-critical-border, var(--jd-danger, var(--taac-status-error, #B91C1C)))));
}

.taac-reversible-badge[data-taac-reversible="true"] {
  background: var(--jt-surface, var(--jd-surface-elevated, var(--taac-surface-card, #FFFFFF)));
  color: var(--jt-ink-2, var(--jd-text-secondary, var(--taac-text-secondary, #334155)));
  border-color: var(--jt-border, var(--jd-border, var(--taac-border, #64748B)));
}

.taac-reversible-badge[data-taac-reversible="false"] {
  background: var(--jt-warn-soft, var(--jd-badge-warning-bg, var(--taac-badge-warning-bg, var(--jt-surface, var(--jd-surface-elevated, #FFFBEB)))));
  color: var(--jt-warn, var(--jd-warning, var(--taac-status-warning, #B45309)));
  border-color: var(--jt-warn, var(--jd-warning, var(--taac-status-warning, #B45309)));
}

.taac-diff-changes {
  background: var(--jt-surface-2, var(--jd-bg-subtle, var(--taac-bg-subtle, #F1F5F9)));
  border: 1px solid var(--jt-border, var(--jd-border, var(--taac-border, #64748B)));
  border-radius: 6px;
  padding: 12px;
  margin-bottom: 12px;
}

.taac-diff-changes-title {
  font-size: 11px;
  font-weight: 700;
  color: var(--jt-ink-3, var(--jd-text-muted, var(--taac-text-muted, #475569)));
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
  min-height: var(--jt-row-h, var(--taac-row-h, 38px));
  font-size: 12px;
  padding: 6px 8px;
  background: var(--jt-surface, var(--jd-surface, var(--taac-surface, #FFFFFF)));
  border: 1px solid var(--jt-border, var(--jd-border, var(--taac-border, #64748B)));
  border-radius: 4px;
}

.taac-diff-change-meta {
  display: flex;
  align-items: center;
  gap: 8px;
}

.taac-diff-change-dot {
  display: inline-block;
  width: 6px;
  height: 6px;
  border-radius: 9999px;
  flex-shrink: 0;
  background-color: var(--jt-muted-dot, var(--jd-text-muted, var(--taac-muted-dot, #475569)));
}

.taac-diff-change-dot[data-taac-change="added"] {
  background-color: var(--jt-ok, var(--jd-success, var(--taac-status-success, #15803D)));
}

.taac-diff-change-dot[data-taac-change="modified"] {
  background-color: var(--jt-brand, var(--jd-accent, var(--taac-accent, #2563EB)));
}

.taac-diff-change-dot[data-taac-change="removed"] {
  background-color: var(--jt-crit, var(--jd-danger, var(--taac-status-error, #B91C1C)));
}

.taac-diff-change-field {
  font-weight: 600;
  color: var(--jt-ink, var(--jd-text, var(--taac-text-primary, #0F172A)));
}

.taac-diff-change-type {
  font-size: 11px;
  font-weight: 600;
}

[data-taac-change="added"] {
  color: var(--jt-ok, var(--jd-success, var(--taac-status-success, #15803D)));
}

[data-taac-change="modified"] {
  color: var(--jt-brand, var(--jd-accent, var(--taac-accent, #2563EB)));
}

[data-taac-change="removed"] {
  color: var(--jt-crit, var(--jd-danger, var(--taac-status-error, #B91C1C)));
}

.taac-diff-change-row[data-taac-change="added"],
.taac-diff-change-row[data-taac-change="modified"],
.taac-diff-change-row[data-taac-change="removed"] {
  color: var(--jt-ink, var(--jd-text, var(--taac-text-primary, #0F172A)));
}

.taac-diff-panels {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 220px), 1fr));
  gap: 12px;
  margin-bottom: 16px;
}

.taac-diff-panel {
  background: var(--jt-surface-2, var(--jd-bg-subtle, var(--taac-bg-subtle, #F1F5F9)));
  border: 1px solid var(--jt-border, var(--jd-border, var(--taac-border, #64748B)));
  border-radius: 6px;
  padding: 12px;
  min-width: 0;
}

.taac-diff-panel[data-taac-diff-side="before"] {
  border-color: var(--jt-border, var(--jd-border, var(--taac-border, #64748B)));
}

.taac-diff-panel[data-taac-diff-side="after"] {
  border-color: var(--jt-brand, var(--jd-accent, var(--taac-accent, #2563EB)));
}

.taac-diff-panel-title {
  font-size: 11px;
  font-weight: 700;
  color: var(--jt-ink-3, var(--jd-text-muted, var(--taac-text-muted, #475569)));
  text-transform: uppercase;
  margin-bottom: 6px;
}

.taac-diff-panel-title[data-taac-diff-side="after"] {
  color: var(--jt-brand, var(--jd-accent, var(--taac-accent, #2563EB)));
}

.taac-diff-pre {
  margin: 0;
  font-size: 12px;
  direction: ltr;
  unicode-bidi: isolate;
  text-align: left;
  font-family: var(--jt-font-mono, var(--jd-font-mono, var(--taac-font-mono, ${NEUTRAL_MONO_FONT})));
  color: var(--jt-ink-2, var(--jd-text-secondary, var(--taac-text-secondary, #334155)));
  white-space: pre-wrap;
  word-break: break-all;
}

.taac-diff-pre[data-taac-diff-side="after"] {
  color: var(--jt-ink, var(--jd-text, var(--taac-text-primary, #0F172A)));
}

.taac-meta-bar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  font-size: 12px;
  color: var(--jt-ink-3, var(--jd-text-muted, var(--taac-text-muted, #475569)));
  padding: 8px 12px;
  background: var(--jt-bg, var(--jd-bg, var(--taac-bg, #F8FAFC)));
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
  padding: 6px 16px;
  min-height: var(--jt-ctl-h, var(--jd-target-min, var(--taac-ctl-h, 30px)));
  border-radius: 6px;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  font-family: var(--jt-font-sans, var(--jd-font-sans, var(--taac-font-ui, ${NEUTRAL_UI_FONT})));
  border: 1px solid var(--jt-border-strong, var(--jd-border, var(--taac-border, #64748B)));
  background: transparent;
  color: var(--jt-ink-2, var(--jd-text-secondary, var(--taac-text-secondary, #334155)));
  transition: background 0.15s ease, border-color 0.15s ease, opacity 0.15s ease;
}

.taac-btn[data-taac-variant="primary"],
.taac-btn[data-taac-cta="primary"] {
  background: var(--jt-cta-bg, var(--jd-cta-bg, var(--taac-cta-bg, var(--jt-brand, var(--jd-accent, var(--taac-accent, #2563EB))))));
  color: var(--jt-cta-ink, var(--jd-cta-ink, var(--taac-cta-ink, var(--jd-accent-fg, var(--taac-accent-fg, #FFFFFF)))));
  border-color: transparent;
  font-size: 14px;
  font-weight: 700;
  padding: 6px 18px;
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
  color: var(--jt-ink-2, var(--jd-text-secondary, var(--taac-text-secondary, #334155)));
  border: 1px solid var(--jt-border-strong, var(--jd-border, var(--taac-border, #64748B)));
}

.taac-array-group .taac-btn[data-taac-variant="secondary"] {
  background: var(--jt-surface-2, var(--jd-bg-subtle, var(--taac-bg-subtle, #F1F5F9)));
  color: var(--jt-ink, var(--jd-text, var(--taac-text-primary, #0F172A)));
}

.taac-btn[data-taac-variant="danger"] {
  background: var(--jt-crit-soft, var(--jd-badge-error-bg, var(--taac-badge-error-bg, var(--jt-surface, var(--jd-surface-elevated, #FEF2F2)))));
  color: var(--jt-crit, var(--jd-danger, var(--taac-status-error, #B91C1C)));
  border: 1px solid var(--jt-crit, var(--jd-danger, var(--taac-status-error, #B91C1C)));
}

.taac-btn[data-taac-undone="true"],
.taac-receipt-bar[data-taac-undone="true"] .taac-undo-btn {
  background: transparent;
  color: var(--jt-ink-3, var(--jd-text-muted, var(--taac-text-muted, #475569)));
  border-color: var(--jt-border, var(--jd-border, var(--taac-border, #64748B)));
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
  color: var(--jt-ink-2, var(--jd-text-secondary, var(--taac-text-secondary, #334155)));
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
  background: var(--jt-surface-2, var(--jd-bg-subtle, var(--taac-bg-subtle, #F1F5F9)));
  border-radius: 6px;
  font-family: var(--jt-font-mono, var(--jd-font-mono, var(--taac-font-mono, ${NEUTRAL_MONO_FONT})));
}

.taac-receipt-compact-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 16px;
  font-size: 12px;
  margin-bottom: 8px;
}

.taac-receipt-meta-label {
  color: var(--jt-ink-3, var(--jd-text-muted, var(--taac-text-muted, #475569)));
}

.taac-receipt-meta-value {
  color: var(--jt-ink-2, var(--jd-text-secondary, var(--taac-text-secondary, #334155)));
}

.taac-output-empty {
  padding: 16px;
  text-align: center;
  color: var(--jt-ink-3, var(--jd-text-muted, var(--taac-text-muted, #475569)));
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
  color: var(--jt-ink-2, var(--jd-text-secondary, var(--taac-text-secondary, #334155)));
}

.taac-output-kv-value {
  margin: 0;
  color: var(--jt-ink, var(--jd-text, var(--taac-text-primary, #0F172A)));
}

.taac-output-cards {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
  gap: 12px;
}

.taac-output-card {
  background: var(--jt-surface-2, var(--jd-bg-subtle, var(--taac-bg-subtle, #F1F5F9)));
  border: 1px solid var(--jt-border, var(--jd-border, var(--taac-border, #64748B)));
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
  color: var(--jt-ink-2, var(--jd-text-secondary, var(--taac-text-secondary, #334155)));
  font-weight: 600;
}

.taac-output-card-value {
  color: var(--jt-ink, var(--jd-text, var(--taac-text-primary, #0F172A)));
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
  border-bottom: 1px solid var(--jt-border, var(--jd-border, var(--taac-border, #64748B)));
  color: var(--jt-ink-2, var(--jd-text-secondary, var(--taac-text-secondary, #334155)));
  font-weight: 600;
}

.taac-output-td {
  padding: 8px 10px;
  min-height: var(--jt-row-h, var(--taac-row-h, 38px));
  border-bottom: 1px solid var(--jt-border, var(--jd-border, var(--taac-border, #64748B)));
  color: var(--jt-ink, var(--jd-text, var(--taac-text-primary, #0F172A)));
}

.taac-mono,
[data-taac-mono="true"] {
  font-family: var(--jt-font-mono, var(--jd-font-mono, var(--taac-font-mono, ${NEUTRAL_MONO_FONT})));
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

@media (max-width: 1023px), (pointer: coarse) {
  .taac-action-flow,
  .taac-action-form,
  .taac-form-container,
  .taac-diff-card,
  .taac-receipt-bar,
  .taac-output-view {
    --taac-ctl-h: 44px;
    --taac-input-h: 44px;
    --taac-row-h: 48px;
    --taac-target-min: 44px;
  }

  .taac-btn,
  .taac-checkbox-label,
  .taac-details-summary {
    min-height: var(--jt-ctl-h, 44px);
  }

  .taac-input:not(.taac-input-checkbox),
  .taac-select {
    min-height: var(--jt-input-h, 44px);
  }

  .taac-diff-change-row,
  .taac-output-td {
    min-height: var(--jt-row-h, 48px);
  }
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
  outline: 2px solid var(--jt-brand, var(--jd-accent, var(--taac-accent, #2563EB)));
  outline-offset: 2px;
}

[dir="rtl"] .taac-action-flow,
[dir="rtl"] .taac-action-form,
[dir="rtl"] .taac-form-container,
[dir="rtl"] .taac-diff-card,
[dir="rtl"] .taac-receipt-bar,
[dir="rtl"] .taac-output-view {
  direction: rtl;
  text-align: start;
  font-family: var(--jt-font-ar, var(--jd-font-ar, var(--taac-font-arabic, ${NEUTRAL_ARABIC_FONT})));
  line-height: 1.62;
}

[dir="rtl"] .taac-diff-pre,
[dir="rtl"] .taac-mono,
[dir="rtl"] [data-taac-mono="true"] {
  font-family: var(--jt-font-mono, var(--jd-font-mono, var(--taac-font-mono, ${NEUTRAL_MONO_FONT})));
  direction: ltr;
  unicode-bidi: isolate;
}

[dir="rtl"] .taac-diff-pre,
[dir="rtl"] pre {
  text-align: left;
}
`;

/** Options controlling variable emission and optional CSS cascade `@layer` wrapping in `toTaacUiStylesheet()`. */
export interface TaacUiStylesheetOptions {
  readonly includeVars?: boolean | undefined;
  readonly layer?: string | boolean | undefined;
}

const CSS_LAYER_NAME_RE = /^[a-zA-Z_][a-zA-Z0-9_-]*(?:\.[a-zA-Z_][a-zA-Z0-9_-]*)*$/;

function sanitizeLayerName(layer: string | boolean | undefined): string | null {
  if (layer === undefined || layer === false) return null;
  if (layer === true) return 'jt.components';
  if (typeof layer !== 'string') return null;
  const trimmed = layer.trim();
  if (trimmed.length === 0 || trimmed.length > 128 || !CSS_LAYER_NAME_RE.test(trimmed)) {
    return 'jt.components';
  }
  return trimmed;
}

/**
 * Emits a complete, sanitized CSS stylesheet for `@j-tech-sa/taac-ui` class-based rendering.
 *
 * - When `options?.includeVars !== false` (default), includes `:root` custom properties from
 *   `toTaacThemeCssVars(theme)`, sanitized risk/status badge variables, and `TAAC_UI_COMPONENT_CSS`.
 * - When `options?.includeVars === false`, emits `TAAC_UI_COMPONENT_CSS` alone for hosts providing
 *   their own `--jt-*` / `--jd-*` / `--taac-*` variables.
 * - When `options?.layer` is omitted or `false` (default), emits unlayered CSS.
 * - When `options?.layer` is `true` or a string, wraps `:root` variables in `@layer jt.tokens`
 *   (when emitted) and component rules in `@layer <sanitizedLayer>` (defaulting to `'jt.components'`).
 */
export function toTaacUiStylesheet(
  theme?: TaacUiTheme,
  options?: TaacUiStylesheetOptions
): string {
  const layerName = sanitizeLayerName(options?.layer);

  if (options?.includeVars === false) {
    return layerName ? `@layer ${layerName} {\n${TAAC_UI_COMPONENT_CSS}\n}` : TAAC_UI_COMPONENT_CSS;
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
  --taac-badge-low-bg: var(--jt-ok-soft, var(--jd-badge-low-bg, ${bgFallback(lowBg)}));
  --taac-badge-low-fg: var(--jt-ok, var(--jd-badge-low-fg, var(--jd-success, ${lowFg})));
  --taac-badge-low-border: var(--jt-ok, var(--jd-badge-low-border, var(--jd-success, ${lowBorder})));
  --taac-badge-medium-bg: var(--jt-warn-soft, var(--jd-badge-medium-bg, ${bgFallback(medBg)}));
  --taac-badge-medium-fg: var(--jt-warn, var(--jd-badge-medium-fg, var(--jd-warning, ${medFg})));
  --taac-badge-medium-border: var(--jt-warn, var(--jd-badge-medium-border, var(--jd-warning, ${medBorder})));
  --taac-badge-high-bg: var(--jt-warn-soft, var(--jd-badge-high-bg, ${bgFallback(highBg)}));
  --taac-badge-high-fg: var(--jt-warn, var(--jd-badge-high-fg, var(--jd-danger, ${highFg})));
  --taac-badge-high-border: var(--jt-warn, var(--jd-badge-high-border, var(--jd-danger, ${highBorder})));
  --taac-badge-critical-bg: var(--jt-crit-soft, var(--jd-badge-critical-bg, ${bgFallback(critBg)}));
  --taac-badge-critical-fg: var(--jt-crit, var(--jd-badge-critical-fg, var(--jd-danger, ${critFg})));
  --taac-badge-critical-border: var(--jt-crit, var(--jd-badge-critical-border, var(--jd-danger, ${critBorder})));
  --taac-badge-success-bg: var(--jt-ok-soft, var(--jd-badge-success-bg, ${bgFallback(lowBg)}));
  --taac-badge-warning-bg: var(--jt-warn-soft, var(--jd-badge-warning-bg, ${bgFallback(medBg)}));
  --taac-badge-error-bg: var(--jt-crit-soft, var(--jd-badge-error-bg, ${bgFallback(critBg)}));
  --taac-badge-info-bg: var(--jt-brand-tint, var(--jd-badge-info-bg, ${bgFallback(infoBg)}));
}`;

  const varsSection = `${toTaacThemeCssVars(effectiveTheme)}\n\n${badgeVars}`;
  if (layerName) {
    return `@layer jt.tokens {\n${varsSection}\n}\n\n@layer ${layerName} {\n${TAAC_UI_COMPONENT_CSS}\n}`;
  }
  return `${varsSection}\n${TAAC_UI_COMPONENT_CSS}`;
}
