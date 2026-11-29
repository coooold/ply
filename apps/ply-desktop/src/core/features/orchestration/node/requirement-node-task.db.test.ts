import type { GitBranchRef } from '@ply/core/runtimes/git/api';
import { err, ok } from '@ply/shared';
import { openFixture } from '@tooling/utils/db';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mapTaskRowToTask } from '@core/features/tasks/api/node/utils/utils';
import { createWorkspaceRegistry } from '@core/features/workspaces/api/node/registry';
import type { CreateTaskParams } from '@core/primitives/tasks/api';
import { projects, tasks, type WorkspaceRow } from '@core/services/app-db/node/schema';
import { createDefaultState, createProjectRequirement } from '../api/model';
import {
  ensureRequirementNodeTask,
  type RequirementNodeTaskDependencies,
} from './requirement-node-task';

const main = { type: 'local', branch: 'main' } satisfies GitBranchRef;
const upstream = {
  type: 'remote',
  branch: 'release/v1',
  remote: { name: 'upstream', url: 'https://example.invalid/upstream.git' },
} satisfies GitBranchRef;

function requirement(id = 'requirement-1', sourceBranch: GitBranchRef = main) {
  return createProjectRequirement(createDefaultState(), {
    id,
    projectId: 'project',
    title: 'Add filters',
    requirement: 'Add search filters',
    templateId: 'idea',
    sourceBranch,
    suggestedBranch: '261128-feat-search-filters',
  });
}

