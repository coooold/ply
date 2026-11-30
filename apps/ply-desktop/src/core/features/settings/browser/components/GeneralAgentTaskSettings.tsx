import { formatHostRef, LOCAL_HOST_REF } from '@ply/core/primitives/host/api';
import { providerChoices } from '@ply/core/runtimes/acp/api/client';
import { Button, Select } from '@ply/ui/react/primitives';
import { useRef, useState } from 'react';
import { getAgentsClient } from '@core/features/agents/api/browser/client';
import { useAgents } from '@core/features/agents/api/browser/use-agents';
import { useProviderSettings } from '@core/features/conversations/api/browser/provider-preferences';
import { selectCachedProviderOptions } from '@core/features/conversations/contributions/browser/provider-composer-options';
import {
  DEFAULT_GENERAL_AGENT_PROVIDER,
  type GeneralAgentTaskExecution,
} from '@core/primitives/agents/api/general-agent-task-execution';
import { useAppSettingsKey } from '../../api/browser/use-app-settings-key';
import { SettingRow } from './SettingRow';

type Choice = { id: string; label: string };
type TestResult = { success: boolean; message: string };

const defaultChoice = { id: '__provider_default__', label: '跟随 Agent 默认值' };
const providers = [
  { id: 'codex', label: 'Codex' },
  { id: 'claude', label: 'Claude Code' },
];
const effortLabels: Record<string, string> = {
  minimal: '极低',
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '很高',
  max: '最高',
};

function optionLabel(options: Choice[], id: string) {
  return options.find((option) => option.id === id)?.label ?? id;
}

function AgentTaskSelect({
  label,
  choices,
  selected,
  disabled,
  onChange,
}: {
  label: string;
  choices: Choice[];
  selected: string;
  disabled: boolean;
  onChange: (id: string) => void;
}) {
  const options = choices.some(({ id }) => id === selected)
    ? choices
    : [...choices, { id: selected, label: selected }];

  return (
    <Select.Root
      disabled={disabled}
      value={selected}
      onValueChange={(id) => {
        if (id !== null) onChange(id);
      }}
    >
      <Select.Trigger aria-label={label} className="w-44 justify-between">
        <Select.Value>{optionLabel(options, selected)}</Select.Value>
      </Select.Trigger>
      <Select.Content align="end">
        {options.map(({ id, label: name }) => (
          <Select.Item key={id} value={id}>
            {name}
          </Select.Item>
        ))}
      </Select.Content>
    </Select.Root>
  );
}

