/** Stable chat CSS contract. Colors and font families are aliases of @ply/theme. */
import { DEFAULT_CONFIG, toThemeVars } from '@core/config';
import { createGlobalTheme, createGlobalThemeContract } from '@vanilla-extract/css';

// ── Contract (stable public names) ────────────────────────────────────────────

// The second argument to createGlobalThemeContract is a mapFn that receives
// the leaf value and returns the CSS custom property name.
// We use the value itself as the name suffix so the TS key and CSS name are
// both visible: vars.fg compiles to var(--chat-fg).

export const vars = createGlobalThemeContract(
  {
    // ── Color palette ─────────────────────────────────────────────────────────
    fg: 'chat-fg',
    fgBody: 'chat-fg-body',
    fgMuted: 'chat-fg-muted',
    fgPassive: 'chat-fg-passive',
    bg: 'chat-bg',
    bg1: 'chat-bg-1',
    bg2: 'chat-bg-2',
    bg3: 'chat-bg-3',
    border: 'chat-border',

    // User message card surface
    userCardBg: 'chat-user-card-bg',
    userCardBorder: 'chat-user-card-border',
    userCardBorderHover: 'chat-user-card-border-hover',

    // Resolved context-mention pill — per-kind bg/fg vars
    mentionChipBg: 'chat-mention-chip-bg',
    mentionChipFg: 'chat-mention-chip-fg',
    mentionFileBg: 'chat-mention-file-bg',
    mentionFileFg: 'chat-mention-file-fg',
    mentionIssueBg: 'chat-mention-issue-bg',
    mentionIssueFg: 'chat-mention-issue-fg',
    mentionSymbolBg: 'chat-mention-symbol-bg',
    mentionSymbolFg: 'chat-mention-symbol-fg',
    mentionCustomBg: 'chat-mention-custom-bg',
    mentionCustomFg: 'chat-mention-custom-fg',

    // Diff surface
    diffAdded: 'chat-diff-added',
    diffDeleted: 'chat-diff-deleted',
    diffModified: 'chat-diff-modified',

    // Misc semantic
    fgError: 'chat-fg-error',
    link: 'chat-link',
    bubbleUser: 'chat-bubble-user',
    bubbleUserFg: 'chat-bubble-user-fg',
    mentionBg: 'chat-mention-bg',
    mentionFg: 'chat-mention-fg',
    codeBg: 'chat-code-bg',
    codeInlineBg: 'chat-code-inline-bg',
    tableHeaderBg: 'chat-table-header-bg',
    planDone: 'chat-plan-done',
    planActive: 'chat-plan-active',

    // ── Non-color design tokens ────────────────────────────────────────────────
    fontSans: 'chat-font-sans',
    fontMono: 'chat-font-mono',
    radiusSm: 'chat-radius-sm',
    radiusMd: 'chat-radius-md',
    radiusLg: 'chat-radius-lg',
    radiusXl: 'chat-radius-xl',
    radiusFull: 'chat-radius-full',

    // ── Private typography (--chat-type-*) ────────────────────────────────────
    // These names must NOT change — prose.css.ts / diff.css.ts reference them
    // and any rename breaks the measure === offsetHeight invariant.
    typeBodyFontFamily: 'chat-type-body-font-family',
    typeBodyFontSize: 'chat-type-body-font-size',
    typeBodyFontWeight: 'chat-type-body-font-weight',
    typeBodyLineHeight: 'chat-type-body-line-height',

    typeBodyBoldFontFamily: 'chat-type-body-bold-font-family',
    typeBodyBoldFontSize: 'chat-type-body-bold-font-size',
    typeBodyBoldFontWeight: 'chat-type-body-bold-font-weight',
    typeBodyBoldLineHeight: 'chat-type-body-bold-line-height',

    typeBodyItalicFontFamily: 'chat-type-body-italic-font-family',
    typeBodyItalicFontSize: 'chat-type-body-italic-font-size',
    typeBodyItalicFontWeight: 'chat-type-body-italic-font-weight',
    typeBodyItalicFontStyle: 'chat-type-body-italic-font-style',
    typeBodyItalicLineHeight: 'chat-type-body-italic-line-height',

    typeBodyLinkFontFamily: 'chat-type-body-link-font-family',
    typeBodyLinkFontSize: 'chat-type-body-link-font-size',
    typeBodyLinkFontWeight: 'chat-type-body-link-font-weight',
    typeBodyLinkLineHeight: 'chat-type-body-link-line-height',

    typeH1FontFamily: 'chat-type-h1-font-family',
    typeH1FontSize: 'chat-type-h1-font-size',
    typeH1FontWeight: 'chat-type-h1-font-weight',
    typeH1LineHeight: 'chat-type-h1-line-height',

    typeH2FontFamily: 'chat-type-h2-font-family',
    typeH2FontSize: 'chat-type-h2-font-size',
    typeH2FontWeight: 'chat-type-h2-font-weight',
    typeH2LineHeight: 'chat-type-h2-line-height',

    typeH3FontFamily: 'chat-type-h3-font-family',
    typeH3FontSize: 'chat-type-h3-font-size',
    typeH3FontWeight: 'chat-type-h3-font-weight',
    typeH3LineHeight: 'chat-type-h3-line-height',

    typeInlineCodeFontFamily: 'chat-type-inline-code-font-family',
    typeInlineCodeFontSize: 'chat-type-inline-code-font-size',
    typeInlineCodeFontWeight: 'chat-type-inline-code-font-weight',
    typeInlineCodeLineHeight: 'chat-type-inline-code-line-height',

    typeCodeFontFamily: 'chat-type-code-font-family',
    typeCodeFontSize: 'chat-type-code-font-size',
    typeCodeFontWeight: 'chat-type-code-font-weight',
    typeCodeLineHeight: 'chat-type-code-line-height',

    typeCodeLangFontFamily: 'chat-type-code-lang-font-family',
    typeCodeLangFontSize: 'chat-type-code-lang-font-size',
    typeCodeLangFontWeight: 'chat-type-code-lang-font-weight',
    typeCodeLangLineHeight: 'chat-type-code-lang-line-height',

    // Mention chip typography (size/weight emitted at runtime like all other roles).
    typeMentionFontFamily: 'chat-type-mention-font-family',
    typeMentionFontSize: 'chat-type-mention-font-size',
    typeMentionFontWeight: 'chat-type-mention-font-weight',

    // ── Chip padding (runtime-settable by ChatRoot) ────────────────────────────
    icPadX: 'chat-ic-pad-x',
    icPadY: 'chat-ic-pad-y',
    mentionPadX: 'chat-mention-pad-x',
    mentionPadY: 'chat-mention-pad-y',
  },
  (value) => `--${value}`
);

