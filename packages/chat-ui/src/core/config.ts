/**
 * Shared chat typography is selected from the built-in appearance.
 * Both CSS and the pretext measurement engine consume the same resolved
 * typography metrics and chip geometry.
 */

import { DEFAULT_THEME_ID, type ThemeId } from '@ply/theme/manifest';
import { getResolvedTheme } from '@ply/theme/resolved';

// ── VariantMetrics + FontConfig (measurement-side types) ──────────────────────
//
// Defined here (not in core/measure/fonts.ts) to avoid circular imports between
// config.ts and fonts.ts. core/measure/fonts.ts re-exports both for back-compat.

export type VariantMetrics = {
  font: string;
  lineHeight: number;
};

export type FontConfig = {
  body: VariantMetrics;
  bold: VariantMetrics;
  italic: VariantMetrics;
  boldItalic: VariantMetrics;
  link: VariantMetrics;
  h1: VariantMetrics;
  h2: VariantMetrics;
  h3: VariantMetrics;
  inlineCode: VariantMetrics;
  mention: VariantMetrics;
  code: VariantMetrics;
  /**
   * Total extra horizontal space for an inline-code chip (2 × inlineCodePadX).
   * Fed into pretext's `extraWidth` so shaped widths include the visual chrome.
   */
  inlineCodeExtraWidth: number;
  /**
   * Total extra horizontal space for a plain mention chip (2 × mentionPadX).
   */
  mentionExtraWidth: number;
  /**
   * Width reserved for the resolved-mention icon container (px).
   * Must equal ChipConfig.mentionIconW — read by to-rich-items and Prose.tsx.
   */
  mentionIconW: number;
  /**
   * Gap between mention icon and mention label text (px).
   * Must equal ChipConfig.mentionIconGap — read by to-rich-items and Prose.tsx.
   */
  mentionIconGap: number;
};

// ── Font families ─────────────────────────────────────────────────────────────

export type FontFamilies = {
  sans: string[];
  mono: string[];
};

// ── Type roles ────────────────────────────────────────────────────────────────

export type RoleName =
  | 'body'
  | 'body-bold'
  | 'body-italic'
  | 'body-link'
  | 'h1'
  | 'h2'
  | 'h3'
  | 'inline-code'
  | 'mention'
  | 'code'
  | 'code-lang';

export type TypeRole = {
  family: 'sans' | 'mono';
  /** px */
  size: number;
  weight: number;
  /** px */
  lineHeight: number;
  style?: 'italic';
};

// ── Chip geometry ─────────────────────────────────────────────────────────────

export type ChipConfig = {
  /** Horizontal padding inside the inline-code chip (px). */
  inlineCodePadX: number;
  /** Vertical padding inside the inline-code chip (px). */
  inlineCodePadY: number;
  /** Horizontal padding inside the mention chip (px). */
  mentionPadX: number;
  /** Vertical padding inside the mention chip (px). */
  mentionPadY: number;
  /** Width reserved for the resolved-mention icon container (px). */
  mentionIconW: number;
  /** Gap between mention icon and mention label text (px). */
  mentionIconGap: number;
};

// ── ChatConfig ────────────────────────────────────────────────────────────────

export type ChatConfig = {
  fonts: FontFamilies;
  roles: Record<RoleName, TypeRole>;
  chips: ChipConfig;
};

// ── ResolvedTheme ─────────────────────────────────────────────────────────────

/**
 * Output of buildChatTheme — provided via ThemeContext and threaded into every
 * MeasureCtx.theme. ChatRoot updates the snapshot and invalidates measurements
 * when the selected theme changes typography.
 */
