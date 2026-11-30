import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deferred } from '@ply/shared/testing';
import { createTestWire } from '@ply/wire/testing';
import {
  insertLegacyRequirement,
  legacyRequirementFixture,
} from '@tooling/seeds/legacy-requirement';
import { openFixture } from '@tooling/utils/db';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createWorkspaceRegistry } from '@core/features/workspaces/api/node/registry';
import { appSettingsContributions } from '@core/manifests/node/settings-contributions';
import { projects, tasks } from '@core/services/app-db/node/schema';
import { createAppSettingsService } from '@core/services/settings/node';
import { orchestrationContract } from '../api/contract';
import { createDefaultTemplate } from '../api/plugins/builtins';
import { PluginError, type Json, type ResumeEvent } from '../api/plugins/protocol';
import { authoringRequestSchema, REQUIREMENT_ANALYSIS_DRAFT_KIND } from '../api/plugins/schemas';
import {
  DEFAULT_WORKBENCH_TEMPLATE_ID,
  isV2RequirementWorkbenchTemplate,
  type WorkbenchAction,
  type WorkbenchCreate,
} from '../api/workbench-contract';
import { requirementAnalysisSectionTitles } from '../plugins/builtin/requirements/manifest';
import type { HostRequest } from './engine/engine';
import { createWorkbenchHost } from './host/workbench-host';
import { createWorkflowPluginPolicy } from './plugin-policy';
import { updateRequirement } from './requirement-store';
import { createOrchestrationWireController } from './wire-controller';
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
  it(
    '默认需求模板经 Wire 生成 Agent 预览，确认前不写入需求或 Git refs',
    { timeout: 15_000 },
    async () => {
      const analyzed = {
        title: '取消订单去重',
        goal: '重复提交不会重复退款。',
        category: 'bug',
        branchSlug: 'order-cancel-idempotency',
      };
      type Analyze = NonNullable<Parameters<typeof createOrchestrationWireController>[2]>;
      const analyze = vi.fn<Analyze>(async () => JSON.stringify(analyzed));
      const controller = createOrchestrationWireController(
        fixture.db,
        async (id) => ({
          id,
          type: 'local',
          path: join(root, id),
          repositoryWorkspaceId: 'repo-' + id,
        }),
        analyze
      );
      const wire = createTestWire(orchestrationContract, controller);
      const git = (id: string, ...args: string[]) =>
        execFileSync('git', ['-C', join(root, id), ...args], { encoding: 'utf8' }).trim();
      try {
        const { client } = wire;
        const template = (await client.workbenchTemplates({})).find(
          ({ id }) => id === DEFAULT_WORKBENCH_TEMPLATE_ID
        );
        if (!template) throw new Error('缺少默认需求模板');
        expect(isV2RequirementWorkbenchTemplate(template.definition)).toBe(true);

        const content = '  重复取消订单会重复退款。\n\n   必须保留原始描述。\n';
        const projects = ['api', 'web'].map((projectId) => ({
          projectId,
          sourceBranch: { type: 'local' as const, branch: 'main' },
          expectedBaselineCommit: git(projectId, 'rev-parse', 'HEAD'),
        }));
        const initialRefs = projects.map(({ projectId }) => git(projectId, 'show-ref'));
        const input = { mode: 'requirement-v2' as const, content, projects };
        const cancel = new AbortController();
        const started = deferred<void>();
        const stopped = deferred<void>();
        analyze.mockImplementationOnce(async ({ signal }) => {
          started.resolve();
          await new Promise<void>((resolve) => {
            signal.addEventListener('abort', () => resolve(), { once: true });
          });
          stopped.resolve();
          signal.throwIfAborted();
          return JSON.stringify(analyzed);
        });
        const cancelled = client.workbenchPrepare(input, { signal: cancel.signal });
        const cancelledResult = expect(cancelled).rejects.toThrow();
        await started.promise;
        cancel.abort();
        await Promise.all([cancelledResult, stopped.promise]);
        expect(await client.workbenchList({})).toEqual([]);

        const preview = await client.workbenchPrepare(input);
        expect(analyze).toHaveBeenCalledTimes(2);
        expect(preview).toMatchObject({ title: analyzed.title, goal: analyzed.goal, content });
        expect(preview.projects).toEqual(
          projects.map(({ projectId, expectedBaselineCommit }) => ({
            projectId,
            expectedBaselineCommit,
            integrationBranch: expect.stringMatching(/^\d{6}-fix-order-cancel-idempotency$/),
          }))
        );
        expect(await client.workbenchList({})).toEqual([]);
        expect(projects.map(({ projectId }) => git(projectId, 'show-ref'))).toEqual(initialRefs);

        const createInput: WorkbenchCreate = {
          id: crypto.randomUUID(),
          title: preview.title,
          goal: preview.goal,
          content: preview.content,
          template: { id: template.id, version: template.version },
          strategy: 'branch',
          projects: projects.map(({ sourceBranch }, index) => ({
            ...preview.projects[index],
            sourceBranch,
          })),
        };
        const created = await client.workbenchCreate(createInput);
        expect(await client.workbenchCreate(createInput)).toEqual(created);
        for (const { projectId } of projects) {
          expect(await client.workbenchList({ projectId })).toEqual([created]);
        }
        const detail = await client.workbenchGet({ id: created.id });
        expect(detail.state?.artifacts[0].value).toMatchObject({
          title: analyzed.title,
          goal: analyzed.goal,
          content,
        });
        expect(detail.state?.attempts).toEqual([]);
      } finally {
        await wire.dispose();
      }
    }
  );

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
  it('从已发布模板创建时锁定插件文本，重启和更新未开始的需求不会覆盖快照', async () => {
    const settingsOptions = { db: fixture.db, contributions: appSettingsContributions };
    const open = () => {
      const settings = createAppSettingsService(settingsOptions);
      const policy = createWorkflowPluginPolicy(settings);
      const { procedures } = createWorkbenchService(
        fixture.db,
        async (id) => ({
          id,
          type: 'local',
          path: join(root, id),
          repositoryWorkspaceId: 'repo-' + id,
        }),
        undefined,
        undefined,
        undefined,
        undefined,
        policy.isEnabled,
        policy.readTextOverrides
      );
      return { settings, procedures };
    };
    // Publish before changing settings; the template stays usable without a version bump.
    const initial = request();
    const first = open();
    const initialGate = '说明重复取消的预期结果。';
    const updatedGate = '说明退款失败的恢复路径。';
    await first.settings.update('plugins', {
      disabledPluginIds: [],
      textOverrides: {
        'ply.requirements': {
          documentInstructions: '首版\n  检查清单',
          researchMcpTools: 'knowledge:search',
          qualityGate: initialGate,
        },
      },
    });
    const created = await first.procedures.workbenchCreate(initial);
    const requirementsConfig = (
      detail: Awaited<ReturnType<typeof first.procedures.workbenchGet>>
    ) => detail.state?.template.nodes.find((node) => node.id === 'requirements')?.config;
    expect(requirementsConfig(await first.procedures.workbenchGet({ id: initial.id }))).toEqual({
      documentInstructions: '首版\n  检查清单',
      researchMcpTools: 'knowledge:search',
      qualityGate: initialGate,
    });
    const restarted = open();
    await expect(restarted.settings.get('plugins')).resolves.toMatchObject({
      textOverrides: {
        'ply.requirements': {
          documentInstructions: '首版\n  检查清单',
          researchMcpTools: 'knowledge:search',
        },
      },
    });
    await restarted.settings.update('plugins', {
      disabledPluginIds: [],
      textOverrides: {
        'ply.requirements': { documentInstructions: '新版', qualityGate: updatedGate },
      },
    });
    const edited = await restarted.procedures.workbenchUpdate({
      id: created.id,
      revision: created.revision,
      title: created.title,
      goal: '更新需求目标',
    });
    expect(requirementsConfig(edited)).toEqual({
      documentInstructions: '首版\n  检查清单',
      researchMcpTools: 'knowledge:search',
      qualityGate: initialGate,
    });
    const second = {
      ...request(),
      projects: initial.projects.map((project) => ({
        ...project,
        integrationBranch: 'req/second',
      })),
    };
    await restarted.procedures.workbenchCreate(second);
    expect(requirementsConfig(await restarted.procedures.workbenchGet({ id: second.id }))).toEqual({
      documentInstructions: '新版',
      researchMcpTools: '',
      qualityGate: updatedGate,
    });
  });
  it('旧记录不会在读回或重放时补启动，也不启动锁定的 v1 模板', async () => {
    const input = request();
    const storageOnly = get();
    await storageOnly.workbenchCreate(input);
    const old = storageOnly.workbenchPublishTemplate({
      id: 'legacy-requirements-test',
      title: '旧版需求模板',
      expectedVersion: 0,
      definition: z
        .json()
        .parse(createDefaultTemplate('independent', { legacyRequirements: true })),
    });
    const jobStart = vi.fn(async () => ({ id: 'unexpected-job' }));
    const service = createWorkbenchService(
      fixture.db,
      async (id) => ({
        id,
        type: 'local',
        path: join(root, id),
        repositoryWorkspaceId: 'repo-' + id,
      }),
      {
        services: new Map([['authoring.draft', 1]]),
        start: jobStart,
        recover: async () => null,
        readJob: async () => null,
        cancel: async () => {},
      }
    );
    const api = service.procedures;
    try {
      expect((await api.workbenchGet({ id: input.id })).state?.attempts).toEqual([]);
      expect((await api.workbenchCreate(input)).status).toBe('not-started');
      const legacy = await api.workbenchCreate({
        ...input,
        id: crypto.randomUUID(),
        template: { id: old.id, version: old.version },
        projects: input.projects.map((project) => ({
          ...project,
          integrationBranch: 'req/old-template',
        })),
      });
      expect((await api.workbenchGet({ id: legacy.id })).state?.attempts).toEqual([]);
      expect(jobStart).not.toHaveBeenCalled();
    } finally {
      service.dispose();
    }
  });
  it.each(['v2 自动派发', 'v3 在预览确认发送'] as const)(
    '%s：只在匹配的创建重试时补派发，权限失败保留为节点错误',
    async (mode) => {
      const input = request();
      if (mode === 'v3 在预览确认发送') {
        input.startRequirementAnalysis = true;
      } else {
        const v2 = get().workbenchPublishTemplate({
          id: 'interrupted-v2',
          title: '已发布的 v2 需求流程',
          expectedVersion: 0,
          definition: z
            .json()
            .parse(createDefaultTemplate('independent', { requirementAnalysisVersion: '2.0.0' })),
        });
        input.template = { id: v2.id, version: v2.version };
      }
      const loadProject = async (id: string) => ({
        id,
        type: 'local' as const,
        path: join(root, id),
        repositoryWorkspaceId: 'repo-' + id,
      });
      const authorDraft = vi.fn(async () => {
        throw new PluginError('SCOPE_DENIED', 'Codex 凭据不可用，请先完成认证。');
      });
      const host = createWorkbenchHost({
        directory: join(root, 'jobs'),
        resolveRepository: () => null,
        authorDraft,
        task: {
          allocate: async () => {
            throw new Error('需求分析不应分配工作树');
          },
          dispatch: async () => {
            throw new Error('需求分析不应派发开发任务');
          },
          cancel: async () => {},
        },
      });
      const interrupted = createWorkbenchService(fixture.db, loadProject, host, async () => {
        throw new Error('模拟创建已保存、首次执行尚未启动');
      });
      try {
        await expect(interrupted.procedures.workbenchCreate(input)).rejects.toThrow(
          '首次执行尚未启动'
        );
        const saved = await interrupted.procedures.workbenchGet({ id: input.id });
        expect(saved.state?.initialAnalysisRequested).toBe(true);
        expect(saved.state?.attempts).toEqual([]);
        expect(authorDraft).not.toHaveBeenCalled();
      } finally {
        interrupted.dispose();
      }
      const restarted = createWorkbenchService(fixture.db, loadProject, host);
      const api = restarted.procedures;
      const wire = createTestWire(
        orchestrationContract,
        createOrchestrationWireController(fixture.db, loadProject, undefined, restarted)
      );
      try {
        expect((await api.workbenchGet({ id: input.id })).state?.attempts).toEqual([]);
        expect(restarted.recoverableIds()).not.toContain(input.id);
        await expect(api.workbenchCreate({ ...input, goal: '不同提交' })).rejects.toThrow(
          '已被其他提交使用'
        );
        if (input.startRequirementAnalysis) {
          await expect(
            api.workbenchCreate({ ...input, startRequirementAnalysis: undefined })
          ).rejects.toThrow('已被其他提交使用');
        }
        expect(authorDraft).not.toHaveBeenCalled();
        const [first, replay] = await Promise.all([
          wire.client.workbenchCreate(input),
          wire.client.workbenchCreate(input),
        ]);
        expect(first.status).toBe('in-progress');
        expect(replay.id).toBe(first.id);
        await expect
          .poll(
            async () => {
              await restarted.recover(input.id);
              return (await api.workbenchGet({ id: input.id })).state?.attempts[0]?.status;
            },
            { timeout: 15_000 }
          )
          .toBe('failed');
        await api.workbenchCreate(input);
        const failed = await api.workbenchGet({ id: input.id });
        expect(failed.state?.attempts).toHaveLength(1);
        expect(failed.state?.attempts[0]).toMatchObject({
          failure: { code: 'SCOPE_DENIED', message: 'Codex 凭据不可用，请先完成认证。' },
        });
        expect(failed.state?.attempts[0]?.waiting).toBeUndefined();
        expect(
          failed.state?.artifacts.some(({ ref }) => ref.kind === REQUIREMENT_ANALYSIS_DRAFT_KIND)
        ).toBe(false);
        expect(authorDraft).toHaveBeenCalledOnce();
      } finally {
        await wire.dispose();
        restarted.dispose();
        await host.dispose();
      }
    },
    30_000
  );
  it('锁定的 v2 流程只派发一次首稿作业，完成澄清、验收并从固定上版再次改稿', async () => {
    const rounds: Array<ReturnType<typeof authoringRequestSchema.parse>> = [];
    const jobs = new Map<string, ResumeEvent>();
    const draft = {
      title: '订单取消',
      goals: ['取消未支付订单'],
      successCriteria: ['取消后状态不可逆'],
      outOfScope: ['不退已付费用'],
      questions: [],
      markdown: [
        '# 订单取消',
        ...requirementAnalysisSectionTitles.map(
          (title, i) => `## ${i + 1}. ${title}\n\n确认本次改动只涉及未支付订单。`
        ),
      ].join('\n\n'),
    };
    const service = createWorkbenchService(
      fixture.db,
      async (id) => ({
        id,
        type: 'local',
        path: join(root, id),
        repositoryWorkspaceId: 'repo-' + id,
      }),
      {
        services: new Map([['authoring.draft', 1]]),
        async start({ context, key, request }: HostRequest) {
          const id = context.attemptId + ':' + key;
          const payload = authoringRequestSchema.parse(request);
          let answer: Json = { kind: 'runner-error', message: '本测试只实现需求草稿作业' };
          if (payload.kind === 'requirement.doc') {
            rounds.push(payload);
            const updated = {
              ...draft,
              ...(rounds.length === 1 && { questions: ['已有支付记录如何处理？'] }),
              ...(rounds.length === 3 && {
                markdown: draft.markdown.replace('# 订单取消', '# 订单取消（仅 30 分钟内）'),
              }),
            };
            answer = { kind: 'draft', value: updated };
          }
          jobs.set(id, { kind: 'job', id, eventId: id + ':completed', value: answer });
          return { id };
        },
        recover: async ({ context, key }) => {
          const id = context.attemptId + ':' + key;
          return jobs.has(id) ? { id } : null;
        },
        readJob: async (_context, id) => jobs.get(id) ?? null,
        cancel: async () => {},
      }
    );
    try {
      const v2 = service.procedures.workbenchPublishTemplate({
        id: 'locked-v2-test',
        title: '已发布的 v2 需求流程',
        expectedVersion: 0,
        definition: z
          .json()
          .parse(createDefaultTemplate('independent', { requirementAnalysisVersion: '2.0.0' })),
      });
      const input = { ...request(), template: { id: v2.id, version: v2.version } };
      const [created, replay] = await Promise.all([
        service.procedures.workbenchCreate(input),
        service.procedures.workbenchCreate(input),
      ]);
      const { id } = created;
      expect(created.status).toBe('in-progress');
      expect(replay).toEqual(created);
      const act = (action: WorkbenchAction) => service.procedures.workbenchAct({ id, action });
      const nodeId = 'requirements';
      const detail = () => service.procedures.workbenchGet({ id });
      async function reply(value: Json) {
        const state = (await detail()).state;
        const attempt = state?.attempts.find((item) => item.id === state.active[nodeId]);
        if (attempt?.waiting?.request.kind !== 'form') throw new Error('需求分析未等待表单');
        return act({
          kind: 'resume',
          nodeId,
          attemptId: attempt.id,
          requestId: attempt.waiting.request.id,
          eventId: crypto.randomUUID(),
          value,
        });
      }
      expect(rounds).toHaveLength(1);
      expect((await detail()).state?.attempts).toHaveLength(1);
      expect((await detail()).state?.artifacts).toContainEqual(
        expect.objectContaining({
          ref: expect.objectContaining({ kind: REQUIREMENT_ANALYSIS_DRAFT_KIND }),
          value: expect.objectContaining({ questions: ['已有支付记录如何处理？'] }),
        })
      );
      await reply({ kind: 'clarify', answers: ['不在范围'] });
      expect(rounds[1]?.requirementAnalysis).toMatchObject({
        answers: [{ question: '已有支付记录如何处理？', answer: '不在范围' }],
      });
      const submitted = await reply({ kind: 'submit' });
      const deliveryId = submitted.state?.selected[nodeId];
      if (!deliveryId) throw new Error('缺少正式需求制品');
      expect(submitted.availableActions['technical-design'].start).toBe(false);
      await act({
        kind: 'decide',
        decision: 'accept',
        items: [{ nodeId, deliveryId }],
        note: '验收首版',
      });
      await act({ kind: 'revise', nodeId, reason: '增加 30 分钟的时间限制' });
      await act({ kind: 'start', nodeId });
      expect(rounds[2]?.requirementAnalysis).toMatchObject({
        previous: draft,
        feedback: '增加 30 分钟的时间限制',
      });
      expect((await detail()).state?.decisions).toContainEqual(
        expect.objectContaining({ kind: 'accepted', deliveryId })
      );
    } finally {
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
    const legacy = legacyRequirementFixture({
      id: crypto.randomUUID(),
      projectId: 'api',
      title: '旧工作流',
      requirement: '保留已有交付',
      templateId: 'idea',
      sourceBranch: { type: 'local', branch: 'main' },
    });
    insertLegacyRequirement(fixture.db, legacy);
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

  it('仅提供旧项目需求的历史读取，失效任务不再提供跳转', async () => {
    const { db } = fixture;
    const projectId = 'api';
    const legacy = legacyRequirementFixture({
      id: 'legacy-history',
      projectId,
      title: '旧项目需求',
      requirement: '保留工作记录',
      templateId: 'idea',
      sourceBranch: { type: 'local', branch: 'main' },
    });
    db.insert(tasks)
      .values([
        { id: 'valid-task', name: '分析', projectId, status: 'done' },
        { id: 'wrong-project', name: '其他项目任务', projectId: 'web', status: 'done' },
        {
          id: 'deleted-task',
          name: '已删除任务',
          projectId,
          status: 'done',
          deletedAt: new Date().toISOString(),
        },
      ])
      .run();
    legacy.nodes[0].taskId = 'valid-task';
    legacy.nodes[0].output = '历史分析结果';
    legacy.nodes[1].taskId = 'wrong-project';
    legacy.nodes.push({ ...legacy.nodes[1], id: 'review', taskId: 'deleted-task' });
    insertLegacyRequirement(db, legacy);

    const loadProject = vi.fn(async () => null);
    const controller = createOrchestrationWireController(db, loadProject);
    const query = { projectId, graphId: legacy.id };
    await expect(controller.call('loadLegacyRequirement', query)).resolves.toMatchObject({
      id: legacy.id,
      nodes: [
        { taskId: 'valid-task', output: '历史分析结果' },
        { taskId: null, conversationId: null },
        { taskId: null, conversationId: null },
      ],
    });
    await expect(
      controller.call('loadLegacyRequirement', { ...query, projectId: 'web' })
    ).resolves.toBeNull();
    expect(loadProject).not.toHaveBeenCalled();
    for (const method of ['load', 'saveSettings', 'submitRequirement', 'retryIntake', 'start']) {
      expect(orchestrationContract).not.toHaveProperty(method);
    }
  });
});
