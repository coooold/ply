import { z } from 'zod';

// A progress frame contains only host-projected display data, never an ACP transcript.
export const requirementAnalysisProgressSchema = z.object({
  attemptId: z.string().min(1).max(255),
  jobId: z.string().min(1).max(255),
  sequence: z.number().int().nonnegative(),
  phase: z.enum(['preparing', 'analyzing', 'writing', 'repairing', 'reviewing', 'validating']),
  provider: z.enum(['codex', 'claude']).optional(),
  markdown: z.string().max(128_000).optional(),
});
export type RequirementAnalysisProgress = z.infer<typeof requirementAnalysisProgressSchema>;
