import {
  hostDependencyErrorSchema,
  hostDependencySelectionSchema,
  resolvedHostDependencySchema,
} from '@ply/core/primitives/host-dependencies/api';
import { hostRefSchema } from '@ply/core/primitives/host/api';
import {
  agentConfigAuthErrorSchema,
  agentConfigContract,
  agentConfigListSchema,
  hooksStatusSchema,
} from '@ply/core/runtimes/agent-config/api';
// The auth capability module directly: the plugins barrel drags in the plugin
// host and its node-only dependencies, which this isomorphic contract must not.
import { agentAuthStatusSchema } from '@ply/core/services/agent-plugins/api/plugins/capabilities/auth';
import { hostDependencyOperationProgressSchema } from '@ply/core/services/host-dependencies/api';
import { runtimeResolveErrorSchema } from '@ply/core/services/runtime-broker/api';
import { isSupportedAgentProviderId } from '@ply/plugins/agents/types';
import type { Result } from '@ply/shared';
import { defineContract, fallible, liveJob, liveModel, liveState, procedure } from '@ply/wire/rpc';
import { z } from 'zod';
import type {
  AgentInstallationStatus,
  AgentInstallError,
  AgentMetadata,
  AgentPayload,
  AgentSettings,
  AgentUninstallError,
  AgentUpdateError,
  InstallMethod,
} from '@core/primitives/agents/api';
import { generalAgentTaskExecutionSchema } from '@core/primitives/agents/api/general-agent-task-execution';
import type { ProviderCustomConfig } from '@core/primitives/app-settings/api';

const hostInputSchema = z.object({ host: hostRefSchema });
const supportedAgentIdSchema = z
  .string()
  .refine((id): boolean => isSupportedAgentProviderId(id), 'Unsupported Agent');
const agentInputSchema = hostInputSchema.extend({ id: supportedAgentIdSchema });
const providerInputSchema = hostInputSchema.extend({ providerId: supportedAgentIdSchema });
const agentsAuthErrorSchema = z.union([agentConfigAuthErrorSchema, runtimeResolveErrorSchema]);

export const agentsDomain = 'agents' as const;

export const agentsContract = defineContract({
  testGeneralAgentTask: procedure({
    input: z.strictObject({ execution: generalAgentTaskExecutionSchema }),
    output: z.object({ success: z.boolean(), message: z.string() }),
    callTimeoutMs: 0,
  }),
  // Static plugin-registry metadata (icons, display names); identical on every host.
  listMetadata: procedure({ input: z.void(), output: z.custom<AgentMetadata[]>() }),
  list: fallible({
    input: hostInputSchema,
    data: z.custom<AgentPayload[]>(),
    error: runtimeResolveErrorSchema,
  }),
  get: fallible({
    input: hostInputSchema.extend({ id: z.string() }),
    data: z.custom<AgentPayload | null>(),
    error: runtimeResolveErrorSchema,
  }),
  listAgentInstallationStatus: fallible({
    input: hostInputSchema,
    data: z.custom<AgentInstallationStatus[]>(),
    error: runtimeResolveErrorSchema,
  }),
  install: liveJob({
    input: agentInputSchema.extend({
      method: z.custom<InstallMethod>().optional(),
      elevate: z.boolean().optional(),
    }),
    progress: hostDependencyOperationProgressSchema,
    result: z.custom<AgentInstallationStatus>(),
    error: z.union([z.custom<AgentInstallError>(), runtimeResolveErrorSchema]),
  }),
  update: liveJob({
    input: agentInputSchema.extend({
      method: z.custom<InstallMethod>().optional(),
      elevate: z.boolean().optional(),
    }),
    progress: hostDependencyOperationProgressSchema,
    result: z.custom<AgentInstallationStatus>(),
    error: z.union([z.custom<AgentUpdateError>(), runtimeResolveErrorSchema]),
  }),
  uninstall: fallible({
    input: agentInputSchema.extend({ method: z.custom<InstallMethod>().optional() }),
    data: z.custom<Result<AgentInstallationStatus, AgentUninstallError>>(),
    error: runtimeResolveErrorSchema,
  }),
  getDefaultSettings: fallible({
    input: agentInputSchema,
    data: z.custom<ProviderCustomConfig>(),
    error: runtimeResolveErrorSchema,
  }),
  getSettings: fallible({
    input: agentInputSchema,
    data: z.custom<AgentSettings>(),
    error: runtimeResolveErrorSchema,
  }),
  updateSettings: fallible({
    input: agentInputSchema.extend({ config: z.custom<Partial<ProviderCustomConfig>>() }),
    data: z.void(),
    error: runtimeResolveErrorSchema,
  }),
  setUsedInstallation: fallible({
    input: agentInputSchema.extend({ selection: hostDependencySelectionSchema }),
    data: z.void(),
    error: z.union([hostDependencyErrorSchema, runtimeResolveErrorSchema]),
  }),
  resolveInstallation: fallible({
    input: agentInputSchema.extend({ selection: hostDependencySelectionSchema.optional() }),
    data: resolvedHostDependencySchema,
    error: z.union([hostDependencyErrorSchema, runtimeResolveErrorSchema]),
  }),
  refreshLatestVersion: fallible({
    input: agentInputSchema,
    data: z.void(),
    error: runtimeResolveErrorSchema,
  }),
  probeAll: fallible({
    input: hostInputSchema,
    data: z.void(),
    error: runtimeResolveErrorSchema,
  }),

  auth: liveModel({
    key: hostInputSchema,
    states: {
      list: liveState({ data: agentConfigListSchema }),
    },
  }),
  hooksStatus: fallible({
    input: agentConfigContract.hooksStatus.input.extend(providerInputSchema.shape),
    data: hooksStatusSchema,
    error: runtimeResolveErrorSchema,
  }),
  refreshAuthStatus: fallible({
    input: providerInputSchema,
    data: agentAuthStatusSchema,
    error: agentsAuthErrorSchema,
  }),
});

export type AgentsContract = typeof agentsContract;
