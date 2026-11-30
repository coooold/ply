import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { LOCAL_HOST_REF } from '@ply/core/primitives/host/api';
import {
  acceptsProviderValue,
  sessionStateSchema,
  type TranscriptTurn,
} from '@ply/core/runtimes/acp/api/client';
import type { HostRuntimesClient, RuntimeBroker } from '@ply/core/services/runtime-broker/api';
import { createScope, type Scope } from '@ply/shared/concurrency';
import { ReplicaState } from '@ply/wire/live';
import { WireError } from '@ply/wire/rpc';
import { observe } from '@ply/wire/state';
import { and, eq, isNull } from 'drizzle-orm';
import { createConversationRegistry } from '@core/features/conversations/api/node/registry';
import type { ProjectAttachmentManager } from '@core/features/projects/api/node/project-attachment-manager';
import { getSkillHubContext } from '@core/features/skills/api/node/skill-hub-context';
import type { TaskService } from '@core/features/tasks/api/node/task-service';
import type { TaskSessionLaunchContextResolver } from '@core/features/tasks/api/node/task-session-launch-context';
import { createWorkspaceRegistry } from '@core/features/workspaces/api/node/registry';
import type { WorkspaceIdentityService } from '@core/features/workspaces/api/node/workspace-identity-service';
import type { Conversation, CreateConversationParams } from '@core/primitives/conversations/api';
import { workflowExecutionSchema } from '@core/primitives/requirements/api/definition';
import type { AppDb } from '@core/services/app-db/node/db';
import { projects, tasks } from '@core/services/app-db/node/schema';
import { executionOptions, type AgentExecution } from '../../api/model';
import { PluginError } from '../../api/plugins/protocol';
import { createAttemptTranscriptStore, type TranscriptPage } from './attempt-transcript';
import { resolveRepository, workspaceGit } from './git';
import type { AttemptWorkspace } from './jobs';
import {
  createWorkbenchHost,
  type WorkbenchHostOptions,
  type WorkbenchRepository,
  type WorkbenchTaskPort,
} from './workbench-host';

export type DesktopWorkbenchHostOptions = Omit<WorkbenchHostOptions, 'task' | 'verify'> & {
  db: AppDb;
  projects: Pick<ProjectAttachmentManager, 'track'>;
  runtimes: RuntimeBroker;
  taskService: Pick<TaskService, 'createTask' | 'provisionWorkspace' | 'teardown'>;
  sessionLaunchContexts: Pick<TaskSessionLaunchContextResolver, 'resolve'>;
  workspaceIdentity: Pick<WorkspaceIdentityService, 'resolve'>;
  createConversation(params: CreateConversationParams): Promise<Conversation>;
  resolveExecution?: (projectId: string) => AgentExecution | Promise<AgentExecution>;
  getProviderEnv?: (providerId: string) => Promise<Record<string, string> | undefined>;
};

function need<T>(
  result: { success: true; data: T } | { success: false; error: unknown },
  message: string
): T {
  if (!result.success) throw new Error(message, { cause: result.error });
  return result.data;
}

export function createDesktopWorkbenchHost(options: DesktopWorkbenchHostOptions) {
  const task = createDesktopTaskPort(options);
  const host = createWorkbenchHost({ ...options, task });
  return {
    ...host,
    readAttemptTranscript: task.readAttemptTranscript,
    async dispose() {
      try {
        await host.dispose();
      } finally {
        await task.dispose();
      }
    },
  };
}

