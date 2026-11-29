import '@tooling/vitest/desktop-styles';
import type { AcpInputRequest } from '@ply/core/runtimes/acp/api/client';
import { deferred } from '@ply/shared/testing';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { AcpInputRequestCard } from './acp-input-request-card';

const request: AcpInputRequest = {
  id: 'question-1',
  message: '请确认发布配置。',
  fields: [{ id: 'description', title: '发布备注', type: 'text', required: true }],
};

let host: HTMLDivElement;
let root: Root;
const onResolve = vi.fn<Parameters<typeof AcpInputRequestCard>[0]['onResolve']>();

beforeEach(() => {
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  onResolve.mockReset().mockResolvedValue(undefined);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

async function render(next: AcpInputRequest = request, queueCount = 1) {
  await act(async () => {
    root.render(
      <AcpInputRequestCard request={next} queueCount={queueCount} onResolve={onResolve} />
    );
  });
}

it('提交 ACP 类型化字段值，并省略未填写的可选项', async () => {
  await render(
    {
      ...request,
      fields: [
        ...request.fields,
        {
          id: 'region',
          title: '部署区域',
          type: 'single-select',
          options: [{ value: 'asia', title: '亚洲', description: '优先区域' }],
          required: true,
        },
        {
          id: 'checks',
          title: '检查项目',
          type: 'multi-select',
          options: [
            { value: 'unit', title: '单元测试' },
            { value: 'integration', title: '集成测试' },
          ],
          defaultValue: ['unit'],
          required: true,
        },
        { id: 'replicas', title: '副本数量', type: 'integer', defaultValue: 2, required: true },
        { id: 'canary', title: '灰度比例', type: 'number', required: true },
        { id: 'notify', title: '是否通知', type: 'boolean', required: true },
        { id: 'optional', title: '可选备注', type: 'text', required: false },
      ],
    },
    2
  );

  const form = page.getByRole('form', { name: 'Agent 问询' });
  const next = form.getByRole('button', { name: '下一题' });
  await expect.element(form.getByText('共 2 条待回答')).toBeVisible();
  await expect.element(form.getByRole('radio', { name: '亚洲' })).not.toBeInTheDocument();
  await act(async () => {
    await form.getByRole('textbox', { name: '发布备注（必填）' }).fill('发布候选');
    await next.click();
  });
  await expect
    .element(form.getByRole('radio', { name: '亚洲' }))
    .toHaveAccessibleDescription('优先区域');
  await act(async () => {
    await form.getByText('亚洲', { exact: true }).click();
    await next.click();
    await form.getByText('集成测试', { exact: true }).click();
    await next.click();
    await next.click(); // The replica count already has an explicit default.
    await form.getByRole('spinbutton', { name: '灰度比例（必填）' }).fill('0.5');
    await next.click();
    await form.getByRole('radio', { name: '否' }).click();
    await next.click();
    await form.getByRole('button', { name: '提交回答' }).click();
  });
  expect(onResolve).toHaveBeenCalledWith({
    action: 'accept',
    content: {
      description: '发布候选',
      region: 'asia',
      checks: ['unit', 'integration'],
      replicas: 2,
      canary: 0.5,
      notify: false,
    },
  });
});

it('校验答案，提交时防重，失败后保留输入以便重试', async () => {
  const { promise, reject } = deferred();
  onResolve.mockReturnValueOnce(promise);
  await render({
    ...request,
    fields: [{ id: 'retries', title: '重试次数', type: 'integer', required: true, maximum: 5 }],
  });
  const input = page.getByRole('spinbutton', { name: '重试次数（必填）' });
  const submit = page.getByRole('button', { name: '提交回答' });
  await act(async () => {
    await input.fill('5.5');
    await submit.click();
  });
  await expect.element(page.getByRole('alert')).toHaveTextContent('请输入整数。');
  expect(onResolve).not.toHaveBeenCalled();

  await act(async () => {
    await input.fill('3');
    await submit.click();
  });
  await expect.element(page.getByRole('button', { name: '正在提交…' })).toBeDisabled();
  await expect.element(page.getByRole('button', { name: '不回答' })).toBeDisabled();
  expect(onResolve).toHaveBeenCalledTimes(1);

  await act(async () => reject(new Error('暂时不可用')));
  await expect.element(page.getByRole('alert')).toHaveTextContent('未能提交问询，请重试。');
  await expect.element(input).toHaveValue(3);
  await act(async () => submit.click());
  expect(onResolve).toHaveBeenCalledTimes(2);
  expect(onResolve).toHaveBeenLastCalledWith({ action: 'accept', content: { retries: 3 } });
});

it('Claude 的 Other 跟随原题，多选保留选项，切回单选预设时不发送隐藏文字', async () => {
  await render({
    ...request,
    fields: [
      {
        id: 'question_0',
        type: 'single-select',
        title: '环境',
        options: [{ title: '本地', value: 'Local' }],
        required: false,
      },
      {
        id: 'question_0_custom',
        type: 'text',
        title: 'Other',
        customAnswerFor: { fieldId: 'question_0' },
        required: false,
      },
      {
        id: 'question_1',
        type: 'multi-select',
        title: '测试范围',
        options: [{ title: '单元', value: 'Unit' }],
        required: false,
      },
      {
        id: 'question_1_custom',
        type: 'text',
        title: 'Other',
        customAnswerFor: { fieldId: 'question_1' },
        required: false,
      },
    ],
  });
  const other = page.getByRole('textbox', { name: '其他回答（必填）' });
  await expect.element(other).not.toBeInTheDocument();
  await act(async () => page.getByRole('radio', { name: '其他' }).click());
  await act(async () => other.fill('此值将隐藏'));
  await act(async () => page.getByRole('radio', { name: '本地' }).click());
  await expect.element(other).not.toBeInTheDocument();
  await act(async () => page.getByRole('button', { name: '下一题' }).click());
  await expect.element(page.getByRole('radio', { name: '本地' })).not.toBeInTheDocument();
  await act(async () => page.getByRole('checkbox', { name: '单元' }).click());
  await act(async () => page.getByRole('checkbox', { name: '其他' }).click());
  await act(async () => other.fill('API, with "fixtures"'));
  await act(async () => page.getByRole('button', { name: '提交回答' }).click());
  expect(onResolve).toHaveBeenCalledExactlyOnceWith({
    action: 'accept',
    content: {
      question_0: 'Local',
      question_1: ['Unit'],
      question_1_custom: 'API, with "fixtures"',
    },
  });
});

it('Claude 单选选择其他时只发送自定义答案；普通封闭枚举不添选项', async () => {
  await render({
    ...request,
    fields: [
      {
        id: 'closed',
        title: '通用环境',
        type: 'single-select',
        options: [{ value: 'local', title: '本地' }],
        required: false,
      },
      {
        id: 'question_0',
        title: 'Provider 环境',
        type: 'single-select',
        options: [{ value: 'Local', title: '本地' }],
        required: false,
        defaultValue: 'Local',
      },
      {
        id: 'question_0_custom',
        title: 'Other',
        type: 'text',
        customAnswerFor: { fieldId: 'question_0' },
        required: false,
      },
    ],
  });
  expect(document.querySelectorAll('[role="radio"]')).toHaveLength(1);
  await act(async () => page.getByRole('button', { name: '下一题' }).click());
  await act(async () => page.getByRole('radio', { name: '其他' }).click());
  await act(async () => page.getByRole('textbox', { name: '其他回答（必填）' }).fill('临时环境'));
  await act(async () => page.getByRole('button', { name: '提交回答' }).click());
  expect(onResolve).toHaveBeenCalledExactlyOnceWith({
    action: 'accept',
    content: { question_0_custom: '临时环境' },
  });
});

it('不回答不触发表单校验，下一张问询卡不沿用上一张的草稿', async () => {
  await render();
  const input = page.getByRole('textbox', { name: '发布备注（必填）' });
  await act(async () => {
    await input.fill('这条草稿不提交');
    await page.getByRole('button', { name: '不回答' }).click();
  });
  expect(onResolve).toHaveBeenCalledExactlyOnceWith({ action: 'decline' });

  await render({ ...request, id: 'question-2' });
  await expect.element(input).toHaveValue('');
  await expect.element(page.getByRole('button', { name: '提交回答' })).toBeEnabled();
});

it('掩盖机密字段且不预填，确认型问询可以不带答案', async () => {
  await render({
    ...request,
    fields: [
      {
        id: 'key',
        type: 'text',
        title: '访问口令',
        required: true,
        secret: true,
        defaultValue: 'ignored',
      },
    ],
  });
  const secret = page.getByLabelText('访问口令（必填）');
  await expect.element(secret).toHaveAttribute('type', 'password');
  await expect.element(secret).toHaveAttribute('autocomplete', 'off');
  await expect.element(secret).toHaveValue('');
  await act(async () => {
    await secret.fill('sample-value');
    await page.getByRole('button', { name: '提交回答' }).click();
  });
  expect(onResolve).toHaveBeenLastCalledWith({
    action: 'accept',
    content: { key: 'sample-value' },
  });

  await render({ ...request, id: 'notice', fields: [] });
  await act(async () => page.getByRole('button', { name: '确认', exact: true }).click());
  expect(onResolve).toHaveBeenLastCalledWith({ action: 'accept', content: {} });
});

it('明确提示标准文本格式，校验失败时不提交', async () => {
  await render({
    ...request,
    fields: [{ id: 'contact', type: 'text', title: '联系人', required: true, format: 'email' }],
  });
  const input = page.getByRole('textbox', { name: '联系人（必填）' });
  await expect.element(input).toHaveAccessibleDescription('请输入有效的电子邮箱地址。');
  await act(async () => {
    await input.fill('bad');
    await page.getByRole('button', { name: '提交回答' }).click();
  });
  await expect.element(page.getByRole('alert')).toHaveTextContent('请输入有效的电子邮箱地址。');
  expect(onResolve).not.toHaveBeenCalled();
  await act(async () => {
    await input.fill('person@example.com');
    await page.getByRole('button', { name: '提交回答' }).click();
  });
  expect(onResolve).toHaveBeenLastCalledWith({
    action: 'accept',
    content: { contact: 'person@example.com' },
  });
});

it('非聚焦会话不会弹出问询，聚焦后允许稍后打开且不会重复渲染表单', async () => {
  const change = vi.fn();
  const show = async (focused: boolean, dismissed = false) => {
    await act(async () => {
      root.render(
        <AcpInputRequestCard
          request={request}
          queueCount={1}
          onResolve={onResolve}
          dialog={{ focused, dismissed, onDismissedChange: change }}
        />
      );
    });
  };
  const dialog = page.getByRole('dialog', { name: 'Agent 问询' });
  await show(false);
  await expect.element(dialog).not.toBeInTheDocument();
  await expect.element(page.getByRole('button', { name: '回答 Agent 问询' })).toBeVisible();
  await show(true);
  await expect.element(dialog).toBeVisible();
  expect(document.querySelectorAll('form')).toHaveLength(1);
  await act(async () => dialog.getByRole('button', { name: '稍后回答' }).click());
  expect(change).toHaveBeenLastCalledWith(true);
  await show(false, true);
  await show(true, true);
  await expect.element(dialog).not.toBeInTheDocument();
  await expect.element(page.getByRole('button', { name: '回答 Agent 问询' })).toBeVisible();
});
