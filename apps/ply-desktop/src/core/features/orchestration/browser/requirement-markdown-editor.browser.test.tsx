import '@tooling/vitest/desktop-styles';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { RequirementMarkdownEditor } from './requirement-markdown-editor';

let container: HTMLElement;
let root: Root;
const onChange = vi.fn<(value: string) => void>();
const editor = () => page.getByRole('textbox', { name: 'Markdown 正文' });

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  onChange.mockClear();
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

async function render(markdown: string, readOnly = false, agentUpdate?: string) {
  await act(async () =>
    root.render(
      <RequirementMarkdownEditor
        markdown={markdown}
        onChange={onChange}
        readOnly={readOnly}
        agentUpdate={agentUpdate}
      />
    )
  );
}

it('renders formatted Markdown and edits directly in the document without rewriting untouched blocks', async () => {
  const emphasis = '保留 _原始强调_ 写法。';
  const table = '| 权限 | 含义 |\n| --- | --- |\n| 买家 | 取消 |';
  const graph = '~~~mermaid\nflowchart LR\nA --> B\n~~~';
  await render(['# 订单规则', '说明文字', emphasis, table, graph].join('\n\n') + '\n');

  await expect.element(editor().getByRole('heading', { name: '订单规则' })).toBeVisible();
  await expect.element(editor().getByRole('cell', { name: '取消' })).toBeVisible();
  await expect.element(editor().getByText(/flowchart LR/)).toBeVisible();
  expect(onChange).not.toHaveBeenCalled();

  await act(async () => {
    await editor().getByText('说明文字').click();
    await userEvent.keyboard('{End}！');
  });
  const latest = onChange.mock.lastCall?.[0];
  expect(latest).toBe(['# 订单规则', '说明文字！', emphasis, table, graph].join('\n\n') + '\n');
  expect(container.querySelector('[data-agent-updated]')).toBeNull();

  // A normal controlled value echo must not replace the editor or reset the cursor.
  const before = editor().element();
  await render(latest!);
  await act(async () => userEvent.keyboard('还在这里'));
  expect(editor().element()).toBe(before);
  expect(onChange.mock.lastCall?.[0]).toContain('说明文字！还在这里');
});

it('retains link definitions when editing a neighboring block and restores the link on reload', async () => {
  const source = '[协议][spec]\n\n[spec]: https://example.test/spec\n\n## 范围\n\n正文';
  await render(source);
  const link = () => editor().getByRole('link', { name: '协议' });
  await expect.element(link()).toHaveAttribute('href', 'https://example.test/spec');

  await act(async () => {
    await editor().getByRole('heading', { name: '范围' }).click();
    await userEvent.keyboard('{End}确认');
  });
  const edited = onChange.mock.lastCall?.[0] ?? '';
  expect(edited).toContain('[协议][spec]');
  expect(edited.match(/\[spec\]: https:\/\/example\.test\/spec/g)).toHaveLength(1);
  expect(edited).toContain('## 范围确认');

  await render('');
  await render(edited);
  await expect.element(link()).toHaveAttribute('href', 'https://example.test/spec');
});

it('locks user edits while streaming, immediately updates text and briefly flashes only changed blocks', async () => {
  const initial = '# 稳定标题\n\n旧正文。\n\n不变的段落。';
  await render(initial);

  // Flip editable in place: a formerly focused editor must not accept stale typing.
  await act(async () => editor().getByText('旧正文。').click());
  await render(initial, true, 'stream-1');
  await expect.element(editor()).toHaveAttribute('contenteditable', 'false');
  await expect.element(editor()).toHaveAttribute('aria-readonly', 'true');
  const preview = editor().element();
  if (!(preview instanceof HTMLElement)) throw new Error('未找到 Markdown 预览');
  await act(async () => preview.focus());
  await expect.element(editor()).toHaveFocus();
  await act(async () => userEvent.keyboard('不应输入'));
  expect(onChange).not.toHaveBeenCalled();

  await render('# 稳定标题\n\n新正\n\n不变的段落。', true, 'stream-1');
  const first = editor().getByText('新正', { exact: true });
  await expect.element(first).toHaveAttribute('data-agent-updated', 'true');
  expect(container.querySelectorAll('[data-agent-updated]')).toHaveLength(1);

  const beforeExpiry = editor().getByText('新正文', { exact: true });
  await render('# 稳定标题\n\n新正文\n\n不变的段落。', true, 'stream-1');
  await expect.element(beforeExpiry).toBeVisible();
  await expect
    .poll(() => container.querySelector('[data-agent-updated]'), { timeout: 3000 })
    .toBeNull();

  const prior = '# 稳定标题\n\n新正文。\n\n不变的段落。';
  await render(prior, true, 'stream-1');
  await expect.element(editor().getByText('新正文。')).toBeVisible();
  expect(container.querySelector('[data-agent-updated]')).toBeNull();

  const final = prior + '\n\n最终新增的段落。';
  await render(final, false, 'stream-1');
  await expect.element(editor()).toHaveAttribute('contenteditable', 'true');
  await expect
    .element(editor().getByText('最终新增的段落。'))
    .toHaveAttribute('data-agent-updated', 'true');
  expect(container.querySelectorAll('[data-agent-updated]')).toHaveLength(1);
  expect(onChange).not.toHaveBeenCalled();
  await act(async () => {
    await editor().getByText('新正文。').click();
    await userEvent.keyboard('{End}可继续编辑');
  });
  expect(onChange.mock.lastCall?.[0]).toContain('新正文。可继续编辑');
});

it('clears streamed change marks when an interrupted Agent restores the previous document', async () => {
  const original = '# 原稿\n\n需要保留的原文。';
  await render(original);
  await render(original, true, 'stopped-run');
  await render('# 原稿\n\n未完成的改写。', true, 'stopped-run');
  await expect
    .element(editor().getByText('未完成的改写。'))
    .toHaveAttribute('data-agent-updated', 'true');
  await render(original, false, 'stopped-run');
  await expect.element(editor().getByText('需要保留的原文。')).toBeVisible();
  expect(container.querySelector('[data-agent-updated]')).toBeNull();
  expect(onChange).not.toHaveBeenCalled();
});

it('does not create image, script or iframe elements from Markdown or raw HTML', async () => {
  await render(
    [
      '# 安全文档',
      '![远程资源](https://example.invalid/image.png)',
      '<iframe src="https://example.invalid/embed"></iframe>',
      '开头 <img src="https://example.invalid/image.png" onerror="alert(1)"> 结尾',
      '<script>globalThis.unexpectedRun = true</script>',
      '[无权限协议](javascript:alert%281%29)',
    ].join('\n\n')
  );

  await expect.element(editor().getByRole('heading', { name: '安全文档' })).toBeVisible();
  expect(
    editor().element().querySelector('img, iframe, script, a[href^="javascript:"]')
  ).toBeNull();
  expect(onChange).not.toHaveBeenCalled();
});
