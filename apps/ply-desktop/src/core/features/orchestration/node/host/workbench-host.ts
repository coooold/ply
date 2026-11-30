import { createHash } from 'node:crypto';
import { ExecError } from '@ply/core/services/exec/api';
import {
  AUTHORING_DRAFT,
  DELIVERY_INSPECT,
  REPO_INTEGRATE,
  REPO_TASK,
  REPO_TASK_COMMIT,
  VERIFICATION_RUN,
} from '../../api/plugins/capabilities';
import { PluginError, type AttemptContext, type Json } from '../../api/plugins/protocol';
import {
  candidateSetSchema,
  commitSchema,
  deliveryInspectRequestSchema,
  deliveryInspectionSchema,
  repoIntegrateRequestSchema,
  repoTaskCommitRequestSchema,
  repoTaskRequestSchema,
  testPlanSchema,
  verificationRequestSchema,
  type Commit,
} from '../../api/plugins/schemas';
import { retainCommit } from '../delivery/git-retention';
import type { EngineHost, HostRequest } from '../engine/engine';
import {
  assertCommit,
  assertInCheckout,
  resolveRepository,
  resolveRepositoryIdentity,
  safeModulePaths,
  workspaceGit,
} from './git';
import { canonicalJson, createWorkbenchJobs, type AttemptWorkspace } from './jobs';
import { runFixedVerification, type VerificationRepository } from './verification';

export type WorkbenchRepository = VerificationRepository & { projectId: string };

export type WorkbenchTaskPort = {
  allocate(input: {
    repository: WorkbenchRepository;
    id: string;
    title: string;
    branch: string;
    baselineCommit: string;
    signal: AbortSignal;
  }): Promise<{ workspaceId: string; path: string }>;
  dispatch(input: {
    workspace: AttemptWorkspace;
    conversationId: string;
    promptId: string;
    prompt: string;
    execution?: Json;
    signal: AbortSignal;
  }): Promise<void>;
  cancel(workspace: AttemptWorkspace): Promise<void>;
  release?(workspace: AttemptWorkspace): Promise<void>;
  confirmDispatch?(workspace: AttemptWorkspace, promptId: string): Promise<boolean>;
};

export type WorkbenchHostOptions = {
  directory: string;
  resolveRepository(
    requirementId: string,
    repositoryId: string
  ): Promise<WorkbenchRepository | null> | WorkbenchRepository | null;
  task: WorkbenchTaskPort;
  allocateIntegration?: WorkbenchTaskPort['allocate'];
  inspectDelivery?(request: HostRequest): Promise<Json>;
  authorDraft?(request: HostRequest, signal: AbortSignal, jobId: string): Promise<Json>;
  verify?: typeof runFixedVerification;
  onJobSettled?(requirementId: string): void;
  onWorkspaceChanged?(requirementId: string): void;
};

function scopeDenied(message: string): never {
  throw new PluginError('SCOPE_DENIED', message);
}
function namedUuid(namespace: string, id: string) {
  const bytes = createHash('sha256')
    .update(namespace + ':' + id)
    .digest()
    .subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x80;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join('-');
}

function sameCommit(a: Commit, b: Commit) {
  return a.repositoryId === b.repositoryId && a.commit === b.commit;
}

async function readBoundCommits(request: HostRequest, port?: string) {
  const candidates: Commit[] = [];
  for (const ref of port === undefined
    ? Object.values(request.context.inputs).flat()
    : (request.context.inputs[port] ?? [])) {
    if (ref.kind === 'repo.commit') candidates.push(commitSchema.parse(await request.read(ref)));
    if (ref.kind === 'candidate.set') {
      candidates.push(...candidateSetSchema.parse(await request.read(ref)).candidates);
    }
  }
  return candidates;
}

function selectBaseline(bound: Commit[], repo: WorkbenchRepository, explicit?: string) {
  const options = [
    ...new Set(
      bound
        .filter(({ repositoryId }) => repositoryId === repo.repositoryId)
        .map(({ commit }) => commit)
    ),
  ];
  if (explicit) {
    if (options.length ? !options.includes(explicit) : explicit !== repo.baselineCommit) {
      return scopeDenied('执行基线不属于此仓绑定版本或已批准输入。');
    }
    return explicit;
  }
  if (options.length > 1) {
    return scopeDenied('此仓存在多个可用基线；开发计划须明确选择一个版本。');
  }
  return options[0] ?? repo.baselineCommit;
}

