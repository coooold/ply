import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  OrchestrationDeliveryUnknownError,
  pauseOrchestrationRun,
  startOrchestrationRun,
} from './runtime';

const client = vi.hoisted(() => ({
  createConversation: vi.fn(),
  acp: {
    session: {
      state: () => ({
        snapshot: async () => ({ data: { options: [{ id: 'model', currentValue: 'other' }] } }),
      }),
    },
    attach: vi.fn(),
    startSession: vi.fn(),
    sendPrompt: vi.fn(),
    terminate: vi.fn(),
  },
}));
vi.mock('@core/features/conversations/api/browser/client', () => ({
  getConversationsClient: async () => client,
}));
const request = {
  projectId: 'project',
  taskId: 'task',
  attemptId: 'attempt',
  provider: 'codex' as const,
  title: '审查',
  prompt: '检查当前候选提交并返回结论。',
};
const ok = { success: true, data: undefined };
beforeEach(() => {
  for (const fn of [client.createConversation, ...Object.values(client.acp)])
    if (typeof fn === 'function') fn.mockReset().mockResolvedValue(ok);
});

describe('编排任务 ACP 调度', () => {
  it('按任务和执行批次创建专属会话；同一批次重复启动不重复发送', async () => {
    await Promise.all([startOrchestrationRun(request), startOrchestrationRun(request)]);
    expect(client.createConversation).toHaveBeenCalledExactlyOnceWith({
      id: request.attemptId,
      projectId: request.projectId,
      taskId: request.taskId,
      provider: request.provider,
      title: request.title,
    });
    expect(client.acp.attach).toHaveBeenCalledBefore(client.acp.startSession);
    expect(client.acp.startSession).toHaveBeenCalledBefore(client.acp.sendPrompt);
    expect(client.acp.sendPrompt).toHaveBeenCalledExactlyOnceWith(
      {
        conversationId: request.attemptId,
        promptId: request.attemptId,
        prompt: { text: request.prompt },
      },
      expect.anything()
    );
  });
  it('复用从卡片打开过的对话，已存在的会话不以 fresh 模式重建', async () => {
    client.acp.attach.mockResolvedValue({ success: true, data: { sessionId: 'saved-session' } });
    await startOrchestrationRun({ ...request, existingConversation: true });
    expect(client.createConversation).not.toHaveBeenCalled();
    expect(client.acp.startSession).toHaveBeenCalledWith(
      { conversationId: request.attemptId, mode: 'resume' },
      expect.anything()
    );
  });
  it('暂停与启动竞争时等待投递结束，只停止本批次的会话', async () => {
    let resolveAck!: (value: typeof ok) => void;
    const ack = new Promise<typeof ok>((resolve) => {
      resolveAck = resolve;
    });
    client.acp.sendPrompt.mockReturnValueOnce(ack);
    const starting = startOrchestrationRun(request);
    const stopping = pauseOrchestrationRun(request.attemptId);
    await vi.waitFor(() => expect(client.acp.sendPrompt).toHaveBeenCalledTimes(1));
    expect(client.acp.terminate).not.toHaveBeenCalled();
    resolveAck(ok);
    await Promise.all([starting, stopping]);
    expect(client.acp.terminate).toHaveBeenCalledExactlyOnceWith({
      conversationId: request.attemptId,
    });
  });
  it('绑定失效时清理空会话，不会把指令发给已暂停的批次', async () => {
    const beforeSend = vi.fn().mockRejectedValue(new Error('批次过期'));
    await expect(startOrchestrationRun({ ...request, beforeSend })).rejects.toThrow('批次过期');
    expect(client.acp.startSession).toHaveBeenCalledBefore(beforeSend);
    expect(client.acp.terminate).toHaveBeenCalledExactlyOnceWith({
      conversationId: request.attemptId,
    });
    expect(client.acp.sendPrompt).not.toHaveBeenCalled();
  });
  it('无法确认投递时不谎报失败，也不尝试第二次发送指令', async () => {
    client.acp.sendPrompt.mockRejectedValueOnce(new Error('lost ACK'));
    await expect(startOrchestrationRun(request)).rejects.toBeInstanceOf(
      OrchestrationDeliveryUnknownError
    );
    expect(client.acp.sendPrompt).toHaveBeenCalledTimes(1);
  });
  it('会话创建失败不启动进程或发送指令', async () => {
    client.createConversation.mockResolvedValueOnce({
      success: false,
      error: { type: 'task-not-found' },
    });
    await expect(startOrchestrationRun(request)).rejects.toThrow();
    expect(client.acp.attach).not.toHaveBeenCalled();
    expect(client.acp.sendPrompt).not.toHaveBeenCalled();
  });
});

it('Agent 未应用指定模型时不会发送任务，也不会静默回退', async () => {
  await expect(
    startOrchestrationRun({ ...request, options: { model: 'gpt-6.2-sol' } })
  ).rejects.toThrow('未应用');
  expect(client.acp.sendPrompt).not.toHaveBeenCalled();
  expect(client.createConversation).toHaveBeenCalledWith(
    expect.objectContaining({ options: { model: 'gpt-6.2-sol' } })
  );
});
