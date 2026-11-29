import type { TaskService } from '@core/features/tasks/api/node/task-service';
import {
  deleteWorkspacePathThroughRegistry,
  type WorkspaceRemovalBroker,
} from '@core/features/workspaces/api/node/operations/workspace-removal';
import { workspacePathIdentityKey } from '@core/features/workspaces/api/workspace-path-identity';
import type {
  ProjectWorkspaceActionResult,
  ProjectWorkspaceActionSummary,
  ProjectWorkspaceRow,
} from '@core/primitives/workspaces/api';
import type { AppDb } from '@core/services/app-db/node/db';
import {
  listProjectWorkspaces,
  type ListProjectWorkspacesDependencies,
} from './list-project-workspaces';

export async function deleteProjectWorkspaces(
  dependencies: ListProjectWorkspacesDependencies & {
    taskService: Pick<TaskService, 'deleteTask'>;
  },
  input: {
    projectId: string;
    paths: string[];
    expectedWorkspaces?: { path: string; workspaceId: string | null }[];
    /** Opt-in (spec §7.1): delete the workspaces' conversation records on the host too. */
    deleteConversations?: boolean;
  }
): Promise<ProjectWorkspaceActionSummary> {
  if (input.paths.length === 0) return { succeededCount: 0, failedCount: 0, results: [] };

  const rows = await listProjectWorkspaces(dependencies, input.projectId);
  const rowsByPath = new Map(
    rows.rows.map((row) => [workspacePathIdentityKey(row.path), row] as const)
  );
  // Confirmation supplies only a precondition, never routing data. A missing
  // or ambiguous snapshot cannot authorize the worktree now occupying the path.
  const expectedIds = new Map<string, string | null | undefined>();
  for (const expected of input.expectedWorkspaces ?? []) {
    const key = workspacePathIdentityKey(expected.path);
    expectedIds.set(
      key,
      expectedIds.has(key) && expectedIds.get(key) !== expected.workspaceId
        ? undefined
        : expected.workspaceId
    );
  }
  const results: ProjectWorkspaceActionResult[] = [];

  for (const targetPath of input.paths) {
    const key = workspacePathIdentityKey(targetPath);
    const row = rowsByPath.get(key);
    if (!row) {
      results.push({
        path: targetPath,
        success: false,
        reason: 'workspace-not-found',
        message: 'Workspace was not found.',
      });
      continue;
    }
    if (
      input.expectedWorkspaces &&
      (expectedIds.get(key) !== row.workspaceId || row.workspaceId === null)
    ) {
      // An unidentified row cannot be safely removed by a fresh path lookup.
      results.push({
        path: targetPath,
        success: false,
        reason: 'unsupported-workspace',
        message: '工作树身份已变化或无法确认，请刷新后重新选择。',
      });
      continue;
    }
    const result = await deleteProjectWorkspaceRow(dependencies, input.projectId, row, {
      deleteConversations: input.deleteConversations ?? false,
    });
    results.push(result);
  }

  const succeededCount = results.filter((result) => result.success).length;
  return {
    succeededCount,
    failedCount: results.length - succeededCount,
    results,
  };
}

async function deleteProjectWorkspaceRow(
  dependencies: {
    db: AppDb;
    runtimes: WorkspaceRemovalBroker;
    taskService: Pick<TaskService, 'deleteTask'>;
  },
  projectId: string,
  row: ProjectWorkspaceRow,
  options: { deleteConversations: boolean }
): Promise<ProjectWorkspaceActionResult> {
  if (row.kind === 'root') {
    return {
      path: row.path,
      workspaceId: row.workspaceId ?? undefined,
      success: false,
      reason: 'root-refused',
      message: 'Repository root cannot be deleted.',
    };
  }

  if (!row.canDelete) {
    return {
      path: row.path,
      workspaceId: row.workspaceId ?? undefined,
      success: false,
      reason: 'unsupported-workspace',
      message: 'This workspace does not support deletion.',
    };
  }

  try {
    // Detach tasks without implicitly deleting their associated checkout. The
    // explicit registry removal below reports any Host refusal.
    for (const { taskId } of row.tasks) {
      await dependencies.taskService.deleteTask(projectId, taskId, {
        deleteWorktree: false,
        deleteBranch: false,
        deleteConversations: options.deleteConversations,
      });
    }
    if (row.workspaceId || row.pathState !== 'missing') {
      const result = await deleteWorkspacePathThroughRegistry(
        dependencies.db,
        dependencies.runtimes,
        {
          projectId,
          workspaceId: row.workspaceId ?? undefined,
          workspacePath: row.path,
          branchName: row.branch ?? undefined,
        },
        { deleteConversations: options.deleteConversations }
      );
      if (!result.success) throw new Error(result.error.message);
    }
    return success(row);
  } catch (error) {
    return {
      path: row.path,
      workspaceId: row.workspaceId ?? undefined,
      success: false,
      reason: 'delete-failed',
      message: error instanceof Error ? error.message : String(error),
    };
  }
}

function success(row: ProjectWorkspaceRow): ProjectWorkspaceActionResult {
  return {
    path: row.path,
    workspaceId: row.workspaceId ?? undefined,
    success: true,
    reclaimedBytes: row.usage?.totalBytes,
  };
}
