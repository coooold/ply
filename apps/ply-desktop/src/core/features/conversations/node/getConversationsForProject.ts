import { and, eq, isNull } from 'drizzle-orm';
import {
  conversationRegistryTable as conversations,
  liveConversations,
} from '@core/features/conversations/api/node/registry';
import {
  mapConversationRowsToConversations,
  mapProjectRootConversation,
} from '@core/features/conversations/api/node/utils';
import type { AppDb } from '@core/services/app-db/node/db';
import { projects } from '@core/services/app-db/node/schema';

export async function getConversationsForProject(db: AppDb, projectId: string) {
  const rows = await db
    .select()
    .from(conversations)
    .where(and(eq(conversations.projectId, projectId), liveConversations()));
  return mapConversationRowsToConversations(rows);
}

/** Read the root conversations only; task and unlinked host observations have their own views. */
export async function getProjectRootConversations(db: AppDb, projectId: string) {
  const rows = await db
    .select({ conversation: conversations })
    .from(conversations)
    .innerJoin(projects, eq(conversations.projectId, projects.id))
    .where(
      and(
        eq(projects.id, projectId),
        isNull(projects.deletedAt),
        eq(conversations.type, 'acp'),
        isNull(conversations.taskId),
        isNull(conversations.deletionTombstone),
        liveConversations()
      )
    );
  return rows.flatMap(({ conversation }) => {
    const mapped = mapProjectRootConversation(conversation);
    return mapped ? [mapped] : [];
  });
}
