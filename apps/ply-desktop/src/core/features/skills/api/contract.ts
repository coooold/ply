import { defineContract, fallible, liveModel, liveState } from '@ply/wire/rpc';
import { z } from 'zod';
import { SKILL_HUB_MAX_URL_LENGTH, skillHubErrorSchema, skillHubStateSchema } from './skill-hub';

export const skillsDomain = 'skills' as const;

export const skillsContract = defineContract({
  skillHub: liveModel({
    key: z.void(),
    states: { state: liveState({ data: skillHubStateSchema }) },
  }),
  configureSkillHub: fallible({
    input: z.strictObject({ url: z.string().max(SKILL_HUB_MAX_URL_LENGTH) }),
    data: skillHubStateSchema,
    error: skillHubErrorSchema,
  }),
  updateSkillHub: fallible({
    input: z.void(),
    data: skillHubStateSchema,
    error: skillHubErrorSchema,
    callTimeoutMs: 45_000,
  }),
});

export type SkillsContract = typeof skillsContract;
