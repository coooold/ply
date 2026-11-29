import { readdir, stat } from 'node:fs/promises';
import { LOCAL_HOST_REF } from '@ply/core/primitives/host/api';
import type {
  HistoryPage,
  ProviderConfigOption,
  SessionConfigState,
  SessionState,
  TranscriptTurn,
} from '@ply/core/runtimes/acp/api/client';
import type { HostRuntimesClient, RuntimeBroker } from '@ply/core/services/runtime-broker/api';
import { err, ok } from '@ply/shared';
import { describe, expect, it, vi } from 'vitest';
import { createRequirementAnalysisAgent } from './requirement-analysis-agent';
import type { prepareRequirementResearchProfile } from './requirement-research-profile';

const execution = {
  provider: 'codex',
  model: { key: 'model', value: 'unit-test-model' },
  effort: { key: 'effort', value: 'medium' },
};
const input = { execution, prompt: '分析需求并返回任务标题和分支内容。' };
const answer = '{"title":"修复搜索","branch":"repair-search"}';

const profileOptions = [execution.model, execution.effort].map<ProviderConfigOption>(
  ({ key, value }) => ({
    id: key,
    name: key,
    type: 'select',
    currentValue: value,
    options: [{ name: value, value }],
  })
);

function modeOption({
  id = 'mode',
  category = 'mode',
  required = 'read-only',
  current = required,
}: {
  id?: string;
  category?: string;
  required?: string;
  current?: string;
} = {}): ProviderConfigOption {
  return {
    id,
    category,
    name: 'Permission mode',
    type: 'select',
    currentValue: current,
    options: [...new Set([required, current])].map((value) => ({ name: value, value })),
  };
}

function turn(
  promptId: string,
  output = answer,
  outcome: TranscriptTurn['outcome'] = { kind: 'done', reason: 'end_turn' }
): TranscriptTurn {
  return {
    id: 'turn',
    seq: 0,
    initiator: 'user',
    outcome,
    items: [
      { kind: 'message', id: 'user', seq: 0, role: 'user', promptId, text: input.prompt },
      { kind: 'message', id: 'first', seq: 1, role: 'assistant', text: '草稿' },
      { kind: 'message', id: 'final', seq: 2, role: 'assistant', text: output },
    ],
  };
}

function history(value: TranscriptTurn): HistoryPage {
  return {
    kind: 'available',
    turns: [value],
    nextCursor: null,
    position: { generation: 'history', historyRevision: 1, lastCommittedTurnSeq: value.seq },
    coverage: { fromSeq: null, beforeSeq: null },
  };
}

function fixture(timeoutMs = 2000, isolated = false) {
  const acp = {
    startSession: vi
      .fn<HostRuntimesClient['acp']['startSession']>()
      .mockImplementation(async ({ cwd }) => {
        expect(await readdir(cwd)).toEqual([]);
        return ok({ sessionId: 'provider-session' });
      }),
    sendPrompt: vi
      .fn<HostRuntimesClient['acp']['sendPrompt']>()
      .mockResolvedValue(ok({ queued: false })),
    terminate: vi.fn<HostRuntimesClient['acp']['terminate']>().mockResolvedValue(ok()),
    resolvePermission: vi.fn<HostRuntimesClient['acp']['resolvePermission']>(),
    resolveInputRequest: vi.fn<HostRuntimesClient['acp']['resolveInputRequest']>(),
    setOption: vi
      .fn<HostRuntimesClient['acp']['setOption']>()
      .mockResolvedValue(ok({ reapplyFailures: [] })),
    loadHistory: vi.fn<HostRuntimesClient['acp']['loadHistory']>(),
    session: {
      state: (_key: unknown, name: 'state' | 'config') => ({
        snapshot: name === 'state' ? stateSnapshot : configSnapshot,
      }),
    },
  };
  const ready: SessionState = {
    lifecycle: 'ready',
    activeTurnId: null,
    transcript: {
      generation: 'history',
      historyRevision: 1,
      lastCommittedTurnSeq: 0,
      activeTurn: null,
    },
    pendingPermissions: [],
    lastStopReason: 'end_turn',
    lastTurnErrored: false,
    queuedPrompts: [],
    agentTurnActive: false,
    backgroundAgentCount: 0,
    isGenerating: false,
    canSubmit: true,
    canCancel: false,
  };
  const stateSnapshot = vi
    .fn<() => Promise<{ data: SessionState }>>()
    .mockResolvedValue({ data: ready });
  const configSnapshot = vi.fn<() => Promise<{ data: SessionConfigState }>>().mockResolvedValue({
    data: {
      availableCommands: [],
      options: [...profileOptions, modeOption()],
    },
  });
  const promptId = () => acp.sendPrompt.mock.calls[0][0].promptId;
  acp.loadHistory.mockImplementation(async () => ok(history(turn(promptId()))));

  // Partial Wire client fixture: the analysis runner only accesses this ACP domain.
  const client = vi
    .fn<RuntimeBroker['client']>()
    .mockResolvedValue(ok({ acp } as unknown as HostRuntimesClient));
  const disposeResearch = vi.fn(async () => {});
  const prepareResearch = vi.fn<typeof prepareRequirementResearchProfile>().mockResolvedValue({
    env: { CODEX_HOME: '/private-host-only', CODEX_CONFIG: '{}' },
    availability: '调研会话只允许 docs:search',
    approvedToolCount: 1,
    dispose: disposeResearch,
  });
  const run = createRequirementAnalysisAgent(
    { client },
    { timeoutMs, pollIntervalMs: 1, isolated, prepareResearch }
  );
  const verifyCleanup = async () => {
    const [{ conversationId, cwd }] = acp.startSession.mock.calls[0];
    expect(acp.terminate).toHaveBeenCalledExactlyOnceWith({ conversationId }, expect.anything());
    await expect(stat(cwd)).rejects.toMatchObject({ code: 'ENOENT' });
  };
  return {
    run,
    client,
    acp,
    ready,
    promptId,
    stateSnapshot,
    configSnapshot,
    verifyCleanup,
    prepareResearch,
    disposeResearch,
  };
}

