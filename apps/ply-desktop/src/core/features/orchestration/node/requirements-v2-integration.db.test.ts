import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openFixture, reopenFixture } from '@tooling/utils/db';
import { describe, expect, it, vi } from 'vitest';
import { createWorkspaceRegistry } from '@core/features/workspaces/api/node/registry';
import { appSettingsContributions } from '@core/manifests/node/settings-contributions';
import { projects } from '@core/services/app-db/node/schema';
import { createAppSettingsService } from '@core/services/settings/node';
import { builtinPluginDescriptors } from '../api/plugins/builtin-catalog';
import type { Json, Ref } from '../api/plugins/protocol';
import { authoringRequestSchema, requirementAnalysisDraftSchema } from '../api/plugins/schemas';
import {
  DEFAULT_WORKBENCH_TEMPLATE_ID,
  type WorkbenchAction,
  type WorkbenchDetail,
} from '../api/workbench-contract';
import { activeWorkflowAttempt, refKey, selectedWorkflowDelivery } from '../api/workflow-state';
import { createWorkbenchDraftRunner } from './host/authoring';
import { createWorkbenchHost } from './host/workbench-host';
import { createWorkflowPluginPolicy } from './plugin-policy';
import type { resolveRequirementSource } from './requirement-source';
import { createWorkbenchService } from './workbench-service';

const nodeId = 'requirements';
const technical = 'technical-design';
const pluginId = 'ply.requirements';
const projectId = 'orders';
const repositoryId = 'orders-repository';
const fullDescription = '# 需求原文\n\n为未支付订单增加幂等取消。';
const harness = '项目自定义 Harness\n  每项业务规则须给出可验证的验收证据。';
const question = '取消成功后是否需要通知仓储？';
const answer = '只通知订单所有者，不通知仓储。';
const draftFeedback = '补充重复点击和网络抖动的验收。';
const signedFeedback = '明确通知失败只重试，不回滚订单取消。';

const sections = [
  '需求背景与目标',
  '需求范围',
  '业务术语',
  '角色与权限',
  '现状与目标',
  '业务流程',
  '功能需求',
  '业务规则',
  '数据需求',
  '非功能需求',
  '影响范围与兼容性',
  '需求澄清与决策',
  '参考资料',
];

function draft(revision: string, questions: string[] = []) {
  return requirementAnalysisDraftSchema.parse({
    title: '取消订单',
    goals: ['为未支付订单增加幂等取消'],
    successCriteria: ['重复点击只产生一次取消'],
    outOfScope: ['已支付订单'],
    questions,
    markdown: ['# ' + revision, ...sections.map((section) => '## ' + section)].join('\n\n'),
  });
}

function required<T>(value: T | undefined | null): T {
  if (value === undefined || value === null) throw new Error('缺少预期的工作台状态');
  return value;
}

function artifact(detail: WorkbenchDetail, ref: Ref) {
  return required(detail.state?.artifacts.find((entry) => refKey(entry.ref) === refKey(ref))).value;
}

