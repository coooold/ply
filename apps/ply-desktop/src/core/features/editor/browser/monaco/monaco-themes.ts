import { THEME_MANIFEST, type ThemeId } from '@ply/theme/manifest';
import { getResolvedTheme, toSrgbHex } from '@ply/theme/resolved';
import type { editor } from 'monaco-editor';
import { resolveThemeEntry } from '@core/primitives/theme/api/theme-selection';

// Monaco accepts sRGB hex, not CSS custom properties. Map its API to the
// same semantic palette that the workbench and Shiki use.
const editorColors = {
  'editor.background': '--monaco-bg',
  'editor.foreground': '--monaco-fg',
  'editor.lineHighlightBackground': '--monaco-line-highlight',
  'editorLineNumber.foreground': '--monaco-line-number',
  'editorLineNumber.activeForeground': '--monaco-fg',
  'editorGutter.background': '--monaco-gutter',
  'editorGutter.addedBackground': '--em-foreground-success',
  'editorGutter.modifiedBackground': '--em-link-foreground',
  'editorGutter.deletedBackground': '--monaco-error-fg',
  'diffEditor.insertedTextBackground': '--monaco-inserted-text-bg',
  'diffEditor.insertedLineBackground': '--monaco-inserted-line-bg',
  'diffEditor.insertedTextBorder': '--monaco-inserted-text-border',
  'diffEditor.removedTextBackground': '--monaco-removed-text-bg',
  'diffEditor.removedLineBackground': '--monaco-removed-line-bg',
  'diffEditor.removedTextBorder': '--monaco-removed-text-border',
  'diffEditor.unchangedRegionBackground': '--monaco-unchanged-region-bg',
  'diffEditor.border': '--monaco-diff-border',
  'diffEditor.diagonalFill': '--monaco-diff-diagonal-fill',
  'editor.selectionBackground': '--monaco-selection-bg',
  'editor.selectionForeground': '--monaco-selection-fg',
  'editor.inactiveSelectionBackground': '--monaco-inactive-selection-bg',
  'editor.selectionHighlightBackground': '--monaco-inactive-selection-bg',
  'editor.wordHighlightBackground': '--monaco-inactive-selection-bg',
  'editor.wordHighlightStrongBackground': '--monaco-inactive-selection-bg',
  'editorCursor.foreground': '--monaco-fg',
  'editor.findMatchBackground': '--em-syntax-editor-find-match-bg',
  'editor.findMatchHighlightBackground': '--em-syntax-editor-find-match-hl',
  'editorBracketHighlight.foreground1': '--em-syntax-number',
  'editorBracketHighlight.foreground2': '--em-syntax-keyword',
  'editorBracketHighlight.foreground3': '--em-syntax-type',
  'editorBracketHighlight.unexpectedBracket.foreground': '--monaco-error-fg',
  'editorCodeLens.foreground': '--em-foreground-muted',
  'editorBracketMatch.background': '--monaco-inactive-selection-bg',
  'editorBracketMatch.border': '--em-focus-ring',
  'editorIndentGuide.background1': '--monaco-diff-border',
  'editorIndentGuide.activeBackground1': '--monaco-line-number',
  'editorWhitespace.foreground': '--monaco-line-number',
  'editorError.foreground': '--monaco-error-fg',
  'editorWarning.foreground': '--em-foreground-warning',
  'editorInfo.foreground': '--em-link-foreground',
  'editorHint.foreground': '--monaco-line-number',
  'editorWidget.background': '--em-surface-paper',
  'editorWidget.foreground': '--em-foreground',
  'editorWidget.border': '--monaco-diff-border',
  'editorHoverWidget.background': '--em-surface-paper',
  'editorHoverWidget.foreground': '--em-foreground',
  'editorHoverWidget.border': '--monaco-diff-border',
  'editorSuggestWidget.background': '--em-surface-paper',
  'editorSuggestWidget.foreground': '--em-foreground',
  'editorSuggestWidget.border': '--monaco-diff-border',
  'editorSuggestWidget.selectedBackground': '--monaco-inactive-selection-bg',
  'editorSuggestWidget.highlightForeground': '--em-link-foreground',
  'editorOverviewRuler.border': '--em-border',
  'editorOverviewRuler.errorForeground': '--monaco-error-fg',
  'editorOverviewRuler.warningForeground': '--em-foreground-warning',
  'editorOverviewRuler.infoForeground': '--em-link-foreground',
  'diffEditorOverview.insertedForeground': '--em-foreground-success',
  'diffEditorOverview.removedForeground': '--monaco-error-fg',
  'input.background': '--em-background',
  'input.foreground': '--em-foreground',
  'input.border': '--em-border',
  'input.placeholderForeground': '--em-foreground-muted',
  'list.activeSelectionBackground': '--monaco-selection-bg',
  'list.activeSelectionForeground': '--monaco-selection-fg',
  'list.hoverBackground': '--em-surface-paper-hover',
  'list.highlightForeground': '--em-link-foreground',
  'editorLink.activeForeground': '--em-link-foreground',
  focusBorder: '--em-focus-ring',
  'scrollbarSlider.background': '--em-syntax-editor-scrollbar-bg',
  'scrollbarSlider.hoverBackground': '--em-syntax-editor-scrollbar-hover',
  'scrollbarSlider.activeBackground': '--em-syntax-editor-scrollbar-hover',
} as const;

