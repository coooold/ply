import { deferred } from '@ply/shared/testing';
import { expect, it, vi } from 'vitest';
import { createGeneralAgentTaskProbe } from './general-agent-task-probe';

type Runner = Parameters<typeof createGeneralAgentTaskProbe>[0];
const execution = {
  provider: 'claude',
  model: { key: 'model', value: 'sonnet' },
  effort: { key: 'effort', value: 'medium' },
} as const;

it('使用被测试的配置下发固定的无工具提示，只有当次正确响应才算成功', async () => {
  const run = vi.fn<Runner>(async ({ prompt }) => prompt.split('\n').at(-1) ?? '');
  const probe = createGeneralAgentTaskProbe(run);
  const signal = new AbortController().signal;
  expect((await probe(execution, signal)).success).toBe(true);
  const request = run.mock.calls[0][0];
  expect(request.execution).toEqual(execution);
  expect(request.prompt).toMatch(/不要使用工具.*\nPLY-/);
  run.mockResolvedValueOnce('cached response');
  expect((await probe(execution, signal)).success).toBe(false);
  expect(run.mock.calls[1][0].prompt).not.toBe(request.prompt);
});

it('防止重复发任务并转发取消；失败信息不包含原始提供方诊断', async () => {
  const result = deferred<string>();
  const run = vi.fn<Runner>(() => result.promise);
  const probe = createGeneralAgentTaskProbe(run);
  const controller = new AbortController();
  const first = probe(execution, controller.signal);
  expect((await probe(execution, controller.signal)).success).toBe(false);
  expect(run).toHaveBeenCalledOnce();
  controller.abort();
  expect(run.mock.calls[0][0].signal.aborted).toBe(true);
  result.reject(new Error('PRIVATE-DIAGNOSTIC'));
  const reply = await first;
  expect(reply.success).toBe(false);
  expect(reply.message).not.toContain('PRIVATE-DIAGNOSTIC');
});
