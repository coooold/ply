import { formatHostRef } from '@ply/core/primitives/host/api';
import {
  LOCAL_HOST_REF,
  hostRefEquals,
  hostRefFromParts,
  parseHostRef,
  type HostRef,
  type SerializedHostRef,
} from '@ply/core/primitives/host/api';
import { acpErr, providerOptionValuesSchema } from '@ply/core/runtimes/acp/api/client';
import { isSupportedAgentProviderId } from '@ply/plugins/agents/types';
import { err, ok, type Result } from '@ply/shared';
import { createKeyedLanes } from '@ply/shared/concurrency';
import type { LiveSource } from '@ply/wire/rpc';
import { createController, type CallMeta, type Controller } from '@ply/wire/rpc';
import { and, eq, isNull } from 'drizzle-orm';
import { conversationRegistryTable as conversations } from '@core/features/conversations/api/node/registry';
import { createConversationOperations } from '@core/features/conversations/node/controller';
import type { ProjectAttachmentError } from '@core/features/projects/api';
import {
  requireAttachedProjectOrThrow,
  withAttachedProject,
} from '@core/features/projects/api/node/attached-project';
import type { ProjectAttachmentManager } from '@core/features/projects/api/node/project-attachment-manager';
import { getSkillHubContext } from '@core/features/skills/api/node/skill-hub-context';
import type { TaskSessionLaunchContextResolver } from '@core/features/tasks/api/node/task-session-launch-context';
import { isProjectRootConversation } from '@core/primitives/conversations/api';
import type { AppDb } from '@core/services/app-db/node/db';
import { projects, tasks } from '@core/services/app-db/node/schema';
import { forwardLiveModel } from '@core/services/runtime-clients/node/forward-live-model';
import { conversationsContract } from '../api';
import {
  throwConversationsRuntimeResolveError,
  type ConversationsAcpStartInput,
  type ConversationsHostRuntimesClient,
  type ConversationsRuntimeBroker,
  type ConversationsRuntimeResolveError as RuntimeResolveError,
} from '../api/runtime-adapter';
import { conversationWireEvents } from './event-host';
import { getProviderSettingsService } from './provider-settings-service';

type ConversationRuntimeTarget = Readonly<{
  conversationId: string;
  projectId: string;
  taskId: string | null;
  conversationType: 'pty' | 'acp';
  providerId: string | null;
  sessionId: string | null;
  workspacePath?: string;
  host: HostRef;
  acpInput?: ConversationsAcpStartInput;
}>;

type WorkspaceIdentityResolver = Readonly<{
  resolve(workspaceId: string): Promise<{ host: HostRef; path: string } | null>;
}>;

export type CreateConversationsWireControllerOptions = Readonly<{
  db: AppDb;
  runtimes: ConversationsRuntimeBroker;
  workspaceIdentity: WorkspaceIdentityResolver;
  resolveTarget?: (conversationId: string) => Promise<ConversationRuntimeTarget>;
  getProviderEnv?: (providerId: string) => Promise<Record<string, string> | undefined>;
  sessionLaunchContexts: Pick<TaskSessionLaunchContextResolver, 'resolve' | 'resolveProjectRoot'>;
  projects: Pick<ProjectAttachmentManager, 'requireAttached'>;
  hostIsReachable: (hostRef: SerializedHostRef) => boolean;
}>;

