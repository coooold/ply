import '@tooling/vitest/desktop-styles';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import type { Json } from '../api/plugins/protocol';
import type { RequirementAnalysisCheckpoint } from '../api/plugins/schemas';
import { WorkbenchRequirementAnalysis } from './workbench-requirement-analysis';

const initial: RequirementAnalysisCheckpoint = {
  documentInstructions: '锁定的说明不直接显示',
  round: 0,
  canRevise: true,
  suggestion: {
    title: '取消订单',
    goals: ['取消未支付订单'],
    successCriteria: ['订单显示已取消'],
    questions: [],
    outOfScope: ['退款'],
    markdown: '# 取消订单\n\n支持取消未支付订单。',
  },
};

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

async function render(analysis: RequirementAnalysisCheckpoint) {
  await act(async () =>
    root.render(
      <WorkbenchRequirementAnalysis
        key={analysis.round}
        analysis={analysis}
        busy={false}
        onSubmit={submit}
      />
    )
  );
}

it('编辑、保存草稿并在刷新后继续澄清，再根据新一轮问题提交未保存的正文', async () => {
  const question = '谁可以取消订单？';
  await render({ ...initial, clarificationQuestions: [question] });
  const editor = page.getByLabelText('Markdown 正文');
  const save = page.getByRole('button', { name: '保存修改' });
  await expect.element(page.getByLabelText('验收标准（每行一项）')).not.toBeInTheDocument();
  await expect.element(save).toBeDisabled();
  const savedMarkdown = '# 已保存的取消订单\n\n保留未支付限制。';
  await act(async () => editor.fill(savedMarkdown));
  await expect.element(page.getByRole('heading', { name: '已保存的取消订单' })).toBeVisible();
  await act(async () => save.click());
  expect(submit).toHaveBeenLastCalledWith({ kind: 'save', markdown: savedMarkdown });
  if (!initial.suggestion) throw new Error('缺少初始草稿');
  await render({
    ...initial,
    round: 1,
    suggestion: { ...initial.suggestion, markdown: savedMarkdown },
    clarificationQuestions: [question],
  });
  await expect.element(editor).toHaveValue(savedMarkdown);
  await expect.element(save).toBeDisabled();
  const proceed = page.getByRole('button', { name: '提交回答并继续' });
  await act(async () => page.getByLabelText(/谁可以取消订单/).fill('下单用户'));
  await act(async () => proceed.click());
  expect(submit).toHaveBeenLastCalledWith({ kind: 'clarify', answers: ['下单用户'] });

  await render({
    ...initial,
    round: 2,
    suggestion: { ...initial.suggestion, markdown: savedMarkdown + '\n\n下单用户可以取消订单。' },
    clarificationQuestions: ['游客可以取消吗？'],
    answers: [{ question, answer: '下单用户' }],
  });
  await expect.element(page.getByText('下单用户', { exact: true })).toBeVisible();
  const editedMarkdown = savedMarkdown + '\n\n记录操作来源。';
  await act(async () => editor.fill(editedMarkdown));
  await act(async () => page.getByLabelText(/游客可以取消吗/).fill('不可以'));
  await act(async () => proceed.click());
  expect(submit).toHaveBeenLastCalledWith({
    kind: 'clarify',
    answers: ['不可以'],
    markdown: editedMarkdown,
  });
});

it('无需先保存，可从原位编辑稿直接开始验收', async () => {
  await render(initial);
  const markdown = '# 已核对的订单规则\n\n仅未支付订单可取消。';
  await act(async () => page.getByLabelText('Markdown 正文').fill(markdown));
  await expect.element(page.getByText(initial.documentInstructions)).not.toBeInTheDocument();
  await expect
    .element(page.getByRole('button', { name: '发起下一轮变更' }))
    .not.toBeInTheDocument();
  await act(async () => page.getByRole('button', { name: '开始验收' }).click());
  expect(submit).toHaveBeenCalledExactlyOnceWith({
    kind: 'submit',
    markdown,
    successCriteria: ['订单显示已取消'],
  });
});

