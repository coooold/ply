import { style } from '@vanilla-extract/css';
import { vars } from '@theme/core/contract/contract.css';
import { tokenVars } from '@theme/tokens.css';

export const root = style({
  '@layer': {
    recipes: {
      position: 'sticky',
      insetBlockEnd: 0,
      zIndex: 1,
      inlineSize: '100%',
      maxInlineSize: '54rem',
      boxSizing: 'border-box',
      marginInline: 'auto',
      marginBlockStart: tokenVars.space4,
      paddingBlockEnd: tokenVars.space2,
      paddingInline: tokenVars.space2,
    },
  },
});

export const surface = style({
  '@layer': {
    recipes: {
      display: 'grid',
      gridTemplateColumns: 'minmax(0, 1fr) auto',
      alignItems: 'end',
      gap: tokenVars.space1,
      padding: tokenVars.space2,
      borderRadius: tokenVars.radiusXl,
      backgroundColor: vars.surfaceBaseEmphasis,
      boxShadow: vars.shadowMd,
    },
  },
});

export const input = style({
  '@layer': {
    recipes: {
      inlineSize: '100%',
      minBlockSize: '2rem',
      maxBlockSize: '9rem',
      overflowY: 'auto',
      resize: 'none',
      boxSizing: 'border-box',
      padding: `${tokenVars.space1_5} ${tokenVars.space2}`,
      border: 0,
      borderRadius: tokenVars.radiusMd,
      backgroundColor: 'transparent',
      color: vars.foreground,
      fontFamily: 'inherit',
      fontSize: tokenVars.textSm,
      lineHeight: tokenVars.textSmLineHeight,
      // CSS field sizing grows with line breaks; only committed Chromium versions run the workbench.
      // @ts-ignore — not yet in vanilla-extract's CSS type definitions
      fieldSizing: 'content',
      selectors: {
        '&::placeholder': { color: vars.foregroundMuted, opacity: 1 },
        '&:focus-visible': { outline: `2px solid ${vars.borderPrimary}`, outlineOffset: '-2px' },
        '&:disabled, &:read-only': { color: vars.foregroundMuted },
      },
    },
  },
});

export const actions = style({
  '@layer': {
    recipes: {
      display: 'flex',
      alignItems: 'center',
      gap: tokenVars.space1,
    },
  },
});

export const activity = style({
  '@layer': {
    recipes: {
      position: 'relative',
      minInlineSize: 0,
      blockSize: '1.5rem',
      marginBlockStart: tokenVars.space1,
      paddingInline: tokenVars.space2,
      borderRadius: tokenVars.radiusMd,
      backgroundColor: vars.surfaceBaseEmphasis,
      color: vars.foregroundMuted,
      fontSize: tokenVars.textXs,
      lineHeight: '1.5rem',
      overflow: 'hidden',
      textOverflow: 'ellipsis',
      whiteSpace: 'nowrap',
      selectors: {
        '&:empty': { backgroundColor: 'transparent' },
        '&[data-running]': { paddingInlineStart: tokenVars.space5 },
        '&[data-running]::before': {
          content: '',
          position: 'absolute',
          insetInlineStart: tokenVars.space2,
          insetBlockStart: '50%',
          transform: 'translateY(-50%)',
          inlineSize: '0.375rem',
          blockSize: '0.375rem',
          borderRadius: tokenVars.radiusFull,
          backgroundColor: vars.primaryButtonBackground,
        },
      },
    },
  },
});
