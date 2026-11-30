import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import { join } from 'node:path';
import { openFixture, reopenFixture, type FixtureDb } from '@tooling/utils/db';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createWorkspaceRegistry } from '@core/features/workspaces/api/node/registry';
import type { AppDb } from '@core/services/app-db/node/db';
import { projects } from '@core/services/app-db/node/schema';
import { createDefaultTemplate } from '../api/plugins/builtins';
import { type Json, type Ref } from '../api/plugins/protocol';
import { candidateSetSchema, commitSchema } from '../api/plugins/schemas';
import { SIMPLE_WORKBENCH_TEMPLATE_ID } from '../api/plugins/simple-workflow';
import { type WorkbenchAction, type WorkbenchCreate } from '../api/workbench-contract';
import {
  activeWorkflowAttempt,
  refKey,
  selectedWorkflowDelivery,
  type WorkflowState,
} from '../api/workflow-state';
import { requirementAnalysisSectionTitles } from '../plugins/builtin/requirements/manifest';
import { retentionRef } from './delivery/git-retention';
import { createWorkbenchDeliveryService } from './delivery/workbench-delivery-service';
import { createWorkbenchRollbackService } from './delivery/workbench-rollback-service';
import { workspaceGit } from './host/git';
import type { AttemptWorkspace } from './host/jobs';
import { createWorkbenchHost, type WorkbenchTaskPort } from './host/workbench-host';
import { createWorkbenchRepository } from './workbench-repository';
import { createWorkbenchService } from './workbench-service';

const apiId = 'repo-api';
const webId = 'repo-web';
const integrationBranch = 'ply/requirement/cancel-order';
const main = { type: 'local', branch: 'main' } as const;

// A workbench verification command reads only the candidate trees selected by the
// production host. Separate per-repo tests pass even while their contracts disagree.
const apiVerify = '[ -f README.md ]';
const webVerify = '[ -s ui.txt ]';
const comboVerify = [
  'encoded="$PLY_VERIFICATION_WORKTREES"',
  'backend=${encoded#*\\"repo-api\\":\\"}; backend=${backend%%\\"*}',
  'frontend=${encoded#*\\"repo-web\\":\\"}; frontend=${frontend%%\\"*}',
  'IFS= read -r api < "$backend/cancel.txt" || exit 1',
  'IFS= read -r web < "$frontend/ui.txt" || exit 1',
  'if [ "$api" != "$web" ] || [ ! -s "$backend/audit.txt" ]; then exit 1; fi',
  'exit 0',
].join('\n');
const executable = (script: string) => ({ executable: '/bin/bash', args: ['-c', script] });

type GeneratedRepo = {
  projectId: string;
  repositoryId: string;
  baselineCommit: string;
  path: string;
};
async function createRepo(db: AppDb, root: string, projectId: string) {
  const path = join(root, projectId);
  const repositoryId = 'repo-' + projectId;
  await workspaceGit(root)(['init', '--initial-branch=main', path]);
  const git = workspaceGit(path);
  await git(['config', 'user.name', 'Local Workbench Test']);
  await git(['config', 'user.email', 'workbench@example.invalid']);
  await writeFile(join(path, 'README.md'), projectId + '\n');
  await mkdir(join(path, '.ply'));
  await writeFile(
    join(path, '.ply/verification.json'),
    JSON.stringify(
      projectId === 'api'
        ? { 'api-unit': executable(apiVerify), 'cancel-combo': executable(comboVerify) }
        : { 'web-unit': executable(webVerify) }
    )
  );
  await git(['add', '--', '.']);
  await git(['commit', '-m', 'Initial locked baseline']);
  createWorkspaceRegistry(db).adopt({
    id: repositoryId,
    type: 'local',
    kind: 'repository',
    location: 'local',
    observedStatus: 'present',
    path,
  });
  db.insert(projects)
    .values({ id: projectId, name: projectId, repositoryWorkspaceId: repositoryId })
    .run();
  return { projectId, repositoryId, path, baselineCommit: await git(['rev-parse', 'HEAD']) };
}

function scenario(
  id: string,
  repositoryIds: string[],
  method: 'automatic' | 'manual' = 'automatic'
) {
  return {
    id,
    title: id,
    scope: repositoryIds.length === 1 ? 'repository' : 'bundle',
    method,
    repositoryIds,
    steps: ['取消一个未支付订单，再重复点击'],
    expected: '只取消一次；刷新可见取消状态',
    taskIds: [],
  };
}