export function createConversationsWireController(
  options: CreateConversationsWireControllerOptions
): Controller {
  const resolveTarget =
    options.resolveTarget ??
    ((conversationId) =>
      resolveConversationRuntimeTarget(
        conversationId,
        options.workspaceIdentity,
        options.db,
        options.getProviderEnv,
        options.sessionLaunchContexts
      ));
  const configurationChanges = createKeyedLanes();
  const conversationOperations = createConversationOperations({
    db: options.db,
    runtimes: options.runtimes,
    hostIsReachable: options.hostIsReachable,
    workspaceIdentity: options.workspaceIdentity,
  });
  const target = (conversationId: string) => resolveTarget(conversationId);
  const skillHub = (runtimeTarget: ConversationRuntimeTarget) =>
    runtimeTarget.providerId ? (getSkillHubContext(runtimeTarget.providerId) ?? null) : null;
  const run = <T, E>(
    conversationId: string,
    work: (
      client: ConversationsHostRuntimesClient,
      target: ConversationRuntimeTarget
    ) => Promise<Result<T, E>>
  ) => withConversationRuntime(options, target(conversationId), work);

  const acpSessions = forwardLiveModel(conversationsContract.acp.sessions, (key, name) =>
    resolveProjectRuntimeSource(
      options,
      key.projectId,
      Promise.resolve(parseHostRef(key.host)),
      (client) => client.acp.sessions.state(undefined, name).asLiveSource()
    )
  );
  const acpSession = forwardLiveModel(conversationsContract.acp.session, (key, name) =>
    resolveConversationRuntimeSource(options, target(key.conversationId), (client) =>
      client.acp.session.state(key, name).asLiveSource()
    )
  );
  const settings = getProviderSettingsService(options.db);
  return createController(conversationsContract, {
    providerSettings: {
      model: settings.model,
      patch: ({ patch, ...key }) => settings.patch(key, patch),
    },
    attachments: {
      upload: ({ conversationId }, file, meta) =>
        run(conversationId, (client) =>
          client.conversations.attachments.upload({ conversationId }, file, callOptions(meta))
        ),
      download: ({ conversationId, attachmentId }, meta) =>
        openAttachmentDownload(options, target(conversationId), attachmentId, callOptions(meta)),
      delete: ({ conversationId, attachmentId }, meta) =>
        run(conversationId, (client) =>
          client.conversations.attachments.delete(
            { conversationId, attachmentId },
            callOptions(meta)
          )
        ),
    },
    getConversations: () => conversationOperations.getConversations(),
    createConversation: (input) =>
      withAttachedProject(options.projects, input.projectId, async (project) =>
        ok(await conversationOperations.createConversation(input, project))
      ),
    deleteConversation: ({ projectId, taskId, conversationId }) =>
      conversationOperations.deleteConversation(projectId, taskId, conversationId),
    renameConversation: ({ conversationId, name }) =>
      conversationOperations.renameConversation(conversationId, name),
    getConversationsForTask: ({ projectId, taskId }) =>
      conversationOperations.getConversationsForTask(projectId, taskId),
    getConversationsForProject: ({ projectId }) =>
      conversationOperations.getConversationsForProject(projectId),
    getProjectRootConversations: ({ projectId }) =>
      conversationOperations.getProjectRootConversations(projectId),
    markConversationSeen: ({ conversationId }) =>
      conversationOperations.markConversationSeen(conversationId),
    listHostConversations: (scope) => conversationOperations.listHostConversations(scope),
    linkConversationToTask: (input) => conversationOperations.linkConversationToTask(input),
    deleteHostConversation: ({ conversationId }) =>
      conversationOperations.deleteHostConversation(conversationId),
    events: conversationWireEvents,
    acp: {
      setOption: (input, meta) =>
        configurationChanges.run(
          input.conversationId,
          meta.signal ?? new AbortController().signal,
          async () => {
            const runtimeTarget = await target(input.conversationId);
            return withConversationRuntime(
              options,
              Promise.resolve(runtimeTarget),
              async (client): ReturnType<ConversationsHostRuntimesClient['acp']['setOption']> => {
                const records = await client.conversations.records
                  .state(undefined, 'list')
                  .snapshot();
                const record = records.data[input.conversationId];
                if (!record) return acpErr.conversationNotFound(input.conversationId);
                const previous = providerOptionValuesSchema.parse(record.config.options ?? {})[
                  input.configId
                ];
                const persisted = await client.conversations.patchConfig({
                  conversationId: input.conversationId,
                  patch: {},
                  mapPatch: {
                    field: 'options',
                    entries: { [input.configId]: input.value },
                    expected: { [input.configId]: previous },
                  },
                });
                if (!persisted.success)
                  return acpErr.setConfigFailed({
                    name: 'PersistenceError',
                    message: persisted.error.message,
                  });
                if (persisted.data.skippedKeys.includes(input.configId))
                  return acpErr.setConfigFailed({
                    name: 'ConfigurationConflict',
                    message:
                      'This setting changed elsewhere. Select it again to apply your choice.',
                  });
                const restorePreviousOption = async () => {
                  const restored = await client.conversations.patchConfig({
                    conversationId: input.conversationId,
                    patch: {},
                    mapPatch: {
                      field: 'options',
                      entries: { [input.configId]: previous ?? null },
                      expected: { [input.configId]: input.value },
                    },
                  });
                  if (!restored.success)
                    throw new Error(
                      `Could not restore previous conversation setting: ${restored.error.message}`
                    );
                };
                let result: Awaited<ReturnType<typeof client.acp.setOption>>;
                try {
                  result = await client.acp.setOption(input, callOptions(meta));
                } catch (error) {
                  await restorePreviousOption();
                  throw error;
                }
                if (!result.success) {
                  await restorePreviousOption();
                  return result;
                }
                if (runtimeTarget.providerId) {
                  try {
                    await settings.patch(
                      {
                        host: formatHostRef(runtimeTarget.host),
                        providerId: runtimeTarget.providerId,
                      },
                      { transport: 'acp', options: { [input.configId]: input.value } }
                    );
                  } catch (error) {
                    return ok({
                      ...result.data,
                      preferenceSaveError: error instanceof Error ? error.message : String(error),
                    });
                  }
                }
                return result;
              }
            );
          }
        ),
      attach: async ({ conversationId }, meta) => {
        const runtimeTarget = await target(conversationId);
        const input = runtimeTarget.acpInput;
        if (!input) throw missingAcpInputError(runtimeTarget);
        return withConversationRuntime(options, Promise.resolve(runtimeTarget), (client) =>
          client.acp.attach(
            { ...input, skillHubContext: skillHub(runtimeTarget) },
            callOptions(meta)
          )
        );
      },
      startSession: async ({ conversationId, mode }, meta) => {
        const runtimeTarget = await target(conversationId);
        const input = runtimeTarget.acpInput;
        if (!input) throw missingAcpInputError(runtimeTarget);
        return withConversationRuntime(options, Promise.resolve(runtimeTarget), async (client) => {
          const result = await client.acp.startSession(
            { ...input, mode, skillHubContext: skillHub(runtimeTarget) },
            { ...callOptions(meta), timeoutMs: 0 }
          );
          return result;
        });
      },
      loadHistory: (input, meta) =>
        run(input.conversationId, (client) => client.acp.loadHistory(input, callOptions(meta))),
      terminate: (input, meta) =>
        run(input.conversationId, (client) => client.acp.terminate(input, callOptions(meta))),
      sendPrompt: (input, meta) =>
        run(input.conversationId, (client, runtimeTarget) =>
          client.acp.sendPrompt(
            { ...input, skillHubContext: skillHub(runtimeTarget) },
            { ...callOptions(meta), timeoutMs: 0 }
          )
        ),
      editQueuedPrompt: (input, meta) =>
        run(input.conversationId, (client) =>
          client.acp.editQueuedPrompt(input, callOptions(meta))
        ),
      deleteQueuedPrompt: (input, meta) =>
        run(input.conversationId, (client) =>
          client.acp.deleteQueuedPrompt(input, callOptions(meta))
        ),
      changeQueuePromptOrder: (input, meta) =>
        run(input.conversationId, (client) =>
          client.acp.changeQueuePromptOrder(input, callOptions(meta))
        ),
      cancelTurn: (input, meta) =>
        run(input.conversationId, (client) => client.acp.cancelTurn(input, callOptions(meta))),
      resolvePermission: (input, meta) =>
        run(input.conversationId, (client) =>
          client.acp.resolvePermission(input, callOptions(meta))
        ),
      resolveInputRequest: (input, meta) =>
        run(input.conversationId, (client) =>
          client.acp.resolveInputRequest(input, callOptions(meta))
        ),
      exportAcpTranscript: (input, meta) =>
        run(input.conversationId, (client) =>
          client.acp.exportAcpTranscript(input, callOptions(meta))
        ),
      exportRawAcpLog: (input, meta) =>
        run(input.conversationId, (client) => client.acp.exportRawAcpLog(input, callOptions(meta))),
      sessions: acpSessions,
      session: acpSession,
      terminalOutput: async ({ conversationId, terminalId }) =>
        resolveConversationRuntimeSource(options, target(conversationId), (client) =>
          client.acp.terminalOutput.handle({ terminalId }).asLiveSource()
        ),
    },
  });
}

