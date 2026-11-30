import '@tooling/vitest/desktop-styles';
import { deferred } from '@ply/shared/testing';
import { act, type ComponentProps } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import type { Json } from '../api/plugins/protocol';
import type { RequirementAnalysisCheckpoint } from '../api/plugins/schemas';
import type {
  RequirementDraftSave,
  RequirementDraftSaveAck,
} from './use-requirement-draft-autosave';
import { WorkbenchRequirementAnalysis } from './workbench-requirement-analysis';

const initial = {
  documentInstructions: '锁定的说明不直接显示',
  round: 0,
  canRevise: true,
  suggestion: {
    title: '取消订单',
    goals: ['取消未支付订单'],
    successCriteria: ['订单显示已取消'],
    questions: [],
    outOfScope: ['退款'],
    markdown: '# 取消订单\n\nOnly unpaid orders.',
  },
} satisfies RequirementAnalysisCheckpoint;
const editor = page.getByRole('textbox', { name: 'Markdown 正文' });
const save = page.getByRole('button', { name: '保存修改' });
const finish = page.getByRole('button', { name: '开始验收' });
const send = page.getByRole('button', { name: '发送' });

let container: HTMLDivElement;
let root: Root;
const submit = vi.fn((_value: Json) => Promise.resolve(true));

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  submit.mockClear();
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

async function render(
  analysis: RequirementAnalysisCheckpoint | undefined,
  other?: Partial<ComponentProps<typeof WorkbenchRequirementAnalysis>>
) {
  await act(async () =>
    root.render(
      <WorkbenchRequirementAnalysis analysis={analysis} busy={false} onSubmit={submit} {...other} />
    )
  );
}

async function appendToParagraph(text: string, addition: string) {
  await act(async () => {
    const paragraph = editor.getByText(text, { exact: true });
    await paragraph.click();
    const range = document.createRange();
    range.selectNodeContents(paragraph.element());
    range.collapse(false);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    // Let the editor observe the explicit caret before pasting. A single paste
    // keeps slow browser keystrokes from triggering autosave mid-edit.
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/plain', addition);
    paragraph
      .element()
      .dispatchEvent(
        new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData })
      );
  });
}

it('澄清输入用 Enter 换行，并用 Shift+Enter 发送', async () => {
  await render({ ...initial, formId: 'clarification-form' });
  const composer = page.getByRole('textbox', { name: '补充澄清' });
  const sendButton = page.getByRole('button', { name: '发送', exact: true });
  await expect.element(sendButton).toBeDisabled();
  await expect.element(sendButton).toHaveAttribute('aria-keyshortcuts', 'Shift+Enter');

  await act(async () => composer.fill('第一行'));
  const singleLineHeight = composer.element().clientHeight;
  await act(async () => userEvent.keyboard('{Enter}Second line'));
  await expect.element(composer).toHaveValue('第一行\nSecond line');
  expect(composer.element().clientHeight).toBeGreaterThan(singleLineHeight);
  expect(submit).not.toHaveBeenCalled();

  await act(async () => userEvent.keyboard('{Shift>}{Enter}{/Shift}'));
  expect(submit).toHaveBeenCalledExactlyOnceWith(
    { kind: 'revise', feedback: '第一行\nSecond line' },
    'clarification-form'
  );
});

it('正文失焦自动保存，下一检查点不反复弹澄清或丢输入', async () => {
  const questions = [
    { question: '谁可以取消订单？', options: ['下单用户', '有权限的客服人员'] },
    { question: '游客可以取消吗？', options: ['不可以', '凭订单验证后可以'] },
  ];
  const original = { ...initial, formId: 'base-form', clarificationQuestions: questions };
  const onSaveDraft = vi.fn(async (value: RequirementDraftSave) => ({
    requestId: 'saved-form',
    markdown: value.markdown,
    criteria: initial.suggestion.successCriteria.join('\n'),
  }));
  await render(original, { onSaveDraft });
  const dialog = page.getByRole('dialog', { name: '需求澄清' });
  await expect.element(dialog).toBeVisible();
  await act(async () => dialog.getByRole('radio', { name: '下单用户' }).click());
  await render(original, { onSaveDraft, visible: false });
  await expect.element(dialog).not.toBeInTheDocument();
  await expect.element(save).not.toBeInTheDocument();
  const sameEditor = editor.element();
  await appendToParagraph('Only unpaid orders.', ' Keep old rules.');
  const outside = document.body.appendChild(document.createElement('button'));
  try {
    await act(async () => outside.focus());
    expect(onSaveDraft).toHaveBeenCalledExactlyOnceWith(
      { kind: 'save', markdown: expect.stringContaining('Only unpaid orders. Keep old rules.') },
      'base-form'
    );
  } finally {
    outside.remove();
  }
  const committed = onSaveDraft.mock.calls[0][0].markdown;
  await render(
    {
      ...original,
      round: 1,
      formId: 'saved-form',
      suggestion: { ...initial.suggestion, markdown: committed },
    },
    { onSaveDraft }
  );
  // The reopened modal hides the unchanged editor from accessibility queries.
  expect(container.querySelector('[role="textbox"][aria-label="Markdown 正文"]')).toBe(sameEditor);
  await expect.element(dialog).toBeVisible();
  await expect
    .element(dialog.getByRole('radio', { name: '下单用户' }))
    .toHaveAttribute('aria-checked', 'true');
  await act(async () => dialog.getByRole('button', { name: '下一题' }).click());
  await act(async () => dialog.getByRole('radio', { name: '不可以' }).click());
  await act(async () => dialog.getByRole('button', { name: '提交答复' }).click());
  expect(submit).toHaveBeenCalledExactlyOnceWith(
    { kind: 'clarify', answers: ['下单用户', '不可以'] },
    'saved-form'
  );
});

