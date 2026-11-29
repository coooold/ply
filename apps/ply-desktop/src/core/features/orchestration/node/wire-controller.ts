import { createController } from '@ply/wire/rpc';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import type { AppDb } from '@core/services/app-db/node/db';
import { tasks, workbenchProjects } from '@core/services/app-db/node/schema';
import { orchestrationContract } from '../api/contract';
import {
  requirementAnalysisProgressEvents,
  requirementEvents,
} from '../api/node/requirement-events';
import { getRequirement } from './requirement-store';
import { createWorkbenchPreparation } from './workbench-preparation';
import { createWorkbenchService } from './workbench-service';

export function createOrchestrationWireController(
  db: AppDb,
  loadProject: Parameters<typeof createWorkbenchPreparation>[0]['loadProject'],
  analyze?: Parameters<typeof createWorkbenchPreparation>[0]['analyze'],
  workbench = createWorkbenchService(db, loadProject)
) {
  const prepareWorkbench = createWorkbenchPreparation({
    loadProject,
    analyze,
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
    workbenchPrepare: (request, context) => prepareWorkbench(request, context.signal),
    loadLegacyRequirement: ({ projectId, graphId }) => {
      const requirement = getRequirement(db, projectId, graphId);
      if (!requirement) return null;

      const taskIds = [
        ...new Set(requirement.nodes.flatMap(({ taskId }) => (taskId ? [taskId] : []))),
      ];
      const available = new Set(
        taskIds.length
          ? db
              .select({ id: tasks.id })
              .from(tasks)
              .where(
                and(
                  eq(tasks.projectId, projectId),
                  inArray(tasks.id, taskIds),
                  isNull(tasks.deletedAt)
                )
              )
              .all()
              .map(({ id }) => id)
          : []
      );
      return {
        ...requirement,
        nodes: requirement.nodes.map((node) =>
          node.taskId && !available.has(node.taskId)
            ? { ...node, taskId: null, conversationId: null, attemptId: null }
            : node
        ),
      };
    },
    requirementAnalysisProgress: requirementAnalysisProgressEvents,
    events: requirementEvents,
  });
}
