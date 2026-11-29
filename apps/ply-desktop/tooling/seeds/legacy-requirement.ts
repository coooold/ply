import {
  defaultExecution,
  projectRequirementSchema,
  type ProjectRequirement,
} from '@core/features/orchestration/api/model';
import type { AppDb } from '@core/services/app-db/node/db';
import { requirements } from '@core/services/app-db/node/schema';

export function legacyRequirementFixture(
  input: Omit<ProjectRequirement, 'nodes'>
): ProjectRequirement {
  const nodes = [
    { id: 'analysis', title: '分析', deps: [] },
    { id: 'implementation', title: '开发', deps: ['analysis'] },
  ].map((step) => ({
    ...step,
    roleId: step.id,
    execution: defaultExecution(),
    prompt: step.title,
    write: step.deps.length > 0,
    status: 'pending',
    taskId: null,
    attemptId: null,
    conversationId: null,
  }));
  return projectRequirementSchema.parse({ ...input, nodes });
}

export function insertLegacyRequirement(db: AppDb, requirement: ProjectRequirement): void {
  const { id, projectId, ...definition } = requirement;
  db.insert(requirements)
    .values({ id, projectId, createdAt: Date.now(), definition: { version: '1', ...definition } })
    .run();
}