// Exact Monarch token names (and their dotted descendants) map to the same
// language-independent roles used by the Markdown/Shiki renderer.
const syntaxRoles = {
  comment: ['comment'],
  keyword: ['keyword', 'keyword.flow', 'storage', 'annotation'],
  string: ['string', 'attribute.value'],
  number: ['number', 'constant'],
  function: ['function', 'entity.name.function', 'support.function'],
  type: ['type', 'type.identifier', 'entity.name.type', 'namespace'],
  variable: ['variable', 'identifier', 'metatag'],
  property: ['key', 'property', 'variable.other.property'],
  operator: ['operator', 'delimiter', 'punctuation'],
  tag: ['tag'],
  attribute: ['attribute.name', 'attribute'],
  regexp: ['regexp', 'string.escape', 'escape'],
} as const;

export function buildMonacoTheme(themeId: ThemeId): editor.IStandaloneThemeData {
  const { cssVars, polarity } = getResolvedTheme(themeId);
  const color = (token: string) => toSrgbHex(cssVars[token]);
  const colors = Object.fromEntries(
    Object.entries(editorColors).map(([key, token]) => [key, color(token)])
  );
  const rules: editor.ITokenThemeRule[] = [
    {
      token: '',
      foreground: colors['editor.foreground'].slice(1),
      background: colors['editor.background'].slice(1),
    },
    ...Object.entries(syntaxRoles).flatMap(([role, tokens]) =>
      tokens.map((token) => ({
        token,
        foreground: color(`--em-syntax-${role}`).slice(1),
        ...(role === 'comment' ? { fontStyle: 'italic' } : {}),
      }))
    ),
    { token: 'invalid', foreground: color('--monaco-error-fg').slice(1) },
  ];

  // Do not inherit the built-in theme's hard-coded syntax palette.
  return { base: polarity === 'dark' ? 'vs-dark' : 'vs', inherit: false, rules, colors };
}

export function defineMonacoThemes(monaco: { editor: Pick<typeof editor, 'defineTheme'> }): void {
  for (const { id } of THEME_MANIFEST) {
    monaco.editor.defineTheme(`ply-${id}`, buildMonacoTheme(id));
  }
}

export function getMonacoTheme(effectiveTheme: string): string {
  return `ply-${resolveThemeEntry(effectiveTheme).id}`;
}

export function getMonacoTypography(effectiveTheme: string) {
  const { typography } = getResolvedTheme(resolveThemeEntry(effectiveTheme).id);
  return {
    fontFamily: typography.editorFamily,
    fontSize: typography.editorSize,
    lineHeight: typography.editorLineHeight,
  };
}
