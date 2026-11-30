import { join } from 'node:path';
import { hostRefEquals, LOCAL_HOST_REF } from '@ply/core/primitives/host/api';
import type { RuntimeBroker } from '@ply/core/services/runtime-broker/api';
import type { Scope } from '@ply/shared/concurrency';
import type { Logger } from '@ply/shared/logger';
import {
  createController,
  forwardController,
  type Contract,
  type ContractDefinitions,
  type ContractImpl,
  type Controller,
} from '@ply/wire/rpc';
import { GeneralAgentTaskError } from '@core/features/agents/api/general-agent-task';
import { createAgentOperations } from '@core/features/agents/node/controller';
import { createGeneralAgentTaskRunner } from '@core/features/agents/node/general-agent-task';
import { createGeneralAgentTaskProbe } from '@core/features/agents/node/general-agent-task-probe';
import { createAgentsWireController } from '@core/features/agents/node/wire-controller';
import type { AutomationsService } from '@core/features/automations/api/node/automations-service';
import { createAutomationsWireController } from '@core/features/automations/node/wire-controller';
import {
  createBrowserWireController,
  type BrowserOperations,
} from '@core/features/browser/node/wire-controller';
import { createConversation } from '@core/features/conversations/node/createConversation';
import { createConversationsWireController } from '@core/features/conversations/node/wire-controller';
import {
  createDevPerfWireController,
  type DevPerfOperations,
} from '@core/features/dev-perf/node/wire-controller';
import type { EditorBufferService } from '@core/features/editor/node/editor-buffer-service';
import { createEditorWireController } from '@core/features/editor/node/wire-controller';
import { createFilesWireController } from '@core/features/files/node/wire-controller';
import { createIntegrationsWireController } from '@core/features/integrations/node/wire-controller';
import {
  createLegacyPortWireController,
  type LegacyPortControllerOperations,
} from '@core/features/legacy-port/node/wire-controller';
import type { PromptLibraryService } from '@core/features/library/node/prompt-library-service';
import { createPromptLibraryWireController } from '@core/features/library/node/wire-controller';
import { createMachinesWireController } from '@core/features/machines/node/wire-controller';
import { createMcpWireController } from '@core/features/mcp/node/wire-controller';
import {
  notifyRequirementsChanged,
  requirementAnalysisProgressEvents,
} from '@core/features/orchestration/api/node/requirement-events';
import type { WorkflowState } from '@core/features/orchestration/api/workflow-state';
import { createRequirementDocumentSaver } from '@core/features/orchestration/node/delivery/requirement-documents';
import { createWorkbenchDeliveryService } from '@core/features/orchestration/node/delivery/workbench-delivery-service';
import { createWorkbenchRollbackService } from '@core/features/orchestration/node/delivery/workbench-rollback-service';
import { createPrivateIntegrationWorkspaces } from '@core/features/orchestration/node/engine/workspace-retirement';
import { createReadonlyWorkbenchAuthoring } from '@core/features/orchestration/node/host/authoring';
import { createDesktopWorkbenchHost } from '@core/features/orchestration/node/host/desktop-host';
import { createWorkflowPluginPolicy } from '@core/features/orchestration/node/plugin-policy';
import { createRequirementAnalysisProgress } from '@core/features/orchestration/node/requirement-analysis-progress';
import { prepareAuthorizedCodexResearch } from '@core/features/orchestration/node/requirement-research-profile';
import { createOrchestrationWireController } from '@core/features/orchestration/node/wire-controller';
import { createWorkbenchWorktreeRemoval } from '@core/features/orchestration/node/workbench-deletion';
import { createWorkbenchRepository } from '@core/features/orchestration/node/workbench-repository';
import { createWorkbenchService } from '@core/features/orchestration/node/workbench-service';
import type { PreviewServerAccessOperations } from '@core/features/preview-servers/node/preview-server-access-service';
import { createPreviewServersWireController } from '@core/features/preview-servers/node/wire-controller';
import type { ProjectAttachmentManager } from '@core/features/projects/api/node/project-attachment-manager';
import type { ProjectSettingsService } from '@core/features/projects/api/node/settings/project-settings-service';
import type { ProjectDeletionDependencies } from '@core/features/projects/node/operations/deleteProject';
import { getProjectById } from '@core/features/projects/node/operations/getProjects';
import { createProjectsWireController } from '@core/features/projects/node/wire-controller';
import { createRepositoryWireController } from '@core/features/repository/node/wire-controller';
import type { SearchService } from '@core/features/search/node/search-service';
import { createSearchWireController } from '@core/features/search/node/wire-controller';
import { getSkillHubContext } from '@core/features/skills/api/node/skill-hub-context';
import type { SkillHubService } from '@core/features/skills/node/skill-hub-service';
import { createSkillsWireController } from '@core/features/skills/node/wire-controller';
import type { GitCredentialsService } from '@core/features/source-control/api/node/git-credentials-service';
import { createSourceControlWireController } from '@core/features/source-control/node/wire-controller';
import type { TaskService } from '@core/features/tasks/api/node/task-service';
import type { TaskSessionLaunchContextResolver } from '@core/features/tasks/api/node/task-session-launch-context';
import type { TaskSessionManager } from '@core/features/tasks/api/node/task-session-manager';
import { TaskListService } from '@core/features/tasks/node/task-list-service';
import { createTasksWireController } from '@core/features/tasks/node/wire-controller';
import {
  createTerminalsWireController,
  type CreateTerminalsWireControllerOptions,
} from '@core/features/terminals/node/wire-controller';
import {
  createUpdatesWireController,
  type UpdateOperations,
} from '@core/features/updates/node/wire-controller';
import {
  createDesktopHostWireController,
  type DesktopHostControllerOperations,
} from '@core/features/workbench/node/wire-controller';
import type { WorkspacePlacementResolver } from '@core/features/workspaces/api/node/placement/workspace-placement-resolver';
import { createWorkspaceRegistry } from '@core/features/workspaces/api/node/registry';
import type { WorkspaceIdentityService } from '@core/features/workspaces/api/node/workspace-identity-service';
import { createLifecycleScriptsWireController } from '@core/features/workspaces/node/lifecycle-scripts-wire-controller';
import {
  createProjectSettingsWireController,
  createProjectWorkspacesWireController,
} from '@core/features/workspaces/node/project-wire-controllers';
import { createWorkspaceRegistryWireController } from '@core/features/workspaces/node/registry-wire-controller';
import {
  createWorkspacesWireController,
  type CreateWorkspacesWireControllerOptions,
} from '@core/features/workspaces/node/wire-controller';
import { WorkspaceMutationService } from '@core/features/workspaces/node/workspace-mutation-service';
import { desktopDomainContracts } from '@core/manifests/shared/domain-contracts';
import type { HostReachabilityProbe } from '@core/primitives/ssh/api';
import type { AppDb } from '@core/services/app-db/node/db';
import type { TerminalFileSources } from '@core/services/attachments/node/prepare-terminal-files';
import type { HostAvailabilityService } from '@core/services/hosts/node/availability';
import { createHostsWireController } from '@core/services/hosts/node/wire-controller';
import {
  createLoggingWireController,
  type LoggingControllerOperations,
} from '@core/services/logging/node/wire-controller';
import type { NotificationService } from '@core/services/notifications/node';
import { createNotificationsWireController } from '@core/services/notifications/node/wire-controller';
import type { ReconcileSweepHandle } from '@core/services/reconcile-sweep/node/reconcile-sweep-service';
import type { MementosRuntimeClient } from '@core/services/runtime-broker/api/clients';
import type { AppSettingsService } from '@core/services/settings/node';
import type { ProviderOverrideSettings } from '@core/services/settings/node/provider-settings-service';
import {
  createAppSettingsWireController,
  type SettingsRuntimePort,
} from '@core/services/settings/node/wire-controller';

