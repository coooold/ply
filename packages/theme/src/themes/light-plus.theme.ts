import { defineTheme } from '../core/define-theme';

// Cobalt controls and blue-gray workbench chrome, with a lighter cool-blue
// editor canvas. Keep this recognizably cool next to Light and Solarized Light.
export const lightPlusTheme = defineTheme({
  id: 'light-plus',
  label: 'Light+',
  polarity: 'light',
  accent: { hue: 257, chroma: 0.18 },
  background: { lightness: 0.955 },
  scales: {
    neutral: [
      '#e9f2fd',
      '#dceafd',
      '#d0e2fa',
      '#c1d8f5',
      '#acc9ef',
      '#96b8e2',
      '#7fa4d0',
      '#678bbb',
      '#4c73a4',
      '#385a87',
      '#294567',
      '#132940',
    ],
  },
  surfaceLightness: {
    sunken: 0.894,
    base: 0.936,
    'base-emphasis': 0.961,
    elevated: 0.982,
    'elevated-emphasis': 0.92,
    paper: 0.97,
  },
  tweaks: {
    accent: { steps: { 9: { l: -0.05 }, 10: { l: -0.05 } } },
  },
  syntax: {
    generate: true,
    roleOverrides: {
      comment: 'neutral.11',
      keyword: 'blue.11',
      string: 'red.11',
      function: 'purple.11',
      operator: 'neutral.10',
    },
  },
});
