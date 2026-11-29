import { randomUUID } from 'node:crypto';
import type { GeneralAgentTaskExecution } from '@core/primitives/agents/api/general-agent-task-execution';
import { GeneralAgentTaskError } from '../api/general-agent-task';

type ProbeRunner = (task: {
  execution: GeneralAgentTaskExecution;
  prompt: string;
  signal: AbortSignal;
}) => Promise<string>;

// The renderer chooses configuration, never the prompt, environment, tools or directory.
export function createGeneralAgentTaskProbe(run: ProbeRunner) {
  let pending = false;
  return async (execution: GeneralAgentTaskExecution, signal?: AbortSignal) => {
    if (pending) return { success: false, message: '正在测试 Agent 配置，请等待本次测试完成。' };
    pending = true;
    const timeout = AbortSignal.timeout(60_000);
    try {
      const token = 'PLY-' + randomUUID();
      const reply = await run({
        execution,
        prompt: '这是配置连通性测试。不要使用工具。请只回复下面一行原文：\n' + token,
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      return reply.trim() === token
        ? { success: true, message: '测试成功，Agent 已按当前配置完成任务。' }
        : { success: false, message: 'Agent 已响应，但未返回预期结果。请核对模型配置后重试。' };
    } catch (error) {
      // CLI and adapter errors may contain transport headers or excerpts from their environment.
      return {
        success: false,
        message: timeout.aborted
          ? '测试超时。请检查网络和模型服务后重试。'
          : error instanceof GeneralAgentTaskError
            ? error.message
            : '测试未通过。请确认所选 Agent 已安装并登录，模型和思考强度在当前账号可用。',
      };
    } finally {
      pending = false;
    }
  };
}
