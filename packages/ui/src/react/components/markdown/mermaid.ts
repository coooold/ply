/**
 * Mermaid rendering via beautiful-mermaid: synchronous source → SVG string,
 * themed with `--em-*` CSS variables so one cached SVG adapts to light/dark
 * without re-rendering (mirrors chat-ui's renderMermaid). Results are kept in
 * a bounded LRU keyed by diagram source.
 */

import { type ThemeId } from '@ply/theme/manifest';
import { getResolvedTheme } from '@ply/theme/resolved';
import { renderMermaidSVG } from 'beautiful-mermaid';

export type MermaidRenderResult =
  | { kind: 'svg'; svg: string }
  | { kind: 'error'; message: string | null };

const MERMAID_CACHE_MAX = 100;

const mermaidCache = new Map<string, MermaidRenderResult>();

function errorMessage(error: unknown): string | null {
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === 'string' && error) return error;
  return null;
}

export function renderMermaid(source: string, isolatedThemeId?: ThemeId): MermaidRenderResult {
  const key = (isolatedThemeId ? `image:${isolatedThemeId}:` : 'inline:') + source;
  const cached = mermaidCache.get(key);
  if (cached) {
    // LRU refresh.
    mermaidCache.delete(key);
    mermaidCache.set(key, cached);
    return cached;
  }

  let result: MermaidRenderResult;
  try {
    // An SVG rendered as an image does not inherit the page's CSS custom properties.
    const theme = isolatedThemeId ? getResolvedTheme(isolatedThemeId) : null;
    const color = (token: string) => theme?.cssVars[token] ?? `var(${token})`;
    const svg = renderMermaidSVG(source, {
      transparent: true,
      bg: color('--em-background'),
      fg: color('--em-foreground'),
      line: color('--em-foreground-muted'),
      muted: color('--em-foreground-passive'),
      surface: color('--em-background-1'),
      border: color('--em-border'),
    });
    result = { kind: 'svg', svg };
  } catch (error) {
    result = { kind: 'error', message: errorMessage(error) };
  }

  if (mermaidCache.size >= MERMAID_CACHE_MAX) {
    mermaidCache.delete(mermaidCache.keys().next().value!);
  }
  mermaidCache.set(key, result);
  return result;
}
