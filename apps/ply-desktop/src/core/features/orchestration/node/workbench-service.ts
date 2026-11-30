import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { KeyedMutex } from '@ply/shared/concurrency';
import { z } from 'zod';
import type { AppDb } from '@core/services/app-db/node/db';
import { notifyRequirementsChanged } from '../api/node/requirement-events';
import { createBuiltinRegistry, createDefaultTemplate } from '../api/plugins/builtins';
import { REPO_INTEGRATE, REPO_TASK } from '../api/plugins/capabilities';
import { getDocumentWorkflow } from '../api/plugins/document-workflow';
import {
  bindRequirement,
  lockTemplate,
  templateSchema,
  validateInitialTemplate,
  type LockedTemplate,
} from '../api/plugins/graph';
import { configureTemplatePlugins, type PluginTextSettings } from '../api/plugins/plugin-settings';
import type { Json, Ref } from '../api/plugins/protocol';
import {
  REQUIREMENT_ANALYSIS_DRAFT_KIND,
  TECHNICAL_ANALYSIS_DRAFT_KIND,
  requirementBriefSchema,
  testPlanSchema,
} from '../api/plugins/schemas';
import { bindSimpleWorkflow, createSimpleTemplate } from '../api/plugins/simple-workflow';
import {
  DEFAULT_WORKBENCH_TEMPLATE_ID,
  initialRequirementAnalysisNode,
} from '../api/workbench-contract';
import type {
  WorkbenchAction,
  WorkbenchCreate,
  WorkbenchDetail,
  WorkbenchRequirementStatus,
  WorkbenchSummary,
  WorkbenchTemplate,
} from '../api/workbench-contract';
import {
  activeWorkflowAttempt,
  currentWorkflowArchive,
  selectedWorkflowDelivery,
  workflowActionsFor,
  workflowAvailability,
  type WorkflowState,
} from '../api/workflow-state';
import {
  isModernRequirementAnalysisVersion,
  REQUIREMENT_ANALYSIS_VERSION,
  requirementAnalysisManifest,
} from '../plugins/builtin/requirements/manifest';
import { retainCommit } from './delivery/git-retention';
import type { createWorkbenchRollbackService } from './delivery/workbench-rollback-service';
import { createWorkflowActions } from './engine/actions';
import { createWorkflowState, WorkflowError, type EngineHost } from './engine/engine';
import type { TranscriptPage } from './host/attempt-transcript';
import type { AttemptWorkspace } from './host/jobs';
import type { ReadRequirementAnalysisProgress } from './requirement-analysis-progress';
import { bindWorkbenchProjects, type LoadWorkbenchProject } from './workbench-bindings';
import {
  createWorkbenchRepository,
  type WorkbenchProject,
  type WorkbenchRequirement,
} from './workbench-repository';

type Record = WorkbenchRequirement<WorkflowState>;
const createLock = new KeyedMutex();

/** Project the lifecycle from persisted execution state, not from a display label. */
function lifecycleStatus(record: Record): WorkbenchRequirementStatus {
  if (record.kind === 'legacy') {
    const nodes = record.legacy?.nodes ?? [];
    if (nodes.length && nodes.every((node) => node.status === 'completed')) return 'archived';
    return nodes.some((node) => node.status !== 'pending') ? 'in-progress' : 'not-started';
  }
  // A signed archive stays in history while the owner works on a new document revision.
  if (
    currentWorkflowArchive(record.state) &&
    !Object.values(record.state.active).some((id) => {
      const attempt = record.state.attempts.find((entry) => entry.id === id);
      return attempt?.revision && !['delivered', 'cancelled'].includes(attempt.status);
    })
  )
    return 'archived';
  return record.state.attempts.length ? 'in-progress' : 'not-started';
}