// Defaults outside a mounted ChatRoot use the same typography as its measurement engine.
const NON_COLOR_VARS = {
  fontSans: 'var(--em-font-sans)',
  fontMono: 'var(--em-font-mono)',
  radiusSm: '0.375rem',
  radiusMd: '0.5rem',
  radiusLg: '0.625rem',
  radiusXl: '0.875rem',
  radiusFull: '9999px',
  // Typography + chip padding — all derived from DEFAULT_CONFIG.
  ...toThemeVars(DEFAULT_CONFIG),
};

createGlobalTheme(':where(:root, [data-ply-theme-scope])', vars, {
  fg: 'var(--em-foreground)',
  fgBody: 'var(--em-foreground-body)',
  fgMuted: 'var(--em-foreground-muted)',
  fgPassive: 'var(--em-foreground-passive)',
  bg: 'var(--em-surface-paper)',
  bg1: 'var(--em-background-1)',
  bg2: 'var(--em-background-2)',
  bg3: 'var(--em-background-3)',
  border: 'var(--em-border)',
  userCardBg: 'var(--em-surface-base-emphasis)',
  userCardBorder: 'var(--em-border)',
  userCardBorderHover: 'var(--em-border-1)',
  mentionChipBg: 'var(--em-surface-base-emphasis-hover)',
  mentionChipFg: 'var(--em-foreground)',
  mentionFileBg: 'var(--em-surface-base-emphasis-hover)',
  mentionFileFg: 'var(--em-foreground)',
  mentionIssueBg: 'var(--em-background-info)',
  mentionIssueFg: 'var(--em-foreground-info)',
  mentionSymbolBg: 'var(--em-background-info)',
  mentionSymbolFg: 'var(--em-foreground-info)',
  mentionCustomBg: 'var(--em-surface-base-emphasis-hover)',
  mentionCustomFg: 'var(--em-foreground)',
  diffAdded: 'var(--em-foreground-diff-added)',
  diffDeleted: 'var(--em-foreground-diff-deleted)',
  diffModified: 'var(--em-foreground-diff-modified)',
  fgError: 'var(--em-foreground-error)',
  link: 'var(--em-link-foreground)',
  bubbleUser: 'var(--em-background-3)',
  bubbleUserFg: 'var(--em-foreground)',
  mentionBg: 'var(--em-background-info)',
  mentionFg: 'var(--em-foreground-info)',
  codeBg: 'var(--em-background)',
  codeInlineBg: 'var(--em-surface-base-emphasis)',
  tableHeaderBg: 'var(--em-background-1)',
  planDone: 'var(--em-foreground-success)',
  planActive: 'var(--em-foreground-warning)',
  ...NON_COLOR_VARS,
});
