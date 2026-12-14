export const EDITOR_THEMES = [
  {id: 'dark', label: '深色', dark: true},
  {id: 'light', label: '浅色', dark: false},
  {id: 'midnight', label: '午夜蓝', dark: true},
  {id: 'warm-light', label: '暖白', dark: false},
  {id: 'high-contrast-dark', label: '高对比深色', dark: true}
] as const

export type EditorTheme = typeof EDITOR_THEMES[number]['id']
export const DEFAULT_EDITOR_THEME = 'dark' satisfies EditorTheme

export function resolveEditorTheme(value: unknown): EditorTheme {
  return EDITOR_THEMES.find(theme => theme.id === value)?.id ?? DEFAULT_EDITOR_THEME
}