export type DesktopControllerContext = {
  readonly agentDependencies: Omit<
    Parameters<typeof createAgentOperations>[0],
    'providerOverrideSettings'
  >;
  readonly appSettings: AppSettingsService;
  readonly automations: AutomationsService;
  readonly browserOperations: BrowserOperations;
  readonly db: AppDb;
  readonly devPerfOperations: DevPerfOperations;
  readonly editorBuffer: EditorBufferService;
  readonly gitCredentials: GitCredentialsService;
  readonly hostAvailability: HostAvailabilityService;
  readonly hostIsReachable: HostReachabilityProbe;
  readonly hostOperations: DesktopHostControllerOperations;
  readonly legacyPortOperations: LegacyPortControllerOperations;
  readonly logger: Logger;
  readonly loggingOperations: LoggingControllerOperations;
  readonly notifications: NotificationService;
  readonly previewServerAccess: PreviewServerAccessOperations;
  readonly projectDeletion: ProjectDeletionDependencies;
  readonly promptLibrary: PromptLibraryService;
  readonly workbenchDataDirectory: string;
  readonly readUserShellEnvironment: () => Promise<Record<string, string>>;
  readonly projects: ProjectAttachmentManager;
  readonly projectSettings: ProjectSettingsService;
  readonly providerSettings: ProviderOverrideSettings;
  readonly reconcileSweep: ReconcileSweepHandle;
  readonly runtimeClients: {
    getMementosRuntimeClient(): Promise<MementosRuntimeClient>;
  };
  readonly scope: Scope;
  readonly search: SearchService;
  readonly skillHub: SkillHubService;
  readonly sessionLaunchContexts: TaskSessionLaunchContextResolver;
  readonly runtimes: RuntimeBroker;
  readonly settingsRuntime: SettingsRuntimePort;
  readonly taskService: TaskService;
  readonly taskSessions: TaskSessionManager;
  readonly terminalFileSources: TerminalFileSources;
  readonly terminalShell: CreateTerminalsWireControllerOptions['terminalShell'];
  readonly updateOperations: UpdateOperations;
  readonly workspaceIdentity: WorkspaceIdentityService;
  readonly workspacePlacement: WorkspacePlacementResolver;
  readonly workspaces: Omit<CreateWorkspacesWireControllerOptions, 'db' | 'mutations'>;
};

