import { defineTheme } from '../core/define-theme';

// Midnight-indigo editor, lighter violet-slate workbench and iris controls.
// Blue-violet neutrals deliberately contrast with Solarized Dark's blue-green.
export const darkPlusTheme = defineTheme({
  id: 'dark-plus',
  label: 'Dark+',
  polarity: 'dark',
  accent: { hue: 285, chroma: 0.17 },
  background: { lightness: 0.232 },
  contrast: 'high',
  scales: {
    neutral: [
      '#191932',
      '#232346',
      '#2c2e55',
      '#373963',
      '#414773',
      '#4b5483',
      '#5c6697',
      '#707bab',
      '#8995c4',
      '#9eadd6',
      '#b9c6eb',
      '#e3eafe',
    ],
  },
  surfaceLightness: {
    sunken: 0.205,
    base: 0.268,
    'base-emphasis': 0.301,
    elevated: 0.329,
    'elevated-emphasis': 0.367,
    paper: 0.234,
  },
  syntax: {
    generate: true,
    roleOverrides: {
      keyword: 'blue.11',
      string: 'orange.11',
      function: 'purple.11',
    },
  },
});
