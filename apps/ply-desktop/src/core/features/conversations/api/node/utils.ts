import type { AgentProviderId } from '@ply/plugins/agents/types';
import { type AgentStatus } from '@core/primitives/agents/api';
import {
  isProjectRootConversation,
  type Conversation,
  type InitialQueuePrompt,
} from '@core/primitives/conversations/api';
import { type ConversationRow } from '@core/services/app-db/node/schema';

function initialQueueFromRow(row: ConversationRow): InitialQueuePrompt[] | undefined {
  if (row.providerSessionId !== null) return undefined;
  const config = row.config;
  if (config?.type !== 'acp') return undefined;
  return config.initialQueue?.length ? config.initialQueue : undefined;
}

/** Task surfaces only show task-linked ACP chats. */
export function mapConversationRowToConversation(
  row: ConversationRow
): Conversation<string> | null {
  if (row.type !== 'acp' || row.taskId === null || row.projectId === null) return null;
  return toConversation(row, row.projectId, row.taskId);
}

export function mapProjectRootConversation(row: ConversationRow): Conversation<null> | null {
  if (!isProjectRootConversation(row)) return null;
  return toConversation(row, row.projectId, null);
}

function toConversation<TaskId extends string | null>(
  row: ConversationRow,
  projectId: string,
  taskId: TaskId
): Conversation<TaskId> {
  const config = row.config;
  return {
    id: row.id,
    title: row.title,
    taskId,
    projectId,
    providerId: row.provider as AgentProviderId,
    sessionId: row.providerSessionId ?? undefined,
    options: config?.type === 'acp' ? config.options : undefined,
    initialQueue: initialQueueFromRow(row),
    lastInteractedAt: row.lastSessionActivityAt ?? null,
    isInitialConversation: row.isInitialConversation,
    agentStatus: (row.agentStatus as AgentStatus | null) ?? null,
    agentStatusSeen: row.agentStatusSeen === 1,
    type: 'acp',
  };
}

export function mapConversationRowsToConversations(
  rows: ConversationRow[]
): Conversation<string>[] {
  return rows
    .map(mapConversationRowToConversation)
    .filter((conversation): conversation is Conversation<string> => conversation !== null);
}
