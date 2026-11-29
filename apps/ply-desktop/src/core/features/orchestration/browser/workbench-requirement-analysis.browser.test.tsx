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
    // Let the browser notify the rich-text editor about the explicit caret
    // placement before sending keystrokes. The center of a wide paragraph can
    // fall outside its text, and so is not a reliable selection target.
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    await userEvent.keyboard(addition);
  });
}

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
  await act(async () => dialog.getByRole('button', { name: '稍后回答' }).click());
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
  expect(editor.element()).toBe(sameEditor);
  await expect.element(dialog).not.toBeInTheDocument();
  await act(async () => page.getByRole('button', { name: '回答澄清问题' }).click());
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
  await expect
    .element(page.getByText('保存失败，未执行当前操作。内容已保留，可重试。'))
    .toBeVisible();
  expect(onSaveDraft).toHaveBeenCalledTimes(2);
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

  await act(async () => page.getByRole('button', { name: '中断' }).click());
  expect(onInterrupt).toHaveBeenCalledOnce();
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

it('无待答时同一输入可补充澄清，直接开始验收使用当前编辑和验收标准', async () => {
  await render(initial);
  const input = page.getByRole('textbox', { name: '补充澄清' });
  await expect.element(send).toBeDisabled();
  await act(async () => input.fill('  '));
  await expect.element(send).toBeDisabled();
  await appendToParagraph('Only unpaid orders.', ' Audit the request.');
  const criteriaInput = page.getByLabelText('验收标准（每行一项）');
  await act(async () => criteriaInput.fill('状态变成已取消'));
  await act(async () => input.fill('请补充取消日志要求。'));
  await act(async () => send.click());
  expect(submit).toHaveBeenLastCalledWith({
    kind: 'revise',
    feedback: '请补充取消日志要求。',
    markdown: expect.stringContaining('Audit the request.'),
    successCriteria: ['状态变成已取消'],
  });
  await act(async () => finish.click());
  expect(submit).toHaveBeenLastCalledWith({
    kind: 'submit',
    markdown: expect.stringContaining('Audit the request.'),
    successCriteria: ['状态变成已取消'],
  });
  await expect.element(page.getByText(initial.documentInstructions)).not.toBeInTheDocument();
  await expect
    .element(page.getByRole('button', { name: '发起下一轮变更' }))
    .not.toBeInTheDocument();
});

it('澄清失败后保留当前稿并阻止验收；结束澄清后可验收但不再允许发送', async () => {
  await render({ ...initial, pendingFeedback: true, draftError: '需求分析 Agent 未能连接。' });
  const input = page.getByRole('textbox', { name: '补充澄清' });
  await expect.element(page.getByRole('alert')).toHaveTextContent('Agent 未能连接');
  await expect.element(editor.getByRole('heading', { name: '取消订单' })).toBeVisible();
  await expect.element(input).toHaveAttribute('readonly');
  await expect.element(finish).not.toBeInTheDocument();
  await act(async () => page.getByRole('button', { name: '重新生成草稿' }).click());
  expect(submit).toHaveBeenLastCalledWith({ kind: 'retry' });

  await render({ ...initial, round: 1, clarificationEnded: true });
  await expect.element(input).toHaveAttribute('readonly');
  await expect.element(send).toBeDisabled();
  await expect.element(finish).toBeEnabled();
});

it('首稿失败仅保留重试，不提供空白重填表单', async () => {
  await render({ ...initial, suggestion: undefined, draftError: '需求分析暂时不可用。' });
  await expect.element(page.getByRole('alert')).toHaveTextContent('需求分析暂时不可用');
  await expect.element(editor).not.toBeInTheDocument();
  await act(async () => page.getByRole('button', { name: '重新生成草稿' }).click());
  expect(submit).toHaveBeenCalledExactlyOnceWith({ kind: 'retry' });
});