function missingAcpInputError(target: ConversationRuntimeTarget): Error {
  if (target.conversationType === 'acp' && !isSupportedAgentProviderId(target.providerId)) {
    return new Error('此会话使用的 Agent 已不再受支持。请新建 Codex 或 Claude Code 会话。');
  }
  if (target.conversationType === 'acp' && !target.workspacePath) {
    return new Error(
      `Workspace for conversation '${target.conversationId}' is not provisioned yet`
    );
  }
  return new Error(`Conversation '${target.conversationId}' is not an ACP conversation`);
}

async function resolveConversationRuntimeTarget(
  conversationId: string,
  workspaceIdentity: WorkspaceIdentityResolver,
  db: AppDb,
  getProviderEnv: ((providerId: string) => Promise<Record<string, string> | undefined>) | undefined,
  sessionLaunchContexts: Pick<TaskSessionLaunchContextResolver, 'resolve' | 'resolveProjectRoot'>
): Promise<ConversationRuntimeTarget> {
  const [row] = await db
    .select({
      projectId: conversations.projectId,
      taskId: conversations.taskId,
      providerId: conversations.provider,
      sessionId: conversations.providerSessionId,
      config: conversations.config,
      type: conversations.type,
      untrackedAt: conversations.untrackedAt,
      deletionTombstone: conversations.deletionTombstone,
      location: conversations.location,
      sshConnectionId: conversations.sshConnectionId,
      workspacePath: conversations.workspacePath,
      workspaceId: tasks.workspaceId,
    })
    .from(conversations)
    .leftJoin(
      tasks,
      and(eq(tasks.id, conversations.taskId), eq(tasks.projectId, conversations.projectId))
    )
    .where(eq(conversations.id, conversationId))
    .limit(1);
  if (!row) throw new Error(`Conversation '${conversationId}' was not found`);
  if (row.projectId === null || (row.taskId === null && !isProjectRootConversation(row))) {
    // Unlinked host observations and conversations pending deletion have no root runtime target.
    throw new Error(`Conversation '${conversationId}' has no runtime owner`);
  }

  const projectRoot =
    row.taskId === null ? await sessionLaunchContexts.resolveProjectRoot(row.projectId) : undefined;
  if (projectRoot && !projectRoot.success) {
    throw new Error(
      `Could not resolve project root session launch context: ${projectRoot.error.type}`
    );
  }
  if (projectRoot?.success) {
    const workspace = projectRoot.data.workspace;
    const [activeProject] = await db
      .select({ workspaceId: projects.repositoryWorkspaceId })
      .from(projects)
      .where(and(eq(projects.id, row.projectId), isNull(projects.deletedAt)))
      .limit(1);
    if (
      workspace.workspaceId !== activeProject?.workspaceId ||
      row.location === null ||
      (row.location === 'remote' && !row.sshConnectionId) ||
      !hostRefEquals(workspace.host, hostRefFromParts(row.location, row.sshConnectionId)) ||
      workspace.path !== row.workspacePath
    ) {
      throw new Error(
        `Conversation '${conversationId}' no longer belongs to the active project root`
      );
    }
  }
  const identity =
    projectRoot?.data.workspace ??
    (row.workspaceId ? await workspaceIdentity.resolve(row.workspaceId) : null);
  const acpConfig = row.config?.type === 'acp' ? row.config : undefined;
  // The runtime owns consumption. A provider pointer alone does not prove dispatch.
  const initialQueue = acpConfig?.initialQueue?.length ? acpConfig.initialQueue : undefined;
  const workspacePath = identity?.path;
  const providerId = row.providerId;
  const supportedProvider = isSupportedAgentProviderId(providerId);
  // Resolve the ACP agent environment in main from provider and project/task settings. The
  // renderer supplies only a conversation id and cannot inject spawn variables.
  const [providerEnv, launchContext] = await Promise.all([
    supportedProvider && getProviderEnv ? getProviderEnv(providerId) : undefined,
    row.taskId !== null && row.type === 'acp' && workspacePath && supportedProvider
      ? sessionLaunchContexts.resolve({
          projectId: row.projectId,
          taskId: row.taskId,
          ...(row.workspaceId ? { workspaceId: row.workspaceId } : {}),
        })
      : undefined,
  ]);
  if (launchContext && !launchContext.success) {
    throw new Error(`Could not resolve task session launch context: ${launchContext.error.type}`);
  }
  const processEnv = {
    ...(providerEnv ?? {}),
    ...projectRoot?.data.env,
    ...(launchContext?.success ? launchContext.data.env : {}),
  };
  const acpInput =
    row.type === 'acp' && workspacePath && supportedProvider
      ? {
          conversationId,
          providerId,
          cwd: workspacePath,
          sessionId: row.sessionId,
          options: acpConfig?.options,
          ...(initialQueue && { initialQueue }),
          ...(Object.keys(processEnv).length > 0 ? { env: processEnv } : {}),
        }
      : undefined;

  return {
    conversationId,
    projectId: row.projectId,
    taskId: row.taskId,
    conversationType: row.type === 'acp' ? 'acp' : 'pty',
    providerId: row.providerId,
    sessionId: row.sessionId,
    workspacePath,
    host: identity?.host ?? LOCAL_HOST_REF,
    acpInput,
  };
}

