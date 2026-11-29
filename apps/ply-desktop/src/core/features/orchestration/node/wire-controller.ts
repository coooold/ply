import { randomUUID } from 'node:crypto';
import type { GitBranchRef } from '@ply/core/runtimes/git/api';
import { isSupportedAgentProviderId } from '@ply/plugins/agents/types';
import { KeyedMutex } from '@ply/shared/concurrency';
import { createController } from '@ply/wire/rpc';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import { conversationRegistryTable as conversations } from '@core/features/conversations/api/node/registry';
import type { TaskService } from '@core/features/tasks/api/node/task-service';
import type { CreateConversationParams } from '@core/primitives/conversations/api';
import type { Project } from '@core/primitives/projects/api';
import type { AppDb } from '@core/services/app-db/node/db';
import { tasks, workbenchProjects } from '@core/services/app-db/node/schema';
import { orchestrationContract } from '../api/contract';
import {
  createDefaultState,
  createProjectRequirement,
  executionOptions,
  isReady,
  requirementBranchPrefix,
  type AgentExecution,
  type OrchestrationState,
  type ProjectRequirement,
  type ProjectRequirementNode,
} from '../api/model';
import { notifyRequirementsChanged, requirementEvents } from '../api/node/requirement-events';
import { createRequirementIntakes } from './requirement-intakes';
import { ensureRequirementNodeTask } from './requirement-node-task';
import {
  deleteRequirement as deleteRequirementRecord,
  getRequirement,
  insertRequirement,
  listRequirements,
  updateRequirement,
} from './requirement-store';
import { readPlan, updatePlan } from './storage';
import { createWorkbenchPreparation } from './workbench-preparation';
import { createWorkbenchService } from './workbench-service';

type OrchestrationProject = Pick<Project, 'id' | 'path' | 'type' | 'repositoryWorkspaceId'>;
type IntakeDependencies = Pick<TaskService, 'createTask' | 'provisionWorkspace'> & {
  directory: string;
  analyze(input: {
    execution: AgentExecution;
    prompt: string;
    signal?: AbortSignal;
  }): Promise<string>;
  listRepositoryBranches(projectId: string): Promise<readonly GitBranchRef[]>;
};

const projectMutations = new KeyedMutex();

function requireSupportedExecution(execution: AgentExecution): AgentExecution {
  if (!isSupportedAgentProviderId(execution.provider))
    throw new Error('此编排使用的 Agent 已不再受支持。请选择 Codex 或 Claude Code。');
  return execution;
}

function requireSupportedPlan(plan: ProjectRequirement): void {
  for (const node of plan.nodes) requireSupportedExecution(node.execution);
}

function analysisExecution(state: OrchestrationState): AgentExecution {
  return requireSupportedExecution(
    state.roles.find((role) => role.id === 'analysis')?.execution ?? state.execution
  );
}

function sameSourceBranch(left: GitBranchRef, right: GitBranchRef): boolean {
  if (left.type !== right.type || left.branch !== right.branch) return false;
  return left.type === 'local' || left.remote.name === right.remote?.name;
}

