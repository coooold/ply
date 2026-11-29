import { formatHostRef, LOCAL_HOST_REF } from '@ply/core/primitives/host/api';
import { providerChoices } from '@ply/core/runtimes/acp/api/client';
import { isSupportedAgentProviderId } from '@ply/plugins/agents/types';
import { Input } from '@ply/ui/react/primitives';
import { useId } from 'react';
import { AgentSelector } from '@core/features/agents/contributions/browser/agent-selector';
import { useProviderSettings } from '@core/features/conversations/api/browser/provider-preferences';
import { selectCachedProviderOptions } from '@core/features/conversations/contributions/browser/provider-composer-options';
import { agentSupportsAcp } from '@core/primitives/agents/api';
import { defaultExecution, executionOptions, type AgentExecution } from '../api/model';

export function executionLabel(value: AgentExecution) {
  return [value.provider, value.model?.value ?? 'Agent 默认模型', value.effort?.value]
    .filter(Boolean)
    .join(' · ');
}

export function ExecutionProfileEditor({
  value,
  onChange,
}: {
  value: AgentExecution;
  onChange: (value: AgentExecution) => void;
}) {
  const id = useId();
  const supported = isSupportedAgentProviderId(value.provider);
  const { settings } = useProviderSettings(
    supported
      ? {
          host: formatHostRef(LOCAL_HOST_REF),
          providerId: value.provider,
        }
      : null
  );
  const catalog = selectCachedProviderOptions(settings.catalogs, executionOptions(value));
  return (
    <div className="flex flex-wrap items-end gap-3">
      <div>
        <span className="block text-sm">执行 Agent</span>
        <AgentSelector
          aria-label="执行 Agent"
          value={supported ? value.provider : null}
          getDisabledReason={(a) => (agentSupportsAcp(a.capabilities) ? null : '不支持 ACP 对话')}
          onChange={(provider) => {
            if (provider !== value.provider)
              onChange(provider === 'codex' ? defaultExecution() : { provider });
          }}
        />
        {!supported && (
          <p role="status" className="text-xs text-foreground-muted">
            原代理 {value.provider} 已不受支持，请选择 Codex 或 Claude Code。
          </p>
        )}
      </div>
      {supported &&
        (['model', 'effort'] as const).map((field) => {
          const model = field === 'model';
          const option = catalog.find(
            (o) => o.type === 'select' && o.category === (model ? 'model' : 'thought_level')
          );
          const choices = option ? providerChoices(option) : [];
          const key = option?.id ?? value[field]?.key ?? (model ? 'model' : 'reasoning_effort');
          return (
            <label key={field} className="text-sm">
              {model ? '模型' : '推理强度'}
              <Input
                list={id + field}
                value={value[field]?.value ?? ''}
                placeholder="使用 Agent 默认值"
                onChange={(e) =>
                  onChange({
                    ...value,
                    [field]: e.target.value ? { key, value: e.target.value } : undefined,
                    ...(model && e.target.value !== value.model?.value
                      ? { effort: undefined }
                      : {}),
                  })
                }
              />
              <datalist id={id + field}>
                {choices.map((c) => (
                  <option key={c.value} value={c.value}>
                    {c.name}
                  </option>
                ))}
                {value.provider === 'codex' &&
                  !choices.length &&
                  (model ? ['gpt-6.2-sol'] : ['low', 'medium', 'high']).map((v) => (
                    <option key={v} value={v} />
                  ))}
              </datalist>
            </label>
          );
        })}
    </div>
  );
}
