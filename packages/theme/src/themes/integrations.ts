import Color from 'colorjs.io';
import { nsName } from '../core/contract/namespace';
import type { Polarity } from '../core/contract/roles';

/**
 * Canvas color slots. Resolve against the shared palette, never add a second
 * per-theme palette for Monaco or xterm. Alpha overlays let syntax text and
 * selection remain legible when drawn on top of diff highlights.
 */
export function integrationColors(vars: Record<string, string>, polarity: Polarity) {
  const get = (name: string) => vars[nsName(name)];
  const translucent = (name: string, alpha: number) => {
    const color = new Color(get(name));
    color.alpha = alpha;
    return color.to('p3').toString({ precision: 5 });
  };
  const cyan = (step: number) =>
    new Color(get(`blue-${step}`))
      .mix(get(`green-${step}`), 0.45, { space: 'oklch' })
      .to('p3')
      .toGamut({ space: 'p3' })
      .toString({ precision: 5 });
  // The backdrop is dimmer than even the lowest workbench surface. Using
  // neutral step 1 directly made dark themes tint the backdrop without dimming it.
  const backdrop = new Color(get(polarity === 'light' ? 'foreground' : 'surface-sunken')).mix(
    '#000000',
    polarity === 'dark' ? 0.65 : 0.25,
    { space: 'srgb' }
  );
  backdrop.alpha = polarity === 'dark' ? 0.68 : 0.48;
  const dialogBackground =
    polarity === 'dark'
      ? new Color(get('surface-elevated-emphasis')).mix(get('foreground'), 0.09, { space: 'oklab' })
      : new Color(get('surface-paper'));
  const editorBg = get('surface-paper');
  const editorFg = get('foreground');
  const selectionBg = translucent('blue-8', 0.4);
  const statusText = polarity === 'dark' ? 9 : 11;
  const brightStatusText = polarity === 'dark' ? 11 : 9;
  return {
    [nsName('backdrop')]: backdrop.to('p3').toString({ precision: 5 }),
    [nsName('dialog-background')]: dialogBackground.to('p3').toString({ precision: 5 }),
    '--monaco-bg': editorBg,
    '--monaco-fg': editorFg,
    '--monaco-error-fg': get('foreground-destructive'),
    '--monaco-line-highlight': get('surface-paper-hover'),
    '--monaco-line-number': get('foreground-muted'),
    '--monaco-gutter': editorBg,
    '--monaco-inserted-text-bg': translucent('green-8', 0.35),
    '--monaco-inserted-line-bg': translucent('green-5', 0.5),
    '--monaco-inserted-text-border': translucent('green-8', 0.55),
    '--monaco-removed-text-bg': translucent('red-8', 0.35),
    '--monaco-removed-line-bg': translucent('red-5', 0.5),
    '--monaco-removed-text-border': translucent('red-8', 0.55),
    '--monaco-unchanged-region-bg': get('background-secondary'),
    '--monaco-diff-border': get('border'),
    '--monaco-diff-diagonal-fill': get('background-2'),
    '--monaco-selection-bg': selectionBg,
    '--monaco-selection-fg': editorFg,
    '--monaco-inactive-selection-bg': translucent('blue-8', 0.2),
    '--xterm-bg': editorBg,
    '--xterm-fg': editorFg,
    '--xterm-cursor': editorFg,
    '--xterm-cursor-accent': editorBg,
    '--xterm-selection-bg': selectionBg,
    '--xterm-selection-fg': editorFg,
    '--xterm-ansi-black': get(polarity === 'dark' ? 'neutral-9' : 'neutral-12'),
    '--xterm-ansi-red': get(`red-${statusText}`),
    '--xterm-ansi-green': get(`green-${statusText}`),
    '--xterm-ansi-yellow': get(`amber-${statusText}`),
    '--xterm-ansi-blue': get(`blue-${statusText}`),
    '--xterm-ansi-magenta': get(`purple-${statusText}`),
    '--xterm-ansi-cyan': cyan(statusText),
    '--xterm-ansi-white': get(polarity === 'dark' ? 'neutral-11' : 'neutral-10'),
    '--xterm-ansi-bright-black': get(polarity === 'dark' ? 'neutral-10' : 'neutral-11'),
    '--xterm-ansi-bright-red': get(`red-${brightStatusText}`),
    '--xterm-ansi-bright-green': get(`green-${brightStatusText}`),
    '--xterm-ansi-bright-yellow': get(`amber-${brightStatusText}`),
    '--xterm-ansi-bright-blue': get(`blue-${brightStatusText}`),
    '--xterm-ansi-bright-magenta': get(`purple-${brightStatusText}`),
    '--xterm-ansi-bright-cyan': cyan(brightStatusText),
    '--xterm-ansi-bright-white': get(polarity === 'dark' ? 'neutral-12' : 'neutral-9'),
  };
}
