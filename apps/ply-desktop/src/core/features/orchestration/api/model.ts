import { z } from 'zod';
import {
  requirementDefinitionSchema,
  type workflowExecutionSchema,
} from '@core/primitives/requirements/api/definition';

export type AgentExecution = z.infer<typeof workflowExecutionSchema>;
export const defaultExecution = (): AgentExecution => ({
  provider: 'codex',
  model: { key: 'model', value: 'gpt-6.2-sol' },
  effort: { key: 'reasoning_effort', value: 'medium' },
});
export function executionOptions(profile: AgentExecution): Record<string, string> {
  return Object.fromEntries(
    [profile.model, profile.effort].flatMap((o) => (o ? [[o.key, o.value]] : []))
  );
}
const legacyId = z.string().trim().min(1).max(255);

/** Persisted project-era requirement, read by the workbench for historical display. */
export const projectRequirementSchema = requirementDefinitionSchema
  .omit({ version: true })
  .extend({ id: legacyId, projectId: legacyId });
export const projectRequirementNodeSchema = projectRequirementSchema.shape.nodes.element;
export type ProjectRequirement = z.infer<typeof projectRequirementSchema>;
export type ProjectRequirementNode = z.infer<typeof projectRequirementNodeSchema>;
