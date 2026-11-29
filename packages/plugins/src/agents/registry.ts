// The single plugin registry
import type { CLIAgentPluginProvider } from '@ply/core/services/agent-plugins/api/plugins';
import { createPluginRegistry } from '@ply/shared/plugins';
import { provider as claude } from './impl/claude';
import { provider as codex } from './impl/codex';
import { SUPPORTED_AGENT_IDS, type SupportedAgentProviderId } from './types';

export { asAgentProviderId } from './types';
export type { AgentProviderId } from './types';

export const pluginRegistry = createPluginRegistry<CLIAgentPluginProvider>();

const providers = { codex, claude } satisfies Record<
  SupportedAgentProviderId,
  CLIAgentPluginProvider
>;

for (const id of SUPPORTED_AGENT_IDS) {
  pluginRegistry.register(providers[id]);
}
