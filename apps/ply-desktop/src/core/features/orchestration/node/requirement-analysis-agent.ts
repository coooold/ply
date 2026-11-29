import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { LOCAL_HOST_REF } from '@ply/core/primitives/host/api';
import { acceptsProviderValue, type TranscriptTurn } from '@ply/core/runtimes/acp/api/client';
import type { HostRuntimesClient, RuntimeBroker } from '@ply/core/services/runtime-broker/api';
import { isSupportedAgentProviderId } from '@ply/plugins/agents/types';
import { log } from '@ply/shared/logger';
import { executionOptions, type AgentExecution } from '../api/model';
import { PluginError } from '../api/plugins/protocol';
import {
  prepareRequirementResearchProfile,
  type ResearchProfile,
} from './requirement-research-profile';

const ANALYSIS_TIMEOUT_MS = 120_000;
const POLL_INTERVAL_MS = 250;
const CLEANUP_TIMEOUT_MS = 15_000;
const READ_ONLY_MODE = 'read-only';

export class ReadOnlyAgentClarification extends Error {
  constructor(readonly questions: string[]) {
    super('只读 Agent 需要用户补充信息。');
  }
}

function requireSuccess<T>(
  result: { success: true; data: T } | { success: false; error: unknown },
  message: string
): T {
  if (!result.success) {
    const cause = result.error;
    if (cause && typeof cause === 'object' && 'type' in cause && cause.type === 'auth_required')
      throw new PluginError(
        'SCOPE_DENIED',
        '需求分析 Agent 需要认证。请检查提供方的登录配置后重试。'
      );
    throw new Error(message, { cause });
  }
  return result.data;
}

function committedAnswer(turns: TranscriptTurn[], promptId: string): string | undefined {
  const turn = turns.find(
    (candidate) =>
      candidate.initiator === 'user' &&
      candidate.items.some(
        (item) => item.kind === 'message' && item.role === 'user' && item.promptId === promptId
      )
  );
  if (!turn?.outcome) return undefined;
  if (turn.outcome.kind !== 'done' || turn.outcome.reason !== 'end_turn') {
    throw new Error('需求分析 Agent 未成功完成回复。');
  }
  const answer = turn.items
    .flatMap((item) => (item.kind === 'message' && item.role === 'assistant' ? [item.text] : []))
    .at(-1)
    ?.trim();
  if (!answer) throw new Error('需求分析 Agent 未返回命名结果。');
  return answer;
}

// Live snapshots don't accept a call signal. Bound them with the same deadline as the RPCs.
function beforeAbort<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    if (signal.aborted) abort();
    else signal.addEventListener('abort', abort, { once: true });
    void work.then(
      (result) => {
        signal.removeEventListener('abort', abort);
        resolve(result);
      },
      (error: unknown) => {
        signal.removeEventListener('abort', abort);
        reject(error);
      }
    );
  });
}

async function waitForAnswer(
  acp: HostRuntimesClient['acp'],
  key: { conversationId: string },
  promptId: string,
  signal: AbortSignal,
  pollIntervalMs: number,
  allowClarification: boolean
): Promise<string> {
  const live = acp.session.state(key, 'state');
  for (;;) {
    signal.throwIfAborted();
    const { data: state } = await beforeAbort(live.snapshot(), signal);
    if (state.pendingPermissions.length) {
      throw new PluginError(
        'SCOPE_DENIED',
        '需求分析 Agent 请求了工具权限，已停止。请检查只读工具授权后重试。'
      );
    }
    if (state.pendingInputRequests?.length) {
      if (allowClarification) {
        const sensitive = state.pendingInputRequests.some(({ fields }) =>
          fields.some((field) => field.type === 'text' && field.secret)
        );
        if (sensitive)
          throw new PluginError('SCOPE_DENIED', '资料服务需要认证。请在提供方完成授权后重试。');
        const prompts = [
          ...new Set(
            state.pendingInputRequests.flatMap(({ message, fields }) =>
              [message, ...fields.map(({ title }) => title)]
                .map((value) => value.trim().slice(0, 2000))
                .filter(Boolean)
            )
          ),
        ].slice(0, 16);
        throw new ReadOnlyAgentClarification(prompts.length ? prompts : ['请补充缺失的需求信息。']);
      }
      throw new Error('后台需求分析无法接收问询回答。请补充需求信息后重试。');
    }
    if (state.lifecycle === 'closed') throw new Error('需求分析 Agent 会话已关闭。');
    if (state.transcript && state.transcript.lastCommittedTurnSeq !== null) {
      let before: number | undefined;
      for (;;) {
        signal.throwIfAborted();
        const page = requireSuccess(
          await beforeAbort(
            acp.loadHistory({ ...key, before, limit: 32 }, { signal, timeoutMs: 0 }),
            signal
          ),
          '无法读取需求分析 Agent 的回复。'
        );
        if (page.kind === 'unavailable') break;
        const answer = committedAnswer(page.turns, promptId);
        if (answer !== undefined) return answer;
        const cursor = page.nextCursor;
        if (cursor === null || (before !== undefined && cursor >= before)) break;
        before = cursor;
      }
    }
    await beforeAbort(sleep(pollIntervalMs, undefined, { signal }), signal);
  }
}

