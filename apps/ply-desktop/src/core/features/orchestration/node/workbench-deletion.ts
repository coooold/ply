import { lstat, realpath } from 'node:fs/promises';
import { and, eq, isNull } from 'drizzle-orm';
import type { TaskService } from '@core/features/tasks/api/node/task-service';
import {
  deleteWorkspaceThroughRegistry,
  type WorkspaceRemovalBroker,
} from '@core/features/workspaces/api/node/operations/workspace-removal';
import { createWorkspaceRegistry } from '@core/features/workspaces/api/node/registry';
import type { AppDb } from '@core/services/app-db/node/db';
import { tasks } from '@core/services/app-db/node/schema';
import type { WorkflowState } from '../api/workflow-state';
import {
  canonicalRepositoryRoot,
  deliveryGit,
  localBranchRef,
  refCommit,
  registeredWorktrees,
} from './delivery/git-retention';
import { resolveRepositoryIdentity } from './host/git';
import type { AttemptWorkspace } from './host/jobs';
import type { LoadWorkbenchProject } from './workbench-bindings';
import type { WorkbenchRequirement } from './workbench-repository';

export function createWorkbenchWorktreeRemoval({
  db,
  runtimes,
  taskService,
  loadProject,
  deletePrivateWorkspace,
  deleteIntegrationBranches,
}: {
  db: AppDb;
  runtimes: WorkspaceRemovalBroker;
  taskService: Pick<TaskService, 'deleteTask'>;
  loadProject: LoadWorkbenchProject;
  deletePrivateWorkspace(workspace: AttemptWorkspace): Promise<void>;
  deleteIntegrationBranches(requirementId: string): Promise<void>;
}) {
  const registry = createWorkspaceRegistry(db);

  function readTaskOwner(workspace: AttemptWorkspace) {
    const linked = db
      .select()
      .from(tasks)
      .where(and(eq(tasks.workspaceId, workspace.workspaceId), isNull(tasks.deletedAt)))
      .all();
    const task = db.select().from(tasks).where(eq(tasks.id, workspace.taskId)).get();
    if (
      linked.some(({ id }) => id !== workspace.taskId) ||
      (task &&
        (task.projectId !== workspace.projectId ||
          task.workspaceId !== workspace.workspaceId ||
          task.type !== 'task'))
    ) {
      throw new Error('需求工作树已与其他任务共享或关联发生变更，未删除。');
    }
    return task && !task.deletedAt ? task : undefined;
  }

  async function inspectTaskWorktree(workspace: AttemptWorkspace) {
    const row = registry.getLive(workspace.workspaceId);
    const config = row?.config?.git;
    if (
      row &&
      (row.kind !== 'worktree' ||
        row.location !== 'local' ||
        row.parentId !== workspace.repositoryId ||
        row.deletionTombstone !== null ||
        row.path === null ||
        config?.kind !== 'create-branch' ||
        config.branchName !== workspace.branch ||
        config.fromBranch.type !== 'local' ||
        config.fromBranch.branch !== workspace.baselineCommit)
    ) {
      throw new Error('无法核对工作树的原始任务和本地分支，未删除。');
    }

    const stat = await lstat(workspace.path).catch((error: unknown) => {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return null;
      throw error;
    });
    const git = deliveryGit(workspace.repositoryPath);
    const ref = await localBranchRef(git, workspace.branch);
    const registration = (await registeredWorktrees(git)).find(
      ({ path }) => path === workspace.path
    );
    const currentPath = row?.path && stat ? await realpath(row.path) : row?.path;
    if (
      (row && currentPath !== workspace.path) ||
      (registration &&
        (registration.primary || registration.locked || registration.branch !== ref)) ||
      (stat &&
        (!row ||
          !stat.isDirectory() ||
          stat.isSymbolicLink() ||
          !registration ||
          (await realpath(workspace.path)) !== workspace.path ||
          (await resolveRepositoryIdentity(workspace.path)) !==
            (await resolveRepositoryIdentity(workspace.repositoryPath))))
    ) {
      throw new Error('需求工作树已移动、锁定或切换到其他分支，未删除。');
    }
    return { row, git, ref, registration, present: stat !== null };
  }

  return async (
    requirement: WorkbenchRequirement<WorkflowState>,
    workspaces: readonly AttemptWorkspace[]
  ) => {
    if (requirement.kind === 'legacy') {
      if (!requirement.legacy || requirement.legacy.nodes.some(({ taskId }) => taskId))
        throw new Error('旧需求无法确认关联工作树及分支归属。可取消勾选，仅删除需求。');
      return;
    }
    const owned = new Map<string, AttemptWorkspace>();
    for (const workspace of workspaces) {
      const previous = owned.get(workspace.workspaceId);
      const binding = requirement.projects.find(
        ({ projectId, repositoryId }) =>
          projectId === workspace.projectId && repositoryId === workspace.repositoryId
      );
      const project = binding && (await loadProject(binding.projectId));
      if (
        workspace.requirementId !== requirement.id ||
        !/^ply\/workbench\/[a-f0-9]{64}$/u.test(workspace.branch) ||
        project?.type !== 'local' ||
        project.repositoryWorkspaceId !== workspace.repositoryId ||
        (await canonicalRepositoryRoot(project.path)) !== workspace.repositoryPath ||
        (previous &&
          (previous.taskId !== workspace.taskId ||
            previous.repositoryId !== workspace.repositoryId ||
            previous.path !== workspace.path ||
            previous.branch !== workspace.branch))
      ) {
        throw new Error('无法确认需求工作树的仓库归属，未删除。');
      }
      if (workspace.provenance === 'task-service') {
        readTaskOwner(workspace);
        await inspectTaskWorktree(workspace);
      }
      owned.set(workspace.workspaceId, workspace);
    }

    for (const workspace of owned.values()) {
      if (workspace.provenance === 'engine-private') {
        await deletePrivateWorkspace(workspace);
        continue;
      }
      if (readTaskOwner(workspace)) {
        // The native task owns the ACP/TUI/PTY lifecycle. Preserve its conversations.
        await taskService.deleteTask(workspace.projectId, workspace.taskId, {
          deleteWorktree: false,
          deleteConversations: false,
        });
      }
      const initial = await inspectTaskWorktree(workspace);
      if (initial.row) {
        const removed = await deleteWorkspaceThroughRegistry(db, runtimes, workspace.workspaceId, {
          deleteBranch: true,
          expectedBranch: workspace.branch,
        });
        if (!removed.success) throw new Error(removed.error.message);
      }
      const remaining = await inspectTaskWorktree(workspace);
      if (remaining.present || remaining.registration)
        throw new Error('仍检测到需求工作树，需求保留以便重试。');
      if ((await refCommit(remaining.git, remaining.ref)) !== undefined)
        // An independently removed worktree can leave its dedicated branch behind.
        await remaining.git.exec(['branch', '-D', '--', workspace.branch]);
    }
    await deleteIntegrationBranches(requirement.id);
  };
}
