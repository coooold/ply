import '@tooling/vitest/desktop-styles';
import { act, type ComponentProps } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { RequirementClarificationDialog } from './requirement-clarification-dialog';

const dialog = page.getByRole('dialog', { name: '需求澄清' });
const send = dialog.getByRole('button', { name: '提交答复' });
const skip = dialog.getByRole('button', { name: '跳过，由 Agent 补全' });
let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

async function render(props: ComponentProps<typeof RequirementClarificationDialog>) {
  await act(async () => root.render(<RequirementClarificationDialog {...props} />));
}

it('依次收集 Agent 选项及自定义答复；切换节点保留选择，不能关闭延后回答', async () => {
  const props = {
    requestKey: 'round:questions',
    questions: [
      {
        question: '谁可以取消订单？',
        options: ['下单用户', '客服人员'],
      },
      {
        question: '是否需要取消通知？',
        options: ['发送邮件', '无需通知'],
      },
    ],
    onSubmit: vi.fn(async (_answers: (string | null)[]) => true),
  };
  await render(props);
  await expect.element(dialog).toBeVisible();
  await expect.element(dialog.getByRole('heading', { name: '谁可以取消订单？' })).toHaveFocus();
  await expect
    .element(dialog.getByRole('heading', { name: '是否需要取消通知？' }))
    .not.toBeInTheDocument();
  await expect.element(dialog.getByRole('textbox')).not.toBeInTheDocument();
  const next = dialog.getByRole('button', { name: '下一题' });
  await expect.element(next).toBeDisabled();

  await act(async () => userEvent.tab());
  await expect.element(dialog.getByRole('radio', { name: '下单用户' })).toHaveFocus();
  await act(async () => userEvent.keyboard('{ArrowDown}'));
  await expect.element(dialog.getByRole('radio', { name: '客服人员' })).toHaveFocus();
  await act(async () => userEvent.keyboard('{ArrowUp}'));
  await expect
    .element(dialog.getByRole('radio', { name: '下单用户' }))
    .toHaveAttribute('aria-checked', 'true');
  await act(async () => next.click());
  await expect.element(dialog.getByRole('heading', { name: '是否需要取消通知？' })).toHaveFocus();
  await expect.element(dialog.getByRole('textbox')).not.toBeInTheDocument();
  await act(async () => dialog.getByRole('radio', { name: '其他' }).click());
  const custom = dialog.getByRole('textbox', { name: '自定义回答' });
  await expect.element(send).toBeDisabled();
  await act(async () => custom.fill(' 发送站内通知 '));
  await act(async () => dialog.getByRole('button', { name: '上一题' }).click());
  await expect
    .element(dialog.getByRole('radio', { name: '下单用户' }))
    .toHaveAttribute('aria-checked', 'true');
  await act(async () => userEvent.keyboard('{Escape}'));
  await expect.element(dialog).toBeVisible();

  // Simulate an autosave changing callback/current form ID, but not its questions.
  const submitCurrentForm = vi.fn(async (_answers: (string | null)[]) => true);
  await render({ ...props, onSubmit: submitCurrentForm, visible: false });
  await expect.element(dialog).not.toBeInTheDocument();
  await render({ ...props, onSubmit: submitCurrentForm });
  await expect.element(dialog).toBeVisible();
  await act(async () => next.click());
  await expect.element(custom).toHaveValue(' 发送站内通知 ');
  await act(async () => send.click());

  expect(submitCurrentForm).toHaveBeenCalledExactlyOnceWith(['下单用户', '发送站内通知']);
  expect(props.onSubmit).not.toHaveBeenCalled();
  await expect.element(dialog).not.toBeInTheDocument();
});

it('逐题跳过表示委托 Agent，不会把未作答的内容记成用户答案', async () => {
  const onSubmit = vi.fn(async (_answers: (string | null)[]) => true);
  await render({
    requestKey: 'delegation',
    questions: [
      '谁可以取消订单？',
      { question: '如何通知？', options: ['发送邮件', '发送站内通知'] },
      '保留多久？',
    ],
    onSubmit,
  });

  await act(async () => skip.click());
  await expect.element(dialog.getByRole('heading', { name: '如何通知？' })).toHaveFocus();
  await act(async () => dialog.getByRole('radio', { name: '发送邮件' }).click());
  await act(async () => dialog.getByRole('button', { name: '下一题' }).click());
  expect(onSubmit).not.toHaveBeenCalled();
  await act(async () => skip.click());
  expect(onSubmit).toHaveBeenCalledExactlyOnceWith([null, '发送邮件', null]);
  await expect.element(dialog).not.toBeInTheDocument();
});

it('失败后保留答复并允许重试；在途答复移到新请求后不关闭新弹窗', async () => {
  let acceptObsolete: ((accepted: boolean) => void) | undefined;
  const obsolete = new Promise<boolean>((resolve) => {
    acceptObsolete = resolve;
  });
  const submitFirst = vi.fn(async (_answers: (string | null)[]) => false);
  submitFirst.mockResolvedValueOnce(false).mockReturnValueOnce(obsolete);
  await render({ requestKey: 'a', questions: ['允许退款吗？'], onSubmit: submitFirst });
  await expect.element(skip).toBeVisible();
  await expect.element(dialog.getByRole('textbox')).not.toBeInTheDocument();
  await act(async () => dialog.getByRole('radio', { name: '其他' }).click());
  const first = dialog.getByRole('textbox', { name: '自定义回答' });
  await act(async () => first.fill('不支持退款'));
  await act(async () => send.click());
  await expect.element(dialog.getByRole('alert')).toBeVisible();
  await expect.element(first).toHaveValue('不支持退款');

  await act(async () => {
    const form = dialog.element().querySelector('form');
    form?.requestSubmit();
    form?.requestSubmit();
  });
  expect(submitFirst).toHaveBeenCalledTimes(2);
  await expect.element(dialog.getByRole('button', { name: '正在发送…' })).toBeDisabled();
  await act(async () => userEvent.keyboard('{Escape}'));
  await expect.element(dialog).toBeVisible();

  const submitCurrent = vi.fn(async (_answers: (string | null)[]) => true);
  await render({ requestKey: 'b', questions: ['需要保留记录吗？'], onSubmit: submitCurrent });
  await act(async () => acceptObsolete?.(true));
  await expect.element(dialog.getByRole('heading', { name: '需要保留记录吗？' })).toBeVisible();
  await act(async () => dialog.getByRole('radio', { name: '其他' }).click());
  const current = dialog.getByRole('textbox', { name: '自定义回答' });
  await expect.element(current).toHaveValue('');
  await act(async () => current.fill('保留审计记录'));
  await act(async () => send.click());
  expect(submitCurrent).toHaveBeenCalledExactlyOnceWith(['保留审计记录']);
});