export function createOrchestrationWireController(
  db: AppDb,
  loadProject: (id: string) => Promise<OrchestrationProject | null | undefined>,
  createChat: (params: CreateConversationParams) => Promise<unknown>,
  intakeDependencies?: IntakeDependencies,
  workbench = createWorkbenchService(db, loadProject)
) {
  async function localProject(projectId: string) {
    const project = await loadProject(projectId);
    if (project?.type !== 'local') throw new Error('此项目不是可访问的本地工作区');
    return project;
  }

  async function state(projectId: string) {
    const project = await loadProject(projectId);
    const settings =
      project?.type === 'local'
        ? await readPlan(project.path).catch((error: unknown) => {
            if (
              error instanceof Error &&
              'code' in error &&
              (error.code === 'ENOENT' || error.code === 'ENOTDIR')
            )
              return createDefaultState();
            throw error;
          })
        : createDefaultState();
    const { version, roles, templates, execution } = settings;
    return { version, roles, templates, execution, plans: projectedRequirements(projectId) };
  }

  function withAvailableTasks(requirements: ProjectRequirement[]): ProjectRequirement[] {
    const taskIds = [
      ...new Set(
        requirements.flatMap(({ nodes }) => nodes.flatMap(({ taskId }) => (taskId ? [taskId] : [])))
      ),
    ];
    const liveTasks = new Map<string, string>();
    // Keep the SQL bind count bounded even for a large global list.
    for (let i = 0; i < taskIds.length; i += 500) {
      for (const task of db
        .select({ id: tasks.id, projectId: tasks.projectId })
        .from(tasks)
        .where(and(inArray(tasks.id, taskIds.slice(i, i + 500)), isNull(tasks.deletedAt)))
        .all())
        liveTasks.set(task.id, task.projectId);
    }
    return requirements.map((requirement) => ({
      ...requirement,
      nodes: requirement.nodes.map((node) =>
        node.taskId && liveTasks.get(node.taskId) !== requirement.projectId
          ? {
              ...node,
              taskId: null,
              conversationId: null,
              attemptId: null,
              status: node.status === 'running' ? 'failed' : node.status,
            }
          : node
      ),
    }));
  }

  function projectedRequirements(projectId?: string) {
    return withAvailableTasks(listRequirements(db, projectId));
  }

  function projectTask(projectId: string, taskId: string) {
    return db
      .select({ workspaceId: tasks.workspaceId })
      .from(tasks)
      .where(and(eq(tasks.projectId, projectId), eq(tasks.id, taskId), isNull(tasks.deletedAt)))
      .get();
  }

  function nodeAt(projectId: string, graphId: string, nodeId: string) {
    const stored = getRequirement(db, projectId, graphId);
    if (!stored) throw new Error('找不到此项目的需求。');
    const [requirement] = withAvailableTasks([stored]);
    const node = requirement.nodes.find((entry) => entry.id === nodeId);
    if (!node) throw new Error('任务节点不存在。');
    return { requirement, node };
  }

  function save(requirement: ProjectRequirement) {
    updateRequirement(db, requirement);
    notifyRequirementsChanged(requirement.projectId);
  }

  async function prepareNodeTask(requirement: ProjectRequirement, node: ProjectRequirementNode) {
    if (!intakeDependencies) throw new Error('暂时无法创建需求节点任务。');
    await localProject(requirement.projectId);
    const existing = node.taskId ? projectTask(requirement.projectId, node.taskId) : undefined;
    const { createTask, provisionWorkspace, listRepositoryBranches } = intakeDependencies;
    const taskId = await ensureRequirementNodeTask(
      { db, createTask, provisionWorkspace, listRepositoryBranches },
      requirement,
      node
    );
    if (!existing || taskId !== node.taskId) {
      node.taskId = taskId;
      // Conversation and attempt addresses belong to the old task, not the node.
      node.conversationId = null;
      node.attemptId = null;
      save(requirement);
    }
    const provisioned = await provisionWorkspace(taskId);
    if (!provisioned.success) {
      throw new Error(
        '无法准备需求节点的工作树：' +
          ('message' in provisioned.error ? provisioned.error.message : provisioned.error.type)
      );
    }
    const workspaceId = projectTask(requirement.projectId, taskId)?.workspaceId;
    if (!workspaceId) throw new Error('找不到需求节点的任务工作区。');
    return { taskId, workspaceId };
  }

  const intakes =
    intakeDependencies &&
    createRequirementIntakes({
      directory: intakeDependencies.directory,
      analyze: intakeDependencies.analyze,
      refreshAnalysisExecution: async (projectId) =>
        analysisExecution(await readPlan((await localProject(projectId)).path)),
      prepare: async ({ projectId, intakeId, templateId, requirement, sourceBranch }) => {
        const project = await localProject(projectId);
        if (!project.repositoryWorkspaceId) throw new Error('项目仓库尚未就绪。');
        const settings = await readPlan(project.path);
        const template = settings.templates.find((entry) => entry.id === templateId);
        if (!template) throw new Error('编排模板不存在。');
        const branch = (await intakeDependencies.listRepositoryBranches(projectId)).find((entry) =>
          sameSourceBranch(entry, sourceBranch)
        );
        if (!branch) throw new Error('此项目中找不到选定的原始分支，请重新选择。');
        const title = /^https?:\/\/\S+$/i.test(requirement)
          ? '网页需求'
          : requirement.split(/\r?\n/, 1)[0].trim().slice(0, 120);
        const plan = createProjectRequirement(settings, {
          id: intakeId,
          projectId,
          intakeId,
          sourceBranch: branch,
          templateId,
          title: title || '待分析需求',
          requirement,
        });
        requireSupportedPlan(plan);
        return {
          plan,
          templateName: template.name,
          branchPrefix: requirementBranchPrefix(template),
          execution: analysisExecution(settings),
        };
      },
      provision: async ({ plan }, result) => {
        return projectMutations.runExclusive(plan.projectId, async () => {
          await localProject(plan.projectId);
          const existing = getRequirement(db, plan.projectId, plan.id);
          if (existing && existing.intakeId !== plan.intakeId)
            throw new Error('该需求 ID 已被占用。');
          if (!existing) {
            requireSupportedPlan(plan);
            insertRequirement(db, {
              ...plan,
              title: result.title,
              suggestedBranch: result.branch,
            });
            notifyRequirementsChanged(plan.projectId);
          }
          return { planId: plan.id, branch: existing?.suggestedBranch ?? result.branch };
        });
      },
    });

  function requirementIntakes() {
    if (!intakes) throw new Error('需求分析 Agent 暂不可用');
    return intakes;
  }

  const prepareWorkbench =
    intakeDependencies &&
    createWorkbenchPreparation({
      loadProject,
      analyze: intakeDependencies.analyze,
      occupiedBranches: (repositoryId) =>
        db
          .select({ branch: workbenchProjects.integrationBranch })
          .from(workbenchProjects)
          .where(eq(workbenchProjects.repositoryId, repositoryId))
          .all()
          .flatMap(({ branch }) => (branch ? [branch] : [])),
    });

  return createController(orchestrationContract, {
    ...workbench.procedures,
    workbenchPrepare: (request, context) => {
      if (!prepareWorkbench) throw new Error('需求分析 Agent 暂不可用。');
      return prepareWorkbench(request, context.signal);
    },
    listRequirements: () => projectedRequirements(),
    load: async ({ projectId }) => {
      const current = await state(projectId);
      return intakes
        ? { ...current, intakes: await intakes.list(projectId, current.plans) }
        : current;
    },
    submitRequirement: async (request) => {
      await requirementIntakes().submit(request);
    },
    retryIntake: async ({ projectId, intakeId }) => {
      await localProject(projectId);
      await requirementIntakes().retry(projectId, intakeId);
    },
    deleteRequirement: ({ projectId, graphId }) =>
      projectMutations.runExclusive(projectId, async () => {
        if (deleteRequirementRecord(db, projectId, graphId)) notifyRequirementsChanged(projectId);
      }),
    events: requirementEvents,
    saveSettings: ({ projectId, roles, templates, execution }) =>
      projectMutations.runExclusive(projectId, async () => {
        const project = await localProject(projectId);
        await updatePlan(
          project.path,
          (settings) => {
            if (execution && execution.provider !== settings.execution.provider)
              requireSupportedExecution(execution);
            const previousRoles = new Map(settings.roles.map((role) => [role.id, role.execution]));
            for (const role of roles) {
              if (
                role.execution &&
                role.execution.provider !== previousRoles.get(role.id)?.provider
              )
                requireSupportedExecution(role.execution);
            }
            if (execution) settings.execution = execution;
            settings.roles = roles;
            settings.templates = templates;
            return settings;
          },
          () => notifyRequirementsChanged(projectId)
        );
        return state(projectId);
      }),
    openConversation: ({ projectId, graphId, nodeId }) =>
      projectMutations.runExclusive(projectId, async () => {
        const { requirement, node } = nodeAt(projectId, graphId, nodeId);
        const existingTaskId = node.taskId;
        if (existingTaskId && projectTask(projectId, existingTaskId)) {
          if (node.conversationId)
            return { taskId: existingTaskId, conversationId: node.conversationId };
          if (node.status === 'running' && node.attemptId)
            return { taskId: existingTaskId, conversationId: node.attemptId };
        }
        requireSupportedExecution(node.execution);
        const { taskId } = await prepareNodeTask(requirement, node);
        const conversationId = randomUUID();
        await createChat({
          id: conversationId,
          projectId,
          taskId,
          title: node.title,
          provider: node.execution.provider,
          options: executionOptions(node.execution),
        });
        node.conversationId = conversationId;
        save(requirement);
        return { taskId, conversationId };
      }),
    start: ({ projectId, graphId, nodeId }) =>
      projectMutations.runExclusive(projectId, async () => {
        const { requirement, node } = nodeAt(projectId, graphId, nodeId);
        if (!isReady(requirement, node)) throw new Error('节点未就绪，无法执行');
        requireSupportedExecution(node.execution);
        const { workspaceId } = await prepareNodeTask(requirement, node);
        // Readiness serialises the graph. Also guard against different plans that
        // happen to share a workspace during retries or after registry reattachment.
        const activeTaskIds = listRequirements(db, projectId).flatMap((plan) =>
          plan.nodes.flatMap((other) =>
            other.status === 'running' && other.taskId ? [other.taskId] : []
          )
        );
        if (
          activeTaskIds.length &&
          db
            .select({ id: tasks.id })
            .from(tasks)
            .where(
              and(
                eq(tasks.workspaceId, workspaceId),
                isNull(tasks.deletedAt),
                inArray(tasks.id, activeTaskIds)
              )
            )
            .get()
        )
          throw new Error('此工作区还有其他 Agent 在执行');
        const prepared = node.status === 'pending' ? node.conversationId : null;
        node.status = 'running';
        node.attemptId = prepared ?? randomUUID();
        node.conversationId = prepared;
        save(requirement);
        return state(projectId);
      }),
    bindConversation: ({ projectId, graphId, nodeId, attemptId, conversationId }) =>
      projectMutations.runExclusive(projectId, async () => {
        const { requirement, node } = nodeAt(projectId, graphId, nodeId);
        if (node.status !== 'running' || node.attemptId !== attemptId)
          throw new Error('执行批次已失效');
        if (node.conversationId && node.conversationId !== conversationId)
          throw new Error('执行批次已有其他会话');
        const row = db
          .select({ taskId: conversations.taskId })
          .from(conversations)
          .where(eq(conversations.id, conversationId))
          .get();
        if (!node.taskId || row?.taskId !== node.taskId)
          throw new Error('会话不属于当前节点的工作区任务');
        if (node.conversationId !== conversationId) {
          node.conversationId = conversationId;
          save(requirement);
        }
        return state(projectId);
      }),
    pause: ({ projectId, graphId, nodeId, attemptId, conversationId }) =>
      projectMutations.runExclusive(projectId, async () => {
        const { requirement, node } = nodeAt(projectId, graphId, nodeId);
        if (node.status === 'running' && node.attemptId === attemptId) {
          if (node.conversationId !== conversationId)
            throw new Error('会话状态已改变，请刷新后再暂停');
          node.status = 'paused';
          save(requirement);
        }
        return state(projectId);
      }),
    finish: ({ projectId, graphId, nodeId, attemptId, conversationId, success, output }) =>
      projectMutations.runExclusive(projectId, async () => {
        const { requirement, node } = nodeAt(projectId, graphId, nodeId);
        if (
          node.status === 'running' &&
          node.attemptId === attemptId &&
          (node.conversationId
            ? node.conversationId === conversationId
            : !success && !conversationId)
        ) {
          node.status = success ? 'completed' : 'failed';
          if (success && output) node.output = output;
          save(requirement);
        }
        return state(projectId);
      }),
  });
}