const plan = {
  milestones: [
    {
      id: 'cancel',
      title: '取消未支付订单',
      goal: '取消成功、重复点击幂等',
      acceptance: ['取消状态与按钮行为一致'],
      tasks: [
        { id: 'cancel-api', repositoryId: apiId, goal: '实现取消接口', modulePaths: ['.'] },
        { id: 'audit', repositoryId: apiId, goal: '记录取消审计', modulePaths: ['.'] },
        { id: 'web', repositoryId: webId, goal: '实现取消按钮', modulePaths: ['.'] },
      ],
    },
    {
      id: 'receipt',
      title: '显示取消凭据',
      goal: '订单页展示取消凭据',
      acceptance: ['刷新后仍能查看凭据'],
      tasks: [{ id: 'receipt', repositoryId: apiId, goal: '记录取消凭据', modulePaths: ['.'] }],
    },
  ],
};

function record(value: WorkflowState | null) {
  if (!value) throw new Error('新需求没有工作流状态');
  return value;
}

function artifact(state: WorkflowState, ref: Ref) {
  const result = state.artifacts.find((item) => refKey(item.ref) === refKey(ref));
  if (!result) throw new Error('找不到固定制品');
  return result.value;
}

function required<T>(value: T | null | undefined, message: string): T {
  if (value === undefined || value === null) throw new Error(message);
  return value;
}

