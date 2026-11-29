import assert from 'node:assert/strict';
import { test } from 'node:test';
import { colorViolations } from './check-theme-colors.mjs';

test('rejects literal colors in owned styles, components, and illustrations', () => {
  const samples = [
    ['.css', '.a { color: red; background-color: #123; border: 1px solid midnightblue }'],
    ['.css', '.a { color: var(--em-foreground, black); }'],
    ['.css', '.a { background: linear-gradient(var(--em-background), white); }'],
    ['.css', '.a { --own-color: rebeccapurple; }'],
    ['.tsx', 'const Icon = () => <path fill="#feed" />;'],
    ['.tsx', 'const Icon = () => <path fill="gold" />;'],
    ['.tsx', 'const style = { color: "red" };'],
    ['.tsx', 'const style = { "backgroundColor": "rebeccapurple" };'],
    ['.tsx', 'const style = { color: `tomato` };'],
    ['.tsx', 'node.style.setProperty("--component-shadow", "tomato");'],
    ['.tsx', 'const classes = "hover:text-amber-500 bg-white fill-[navy]";'],
    ['.tsx', 'const classes = "shadow-[0_0_0_rgba(0,0,0,.4)]";'],
    ['.svg', '<stop stop-color="color(display-p3 1 0 0)" />'],
    ['.css', '.a { mask: url("data:image/svg+xml,%3Cpath fill=%22%23fff%22/%3E"); }'],
  ];
  for (const [extension, input] of samples) {
    assert.notEqual(colorViolations(input, extension).length, 0, input);
  }
});

test('allows theme references, transparency, and identifier-shaped non-colors', () => {
  assert.deepEqual(
    colorViolations(
      '#abc { background: color-mix(in srgb, var(--em-background) 30%, transparent); color: currentColor; }',
      '.css'
    ),
    []
  );
  assert.deepEqual(
    colorViolations('const issue = { name: "#101" };\nconst size = 1; // see #123', '.ts'),
    []
  );
});

test('checks the names of referenced desktop, editor, and terminal theme tokens', () => {
  const tokens = new Set(['--em-foreground', '--xterm-bg', '--em-blue-10']);
  assert.deepEqual(colorViolations('.x { color: var(--em-foreground); }', '.css', tokens), []);
  const mistakes = colorViolations(
    '.x { color: var(--em-typo); background: var(--monaco-unregistered); border-color: var(--em-blue-10); }',
    '.css',
    tokens
  );
  assert.deepEqual(
    mistakes.map(({ value }) => value),
    [
      '未注册的主题 token --em-typo',
      '未注册的主题 token --monaco-unregistered',
      '请用语义 token，不直接取底层色阶 --em-blue-10',
    ]
  );
});