describe('需求分析插件：SQLite、应用设置和宿主草稿作业', () => {
  it('在最新版插件设置公开可编辑的 13 节默认 Harness', () => {
    const plugin = required(
      builtinPluginDescriptors.find(({ id, version }) => id === pluginId && version === '2.0.0')
    );
    const field = required(plugin.settings?.find(({ key }) => key === 'documentInstructions'));
    expect(field.label).toContain('Harness');
    for (const [index, section] of sections.entries()) {
      expect(field.defaultValue).toContain(`## ${index + 1}. ${section}`);
    }
  });

  it(
    '锁定自定义 Harness，完成澄清与修订，签收后仍可基于原版发起变更',
    { timeout: 60_000 },
    async () => {
      const root = await mkdtemp(join(tmpdir(), 'ply-requirements-v2-db-'));
      const initialFixture = await openFixture('empty');
      let fixture = initialFixture;
      let host: ReturnType<typeof createWorkbenchHost> | undefined;
      let service: ReturnType<typeof createWorkbenchService> | undefined;
      try {
        const path = join(root, 'repository');
        const git = (...args: string[]) =>
          execFileSync('git', args, { encoding: 'utf8', stdio: 'pipe' }).trim();
        git('init', '-q', '-b', 'main', path);
        git(
          '-C',
          path,
          '-c',
          'user.name=Test',
          '-c',
          'user.email=ply@example.invalid',
          '-c',
          'commit.gpgsign=false',
          'commit',
          '--allow-empty',
          '-qm',
          'baseline'
        );
        const baselineCommit = git('-C', path, 'rev-parse', 'HEAD');
        createWorkspaceRegistry(fixture.db).adopt({
          id: repositoryId,
          kind: 'repository',
          type: 'local',
          location: 'local',
          observedStatus: 'present',
          path,
        });
        fixture.db
          .insert(projects)
          .values({ id: projectId, name: '订单', repositoryWorkspaceId: repositoryId })
          .run();
        const loadProject = async (id: string) =>
          id === projectId
            ? { id, type: 'local' as const, path, repositoryWorkspaceId: repositoryId }
            : undefined;
        const resolveRepository = (_id: string, repo: string) =>
          repo === repositoryId ? { path, projectId, repositoryId, baselineCommit } : null;
        const settingsForFixture = () =>
          createAppSettingsService({ db: fixture.db, contributions: appSettingsContributions });
        const settings = settingsForFixture();
        await settings.update('plugins', {
          disabledPluginIds: [],
          textOverrides: { [pluginId]: { documentInstructions: harness } },
        });

        const first = draft('第一版（待澄清）', [question]);
        const clarified = draft('澄清后版本');
        const reviewed = draft('签收前修改版');
        const revised = draft('签收后修订版');
        const runReadOnly = vi
          .fn(
            async (_prompt: string, _signal: AbortSignal, _research?: { mcpTools: string }) =>
              'unexpected'
          )
          .mockResolvedValueOnce(JSON.stringify(first))
          .mockResolvedValueOnce(JSON.stringify(clarified))
          .mockResolvedValueOnce(JSON.stringify(reviewed))
          .mockResolvedValueOnce(JSON.stringify(revised));
        const readPublicPage = vi.fn<typeof resolveRequirementSource>();
        const authorDraft = createWorkbenchDraftRunner({
          resolveRepository,
          runReadOnly,
          readPublicPage,
        });
        const jobs = vi.fn(authorDraft);
        host = createWorkbenchHost({
          directory: join(root, 'jobs'),
          resolveRepository,
          task: {
            allocate: async () => {
              throw new Error('不应分配开发工作树');
            },
            dispatch: async () => {
              throw new Error('不应派发开发任务');
            },
            cancel: async () => {},
          },
          authorDraft: (request, signal) =>
            authoringRequestSchema.parse(request.request).kind === 'requirement.doc'
              ? jobs(request, signal)
              : Promise.resolve({ kind: 'runner-error', message: '测试不运行技术方案 Agent' }),
        });
        const open = (prefs: ReturnType<typeof settingsForFixture>) => {
          const policy = createWorkflowPluginPolicy(prefs);
          return createWorkbenchService(
            fixture.db,
            loadProject,
            host,
            undefined,
            undefined,
            undefined,
            policy.isEnabled,
            policy.readTextOverrides
          );
        };
        service = open(settings);
        const template = required(
          service.procedures
            .workbenchTemplates()
            .find(({ id }) => id === DEFAULT_WORKBENCH_TEMPLATE_ID)
        );
        const id = crypto.randomUUID();
        const createRequest = {
          id,
          title: '取消订单',
          goal: '为未支付订单增加取消能力',
          content: fullDescription,
          strategy: 'branch' as const,
          template: { id: template.id, version: template.version },
          projects: [
            {
              projectId,
              sourceBranch: { type: 'local' as const, branch: 'main' },
              integrationBranch: 'requirements/order-cancel',
            },
          ],
        };
        await expect(service.procedures.workbenchCreate(createRequest)).resolves.toMatchObject({
          status: 'in-progress',
        });
        await settings.update('plugins', {
          disabledPluginIds: [],
          textOverrides: { [pluginId]: { documentInstructions: '后续新需求才用这段配置' } },
        });
        service.dispose();
        fixture = reopenFixture(fixture);
        service = open(settingsForFixture());

        const activeService = service;
        const { workbenchGet, workbenchAct } = activeService.procedures;
        const get = () => workbenchGet({ id });
        const act = (action: WorkbenchAction) => workbenchAct({ id, action });
        const start = (nodeId: string) => act({ kind: 'start', nodeId });
        async function form() {
          await expect
            .poll(
              async () => {
                await activeService.recover(id);
                return activeWorkflowAttempt(required((await get()).state), nodeId)?.waiting
                  ?.request.kind;
              },
              { timeout: 15_000 }
            )
            .toBe('form');
          const detail = await get();
          const attempt = required(activeWorkflowAttempt(required(detail.state), nodeId));
          const waiting = required(attempt.waiting);
          expect(waiting.request).toMatchObject({
            kind: 'form',
            schema: { kind: 'ply.requirements.analysis' },
          });
          return { attempt, waiting, checkpoint: artifact(detail, waiting.checkpoint) };
        }
        async function reply(value: Json) {
          const { attempt, waiting } = await form();
          await act({
            kind: 'resume',
            nodeId,
            attemptId: attempt.id,
            requestId: waiting.request.id,
            eventId: crypto.randomUUID(),
            value,
          });
        }
        async function sign(deliveryId: string) {
          await act({
            kind: 'decide',
            decision: 'accept',
            note: '负责人确认',
            items: [{ nodeId, deliveryId }],
          });
        }

        await expect(
          activeService.procedures.workbenchCreate(createRequest)
        ).resolves.toMatchObject({ id, status: 'in-progress' });
        expect((await form()).checkpoint).toMatchObject({
          documentInstructions: harness,
          suggestion: first,
          clarificationQuestions: [question],
        });
        expect((await get()).availableActions[technical].start).toBe(false);
        expect(runReadOnly.mock.calls[0]?.[0]).toContain(harness);
        expect(runReadOnly.mock.calls[0]?.[0]).toContain('为未支付订单增加幂等取消');
        expect(runReadOnly.mock.calls[0]?.[0]).not.toContain('后续新需求才用这段配置');
        expect(readPublicPage).not.toHaveBeenCalled();

        await reply({ kind: 'submit' });
        expect((await form()).checkpoint).toMatchObject({
          suggestion: first,
          clarificationQuestions: [question],
        });
        expect(selectedWorkflowDelivery(required((await get()).state), nodeId)).toBeUndefined();
        expect(jobs).toHaveBeenCalledTimes(1);

        await reply({ kind: 'clarify', answers: [answer] });
        expect((await form()).checkpoint).toMatchObject({ suggestion: clarified });
        expect(jobs.mock.calls[1]?.[0].request).toMatchObject({
          documentInstructions: harness,
          requirementAnalysis: { previous: first, answers: [{ question, answer }] },
        });

        await reply({ kind: 'revise', feedback: draftFeedback });
        expect((await form()).checkpoint).toMatchObject({ suggestion: reviewed });
        expect(jobs.mock.calls[2]?.[0].request).toMatchObject({
          requirementAnalysis: { previous: clarified, feedback: draftFeedback },
        });
        await reply({ kind: 'submit' });
        const awaiting = await get();
        const original = required(selectedWorkflowDelivery(required(awaiting.state), nodeId));
        const originalRef = original.outputs.document[0];
        expect(artifact(awaiting, originalRef)).toEqual(reviewed);
        expect(awaiting.availableActions[nodeId].accept).toBe(true);
        expect(awaiting.availableActions[technical].start).toBe(false);
        await expect(start(technical)).rejects.toMatchObject({ code: 'NOT_READY' });

        await sign(original.id);
        const prior = await get();
        expect(required(prior.state).decisions).toContainEqual(
          expect.objectContaining({
            deliveryId: original.id,
            kind: 'accepted',
          })
        );
        expect(
          activeWorkflowAttempt(required(prior.state), technical)?.inputs.requirements
        ).toEqual([originalRef]);

        await act({ kind: 'revise', nodeId, reason: signedFeedback });
        await start(nodeId);
        const next = await form();
        expect(next.checkpoint).toMatchObject({ suggestion: revised });
        expect(jobs.mock.calls[3]?.[0]).toMatchObject({
          context: { revision: { previous: originalRef, reason: signedFeedback } },
          request: { requirementAnalysis: { previous: reviewed, feedback: signedFeedback } },
        });
        expect(artifact(await get(), originalRef)).toEqual(reviewed);
        expect(selectedWorkflowDelivery(required((await get()).state), nodeId)?.id).toBe(
          original.id
        );

        await reply({ kind: 'submit' });
        const changed = await get();
        const newDelivery = required(selectedWorkflowDelivery(required(changed.state), nodeId));
        expect(newDelivery.id).not.toBe(original.id);
        expect(artifact(changed, newDelivery.outputs.document[0])).toEqual(revised);
        expect(artifact(changed, originalRef)).toEqual(reviewed);
        expect(required(changed.state).reviews).toContainEqual(
          expect.objectContaining({ nodeId: technical })
        );
        expect(required(changed.state).decisions).not.toContainEqual(
          expect.objectContaining({ deliveryId: newDelivery.id })
        );
        expect(changed.availableActions[nodeId].accept).toBe(true);
        expect(changed.availableActions[technical].start).toBe(false);

        await sign(newDelivery.id);
        expect(
          required((await get()).state).decisions.map((item) => [item.deliveryId, item.kind])
        ).toEqual([
          [original.id, 'accepted'],
          [newDelivery.id, 'accepted'],
        ]);
        expect(artifact(await get(), originalRef)).toEqual(reviewed);
      } finally {
        service?.dispose();
        await host?.dispose();
        if (fixture !== initialFixture) fixture.close();
        initialFixture.close();
        await rm(root, { recursive: true, force: true });
      }
    }
  );
});