it('离开时继续等待保存确认，并用新表单 ID 写出最后的本地修改', async () => {
  const first = deferred<RequirementDraftSaveAck | undefined>();
  const onSaveDraft = vi
    .fn<
      (
        value: RequirementDraftSave,
        requestId: string
      ) => Promise<RequirementDraftSaveAck | undefined>
    >()
    .mockReturnValueOnce(first.promise)
    .mockImplementation(async (value) => ({
      requestId: 'form-3',
      markdown: value.markdown,
      criteria: '订单显示已取消',
    }));
  await render({ ...initial, formId: 'form-1' }, { onSaveDraft });
  await appendToParagraph('Only unpaid orders.', ' First.');
  await vi.waitFor(() => expect(onSaveDraft).toHaveBeenCalledOnce());
  await expect.element(editor).toHaveAttribute('aria-readonly', 'false');
  await appendToParagraph('Only unpaid orders. First.', ' Latest.');
  await act(async () => root.render(<div>已离开需求</div>));
  expect(onSaveDraft).toHaveBeenCalledOnce();
  first.resolve({
    requestId: 'form-2',
    markdown: onSaveDraft.mock.calls[0][0].markdown,
    criteria: '订单显示已取消',
  });
  await vi.waitFor(() => expect(onSaveDraft).toHaveBeenCalledTimes(2));
  expect(onSaveDraft.mock.calls[1]).toEqual([
    { kind: 'save', markdown: expect.stringContaining('Only unpaid orders. First. Latest.') },
    'form-2',
  ]);
});

it.each([true, false])(
  '原保存失败后按原操作重放，再保存或提交最新修改（离开：%s）',
  async (leave) => {
    const first = deferred<RequirementDraftSaveAck | undefined>();
    const onSaveDraft = vi
      .fn<
        (
          value: RequirementDraftSave,
          requestId: string
        ) => Promise<RequirementDraftSaveAck | undefined>
      >()
      .mockReturnValueOnce(first.promise)
      .mockImplementation(async (value, id) => ({
        requestId: id === 'form-1' ? 'form-2' : 'form-3',
        markdown: value.markdown,
        criteria: '订单显示已取消',
      }));
    await render({ ...initial, formId: 'form-1' }, { onSaveDraft });
    await appendToParagraph('Only unpaid orders.', ' First.');
    await vi.waitFor(() => expect(onSaveDraft).toHaveBeenCalledOnce());
    await appendToParagraph('Only unpaid orders. First.', ' Latest.');
    if (leave) await act(async () => root.render(<div>已离开需求</div>));
    else await act(async () => finish.click());
    expect(onSaveDraft).toHaveBeenCalledOnce();
    expect(submit).not.toHaveBeenCalled();
    await act(async () => first.resolve(undefined));
    await vi.waitFor(() => expect(onSaveDraft).toHaveBeenCalledTimes(leave ? 3 : 2));
    expect(onSaveDraft.mock.calls[1]).toEqual(onSaveDraft.mock.calls[0]);
    if (leave) {
      expect(onSaveDraft.mock.calls[2]).toEqual([
        { kind: 'save', markdown: expect.stringContaining('First. Latest.') },
        'form-2',
      ]);
    } else {
      await vi.waitFor(() => expect(submit).toHaveBeenCalledOnce());
      expect(submit).toHaveBeenCalledWith(
        {
          kind: 'submit',
          markdown: expect.stringContaining('First. Latest.'),
          successCriteria: initial.suggestion.successCriteria,
        },
        'form-2'
      );
    }
  }
);

