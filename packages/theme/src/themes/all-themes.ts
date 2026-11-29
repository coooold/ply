import { darkPlusTheme } from './dark-plus.theme';
import { darkTheme } from './dark.theme';
import { lightPlusTheme } from './light-plus.theme';
import { lightTheme } from './light.theme';
import { solarizedDarkTheme } from './solarized-dark.theme';
import { solarizedLightTheme } from './solarized-light.theme';

// Code generation only. Apps import the lightweight generated manifest or the
// precomputed runtime values without running the palette generator at startup.
export const ALL_THEMES = [
  lightTheme,
  darkTheme,
  lightPlusTheme,
  darkPlusTheme,
  solarizedLightTheme,
  solarizedDarkTheme,
];