export type ResolvedTheme = {
  config: ChatConfig;
  /** Pretext measurement side: font shorthands + derived extras. */
  fonts: FontConfig;
  chips: ChipConfig;
  /**
   * Measurement-coupled CSS variable values keyed by the TypeScript contract
   * key names (ThemeVarKey). Applied inline at the scroll-container root by
   * ChatRoot via `assignInlineVars`. Colors, radii, and font-family vars are
   * excluded — they stay CSS-class-themed so host overrides keep working.
   */
  themeVars: Record<ThemeVarKey, string>;
};

// ── DEFAULT_CONFIG ────────────────────────────────────────────────────────────

/**
 * The only fallback for chat-ui styling. Values are byte-identical to the
 * previously hard-coded constants scattered across tokens.ts, metrics.ts, and
 * core/theme.ts. A host that does not pass a custom config gets this.
 */
/** Use the same theme typography for DOM text and pretext measurements. */
export function chatConfigForTheme(themeId: ThemeId): ChatConfig {
  const { sansFamily, monoFamily, sizes } = getResolvedTheme(themeId).typography;
  const bodyHeight = Math.round((sizes.base * 20) / 14);
  return {
    fonts: { sans: [sansFamily], mono: [monoFamily] },
    roles: {
      body: { family: 'sans', size: sizes.base, weight: 400, lineHeight: bodyHeight },
      'body-bold': { family: 'sans', size: sizes.base, weight: 600, lineHeight: bodyHeight },
      'body-italic': {
        family: 'sans',
        size: sizes.base,
        weight: 400,
        lineHeight: bodyHeight,
        style: 'italic',
      },
      'body-link': { family: 'sans', size: sizes.base, weight: 400, lineHeight: bodyHeight },
      h1: { family: 'sans', size: sizes.xl, weight: 600, lineHeight: Math.round(sizes.xl * 1.4) },
      h2: {
        family: 'sans',
        size: sizes.lg,
        weight: 600,
        lineHeight: Math.round((sizes.lg * 25) / 17),
      },
      h3: {
        family: 'sans',
        size: sizes.base,
        weight: 600,
        lineHeight: Math.round((sizes.base * 22) / 14),
      },
      'inline-code': { family: 'mono', size: sizes.xs, weight: 400, lineHeight: bodyHeight },
      mention: { family: 'sans', size: sizes.xs, weight: 400, lineHeight: bodyHeight },
      code: {
        family: 'mono',
        size: sizes.sm,
        weight: 400,
        lineHeight: Math.round((sizes.sm * 20) / 13),
      },
      'code-lang': {
        family: 'sans',
        size: sizes.tiny,
        weight: 500,
        lineHeight: Math.round((sizes.tiny * 16) / 11),
      },
    },
    chips: {
      inlineCodePadX: 6,
      inlineCodePadY: 2,
      mentionPadX: 4,
      mentionPadY: 2,
      mentionIconW: 12,
      mentionIconGap: 4,
    },
  };
}

export const DEFAULT_CONFIG = chatConfigForTheme(DEFAULT_THEME_ID);

// ── Helpers ───────────────────────────────────────────────────────────────────

function familyCss(config: ChatConfig, family: 'sans' | 'mono'): string {
  return (family === 'mono' ? config.fonts.mono : config.fonts.sans).join(', ');
}

/** Build a CSS font shorthand string (style? weight size family). */
export function fontShorthand(role: TypeRole, familyCssStr: string): string {
  const stylePrefix = role.style ? `${role.style} ` : '';
  return `${stylePrefix}${role.weight} ${role.size}px ${familyCssStr}`;
}

function toVariantMetrics(role: TypeRole, familyCssStr: string): VariantMetrics {
  return { font: fontShorthand(role, familyCssStr), lineHeight: role.lineHeight };
}

/**
 * Derive a FontConfig (pretext measurement side) from a ChatConfig.
 * Both `boldItalic` and `body-bold` read the same weight; boldItalic adds italic style.
 */