export function createWorkbenchService(
  db: AppDb,
  loadProject: LoadWorkbenchProject,
  host?: EngineHost & {
    readAttemptTranscript?(workspace: AttemptWorkspace, before?: number): Promise<TranscriptPage>;
    readAttemptWorkspaces?(
      context: { requirementId: string; nodeId: string; attemptId: string },
      ids?: readonly string[]
    ): Promise<AttemptWorkspace[]>;
  },
  afterAcceptance?: (id: string) => Promise<void>,
  exportArchive?: (id: string) => Promise<string> | string,
  rollbackService?: ReturnType<typeof createWorkbenchRollbackService>,
  isPluginEnabled: (id: string) => boolean = () => true,
  readPluginSettings: () => PluginTextSettings = () => ({}),
  requirementDocumentSaveError?: (id: string) => string | undefined,
  readAnalysisProgress?: ReadRequirementAnalysisProgress,
  removeWorktrees?: (record: Record, workspaces: readonly AttemptWorkspace[]) => Promise<void>,
  technicalDocumentSaveError?: (id: string) => string | undefined
) {
  const repo = createWorkbenchRepository<WorkflowState, Json>(db);
  const registry = createBuiltinRegistry();
  const runner =
    host && createWorkflowActions(db, registry, host, { afterAcceptance, isPluginEnabled });
  const deleting = new Set<string>();
  const activeCommands = new Map<string, number>();
  function assertNotDeleting(id: string) {
    if (deleting.has(id)) throw new Error('需求正在删除，请稍后重试。');
  }
  async function withActiveCommand<T>(id: string, command: () => Promise<T>): Promise<T> {
    assertNotDeleting(id);
    activeCommands.set(id, (activeCommands.get(id) ?? 0) + 1);
    try {
      return await command();
    } finally {
      const count = (activeCommands.get(id) ?? 1) - 1;
      if (count) activeCommands.set(id, count);
      else activeCommands.delete(id);
    }
  }
  function required(id: string) {
    const record = repo.get(id);
    if (!record) throw new Error('找不到这条需求。');
    return record;
  }
  async function pinBaselines(record: Record) {
    if (record.kind !== 'workflow') return;
    for (const binding of record.projects) {
      const project = await loadProject(binding.projectId);
      if (project?.type !== 'local' || project.repositoryWorkspaceId !== binding.repositoryId)
        throw new Error('需求已保存，但无法保留绑定仓的基线，请重新连接项目后重试。');
      await retainCommit({
        requirementId: record.id,
        repositoryPath: project.path,
        commit: binding.baselineCommit,
      });
    }
  }
  function seedTemplates() {
    // Publish upgrades as separate versions; existing requirements continue to
    // resolve their exact template and plug-in version. Never modify a user's
    // published template even when it shares the built-in template ID.
    const fullDefaults = { id: DEFAULT_WORKBENCH_TEMPLATE_ID, title: '多项目需求交付' };
    const currentFull = repo.getTemplate(fullDefaults.id);
    const previousDefinitions = currentFull
      ? [
          createDefaultTemplate('independent', { technicalDesignVersion: '1.0.0' }),
          ...(currentFull.version === 1
            ? [createDefaultTemplate('independent', { legacyRequirements: true })]
            : []),
          ...(currentFull.version <= 2
            ? [
                createDefaultTemplate('independent', {
                  requirementAnalysisVersion: REQUIREMENT_ANALYSIS_VERSION,
                }),
              ]
            : []),
        ]
      : [];
    const upgradeFrom =
      currentFull?.title === fullDefaults.title &&
      previousDefinitions.some((definition) =>
        isDeepStrictEqual(currentFull.definition, {
          ...definition,
          ...fullDefaults,
          version: String(currentFull.version),
        })
      )
        ? currentFull.version
        : undefined;
    const defaults = [
      {
        ...createDefaultTemplate(),
        ...fullDefaults,
        version: String((upgradeFrom ?? 0) + 1),
      },
      createSimpleTemplate(),
    ];
    for (const template of defaults) {
      const expectedVersion = template.id === fullDefaults.id ? upgradeFrom : undefined;
      if (!repo.getTemplate(template.id) || expectedVersion) {
        validateInitialTemplate(registry, template);
        repo.publishTemplate({
          id: template.id,
          title: template.title,
          definition: z.json().parse(template),
          ...(expectedVersion && { expectedVersion }),
        });
      }
    }
  }
  function summary(record: Record): WorkbenchSummary {
    const legacy = record.kind === 'legacy';
    const status = lifecycleStatus(record);
    let stage = legacy ? '历史编排' : '尚未开始';
    let nextAction = legacy
      ? '查看历史记录'
      : record.state.template.workflow === 'simple'
        ? '开始开发'
        : '启动分析';
    if (status === 'archived') {
      stage = '已归档';
      nextAction = legacy ? '查看历史交付' : '查看归档报告';
    } else if (
      record.state &&
      (status === 'in-progress' ||
        (record.state.template.nodes[0] && !isPluginEnabled(record.state.template.nodes[0].type)))
    ) {
      const state = record.state;
      const actions = workflowActionsFor(
        state,
        (node) => registry.get(node.type, node.version)?.manifest.decision === 'owner',
        isPluginEnabled
      );
      for (const node of state.template.nodes) {
        const attempt = activeWorkflowAttempt(state, node.id);
        const delivery = selectedWorkflowDelivery(state, node.id);
        const plugin = registry.get(node.type, node.version);
        const done =
          node.type !== 'ply.archive' &&
          !(attempt?.revision && !['delivered', 'cancelled'].includes(attempt.status)) &&
          delivery?.check === 'pass' &&
          !state.reviews.some((item) => item.nodeId === node.id) &&
          !state.decisions.some(
            (item) => item.deliveryId === delivery.id && item.kind === 'returned'
          ) &&
          (plugin?.manifest.decision !== 'owner' ||
            state.decisions.some(
              (item) => item.deliveryId === delivery.id && item.kind === 'accepted'
            ));
        if (done) continue;
        stage = plugin?.manifest.title ?? node.type;
        nextAction = !plugin
          ? '恢复锁定的插件版本'
          : !isPluginEnabled(node.type)
            ? '在设置中启用「' + stage + '」插件'
            : state.reviews.some((item) => item.nodeId === node.id)
              ? '复核引用的新版输入'
              : (attempt?.waiting?.reason ??
                (attempt?.status === 'running'
                  ? '等待作业完成'
                  : delivery?.check === 'needs-work'
                    ? '查看报告并退修'
                    : actions[node.id]?.decide
                      ? node.type === requirementAnalysisManifest.type &&
                        isModernRequirementAnalysisVersion(node.version)
                        ? '确认需求验收'
                        : '签收或退回本版交付'
                      : (attempt?.failure?.message ?? '查看工作流')));
        break;
      }
    }
    return {
      id: record.id,
      title: record.title,
      goal: record.goal,
      revision: record.revision,
      mode: record.kind,
      status,
      stage,
      nextAction,
      strategy: legacy ? null : record.strategy === 'merge-to-target' ? 'mainline' : 'branch',
      template: record.template,
      projects: record.projects.map((project) => ({
        ...project,
        repositoryId: project.repositoryId ?? '',
        baselineCommit: project.baselineCommit ?? '',
        integrationBranch: project.integrationBranch ?? '',
      })),
    };
  }
  async function workspaces(record: Record, nodeId: string, attemptId: string) {
    const ids =
      record.state?.operations.flatMap((op) =>
        op.attemptId === attemptId &&
        op.result &&
        (op.service === REPO_TASK.id || op.service === REPO_INTEGRATE.id)
          ? [op.result.id]
          : []
      ) ?? [];
    if (!ids.length) return [];
    return (
      (await host?.readAttemptWorkspaces?.({ requirementId: record.id, nodeId, attemptId }, ids)) ??
      []
    );
  }
  function progressSnapshot(record: Record): WorkbenchDetail['requirementAnalysisProgress'] {
    if (!readAnalysisProgress || !record.state) return;
    for (const node of record.state.template.nodes) {
      if (!getDocumentWorkflow(node)) continue;
      const attempt = activeWorkflowAttempt(record.state, node.id);
      const request = attempt?.waiting?.request;
      if (attempt?.status !== 'waiting' || request?.kind !== 'job') continue;
      const progress = readAnalysisProgress(record.id, attempt.id, request.id);
      if (progress) return { attemptId: attempt.id, jobId: request.id, ...progress };
    }
  }
  async function detail(record: Record): Promise<WorkbenchDetail> {
    const nativeTaskByNode: WorkbenchDetail['nativeTaskByNode'] = {};
    if (record.state)
      await Promise.all(
        Object.entries(record.state.active).map(async ([nodeId, attemptId]) => {
          const [workspace] = await workspaces(record, nodeId, attemptId);
          if (workspace && workspace.provenance !== 'engine-private')
            nativeTaskByNode[nodeId] = {
              projectId: workspace.projectId,
              workspaceId: workspace.workspaceId,
              taskId: workspace.taskId,
              ...(workspace.conversationId && { conversationId: workspace.conversationId }),
            };
        })
      );
    return {
      ...summary(record),
      nodeTitles: Object.fromEntries(
        record.state?.template.nodes.map((node) => [
          node.id,
          registry.get(node.type, node.version)?.manifest.title ?? node.type,
        ]) ?? []
      ),
      nativeTaskByNode,
      requirementDocumentSaveError: requirementDocumentSaveError?.(record.id),
      technicalDocumentSaveError: technicalDocumentSaveError?.(record.id),
      requirementAnalysisProgress: progressSnapshot(record),
      rollbackStatus: rollbackService
        ? await rollbackService.read(record.id)
        : { version: 1, attempts: [], cleanup: [], reverts: [] },
      state: record.state,
      availableActions: record.state
        ? workflowActionsFor(
            record.state,
            (node) => registry.get(node.type, node.version)?.manifest.decision === 'owner',
            isPluginEnabled
          )
        : {},
    };
  }
  function notify(record: Record) {
    for (const { projectId } of record.projects) notifyRequirementsChanged(projectId);
  }

  async function deleteRequirement(id: string, deleteWorktrees: boolean) {
    assertNotDeleting(id);
    if (activeCommands.has(id)) throw new Error('需求正在处理其他操作，请稍后重试。');
    const record = repo.get(id);
    if (!record) return;
    if (
      record.state?.attempts.some(
        (attempt) =>
          attempt.status === 'running' ||
          attempt.status === 'cancelling' ||
          (['waiting', 'paused'].includes(attempt.status) &&
            attempt.waiting?.request.kind === 'job')
      )
    ) {
      throw new Error('需求还有未停止的作业，请先停止后再删除。');
    }
    deleting.add(id);
    try {
      if (
        deleteWorktrees &&
        (record.state?.attempts.length ||
          (record.kind === 'legacy' &&
            (!record.legacy || record.legacy.nodes.some(({ taskId }) => taskId))))
      ) {
        if (!removeWorktrees || (record.state?.attempts.length && !host?.readAttemptWorkspaces)) {
          throw new Error('需求工作树清理服务不可用。');
        }
        const trees: AttemptWorkspace[] = [];
        for (const attempt of record.state?.attempts ?? []) {
          trees.push(
            ...((await host?.readAttemptWorkspaces?.({
              requirementId: id,
              nodeId: attempt.nodeId,
              attemptId: attempt.id,
            })) ?? [])
          );
        }
        await removeWorktrees(record, trees);
      }
      if (!repo.delete(id, record.revision)) throw new Error('需求已更新，请刷新后重试。');
    } finally {
      deleting.delete(id);
      notify(record);
    }
  }

  function initialAnalysisNode(state: WorkflowState) {
    if (state.attempts.length) return;
    const node = initialRequirementAnalysisNode(state.template);
    if (node && workflowAvailability(state, node.id, true, isPluginEnabled(node.type)).start)
      return node;
  }

  async function startInitialAnalysis(record: Record) {
    if (!runner || !record.state?.initialAnalysisRequested) return record;
    const node = initialAnalysisNode(record.state);
    if (!node) return record;
    try {
      return await runner.run(record, { kind: 'start', nodeId: node.id });
    } catch (error) {
      // Creating a requirement is still allowed if the plugin is disabled during setup.
      if (error instanceof WorkflowError) {
        const latest = required(record.id);
        if (
          error.code === 'PLUGIN_DISABLED' ||
          (error.code === 'NOT_READY' &&
            latest.state?.attempts.some((item) => item.nodeId === node.id))
        )
          return latest;
      }
      throw error;
    } finally {
      notify(record);
    }
  }
  function seed(
    requirementId: string,
    title: string,
    goal: string,
    projects: WorkbenchProject[],
    definition: Json,
    version: number,
    strategy: 'branch' | 'mainline',
    content?: string,
    previous?: LockedTemplate
  ) {
    const repositories = projects.map((item) => item.repositoryId);
    const template = templateSchema.parse(definition);
    const configured = {
      ...template,
      version: String(version),
      deliveryStrategy: strategy === 'branch' ? ('independent' as const) : ('merge-main' as const),
    };
    validateInitialTemplate(registry, configured);
    const pluginSettings = previous ? {} : readPluginSettings();
    if (configured.workflow === 'simple') {
      const plan = testPlanSchema.parse({
        scenarios: [
          {
            id: 'delivery-test',
            title: '开发结果实测',
            scope: 'bundle',
            method: 'manual',
            repositoryIds: repositories,
            steps: ['在要交付的固定提交上按开发说明运行相关测试，记录测试方法和结果。'],
            expected: '改动符合开发说明，相关测试通过。',
            taskIds: [],
          },
        ],
      });
      const ref: Ref = {
        kind: 'test.plan',
        schemaVersion: 1,
        id: requirementId,
        revision: createHash('sha256').update(JSON.stringify(plan)).digest('hex'),
      };
      const graph = lockTemplate(
        registry,
        configureTemplatePlugins(
          registry,
          bindSimpleWorkflow(configured, projects, goal, ref),
          pluginSettings,
          previous
        ),
        repositories
      );
      const state = createWorkflowState(graph, repositories);
      state.artifacts.push({ ref, value: plan });
      return state;
    }
    const brief = requirementBriefSchema.parse({
      title,
      goal,
      ...(content !== undefined && { content }),
      repositories: projects.map(({ repositoryId, baselineCommit }) => ({
        repositoryId,
        baselineCommit,
      })),
    });
    const ref: Ref = {
      kind: 'requirement.brief',
      schemaVersion: 1,
      id: requirementId,
      revision: createHash('sha256').update(JSON.stringify(brief)).digest('hex'),
    };
    const graph = lockTemplate(
      registry,
      configureTemplatePlugins(
        registry,
        bindRequirement(configured, ref),
        pluginSettings,
        previous
      ),
      repositories
    );
    const state = createWorkflowState(graph, repositories);
    state.artifacts.push({ ref, value: brief });
    return state;
  }
  async function act(id: string, action: WorkbenchAction) {
    if (!runner) throw new Error('工作流宿主尚未就绪。');
    const record = required(id);
    if (record.kind !== 'workflow') throw new Error('历史需求请使用原工作流入口。');
    try {
      if (action.kind === 'retry-cleanup') {
        if (!rollbackService) throw new Error('工作树回收服务不可用。');
        await rollbackService.recover(id);
      } else if (action.kind === 'record-revert') {
        if (!rollbackService) throw new Error('回退登记服务不可用。');
        const { kind: _, ...input } = action;
        await rollbackService.recordMainlineRevert({ requirementId: id, ...input });
      } else {
        const preview =
          action.kind === 'rollback'
            ? runner.preview(record, action.nodeId, action.toDeliveryId)
            : null;
        await runner.run(record, action);
        if (preview && rollbackService)
          await rollbackService.recordRollback(id, preview.attemptIds);
        if (action.kind === 'recover') await rollbackService?.recover(id);
      }
    } finally {
      notify(record);
    }
    return detail(required(id));
  }
  return {
    dispose: () => runner?.dispose(),
    recover: async (id: string) => {
      if (!runner || deleting.has(id) || !repo.get(id)) return;
      await withActiveCommand(id, async () => {
        try {
          await runner.recover(id);
          await rollbackService?.recover(id);
        } finally {
          notify(required(id));
        }
      });
    },
    // A setting never rewrites a locked template or an attempt. Invalidate readers;
    // wake only affected, already-started workflows when execution becomes possible again.
    pluginsChanged(
      previous: ReadonlySet<string>,
      next: ReadonlySet<string>,
      wake: (id: string) => void
    ) {
      const projects = new Set<string>();
      for (const record of repo.list()) {
        if (record.kind !== 'workflow') continue;
        const changed = record.state.template.nodes.filter(
          (node) => previous.has(node.type) !== next.has(node.type)
        );
        if (!changed.length) continue;
        record.projects.forEach((project) => projects.add(project.projectId));
        if (
          record.state.attempts.length &&
          changed.some((node) => !next.has(node.type)) &&
          !currentWorkflowArchive(record.state)
        )
          wake(record.id);
      }
      for (const project of projects) notifyRequirementsChanged(project);
    },
    recoverableIds: () =>
      repo
        .list()
        .flatMap((record) =>
          record.state &&
          (record.state.dispatchEnabled ||
            record.state.revisions.some((item) => item.kind === 'rollback') ||
            record.state.artifacts.some(
              ({ ref }) =>
                ref.kind === REQUIREMENT_ANALYSIS_DRAFT_KIND ||
                ref.kind === TECHNICAL_ANALYSIS_DRAFT_KIND
            ) ||
            record.state.decisions.some((item) => item.kind === 'accepted') ||
            record.state.attempts.some((item) =>
              ['running', 'waiting', 'cancelling'].includes(item.status)
            ))
            ? [record.id]
            : []
        ),
    procedures: {
      workbenchList: ({ projectId }: { projectId?: string }) => repo.list(projectId).map(summary),
      workbenchGet: ({ id }: { id: string }) => detail(required(id)),
      workbenchDelete: ({ id, deleteWorktrees }: { id: string; deleteWorktrees: boolean }) =>
        createLock.runExclusive(id, () => deleteRequirement(id, deleteWorktrees)),
      workbenchCreate: (request: WorkbenchCreate) =>
        createLock.runExclusive(request.id, async () => {
          seedTemplates();
          const digest = createHash('sha256')
            .update(
              JSON.stringify([
                request.title,
                request.goal,
                ...(request.content === undefined ? [] : [request.content]),
                request.strategy,
                request.template.id,
                request.template.version,
                ...(request.startRequirementAnalysis ? [true] : []),
                ...request.projects
                  .map((p) => [
                    p.projectId,
                    p.sourceBranch.type,
                    p.sourceBranch.branch,
                    p.sourceBranch.type === 'remote' ? p.sourceBranch.remote.name : null,
                    p.expectedBaselineCommit ?? null,
                    p.integrationBranch,
                    p.targetBranch ?? null,
                    [...(p.modules ?? [])].sort(),
                  ])
                  .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
              ])
            )
            .digest('hex');
          const existing = repo.get(request.id);
          if (existing) {
            // A lost acknowledgement may be retried with the same intake UUID.
            if (existing.state?.intakeDigest === digest) {
              await pinBaselines(existing);
              return summary(await startInitialAnalysis(existing));
            }
            throw new Error('需求 ID 已被其他提交使用。');
          }
          const template = repo.getTemplate(request.template.id, request.template.version);
          if (!template) throw new Error('指定的模板版本不存在。');
          const projects = await bindWorkbenchProjects(request, loadProject);
          const state = seed(
            request.id,
            request.title,
            request.goal,
            projects,
            template.definition,
            template.version,
            request.strategy,
            request.content
          );
          state.intakeDigest = digest;
          const analysisNode = runner && initialAnalysisNode(state);
          if (
            analysisNode &&
            (analysisNode.version === REQUIREMENT_ANALYSIS_VERSION ||
              request.startRequirementAnalysis)
          ) {
            state.initialAnalysisRequested = true;
          }
          const record = repo.create({
            ...request,
            projects,
            state,
            strategy: request.strategy === 'branch' ? 'independent-branch' : 'merge-to-target',
          });
          await pinBaselines(record);
          notify(record);
          return summary(await startInitialAnalysis(record));
        }),
      workbenchUpdate: ({
        id,
        revision,
        title,
        goal,
      }: {
        id: string;
        revision: number;
        title: string;
        goal: string;
      }) => {
        assertNotDeleting(id);
        const current = required(id);
        if (current.revision !== revision) throw new Error('需求已更新，请刷新后重试。');
        if (current.state?.attempts.length && current.goal !== goal)
          throw new Error('工作流已开工，请通过新版需求文档修订目标，以保留旧版交付依据。');
        let state: WorkflowState | undefined;
        if (current.kind === 'workflow' && !current.state.attempts.length) {
          const template = repo.getTemplate(current.template.id, current.template.version);
          if (!template) throw new Error('锁定模板不可用。');
          state = seed(
            id,
            title,
            goal,
            current.projects,
            template.definition,
            template.version,
            current.strategy === 'independent-branch' ? 'branch' : 'mainline',
            current.state.template.workflow === 'simple'
              ? undefined
              : requirementBriefSchema.parse(
                  current.state.artifacts.find(({ ref }) => ref.kind === 'requirement.brief')?.value
                ).content,
            current.state.baseTemplate
          );
        }
        if (state && current.state?.intakeDigest) state.intakeDigest = current.state.intakeDigest;
        if (state && current.state?.initialAnalysisRequested) state.initialAnalysisRequested = true;
        if (!repo.updateDetails(id, revision, { title, goal, ...(state ? { state } : {}) }))
          throw new Error('需求已更新，请刷新后重试。');
        const record = required(id);
        notify(record);
        return detail(record);
      },
      workbenchTemplates: () => {
        seedTemplates();
        return repo.listTemplates();
      },
      workbenchPublishTemplate: ({
        id,
        title,
        definition,
        expectedVersion,
      }: Omit<WorkbenchTemplate, 'version'> & { expectedVersion: number }) => {
        seedTemplates();
        if ((repo.getTemplate(id)?.version ?? 0) !== expectedVersion)
          throw new Error('模板已更新，请重新读取。');
        if (!definition || typeof definition !== 'object' || Array.isArray(definition))
          throw new Error('模板定义必须是对象。');
        const template = templateSchema.parse({
          ...definition,
          id,
          title,
          version: String(expectedVersion + 1),
        });
        validateInitialTemplate(registry, template);
        const brief: Ref = {
          kind: 'requirement.brief',
          schemaVersion: 1,
          id: 'template-validation',
          revision: '1',
        };
        lockTemplate(registry, bindRequirement(template, brief));
        return repo.publishTemplate({
          id,
          title,
          expectedVersion,
          definition: z.json().parse(template),
        });
      },
      workbenchHistory: async ({
        requirementId,
        attemptId,
        before,
      }: {
        requirementId: string;
        attemptId: string;
        before?: number;
      }): Promise<TranscriptPage> => {
        const record = required(requirementId);
        const attempt = record.state?.attempts.find((item) => item.id === attemptId);
        if (!attempt) throw new Error('未找到该需求下的执行批次。');
        const workspace = (await workspaces(record, attempt.nodeId, attemptId)).find(
          (item) => item.conversationId
        );
        if (!workspace || !host?.readAttemptTranscript)
          return { kind: 'unavailable', messages: [], nextBefore: null, truncated: false };
        return host.readAttemptTranscript(workspace, before);
      },
      workbenchExport: ({ id }: { id: string }) => {
        if (!exportArchive) throw new Error('归档报告服务不可用。');
        return exportArchive(id);
      },
      workbenchAct: ({ id, action }: { id: string; action: WorkbenchAction }) =>
        withActiveCommand(id, () => act(id, action)),
      workbenchPreview: async ({
        id,
        nodeId,
        toDeliveryId,
      }: {
        id: string;
        nodeId: string;
        toDeliveryId: string | null;
      }) => {
        const record = required(id);
        if (!runner || record.kind !== 'workflow') throw new Error('无法预览该需求的回退。');
        const preview = runner.preview(record, nodeId, toDeliveryId);
        const trees = await Promise.all(
          preview.attemptIds.map(async (attemptId) => {
            const attempt = record.state.attempts.find((item) => item.id === attemptId);
            return attempt ? workspaces(record, attempt.nodeId, attemptId) : [];
          })
        );
        const cleanup = (await rollbackService?.preview(id, preview.attemptIds)) ?? [];
        return {
          revision: preview.revision,
          cleanup,
          nodes: [...preview.affected.map((item) => item.nodeId), nodeId],
          worktrees: [
            ...new Set(
              trees
                .flat()
                .filter((tree) => tree.provenance !== 'engine-private')
                .map((tree) => tree.path)
            ),
          ],
        };
      },
    },
  };
}
