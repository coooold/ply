import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { err, ok } from '@ply/shared';
import { type SQL } from 'drizzle-orm';
import { SQLiteSyncDialect } from 'drizzle-orm/sqlite-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { conversationRegistryTable } from '@core/features/conversations/api/node/registry';
import type { TaskService } from '@core/features/tasks/api/node/task-service';
import type { AppDb } from '@core/services/app-db/node/db';
import { tasks } from '@core/services/app-db/node/schema';
import type { SubmitRequirement } from '../api/contract';
import {
  createDefaultState,
  createProjectRequirement,
  projectRequirementsStateSchema,
  type ProjectRequirement,
} from '../api/model';
import { ensureRequirementNodeTask } from './requirement-node-task';
import {
  deleteRequirement,
  getRequirement,
  insertRequirement,
  listRequirements,
  updateRequirement,
} from './requirement-store';
import { updatePlan } from './storage';
import { createOrchestrationWireController } from './wire-controller';

vi.mock('./requirement-node-task', () => ({ ensureRequirementNodeTask: vi.fn() }));
vi.mock('./requirement-store', () => ({
  deleteRequirement: vi.fn(),
  getRequirement: vi.fn(),
  insertRequirement: vi.fn(),
  listRequirements: vi.fn(),
  updateRequirement: vi.fn(),
}));

type TaskRef = { id: string; projectId: string; workspaceId: string };

const projectId = 'project';
const graphId = 'requirement';
const run = { projectId, graphId, nodeId: 'analysis' };
const source = { type: 'local', branch: 'main' } as const;
const remoteSource = {
  type: 'remote',
  branch: 'main',
  remote: { name: 'origin', url: 'https://example.invalid/actual' },
} as const;

function fakeDb(taskRows: Map<string, TaskRef>, conversationRows: Map<string, string>) {
  const dialect = new SQLiteSyncDialect();
  return {
    select: (columns: Record<string, unknown>) => ({
      from: (table: unknown) => ({
        where: (condition: SQL) => {
          const params = dialect.sqlToQuery(condition).params;
          const all = () => {
            if (table === conversationRegistryTable) {
              const taskId = conversationRows.get(String(params[0]));
              return taskId ? [{ taskId }] : [];
            }
            if (table !== tasks) return [];
            const values = [...taskRows.values()];
            if ('workspaceId' in columns)
              return values.filter((row) => row.projectId === params[0] && row.id === params[1]);
            if ('projectId' in columns) return values.filter((row) => params.includes(row.id));
            return values.filter((row) => row.workspaceId === params[0] && params.includes(row.id));
          };
          return { all, get: () => all()[0] };
        },
      }),
    }),
  } as unknown as AppDb;
}

