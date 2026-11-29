import { gitBranchRefSchema } from '@ply/core/runtimes/git/api';
import { defineContract, eventStream, procedure } from '@ply/wire/rpc';
import { z } from 'zod';
import { projectRequirementSchema, projectRequirementsStateSchema as state } from './model';
import { workbenchProcedures } from './workbench-contract';

const id = z.string().trim().min(1).max(255);
const project = z.object({ projectId: id });
const graph = project.extend({ graphId: id });
const node = graph.extend({ nodeId: id });
const attempt = node.extend({ attemptId: id });

export const submitRequirementSchema = project.extend({
  intakeId: z.uuid(),
  templateId: id,
  requirement: z.string().trim().min(1).max(128_000),
  sourceBranch: gitBranchRefSchema,
});
export type SubmitRequirement = z.infer<typeof submitRequirementSchema>;

export const orchestrationDomain = 'orchestration' as const;
export const allRequirementsEventKey = 'requirements:all';
export const orchestrationContract = defineContract({
  ...workbenchProcedures,
  load: procedure({ input: project, output: state }),
  listRequirements: procedure({ input: z.object({}), output: z.array(projectRequirementSchema) }),
  submitRequirement: procedure({ input: submitRequirementSchema, output: z.void() }),
  retryIntake: procedure({ input: project.extend({ intakeId: z.uuid() }), output: z.void() }),
  deleteRequirement: procedure({ input: graph, output: z.void() }),
  openConversation: procedure({
    input: node,
    output: z.object({ taskId: id, conversationId: id }),
    callTimeoutMs: 0,
  }),
  start: procedure({ input: node, output: state, callTimeoutMs: 0 }),
  pause: procedure({ input: attempt.extend({ conversationId: id.nullable() }), output: state }),
  bindConversation: procedure({ input: attempt.extend({ conversationId: id }), output: state }),
  finish: procedure({
    input: attempt.extend({
      success: z.boolean(),
      error: z.string().max(8192).optional(),
      output: z.string().max(8000).optional(),
      conversationId: id.optional(),
    }),
    output: state,
  }),
  saveSettings: procedure({
    input: project.extend({
      execution: state.shape.execution.removeDefault().optional(),
      roles: state.shape.roles,
      templates: state.shape.templates,
    }),
    output: state,
  }),
  events: eventStream({ key: id, event: z.object({ projectId: id }) }),
});