describe('ensureRequirementNodeTask', () => {
  let fixture: Awaited<ReturnType<typeof openFixture>>;
  let initialStatus: WorkspaceRow['observedStatus'];

  beforeEach(async () => {
    fixture = await openFixture('empty');
    const { db } = fixture;
    createWorkspaceRegistry(db).adopt({
      id: 'repository',
      type: 'local',
      kind: 'repository',
      location: 'local',
      path: '/repo',
      observedStatus: 'present',
    });
    db.insert(projects)
      .values([
        { id: 'project', name: 'Project', repositoryWorkspaceId: 'repository' },
        { id: 'other-project', name: 'Other' },
      ])
      .run();
    initialStatus = 'present';
  });

  afterEach(() => fixture.close());

  function fixtureDependencies(branches: readonly GitBranchRef[] = [main]) {
    const { db } = fixture;
    const registry = createWorkspaceRegistry(db);
    const createTask = vi.fn<RequirementNodeTaskDependencies['createTask']>(
      async (params: CreateTaskParams) => {
        const target = params.workspaceConfig.workspace;
        const workspaceId = target.kind === 'new-worktree' ? 'wt-' + params.id : target.workspaceId;
        const task = db.transaction((tx) => {
          if (target.kind === 'new-worktree') {
            registry.recordCreationIntent(
              {
                id: workspaceId,
                type: 'local',
                kind: 'worktree',
                location: 'local',
                parentId: 'repository',
                path: '/worktrees/' + params.id,
                observedStatus: initialStatus,
                config: params.workspaceConfig,
              },
              tx
            );
          }
          return tx
            .insert(tasks)
            .values({
              id: params.id,
              projectId: params.projectId,
              name: params.taskConfig.name,
              type: 'task',
              status: 'in_progress',
              workspaceId,
            })
            .returning()
            .get();
        });
        return ok({ task: mapTaskRowToTask(task) });
      }
    );
    const listRepositoryBranches = vi.fn(async () => branches);
    const provisionWorkspace = vi.fn<RequirementNodeTaskDependencies['provisionWorkspace']>(
      async () => ok(undefined)
    );
    return { db, createTask, listRepositoryBranches, provisionWorkspace, registry };
  }

  it('creates one worktree from the stored typed remote source without publishing', async () => {
    const req = requirement('req', upstream);
    const deps = fixtureDependencies([main, upstream]);
    const [node] = req.nodes;

    const taskId = await ensureRequirementNodeTask(deps, req, node);

    expect(deps.createTask).toHaveBeenCalledExactlyOnceWith({
      id: taskId,
      projectId: req.projectId,
      taskConfig: { version: '1', name: node.title },
      workspaceConfig: {
        version: '2',
        workspace: { kind: 'new-worktree' },
        git: {
          kind: 'create-branch',
          fromBranch: req.sourceBranch,
          branchName: req.suggestedBranch,
          pushBranch: false,
        },
      },
    });
    expect(deps.provisionWorkspace).not.toHaveBeenCalled();
  });

  it('does not fall back to a different remote or a similarly named local branch', async () => {
    const req = requirement('req', upstream);
    const deps = fixtureDependencies([
      { type: 'local', branch: upstream.branch },
      { ...upstream, remote: { ...upstream.remote, name: 'origin' } },
    ]);

    await expect(ensureRequirementNodeTask(deps, req, req.nodes[0])).rejects.toThrow(
      '来源分支已不可用'
    );
    expect(deps.createTask).not.toHaveBeenCalled();
  });

  it('recovers the same task after create commits but acknowledgement is lost', async () => {
    const req = requirement();
    const deps = fixtureDependencies();
    const create = deps.createTask.getMockImplementation()!;
    deps.createTask.mockImplementationOnce(async (input) => {
      await create(input);
      throw new Error('lost acknowledgement');
    });
    const [node] = req.nodes;

    await expect(ensureRequirementNodeTask(deps, req, node)).rejects.toThrow(
      'lost acknowledgement'
    );
    const id = await ensureRequirementNodeTask(deps, req, node);
    expect(await ensureRequirementNodeTask(deps, req, node)).toBe(id);
    expect(deps.createTask).toHaveBeenCalledTimes(1);
    expect(deps.listRepositoryBranches).toHaveBeenCalledTimes(1);
  });

  it('serializes concurrent nodes and registers distinct tasks in the same worktree', async () => {
    // The graph still has no links; the second call finds the first committed row
    // from its graph-scoped ID even if the caller has not saved that link yet.
    const req = requirement();
    const deps = fixtureDependencies();
    const [first, second] = req.nodes;
    const [one, two] = await Promise.all([
      ensureRequirementNodeTask(deps, req, first),
      ensureRequirementNodeTask(deps, req, second),
    ]);

    expect(one).not.toBe(two);
    expect(deps.createTask).toHaveBeenCalledTimes(2);
    expect(deps.createTask.mock.calls[1][0].workspaceConfig).toEqual({
      version: '2',
      git: { kind: 'none' },
      workspace: { kind: 'repository-instance', workspaceId: 'wt-' + one },
    });
    expect(deps.provisionWorkspace).not.toHaveBeenCalled();
  });

  it('waits for a pending donor instead of creating another worktree', async () => {
    initialStatus = null;
    const req = requirement();
    const deps = fixtureDependencies();
    const [first, second] = req.nodes;
    const firstTask = await ensureRequirementNodeTask(deps, req, first);
    deps.provisionWorkspace.mockResolvedValueOnce(err({ type: 'missing-workspace' }));
    await expect(ensureRequirementNodeTask(deps, req, second)).rejects.toThrow('执行工作树未就绪');
    expect(deps.createTask).toHaveBeenCalledTimes(1);

    await ensureRequirementNodeTask(deps, req, second);
    expect(deps.provisionWorkspace.mock.calls).toEqual([[firstTask], [firstTask]]);
    expect(deps.createTask.mock.calls[1][0].workspaceConfig.workspace).toEqual({
      kind: 'repository-instance',
      workspaceId: 'wt-' + firstTask,
    });
  });

  it('refuses a missing checkout or archived task without allocating a replacement', async () => {
    const req = requirement();
    const deps = fixtureDependencies();
    const [first, second] = req.nodes;
    first.taskId = await ensureRequirementNodeTask(deps, req, first);
    deps.registry.refresh('wt-' + first.taskId, { observedStatus: 'missing' });

    await expect(ensureRequirementNodeTask(deps, req, second)).rejects.toThrow('工作树缺失');
    deps.registry.refresh('wt-' + first.taskId, { observedStatus: 'present' });
    deps.db.update(tasks).set({ archivedAt: 'archived' }).where(eq(tasks.id, first.taskId)).run();
    await expect(ensureRequirementNodeTask(deps, req, first)).rejects.toThrow('任务已归档');
    await expect(ensureRequirementNodeTask(deps, req, second)).rejects.toThrow('先恢复关联任务');
    expect(deps.createTask).toHaveBeenCalledTimes(1);
    expect(deps.provisionWorkspace).not.toHaveBeenCalled();
  });

  it('refuses a foreign task even when its primary key matches the expected node identity', async () => {
    const req = requirement();
    const deps = fixtureDependencies();
    const [first, second] = req.nodes;
    first.taskId = await ensureRequirementNodeTask(deps, req, first);
    deps.db
      .update(tasks)
      .set({ projectId: 'other-project' })
      .where(eq(tasks.id, first.taskId))
      .run();

    await expect(ensureRequirementNodeTask(deps, req, first)).rejects.toThrow('不属于此项目');
    await expect(ensureRequirementNodeTask(deps, req, second)).rejects.toThrow('不属于此项目');
    expect(deps.createTask).toHaveBeenCalledTimes(1);
  });

  it('serializes new branch selection across different requirements using the same suggestion', async () => {
    const deps = fixtureDependencies();
    const first = requirement('first');
    const second = requirement('second');
    await Promise.all([
      ensureRequirementNodeTask(deps, first, first.nodes[0]),
      ensureRequirementNodeTask(deps, second, second.nodes[0]),
    ]);
    const [one, two] = deps.createTask.mock.calls.map(([input]) => input.workspaceConfig.git);
    expect(one).toMatchObject({ kind: 'create-branch', branchName: first.suggestedBranch });
    expect(two).toMatchObject({
      kind: 'create-branch',
      branchName: expect.stringMatching(/^261128-feat-search-filters-\d{4}$/),
    });
  });
});