describe('独立项目需求的编排控制器', () => {
  let root: string;
  let db: AppDb;
  let requirements: Map<string, ProjectRequirement>;
  let tasksById: Map<string, TaskRef>;
  let conversations: Map<string, string>;
  const loadProject = vi.fn(async (id: string) =>
    id === projectId
      ? { id, path: root, type: 'local' as const, repositoryWorkspaceId: 'repo' }
      : null
  );
  const createChat = vi.fn(
    async (input: Parameters<Parameters<typeof createOrchestrationWireController>[2]>[0]) => {
      if (input.id) conversations.set(input.id, input.taskId);
    }
  );
  const createTask = vi.fn<TaskService['createTask']>();
  const provisionWorkspace = vi.fn<TaskService['provisionWorkspace']>();
  const analyze = vi.fn(async () =>
    JSON.stringify({ title: '分析后的需求', branchSlug: 'independent' })
  );
  const listRepositoryBranches = vi.fn(async () => [source, remoteSource]);
  const controller = () =>
    createOrchestrationWireController(db, loadProject, createChat, {
      directory: join(root, 'intakes'),
      analyze,
      createTask,
      provisionWorkspace,
      listRepositoryBranches,
    });
  const current = () => requirements.get(graphId);

  beforeEach(async () => {
    vi.clearAllMocks();
    root = await mkdtemp(join(tmpdir(), 'ply-requirement-wire-'));
    requirements = new Map();
    tasksById = new Map();
    conversations = new Map();
    db = fakeDb(tasksById, conversations);
    requirements.set(
      graphId,
      createProjectRequirement(createDefaultState(), {
        id: graphId,
        projectId,
        sourceBranch: source,
        title: '独立需求',
        requirement: '验证独立需求',
        templateId: 'idea',
      })
    );
    vi.mocked(listRequirements).mockImplementation((_, project) =>
      Array.from(requirements.values())
        .filter((requirement) => !project || requirement.projectId === project)
        .map((requirement) => structuredClone(requirement))
    );
    vi.mocked(getRequirement).mockImplementation((_, project, id) => {
      const requirement = requirements.get(id);
      return requirement?.projectId === project ? structuredClone(requirement) : undefined;
    });
    vi.mocked(insertRequirement).mockImplementation((_, requirement) => {
      requirements.set(requirement.id, structuredClone(requirement));
    });
    vi.mocked(updateRequirement).mockImplementation((_, requirement) => {
      requirements.set(requirement.id, structuredClone(requirement));
    });
    vi.mocked(deleteRequirement).mockImplementation((_, project, id) =>
      requirements.get(id)?.projectId === project ? requirements.delete(id) : false
    );
    vi.mocked(ensureRequirementNodeTask).mockImplementation(async (_, requirement, node) => {
      const id = `task-${requirement.id}-${node.id}`;
      tasksById.set(id, { id, projectId, workspaceId: `tree-${requirement.id}` });
      return id;
    });
    provisionWorkspace.mockResolvedValue(ok({ path: root, workspaceId: 'tree-requirement' }));
  });
  afterEach(async () => rm(root, { recursive: true, force: true }));

  it('lists requirements without opening projects or contacting Git', async () => {
    expect(await controller().call('listRequirements', {})).toEqual([current()]);
    expect(loadProject).not.toHaveBeenCalled();
    expect(listRepositoryBranches).not.toHaveBeenCalled();
    expect(ensureRequirementNodeTask).not.toHaveBeenCalled();
  });

  it('loads a deleted project’s requirement history with read-only default settings', async () => {
    loadProject.mockResolvedValueOnce(null);
    const state = projectRequirementsStateSchema.parse(
      await controller().call('load', { projectId })
    );
    expect(state.plans).toEqual([current()]);
    expect(state.templates).toEqual(createDefaultState().templates);
    expect(listRepositoryBranches).not.toHaveBeenCalled();
  });

  it('validates the exact source branch, then stores the requirement without a task or Git mutation', async () => {
    const c = controller();
    const request: SubmitRequirement = {
      projectId,
      intakeId: randomUUID(),
      templateId: 'bug',
      requirement: '修复搜索',
      sourceBranch: {
        ...remoteSource,
        remote: { name: 'missing', url: 'https://example.invalid/other' },
      },
    };
    await expect(c.call('submitRequirement', request)).rejects.toThrow('找不到选定的原始分支');
    expect(analyze).not.toHaveBeenCalled();
    const valid = {
      ...request,
      sourceBranch: {
        ...remoteSource,
        remote: { ...remoteSource.remote, url: 'https://example.invalid/untrusted' },
      },
    };
    await Promise.all([c.call('submitRequirement', valid), c.call('submitRequirement', valid)]);
    await vi.waitFor(async () => {
      const state = projectRequirementsStateSchema.parse(await c.call('load', { projectId }));
      const saved = state.plans.find((requirement) => requirement.id === request.intakeId);
      expect(saved).toMatchObject({
        projectId,
        sourceBranch: { ...remoteSource, remote: { ...remoteSource.remote, url: '' } },
        title: '分析后的需求',
        suggestedBranch: expect.stringMatching(/^\d{6}-fix-independent$/),
      });
      expect(saved?.nodes.every(({ taskId }) => taskId === null)).toBe(true);
      expect(state.intakes).toMatchObject([{ id: request.intakeId, status: 'completed' }]);
    });
    expect(analyze).toHaveBeenCalledTimes(1);
    expect(createTask).not.toHaveBeenCalled();
    expect(ensureRequirementNodeTask).not.toHaveBeenCalled();
    expect(provisionWorkspace).not.toHaveBeenCalled();
  });

  it('opens one lazy child task per node and reuses the same conversation on repeat clicks', async () => {
    const c = controller();
    const [first, retry] = await Promise.all([
      c.call('openConversation', run),
      c.call('openConversation', run),
    ]);
    expect(retry).toEqual(first);
    const other = await c.call('openConversation', { ...run, nodeId: 'design' });
    expect(other).not.toEqual(first);
    expect(first).toMatchObject({
      taskId: 'task-requirement-analysis',
      conversationId: expect.any(String),
    });
    expect(other).toMatchObject({
      taskId: 'task-requirement-design',
      conversationId: expect.any(String),
    });
    expect(createChat).toHaveBeenCalledTimes(2);
    expect(ensureRequirementNodeTask).toHaveBeenCalledTimes(2);
    expect(current()?.nodes[0].status).toBe('pending');
    const started = projectRequirementsStateSchema.parse(await c.call('start', run));
    expect(started.plans[0].nodes[0].attemptId).toBe(current()?.nodes[0].conversationId);
  });

  it('persists the child identity before provisioning; failure and retry do not claim a false run', async () => {
    const c = controller();
    provisionWorkspace.mockResolvedValueOnce(err({ type: 'missing-workspace' }));
    await expect(c.call('start', run)).rejects.toThrow('无法准备需求节点的工作树');
    expect(current()?.nodes[0]).toMatchObject({
      taskId: 'task-requirement-analysis',
      status: 'pending',
      attemptId: null,
      conversationId: null,
    });
    await c.call('start', run);
    expect(ensureRequirementNodeTask).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ taskId: 'task-requirement-analysis' })
    );
    expect(tasksById.size).toBe(1);
  });

  it('honors graph prerequisites and rejects stale attempts or conversations owned by other tasks', async () => {
    const c = controller();
    await expect(c.call('start', { ...run, nodeId: 'design' })).rejects.toThrow('节点未就绪');
    await c.call('start', run);
    const first = current()?.nodes[0].attemptId!;
    await expect(c.call('start', run)).rejects.toThrow('节点未就绪');
    await c.call('pause', { ...run, attemptId: first, conversationId: null });
    await c.call('start', run);
    const second = current()?.nodes[0].attemptId!;
    conversations.set(second, 'some-other-task');
    await expect(
      c.call('bindConversation', { ...run, attemptId: second, conversationId: second })
    ).rejects.toThrow('会话不属于当前节点');
    conversations.set(second, 'task-requirement-analysis');
    await c.call('bindConversation', { ...run, attemptId: second, conversationId: second });
    await c.call('finish', { ...run, attemptId: first, conversationId: first, success: true });
    expect(current()?.nodes[0].status).toBe('running');
    await c.call('finish', { ...run, attemptId: second, conversationId: second, success: true });
    expect(current()?.nodes[0].status).toBe('completed');
    await c.call('start', { ...run, nodeId: 'design' });
    expect(current()?.nodes[1]).toMatchObject({
      status: 'running',
      taskId: 'task-requirement-design',
    });
  });

  it('clears only a deleted child link in the view; the requirement survives and can run again', async () => {
    const c = controller();
    await c.call('start', run);
    const oldAttempt = current()?.nodes[0].attemptId;
    tasksById.delete('task-requirement-analysis');
    const loaded = projectRequirementsStateSchema.parse(await c.call('load', { projectId }));
    expect(loaded.plans[0].nodes[0]).toMatchObject({
      taskId: null,
      attemptId: null,
      status: 'failed',
    });
    expect(current()?.nodes[0].attemptId).toBe(oldAttempt);
    await c.call('start', run);
    expect(current()?.nodes[0]).toMatchObject({
      taskId: 'task-requirement-analysis',
      status: 'running',
    });
    expect(current()?.nodes[0].attemptId).not.toBe(oldAttempt);
    await c.call('deleteRequirement', { projectId, graphId });
    expect(await c.call('listRequirements', {})).toEqual([]);
    expect(tasksById.has('task-requirement-analysis')).toBe(true);
  });

  it('allows replacing legacy agents one role at a time without changing untouched roles', async () => {
    const legacy = await updatePlan(root, (settings) => {
      settings.execution = { provider: 'opencode' };
      settings.roles[0].execution = { provider: 'qwen' };
      return settings;
    });
    const c = controller();
    const roles = legacy.roles.map((role, index) =>
      index === 0 ? { ...role, execution: { provider: 'codex' } } : role
    );
    const partial = projectRequirementsStateSchema.parse(
      await c.call('saveSettings', { projectId, roles, templates: legacy.templates })
    );
    expect(partial.roles[0].execution?.provider).toBe('codex');
    expect(partial.execution.provider).toBe('opencode');
    await expect(
      c.call('saveSettings', {
        projectId,
        roles: partial.roles,
        templates: partial.templates,
        execution: { provider: 'qwen' },
      })
    ).rejects.toThrow('已不再受支持');
  });

  it('rejects the whole graph before submitting when a later node uses a removed agent', async () => {
    await updatePlan(root, (settings) => {
      const template = settings.templates.find(({ id }) => id === 'idea')!;
      const last = template.steps.at(-1)!;
      const role = settings.roles.find(({ id }) => id === last.roleId)!;
      role.execution = { provider: 'opencode' };
      return settings;
    });
    await expect(
      controller().call('submitRequirement', {
        projectId,
        intakeId: randomUUID(),
        templateId: 'idea',
        requirement: '图校验',
        sourceBranch: source,
      })
    ).rejects.toThrow('已不再受支持');
    expect(analyze).not.toHaveBeenCalled();
    expect(requirements.size).toBe(1);
  });
});
