import type { PullRequest } from '@ply/plugins/pull-requests/schemas';
import { nextDefaultConversationTitle } from '@core/features/conversations/api/browser/conversation-title-utils';
import type { InitialConversationState } from '@core/features/tasks/contributions/browser/task-config/initial-conversation-section';
import { extractIssueMentionTargets } from '@core/primitives/issues/api';
import type { TaskConfig } from '@core/primitives/tasks/api';
import type { TaskLifecycleStatus } from '@core/primitives/tasks/api';
import type { CreateTaskState, LinkedType } from './use-create-task-state';

function buildInitialQueue(state: InitialConversationState) {
  const text = state.prompt.trim();
  if (!text) return undefined;

  const hiddenContextParts: string[] = [];
  if (state.issueContext?.trim()) {
    hiddenContextParts.push(state.issueContext.trim());
  }

  const targets = extractIssueMentionTargets(state.prompt);
  for (const target of targets) {
    const context = state.issueMentionContexts[target.token];
    if (context?.trim()) hiddenContextParts.push(context.trim());
  }

  const hiddenContext = hiddenContextParts.join('\n\n').trim();
  return [
    {
      text: state.prompt,
      ...(hiddenContext && { hiddenContext }),
    },
  ];
}

export function buildInitialConversation(
  state: InitialConversationState
): NonNullable<TaskConfig['initialConversation']> | undefined {
  const { provider } = state;
  if (!provider || !state.initialPromptSupported) return undefined;

  return {
    id: crypto.randomUUID(),
    provider,
    title: nextDefaultConversationTitle(provider, []),
    initialQueue: buildInitialQueue(state),
    options: state.options,
  };
}

export function deriveInitialStatus(
  linkedType: LinkedType,
  linkedPR: PullRequest | null
): TaskLifecycleStatus | undefined {
  if (linkedType !== 'pr' || !linkedPR) return undefined;
  return linkedPR.status === 'open' && !linkedPR.isDraft ? 'review' : undefined;
}

export function buildTaskCreationConfig(
  state: CreateTaskState,
  initialConversation?: InitialConversationState
): TaskConfig {
  return {
    version: '1',
    name: state.taskName.effectiveTaskName,
    linkedIssue: state.linkedType === 'issue' ? (state.linkedIssue ?? undefined) : undefined,
    initialStatus: deriveInitialStatus(state.linkedType, state.linkedPR),
    initialConversation: initialConversation && buildInitialConversation(initialConversation),
  };
}
