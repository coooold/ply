import { createHash } from 'node:crypto';
import type { GitBranchRef } from '@ply/core/runtimes/git/api';
import type { Result } from '@ply/shared';
import { KeyedMutex } from '@ply/shared/concurrency';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import {
  createWorkspaceRegistry,
  liveWorkspaces,
  workspaceRegistryTable as workspaces,
} from '@core/features/workspaces/api/node/registry';
import { getProvisionedWorkspaceBranch } from '@core/features/workspaces/api/node/workspace-branch';
import type {
  CreateTaskError,
  CreateTaskParams,
  CreateTaskSuccess,
  ProvisionWorkspaceError,
} from '@core/primitives/tasks/api';
import type { WorkspaceConfig } from '@core/primitives/workspaces/api';
import type { AppDb } from '@core/services/app-db/node/db';
import {
  projects,
  tasks,
  type TaskRow,
  type WorkspaceRow,
} from '@core/services/app-db/node/schema';
import type { ProjectRequirement, ProjectRequirementNode } from '../api/model';
import { chooseRequirementBranch } from './requirement-naming';

export type RequirementNodeTaskDependencies = {
  db: AppDb;
  createTask(params: CreateTaskParams): Promise<Result<CreateTaskSuccess, CreateTaskError>>;
  provisionWorkspace(taskId: string): Promise<Result<unknown, ProvisionWorkspaceError>>;
  listRepositoryBranches(projectId: string): Promise<readonly GitBranchRef[]>;
};

type TaskLink = Pick<
  TaskRow,
  'id' | 'projectId' | 'type' | 'workspaceId' | 'archivedAt' | 'deletedAt'
>;

const requirements = new KeyedMutex();
const repositoryBranches = new KeyedMutex();

/** Survives a task commit followed by a failed requirement-graph save or lost acknowledgement. */
function taskIdFor(projectId: string, requirementId: string, nodeId: string): string {
  const id = createHash('sha256')
    .update(JSON.stringify(['ply.requirement-node-task', projectId, requirementId, nodeId]))
    .digest()
    .subarray(0, 16);
  id[6] = (id[6] & 0x0f) | 0x80; // Custom SHA-256 UUID (version 8).
  id[8] = (id[8] & 0x3f) | 0x80;
  const hex = id.toString('hex');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join('-');
}

export async function ensureRequirementNodeTask(
  deps: RequirementNodeTaskDependencies,
  requirement: ProjectRequirement,
  node: ProjectRequirementNode
): Promise<string> {
  const { db } = deps;
  const projectId = requirement.projectId;
  return requirements.runExclusive(JSON.stringify([projectId, requirement.id]), async () => {
    const member = requirement.nodes.find((candidate) => candidate.id === node.id);
    if (!member || member.taskId !== node.taskId) throw new Error('需求节点已改变，请刷新后重试。');
    const id = taskIdFor(projectId, requirement.id, member.id);
    const bindings = requirement.nodes.map((candidate) => {
      const expected = taskIdFor(projectId, requirement.id, candidate.id);
      if (candidate.taskId && candidate.taskId !== expected) {
        throw new Error('需求节点关联了不属于该节点的项目任务。');
      }
      return { id: expected, linked: !!candidate.taskId };
    });

    const repository = loadRepository(db, projectId);
    const rows = new Map(
      readTaskLinks(
        db,
        bindings.map((binding) => binding.id)
      ).map((task) => [task.id, task])
    );
    const existing = rows.get(id);
    if (existing) {
      requiredWorkspace(db, existing, projectId, repository);
      return id;
    }
    if (member.taskId) throw new Error('此节点关联的项目任务已不存在。');

    const donors: { task: TaskLink; workspace: WorkspaceRow }[] = [];
    for (const binding of bindings) {
      const task = rows.get(binding.id);
      if (!task) {
        if (binding.linked) throw new Error('此需求的执行任务已不存在。');
        continue;
      }
      assertTaskOwner(task, projectId);
      if (task.deletedAt || task.archivedAt) continue;
      donors.push({ task, workspace: requiredWorkspace(db, task, projectId, repository) });
    }
    if (!donors.length && rows.size > 0) {
      throw new Error('此需求没有可用的执行工作树，请先恢复关联任务。');
    }

    const register = async (workspaceConfig: WorkspaceConfig): Promise<string> => {
      const result = await deps.createTask({
        id,
        projectId,
        taskConfig: { version: '1', name: member.title },
        workspaceConfig,
      });
      if (!result.success) throw new Error('无法创建需求节点任务：' + detail(result.error));

      // Verify the persisted identity, not just the create result. The caller saves
      // the node link before provisioning this task; a retry then finds the same row.
      const [created] = readTaskLinks(db, [id]);
      if (!created || result.data.task.id !== id || result.data.task.projectId !== projectId) {
        throw new Error('无法确认已创建的需求节点任务。');
      }
      const currentRepository = loadRepository(db, projectId);
      if (currentRepository.id !== repository.id) {
        throw new Error('此需求的项目仓库已改变，请刷新后重试。');
      }
      const workspace = requiredWorkspace(db, created, projectId, currentRepository);
      if (
        result.data.task.workspaceId !== workspace.id ||
        (workspaceConfig.workspace.kind === 'repository-instance' &&
          workspaceConfig.workspace.workspaceId !== workspace.id)
      ) {
        throw new Error('需求节点任务关联到了不同的工作树。');
      }
      return id;
    };

    if (donors.length) {
      const { task, workspace } = donors[0];
      if (donors.some((donor) => donor.workspace.id !== workspace.id)) {
        throw new Error('此需求的执行任务关联了多个不同的工作树。');
      }
      if (
        workspace.observedStatus !== 'present' ||
        workspace.runtimeOverlay?.creation ||
        (workspace.lastCreateOutcome && workspace.lastCreateOutcome.status !== 'succeeded')
      ) {
        const ready = await deps.provisionWorkspace(task.id);
        if (!ready.success) throw new Error('此需求的执行工作树未就绪：' + detail(ready.error));
        const [currentTask] = readTaskLinks(db, [task.id]);
        if (
          !currentTask ||
          requiredWorkspace(db, currentTask, projectId, loadRepository(db, projectId)).id !==
            workspace.id
        ) {
          throw new Error('此需求的执行工作树已改变，请刷新后重试。');
        }
      }
      return register({
        version: '2',
        git: { kind: 'none' },
        workspace: { kind: 'repository-instance', workspaceId: workspace.id },
      });
    }

    // Serialize first-worktree branch selection across requirements in the same
    // repository, through the desktop registry reservation committed by createTask.
    return repositoryBranches.runExclusive(repository.id, async () => {
      const refs = await deps.listRepositoryBranches(projectId);
      if (!refs.some((ref) => sameBranch(ref, requirement.sourceBranch))) {
        throw new Error('需求绑定的来源分支已不可用，未创建工作树。');
      }
      if (loadRepository(db, projectId).id !== repository.id) {
        throw new Error('此需求的项目仓库已改变，请刷新后重试。');
      }
      const branchName = chooseRequirementBranch(branchBase(requirement), [
        ...refs.map(({ branch }) => branch),
        ...reservedBranches(db, repository.id),
      ]);
      return register({
        version: '2',
        git: {
          kind: 'create-branch',
          branchName,
          fromBranch: requirement.sourceBranch,
          pushBranch: false,
        },
        workspace: { kind: 'new-worktree' },
      });
    });
  });
}