export function toFontConfig(config: ChatConfig): FontConfig {
  const sans = familyCss(config, 'sans');
  const mono = familyCss(config, 'mono');
  const r = config.roles;

  return {
    body: toVariantMetrics(r.body, sans),
    bold: toVariantMetrics(r['body-bold'], sans),
    italic: toVariantMetrics(r['body-italic'], sans),
    boldItalic: {
      font: fontShorthand({ ...r['body-bold'], style: 'italic' }, sans),
      lineHeight: r['body-bold'].lineHeight,
    },
    link: toVariantMetrics(r['body-link'], sans),
    h1: toVariantMetrics(r.h1, sans),
    h2: toVariantMetrics(r.h2, sans),
    h3: toVariantMetrics(r.h3, sans),
    inlineCode: toVariantMetrics(r['inline-code'], mono),
    mention: toVariantMetrics(r.mention, sans),
    code: toVariantMetrics(r.code, mono),
    inlineCodeExtraWidth: 2 * config.chips.inlineCodePadX,
    mentionExtraWidth: 2 * config.chips.mentionPadX,
    mentionIconW: config.chips.mentionIconW,
    mentionIconGap: config.chips.mentionIconGap,
  };
}

// ── ThemeVarKey ───────────────────────────────────────────────────────────────

/**
 * Keys in the global `vars` contract that are driven by runtime ChatConfig
 * (typography metrics + chip padding). Must stay in sync with the `vars`
 * contract shape in styles/theme.css.ts — TypeScript enforces this in ChatRoot
 * via `vars[k as ThemeVarKey]` lookups.
 *
 * Colors and radii are CSS-themed.
 */
export type ThemeVarKey =
  | 'typeBodyFontFamily'
  | 'typeBodyFontSize'
  | 'typeBodyFontWeight'
  | 'typeBodyLineHeight'
  | 'typeBodyBoldFontFamily'
  | 'typeBodyBoldFontSize'
  | 'typeBodyBoldFontWeight'
  | 'typeBodyBoldLineHeight'
  | 'typeBodyItalicFontFamily'
  | 'typeBodyItalicFontSize'
  | 'typeBodyItalicFontWeight'
  | 'typeBodyItalicFontStyle'
  | 'typeBodyItalicLineHeight'
  | 'typeBodyLinkFontFamily'
  | 'typeBodyLinkFontSize'
  | 'typeBodyLinkFontWeight'
  | 'typeBodyLinkLineHeight'
  | 'typeH1FontFamily'
  | 'typeH1FontSize'
  | 'typeH1FontWeight'
  | 'typeH1LineHeight'
  | 'typeH2FontFamily'
  | 'typeH2FontSize'
  | 'typeH2FontWeight'
  | 'typeH2LineHeight'
  | 'typeH3FontFamily'
  | 'typeH3FontSize'
  | 'typeH3FontWeight'
  | 'typeH3LineHeight'
  | 'typeInlineCodeFontFamily'
  | 'typeInlineCodeFontSize'
  | 'typeInlineCodeFontWeight'
  | 'typeInlineCodeLineHeight'
  | 'typeCodeFontFamily'
  | 'typeCodeFontSize'
  | 'typeCodeFontWeight'
  | 'typeCodeLineHeight'
  | 'typeCodeLangFontFamily'
  | 'typeCodeLangFontSize'
  | 'typeCodeLangFontWeight'
  | 'typeCodeLangLineHeight'
  | 'typeMentionFontFamily'
  | 'typeMentionFontSize'
  | 'typeMentionFontWeight'
  | 'icPadX'
  | 'icPadY'
  | 'mentionPadX'
  | 'mentionPadY';

/**
 * Map a ChatConfig to the measurement-coupled CSS contract values
 * (typography + chip padding). Keys are the TypeScript contract key names from
 * the `vars` object in styles/theme.css.ts so ChatRoot can apply them via
 * `assignInlineVars` with a compile-time link to the contract. Colors, radii,
 * and font-family vars are excluded — they stay CSS-class-themed.
 *
 * Font-family values reference the global CSS vars (var(--chat-font-sans) etc.)
 * so the host can override families via --chat-font-sans / --chat-font-mono
 * without re-running buildChatTheme.
 */
