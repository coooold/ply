import { redactSecrets } from '@ply/shared/logger';
import { requirementBranchPrefix, type AgentExecution } from '../api/model';
import type { WorkbenchPreparation, WorkbenchPrepare } from '../api/workbench-contract';
import { assertBranchName } from './host/git';
import {
  chooseRequirementBranch,
  parseWorkbenchPreparation,
  requirementDatePrefix,
  workbenchPreparationPrompt,
} from './requirement-naming';
import { resolveRequirementSource } from './requirement-source';
import { readPlan } from './storage';
import {
  listWorkbenchBranches,
  resolveWorkbenchBaselines,
  type LoadWorkbenchProject,
} from './workbench-bindings';

type Dependencies = {
  loadProject: LoadWorkbenchProject;
  occupiedBranches(repositoryId: string): string[];
  analyze(input: {
    execution: AgentExecution;
    prompt: string;
    signal: AbortSignal;
  }): Promise<string>;
  resolveSource?: typeof resolveRequirementSource;
  now?: () => Date;
};

/** Read-only preparation. Do not insert a requirement, retain commits, or reserve refs here. */
export function createWorkbenchPreparation(deps: Dependencies) {
  return async (
    request: WorkbenchPrepare,
    signal = new AbortController().signal
  ): Promise<WorkbenchPreparation> => {
    const datePrefix = requirementDatePrefix(deps.now?.() ?? new Date());
    const baselines = await resolveWorkbenchBaselines(request.projects, deps.loadProject, signal);
    signal.throwIfAborted();
    const settings = await Promise.all(baselines.map(({ path }) => readPlan(path)));
    const primary = settings[0];
    if (!primary) throw new Error('至少选择一个参与项目。');
    signal.throwIfAborted();
    const content = await (deps.resolveSource ?? resolveRequirementSource)(request.content, signal);
    signal.throwIfAborted();
    // The first participating project's analysis profile selects the local agent.
    // Only the source text, never project configuration or a repository path, is prompted.
    const execution =
      primary.roles.find((role) => role.id === 'analysis')?.execution ?? primary.execution;
    const answer = await deps.analyze({
      execution,
      prompt: workbenchPreparationPrompt(redactSecrets(content)),
      signal,
    });
    signal.throwIfAborted();
    const { title, goal, branchSlug, category } = parseWorkbenchPreparation(answer);
    const projects = await Promise.all(
      baselines.map(async ({ selection, repositoryId, path, baselineCommit }, i) => {
        const template = settings[i]?.templates.find(({ id }) => id === category);
        const prefix = requirementBranchPrefix(template ?? { id: category });
        const occupied = await listWorkbenchBranches(path, signal);
        signal.throwIfAborted();
        const integrationBranch = chooseRequirementBranch(`${datePrefix}-${prefix}-${branchSlug}`, [
          ...occupied,
          ...deps.occupiedBranches(repositoryId),
        ]);
        await assertBranchName(path, integrationBranch, signal);
        return {
          projectId: selection.projectId,
          integrationBranch,
          expectedBaselineCommit: baselineCommit,
        };
      })
    );
    signal.throwIfAborted();
    return { title, goal, content, projects };
  };
}