function readTaskLinks(db: AppDb, ids: string[]) {
  return db
    .select({
      id: tasks.id,
      projectId: tasks.projectId,
      type: tasks.type,
      workspaceId: tasks.workspaceId,
      archivedAt: tasks.archivedAt,
      deletedAt: tasks.deletedAt,
    })
    .from(tasks)
    .where(inArray(tasks.id, ids))
    .all();
}

function loadRepository(db: AppDb, projectId: string): WorkspaceRow {
  const project = db
    .select({ repositoryId: projects.repositoryWorkspaceId })
    .from(projects)
    .where(and(eq(projects.id, projectId), isNull(projects.deletedAt)))
    .get();
  const repository = project?.repositoryId
    ? createWorkspaceRegistry(db).getLive(project.repositoryId)
    : undefined;
  if (
    repository?.kind !== 'repository' ||
    !repository.path?.trim() ||
    !repository.location ||
    (repository.location === 'remote' && !repository.sshConnectionId) ||
    (repository.location === 'local' && repository.sshConnectionId !== null) ||
    repository.deletionTombstone ||
    repository.observedStatus === 'missing'
  ) {
    throw new Error('此需求的项目仓库不可用。');
  }
  return repository;
}

function assertTaskOwner(task: TaskLink, projectId: string): void {
  if (task.projectId !== projectId || task.type !== 'task') {
    throw new Error('需求节点关联了不属于此项目的普通任务。');
  }
}

function requiredWorkspace(
  db: AppDb,
  task: TaskLink,
  projectId: string,
  repository: WorkspaceRow
): WorkspaceRow {
  assertTaskOwner(task, projectId);
  if (task.deletedAt) throw new Error('此需求节点的任务已删除。');
  if (task.archivedAt) throw new Error('此需求节点的任务已归档。');
  const workspace = task.workspaceId
    ? createWorkspaceRegistry(db).getLive(task.workspaceId)
    : undefined;
  if (
    workspace?.kind !== 'worktree' ||
    workspace.parentId !== repository.id ||
    workspace.location !== repository.location ||
    workspace.sshConnectionId !== repository.sshConnectionId ||
    !workspace.path?.trim() ||
    workspace.observedStatus === 'missing' ||
    workspace.observedGit?.prunable ||
    workspace.deletionTombstone
  ) {
    throw new Error('此需求节点关联的工作树缺失或不可用。');
  }
  return workspace;
}

function sameBranch(a: GitBranchRef, b: GitBranchRef): boolean {
  if (a.type !== b.type || a.branch !== b.branch) return false;
  return a.type === 'local' || (b.type === 'remote' && a.remote.name === b.remote.name);
}

function branchBase(requirement: ProjectRequirement): string {
  if (
    requirement.suggestedBranch &&
    requirement.suggestedBranch.length <= 120 &&
    /^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(requirement.suggestedBranch)
  ) {
    return requirement.suggestedBranch;
  }
  const titleSlug = requirement.title
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, '-')
    .slice(0, 48)
    .replace(/^-+|-+$/gu, '');
  const suffix = createHash('sha256').update(requirement.id).digest('hex').slice(0, 10);
  return `req-${titleSlug ? titleSlug + '-' : ''}${suffix}`;
}

function reservedBranches(db: AppDb, repositoryId: string): string[] {
  return db
    .select({ kind: workspaces.kind, config: workspaces.config, git: workspaces.observedGit })
    .from(workspaces)
    .where(and(liveWorkspaces(), eq(workspaces.parentId, repositoryId)))
    .all()
    .flatMap((workspace) =>
      [getProvisionedWorkspaceBranch(workspace), workspace.git?.branch].filter(
        (branch): branch is string => !!branch
      )
    );
}

function detail(error: CreateTaskError | ProvisionWorkspaceError): string {
  return 'message' in error && error.message ? error.message : error.type;
}