describe('需求分析 Agent', () => {
  it('在独立目录启动 ACP，忽略无关轮次，只采用对应轮次的最终回复', async () => {
    const { run, client, acp, promptId, verifyCleanup } = fixture();
    acp.loadHistory.mockResolvedValueOnce(ok(history(turn('another-prompt', '无关回复'))));
    await expect(run(input)).resolves.toBe(answer);
    expect(client).toHaveBeenCalledExactlyOnceWith(LOCAL_HOST_REF);
    expect(acp.startSession).toHaveBeenCalledExactlyOnceWith(
      {
        conversationId: expect.any(String),
        cwd: expect.stringContaining('ply-requirement-'),
        providerId: 'codex',
        options: { model: 'unit-test-model', effort: 'medium', mode: 'read-only' },
        sessionId: null,
        mode: 'fresh',
      },
      expect.anything()
    );
    expect(acp.sendPrompt).toHaveBeenCalledExactlyOnceWith(
      {
        conversationId: acp.startSession.mock.calls[0][0].conversationId,
        promptId: expect.stringMatching(/^[a-f\d-]{36}$/),
        prompt: { text: input.prompt },
      },
      expect.anything()
    );
    expect(promptId()).not.toBe(acp.startSession.mock.calls[0][0].conversationId);
    expect(acp.loadHistory).toHaveBeenCalledTimes(2);
    await verifyCleanup();
  });

  it('预览使用隔离会话，不注入工作台的 MCP 配置或启用调研资料工具', async () => {
    const { run, acp, prepareResearch, verifyCleanup } = fixture(2000, true);
    await expect(run(input)).resolves.toBe(answer);
    expect(acp.startSession.mock.calls[0][0]).toMatchObject({ inheritConfiguredMcp: false });
    expect(acp.startSession.mock.calls[0][0]).not.toHaveProperty('env');
    expect(prepareResearch).not.toHaveBeenCalled();
    await verifyCleanup();
  });

  it('工具权限请求不自动批准，直接停止并清理会话', async () => {
    const { run, acp, ready, stateSnapshot, verifyCleanup } = fixture();
    stateSnapshot.mockResolvedValue({
      data: {
        ...ready,
        pendingPermissions: [
          {
            requestId: 'tool-permission',
            options: [],
            toolCall: {
              kind: 'execute-tool-call',
              toolCallId: 'tool',
              id: 'tool',
              seq: 0,
              title: '要求工具权限',
              status: 'running',
            },
          },
        ],
      },
    });
    await expect(run(input)).rejects.toThrow('请求了工具权限');
    expect(acp.resolvePermission).not.toHaveBeenCalled();
    expect(acp.loadHistory).not.toHaveBeenCalled();
    await verifyCleanup();
  });

  it('隔离调研遇到权限或凭据请求时使用通用错误，不暴露输入或代为授权', async () => {
    const research = { mcpTools: 'docs:read', currentMcpTools: 'docs:read' };
    for (const state of [
      {
        pendingPermissions: [
          {
            requestId: 'perm',
            options: [],
            toolCall: {
              kind: 'execute-tool-call' as const,
              toolCallId: 'tool',
              id: 'tool',
              seq: 0,
              title: 'private fixture',
              status: 'running' as const,
            },
          },
        ],
      },
      {
        pendingInputRequests: [
          {
            id: 'auth',
            message: 'private fixture',
            fields: [
              {
                id: 'key',
                title: 'private fixture',
                type: 'text' as const,
                secret: true,
                required: true,
              },
            ],
          },
        ],
      },
    ]) {
      const { run, acp, ready, stateSnapshot, disposeResearch, verifyCleanup } = fixture();
      stateSnapshot.mockResolvedValue({ data: { ...ready, ...state } });
      await expect(run({ ...input, research })).rejects.toMatchObject({
        code: 'SCOPE_DENIED',
        message: expect.not.stringContaining('private fixture'),
      });
      expect(acp.resolveInputRequest).not.toHaveBeenCalled();
      expect(acp.resolvePermission).not.toHaveBeenCalled();
      expect(disposeResearch).toHaveBeenCalledOnce();
      await verifyCleanup();
    }
  });

  it('必须读取文档但原有授权已撤销时，返回权限错误且不发起会话', async () => {
    const { run, acp, prepareResearch, disposeResearch } = fixture();
    prepareResearch.mockResolvedValueOnce({
      env: {},
      availability: '',
      approvedToolCount: 0,
      dispose: disposeResearch,
    });
    await expect(
      run({
        ...input,
        research: { mcpTools: 'docs:read', currentMcpTools: '', requiresDocumentTool: true },
      })
    ).rejects.toMatchObject({ code: 'SCOPE_DENIED' });
    expect(acp.startSession).not.toHaveBeenCalled();
    expect(disposeResearch).toHaveBeenCalledOnce();
  });

  it('ACP 认证失败保留权限错误码，不显示提供方返回的原始详情', async () => {
    const { run, acp, verifyCleanup } = fixture();
    acp.startSession.mockResolvedValue(
      err({ type: 'auth_required', cause: { name: 'Error', message: 'private fixture' } })
    );
    await expect(run(input)).rejects.toMatchObject({
      code: 'SCOPE_DENIED',
      message: expect.not.stringContaining('private fixture'),
    });
    expect(acp.sendPrompt).not.toHaveBeenCalled();
    await verifyCleanup();
  });

  it('后台分析没有交互入口，收到问询时停止且不自动作答', async () => {
    const { run, acp, ready, stateSnapshot, verifyCleanup } = fixture();
    stateSnapshot.mockResolvedValue({
      data: {
        ...ready,
        pendingInputRequests: [{ id: 'question', message: '请确认范围', fields: [] }],
      },
    });
    await expect(run(input)).rejects.toThrow('后台需求分析无法接收问询回答');
    expect(acp.resolveInputRequest).not.toHaveBeenCalled();
    expect(acp.loadHistory).not.toHaveBeenCalled();
    await verifyCleanup();
  });

  it('专用会话走隔离 profile，转交原生问询，不自动作答并在退出时清理', async () => {
    const { run, acp, ready, stateSnapshot, prepareResearch, disposeResearch, verifyCleanup } =
      fixture();
    stateSnapshot.mockResolvedValue({
      data: {
        ...ready,
        pendingInputRequests: [{ id: 'question', message: '请确认售后适用范围', fields: [] }],
      },
    });
    await expect(
      run({
        ...input,
        research: { mcpTools: 'docs:search', currentMcpTools: 'docs:search\ndocs:read' },
      })
    ).rejects.toMatchObject({ questions: ['请确认售后适用范围'] });
    expect(prepareResearch).toHaveBeenCalledWith(
      expect.objectContaining({
        mcpTools: 'docs:search',
        currentMcpTools: 'docs:search\ndocs:read',
      })
    );
    expect(acp.startSession.mock.calls[0][0]).toMatchObject({
      inheritConfiguredMcp: false,
      env: { CODEX_HOME: '/private-host-only' },
    });
    expect(acp.sendPrompt.mock.calls[0][0].prompt.text).toContain('调研会话只允许 docs:search');
    expect(acp.resolveInputRequest).not.toHaveBeenCalled();
    expect(acp.resolvePermission).not.toHaveBeenCalled();
    expect(disposeResearch).toHaveBeenCalledOnce();
    await verifyCleanup();
  });

  it('模型配置未应用时不投递提示', async () => {
    const { run, acp, configSnapshot, verifyCleanup } = fixture();
    configSnapshot.mockResolvedValue({ data: { availableCommands: [], options: [modeOption()] } });
    await expect(run(input)).rejects.toThrow('未应用指定配置');
    expect(acp.sendPrompt).not.toHaveBeenCalled();
    await verifyCleanup();
  });

  it('Claude 在无模型覆盖时仍强制并核验原生 Plan 权限模式', async () => {
    const { run, acp, configSnapshot, verifyCleanup } = fixture();
    configSnapshot.mockResolvedValue({
      data: { availableCommands: [], options: [modeOption({ required: 'plan' })] },
    });
    await expect(run({ ...input, execution: { provider: 'claude' } })).resolves.toBe(answer);
    expect(acp.startSession).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ providerId: 'claude', options: { mode: 'plan' } }),
      expect.anything()
    );
    expect(configSnapshot).toHaveBeenCalledBefore(acp.sendPrompt);
    expect(acp.setOption).not.toHaveBeenCalled();
    await verifyCleanup();
  });

  it.each([
    ['codex', 'read-only', 'agent-full-access'],
    ['claude', 'plan', 'acceptEdits'],
  ])('%s 未应用受限模式时不投递需求', async (provider, required, current) => {
    const { run, acp, configSnapshot, verifyCleanup } = fixture();
    configSnapshot.mockResolvedValue({
      data: { availableCommands: [], options: [modeOption({ required, current })] },
    });
    await expect(run({ ...input, execution: { provider } })).rejects.toThrow('未应用只读');
    expect(acp.sendPrompt).not.toHaveBeenCalled();
    expect(acp.resolvePermission).not.toHaveBeenCalled();
    await verifyCleanup();
  });

  it('拒绝已移除的 Agent，且不连接运行时', async () => {
    const { run, client, acp } = fixture();
    await expect(run({ ...input, execution: { provider: 'opencode' } })).rejects.toThrow(
      '请选择 Codex 或 Claude Code'
    );
    expect(client).not.toHaveBeenCalled();
    expect(acp.startSession).not.toHaveBeenCalled();
    expect(acp.sendPrompt).not.toHaveBeenCalled();
  });

  it('Codex 只有协作模式、没有只读权限模式时拒绝投递', async () => {
    const { run, acp, configSnapshot, verifyCleanup } = fixture();
    configSnapshot.mockResolvedValue({
      data: { availableCommands: [], options: [modeOption({ category: 'collaboration_mode' })] },
    });
    await expect(run(input)).rejects.toThrow('未提供');
    expect(acp.setOption).not.toHaveBeenCalled();
    expect(acp.sendPrompt).not.toHaveBeenCalled();
    await verifyCleanup();
  });

  it('失败或非正常结束的回复不能作为分析结果', async () => {
    const { run, acp, promptId, verifyCleanup } = fixture();
    acp.loadHistory.mockImplementation(async () =>
      ok(history(turn(promptId(), answer, { kind: 'error', reason: 'prompt_failed' })))
    );
    await expect(run(input)).rejects.toThrow('未成功完成回复');
    await verifyCleanup();
  });

  it('完成的空白回复不算分析结果', async () => {
    const { run, acp, promptId, verifyCleanup } = fixture();
    acp.loadHistory.mockImplementation(async () => ok(history(turn(promptId(), '   '))));
    await expect(run(input)).rejects.toThrow('未返回命名结果');
    await verifyCleanup();
  });

  it('启动失败时不投递并清理可能已创建的会话', async () => {
    const { run, acp, verifyCleanup } = fixture();
    acp.startSession.mockResolvedValue(err({ type: 'invalid_state', message: '启动失败' }));
    await expect(run(input)).rejects.toThrow('无法启动需求分析 Agent');
    expect(acp.sendPrompt).not.toHaveBeenCalled();
    await verifyCleanup();
  });

  it('启动无响应超时后终止会话，不会迟到地投递提示', async () => {
    const { run, acp, verifyCleanup } = fixture(50);
    acp.startSession.mockReturnValue(new Promise(() => {}));
    await expect(run(input)).rejects.toThrow('需求分析 Agent 超时');
    expect(acp.startSession.mock.calls[0][1]?.signal?.aborted).toBe(true);
    expect(acp.sendPrompt).not.toHaveBeenCalled();
    await verifyCleanup();
  });

  it('宿主取消时中断正在发送的提示并清理临时会话', async () => {
    const { run, acp, verifyCleanup } = fixture();
    const controller = new AbortController();
    acp.sendPrompt.mockImplementationOnce(async () => {
      controller.abort(new Error('工作流已取消'));
      return new Promise(() => {});
    });
    await expect(run({ ...input, signal: controller.signal })).rejects.toThrow('工作流已取消');
    expect(acp.sendPrompt.mock.calls[0][1]?.signal?.aborted).toBe(true);
    expect(acp.loadHistory).not.toHaveBeenCalled();
    await verifyCleanup();
  });
});
