import type { AgentProviderId } from '@ply/plugins/agents/types';
import { type AgentStatus } from '@core/primitives/agents/api';
import { type Conversation, type InitialQueuePrompt } from '@core/primitives/conversations/api';
import { type ConversationRow } from '@core/services/app-db/node/schema';

function initialQueueFromRow(row: ConversationRow): InitialQueuePrompt[] | undefined {
  if (row.providerSessionId !== null) return undefined;
  const config = row.config;
  if (config?.type !== 'acp') return undefined;
  return config.initialQueue?.length ? config.initialQueue : undefined;
}

/**
 * Task surfaces only show linked ACP chats. Other registry records remain visible on
 * the machine page.
 */
export function mapConversationRowToConversation(row: ConversationRow): Conversation | null {
  if (row.type !== 'acp' || row.taskId === null || row.projectId === null) return null;
  const config = row.config;
  return {
    id: row.id,
    title: row.title,
    taskId: row.taskId,
    projectId: row.projectId,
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

export function mapConversationRowsToConversations(rows: ConversationRow[]): Conversation[] {
  return rows
    .map(mapConversationRowToConversation)
    .filter((conversation): conversation is Conversation => conversation !== null);
}
