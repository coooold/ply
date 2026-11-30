import { hostRefSchema } from '@ply/core/primitives/host/api';
import {
  agentConfigContract,
  agentConfigSkillsErrorSchema,
  installedSkillsSchema,
} from '@ply/core/runtimes/agent-config/api';
import { runtimeResolveErrorSchema } from '@ply/core/services/runtime-broker/api';
import { defineContract, fallible, liveModel, liveState } from '@ply/wire/rpc';
import { z } from 'zod';
import { SKILL_HUB_MAX_URL_LENGTH, skillHubErrorSchema, skillHubStateSchema } from './skill-hub';

const hostInputSchema = z.object({ host: hostRefSchema });
const skillsErrorSchema = z.union([agentConfigSkillsErrorSchema, runtimeResolveErrorSchema]);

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
  installed: liveModel({
    key: hostInputSchema,
    states: {
      list: liveState({ data: installedSkillsSchema }),
    },
  }),
  install: fallible({
    input: agentConfigContract.installSkill.input.extend(hostInputSchema.shape),
    data: z.object({ skills: installedSkillsSchema }),
    error: skillsErrorSchema,
  }),
  remove: fallible({
    input: agentConfigContract.removeSkill.input.extend(hostInputSchema.shape),
    data: z.object({ skills: installedSkillsSchema }),
    error: skillsErrorSchema,
  }),
  create: fallible({
    input: agentConfigContract.createSkill.input.extend(hostInputSchema.shape),
    data: z.object({ skills: installedSkillsSchema }),
    error: skillsErrorSchema,
  }),
});

export type SkillsContract = typeof skillsContract;
