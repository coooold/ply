import { openFixture, reopenFixture } from '@tooling/utils/db';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createDefaultState,
  createProjectRequirement,
} from '@core/features/orchestration/api/model';
import {
  deleteRequirement,
  insertRequirement,
  updateRequirement,
} from '@core/features/orchestration/node/requirement-store';
import {
  createWorkbenchRepository,
  type CreateWorkbenchRequirement,
} from '@core/features/orchestration/node/workbench-repository';
import { createWorkspaceRegistry } from '@core/features/workspaces/api/node/registry';
import * as schema from '@core/services/app-db/node/schema';

const { projects, tasks, workspaces, workbenchRequirements, workbenchProjects } = schema;

describe('multi-project workbench migration from a pre-workbench fixture', () => {
  let fixture: Awaited<ReturnType<typeof openFixture>>;

  beforeEach(async () => {
    // Includes real bundled DDL from the oldest baseline without workbench tables.
    fixture = await openFixture('pre-0047');
  });

  afterEach(() => fixture.close());

  function setupProject(id: string, kind: 'repository' | 'directory' = 'repository') {
    const repositoryId = 'root-' + id;
    createWorkspaceRegistry(fixture.db).adopt({
      id: repositoryId,
      type: 'local',
      kind,
      location: 'local',
      path: '/tmp/example-' + id,
      observedStatus: 'present',
    });
    fixture.db.insert(projects).values({ id, name: id, repositoryWorkspaceId: repositoryId }).run();
    return {
      projectId: id,
      repositoryId,
      baselineCommit: 'a'.repeat(40),
      integrationBranch: 'requirement/cancellation',
    };
  }

  function setupWorkflow() {
    const api = setupProject('API');
    const web = setupProject('Web');
    const repo = createWorkbenchRepository(fixture.db);
    const template = repo.publishTemplate({
      id: 'v1',
      title: '需求交付',
      definition: { nodes: [] },
    });
    const input = {
      id: 'cancel-order',
      title: '取消订单',
      goal: '重试保持幂等',
      projects: [{ ...api, targetBranch: 'main', modules: ['services/orders'] }, web],
      strategy: 'independent-branch',
      template: { id: template.id, version: template.version },
      state: { decisions: [], jobs: [] },
    } satisfies CreateWorkbenchRequirement;
    return { api, web, repo, template, input };
  }

  it('projects the same requirement and all bindings from either project and persists CAS changes', () => {
    const { repo, template, input } = setupWorkflow();
    const created = repo.create(input);
    expect(repo.list('API')).toEqual([created]);
    expect(repo.list('Web')).toEqual([created]);
    expect(repo.get(input.id, 'Other')).toBeNull();
    expect(
      repo.updateDetails(input.id, 0, {
        title: '取消未支付订单',
        goal: '重试后仍只取消一次',
        state: { phase: 'updated-brief' },
      })
    ).toBe(true);
    const concurrentlyRead = { decisions: [{ version: '1' }] };
    expect(repo.updateState(input.id, 0, concurrentlyRead)).toBe(false);
    expect(repo.get(input.id, 'API')).toMatchObject({
      title: '取消未支付订单',
      goal: '重试后仍只取消一次',
      revision: 1,
      state: { phase: 'updated-brief' },
    });
    expect(repo.updateState(input.id, 1, concurrentlyRead)).toBe(true);

    const newTemplate = repo.publishTemplate({
      id: template.id,
      title: '更新模板',
      definition: { nodes: ['new-step'] },
      expectedVersion: template.version,
    });
    expect(() =>
      repo.publishTemplate({
        id: template.id,
        title: '并发修改',
        definition: { nodes: ['wrong-template'] },
        expectedVersion: template.version,
      })
    ).toThrow('模板已更新');
    const secondConnection = reopenFixture(fixture);
    try {
      const reopened = createWorkbenchRepository(secondConnection.db);
      expect(reopened.listTemplates()).toEqual([newTemplate]);
      expect(reopened.getTemplate(template.id)).toEqual(newTemplate);
      expect(reopened.getTemplate(template.id, template.version)).toEqual(template);
      expect(reopened.get(input.id, 'Web')).toMatchObject({
        kind: 'workflow',
        title: '取消未支付订单',
        goal: '重试后仍只取消一次',
        template: { id: template.id, version: template.version },
        revision: 2,
        state: concurrentlyRead,
      });
    } finally {
      secondConnection.close();
    }
  });

  it('rejects directories, stale repository IDs, a missing locked template and occupied branches', () => {
    const { web, api, repo, input } = setupWorkflow();
    const directory = setupProject('Other', 'directory');
    expect(repo.listAvailableProjects().map(({ projectId }) => projectId)).toEqual(['API', 'Web']);
    expect(() => repo.create({ ...input, projects: [api, directory] })).toThrow('本地 Git 仓库');
    expect(() =>
      repo.create({ ...input, projects: [{ ...web, repositoryId: 'old-root' }] })
    ).toThrow('仓库已变更');
    expect(() => repo.create({ ...input, template: { ...input.template, version: 99 } })).toThrow(
      '模板版本不可用'
    );
    expect(() => repo.create({ ...input, projects: [api, api] })).toThrow('不能重复绑定');
    expect(() =>
      repo.create({ ...input, projects: [{ ...api, modules: ['../outside'] }] })
    ).toThrow();
    expect(() => repo.create({ ...input, strategy: 'merge-to-target' })).toThrow('目标分支');
    expect(repo.list()).toEqual([]);
    const created = repo.create(input);
    expect(() => repo.create({ ...input, id: 'other-requirement' })).toThrow('集成分支已被');
    expect(repo.list()).toEqual([created]);
    expect(fixture.sqlite.pragma('foreign_key_check')).toEqual([]);
  });

  it('reuses the single-repository legacy execution history and ignores discovered empty worktrees', () => {
    const api = setupProject('API');
    const web = setupProject('Web');
    const registry = createWorkspaceRegistry(fixture.db);
    registry.adopt({
      id: 'discovered',
      type: 'local',
      kind: 'worktree',
      parentId: api.repositoryId,
      location: 'local',
      path: '/tmp/discovered-empty',
      observedStatus: 'present',
    });
    const { db } = fixture;
    db.insert(tasks)
      .values({
        id: 'old-task',
        projectId: api.projectId,
        name: '历史任务',
        status: 'done',
        workspaceId: 'discovered',
      })
      .run();
    const repo = createWorkbenchRepository(db);
    expect(repo.list()).toEqual([]);

    const settings = createDefaultState();
    const old = createProjectRequirement(settings, {
      id: 'old-legacy',
      projectId: api.projectId,
      sourceBranch: { type: 'local', branch: 'main' },
      templateId: settings.templates[0].id,
      title: '历史需求',
      requirement: '历史需求正文',
    });
    Object.assign(old.nodes[0], {
      status: 'completed',
      taskId: 'old-task',
      attemptId: 'old-attempt',
      conversationId: 'old-session',
      output: '旧报告',
    });
    insertRequirement(db, old);
    repo.migrateLegacyRequirements();
    const expected = {
      id: old.id,
      kind: 'legacy',
      title: old.title,
      goal: old.requirement,
      projects: [
        {
          projectId: api.projectId,
          repositoryId: api.repositoryId,
          baselineCommit: null,
          integrationBranch: null,
        },
      ],
      state: null,
      template: null,
      legacy: old,
    };
    expect(repo.list(api.projectId)).toMatchObject([expected]);
    expect(repo.list(web.projectId)).toEqual([]);
    expect(repo.updateState(old.id, 0, { approval: 'forbidden' })).toBe(false);
    repo.migrateLegacyRequirements();
    expect(db.select().from(workbenchRequirements).all()).toHaveLength(1);
    expect(db.select().from(workbenchProjects).all()).toHaveLength(1);

    old.nodes[0].output = '兼容工作流更新';
    updateRequirement(db, old);
    db.delete(tasks).where(eq(tasks.id, 'old-task')).run();
    db.delete(workspaces).where(eq(workspaces.id, 'discovered')).run();
    db.delete(projects).where(eq(projects.id, api.projectId)).run();
    expect(repo.get(old.id)).toMatchObject(expected);
    expect(repo.get(old.id)?.state).toBeNull();
    expect(deleteRequirement(db, api.projectId, old.id)).toBe(true);
    expect(repo.get(old.id)).toBeNull();
    expect(db.select().from(workbenchProjects).all()).toHaveLength(0);
  });

  it('keeps historical bindings even when a participating project is removed and re-added', () => {
    const { repo, input, api } = setupWorkflow();
    const created = repo.create(input);
    fixture.db.delete(projects).where(eq(projects.id, api.projectId)).run();
    fixture.db
      .insert(projects)
      .values({ id: 'Readded', name: 'API', repositoryWorkspaceId: api.repositoryId })
      .run();
    expect(repo.list('API')).toEqual([created]);
    expect(repo.list('Readded')).toEqual([]);
    expect(repo.list()).toEqual([created]);
  });
});
