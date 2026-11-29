import type { AgentProviderId } from '@ply/plugins/agents/types';
import type { AgentStatus } from '@core/primitives/agents/api';
import type { ConversationDeletionTombstone } from './conversation-deletion-tombstone';

export const MAX_CONVERSATION_TITLE_LENGTH = 100;

export type ConversationType = 'pty' | 'acp';

export type InitialQueuePrompt = {
  text: string;
  hiddenContext?: string;
};

export type Conversation<TaskId extends string | null = string | null> = {
  id: string;
  projectId: string;
  /** Null means a conversation owned directly by the project. */
  taskId: TaskId;
  providerId: AgentProviderId;
  title: string;
  lastInteractedAt: string | null;
  /** The provider's ACP session ID, absent until the first session is established. */
  sessionId?: string;
  /** Explicit selections keyed by provider-native ACP config ID. */
  options?: Record<string, string | boolean>;
  /** Initial queued prompts to deliver on first ACP spawn. Only present before sessionId is set. */
  initialQueue?: InitialQueuePrompt[];
  isInitialConversation: boolean | null;
  agentStatus?: AgentStatus | null;
  agentStatusSeen?: boolean;
  type?: 'acp';
};

/** A live project-only association is distinct from an adopted row or a pending task deletion. */
export function isProjectRootConversation(row: {
  projectId: string | null;
  taskId: string | null;
  type: string | null;
  untrackedAt: string | null;
  deletionTombstone: ConversationDeletionTombstone | null;
}): row is typeof row & { projectId: string; taskId: null } {
  return (
    row.type === 'acp' &&
    row.projectId !== null &&
    row.taskId === null &&
    row.untrackedAt === null &&
    row.deletionTombstone === null
  );
}

export type ConversationEvent =
  | {
      type: 'changed';
      conversationId: string;
      taskId: string | null;
      projectId: string;
      changes: Partial<Pick<Conversation, 'lastInteractedAt' | 'title' | 'sessionId'>>;
    }
  | { type: 'created'; conversation: Conversation }
  | {
      type: 'deleted';
      conversationId: string;
      taskId: string | null;
      projectId: string;
    }
  | {
      type: 'agent-status-changed';
      conversationId: string;
      taskId: string | null;
      projectId: string;
      status: AgentStatus;
      seen: boolean;
    };

export type RenameConversationParams = {
  conversationId: string;
  newTitle: string;
};

/** Which host's cached conversation observations to list. */
export type HostConversationScope = {
  location: 'local' | 'remote';
  sshConnectionId: string | null;
};

/**
 * One cached host conversation observation for the machine page (spec §8): the full
 * registry row shape — task-linked and orphaned alike — unlike `Conversation`, which
 * only exists for records owned by a project or one of its tasks.
 */
export type HostConversationRow = {
  id: string;
  title: string;
  provider: string | null;
  type: string | null;
  projectId: string | null;
  taskId: string | null;
  /** Resolved link names for presentation; null when the link is absent or dangling. */
  projectName: string | null;
  taskName: string | null;
  workspacePath: string | null;
  lastSessionActivityAt: string | null;
  observedStatus: 'present' | 'missing' | null;
  lastObservedAt: string | null;
  createdAt: string;
  updatedAt: string;
  /** Live row carrying a deletion tombstone: removal pending until the sweep converges. */
  pendingRemoval: boolean;
};

export type CreateConversationParams = {
  id: string;
  projectId: string;
  taskId: string | null;
  provider: AgentProviderId;
  title: string;
  /** Explicit selections keyed by provider-native ACP config ID. */
  options?: Record<string, string | boolean>;
  isInitialConversation?: boolean;
  initialQueue?: InitialQueuePrompt[];
};
