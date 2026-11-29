import { defineContract, eventStream, procedure } from '@ply/wire/rpc';
import { z } from 'zod';
import { projectRequirementSchema } from './model';
import { requirementAnalysisProgressSchema } from './requirement-analysis-progress';
import { workbenchProcedures } from './workbench-contract';

const id = z.string().trim().min(1).max(255);
export const orchestrationDomain = 'orchestration' as const;
export const allRequirementsEventKey = 'requirements:all';
export const orchestrationContract = defineContract({
  ...workbenchProcedures,
  loadLegacyRequirement: procedure({
    input: z.object({ projectId: id, graphId: id }),
    output: projectRequirementSchema.nullable(),
  }),
  requirementAnalysisProgress: eventStream({ key: id, event: requirementAnalysisProgressSchema }),
  events: eventStream({ key: id, event: z.object({ projectId: id }) }),
});