type DesktopDomain = Extract<keyof typeof desktopDomainContracts, string>;

export type DesktopNodeControllerContribution = {
  readonly create: (context: DesktopControllerContext) => Controller | Promise<Controller>;
};

function controllerFromImpl<Defs extends ContractDefinitions>(
  contract: Contract<Defs>,
  owner: { impl: ContractImpl<Defs>; dispose(): Promise<void> },
  scope: Scope
): Controller {
  scope.add(() => owner.dispose());
  return createController(contract, owner.impl);
}

function createDesktopGeneralTasks(
  {
    agentDependencies,
    readUserShellEnvironment,
    providerSettings,
  }: Pick<
    DesktopControllerContext,
    'agentDependencies' | 'readUserShellEnvironment' | 'providerSettings'
  >,
  extra?: Omit<Parameters<typeof createGeneralAgentTaskRunner>[0], 'resolveProvider'>
) {
  return createGeneralAgentTaskRunner({
    getSkillHubContext,
    ...extra,
    async resolveProvider(provider, signal) {
      signal.throwIfAborted();
      const manager = await agentDependencies.getDependencyManager();
      if (!manager.success)
        throw new GeneralAgentTaskError('AGENT_TASK_FAILED', '本机 Agent 依赖服务不可用。');
      const binary = await manager.data.resolver.resolve({ id: provider }, { signal });
      if (!binary.success)
        throw new GeneralAgentTaskError(
          'INVALID_CONFIG',
          '所选 Agent 不可用，请在设置中检查安装路径。'
        );
      return {
        file: binary.data.path,
        env: {
          ...(await readUserShellEnvironment()),
          ...(await providerSettings.getItem(provider))?.env,
        },
      };
    },
  });
}

