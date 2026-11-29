import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openFixture } from '@tooling/utils/db';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createWorkspaceRegistry } from '@core/features/workspaces/api/node/registry';
import { appSettingsContributions } from '@core/manifests/node/settings-contributions';
import { projects } from '@core/services/app-db/node/schema';
import { createAppSettingsService } from '@core/services/settings/node';
import { createDefaultState, createProjectRequirement } from '../api/model';
import type { WorkbenchCreate } from '../api/workbench-contract';
import { createWorkflowPluginPolicy } from './plugin-policy';
import { insertRequirement, updateRequirement } from './requirement-store';
import { createWorkbenchService } from './workbench-service';

describe('多项目工作台：宿主操作与真实 SQLite/Git', () => {
  let root: string;
  let fixture: Awaited<ReturnType<typeof openFixture>>;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'ply-workbench-wire-'));
    fixture = await openFixture('empty');
    for (const id of ['api', 'web']) {
      const path = join(root, id);
      await mkdir(path);
      const git = (...args: string[]) =>
        execFileSync('git', ['-C', path, ...args], { stdio: 'pipe' });
      git('init', '-q', '-b', 'main');
      git(
        '-c',
        'user.name=Test',
        '-c',
        'user.email=ply@example.invalid',
        '-c',
        'commit.gpgsign=false',
        'commit',
        '-qm',
        'baseline',
        '--allow-empty'
      );
      createWorkspaceRegistry(fixture.db).adopt({
        id: 'repo-' + id,
        kind: 'repository',
        type: 'local',
        location: 'local',
        path,
        observedStatus: 'present',
      });
      fixture.db
        .insert(projects)
        .values({ id, name: id, repositoryWorkspaceId: 'repo-' + id })
        .run();
    }
  });
  afterEach(async () => {
    fixture.close();
    await rm(root, { recursive: true, force: true });
  });
  const get = () =>
    createWorkbenchService(fixture.db, async (id) => ({
      id,
      type: 'local',
      path: join(root, id),
      repositoryWorkspaceId: 'repo-' + id,
    })).procedures;
  function request(): WorkbenchCreate {
    const [template] = get().workbenchTemplates();
    return {
      id: crypto.randomUUID(),
      title: '取消订单',
      goal: '允许重复点击',
      strategy: 'branch',
      template: { id: template.id, version: template.version },
      projects: ['api', 'web'].map((projectId) => ({
        projectId,
        sourceBranch: { type: 'local', branch: 'main' },
        integrationBranch: 'req/cancel',
      })),
    };
  }
  it('从两个项目读取同一个需求，修订前置目标并在重启后读回，不跟随全局模板更新', async () => {
    const api = get(),
      input = { ...request(), content: 'https://example.org/order-cancellation' };
    const created = await api.workbenchCreate(input);
    expect(await api.workbenchCreate(input)).toEqual(created);
    await expect(api.workbenchCreate({ ...input, content: '另一条需求' })).rejects.toThrow(
      '已被其他提交使用'
    );
    expect(api.workbenchList({ projectId: 'api' })).toEqual(
      api.workbenchList({ projectId: 'web' })
    );
    const [template] = api.workbenchTemplates();
    const changed = api.workbenchPublishTemplate({
      ...template,
      title: '工作流第二版',
      expectedVersion: 1,
    });
    expect(changed.version).toBe(2);
    expect(() => api.workbenchPublishTemplate({ ...template, expectedVersion: 1 })).toThrow(
      '已更新'
    );
    const edit = {
      id: input.id,
      revision: created.revision,
      title: input.title,
      goal: '连续点击不会重复退款',
    };
    const updated = await api.workbenchUpdate(edit);
    expect(() => api.workbenchUpdate(edit)).toThrow('已更新');
    expect(updated.state?.artifacts[0].value).toMatchObject({
      goal: edit.goal,
      content: input.content,
    });
    const reopened = await get().workbenchGet({ id: input.id });
    expect(reopened.template?.version).toBe(1);
    expect(reopened.goal).toBe(edit.goal);
    expect(reopened.availableActions).toHaveProperty(reopened.state!.template.nodes[0].id);
  });
  it('禁用后仍可建档和读取锁定模板，重启后引擎与操作按钮使用同一份设置', async () => {
    const settingsOptions = { db: fixture.db, contributions: appSettingsContributions };
    await createAppSettingsService(settingsOptions).update('plugins', {
      disabledPluginIds: ['ply.requirements'],
    });
    const settings = createAppSettingsService(settingsOptions);
    const policy = createWorkflowPluginPolicy(settings);
    const service = createWorkbenchService(
      fixture.db,
      async (id) => ({
        id,
        type: 'local',
        path: join(root, id),
        repositoryWorkspaceId: 'repo-' + id,
      }),
      {
        services: new Map(),
        start: async () => {
          throw new Error('没有授予作业能力');
        },
        recover: async () => null,
        readJob: async () => null,
        cancel: async () => {},
      },
      undefined,
      undefined,
      undefined,
      policy.isEnabled
    );
    const api = service.procedures;
    const woken: string[] = [];
    const stop = policy.subscribe((prev, next) =>
      service.pluginsChanged(prev, next, (id) => woken.push(id))
    );
    try {
      const { id } = await api.workbenchCreate(request());
      const before = await api.workbenchGet({ id });
      expect(before.nextAction).toContain('启用「需求分析」');
      expect(before.availableActions.requirements).toMatchObject({
        start: false,
        pluginEnabled: false,
      });
      const action = { id, action: { kind: 'start', nodeId: 'requirements' } } as const;
      await expect(api.workbenchAct(action)).rejects.toMatchObject({ code: 'PLUGIN_DISABLED' });
      expect((await api.workbenchGet({ id })).state).toEqual(before.state);
      await settings.reset('plugins');
      expect((await api.workbenchGet({ id })).availableActions.requirements.start).toBe(true);
      const started = await api.workbenchAct(action);
      expect(started.state?.attempts[0].status).toBe('waiting');
      await settings.update('plugins', { disabledPluginIds: ['ply.requirements'] });
      const disabled = await api.workbenchGet({ id });
      expect(disabled.availableActions.requirements).toMatchObject({ resume: false, cancel: true });
      expect(disabled.state).toEqual(started.state);
      expect(woken).toEqual([]);
      await settings.resetField('plugins', 'disabledPluginIds');
      expect((await api.workbenchGet({ id })).availableActions.requirements.resume).toBe(true);
      expect(woken).toEqual([id]);
    } finally {
      stop();
      service.dispose();
    }
  });
  it('拒绝两个需求占同一集成分支，拒绝绕过计划的模板', async () => {
    const api = get();
    await api.workbenchCreate(request());
    await expect(api.workbenchCreate(request())).rejects.toThrow();
    const old = api.workbenchTemplates()[0];
    expect(() =>
      api.workbenchPublishTemplate({ ...old, definition: { nodes: [] }, expectedVersion: 1 })
    ).toThrow();
    expect(api.workbenchTemplates()[0].version).toBe(1);
  });

  it('按已持久化的节点状态归类兼容需求，不把尚未完成的历史记录归档', async () => {
    const legacy = createProjectRequirement(createDefaultState(), {
      id: crypto.randomUUID(),
      projectId: 'api',
      title: '旧工作流',
      requirement: '保留已有交付',
      templateId: 'idea',
      sourceBranch: { type: 'local', branch: 'main' },
    });
    insertRequirement(fixture.db, legacy);
    expect(get().workbenchList({})[0]).toMatchObject({ mode: 'legacy', status: 'not-started' });
    legacy.nodes[0].status = 'completed';
    updateRequirement(fixture.db, legacy);
    expect(get().workbenchList({})[0].status).toBe('in-progress');
    for (const node of legacy.nodes) node.status = 'completed';
    updateRequirement(fixture.db, legacy);
    expect(get().workbenchList({})[0]).toMatchObject({
      status: 'archived',
      nextAction: '查看历史交付',
    });
  });
});