describe.skipIf(process.platform !== 'darwin')('取消订单：双真实 Git 仓工作台', () => {
  it.each(['branch', 'mainline'] as const)(
    'runs branches, jobs, versioned acceptance, rollback and %s delivery',
    async (strategy) => {
      const root = await realpath(await mkdtemp(join(os.tmpdir(), 'ply-workbench-e2e-')));
      const fixture = await openFixture('empty');
      let reopened: FixtureDb | undefined;
      let host: ReturnType<typeof createWorkbenchHost> | undefined;
      try {
        const api = await createRepo(fixture.db, root, 'api');
        const web = await createRepo(fixture.db, root, 'web');
        const projects = new Map([api, web].map((entry) => [entry.projectId, entry]));
        const loadProject = async (id: string) => {
          const project = projects.get(id);
          return (
            project && {
              id,
              type: 'local' as const,
              path: project.path,
              repositoryWorkspaceId: project.repositoryId,
            }
          );
        };
        const submitted: Array<{ goal: string; workspace: AttemptWorkspace; sha: string }> = [];
        const settled: string[] = [];
        const task: WorkbenchTaskPort = {
          async allocate({ repository, branch, baselineCommit, id }) {
            const tree = join(root, 'worktree-' + id);
            await workspaceGit(repository.path)([
              'worktree',
              'add',
              '-b',
              branch,
              tree,
              baselineCommit,
            ]);
            return { workspaceId: randomUUID(), path: tree };
          },
          async dispatch({ prompt, workspace, conversationId }) {
            const goal = prompt.split('\n', 1)[0];
            const priorRuns = submitted.filter((item) => item.goal === goal).length;
            expect(conversationId).toBe(workspace.conversationId);
            const change =
              goal === '实现取消接口'
                ? ['cancel.txt', priorRuns ? 'once' : 'duplicate']
                : goal === '记录取消审计'
                  ? ['audit.txt', 'audit']
                  : goal === '实现取消按钮'
                    ? ['ui.txt', 'once']
                    : goal === '记录取消凭据'
                      ? ['receipt.txt', 'receipt']
                      : undefined;
            if (!change) throw new Error('未识别的 Agent 测试任务：' + goal);
            await writeFile(join(workspace.path, change[0]), change[1] + '\n');
            const git = workspaceGit(workspace.path);
            await git(['add', '--', change[0]]);
            if (goal === '实现取消接口' && priorRuns > 1) {
              await writeFile(join(workspace.path, 'confirmation.txt'), '状态已经更新\n');
              await git(['add', '--', 'confirmation.txt']);
            }
            await git(['commit', '-m', goal]);
            submitted.push({ goal, workspace, sha: await git(['rev-parse', 'HEAD']) });
          },
          async cancel() {
            /* The injected Agent exits as soon as it commits. */
          },
        };

        function launch(db: AppDb) {
          const repo = createWorkbenchRepository<WorkflowState>(db);
          const delivery = createWorkbenchDeliveryService(db, loadProject);
          host = createWorkbenchHost({
            directory: join(root, 'jobs'),
            task,
            resolveRepository(requirementId, repositoryId) {
              const requirement = repo.get(requirementId);
              if (requirement?.kind !== 'workflow') return null;
              const match = requirement.projects.find((item) => item.repositoryId === repositoryId);
              const project: GeneratedRepo | undefined = match && projects.get(match.projectId);
              if (!project || project.repositoryId !== repositoryId) return null;
              return project;
            },
            onJobSettled(id) {
              settled.push(id);
            },
            inspectDelivery: delivery.inspect,
          });
          const rollback = createWorkbenchRollbackService({
            db,
            directory: join(root, 'rollback'),
            loadProject,
            readAttemptWorkspaces: host.readAttemptWorkspaces,
            withStoppedWorkspace: async (_workspace, action) => action(),
          });
          return createWorkbenchService(
            db,
            loadProject,
            host,
            delivery.reconcileMilestones,
            delivery.exportArchive,
            rollback
          );
        }
        let service = launch(fixture.db);
        const id = randomUUID();
        // This scenario covers the historical, manually filled technical form.
        const builtin = service.procedures.workbenchPublishTemplate({
          id: 'fixture-historical-full',
          title: '历史完整流程',
          expectedVersion: 0,
          definition: z
            .json()
            .parse(createDefaultTemplate('independent', { requirementAnalysisVersion: '2.0.0' })),
        });
        const create: WorkbenchCreate = {
          id,
          strategy,
          title: '取消订单',
          goal: '未支付可取消，重复点击保持幂等',
          template: { id: builtin.id, version: builtin.version },
          projects: [api, web].map((entry) => ({
            projectId: entry.projectId,
            sourceBranch: main,
            integrationBranch,
            ...(strategy === 'mainline' ? { targetBranch: 'main' } : {}),
            expectedBaselineCommit: entry.baselineCommit,
          })),
        };
        const requirement = await service.procedures.workbenchCreate(create);
        expect(requirement.status).toBe('in-progress');
        expect(service.procedures.workbenchList({ projectId: api.projectId })).toEqual([
          requirement,
        ]);
        expect(service.procedures.workbenchList({ projectId: web.projectId })).toEqual([
          requirement,
        ]);

        const get = () => service.procedures.workbenchGet({ id });
        const state = async () => record((await get()).state);
        const act = (action: WorkbenchAction) => service.procedures.workbenchAct({ id, action });
        const start = async (nodeId: string) => {
          if (!activeWorkflowAttempt(await state(), nodeId)) await act({ kind: 'start', nodeId });
        };
        const nodeOf = (type: string) => async () =>
          required(
            (await state()).template.nodes.find((entry) => entry.type === type)?.id,
            '找不到阶段 ' + type
          );
        const stage = async (nodeId: string, kind: 'form' | 'delivery') => {
          let last = '';
          for (let retry = 0; retry < 140; retry++) {
            const current = await state();
            const attempt = activeWorkflowAttempt(current, nodeId);
            last = JSON.stringify(attempt);
            if (attempt?.status === 'failed' || attempt?.status === 'paused') {
              throw new Error(nodeId + ' 没有得到有效交付：' + JSON.stringify(attempt.failure));
            }
            if (kind === 'form' && attempt?.waiting?.request.kind === 'form') return attempt;
            if (kind === 'delivery' && attempt?.status === 'delivered') return attempt;
            await service.recover(id);
            await new Promise((resolve) => setTimeout(resolve, 25));
          }
          throw new Error(nodeId + ' 等待超时：' + last);
        };
        const submit = async (nodeId: string, value: Json) => {
          const attempt = await stage(nodeId, 'form');
          const event = {
            kind: 'resume' as const,
            nodeId,
            value,
            attemptId: attempt.id,
            requestId: required(attempt.waiting, '未等待表单').request.id,
            eventId: randomUUID(),
          };
          await act(event);
          return event;
        };
        const fill = async (nodeId: string, value: Json) => {
          await start(nodeId);
          await submit(nodeId, value);
          await stage(nodeId, 'delivery');
        };
        const selected = async (nodeId: string) =>
          required(selectedWorkflowDelivery(await state(), nodeId), '没有已形成的交付：' + nodeId);
        const decisionInput = async (nodeId: string) => {
          const item = await selected(nodeId);
          return {
            nodeId,
            deliveryId: item.id,
            ...(item.candidate ? { candidate: item.candidate } : {}),
          };
        };
        const accept = async (nodeIds: string[], note: string) =>
          act({
            kind: 'decide',
            decision: 'accept',
            note,
            items: await Promise.all(nodeIds.map(decisionInput)),
          });
        const commitFor = async (nodeId: string) =>
          commitSchema.parse(artifact(await state(), (await selected(nodeId)).outputs.commit[0]))
            .commit;

        const requirementsId = await nodeOf('ply.requirements')();
        const technicalId = await nodeOf('ply.technical-design')();
        await fill(requirementsId, {
          kind: 'submit',
          markdown: [
            '# 取消订单',
            ...requirementAnalysisSectionTitles.map(
              (title, i) => `## ${i + 1}. ${title}\n\n只取消未支付订单。`
            ),
          ].join('\n\n'),
          successCriteria: ['重复点击不再次取消', '刷新显示正确状态'],
        });
        expect((await get()).status).toBe('in-progress');
        expect((await get()).availableActions[technicalId].start).toBe(false);
        await accept([requirementsId], '验收需求文档');
        await fill(technicalId, {
          summary: '约定取消接口的返回值',
          modules: [api, web].map(({ repositoryId }) => ({
            repositoryId,
            path: '.',
            description: '取消订单',
          })),
          interfaces: [{ id: 'cancel', title: '取消订单', contract: '同次订单取消只返回 once' }],
          questions: [],
        });
        await fill(await nodeOf('ply.test-design')(), {
          scenarios: [
            scenario('api-unit', [apiId]),
            scenario('web-unit', [webId]),
            scenario('cancel-combo', [apiId, webId]),
            scenario('manual-refresh', [apiId, webId], 'manual'),
          ],
        });
        const planId = await nodeOf('ply.development-plan')();
        const planMarkdown = '# 开发计划\n\n```mermaid\ngraph LR\ncancel --> receipt\n```\n';
        await fill(planId, { ...plan, markdown: planMarkdown });
        const prepared = await state();
        for (const kind of ['requirement.doc', 'technical.doc', 'test.plan']) {
          expect(prepared.artifacts.find((item) => item.ref.kind === kind)?.value).toMatchObject({
            markdown: expect.stringMatching(/^# /),
          });
        }
        expect(artifact(prepared, (await selected(planId)).outputs.plan[0])).toEqual({
          ...plan,
          markdown: planMarkdown,
        });
        await accept([planId], '批准两仓、两个串行里程碑');
        const tasks = ['cancel-api', 'audit', 'web'].map((item) => `${planId}:task:${item}`);
        const [cancelTask, auditTask, webTask] = tasks;
        const milestone1 = planId + ':milestone:cancel';
        const milestone2 = planId + ':milestone:receipt';
        const integration = milestone1 + ':integrate:1';
        const verify1 = milestone1 + ':verify';
        const verify2 = milestone2 + ':verify';
        const receiptTask = planId + ':task:receipt';
        const locked = (await state()).template;
        service.procedures.workbenchPublishTemplate({
          id: builtin.id,
          title: '未来版本',
          definition: builtin.definition,
          expectedVersion: builtin.version,
        });
        expect((await state()).template).toEqual(locked);
        expect((await get()).availableActions[receiptTask].start).toBe(false);

        // We intentionally do not consume durable job completion callbacks before restarting.
        // Plan approval dispatches the three independent tasks directly.
        expect(
          (await state()).attempts.filter(({ nodeId }) => tasks.includes(nodeId))
        ).toHaveLength(3);
        await expect.poll(() => settled.length, { timeout: 8000 }).toBe(3);
        expect(submitted).toHaveLength(3);
        expect(new Set(submitted.map(({ workspace }) => workspace.path)).size).toBe(3);
        expect(new Set(submitted.map(({ workspace }) => workspace.conversationId)).size).toBe(3);
        const taskSnapshots = [...submitted];
        await host?.dispose();
        reopened = reopenFixture(fixture);
        service = launch(reopened.db);
        await service.recover(id);
        await Promise.all(tasks.map((nodeId) => stage(nodeId, 'form')));
        expect(submitted).toEqual(taskSnapshots);
        expect((await get()).nativeTaskByNode[cancelTask].conversationId).toBe(
          submitted.find(({ goal }) => goal === '实现取消接口')?.workspace.conversationId
        );
        const submittedEvents = new Map<string, WorkbenchAction>();
        for (const [index, nodeId] of tasks.entries()) {
          const goal = plan.milestones[0].tasks[index].goal;
          const { sha } = required(
            submitted.find((entry) => entry.goal === goal),
            '缺少此任务提交'
          );
          submittedEvents.set(nodeId, await submit(nodeId, { commit: sha }));
          await stage(nodeId, 'delivery');
          expect((await selected(nodeId)).check).toBe('pass');
        }
        const originalWebDelivery = await selected(webTask);
        await act(required(submittedEvents.get(webTask), '缺少重复回调事件'));
        expect(await selected(webTask)).toEqual(originalWebDelivery);
        await accept(tasks, '逐项核对 M1 的三个单仓交付');
        await accept(tasks, '逐项核对 M1 的三个单仓交付');
        expect(
          (await state()).decisions.filter((decision) => tasks.includes(decision.nodeId))
        ).toHaveLength(3);

        const a1 = await commitFor(cancelTask);
        const a2 = await commitFor(auditTask);
        const w1 = await commitFor(webTask);
        await start(integration);
        await stage(integration, 'delivery');
        const a3 = await commitFor(integration);
        expect(a3).not.toBe(a1);
        expect(a3).not.toBe(a2);
        await workspaceGit(api.path)(['merge-base', '--is-ancestor', a1, a3]);
        await workspaceGit(api.path)(['merge-base', '--is-ancestor', a2, a3]);
        for (const { workspace, sha } of taskSnapshots) {
          expect(await workspaceGit(workspace.path)(['rev-parse', 'HEAD'])).toBe(sha);
        }
        expect(await workspaceGit(api.path)(['show', a3 + ':cancel.txt'])).toBe('duplicate');
        expect(await workspaceGit(web.path)(['show', w1 + ':ui.txt'])).toBe('once');
        await start(verify1);
        await stage(verify1, 'delivery');
        const failedCombination = await selected(verify1);
        expect(
          failedCombination.check,
          JSON.stringify(artifact(await state(), failedCombination.report))
        ).toBe('needs-work');
        expect(
          candidateSetSchema.parse(
            artifact(await state(), required(failedCombination.candidate, '组合未锁定'))
          )
        ).toEqual({
          candidates: [
            { repositoryId: apiId, commit: a3 },
            { repositoryId: webId, commit: w1 },
          ],
        });
        expect((await get()).availableActions[milestone1].start).toBe(false);
        await expect(start(receiptTask)).rejects.toThrow('尚未满足开工条件');

        async function reviseCancellation(reason: string) {
          await act({ kind: 'revise', nodeId: cancelTask, reason });
          await start(cancelTask);
          await stage(cancelTask, 'form');
          const updatedApi = required(
            submitted.filter(({ goal }) => goal === '实现取消接口').at(-1),
            '缺少修复提交'
          );
          await submit(cancelTask, { commit: updatedApi.sha });
          await stage(cancelTask, 'delivery');
          expect((await state()).reviews.map(({ nodeId }) => nodeId)).toContain(integration);
          expect((await state()).reviews.map(({ nodeId }) => nodeId)).not.toContain(webTask);
          expect(await selected(webTask)).toEqual(originalWebDelivery);
          await accept([cancelTask], '签收取消接口新版');
          await act({ kind: 'revise', nodeId: integration, reason: '汇聚修复提交与原审计' });
          await start(integration);
          await stage(integration, 'delivery');
          await act({ kind: 'revise', nodeId: verify1, reason: '不能沿用旧组合结果' });
          await start(verify1);
          await stage(verify1, 'delivery');
          expect((await selected(verify1)).check).toBe('pass');
          return commitFor(integration);
        }
        const a4 = await reviseCancellation('重复点击不能再取消一次');
        await expect(
          act(required(submittedEvents.get(cancelTask), '缺少旧批次回调'))
        ).rejects.toMatchObject({ code: 'STALE_ATTEMPT' });
        expect(a4).not.toBe(a3);
        expect((await selected(verify1)).candidate).not.toEqual(failedCombination.candidate);
        await start(milestone1);
        await stage(milestone1, 'delivery');
        expect((await get()).availableActions[receiptTask].start).toBe(false);
        await accept([milestone1], '签收 A4 + W1 并放行 M2');
        expect(await workspaceGit(api.path)(['rev-parse', integrationBranch])).toBe(a4);
        expect(await workspaceGit(web.path)(['rev-parse', integrationBranch])).toBe(w1);

        await start(receiptTask);
        const discarded = await stage(receiptTask, 'form');
        const taskTree = required(
          submitted.find(({ goal }) => goal === '记录取消凭据'),
          '没有 M2 工作树'
        );
        expect(taskTree.workspace.baselineCommit).toBe(a4);
        await writeFile(join(taskTree.workspace.path, 'draft.txt'), '未跟踪草稿\n');
        let m2Baseline = a4;
        if (strategy === 'branch') {
          // Simulate a revision after a milestone (not just its tasks) was signed.
          const oldMilestone = await selected(milestone1);
          m2Baseline = await reviseCancellation('已签收后补充取消响应说明');
          expect(m2Baseline).not.toBe(a4);
          expect((await state()).reviews.map(({ nodeId }) => nodeId)).toContain(receiptTask);
          expect(await workspaceGit(api.path)(['rev-parse', integrationBranch])).toBe(a4);
          await act({ kind: 'revise', nodeId: milestone1, reason: '签收修订后的组合' });
          await start(milestone1);
          await stage(milestone1, 'delivery');
          expect((await selected(milestone1)).candidate).not.toEqual(oldMilestone.candidate);
          await accept([milestone1], '重新签收并记录原因');
          expect(await workspaceGit(api.path)(['rev-parse', integrationBranch])).toBe(m2Baseline);
          expect(await workspaceGit(api.path)(['rev-parse', retentionRef(id, a4)])).toBe(a4);
          expect((await state()).decisions).toContainEqual(
            expect.objectContaining({
              deliveryId: oldMilestone.id,
              kind: 'accepted',
            })
          );
        }
        const preview = await service.procedures.workbenchPreview({
          id,
          nodeId: receiptTask,
          toDeliveryId: null,
        });
        expect(preview.nodes).not.toContain(webTask);
        expect(preview.worktrees).toContain(taskTree.workspace.path);
        const rolledBack = await act({
          kind: 'rollback',
          nodeId: receiptTask,
          toDeliveryId: null,
          revision: preview.revision,
        });
        expect(rolledBack.rollbackStatus.cleanup).toContainEqual(
          expect.objectContaining({
            attemptId: discarded.id,
            workspaceId: taskTree.workspace.workspaceId,
            status: 'pending',
          })
        );
        expect(await realpath(taskTree.workspace.path)).toBe(taskTree.workspace.path);
        await start(receiptTask);
        await stage(receiptTask, 'form');
        const latest = required(
          submitted.filter(({ goal }) => goal === '记录取消凭据').at(-1),
          '缺少 M2 新批次'
        );
        expect(latest.workspace.path).not.toBe(taskTree.workspace.path);
        expect(latest.workspace.baselineCommit).toBe(m2Baseline);
        await rm(join(taskTree.workspace.path, 'draft.txt'));
        const cleaned = await act({ kind: 'retry-cleanup' });
        expect(cleaned.rollbackStatus.cleanup).toContainEqual(
          expect.objectContaining({
            attemptId: discarded.id,
            workspaceId: taskTree.workspace.workspaceId,
            status: 'cleaned',
          })
        );
        await expect(realpath(taskTree.workspace.path)).rejects.toMatchObject({ code: 'ENOENT' });
        expect(await workspaceGit(api.path)(['rev-parse', retentionRef(id, taskTree.sha)])).toBe(
          taskTree.sha
        );
        await submit(receiptTask, { commit: latest.sha });
        await stage(receiptTask, 'delivery');
        await accept([receiptTask], '签收取消凭据');
        await start(verify2);
        await stage(verify2, 'delivery');
        expect((await selected(verify2)).check).toBe('pass');
        await start(milestone2);
        await stage(milestone2, 'delivery');
        await accept([milestone2], '签收第二里程碑');
        const review = await nodeOf('ply.candidate-review')();
        await fill(review, { summary: '确认接口、审计、前端与凭据版本一致', findings: [] });
        const manual = await nodeOf('ply.manual-acceptance')();
        await fill(manual, {
          results: [
            { scenarioId: 'manual-refresh', status: 'pass', detail: '刷新后读到取消状态和凭据' },
          ],
        });
        expect((await selected(manual)).candidate).toEqual((await selected(review)).candidate);
        expect((await get()).status).toBe('in-progress');
        let actualMainline: string | undefined;
        if (strategy === 'mainline') {
          const git = workspaceGit(api.path);
          await git(['merge', '--no-ff', '--no-edit', integrationBranch]);
          actualMainline = await git(['rev-parse', 'HEAD']);
          expect(actualMainline).not.toBe(latest.sha);
        }
        await accept([manual], '本人已实测最终组合');

        const archive = await nodeOf('ply.archive')();
        if (strategy === 'mainline') {
          await start(archive);
          await stage(archive, 'delivery');
          const partial = await selected(archive);
          expect(partial.check).toBe('needs-work');
          expect((await get()).status).toBe('in-progress');
          expect(artifact(await state(), partial.report)).toMatchObject({
            summary: expect.stringContaining('部分已合入'),
          });
          expect(() => service.procedures.workbenchExport({ id })).toThrow();
          await workspaceGit(web.path)(['merge', '--ff-only', integrationBranch]);
          await act({ kind: 'revise', nodeId: archive, reason: '两仓已全部合入目标分支' });
        }
        await start(archive);
        if (actualMainline) {
          expect((await stage(archive, 'form')).waiting?.request.id).toBe('archive.reverify');
          await submit(archive, {
            results: [
              { scenarioId: 'manual-refresh', status: 'pass', detail: '实际主干组合已复验' },
            ],
          });
        }
        await stage(archive, 'delivery');
        expect((await selected(archive)).check).toBe('pass');
        expect(await get()).toMatchObject({ status: 'archived', stage: '已归档' });
        const listing = createWorkbenchService(
          required(reopened, '未重新打开数据库').db,
          loadProject
        ).procedures.workbenchList({});
        expect(listing.find((item) => item.id === id)?.status).toBe('archived');
        const report = await service.procedures.workbenchExport({ id });
        expect(report).toContain('取消订单');
        expect(report).toContain(latest.sha);
        expect(report).toContain(w1);
        expect(report).toContain(a3);
        expect(report).toContain(a4);
        if (strategy === 'branch') {
          expect(report).toContain(m2Baseline);
          expect(report).toContain('已签收后补充取消响应说明');
        }
        expect(report).toContain('重复点击不能再取消一次');
        expect(report).toContain('刷新后读到取消状态和凭据');
        expect(report).toContain('负责人确认回退');
        if (actualMainline) {
          expect(report).toContain(actualMainline);
          expect(report).toContain('实际主干组合已复验');
          expect(
            await workspaceGit(api.path)(['rev-parse', retentionRef(id, actualMainline)])
          ).toBe(actualMainline);
        }
        expect(await workspaceGit(api.path)(['rev-parse', retentionRef(id, a3)])).toBe(a3);
        expect(await workspaceGit(api.path)(['rev-parse', retentionRef(id, latest.sha)])).toBe(
          latest.sha
        );
        if (strategy === 'branch') {
          const revised = await act({
            kind: 'revise',
            nodeId: archive,
            reason: '重新核对归档内容',
          });
          expect(revised.status).toBe('in-progress');
          expect((await selected(archive)).check).toBe('pass');
          expect(() => service.procedures.workbenchExport({ id })).toThrow('未完成有效归档');
          await start(archive);
          await stage(archive, 'delivery');
          expect((await get()).status).toBe('archived');
        }
      } finally {
        await host?.dispose();
        reopened?.close();
        fixture.close();
        await rm(root, { recursive: true, force: true });
      }
    },
    120_000
  );
});

describe('简化流程：真实 Git 与 SQLite', () => {
  it('直接开发，测试失败不能归档，实测签收后保留并归档固定提交', async () => {
    const root = await realpath(await mkdtemp(join(os.tmpdir(), 'ply-simple-workflow-')));
    const fixture = await openFixture('empty');
    let service: ReturnType<typeof createWorkbenchService> | undefined;
    try {
      const id = randomUUID();
      const project = await createRepo(fixture.db, root, 'api');
      const loadProject = async () => ({
        id: project.projectId,
        type: 'local' as const,
        path: project.path,
        repositoryWorkspaceId: project.repositoryId,
      });
      const delivery = createWorkbenchDeliveryService(fixture.db, loadProject);
      let sha = '';
      const host = createWorkbenchHost({
        directory: join(root, 'jobs'),
        resolveRepository: () => project,
        inspectDelivery: delivery.inspect,
        task: {
          async allocate({ repository, branch, baselineCommit }) {
            const path = join(root, 'checkout');
            await workspaceGit(repository.path)([
              'worktree',
              'add',
              '-b',
              branch,
              path,
              baselineCommit,
            ]);
            return { workspaceId: randomUUID(), path };
          },
          async dispatch({ workspace, prompt }) {
            expect(prompt.split('\n')[0]).toBe('补充使用说明');
            await writeFile(join(workspace.path, 'usage.txt'), '使用说明\n');
            const git = workspaceGit(workspace.path);
            await git(['add', '--', 'usage.txt']);
            await git(['commit', '-m', 'Document usage']);
            sha = await git(['rev-parse', 'HEAD']);
          },
          async cancel() {},
        },
      });
      const runtime = createWorkbenchService(
        fixture.db,
        loadProject,
        host,
        delivery.reconcileMilestones,
        delivery.exportArchive
      );
      service = runtime;
      const api = runtime.procedures;
      const template = required(
        api.workbenchTemplates().find(({ id }) => id === SIMPLE_WORKBENCH_TEMPLATE_ID),
        '没有简化流程模板'
      );
      const input: WorkbenchCreate = {
        id,
        title: '更新文档',
        goal: '补充使用说明',
        template: { id: template.id, version: template.version },
        strategy: 'branch',
        projects: [
          {
            projectId: project.projectId,
            sourceBranch: main,
            integrationBranch,
            expectedBaselineCommit: project.baselineCommit,
          },
        ],
      };
      await expect(api.workbenchCreate(input)).resolves.toMatchObject({
        status: 'not-started',
        nextAction: '开始开发',
      });
      const get = () => api.workbenchGet({ id });
      const state = async () => record((await get()).state);
      const act = (action: WorkbenchAction) => api.workbenchAct({ id, action });
      expect((await state()).template.nodes.map(({ id }) => id)).toEqual([
        'develop',
        'test',
        'archive',
      ]);
      expect((await state()).artifacts.map(({ ref }) => ref.kind)).toEqual(['test.plan']);

      async function waitFor(nodeId: string, kind: 'form' | 'delivered') {
        await expect
          .poll(
            async () => {
              await runtime.recover(id);
              const attempt = activeWorkflowAttempt(await state(), nodeId);
              return kind === 'form' ? attempt?.waiting?.request.kind : attempt?.status;
            },
            { timeout: 5000 }
          )
          .toBe(kind);
        return required(activeWorkflowAttempt(await state(), nodeId), '没有正在执行的节点');
      }
      async function submit(nodeId: string, value: Json) {
        const attempt = await waitFor(nodeId, 'form');
        await act({
          kind: 'resume',
          nodeId,
          attemptId: attempt.id,
          requestId: required(attempt.waiting, '没有测试表单').request.id,
          eventId: randomUUID(),
          value,
        });
        await waitFor(nodeId, 'delivered');
      }
      async function selected(nodeId: string) {
        return required(selectedWorkflowDelivery(await state(), nodeId), '缺少交付：' + nodeId);
      }
      async function accept(nodeId: string) {
        const item = await selected(nodeId);
        return act({
          kind: 'decide',
          decision: 'accept',
          note: '确认固定版本',
          items: [{ nodeId, deliveryId: item.id, candidate: item.candidate }],
        });
      }

      await act({ kind: 'start', nodeId: 'develop' });
      await waitFor('develop', 'form');
      await submit('develop', { commit: sha });
      expect((await get()).availableActions.test.start).toBe(false);
      await accept('develop');

      const results = (status: 'fail' | 'pass') => ({
        results: [
          {
            scenarioId: 'delivery-test',
            status,
            detail: status === 'pass' ? '实测说明可用' : '实测样例不完整',
          },
        ],
      });
      await submit('test', results('fail'));
      expect((await selected('test')).check).toBe('needs-work');
      expect((await get()).availableActions.archive.start).toBe(false);
      expect((await get()).status).toBe('in-progress');
      await act({ kind: 'revise', nodeId: 'test', reason: '补测固定提交' });
      await act({ kind: 'start', nodeId: 'test' });
      await submit('test', results('pass'));
      expect((await get()).availableActions.archive.start).toBe(false);
      await accept('test');
      await waitFor('archive', 'delivered');
      expect((await selected('archive')).check).toBe('pass');
      expect((await get()).status).toBe('archived');
      const git = workspaceGit(project.path);
      expect(await git(['rev-parse', integrationBranch])).toBe(sha);
      expect(await git(['rev-parse', retentionRef(id, sha)])).toBe(sha);
      expect(await api.workbenchExport({ id })).toContain('实测说明可用');
    } finally {
      service?.dispose();
      fixture.close();
      await rm(root, { recursive: true, force: true });
    }
  }, 20_000);
});