export function toThemeVars(config: ChatConfig): Record<ThemeVarKey, string> {
  const r = config.roles;
  const c = config.chips;

  function px(n: number): string {
    return `${n}px`;
  }

  const sans = 'var(--chat-font-sans)';
  const mono = 'var(--chat-font-mono)';

  return {
    typeBodyFontFamily: sans,
    typeBodyFontSize: px(r.body.size),
    typeBodyFontWeight: String(r.body.weight),
    typeBodyLineHeight: px(r.body.lineHeight),

    typeBodyBoldFontFamily: sans,
    typeBodyBoldFontSize: px(r['body-bold'].size),
    typeBodyBoldFontWeight: String(r['body-bold'].weight),
    typeBodyBoldLineHeight: px(r['body-bold'].lineHeight),

    typeBodyItalicFontFamily: sans,
    typeBodyItalicFontSize: px(r['body-italic'].size),
    typeBodyItalicFontWeight: String(r['body-italic'].weight),
    typeBodyItalicFontStyle: r['body-italic'].style ?? 'normal',
    typeBodyItalicLineHeight: px(r['body-italic'].lineHeight),

    typeBodyLinkFontFamily: sans,
    typeBodyLinkFontSize: px(r['body-link'].size),
    typeBodyLinkFontWeight: String(r['body-link'].weight),
    typeBodyLinkLineHeight: px(r['body-link'].lineHeight),

    typeH1FontFamily: sans,
    typeH1FontSize: px(r.h1.size),
    typeH1FontWeight: String(r.h1.weight),
    typeH1LineHeight: px(r.h1.lineHeight),

    typeH2FontFamily: sans,
    typeH2FontSize: px(r.h2.size),
    typeH2FontWeight: String(r.h2.weight),
    typeH2LineHeight: px(r.h2.lineHeight),

    typeH3FontFamily: sans,
    typeH3FontSize: px(r.h3.size),
    typeH3FontWeight: String(r.h3.weight),
    typeH3LineHeight: px(r.h3.lineHeight),

    typeInlineCodeFontFamily: mono,
    typeInlineCodeFontSize: px(r['inline-code'].size),
    typeInlineCodeFontWeight: String(r['inline-code'].weight),
    typeInlineCodeLineHeight: px(r['inline-code'].lineHeight),

    typeCodeFontFamily: mono,
    typeCodeFontSize: px(r.code.size),
    typeCodeFontWeight: String(r.code.weight),
    typeCodeLineHeight: px(r.code.lineHeight),

    typeCodeLangFontFamily: sans,
    typeCodeLangFontSize: px(r['code-lang'].size),
    typeCodeLangFontWeight: String(r['code-lang'].weight),
    typeCodeLangLineHeight: px(r['code-lang'].lineHeight),

    typeMentionFontFamily: sans,
    typeMentionFontSize: px(r.mention.size),
    typeMentionFontWeight: String(r.mention.weight),

    icPadX: px(c.inlineCodePadX),
    icPadY: px(c.inlineCodePadY),

    mentionPadX: px(c.mentionPadX),
    mentionPadY: px(c.mentionPadY),
  };
}

// ── Builder ───────────────────────────────────────────────────────────────────

/**
 * Derive a ResolvedTheme from a ChatConfig. Call once at app creation time.
 * The result is passed as `theme` to ChatRoot (or stored as DEFAULT_THEME).
 * A mounted ChatRoot consumes the current snapshot through ChatContext.
 */
export function buildChatTheme(config: ChatConfig = DEFAULT_CONFIG): ResolvedTheme {
  return {
    config,
    fonts: toFontConfig(config),
    chips: config.chips,
    themeVars: toThemeVars(config),
  };
}
