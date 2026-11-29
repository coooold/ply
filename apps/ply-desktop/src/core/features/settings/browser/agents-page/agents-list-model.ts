import { isSupportedAgentProviderId } from '@ply/plugins/agents/types';
import { createListView, createTextMatcher, type ExternalListSource } from '@ply/ui/react/patterns';
import type { AgentPayload } from '@core/primitives/agents/api';

export const AGENTS_SECTION_INSTALLED = 'Installed';
export const AGENTS_SECTION_RECOMMENDED = 'Recommended';
const AGENTS_SECTION_ORDER = [AGENTS_SECTION_INSTALLED, AGENTS_SECTION_RECOMMENDED];

/** The slice of an agent payload the list model reads; tests build just this. */
export type AgentListItem = Pick<AgentPayload, 'id' | 'name' | 'status'>;

function agentSectionLabel(agent: AgentListItem): string {
  return agent.status === 'available' ? AGENTS_SECTION_INSTALLED : AGENTS_SECTION_RECOMMENDED;
}

/**
 * The list-view state layer for the CLI agents list: an externally owned source
 * (the component bridges its query via `useQueryListSource`) whose items the
 * model name-sorts, with immediate search over the agent name and the two
 * fixed Installed / Recommended sections (empty sections are
 * dropped by the grouping pipeline).
 */
export function createAgentsListView<T extends AgentListItem>(source: ExternalListSource<T>) {
  return createListView({
    getItemId: (agent: T) => agent.id,
    source: {
      ...source,
      items: () =>
        source
          .items()
          .filter((agent) => isSupportedAgentProviderId(agent.id))
          .sort((left, right) => left.name.localeCompare(right.name)),
    },
    search: {
      kind: 'sync',
      predicate: createTextMatcher((agent: T) => [agent.name]),
    },
    sections: {
      by: agentSectionLabel,
      order: AGENTS_SECTION_ORDER,
    },
  });
}
