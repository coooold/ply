import { readdirSync, readFileSync } from 'node:fs';
import { dirname, extname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const workspace = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const sourceRoots = ['apps', 'packages'];
const sourceExtensions = new Set([
  '.css',
  '.scss',
  '.html',
  '.svg',
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mjs',
  '.vue',
  '.svelte',
]);
const skippedDirectories = new Set([
  'node_modules',
  'dist',
  'out',
  'release',
  'build',
  '__generated__',
  '__fixtures__',
  '.git',
]);
const themeSource = 'packages/theme';
const themePrefix = /\bvar\(\s*(--(?:em|monaco|xterm)-[\w-]+)\s*[,)]/g;
const hex = /(?<![a-z0-9/=&])#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{4}|[0-9a-f]{3})(?![a-z0-9-])/gi;
const colorFunction =
  /(?<![a-z0-9-])(?:(?:rgba?|hsla?|hwb|(?:ok)?lch|(?:ok)?lab|device-cmyk)\(\s*(?:[-+.\d]|from\s)|color\(\s*(?:srgb|display-p3|a98-rgb|prophoto-rgb|rec2020|xyz|from)\b)/gi;
const tailwindPalette =
  /(?:^|[\s"'\x60:!])(?:text|bg|border(?:-[trblxyse])?|outline|ring(?:-offset)?|fill|stroke|decoration|divide|shadow|accent|caret|placeholder|from|via|to)-(?:black|white|(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose|taupe|mauve|mist|olive)-\d{2,3})(?=[\s"'\x60!/\]]|$)/g;
const names = new Set(
  `aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray darkgreen darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen darkslateblue darkslategray darkslategrey darkturquoise darkviolet deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray green greenyellow grey honeydew hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine mediumblue mediumorchid mediumpurple mediumseagreen mediumslateblue mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream mistyrose moccasin navajowhite navy oldlace olive olivedrab orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru pink plum powderblue purple rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue slateblue slategray slategrey snow springgreen steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke yellow yellowgreen accentcolor accentcolortext activetext buttonborder buttonface buttontext canvas canvastext field fieldtext graytext highlight highlighttext linktext mark marktext selecteditem selecteditemtext visitedtext`.split(
    ' '
  )
);
const colorProp =
  '(?:color|background(?:-?color)?|border(?:-?(?:top|right|bottom|left|inline|block))?(?:-?color)?|outline(?:-?color)?|(?:box|text)-?shadow|(?:caret|accent|text-decoration|column-rule)-?color|fill|stroke|stop-?color|flood-?color)';
const declaration = new RegExp(
  `(?:^|[\\s{;])(?:${colorProp}|--[\\w-]+)[\\t ]*:\\s*([^;}\\n]+)`,
  'gi'
);
const attribute = new RegExp(`\\b${colorProp}\\s*=\\s*["']([^"']+)["']`, 'gi');
const arbitrary =
  /(?:text|bg|border|outline|ring|fill|stroke|decoration|shadow|from|via|to)-\[([a-z]+)\]/gi;
const nestedNamedColor =
  /\b(?:color-mix|(?:repeating-)?(?:linear|radial|conic)-gradient)\(([^)]*(?:\)[^)]*)?)/gi;

export function colorViolations(source, extension, declaredTokens) {
  const results = new Map();
  function flag(index, value) {
    const line = source.slice(0, index).split('\n').length;
    results.set(`${line}:${value}`, { line, value });
  }
  function checkNamed({ 0: whole, 1: value, index }) {
    const plain = value.trim().replace(/^['"`]|['"`,]$/g, '');
    if (names.has(plain.toLowerCase())) flag(index, plain);
    // Shorthand border and shadow colors, as well as named fallback colors.
    for (const word of plain
      .replace(/var\(--[\w-]+/g, 'var(')
      .matchAll(/(?:^|[\s,(])([a-z]+)(?=[\s,)!]|$)/gi)) {
      if (names.has(word[1].toLowerCase()))
        flag(index + whole.indexOf(value) + word.index, word[1]);
    }
  }
  const code = source.replace(/\/\*[\s\S]*?\*\/|^\s*\/\/[^\n]*|<!--[\s\S]*?-->/gm, (comment) =>
    comment.replace(/[^\n]/g, ' ')
  );
  for (const match of code.matchAll(hex)) {
    // A selector/fragment URL is not a color. Data-URI spellings still count.
    if (/^\s*\{/.test(code.slice(match.index + match[0].length))) continue;
    const prefix = code.slice(code.lastIndexOf('\n', match.index - 1) + 1, match.index);
    if (
      /^#\d{3,8}$/.test(match[0]) &&
      (/\s\/\/[^"'`]*$/.test(prefix) || /\b(?:name|label|title):\s*['"]$/.test(prefix))
    )
      continue;
    flag(match.index, match[0]);
  }
  for (const rule of [
    /%23(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{4}|[0-9a-f]{3})(?![a-z0-9-])/gi,
    colorFunction,
    tailwindPalette,
  ]) {
    for (const match of code.matchAll(rule)) flag(match.index, match[0].trim());
  }
  for (const match of code.matchAll(attribute)) checkNamed(match);
  for (const match of code.matchAll(arbitrary)) checkNamed(match);
  for (const match of code.matchAll(nestedNamedColor)) checkNamed(match);
  if (['.css', '.scss', '.html', '.svg', '.vue', '.svelte'].includes(extension)) {
    for (const match of code.matchAll(declaration)) checkNamed(match);
  } else {
    const styleString = new RegExp(
      /\b/.source + colorProp + /['"]?\s*:\s*['"`]([^'"`]+)['"`]/.source,
      'gi'
    );
    for (const match of code.matchAll(styleString)) checkNamed(match);
    const setProperty = /\bsetProperty\(\s*["'][^"']+["']\s*,\s*["'`]([^"'`]+)["'`]/gi;
    for (const match of code.matchAll(setProperty)) checkNamed(match);
  }
  if (declaredTokens) {
    for (const { 1: token, index } of code.matchAll(themePrefix)) {
      if (!declaredTokens.has(token)) flag(index, `未注册的主题 token ${token}`);
      else if (
        /^--em-(?:neutral|accent|blue|red|green|amber|orange|purple)-(?:\d+|contrast)$/.test(token)
      ) {
        flag(index, `请用语义 token，不直接取底层色阶 ${token}`);
      }
    }
  }
  return [...results.values()];
}

function* walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    const pathFromRoot = relative(workspace, path);
    if (entry.isDirectory()) {
      if (
        skippedDirectories.has(entry.name) ||
        (entry.name.startsWith('.') && entry.name !== '.storybook') ||
        pathFromRoot === themeSource
      )
        continue;
      yield* walk(path);
    } else if (
      entry.isFile() &&
      sourceExtensions.has(extname(path)) &&
      !/\.(?:test|spec)\.[cm]?[jt]sx?$/.test(entry.name) &&
      (/(?:^|\/)(?:src|\.storybook)\//.test(pathFromRoot) ||
        /\.(?:css|scss|html|svg|vue|svelte)$/.test(pathFromRoot))
    ) {
      yield path;
    }
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const declaredTokens = new Set();
  for (const css of ['theme.css', 'semantic.css']) {
    const generated = readFileSync(join(workspace, themeSource, 'src/__generated__', css), 'utf8');
    for (const [, token] of generated.matchAll(/^\s*(--[\w-]+):/gm)) declaredTokens.add(token);
  }
  const errors = [];
  for (const root of sourceRoots) {
    for (const file of walk(join(workspace, root))) {
      for (const item of colorViolations(
        readFileSync(file, 'utf8'),
        extname(file),
        declaredTokens
      )) {
        errors.push(`${relative(workspace, file)}:${item.line}: ${item.value}`);
      }
    }
  }
  if (errors.length) {
    console.error('仅可使用主题中的语义颜色；请修复以下问题：\n' + errors.join('\n'));
    process.exitCode = 1;
  }
}
