import { style } from '@vanilla-extract/css';
import { vars } from '@styles/theme.css';

/** Debug overlay: dashed outline around the reserved height slot. */
export const debugOverlay = style({
  pointerEvents: 'none',
  position: 'absolute',
  left: 0,
  right: 0,
  top: 0,
  outlineStyle: 'dashed',
  outlineWidth: '1px',
});

/** Debug overlay in OK state — faint green outline. */
export const debugOk = style({
  outlineColor: 'var(--em-foreground-success)',
});

/** Debug overlay in mismatch state — red outline. */
export const debugMismatch = style({
  outlineColor: 'var(--em-foreground-error)',
});

/** Debug label chip — dark background, small monospace text. */
export const debugLabel = style({
  position: 'absolute',
  top: 0,
  left: 0,
  background: 'var(--em-background)',
  paddingLeft: '4px',
  paddingRight: '4px',
  fontSize: 'var(--em-text-micro)',
  lineHeight: 'tight',
  color: 'var(--em-foreground)',
});

/** Debug mismatch text — red. */
export const debugMismatchText = style({
  color: vars.diffDeleted,
});
