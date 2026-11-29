import type { AgentProviderId } from '@ply/plugins/agents/types';
import { RadioGroup } from '@ply/ui/react/primitives';
import { useId, useState, type ReactNode } from 'react';
import type { AgentDisableReason } from '@core/features/agents/api/browser/components/agent-selector/agent-selector-options';
import { useAgentAvailability } from '@core/features/agents/api/browser/components/agent-selector/use-agent-availability';
import { AgentIcon } from '@core/features/agents/contributions/browser/agent-icon';
import { cn } from '@core/primitives/styling/browser/cn';
import { AgentHoverCard, useAgentHoverCard } from './agent-hover-card';

interface AgentSelectorProps {
  value: AgentProviderId | null;
  onChange: (agent: AgentProviderId) => void;
  disabled?: boolean;
  className?: string;
  connectionId?: string;
  getDisabledReason?: AgentDisableReason;
  autoFocus?: boolean;
  'aria-label'?: string;
  trailingControl?: ReactNode;
}

export function AgentSelector({
  value,
  onChange,
  disabled = false,
  className,
  connectionId,
  getDisabledReason,
  autoFocus = false,
  'aria-label': ariaLabel = '代理',
  trailingControl,
}: AgentSelectorProps) {
  const baseId = useId();
  const [anchorEl, setAnchorEl] = useState<HTMLDivElement | null>(null);
  const hoverCard = useAgentHoverCard();
  const options = useAgentAvailability({ connectionId, getDisabledReason, value });
  const enabledOptions = options.filter((item) => !item.disabledReason);
  const focusId =
    enabledOptions.find((item) => item.agentId === value)?.agentId ?? enabledOptions[0]?.agentId;

  return (
    <div ref={setAnchorEl} className={cn('flex min-w-0 flex-wrap items-center gap-3', className)}>
      {options.length > 0 ? (
        <RadioGroup.Root
          layout="inline"
          value={value ?? ''}
          onValueChange={(next) => {
            const option = enabledOptions.find((item) => item.agentId === next);
            if (!option || disabled) return;
            hoverCard.close();
            onChange(option.agentId);
          }}
          disabled={disabled}
          aria-label={ariaLabel}
        >
          {options.map(({ agentId, label, disabledReason }) => {
            const labelId = `${baseId}-${agentId}-label`;
            const reasonId = `${baseId}-${agentId}-reason`;
            const optionDisabled = disabled || Boolean(disabledReason);
            return (
              <label
                key={agentId}
                className={cn(
                  'flex items-center gap-2 py-1 text-sm',
                  optionDisabled ? 'cursor-not-allowed text-foreground-muted' : 'cursor-pointer'
                )}
                {...(!disabled ? hoverCard.getRowHoverProps(agentId) : {})}
              >
                <RadioGroup.Item
                  value={agentId}
                  disabled={optionDisabled}
                  aria-labelledby={labelId}
                  aria-describedby={disabledReason ? reasonId : undefined}
                  data-autofocus={autoFocus && !disabled && agentId === focusId ? true : undefined}
                />
                <AgentIcon id={agentId} size={16} className="rounded-sm" />
                <span id={labelId}>{label}</span>
                {disabledReason && (
                  <span id={reasonId} className="text-xs text-foreground-muted">
                    {disabledReason}
                  </span>
                )}
              </label>
            );
          })}
        </RadioGroup.Root>
      ) : (
        <span className="text-sm text-foreground-muted">暂无可选代理</span>
      )}
      {trailingControl}
      {!disabled && (
        <AgentHoverCard anchor={anchorEl} controller={hoverCard} connectionId={connectionId} />
      )}
    </div>
  );
}