export function GeneralAgentTaskSettings() {
  const { value, isLoading, isSaving, updateAsync } = useAppSettingsKey('generalAgentTask');
  const { data: agents } = useAgents(LOCAL_HOST_REF);
  const selectedProvider = value?.provider ?? DEFAULT_GENERAL_AGENT_PROVIDER;
  const { settings } = useProviderSettings(
    value ? { host: formatHostRef(LOCAL_HOST_REF), providerId: selectedProvider } : null
  );
  const profile: Record<string, string> = value?.model
    ? { [value.model.key]: value.model.value }
    : {};
  const catalog = selectCachedProviderOptions(settings.catalogs, profile);
  const discoveredModels = catalog.find(
    (choice) => choice.type === 'select' && choice.category === 'model' && choice.id === 'model'
  );
  const installedModels = agents?.find(({ id }) => id === selectedProvider)?.capabilities.models;
  const modelChoices = discoveredModels
    ? providerChoices(discoveredModels).map((choice) => ({ id: choice.value, label: choice.name }))
    : installedModels?.kind === 'selectable'
      ? Object.entries(installedModels.modelOptions).map(([id, option]) => ({
          id,
          label: option.name,
        }))
      : [];
  const effortKey = selectedProvider === 'codex' ? 'reasoning_effort' : 'effort';
  const discoveredEfforts = catalog.find(
    (choice) => choice.type === 'select' && choice.id === effortKey
  );
  const effortChoices = discoveredEfforts
    ? providerChoices(discoveredEfforts).map((choice) => ({
        id: choice.value,
        label: effortLabels[choice.value] ?? choice.name,
      }))
    : ['low', 'medium', 'high', 'xhigh', ...(selectedProvider === 'claude' ? ['max'] : [])].map(
        (id) => ({
          id,
          label: effortLabels[id],
        })
      );
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState<TestResult>();
  const locked = useRef(false);
  const disabled = testing || isSaving || !value;

  async function change(next: GeneralAgentTaskExecution) {
    if (disabled || locked.current) return;
    locked.current = true;
    setResult(undefined);
    try {
      await updateAsync(next);
    } catch {
      setResult({ success: false, message: '未能保存通用 Agent 任务配置，请重试。' });
    } finally {
      locked.current = false;
    }
  }

  async function test() {
    if (disabled || locked.current || !value) return;
    locked.current = true;
    setTesting(true);
    setResult(undefined);
    try {
      setResult(await (await getAgentsClient()).testGeneralAgentTask({ execution: value }));
    } catch {
      setResult({ success: false, message: '无法完成 Agent 测试，请重试。' });
    } finally {
      locked.current = false;
      setTesting(false);
    }
  }

  return (
    <div
      id="general-agent-task"
      className="flex flex-col gap-6 rounded-(--em-radius-lg) bg-(--em-surface-base) p-4"
    >
      <SettingRow
        title="Agent 类型"
        description="用于需求分析、澄清等由 ply 发起的通用任务，不更改开发任务和聊天已经选定的 Agent。"
        control={
          <AgentTaskSelect
            label="Agent 类型"
            choices={providers}
            selected={selectedProvider}
            disabled={disabled}
            onChange={(id) => {
              if ((id === 'codex' || id === 'claude') && id !== selectedProvider)
                void change({ provider: id, model: undefined, effort: undefined });
            }}
          />
        }
      />
      <SettingRow
        title="模型"
        control={
          <AgentTaskSelect
            label="模型"
            choices={[defaultChoice, ...modelChoices.filter(({ id }) => id !== 'default')]}
            selected={value?.model?.value ?? defaultChoice.id}
            disabled={disabled}
            onChange={(id) => {
              if (!value) return;
              void change({
                ...value,
                model: id === defaultChoice.id ? undefined : { key: 'model', value: id },
                effort: undefined,
              });
            }}
          />
        }
      />
      <SettingRow
        title="思考强度"
        control={
          <AgentTaskSelect
            label="思考强度"
            choices={[defaultChoice, ...effortChoices.filter(({ id }) => id !== 'default')]}
            selected={value?.effort?.value ?? defaultChoice.id}
            disabled={disabled}
            onChange={(id) => {
              if (!value) return;
              const effort = id === defaultChoice.id ? undefined : id;
              if (value.provider === 'codex')
                void change({
                  ...value,
                  effort: effort ? { key: 'reasoning_effort', value: effort } : undefined,
                });
              else
                void change({
                  ...value,
                  effort: effort ? { key: 'effort', value: effort } : undefined,
                });
            }}
          />
        }
      />
      <SettingRow
        title="测试配置"
        description="使用当前配置执行一条简短任务，不发送任何项目或需求内容。"
        control={
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={disabled}
            onClick={() => void test()}
          >
            {testing ? '测试中…' : '测试'}
          </Button>
        }
      />
      {!value && (
        <p role={isLoading ? 'status' : 'alert'} className="text-sm text-foreground-muted">
          {isLoading
            ? '正在读取通用 Agent 配置…'
            : '无法读取通用 Agent 配置，请重新打开设置后重试。'}
        </p>
      )}
      {result && (
        <p role={result.success ? 'status' : 'alert'} className="text-sm wrap-anywhere">
          {result.message}
        </p>
      )}
    </div>
  );
}
