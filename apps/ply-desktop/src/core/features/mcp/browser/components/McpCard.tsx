import type { McpProvidersResponse, McpServer } from '@ply/core/primitives/mcp/api';
import type { AgentProviderId } from '@ply/plugins/agents/types';
import { CardGridItem } from '@ply/ui/react/components';
import { Button, Tooltip } from '@ply/ui/react/primitives';
import { Globe, Pencil, Terminal } from 'lucide-react';
import React from 'react';
import { AgentIcon } from '@core/features/agents/contributions/browser/agent-icon';
import { McpServerIcon } from '@core/features/mcp/browser/mcpIcons';

interface McpCardProps {
  server: McpServer;
  /** Host-scoped provider list from the owning panel's `useMcps(host)`. */
  providers: McpProvidersResponse[];
  onEdit: (server: McpServer) => void;
}

const MAX_VISIBLE_PROVIDERS = 5;

export const McpCard: React.FC<McpCardProps> = ({ server, providers, onEdit }) => {
  const { name, transport } = server;
  const agentIds = new Set(providers.map((provider) => provider.id));
  const syncedProviders = server.providers.filter((id) => agentIds.has(id)) as AgentProviderId[];
  const visibleProviders = syncedProviders.slice(0, MAX_VISIBLE_PROVIDERS);
  const hiddenProviderCount = syncedProviders.length - visibleProviders.length;

  const handleClick = () => onEdit(server);

  return (
    <CardGridItem
      role="button"
      tabIndex={0}
      onClick={handleClick}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          handleClick();
        }
      }}
      className="group relative"
    >
      <McpServerIcon name={name} iconKey={name} />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <div className="flex min-w-0 items-center gap-2">
          <h3 className="text-smd min-w-0 truncate">{name}</h3>
          <span className="inline-flex shrink-0 items-center gap-0.5 rounded bg-background-2 px-1 py-0.5 text-micro text-foreground-muted">
            {transport === 'http' ? <Globe className="size-2" /> : <Terminal className="size-2" />}
            {transport}
          </span>
        </div>
        <p className="line-clamp-1 text-xs text-foreground-muted">{transport} server</p>
        {syncedProviders.length > 0 && (
          <div className="mt-1.5 flex flex-wrap items-center gap-1">
            {visibleProviders.map((id) => (
              <AgentIcon key={id} id={id} size={14} className="rounded-sm" />
            ))}
            {hiddenProviderCount > 0 && (
              <span className="text-micro leading-none text-foreground-muted">
                +{hiddenProviderCount}
              </span>
            )}
          </div>
        )}
      </div>

      <div className="absolute inset-y-0 right-0 flex items-center gap-1 rounded-r-lg bg-linear-to-r from-transparent to-background-2 pr-3 pl-10 opacity-0 transition-opacity group-hover:opacity-100">
        <Tooltip.Root>
          <Tooltip.Trigger
            render={
              <Button
                size="sm"
                icon
                variant="ghost"
                onClick={(e: React.MouseEvent<HTMLButtonElement>) => {
                  e.stopPropagation();
                  handleClick();
                }}
                aria-label={`Edit ${name}`}
              >
                <Pencil className="h-4 w-4" />
              </Button>
            }
          />
          <Tooltip.Content>Edit</Tooltip.Content>
        </Tooltip.Root>
      </div>
    </CardGridItem>
  );
};
