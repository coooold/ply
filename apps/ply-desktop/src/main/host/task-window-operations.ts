import { and, eq, isNull } from 'drizzle-orm';
import {
  conversationRegistryTable as conversations,
  liveConversations,
} from '@core/features/conversations/api/node/registry';
import {
  liveWorkspaces,
  workspaceRegistryTable as workspaces,
} from '@core/features/workspaces/api/node/registry';
import type { TaskWindowTarget } from '@core/primitives/desktop-host/api/task-window';
import type { AppDb } from '@core/services/app-db/node/db';
import { projects, tasks } from '@core/services/app-db/node/schema';
import { log } from '@main/lib/logger';

export function createOpenTaskWindowOperation(
  db: AppDb,
  open: (target: TaskWindowTarget) => Promise<void>
) {
  return async (target: TaskWindowTarget): Promise<{ success: boolean; error?: string }> => {
    // Only known local tasks can cause a new privileged renderer to be loaded.
    // The caller never supplies an arbitrary URL, file path, or workspace ID.
    const [task] = await db
      .select({ id: tasks.id })
      .from(tasks)
      .innerJoin(projects, eq(projects.id, tasks.projectId))
      .innerJoin(workspaces, eq(workspaces.id, projects.repositoryWorkspaceId))
      .where(
        and(
          eq(tasks.id, target.taskId),
          eq(projects.id, target.projectId),
          eq(workspaces.location, 'local'),
          liveWorkspaces(),
          isNull(tasks.deletedAt),
          isNull(projects.deletedAt)
        )
      )
      .limit(1);
    if (!task) return { success: false, error: '找不到该本地项目的任务。' };

    if (target.conversationId) {
      const [conversation] = await db
        .select({ id: conversations.id })
        .from(conversations)
        .where(
          and(
            eq(conversations.id, target.conversationId),
            eq(conversations.taskId, task.id),
            liveConversations(),
            isNull(conversations.deletionTombstone)
          )
        )
        .limit(1);
      if (!conversation) return { success: false, error: '该会话不属于此任务或已经删除。' };
    }

    try {
      await open(target);
      return { success: true };
    } catch (error) {
      log.warn('Failed to open task window', error);
      return { success: false, error: '无法打开任务窗口，请重试。' };
    }
  };
}
