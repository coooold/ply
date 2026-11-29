/**
 * tokens.css.ts — Non-color design token references in Vanilla Extract.
 *
 * Font family and size values come from @ply/theme; this file only declares
 * references. Font weights and animation values are emitted by the VE build.
 *
 * Spacing and radius tokens are reference-only here; their values are generated
 * by @ply/theme into the default density vars and .density-* classes.
 *
 * Exports a typed `tokenVars` contract so consumers can reference these tokens
 * with full TypeScript safety rather than raw `'var(--text-sm)'` strings.
 * The sprinkles fontSize / fontWeight / fontFamily / borderRadius / spacing
 * properties use these refs.
 */

import { nsName } from '@ply/theme';
import { createGlobalThemeContract, globalStyle } from '@vanilla-extract/css';

// ── Primitive non-color token contract ────────────────────────────────────────

export const tokenVars = createGlobalThemeContract(
  {
    // Font families
    fontSans: 'font-sans',
    fontMono: 'font-mono',

    // Font weight scale
    fontWeightNormal: 'font-weight-normal',
    fontWeightMedium: 'font-weight-medium',
    fontWeightSemibold: 'font-weight-semibold',

    // Primitive type size scale
    textMicro: 'text-micro',
    textMicroLineHeight: 'text-micro--line-height',
    textTiny: 'text-tiny',
    textTinyLineHeight: 'text-tiny--line-height',
    textXs: 'text-xs',
    textXsLineHeight: 'text-xs--line-height',
    textSm: 'text-sm',
    textSmLineHeight: 'text-sm--line-height',
    textBase: 'text-base',
    textBaseLineHeight: 'text-base--line-height',
    textLg: 'text-lg',
    textLgLineHeight: 'text-lg--line-height',
    textXl: 'text-xl',
    textXlLineHeight: 'text-xl--line-height',
    text2xl: 'text-2xl',
    text2xlLineHeight: 'text-2xl--line-height',

    // Radius scale
    radius: 'radius',
    radiusXs: 'radius-xs',
    radiusSm: 'radius-sm',
    radiusMd: 'radius-md',
    radiusLg: 'radius-lg',
    radiusXl: 'radius-xl',
    radius2xl: 'radius-2xl',
    radiusFull: 'radius-full',

    // Spacing scale (4px base grid, Tailwind-style step names)
    space0: 'space-0',
    space0_5: 'space-0-5',
    space1: 'space-1',
    space1_5: 'space-1-5',
    space2: 'space-2',
    space2_5: 'space-2-5',
    space3: 'space-3',
    space3_5: 'space-3-5',
    space4: 'space-4',
    space5: 'space-5',
    space6: 'space-6',
    space7: 'space-7',
    space8: 'space-8',
    space10: 'space-10',
    space12: 'space-12',

    // Named animation shorthands
    animateAccordionDown: 'animate-accordion-down',
    animateAccordionUp: 'animate-accordion-up',
    animatePanelBlurIn: 'animate-panel-blur-in',
    animatePanelBlurOut: 'animate-panel-blur-out',
  },
  (name) => nsName(name ?? '')
);

export type TokenVars = typeof tokenVars;

// ── Assign static values at :root ─────────────────────────────────────────────

globalStyle(':root', {
  vars: {
    // Font weight scale
    [tokenVars.fontWeightNormal]: '400',
    [tokenVars.fontWeightMedium]: '500',
    [tokenVars.fontWeightSemibold]: '600',

    // Named animation shorthands
    [tokenVars.animateAccordionDown]: 'accordion-down 0.2s ease-out',
    [tokenVars.animateAccordionUp]: 'accordion-up 0.2s ease-out',
    [tokenVars.animatePanelBlurIn]: 'panel-blur-in 220ms cubic-bezier(0.22, 1, 0.36, 1)',
    [tokenVars.animatePanelBlurOut]: 'panel-blur-out 140ms ease-in',
  },
});