it('等待的写入和有界重放都失败时，明确阻止开始验收并保留本地稿', async () => {
  const first = deferred<RequirementDraftSaveAck | undefined>();
  const onSaveDraft = vi.fn().mockReturnValueOnce(first.promise).mockResolvedValue(undefined);
  await render({ ...initial, formId: 'form-1' }, { onSaveDraft });
  await appendToParagraph('Only unpaid orders.', ' Local.');
  await vi.waitFor(() => expect(onSaveDraft).toHaveBeenCalledOnce());
  await act(async () => finish.click());
  await act(async () => first.resolve(undefined));
  await vi.waitFor(() => expect(onSaveDraft).toHaveBeenCalledTimes(2));
  expect(submit).not.toHaveBeenCalled();
  await expect.element(editor).toHaveTextContent('Only unpaid orders. Local.');
  await expect.element(editor).toHaveAttribute('aria-readonly', 'false');
});

it('运行时仍用同一编辑器与浮动输入，显示实时正文但禁止编辑和提交', async () => {
  const original = {
    ...initial,
    suggestion: {
      ...initial.suggestion,
      markdown: initial.suggestion.markdown + '\n\n## 尚未处理的章节\n\n原正文。',
    },
  };
  await render(original);
  const input = page.getByRole('textbox', { name: '补充澄清' });
  const sameEditor = editor.element();
  const sameInput = input.element();
  await act(async () => input.click());

  const onInterrupt = vi.fn();
  const onFinish = vi.fn();
  await render(
    { ...original, round: 1, jobId: 'job-1' },
    {
      running: true,
      liveMarkdown: '# 实时稿\n\n正在组织正文。',
      activity: '正在读取资料',
      onInterrupt,
      onFinish,
    }
  );
  await expect.element(editor.getByRole('heading', { name: '实时稿' })).toBeVisible();
  await expect.element(editor.getByRole('heading', { name: '尚未处理的章节' })).toBeVisible();
  expect(editor.element()).toBe(sameEditor);
  expect(input.element()).toBe(sameInput);
  await expect.element(input).toHaveFocus();
  await expect.element(editor).toHaveAttribute('aria-readonly', 'true');
  await expect.element(input).toHaveAttribute('readonly');
  await expect.element(save).not.toBeInTheDocument();
  await expect.element(finish).not.toBeInTheDocument();
  await expect.element(page.getByRole('status')).toHaveTextContent('正在读取资料');

  const stop = page.getByRole('button', { name: '停止', exact: true });
  await expect.element(stop).toHaveAttribute('aria-keyshortcuts', 'Escape');
  await act(async () => userEvent.keyboard('{Escape}'));
  expect(onInterrupt).toHaveBeenCalledTimes(1);
  await act(async () => stop.click());
  expect(onInterrupt).toHaveBeenCalledTimes(2);
  await act(async () => page.getByRole('button', { name: '结束澄清' }).click());
  expect(onFinish).toHaveBeenCalledOnce();
  expect(submit).not.toHaveBeenCalled();

  const markdown = '# 新一轮草稿\n\n已完成本轮澄清。';
  await render({
    ...initial,
    round: 1,
    formId: 'form-1',
    suggestion: { ...initial.suggestion, markdown },
  });
  expect(editor.element()).toBe(sameEditor);
  expect(input.element()).toBe(sameInput);
  await expect.element(editor.getByRole('heading', { name: '新一轮草稿' })).toBeVisible();
  await expect.element(editor).toHaveAttribute('aria-readonly', 'false');
  await expect.element(finish).toBeEnabled();
});

it('旧流程验收提交当前正文和已有成功条件', async () => {
  await render(initial);
  const input = page.getByRole('textbox', { name: '补充澄清' });
  await expect.element(send).toBeDisabled();
  await act(async () => input.fill('  '));
  await expect.element(send).toBeDisabled();
  await appendToParagraph('Only unpaid orders.', ' Audit the request.');
  await act(async () => input.fill('请补充取消日志要求。'));
  await act(async () => send.click());
  expect(submit).toHaveBeenLastCalledWith({
    kind: 'revise',
    feedback: '请补充取消日志要求。',
    markdown: expect.stringContaining('Audit the request.'),
  });
  await act(async () => finish.click());
  expect(submit).toHaveBeenLastCalledWith({
    kind: 'submit',
    markdown: expect.stringContaining('Audit the request.'),
    successCriteria: initial.suggestion.successCriteria,
  });
});

