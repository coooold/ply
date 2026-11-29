import type { AgentProviderId } from '@ply/plugins/agents/types';
import { WireError } from '@ply/wire/rpc';
import { getConversationsClient } from '@core/features/conversations/api/browser/client';

export interface OrchestrationRunInput {
  projectId: string;
  taskId: string;
  attemptId: string;
  provider: AgentProviderId;
  title: string;
  prompt: string;
  options?: Record<string, string>;
  existingConversation?: boolean;
  beforeSend?: () => Promise<void>;
}

/** Delivery may already have happened: keep the durable claim and reconcile the transcript. */
export class OrchestrationDeliveryUnknownError extends Error {
  constructor(cause: unknown) {
    super('无法确认指令是否已送达，请查看任务会话或暂停本次执行。', { cause });
    this.name = 'OrchestrationDeliveryUnknownError';
  }
}

function requireSuccess<T>(
  result: { success: true; data: T } | { success: false; error: { type: string } }
) {
  if (!result.success) {
    const error = result.error;
    throw new Error(
      'message' in error && typeof error.message === 'string' ? error.message : error.type
    );
  }
  return result.data;
}

// Prevent a local pause from racing a late sendPrompt after its conversation has been killed.
const starting = new Map<string, Promise<void>>();

async function launch(input: OrchestrationRunInput): Promise<void> {
  if (!input.prompt.trim()) throw new Error('任务指令为空。');
  const client = await getConversationsClient();
  const key = { conversationId: input.attemptId };
  if (!input.existingConversation)
    requireSuccess(
      await client.createConversation({
        id: input.attemptId,
        projectId: input.projectId,
        taskId: input.taskId,
        provider: input.provider,
        title: input.title,
        ...(input.options && { options: input.options }),
      })
    );
  const attached = requireSuccess(await client.acp.attach(key));
  requireSuccess(
    await client.acp.startSession(
      { ...key, mode: input.existingConversation && attached?.sessionId ? 'resume' : 'fresh' },
      { timeoutMs: 0 }
    )
  );

  try {
    // Some ACP adapters clear unknown desired values instead of rejecting startup.
    // Do not deliver the task to a different model silently.
    if (input.options && Object.keys(input.options).length) {
      const config = (await client.acp.session.state(key, 'config').snapshot()).data;
      for (const [id, value] of Object.entries(input.options)) {
        if (!config?.options?.some((o) => o.id === id && o.currentValue === value))
          throw Error(
            'Agent 未应用配置 ' + id + '=' + value + '，未发送任务。请检查模型和推理强度是否可用。'
          );
      }
    }
    await input.beforeSend?.();
  } catch (error) {
    // A stale claim must not receive work. Shut down this empty attempt-owned session.
    await client.acp.terminate(key).catch(() => {});
    throw error;
  }

  // ACK means accepted, not completed. The transcript observer owns terminal transitions.
  const ack = await client.acp
    .sendPrompt(
      {
        ...key,
        promptId: input.attemptId,
        prompt: { text: input.prompt },
      },
      { timeoutMs: 0 }
    )
    .catch((cause: unknown) => {
      if (cause instanceof WireError && cause.delivery === 'not-sent') throw cause;
      throw new OrchestrationDeliveryUnknownError(cause);
    });
  requireSuccess(ack);
}

export function startOrchestrationRun(input: OrchestrationRunInput): Promise<void> {
  const pending = starting.get(input.attemptId);
  if (pending) return pending;
  const launchPromise = launch(input).finally(() => starting.delete(input.attemptId));
  starting.set(input.attemptId, launchPromise);
  return launchPromise;
}

/** Terminate the attempt-owned session, not the user's other conversations on this worktree. */
export async function pauseOrchestrationRun(attemptId: string): Promise<void> {
  await starting.get(attemptId)?.catch(() => {});
  const client = await getConversationsClient();
  requireSuccess(await client.acp.terminate({ conversationId: attemptId }));
}
