import { nsName, nsVar } from '../core/contract/namespace';

const defaultSizes = {
  'file-glyph': 6,
  'overlay-label': 8,
  micro: 10,
  tiny: 11,
  xs: 12,
  sm: 13,
  base: 14,
  lg: 17,
  xl: 20,
  '2xl': 24,
  '3xl': 30,
  '4xl': 36,
};

type SizeRole = keyof typeof defaultSizes;

type Weight = 'normal' | 'medium' | 'semibold';

// Family, scale size, weight and line height for each prose role.
const proseRoles: Record<string, readonly ['sans' | 'mono', SizeRole, Weight, number, string?]> = {
  body: ['sans', 'base', 'normal', 1.43],
  'body-bold': ['sans', 'base', 'semibold', 1.43],
  'body-italic': ['sans', 'base', 'normal', 1.43, 'italic'],
  'body-link': ['sans', 'base', 'normal', 1.43],
  h1: ['sans', 'xl', 'medium', 1.4],
  h2: ['sans', 'lg', 'medium', 1.47],
  h3: ['sans', 'base', 'medium', 1.57],
  section: ['sans', 'sm', 'normal', 1.38],
  caption: ['sans', 'xs', 'medium', 1.33],
  description: ['sans', 'sm', 'normal', 1.38],
  'inline-code': ['mono', 'xs', 'normal', 1.67],
  code: ['mono', 'sm', 'normal', 1.54],
  'code-lang': ['sans', 'tiny', 'medium', 1.45],
  mention: ['sans', 'base', 'semibold', 1.43],
};

const lineHeights: Record<SizeRole, number> = {
  'file-glyph': 1,
  'overlay-label': 1,
  micro: 1.2,
  tiny: 1.3,
  xs: 1.5,
  sm: 1.5,
  base: 1.5,
  lg: 1.5,
  xl: 1.4,
  '2xl': 1.3,
  '3xl': 1.2,
  '4xl': 1.1,
};

export interface ThemeTypography {
  sansFamily: string;
  monoFamily: string;
  sizes: Record<SizeRole, number>;
  editorFamily: string;
  editorSize: number;
  editorLineHeight: number;
  terminalFamily: string;
  terminalSize: number;
}

export type ThemeTypographyInput = Partial<Omit<ThemeTypography, 'sizes'>> & {
  sizes?: Partial<ThemeTypography['sizes']>;
};

const sansFamily = "'Inter Variable', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
const monoFamily = "'JetBrains Mono Variable', 'JetBrains Mono', Menlo, Monaco, monospace";
const terminalFamily = 'Menlo, Monaco, Consolas, monospace';

export function resolveTypography(input: ThemeTypographyInput = {}): ThemeTypography {
  return {
    sansFamily,
    monoFamily,
    editorFamily: input.monoFamily ?? monoFamily,
    editorSize: 13,
    editorLineHeight: 20,
    terminalFamily,
    terminalSize: 13,
    ...input,
    sizes: { ...defaultSizes, ...input.sizes },
  };
}

export function typographyCss(typography: ThemeTypography): Record<string, string> {
  const vars = {
    [nsName('font-sans')]: typography.sansFamily,
    [nsName('font-mono')]: typography.monoFamily,
    [nsName('font-editor')]: typography.editorFamily,
    [nsName('font-size-editor')]: `${typography.editorSize}px`,
    [nsName('line-height-editor')]: `${typography.editorLineHeight}px`,
    [nsName('font-terminal')]: typography.terminalFamily,
    [nsName('font-size-terminal')]: `${typography.terminalSize}px`,
  };
  for (const role of Object.keys(defaultSizes) as SizeRole[]) {
    vars[nsName(`text-${role}`)] = `${typography.sizes[role]}px`;
    vars[nsName(`text-${role}--line-height`)] = String(lineHeights[role]);
  }
  for (const [role, [family, size, weight, lineHeight, style]] of Object.entries(proseRoles)) {
    const name = `type-${role}`;
    vars[nsName(`${name}-font-family`)] = nsVar(`font-${family}`);
    vars[nsName(`${name}-font-size`)] = nsVar(`text-${size}`);
    vars[nsName(`${name}-font-weight`)] = nsVar(`font-weight-${weight}`);
    vars[nsName(`${name}-line-height`)] = String(lineHeight);
    if (style) vars[nsName(`${name}-font-style`)] = style;
  }
  return vars;
}