export const desktopNodeControllers = {
  orchestration: {
    create: ({
      db,
      appSettings,
      agentDependencies,
      runtimes,
      hostIsReachable,
      workspaceIdentity,
      projects,
      taskService,
      workbenchDataDirectory,
      readUserShellEnvironment,
      scope,
      sessionLaunchContexts,
      providerSettings,
      logger,
    }) => {
      const loadProject = (id: string) => getProjectById(db, id);
      const repo = createWorkbenchRepository<WorkflowState>(db);
      const requirementDocuments = createRequirementDocumentSaver({
        directory: () => appSettings.getCurrent('orchestration').requirementDocumentsDirectory,
        state: (id) => repo.get(id)?.state,
      });
      const technicalDocuments = createRequirementDocumentSaver({
        kind: 'technical.doc',
        directory: () => appSettings.getCurrent('orchestration').requirementDocumentsDirectory,
        state: (id) => repo.get(id)?.state,
      });
      const delivery = createWorkbenchDeliveryService(db, loadProject);
      let closing = false;
      const recovering = new Map<string, Promise<void>>();
      const changed = new Set<string>();
      function wake(id: string) {
        if (closing) return;
        changed.add(id);
        if (recovering.has(id)) return;
        const task = Promise.resolve()
          .then(async () => {
            while (!closing && changed.delete(id)) {
              try {
                await workbench.recover(id);
              } catch {
                logger.warn('Workbench recovery requires attention', { requirementId: id });
              }
            }
          })
          .finally(() => recovering.delete(id));
        recovering.set(id, task);
      }
      const resolveRepository = async (requirementId: string, repositoryId: string) => {
        const record = repo.get(requirementId);
        const binding =
          record?.kind === 'workflow' &&
          record.projects.find((p) => p.repositoryId === repositoryId);
        if (!binding) throw new Error('仓库不属于该需求。');
        const project = await loadProject(binding.projectId);
        if (project?.type !== 'local' || project.repositoryWorkspaceId !== binding.repositoryId)
          throw new Error('绑定的本地仓库不可用。');
        return { ...binding, path: project.path };
      };
      const privateTrees = createPrivateIntegrationWorkspaces(
        join(workbenchDataDirectory, 'private-integration')
      );
      const pluginPolicy = createWorkflowPluginPolicy(appSettings);
      const analysisProgress = createRequirementAnalysisProgress(
        ({ requirementId, attemptId, jobId }, preview) =>
          requirementAnalysisProgressEvents.emit(requirementId, { attemptId, jobId, ...preview })
      );
      // Resolve the selected installation and provider environment exactly as configured in ply.
      // Plugins only request host jobs; they never choose a binary, credentials or launch flags.
      const getExecution = () => appSettings.getCurrent('generalAgentTask');
      const runGeneralTask = createDesktopGeneralTasks(
        { agentDependencies, readUserShellEnvironment, providerSettings },
        {
          async resolveCodexTools(input) {
            const host = await runtimes.client(LOCAL_HOST_REF);
            if (!host.success)
              throw new GeneralAgentTaskError('SCOPE_DENIED', '无法核对本机文档工具授权。');
            return prepareAuthorizedCodexResearch({ ...input, agentConfig: host.data.agentConfig });
          },
        }
      );
      const host = createDesktopWorkbenchHost({
        allocateIntegration: privateTrees.allocate,
        db,
        projects,
        runtimes,
        createConversation: (params) =>
          createConversation(params, { db, runtimes, hostIsReachable, workspaceIdentity }),
        workspaceIdentity,
        taskService,
        sessionLaunchContexts,
        directory: join(workbenchDataDirectory, 'workbench-jobs'),
        getProviderEnv: async (id) => (await providerSettings.getItem(id))?.env,
        resolveRepository,
        authorDraft: createReadonlyWorkbenchAuthoring({
          getExecution,
          readApprovedRequirementTools: () =>
            pluginPolicy.readTextOverrides()['ply.requirements']?.researchMcpTools ?? '',
          runGeneralTask,
          resolveRepository,
          progress: analysisProgress,
        }),
        inspectDelivery: delivery.inspect,
        onJobSettled: wake,
        onWorkspaceChanged: (id) => {
          const record = repo.get(id);
          for (const binding of record?.projects ?? [])
            notifyRequirementsChanged(binding.projectId);
        },
      });
      const rollback = createWorkbenchRollbackService({
        directory: join(workbenchDataDirectory, 'workbench-recovery'),
        db,
        loadProject,
        readAttemptWorkspaces: host.readAttemptWorkspaces,
        withStoppedWorkspace: (workspace, operation) =>
          privateTrees.withStoppedWorkspace(workspace, operation, host.canRetireWorkspace),
      });
      const workbench = createWorkbenchService(
        db,
        loadProject,
        host,
        async (id) => {
          await requirementDocuments.reconcile(id);
          await technicalDocuments.reconcile(id);
          await delivery.reconcileMilestones(id);
        },
        async (id) => delivery.exportArchive(id, await rollback.read(id)),
        rollback,
        pluginPolicy.isEnabled,
        pluginPolicy.readTextOverrides,
        requirementDocuments.errorFor,
        analysisProgress.read,
        createWorkbenchWorktreeRemoval({
          db,
          runtimes,
          taskService,
          loadProject,
          deletePrivateWorkspace: (workspace) =>
            privateTrees.deleteWorkspace(workspace, host.canDeletePrivateWorkspace),
          deleteIntegrationBranches: delivery.deleteIntegrationBranches,
        }),
        technicalDocuments.errorFor
      );
      const stopWatchingPlugins = pluginPolicy.subscribe((previous, next) => {
        try {
          workbench.pluginsChanged(previous, next, wake);
        } catch {
          // The preference is already saved and enforced; don't report a failed settings write.
          logger.warn('Workbench plugin availability refresh failed');
        }
      });
      scope.add(async () => {
        stopWatchingPlugins();
        closing = true;
        analysisProgress.dispose();
        workbench.dispose();
        await host.dispose();
        await Promise.allSettled(recovering.values());
      });
      for (const id of workbench.recoverableIds()) wake(id);
      return createOrchestrationWireController(
        db,
        loadProject,
        (task) => runGeneralTask({ ...task, execution: getExecution() }),
        workbench
      );
    },
  },
  agents: {
    create: ({ agentDependencies, providerSettings, runtimes, readUserShellEnvironment }) =>
      createAgentsWireController({
        testGeneralTask: createGeneralAgentTaskProbe(
          createDesktopGeneralTasks({
            agentDependencies,
            readUserShellEnvironment,
            providerSettings,
          })
        ),
        operations: createAgentOperations({
          ...agentDependencies,
          providerOverrideSettings: providerSettings,
        }),
        runtimes,
      }),
  },
  appSettings: {
    create: ({ appSettings, settingsRuntime }) =>
      createAppSettingsWireController(appSettings, settingsRuntime),
  },
  devPerf: {
    create: ({ devPerfOperations, logger }) =>
      createDevPerfWireController(devPerfOperations, logger),
  },
  editor: {
    create: ({ editorBuffer, runtimes }) =>
      createEditorWireController({
        editorBuffer,
        runtimes,
        isSupported: async (host) => hostRefEquals(host, LOCAL_HOST_REF),
      }),
  },
  files: {
    create: ({ runtimes }) => createFilesWireController({ runtimes }),
  },
  legacyPort: {
    create: ({ legacyPortOperations }) => createLegacyPortWireController(legacyPortOperations),
  },
  logging: {
    create: ({ loggingOperations }) => createLoggingWireController(loggingOperations),
  },
  machines: {
    create: ({ runtimes }) => createMachinesWireController(runtimes),
  },
  projectSettings: {
    create: ({ runtimes, workspaceIdentity }) =>
      createProjectSettingsWireController({ runtimes, workspaceIdentity }),
  },
  projectWorkspaces: {
    create: ({ db, projects, runtimes, scope, taskService, taskSessions }) => {
      const controller = createProjectWorkspacesWireController({
        db,
        projects,
        runtimes,
        taskService,
        taskSessions,
      });
      scope.add(() => controller.dispose());
      return controller.controller;
    },
  },
  promptLibrary: {
    create: ({ promptLibrary }) => createPromptLibraryWireController(promptLibrary),
  },
  repository: {
    create: ({ db, projects }) =>
      createRepositoryWireController({
        projects,
        loadProject: (projectId) => getProjectById(db, projectId),
      }),
  },
  search: {
    create: ({ search }) => createSearchWireController(search),
  },
  sourceControl: {
    create: ({ gitCredentials, runtimes, workspaceIdentity, projects }) =>
      createSourceControlWireController({
        runtimes,
        workspaceIdentity,
        projects,
        mintOperationCredentials: gitCredentials.mintOperationCredentials,
      }),
  },
  mcp: {
    create: ({ runtimes }) => createMcpWireController({ runtimes }),
  },
  skills: {
    create: ({ skillHub }) => createSkillsWireController({ skillHub }),
  },
  terminals: {
    create: ({
      appSettings,
      db,
      terminalFileSources,
      gitCredentials,
      logger,
      projects,
      runtimes,
      sessionLaunchContexts,
      terminalShell,
      workspaceIdentity,
    }) =>
      createTerminalsWireController({
        terminalFileSources,
        db,
        projects,
        runtimes,
        sessionLaunchContexts,
        settings: appSettings,
        logger,
        terminalShell,
        workspaceIdentity,
        resolveSessionGitCredentials: gitCredentials.resolveSessionSpec,
      }),
  },
  mementos: {
    create: async ({ runtimeClients }) =>
      forwardController(
        desktopDomainContracts.mementos,
        await runtimeClients.getMementosRuntimeClient()
      ),
  },
  notifications: {
    create: ({ notifications }) => createNotificationsWireController(notifications),
  },
  workspaces: {
    create: ({ db, projects, runtimes, scope, workspaces }) => {
      const mutations = new WorkspaceMutationService({ db, projects, runtimes });
      return controllerFromImpl(
        desktopDomainContracts.workspaces,
        createWorkspacesWireController({
          ...workspaces,
          db,
          mutations,
        }),
        scope
      );
    },
  },
  workspaceRegistry: {
    create: ({ db, reconcileSweep, runtimes }) =>
      createWorkspaceRegistryWireController({ db, runtimes, sweep: reconcileSweep }),
  },
  lifecycleScripts: {
    create: ({ runtimes, workspaceIdentity }) =>
      createLifecycleScriptsWireController({ runtimes, workspaceIdentity }),
  },
  projects: {
    create: ({
      db,
      gitCredentials,
      projectDeletion,
      projects,
      projectSettings,
      runtimes,
      scope,
      workspacePlacement,
    }) =>
      controllerFromImpl(
        desktopDomainContracts.projects,
        createProjectsWireController({
          db,
          placement: workspacePlacement,
          projectDeletion,
          projects,
          projectSettings,
          runtimes,
          mintCloneCredentials: gitCredentials.mintCloneCredentials,
        }),
        scope
      ),
  },
  automations: {
    create: ({ automations, db, logger, runtimes, taskService }) =>
      createAutomationsWireController({
        db,
        getProjectById: (projectId) => getProjectById(db, projectId),
        logger,
        runtime: {
          runtimes,
          getProjectById: (projectId) => getProjectById(db, projectId),
        },
        service: automations,
        taskService,
      }),
  },
  browser: {
    create: ({ browserOperations }) => createBrowserWireController(browserOperations),
  },
  conversations: {
    create: ({
      db,
      hostIsReachable,
      projects,
      providerSettings,
      runtimes,
      sessionLaunchContexts,
      workspaceIdentity,
    }) =>
      createConversationsWireController({
        db,
        projects,
        getProviderEnv: async (providerId) => (await providerSettings.getItem(providerId))?.env,
        sessionLaunchContexts,
        runtimes,
        workspaceIdentity,
        hostIsReachable,
      }),
  },
  previewServers: {
    create: ({ previewServerAccess }) => createPreviewServersWireController(previewServerAccess),
  },
  integrations: {
    create: () => createIntegrationsWireController(),
  },
  hosts: {
    create: ({ hostAvailability, scope }) => createHostsWireController(hostAvailability, scope),
  },
  tasks: {
    create: ({ db, scope, taskService, taskSessions }) => {
      const taskList = new TaskListService({
        taskService,
        taskSessions,
        workspaces: createWorkspaceRegistry(db),
      });
      return controllerFromImpl(
        desktopDomainContracts.tasks,
        createTasksWireController({
          db,
          service: taskService,
          taskList,
        }),
        scope
      );
    },
  },
  updates: {
    create: ({ updateOperations }) => createUpdatesWireController(updateOperations),
  },
  host: {
    create: ({ hostOperations }) => createDesktopHostWireController(hostOperations),
  },
} satisfies {
  readonly [Domain in DesktopDomain]: DesktopNodeControllerContribution;
};
