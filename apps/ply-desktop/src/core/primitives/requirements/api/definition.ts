import { defineVersionedSchema } from '@ply/core/primitives/versioned-schema/api';
import { z } from 'zod';

const id = z.string().trim().min(1).max(255);
const title = z.string().trim().min(1).max(500);
const text = z.string().trim().min(1).max(128_000);

// Persist only ref identity; a remote URL is not needed to locate its branch.
const storedSourceBranchSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('local'), branch: id }),
  z.object({
    type: z.literal('remote'),
    branch: id,
    remote: z.object({ name: id, url: z.string().transform(() => '') }),
  }),
]);

/** Provider-native selections, never permission settings. */
export const workflowExecutionSchema = z.object({
  provider: id,
  model: z.object({ key: z.string().regex(/model/i), value: id }).optional(),
  effort: z.object({ key: z.string().regex(/effort|thought|reasoning/i), value: id }).optional(),
});

export const workflowStepSchema = z.object({ id, title, roleId: id, deps: z.array(id).max(256) });

export const workflowNodeSchema = workflowStepSchema.extend({
  execution: workflowExecutionSchema,
  prompt: text,
  write: z.boolean(),
  status: z.enum(['pending', 'running', 'paused', 'completed', 'failed']),
  attemptId: id.nullable(),
  conversationId: id.nullable(),
  output: z.string().max(128_000).optional(),
});

export const requirementDefinitionSchema = z.object({
  version: z.literal('1'),
  title,
  requirement: text,
  templateId: id,
  sourceBranch: storedSourceBranchSchema,
  suggestedBranch: z.string().min(1).max(255).optional(),
  intakeId: z.uuid().optional(),
  nodes: z
    .array(workflowNodeSchema.extend({ taskId: id.nullable() }))
    .min(1)
    .max(256),
});

export const requirementDefinition = defineVersionedSchema()
  .initial('1', requirementDefinitionSchema)
  .build();