function createDesktopTaskPort(options: DesktopWorkbenchHostOptions): WorkbenchTaskPort & {
  readAttemptTranscript(workspace: AttemptWorkspace, before?: number): Promise<TranscriptPage>;
  dispose(): Promise<void>;
} {
  const { db, runtimes, sessionLaunchContexts, taskService, workspaceIdentity } = options;

  const leases = new Map<string, Scope>();
  const transcripts = createAttemptTranscriptStore(join(options.directory, 'transcripts'));

  function ownsConversation(workspace: AttemptWorkspace): boolean {
    if (!workspace.conversationId || workspace.provenance !== 'task-service') return false;
    const row = createConversationRegistry(db).getLive(workspace.conversationId);
    return (
      row?.taskId === workspace.taskId &&
      row.projectId === workspace.projectId &&
      row.location === 'local' &&
      row.type === 'acp' &&
      !row.deletionTombstone
    );
  }

  async function captureCurrent(workspace: AttemptWorkspace, acp?: HostRuntimesClient['acp']) {
    try {
      if (!workspace.conversationId || !ownsConversation(workspace)) return;
      const runtime =
        acp ?? need(await runtimes.client(LOCAL_HOST_REF), '本地 ACP 运行时不可用。').acp;
      const key = { conversationId: workspace.conversationId };
      // As opposed to the committed transcript, a live snapshot has no call timeout.
      // Use a short bounded wait; without it we can still capture committed messages.
      const deadline = new AbortController();
      const current = await Promise.race([
        runtime.session
          .state(key, 'state')
          .snapshot()
          .then(({ data }) => data.transcript?.activeTurn),
        sleep(1500, undefined, { signal: deadline.signal }),
      ])
        .catch(() => undefined)
        .finally(() => deadline.abort());
      if (ownsConversation(workspace))
        await transcripts.capture(workspace, runtime, current ?? undefined, () =>
          ownsConversation(workspace)
        );
    } catch {
      // Missing history must not prevent session cancellation or erase previous evidence.
    }
  }

  const historyObservers = new Set<string>();
  function watchTranscript(workspace: AttemptWorkspace, acp: HostRuntimesClient['acp']) {
    try {
      if (!workspace.conversationId || historyObservers.has(workspace.taskId)) return;
      const scope = leases.get(workspace.taskId);
      if (!scope || !ownsConversation(workspace)) return;
      let captured = '';
      let requested = '';
      let pending = false;
      const flush = async () => {
        if (pending) return;
        pending = true;
        try {
          while (!scope.signal.aborted && requested !== captured) {
            captured = requested;
            if (!ownsConversation(workspace)) return;
            await transcripts
              .capture(workspace, acp, undefined, () => ownsConversation(workspace))
              .catch(() => undefined);
          }
        } finally {
          pending = false;
        }
      };
      const replica = new ReplicaState(
        acp.session.state({ conversationId: workspace.conversationId }, 'state'),
        {
          schema: sessionStateSchema.optional(),
          onChange(state) {
            const transcript = state?.transcript;
            if (transcript?.lastCommittedTurnSeq == null) return;
            requested = JSON.stringify([
              transcript.generation,
              transcript.historyRevision,
              transcript.lastCommittedTurnSeq,
            ]);
            void flush().catch(() => undefined);
          },
        }
      );
      historyObservers.add(workspace.taskId);
      scope.add(async () => {
        historyObservers.delete(workspace.taskId);
        await replica.dispose();
      });
      void replica.ready
        .catch(async () => {
          historyObservers.delete(workspace.taskId);
          await replica.dispose();
        })
        .catch(() => undefined);
    } catch {
      // A projection attachment failure is not a dispatch failure; never re-send.
    }
  }

  async function releaseTask(taskId: string) {
    const scope = leases.get(taskId);
    if (!scope) return;
    leases.delete(taskId);
    await scope.dispose();
  }

  async function attachTask(taskId: string, projectId: string, signal?: AbortSignal) {
    if (leases.has(taskId)) return;
    const scope = createScope({ label: 'requirement-workbench:' + taskId });
    leases.set(taskId, scope);
    try {
      const state = options.projects.track(projectId, scope);
      const waiting = scope.child('waiting');
      try {
        const deadline = signal
          ? AbortSignal.any([signal, AbortSignal.timeout(30_000)])
          : AbortSignal.timeout(30_000);
        await new Promise<void>((resolve, reject) => {
          const onAbort = () => reject(new Error('项目尚未完成本地挂载，请检查项目路径。'));
          if (deadline.aborted) return onAbort();
          deadline.addEventListener('abort', onAbort, { once: true });
          waiting.add(() => deadline.removeEventListener('abort', onAbort));
          observe(
            state,
            ({ value }) => {
              if (value.kind === 'attached') resolve();
              else if (value.kind === 'absent' && value.lastFailure)
                reject(new Error('无法挂载此需求所需的本地项目：' + value.lastFailure.type));
            },
            { scope: waiting }
          );
        });
      } finally {
        await waiting.dispose();
      }
    } catch (error) {
      await releaseTask(taskId);
      throw error;
    }
  }

  async function assertLocalBinding(repository: WorkbenchRepository) {
    const project = db
      .select({ repositoryId: projects.repositoryWorkspaceId })
      .from(projects)
      .where(and(eq(projects.id, repository.projectId), isNull(projects.deletedAt)))
      .get();
    if (project?.repositoryId !== repository.repositoryId) {
      throw new PluginError('SCOPE_DENIED', '项目已不再连接需求绑定的仓库。');
    }
    const row = createWorkspaceRegistry(db).getLive(repository.repositoryId);
    if (
      !row?.path ||
      row.kind !== 'repository' ||
      row.location !== 'local' ||
      (await resolveRepository(row.path)) !== repository.path
    ) {
      throw new PluginError('SCOPE_DENIED', '项目绑定不是可用的本地 Git 仓库。');
    }
  }

  const taskRow = (id: string) => db.select().from(tasks).where(eq(tasks.id, id)).get();
  function assertOwnTask(
    id: string,
    repository: WorkbenchRepository,
    branch: string,
    baselineCommit: string
  ) {
    const task = taskRow(id);
    const workspace = task?.workspaceId
      ? createWorkspaceRegistry(db).getLive(task.workspaceId)
      : undefined;
    const git = workspace?.config?.git;
    if (
      !task ||
      task.projectId !== repository.projectId ||
      task.type !== 'task' ||
      task.deletedAt ||
      task.archivedAt ||
      !workspace ||
      workspace.location !== 'local' ||
      workspace.parentId !== repository.repositoryId ||
      workspace.kind !== 'worktree' ||
      git?.kind !== 'create-branch' ||
      git.branchName !== branch ||
      git.fromBranch.type !== 'local' ||
      git.fromBranch.branch !== baselineCommit
    ) {
      throw new PluginError('SCOPE_DENIED', '派工任务不属于本轮的独立工作树。');
    }
    return workspace.id;
  }

  return {
    async allocate({ repository, id, title, branch, baselineCommit, signal }) {
      signal.throwIfAborted();
      await assertLocalBinding(repository);
      await attachTask(id, repository.projectId, signal);
      try {
        if (!taskRow(id)) {
          // A branch from outside the workbench must never be adopted. If the task
          // was created during this operation its deterministic mirror already exists.
          const branches = await workspaceGit(repository.path)([
            'for-each-ref',
            '--format=%(refname)',
            'refs/heads/' + branch,
          ]);
          if (branches)
            throw new PluginError('SCOPE_DENIED', '派工目标分支已被占用，未复用现有分支。');
          need(
            await taskService.createTask({
              id,
              projectId: repository.projectId,
              taskConfig: { version: '1', name: title },
              workspaceConfig: {
                version: '2',
                git: {
                  kind: 'create-branch',
                  branchName: branch,
                  fromBranch: { type: 'local', branch: baselineCommit },
                  pushBranch: false,
                },
                workspace: { kind: 'new-worktree' },
              },
            }),
            '无法创建项目任务或分配独立工作树。'
          );
        }
        const workspaceId = assertOwnTask(id, repository, branch, baselineCommit);
        // Once admitted, the registry may already be preparing this worktree. Wait
        // for its actual result so cancellation can retain and stop a known task.
        const result = need(await taskService.provisionWorkspace(id), '无法激活本轮工作树。');
        const identity = await workspaceIdentity.resolve(workspaceId);
        if (
          result.workspaceId !== workspaceId ||
          !identity ||
          identity.host.type !== 'local' ||
          identity.projectId !== repository.projectId ||
          (await resolveRepository(identity.path)) !== (await resolveRepository(result.path))
        ) {
          throw new PluginError('SCOPE_DENIED', '已激活工作树不属于本轮任务。');
        }
        return { workspaceId, path: identity.path };
      } catch (error) {
        await releaseTask(id);
        throw error;
      }
    },

    async dispatch({ workspace, conversationId, promptId, prompt, execution, signal }) {
      const { taskId, projectId, workspaceId } = workspace;
      signal.throwIfAborted();
      const profile =
        execution === undefined
          ? await (options.resolveExecution?.(projectId) ?? { provider: 'codex' })
          : workflowExecutionSchema.parse(execution);
      // Only this provider has an observed, workspace-bounded write mode. A
      // provider's unrestricted or merely auto-edit permission is not equivalent.
      if (profile.provider !== 'codex')
        throw new PluginError('SCOPE_DENIED', '自动单仓派工目前要求 Codex 工作区写入模式。');
      const configure = { ...executionOptions(profile), mode: 'agent' };
      const registry = createConversationRegistry(db);
      if (registry.getLive(conversationId)) {
        throw new PluginError('DISPATCH_UNKNOWN', '会话已存在，已暂停核对而非重复发送提示。');
      }
      const conversation = await options
        .createConversation({
          id: conversationId,
          taskId,
          projectId,
          provider: profile.provider,
          title: '需求开发',
          options: configure,
          isInitialConversation: true,
        })
        .catch((error: unknown) => {
          if (error instanceof WireError && error.delivery !== 'not-sent') {
            throw new PluginError('DISPATCH_UNKNOWN', '无法确认会话是否已经注册；不会重复投递。');
          }
          throw error;
        });
      if (conversation.id !== conversationId || conversation.taskId !== taskId) {
        throw new PluginError('SCOPE_DENIED', '会话未关联到当前任务。');
      }
      const launch = need(
        await sessionLaunchContexts.resolve({ projectId, taskId, workspaceId }),
        '无法读取任务会话设置。'
      );
      if (
        launch.workspace.host.type !== 'local' ||
        launch.workspace.workspaceId !== workspaceId ||
        (await resolveRepository(launch.workspace.path)) !==
          (await resolveRepository(workspace.path))
      ) {
        throw new PluginError('SCOPE_DENIED', '会话运行范围与本轮工作树不符。');
      }
      const client = need(await runtimes.client(LOCAL_HOST_REF), '本地 ACP 运行时不可用。');
      const key = { conversationId };
      const env = { ...(await options.getProviderEnv?.(profile.provider)), ...launch.env };
      // Do not pass settings that can override the bounded ACP mode.
      delete env.CODEX_SANDBOX_MODE;
      delete env.CODEX_APPROVAL_POLICY;
      const call = { signal, timeoutMs: 60_000 };
      try {
        need(
          await client.acp.startSession(
            {
              ...key,
              cwd: workspace.path,
              sessionId: null,
              providerId: profile.provider,
              mode: 'fresh',
              options: configure,
              env,
              skillHubContext: getSkillHubContext(profile.provider) ?? null,
            },
            call
          ),
          '无法启动单仓开发会话。'
        );
        const { data: config } = await client.acp.session.state(key, 'config').snapshot();
        const mode = config.options?.find((item) => item.id === 'mode' && item.category === 'mode');
        if (!mode || mode.currentValue !== 'agent' || !acceptsProviderValue(mode, 'agent')) {
          throw new PluginError('SCOPE_DENIED', '未能确认 Codex 的工作区写入模式，未发送任务。');
        }
        signal.throwIfAborted();
        try {
          need(
            await client.acp.sendPrompt(
              {
                ...key,
                promptId,
                prompt: { text: prompt },
                skillHubContext: getSkillHubContext(profile.provider) ?? null,
              },
              call
            ),
            '派工提示未被接受。'
          );
          watchTranscript(workspace, client.acp);
        } catch (error) {
          if (error instanceof WireError && error.delivery !== 'not-sent') {
            throw new PluginError(
              'DISPATCH_UNKNOWN',
              '会话已建立，但无法确认派工提示是否已送达；不会重复发送。'
            );
          }
          throw error;
        }
      } catch (error) {
        if (!(error instanceof PluginError && error.code === 'DISPATCH_UNKNOWN')) {
          await client.acp.terminate(key, { timeoutMs: 15_000 }).catch(() => undefined);
        }
        throw error;
      }
    },

    async confirmDispatch(workspace, promptId) {
      if (!workspace.conversationId) return false;
      const row = createConversationRegistry(db).getLive(workspace.conversationId);
      if (
        !row ||
        row.projectId !== workspace.projectId ||
        row.taskId !== workspace.taskId ||
        taskRow(workspace.taskId)?.workspaceId !== workspace.workspaceId
      )
        return false;
      try {
        const client = need(await runtimes.client(LOCAL_HOST_REF), '本地 ACP 运行时不可用。');
        const key = { conversationId: workspace.conversationId };
        const containsPrompt = (turn: TranscriptTurn | null | undefined) =>
          turn?.items.some(
            (item) => item.kind === 'message' && item.role === 'user' && item.promptId === promptId
          );
        const { data: state } = await client.acp.session.state(key, 'state').snapshot();
        if (
          containsPrompt(state.transcript?.activeTurn) ||
          state.queuedPrompts.some((prompt) => prompt.id === promptId)
        ) {
          await attachTask(workspace.taskId, workspace.projectId);
          watchTranscript(workspace, client.acp);
          return true;
        }
        let cursor: number | undefined;
        for (let count = 0; count < 8; count++) {
          const page = await client.acp.loadHistory(
            { ...key, before: cursor, limit: 50 },
            { timeoutMs: 5000 }
          );
          if (!page.success || page.data.kind === 'unavailable') return false;
          if (page.data.turns.some(containsPrompt)) {
            await attachTask(workspace.taskId, workspace.projectId);
            watchTranscript(workspace, client.acp);
            return true;
          }
          if (
            page.data.nextCursor === null ||
            (cursor !== undefined && page.data.nextCursor >= cursor)
          )
            return false;
          cursor = page.data.nextCursor;
        }
        return false;
      } catch {
        return false;
      }
    },

    async cancel(workspace) {
      if (workspace.provenance !== 'task-service') return;
      await attachTask(workspace.taskId, workspace.projectId);
      try {
        const task = taskRow(workspace.taskId);
        if (
          !task ||
          task.projectId !== workspace.projectId ||
          task.workspaceId !== workspace.workspaceId
        ) {
          throw new PluginError('RECONCILIATION_REQUIRED', '无法核对本轮任务与工作树的关联。');
        }
        if (workspace.conversationId) {
          const live = createConversationRegistry(db).getLive(workspace.conversationId);
          if (live?.taskId === task.id && live.projectId === task.projectId) {
            const client = need(
              await runtimes.client(LOCAL_HOST_REF),
              '无法连接本地 ACP 运行时来停止会话。'
            );
            const key = { conversationId: workspace.conversationId };
            // Stop generation before collecting the last projection. Termination
            // remains the definitive stop and may succeed if there is no active turn.
            await client.acp.cancelTurn(key, { timeoutMs: 1500 }).catch(() => undefined);
            await captureCurrent(workspace, client.acp);
            need(
              await client.acp.terminate(key, { timeoutMs: 15_000 }),
              '无法确认需求会话已停止。'
            );
          } else if (live) {
            throw new PluginError('SCOPE_DENIED', '不能停止已链接到其他任务的会话。');
          }
        }
        need(
          await taskService.teardown(workspace.projectId, workspace.taskId),
          '无法确认任务运行已停止。'
        );
      } finally {
        await releaseTask(workspace.taskId);
      }
    },
    async release(workspace) {
      await captureCurrent(workspace);
      await releaseTask(workspace.taskId);
    },

    async readAttemptTranscript(workspace, before) {
      const saved = await transcripts.read(workspace, before);
      if (saved.kind === 'available' || before !== undefined) return saved;
      await captureCurrent(workspace);
      return transcripts.read(workspace);
    },
    async dispose() {
      await Promise.allSettled([...leases.keys()].map(releaseTask));
    },
  };
}
