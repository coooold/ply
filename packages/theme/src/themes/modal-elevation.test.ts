import Color from 'colorjs.io';
import { describe, expect, it } from 'vitest';
import { ALL_THEMES } from './all-themes';

function composite(foreground: Color, background: Color) {
  const overlay = foreground.to('srgb');
  const base = background.to('srgb');
  const blendChannel = (index: 0 | 1 | 2) =>
    base.coords[index] * (1 - overlay.alpha) + overlay.coords[index] * overlay.alpha;
  return new Color('srgb', [blendChannel(0), blendChannel(1), blendChannel(2)]);
}

describe('modal elevation', () => {
  it.each(ALL_THEMES)(
    '$id separates a modal from the dimmed workbench without a ring',
    ({ cssVars }) => {
      const dialog = new Color(cssVars['--em-dialog-background']);
      const backdrop = new Color(cssVars['--em-backdrop']);
      expect(dialog.alpha).toBe(1);
      for (const token of ['--em-foreground', '--em-foreground-muted']) {
        expect(dialog.contrastWCAG21(new Color(cssVars[token])), token).toBeGreaterThanOrEqual(4.5);
      }
      for (const token of [
        '--em-background',
        '--em-surface-paper',
        '--em-surface-elevated-emphasis',
      ]) {
        const dimmed = composite(backdrop, new Color(cssVars[token]));
        expect(dialog.contrastWCAG21(dimmed), token).toBeGreaterThanOrEqual(1.6);
      }
    }
  );
});