export function createWorkbenchHost(options: WorkbenchHostOptions) {
  const services = new Map<string, number>(
    [REPO_TASK, REPO_TASK_COMMIT, REPO_INTEGRATE, VERIFICATION_RUN].map(({ id, major }) => [
      id,
      major,
    ])
  );
  if (options.inspectDelivery) services.set(DELIVERY_INSPECT.id, DELIVERY_INSPECT.major);
  if (options.authorDraft) services.set(AUTHORING_DRAFT.id, AUTHORING_DRAFT.major);

  const jobs = createWorkbenchJobs({
    directory: options.directory,
    cancel: (workspace) =>
      workspace.provenance === 'engine-private'
        ? Promise.resolve()
        : options.task.cancel(workspace),
    reconcile: async (id, service, workspace, serviceMajor) => {
      if (
        service === REPO_TASK.id &&
        serviceMajor === REPO_TASK.major &&
        workspace.conversationId &&
        (await options.task.confirmDispatch?.(workspace, namedUuid('prompt', id)))
      ) {
        return {
          kind: 'task',
          taskId: workspace.taskId,
          conversationId: workspace.conversationId,
          workspaceId: workspace.workspaceId,
        };
      }
      return undefined;
    },
    onSettled: options.onJobSettled,
    onWorkspaceChanged: options.onWorkspaceChanged,
    run: async ({ id, request, signal, rememberWorkspace }) => {
      const { context, service } = request;
      const allocatedWorkspace = async (
        repo: WorkbenchRepository,
        baselineCommit: string,
        title: string,
        conversationId?: string,
        integration = false
      ) => {
        await assertCommit(repo.path, baselineCommit);
        const taskId = namedUuid('task', id);
        const branch = 'ply/workbench/' + id;
        const isPrivate = integration && !!options.allocateIntegration;
        const allocate = isPrivate
          ? (options.allocateIntegration ?? options.task.allocate)
          : options.task.allocate;
        const checkout = await allocate({
          repository: repo,
          baselineCommit,
          branch,
          id: taskId,
          title,
          signal,
        });
        const workspace: AttemptWorkspace = {
          ...checkout,
          taskId,
          requirementId: context.requirementId,
          attemptId: context.attemptId,
          nodeId: context.nodeId,
          provenance: isPrivate ? 'engine-private' : 'task-service',
          ...(conversationId ? { conversationId } : {}),
          projectId: repo.projectId,
          repositoryId: repo.repositoryId,
          repositoryPath: repo.path,
          branch,
          baselineCommit,
        };
        await validateWorkspace(workspace, repo, baselineCommit);
        await rememberWorkspace(workspace);
        signal.throwIfAborted();
        return workspace;
      };

      if (service === 'repo.task') {
        const input = repoTaskRequestSchema.parse(request.request);
        if (canonicalJson(input.inputs) !== canonicalJson(context.inputs)) {
          return scopeDenied('派工不能替换已锁定的节点输入。');
        }
        const repo = await resolveRepositoryFor(context, input.repositoryId, true);
        const baseline = selectBaseline(
          await readBoundCommits(request, 'base'),
          repo,
          input.baselineCommit
        );
        const modules = safeModulePaths(input.modulePaths);
        const conversationId = namedUuid('conversation', id);
        const workspace = await allocatedWorkspace(
          repo,
          baseline,
          input.goal.trim().slice(0, 180),
          conversationId
        );
        try {
          for (const module of modules) await assertInCheckout(workspace.path, module);
          const artifacts = await Promise.all(
            Object.values(context.inputs)
              .flat()
              .map(async (ref) => ({
                kind: ref.kind,
                id: ref.id,
                revision: ref.revision,
                value: await request.read(ref),
              }))
          );
          await options.task.dispatch({
            workspace,
            conversationId,
            promptId: namedUuid('prompt', id),
            execution: input.execution,
            signal,
            prompt: [
              input.goal,
              '此次开发只在当前任务工作树中进行。不要切换到其他需求、工作树或推送远端。',
              modules.length ? '本任务模块：' + modules.join(', ') : '本任务以仓库根目录为范围。',
              '请创建提交并在回复中列出完整提交 SHA、运行的验证和未解决事项；回复结束不等于交付。',
              '固定基线：' + baseline,
              ...(artifacts.length
                ? ['锁定的上游制品（仅供参考）：', JSON.stringify(artifacts).slice(0, 96_000)]
                : []),
            ].join('\n\n'),
          });
        } catch (error) {
          if (!(error instanceof PluginError && error.code === 'DISPATCH_UNKNOWN')) {
            await options.task.release?.(workspace);
          }
          throw error;
        }
        return {
          kind: 'task',
          taskId: workspace.taskId,
          conversationId,
          workspaceId: workspace.workspaceId,
        };
      }

      if (service === REPO_TASK_COMMIT.id) {
        const { repositoryId, commit, taskId } = repoTaskCommitRequestSchema.parse(request.request);
        const repo = await resolveRepositoryFor(context, repositoryId, true);
        const job = await findAttemptWorkspace(context, taskId);
        const workspace = job?.workspace;
        if (job?.service !== REPO_TASK.id || !workspace || workspace.repositoryId !== repositoryId)
          return scopeDenied('提交必须属于本轮开发任务。');
        await assertCommit(repo.path, commit);
        await validateWorkspace(workspace, repo, commit);
        if (!(await isAncestor(workspace.path, workspace.baselineCommit, commit, signal))) {
          return scopeDenied('交付提交不是本轮工作树基线的后代。');
        }
        signal.throwIfAborted();
        await retainCommit({
          requirementId: context.requirementId,
          repositoryPath: repo.path,
          commit,
        });
        await options.task.release?.(workspace);
        return { kind: 'validated' };
      }

      if (service === 'repo.integrate') {
        const input = repoIntegrateRequestSchema.parse(request.request);
        const repo = await resolveRepositoryFor(context, input.repositoryId, true);
        const bound = await readBoundCommits(request);
        if (
          input.candidates.some(
            (candidate) =>
              candidate.repositoryId !== repo.repositoryId ||
              !bound.some((item) => sameCommit(item, candidate))
          )
        ) {
          return scopeDenied('整合只能合并本仓已绑定的任务提交。');
        }
        const baseline = selectBaseline(
          await readBoundCommits(request, 'base'),
          repo,
          input.baselineCommit
        );
        for (const { commit } of input.candidates) {
          await assertCommit(repo.path, commit);
          if (!(await isAncestor(repo.path, baseline, commit, signal))) {
            return scopeDenied('任务交付并非基于此轮整合基线。');
          }
        }
        const workspace = await allocatedWorkspace(repo, baseline, '同仓整合 · ' + context.nodeId);
        const git = workspaceGit(workspace.path);
        for (const { commit } of input.candidates) {
          signal.throwIfAborted();
          try {
            await git(['merge', '--no-edit', commit], signal);
          } catch (error) {
            signal.throwIfAborted();
            if (
              !(error instanceof ExecError) ||
              error.exitCode !== 1 ||
              !(await git(['ls-files', '-u'], signal))
            )
              throw error;
            if (workspace.provenance === 'engine-private') {
              // Mark as exposed durably before telling the owner where to edit.
              await rememberWorkspace({ ...workspace, exposed: true });
            }
            return {
              kind: 'conflict',
              message: '整合冲突，已保留独立整合工作树。',
              taskId: workspace.taskId,
              ...(workspace.provenance === 'engine-private'
                ? { workspacePath: workspace.path }
                : {}),
            };
          }
        }
        const commit = await git(['rev-parse', '--verify', 'HEAD^{commit}'], signal);
        await retainCommit({
          requirementId: context.requirementId,
          repositoryPath: repo.path,
          commit,
        });
        return {
          kind: 'integrated',
          candidate: { repositoryId: repo.repositoryId, commit },
          taskId: workspace.taskId,
        };
      }

      if (service === 'verification.run') {
        const input = verificationRequestSchema.parse(request.request);
        const candidatesById = new Map(
          input.candidates.map((candidate) => [candidate.repositoryId, candidate])
        );
        // Only the approved candidates or results that were actually checked by
        // the delivery service are eligible (never a caller-supplied target HEAD).
        const inspected = (await jobs.readRecords(context))
          .filter(
            (record) => record.service === 'delivery.inspect' && record.status === 'completed'
          )
          .map((record) => deliveryInspectionSchema.safeParse(record.result))
          .flatMap((result) => (result.success ? result.data.repositories : []));
        const inspectedActual = inspected.flatMap((entry) =>
          entry.status === 'merged' &&
          entry.actualCommit &&
          entry.actualCommit !== entry.signedCommit
            ? [{ repositoryId: entry.repositoryId, commit: entry.actualCommit }]
            : []
        );
        const changedRepositories = new Set(
          inspectedActual.map(({ repositoryId }) => repositoryId)
        );
        const archiveVerification =
          context.repositoryId === undefined && changedRepositories.size > 0;
        if (
          candidatesById.size !== input.candidates.length ||
          (input.scope === 'bundle' &&
            (context.repositoryIds.length !== candidatesById.size ||
              context.repositoryIds.some((repositoryId) => !candidatesById.has(repositoryId)))) ||
          (input.scope === 'repository' &&
            (input.candidates.length !== 1 ||
              (context.repositoryId !== input.candidates[0].repositoryId &&
                !(
                  archiveVerification &&
                  inspectedActual.some((item) => sameCommit(item, input.candidates[0]))
                ))))
        )
          return scopeDenied('验证需每仓一份固定候选，且不能跨越本轮仓库范围。');
        const repositories = await Promise.all(
          input.candidates.map(async ({ repositoryId, commit }) => {
            const repo = await resolveRepositoryFor(context, repositoryId);
            await assertCommit(repo.path, commit);
            return repo;
          })
        );
        const known = await readBoundCommits(request);
        let verificationWorkspace: AttemptWorkspace | undefined;
        if (input.taskId) {
          if (input.scope !== 'repository') return scopeDenied('不能以单仓任务授权跨仓验证。');
          const [repo] = repositories;
          const workspaceJob = await findAttemptWorkspace(context, input.taskId);
          const workspace = workspaceJob?.workspace;
          if (!workspace || workspace.repositoryId !== repo.repositoryId)
            return scopeDenied('验证任务不属于本轮。');
          verificationWorkspace = workspace;
          const { commit } = input.candidates[0];
          await validateWorkspace(workspace, repo, commit);
          if (!(await isAncestor(workspace.path, workspace.baselineCommit, commit, signal))) {
            return scopeDenied('交付提交不是本轮工作树基线的后代。');
          }
          if (workspaceJob?.service === 'repo.integrate') {
            const original = await readBoundCommits(request, 'candidates');
            if (
              original.length < 2 ||
              !input.sources ||
              input.sources.length !== original.length ||
              original.some(
                (item) =>
                  item.repositoryId !== repo.repositoryId ||
                  !input.sources?.some((source) => sameCommit(item, source))
              )
            ) {
              return scopeDenied('整合验证缺少最初锁定的同仓提交。');
            }
            for (const source of original) {
              if (!(await isAncestor(workspace.path, source.commit, commit, signal))) {
                return scopeDenied('解决冲突后的提交必须包含所有原始输入提交。');
              }
            }
          }
          await retainCommit({
            requirementId: context.requirementId,
            repositoryPath: repo.path,
            commit,
          });
          known.push({ repositoryId: repo.repositoryId, commit });
        }
        known.push(...inspectedActual);
        if (
          input.candidates.some((item) => !known.some((candidate) => sameCommit(item, candidate)))
        ) {
          return scopeDenied('验证只能使用已绑定候选、当前任务提交或已核对的实际合入结果。');
        }
        const expectedScenarios = [];
        for (const ref of Object.values(context.inputs).flat()) {
          if (ref.kind === 'test.plan')
            expectedScenarios.push(...testPlanSchema.parse(await request.read(ref)).scenarios);
        }
        const seen = new Set<string>();
        for (const scenario of input.scenarios) {
          if (
            seen.has(scenario.id) ||
            scenario.scope !== input.scope ||
            scenario.repositoryIds.some((repositoryId) => !candidatesById.has(repositoryId)) ||
            !expectedScenarios.some(
              (expected) => canonicalJson(expected) === canonicalJson(scenario)
            )
          ) {
            return scopeDenied('验证场景必须来自本轮绑定的固定测试方案，且范围与候选一致。');
          }
          seen.add(scenario.id);
        }
        const applicable = expectedScenarios.filter(
          (scenario) =>
            scenario.scope === input.scope &&
            scenario.method === 'automatic' &&
            scenario.repositoryIds.every((id) => candidatesById.has(id)) &&
            (!archiveVerification ||
              scenario.repositoryIds.some((id) => changedRepositories.has(id)))
        );
        if (applicable.some((scenario) => !seen.has(scenario.id))) {
          return scopeDenied('不能从锁定测试方案中省略适用的自动验证场景。');
        }
        try {
          return await (options.verify ?? runFixedVerification)(input, repositories, signal);
        } finally {
          if (verificationWorkspace) await options.task.release?.(verificationWorkspace);
        }
      }

      if (service === 'delivery.inspect' && options.inspectDelivery) {
        const input = deliveryInspectRequestSchema.parse(request.request);
        const bound = await readBoundCommits(request);
        if (
          input.candidates.some(
            (item) =>
              !context.repositoryIds.includes(item.repositoryId) ||
              !bound.some((candidate) => sameCommit(candidate, item))
          )
        ) {
          return scopeDenied('归档核对不能替换已锁定的交付版本。');
        }
        return options.inspectDelivery(request);
      }

      if (service === 'authoring.draft' && options.authorDraft) {
        return options.authorDraft(request, signal, id);
      }
      return scopeDenied('当前客户端未注册此宿主服务。');
    },
  });
  async function findAttemptWorkspace(context: AttemptContext, taskId: string) {
    const entries = await jobs.readRecords(context);
    return entries.find((entry) => {
      const result = entry.result;
      return (
        entry.workspace?.taskId === taskId &&
        entry.status === 'completed' &&
        result &&
        typeof result === 'object' &&
        !Array.isArray(result) &&
        ((entry.service === 'repo.task' && result.kind === 'task') ||
          (entry.service === 'repo.integrate' &&
            (result.kind === 'integrated' || result.kind === 'conflict')))
      );
    });
  }

  async function resolveRepositoryFor(
    context: AttemptContext,
    repositoryId: string,
    exact = false
  ) {
    if (
      !context.repositoryIds.includes(repositoryId) ||
      (exact && context.repositoryId !== repositoryId)
    ) {
      return scopeDenied('本轮无权访问此仓库。');
    }
    const repo = await options.resolveRepository(context.requirementId, repositoryId);
    if (!repo || repo.repositoryId !== repositoryId)
      return scopeDenied('找不到此需求绑定的本地仓库。');
    return { ...repo, path: await resolveRepository(repo.path) };
  }

  function assertServiceVersion(request: HostRequest) {
    const major = request.serviceMajor ?? 1;
    if (services.get(request.service) !== major) {
      throw new PluginError('MISSING_SERVICE', `宿主不支持作业能力：${request.service}@${major}`);
    }
  }

  const host: EngineHost = {
    services,
    start(request) {
      assertServiceVersion(request);
      return jobs.start(request);
    },
    recover(request) {
      assertServiceVersion(request);
      return jobs.recover(request);
    },
    readJob: jobs.readJob,
    cancel: jobs.cancel,
  };
  return {
    ...host,
    readAttemptWorkspaces: jobs.workspaces,
    async canDeletePrivateWorkspace(workspace: AttemptWorkspace): Promise<boolean> {
      if (workspace.provenance !== 'engine-private') return false;
      const records = await jobs.readRecords(workspace);
      return records.some(
        (record) =>
          record.service === REPO_INTEGRATE.id &&
          (record.status === 'completed' || record.status === 'cancelled') &&
          record.workspace !== undefined &&
          canonicalJson(record.workspace) === canonicalJson(workspace)
      );
    },
    async canRetireWorkspace(workspace: AttemptWorkspace): Promise<boolean> {
      if (workspace.provenance !== 'engine-private' || workspace.exposed) return false;
      const records = await jobs.readRecords(workspace);
      return records.some(
        (record) =>
          record.service === 'repo.integrate' &&
          (record.status === 'completed' || record.status === 'cancelled') &&
          record.workspace !== undefined &&
          canonicalJson(record.workspace) === canonicalJson(workspace) &&
          record.result !== undefined &&
          record.result !== null &&
          typeof record.result === 'object' &&
          !Array.isArray(record.result) &&
          record.result.kind === 'integrated'
      );
    },
    dispose: jobs.dispose,
  };
}

async function validateWorkspace(
  workspace: AttemptWorkspace,
  repo: WorkbenchRepository,
  exactHead: string
) {
  const checkout = await resolveRepository(workspace.path);
  if (
    checkout === repo.path ||
    (await resolveRepositoryIdentity(checkout)) !== (await resolveRepositoryIdentity(repo.path))
  ) {
    return scopeDenied('作业工作树不属于本轮绑定仓库。');
  }
  const git = workspaceGit(checkout);
  if (
    (await git(['symbolic-ref', 'HEAD'])) !== 'refs/heads/' + workspace.branch ||
    (await git(['rev-parse', '--verify', 'HEAD^{commit}'])) !== exactHead ||
    (await git(['ls-files', '-u'])) !== ''
  ) {
    return scopeDenied('作业工作树的分支或实际提交不匹配。');
  }
}

async function isAncestor(path: string, baseline: string, commit: string, signal: AbortSignal) {
  try {
    await workspaceGit(path)(['merge-base', '--is-ancestor', baseline, commit], signal);
    return true;
  } catch (error) {
    if (error instanceof ExecError && error.exitCode === 1) return false;
    throw error;
  }
}
