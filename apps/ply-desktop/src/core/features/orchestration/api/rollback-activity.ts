import { z } from 'zod';

export const cleanupSchema = z.object({
  attemptId: z.string(),
  nodeId: z.string(),
  workspaceId: z.string().optional(),
  projectId: z.string().optional(),
  repositoryId: z.string().optional(),
  status: z.enum(['pending', 'cleaned', 'absent']),
  reason: z.string(),
});
export const revertSchema = z.object({
  repositoryId: z.string(),
  deliveryId: z.string(),
  mergedCommit: z.string(),
  revertCommit: z.string(),
  note: z.string(),
  targetHead: z.string(),
  pinRef: z.string(),
  recordedAt: z.string(),
});
export const activitySchema = z.object({
  version: z.literal(1),
  attempts: z.array(z.string()),
  cleanup: z.array(cleanupSchema),
  reverts: z.array(revertSchema),
});