it('普通 AI 草稿允许核对验收标准，并独立保存仅有的标准修改', async () => {
  const draft = initial.suggestion;
  if (!draft) throw new Error('缺少初始草稿');
  await render(initial);
  const input = page.getByLabelText('验收标准（每行一项）');
  const save = page.getByRole('button', { name: '保存修改' });
  const submitForReview = page.getByRole('button', { name: '开始验收' });
  await expect.element(input).toHaveValue(draft.successCriteria[0]);
  await expect.element(save).toBeDisabled();
  await act(async () => input.fill(''));
  await expect.element(save).toBeDisabled();
  await expect.element(submitForReview).toBeDisabled();
  const successCriteria = ['订单显示已取消', '重复请求不写入状态'];
  await act(async () => input.fill(successCriteria.join('\n')));
  await expect.element(save).toBeEnabled();
  await act(async () => save.click());
  expect(submit).toHaveBeenLastCalledWith({
    kind: 'save',
    markdown: draft.markdown,
    successCriteria,
  });

  await render({ ...initial, round: 1, suggestion: { ...draft, successCriteria } });
  await expect.element(input).toHaveValue(successCriteria.join('\n'));
  await expect.element(save).toBeDisabled();
  await act(async () => submitForReview.click());
  expect(submit).toHaveBeenLastCalledWith({
    kind: 'submit',
    markdown: draft.markdown,
    successCriteria,
  });
});

it('可主动澄清并携带当前草稿，失败后只在重试成功时恢复开始验收', async () => {
  await render(initial);
  const supplement = page.getByLabelText('补充澄清');
  const send = page.getByRole('button', { name: '发送澄清' });
  await expect.element(send).toBeDisabled();
  await act(async () => supplement.fill('  '));
  await expect.element(send).toBeDisabled();
  const markdown = '# 已编辑订单规则\n\n只有未支付订单能取消。';
  await act(async () => page.getByLabelText('Markdown 正文').fill(markdown));
  await act(async () => page.getByLabelText('验收标准（每行一项）').fill('状态变成已取消'));
  await act(async () => supplement.fill('请补充取消日志要求。'));
  await act(async () => send.click());
  expect(submit).toHaveBeenCalledExactlyOnceWith({
    kind: 'revise',
    feedback: '请补充取消日志要求。',
    markdown,
    successCriteria: ['状态变成已取消'],
  });
  const prior = initial.suggestion;
  if (!prior) throw new Error('缺少初始草稿');
  const suggestion = { ...prior, markdown, successCriteria: ['状态变成已取消'] };
  const pending = {
    ...initial,
    round: 1,
    suggestion,
    feedback: '请补充取消日志要求。',
    pendingFeedback: true,
  };
  await render({ ...pending, clarificationQuestions: ['日志需保留多久？'] });
  await expect.element(supplement).not.toBeInTheDocument();
  await expect.element(page.getByLabelText(/日志需保留多久/)).toBeVisible();

  await render({ ...pending, round: 2, draftError: '需求分析 Agent 未能连接。' });
  await expect.element(page.getByRole('alert')).toHaveTextContent('Agent 未能连接');
  await expect.element(page.getByLabelText('Markdown 正文')).toHaveValue(markdown);
  const beginReview = page.getByRole('button', { name: '开始验收' });
  await expect.element(beginReview).not.toBeInTheDocument();
  await act(async () => page.getByRole('button', { name: '重新生成草稿' }).click());
  expect(submit).toHaveBeenLastCalledWith({ kind: 'retry' });

  const updated = markdown + '\n\n取消操作须保留日志。';
  await render({
    ...initial,
    round: 3,
    suggestion: { ...suggestion, markdown: updated },
  });
  await expect.element(beginReview).toBeEnabled();
  await act(async () => beginReview.click());
  expect(submit).toHaveBeenLastCalledWith({
    kind: 'submit',
    markdown: updated,
    successCriteria: ['状态变成已取消'],
  });
});

it('首稿失败只保留原地重试，不提供空白重填表单', async () => {
  await render({ ...initial, suggestion: undefined, draftError: '需求分析暂时不可用。' });
  await expect.element(page.getByRole('alert')).toHaveTextContent('需求分析暂时不可用');
  await expect.element(page.getByLabelText('Markdown 正文')).not.toBeInTheDocument();
  await act(async () => page.getByRole('button', { name: '重新生成草稿' }).click());
  expect(submit).toHaveBeenCalledExactlyOnceWith({ kind: 'retry' });
});
