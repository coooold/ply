import { keyframes, style } from '@vanilla-extract/css';
import { fieldFocusHighlight } from '@styles/recipes/field-shell.css';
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
      alignItems: 'end',
      gap: tokenVars.space1,
      padding: tokenVars.space2,
      borderRadius: tokenVars.radiusXl,
      backgroundColor: vars.surfaceBaseEmphasis,
      boxShadow: vars.shadowMd,
    },
  },
});

export const surfaceGrid = style({
  '@layer': {
    recipes: {
      display: 'grid',
      gridTemplateColumns: 'minmax(0, 1fr) auto',
    },
  },
});

export const surfaceWithActions = style({
  '@layer': {
    recipes: {
      display: 'flex',
      flexWrap: 'wrap',
    },
  },
});

export const multilineSurface = style({
  '@layer': {
    recipes: {
      display: 'grid',
      gridTemplateColumns: 'minmax(0, 1fr)',
    },
  },
});

export const input = style([
  fieldFocusHighlight,
  {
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
          '&:disabled, &:read-only': { color: vars.foregroundMuted },
          '&[data-multiline]': { overflowWrap: 'anywhere' },
          '&[data-multiline]:read-only': { backgroundColor: vars.surfaceBase },
        },
      },
    },
  },
]);

export const inputWithActions = style({
  '@layer': {
    recipes: {
      flex: '1 1 12rem',
      minInlineSize: 0,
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

export const wrappingActions = style({
  '@layer': {
    recipes: {
      minInlineSize: 0,
      maxInlineSize: '100%',
      marginInlineStart: 'auto',
      flexWrap: 'wrap',
      justifyContent: 'end',
    },
  },
});

export const footer = style({
  '@layer': {
    recipes: {
      display: 'flex',
      flexWrap: 'wrap',
      alignItems: 'center',
      gap: tokenVars.space2,
      minInlineSize: 0,
      paddingBlockStart: tokenVars.space1,
    },
  },
});

export const newlineHint = style({
  '@layer': {
    recipes: {
      paddingInlineStart: tokenVars.space2,
      color: vars.foregroundMuted,
      fontSize: tokenVars.textXs,
      lineHeight: tokenVars.textXsLineHeight,
    },
  },
});

export const activity = style({
  '@layer': {
    recipes: {
      position: 'relative',
      minInlineSize: 0,
      color: vars.foregroundMuted,
      fontSize: tokenVars.textXs,
      selectors: {
        '&[data-running]::before': {
          content: '',
          position: 'absolute',
          insetBlockStart: '0.5lh',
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

export const activityStrip = style({
  '@layer': {
    recipes: {
      blockSize: '1.5rem',
      marginBlockStart: tokenVars.space1,
      paddingInline: tokenVars.space2,
      borderRadius: tokenVars.radiusMd,
      backgroundColor: vars.surfaceBaseEmphasis,
      lineHeight: '1.5rem',
      overflow: 'hidden',
      textOverflow: 'ellipsis',
      whiteSpace: 'nowrap',
      selectors: {
        '&:empty': { backgroundColor: 'transparent' },
        '&[data-running]': { paddingInlineStart: tokenVars.space5 },
        '&[data-running]::before': { insetInlineStart: tokenVars.space2 },
      },
    },
  },
});

export const inlineActivity = style({
  '@layer': {
    recipes: {
      flex: '1 1 9rem',
      paddingInlineStart: tokenVars.space2,
      lineHeight: tokenVars.textXsLineHeight,
      overflowWrap: 'anywhere',
      selectors: {
        // Keep the live region mounted before content changes without taking up layout space.
        '&:empty': { position: 'absolute', inlineSize: 0, blockSize: 0, paddingInlineStart: 0 },
        '&[data-running]': { paddingInlineStart: tokenVars.space5 },
        '&[data-running]::before': { insetInlineStart: tokenVars.space2 },
      },
    },
  },
});

export const progressStatus = style({
  '@layer': {
    recipes: {
      display: 'flex',
      alignItems: 'center',
      gap: tokenVars.space2,
      marginBlockStart: tokenVars.space1,
      padding: `${tokenVars.space1} ${tokenVars.space2}`,
      borderRadius: tokenVars.radiusMd,
      backgroundColor: vars.surfaceBaseEmphasis,
      lineHeight: tokenVars.textXsLineHeight,
      selectors: {
        // An empty live region still exists for subsequent updates.
        '&:empty': {
          position: 'absolute',
          inlineSize: 0,
          blockSize: 0,
          marginBlockStart: 0,
          padding: 0,
        },
      },
    },
  },
});

export const progressDescription = style({
  '@layer': {
    recipes: {
      display: 'flex',
      flex: '1 1 auto',
      flexWrap: 'wrap',
      alignItems: 'baseline',
      gap: `${tokenVars.space0_5} ${tokenVars.space2}`,
      minInlineSize: 0,
    },
  },
});

export const progressProvider = style({
  '@layer': {
    recipes: {
      color: vars.foreground,
      fontWeight: 600,
    },
  },
});

export const progressMessage = style({
  '@layer': {
    recipes: {
      minInlineSize: 0,
      overflowWrap: 'anywhere',
    },
  },
});

export const progressTrack = style({
  '@layer': {
    recipes: {
      flexShrink: 0,
      inlineSize: '2.5rem',
      blockSize: '0.1875rem',
      borderRadius: tokenVars.radiusFull,
      overflow: 'hidden',
      backgroundColor: vars.surfaceSelected,
    },
  },
});

const progressSweep = keyframes({
  from: { transform: 'translateX(0)' },
  to: { transform: 'translateX(185%)' },
});

export const progressMotion = style({
  '@layer': {
    recipes: {
      display: 'block',
      inlineSize: '35%',
      blockSize: '100%',
      borderRadius: tokenVars.radiusFull,
      backgroundColor: vars.primaryButtonBackground,
      transform: 'translateX(92.5%)',
      '@media': {
        '(prefers-reduced-motion: no-preference)': {
          animation: `${progressSweep} 1.2s ease-in-out infinite alternate`,
        },
      },
    },
  },
});
