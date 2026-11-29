import { sshConnectionIdOf, type HostRef } from '@ply/core/primitives/host/api';
import type { McpProvidersResponse } from '@ply/core/primitives/mcp/api';
import { isSupportedAgentProviderId } from '@ply/plugins/agents/types';
import { Button, Checkbox, Field } from '@ply/ui/react/primitives';
import { useId, useState } from 'react';
import {
  AgentHoverCard,
  useAgentHoverCard,
} from '@core/features/agents/contributions/browser/agent-hover-card';
import { AgentIcon } from '@core/features/agents/contributions/browser/agent-icon';
import { cn } from '@core/primitives/styling/browser/cn';

interface SyncToAgentsSectionProps {
  host: HostRef;
  providers: McpProvidersResponse[];
  selectedProviders: string[];
  onToggle: (id: string) => void;
  onSetAll: (ids: string[]) => void;
}

export function SyncToAgentsSection({
  host,
  providers,
  selectedProviders,
  onToggle,
  onSetAll,
}: SyncToAgentsSectionProps) {
  const labelId = useId();
  const [anchorEl, setAnchorEl] = useState<HTMLDivElement | null>(null);
  const hoverCard = useAgentHoverCard();
  const supportedProviders = providers.filter(({ id }) => isSupportedAgentProviderId(id));
  const selectedProviderIds = new Set(selectedProviders);
  const installedProviders = supportedProviders.filter((provider) => provider.installed);

  return (
    <Field.Root>
      <div className="flex items-center justify-between gap-3">
        <span id={labelId} className="text-sm font-medium">
          Sync to agents
        </span>
        <Button
          type="button"
          variant="link"
          size="sm"
          className="h-auto p-0 text-xs"
          disabled={installedProviders.length === 0}
          onClick={() => onSetAll(installedProviders.map((provider) => provider.id))}
        >
          Sync to all installed agents
        </Button>
      </div>
      <div
        ref={setAnchorEl}
        role="group"
        aria-labelledby={labelId}
        className="flex flex-wrap items-center gap-3"
      >
        {supportedProviders.map(({ id, name, installed }) => {
          const checked = selectedProviderIds.has(id);
          const disabled = !installed && !checked;
          const optionLabel = `${labelId}-${id}-label`;
          const optionReason = `${labelId}-${id}-reason`;
          return (
            <label
              key={id}
              className={cn(
                'flex items-center gap-2 py-1 text-sm',
                disabled ? 'cursor-not-allowed text-foreground-muted' : 'cursor-pointer'
              )}
              {...hoverCard.getRowHoverProps(id)}
            >
              <Checkbox
                checked={checked}
                disabled={disabled}
                aria-labelledby={optionLabel}
                aria-describedby={!installed ? optionReason : undefined}
                onCheckedChange={() => {
                  hoverCard.close();
                  onToggle(id);
                }}
              />
              <AgentIcon id={id} size={16} className="rounded-sm" />
              <span id={optionLabel}>{name}</span>
              {!installed && (
                <span id={optionReason} className="text-xs text-foreground-muted">
                  Not installed
                </span>
              )}
            </label>
          );
        })}
      </div>
      <AgentHoverCard
        anchor={anchorEl}
        controller={hoverCard}
        connectionId={sshConnectionIdOf(host)}
      />
    </Field.Root>
  );
}