async function withConversationRuntime<T, E>(
  options: Pick<CreateConversationsWireControllerOptions, 'projects' | 'runtimes'>,
  targetPromise: Promise<ConversationRuntimeTarget>,
  work: (
    client: ConversationsHostRuntimesClient,
    target: ConversationRuntimeTarget
  ) => Promise<Result<T, E>>
): Promise<Result<T, E | RuntimeResolveError | ProjectAttachmentError>> {
  const target = await targetPromise;
  return withAttachedProject(options.projects, target.projectId, async () => {
    const result = await options.runtimes.client(target.host);
    if (!result.success) return err(result.error);
    return await work(result.data, target);
  });
}

function callOptions(meta: CallMeta): { signal?: AbortSignal } {
  return meta.signal ? { signal: meta.signal } : {};
}

async function resolveConversationRuntimeSource(
  options: Pick<CreateConversationsWireControllerOptions, 'projects' | 'runtimes'>,
  targetPromise: Promise<ConversationRuntimeTarget>,
  source: (client: ConversationsHostRuntimesClient) => LiveSource
): Promise<LiveSource> {
  const target = await targetPromise;
  return resolveProjectRuntimeSource(
    options,
    target.projectId,
    Promise.resolve(target.host),
    source
  );
}

async function resolveProjectRuntimeSource(
  options: Pick<CreateConversationsWireControllerOptions, 'projects' | 'runtimes'>,
  projectId: string,
  hostPromise: Promise<HostRef>,
  source: (client: ConversationsHostRuntimesClient) => LiveSource
): Promise<LiveSource> {
  requireAttachedProjectOrThrow(options.projects, projectId);
  return resolveRuntimeSource(options.runtimes, hostPromise, source);
}

async function resolveRuntimeSource(
  runtimes: ConversationsRuntimeBroker,
  hostPromise: Promise<HostRef>,
  source: (client: ConversationsHostRuntimesClient) => LiveSource
): Promise<LiveSource> {
  const result = await runtimes.client(await hostPromise);
  if (!result.success) throwConversationsRuntimeResolveError(result.error);
  return source(result.data);
}

async function openAttachmentDownload(
  options: Pick<CreateConversationsWireControllerOptions, 'projects' | 'runtimes'>,
  targetPromise: Promise<ConversationRuntimeTarget>,
  attachmentId: string,
  call: { signal?: AbortSignal }
) {
  const target = await targetPromise;
  return withAttachedProject(options.projects, target.projectId, async () => {
    const runtime = await options.runtimes.client(target.host);
    if (!runtime.success) return err(runtime.error);
    const result = await runtime.data.conversations.attachments.download(
      { conversationId: target.conversationId, attachmentId },
      call
    );
    if (!result.success) return result;
    return {
      success: true as const,
      data: { meta: result.data.meta, source: result.data.chunks() },
    };
  });
}