it('旧稿缺少成功条件时不能验收', async () => {
  await render({
    ...initial,
    suggestion: { ...initial.suggestion, successCriteria: [], questions: ['结果是什么？'] },
  });
  await expect.element(finish).toBeDisabled();
});

it('澄清失败后可修改反馈重发；结束上一轮后仍可继续澄清', async () => {
  await render({
    ...initial,
    pendingFeedback: true,
    feedback: '上次没有应用的反馈',
    draftError: '需求分析 Agent 未能连接。',
  });
  const input = page.getByRole('textbox', { name: '补充澄清' });
  await expect.element(page.getByRole('alert')).toHaveTextContent('Agent 未能连接');
  await expect.element(editor.getByRole('heading', { name: '取消订单' })).toBeVisible();
  await expect.element(input).not.toHaveAttribute('readonly');
  await expect.element(input).toHaveValue('上次没有应用的反馈');
  await expect.element(finish).not.toBeInTheDocument();
  await act(async () => page.getByRole('button', { name: '重新生成草稿' }).click());
  expect(submit).toHaveBeenLastCalledWith({ kind: 'retry' });
  await act(async () => input.fill('修改上次的澄清内容'));
  await act(async () => send.click());
  expect(submit).toHaveBeenLastCalledWith({ kind: 'revise', feedback: '修改上次的澄清内容' });

  await render({ ...initial, round: 1, clarificationEnded: true, feedback: '修改上次的澄清内容' });
  await expect.element(input).not.toHaveAttribute('readonly');
  await expect.element(finish).toBeEnabled();
  await act(async () => input.fill('再补充一条规则'));
  await act(async () => send.click());
  expect(submit).toHaveBeenLastCalledWith({ kind: 'revise', feedback: '再补充一条规则' });
});

it('中断后恢复未应用的澄清，允许在新检查点重发原文', async () => {
  const feedback = '补充取消日志的字段';
  await render({ ...initial, formId: 'before-interruption' });
  const input = page.getByRole('textbox', { name: '补充澄清' });
  await act(async () => input.fill(feedback));
  await act(async () => send.click());
  await expect.element(send).toBeDisabled();

  await render(
    {
      ...initial,
      formId: 'after-interruption',
      feedback,
      pendingFeedback: true,
      draftError: '已中断本轮生成。',
    },
    { activity: '已中断本轮生成。', progress: {} }
  );
  await expect.element(input).not.toHaveAttribute('readonly');
  await expect.element(input).toHaveValue(feedback);
  await expect.element(send).toBeEnabled();
  await act(async () => send.click());
  expect(submit).toHaveBeenLastCalledWith({ kind: 'revise', feedback }, 'after-interruption');
});

it('不把旧验收报告带入修改中的 v3 正文', async () => {
  await render(
    {
      ...initial,
      formId: 'quality-form',
      qualityGate: ['说明适用范围'],
      qualityReview: {
        rules: ['说明适用范围'],
        result: {
          summary: '缺少排除项',
          checks: [
            {
              ruleIndex: 0,
              passed: false,
              score: 35,
              evidence: '未写明是否覆盖退款',
              suggestion: '明确退款不在范围内',
            },
          ],
        },
      },
    },
    { quality: { reviewRunning: false } }
  );
  const heading = page.getByRole('heading', { name: '验收结果' });
  await expect.element(heading).toBeVisible();
  await expect.element(page.getByText('35/100', { exact: true })).toBeVisible();

  await appendToParagraph('Only unpaid orders.', ' Refunds are excluded.');
  await expect.element(editor).toHaveTextContent('Refunds are excluded.');
  await expect.element(heading).not.toBeInTheDocument();
});

it('澄清发送失败时保留可重试文本，旧反馈被应用时不会清掉随后输入的新文本', async () => {
  const onSubmit = vi
    .fn(async () => false)
    .mockResolvedValueOnce(false)
    .mockResolvedValueOnce(true);
  const draft = { ...initial, formId: 'compose' };
  await render(draft, { onSubmit });
  const composer = page.getByRole('textbox', { name: '补充澄清' });
  await act(async () => composer.fill('区分售后订单'));
  await act(async () => send.click());
  await expect.element(composer).toHaveValue('区分售后订单');
  await expect.element(send).toBeEnabled();
  await act(async () => send.click());
  await expect.element(send).toBeDisabled();

  await act(async () => composer.fill('再补充权限要求'));
  await render({ ...draft, formId: 'applied', feedback: '区分售后订单' }, { onSubmit });
  await expect.element(composer).toHaveValue('再补充权限要求');
  await expect.element(send).toBeEnabled();
});
