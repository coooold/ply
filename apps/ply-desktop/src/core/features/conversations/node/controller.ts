import type { SerializedHostRef } from '@ply/core/primitives/host/api';
import type { ConversationsRuntimeBroker } from '@core/features/conversations/api/runtime-adapter';
import type { AppDb } from '@core/services/app-db/node/db';
import type { ConversationWorkspaceIdentityResolver } from './createConversation';
import { createConversation } from './createConversation';
import { deleteHostConversation } from './delete-host-conversation';
import { deleteConversation } from './deleteConversation';
import { getConversations } from './getConversations';
import {
  getConversationsForProject,
  getProjectRootConversations,
} from './getConversationsForProject';
import { getConversationsForTask } from './getConversationsForTask';
import { linkConversationToTask } from './link-conversation-to-task';
import { listHostConversations } from './list-host-conversations';
import { markConversationSeen } from './markConversationSeen';
import { renameConversation } from './renameConversation';

export function createConversationOperations(dependencies: {
  db: AppDb;
  runtimes: ConversationsRuntimeBroker;
  hostIsReachable: (hostRef: SerializedHostRef) => boolean;
  workspaceIdentity: ConversationWorkspaceIdentityResolver;
}) {
  const { db } = dependencies;
  return {
    getConversations: () => getConversations(db),
    createConversation: (
      params: Parameters<typeof createConversation>[0],
      attachedProject: Parameters<typeof createConversation>[1]['attachedProject']
    ) =>
      createConversation(params, {
        db,
        runtimes: dependencies.runtimes,
        hostIsReachable: dependencies.hostIsReachable,
        workspaceIdentity: dependencies.workspaceIdentity,
        attachedProject,
      }),
    deleteConversation: (projectId: string, taskId: string | null, conversationId: string) =>
      deleteConversation(db, dependencies.runtimes, projectId, taskId, conversationId),
    renameConversation: (conversationId: string, name: string) =>
      renameConversation(
        {
          db,
          runtimes: dependencies.runtimes,
          hostIsReachable: dependencies.hostIsReachable,
        },
        conversationId,
        name
      ),
    getConversationsForTask: (projectId: string, taskId: string) =>
      getConversationsForTask(db, projectId, taskId),
    getConversationsForProject: (projectId: string) => getConversationsForProject(db, projectId),
    getProjectRootConversations: (projectId: string) => getProjectRootConversations(db, projectId),
    markConversationSeen: (conversationId: string) => markConversationSeen(db, conversationId),
    listHostConversations: (scope: Parameters<typeof listHostConversations>[1]) =>
      listHostConversations(db, scope),
    linkConversationToTask: (input: Parameters<typeof linkConversationToTask>[1]) =>
      linkConversationToTask(db, input),
    deleteHostConversation: (conversationId: string) =>
      deleteHostConversation(db, dependencies.runtimes, conversationId),
  };
}