export function createRequirementAnalysisAgent(
  runtimes: Pick<RuntimeBroker, 'client'>,
  {
    timeoutMs = ANALYSIS_TIMEOUT_MS,
    pollIntervalMs = POLL_INTERVAL_MS,
    isolated = false,
    prepareResearch = prepareRequirementResearchProfile,
  } = {}
) {
  return async function analyze(input: {
    execution: AgentExecution;
    prompt: string;
    signal?: AbortSignal;
    research?: {
      mcpTools: string;
      currentMcpTools: string;
      requiresDocumentTool?: boolean;
      readProviderEnvironment?: () => Promise<Record<string, string>>;
    };
  }): Promise<string> {
    input.signal?.throwIfAborted();
    const { provider } = input.execution;
    if (!isSupportedAgentProviderId(provider)) {
      throw new Error('请选择 Codex 或 Claude Code 来分析需求。');
    }
    if (input.research && provider !== 'codex') {
      throw new Error('此 Agent 不支持隔离需求调研。请选择 Codex，或手工补充已读取的资料。');
    }
    const cwd = await mkdtemp(join(tmpdir(), 'ply-requirement-'));
    const key = { conversationId: randomUUID() };
    const promptId = randomUUID();
    const controller = new AbortController();
    const signal = input.signal
      ? AbortSignal.any([controller.signal, input.signal])
      : controller.signal;
    const deadline = setTimeout(
      () => controller.abort(new Error('需求分析 Agent 超时，请重试。')),
      timeoutMs
    );
    let acp: HostRuntimesClient['acp'] | undefined;
    let research: ResearchProfile | undefined;
    let answer: string;
    let cleanupFailed = false;
    try {
      signal.throwIfAborted();
      const runtime = requireSuccess(
        await beforeAbort(runtimes.client(LOCAL_HOST_REF), signal),
        '本地 Agent 运行时不可用。'
      );
      if (input.research) {
        const providerEnvironment = input.research.readProviderEnvironment
          ? await beforeAbort(input.research.readProviderEnvironment(), signal)
          : undefined;
        research = await prepareResearch({
          agentConfig: runtime.agentConfig,
          mcpTools: input.research.mcpTools,
          currentMcpTools: input.research.currentMcpTools,
          providerEnvironment,
          signal,
        });
        if (input.research.requiresDocumentTool && research.approvedToolCount === 0) {
          throw new PluginError(
            'SCOPE_DENIED',
            '原始链接无法公开读取，当前需求没有可用的已授权文档工具。'
          );
        }
      }
      acp = runtime.acp;
      // These adapters advertise the native permission-mode IDs in their ACP fixtures.
      const requiredMode = provider === 'codex' ? READ_ONLY_MODE : 'plan';
      const profile = executionOptions(input.execution);
      const options = { ...profile, mode: requiredMode };
      const call = { signal, timeoutMs: 0 };
      // Naming needs only the supplied text. Do not pass a project cwd or environment,
      // register a chat, or enqueue instructions before validating the permission mode.
      requireSuccess(
        await beforeAbort(
          acp.startSession(
            {
              ...key,
              cwd,
              providerId: provider,
              sessionId: null,
              mode: 'fresh',
              options,
              ...(research && { env: research.env }),
              ...((isolated || research) && { inheritConfiguredMcp: false as const }),
            },
            call
          ),
          signal
        ),
        research
          ? '无法启动隔离需求分析。请检查 Codex 登录和只读连接配置。'
          : '无法启动需求分析 Agent，请检查项目的 Agent 设置。'
      );
      const configState = acp.session.state(key, 'config');
      const { data: config } = await beforeAbort(configState.snapshot(), signal);
      const mode = config.options?.find(
        (option) =>
          option.category === 'mode' &&
          option.id === 'mode' &&
          acceptsProviderValue(option, requiredMode)
      );
      if (!mode) {
        throw new PluginError(
          'SCOPE_DENIED',
          '此 Agent 未提供需求分析所需的只读或安全计划模式。请选择其他 Agent。'
        );
      }
      if (mode.currentValue !== requiredMode) {
        throw new PluginError(
          'SCOPE_DENIED',
          '需求分析 Agent 未应用只读或安全计划模式，未发送需求内容。'
        );
      }
      for (const [id, value] of Object.entries(profile)) {
        if (!config.options?.some((option) => option.id === id && option.currentValue === value)) {
          throw new Error('需求分析 Agent 未应用指定配置：' + id + '，请检查模型与推理强度。');
        }
      }
      signal.throwIfAborted();
      const text = research ? [research.availability, input.prompt].join('\n\n') : input.prompt;
      requireSuccess(
        await beforeAbort(acp.sendPrompt({ ...key, promptId, prompt: { text } }, call), signal),
        '无法发送需求分析指令。'
      );
      answer = await waitForAnswer(acp, key, promptId, signal, pollIntervalMs, Boolean(research));
    } finally {
      clearTimeout(deadline);
      try {
        if (acp) {
          requireSuccess(
            await acp.terminate(key, { timeoutMs: CLEANUP_TIMEOUT_MS }),
            '无法清理需求分析 Agent 会话。'
          );
        }
      } catch {
        cleanupFailed = true;
        log.warn('Failed to terminate requirement analysis ACP session', key);
      }
      try {
        await research?.dispose();
      } catch {
        cleanupFailed = true;
        log.warn('Failed to remove requirement research provider profile', key);
      }
      try {
        await rm(cwd, { force: true, recursive: true });
      } catch {
        cleanupFailed = true;
        log.warn('Failed to remove requirement analysis working directory', key);
      }
    }
    if (cleanupFailed) throw new Error('无法清理需求分析 Agent 工作环境。');
    return answer;
  };
}
