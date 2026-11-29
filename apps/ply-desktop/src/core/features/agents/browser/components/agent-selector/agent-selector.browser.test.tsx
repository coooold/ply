import '@ply/ui/style.css';
import type { AgentProviderId } from '@ply/plugins/agents/types';
import React, { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { AgentSelector } from '@core/features/agents/contributions/browser/agent-selector';

const mocks = vi.hoisted(() => ({
  options: [
    { label: 'Codex', agentId: 'codex', disabledReason: undefined as string | undefined },
    { label: 'Claude Code', agentId: 'claude', disabledReason: undefined as string | undefined },
  ],
}));

vi.mock(
  '@core/features/agents/api/browser/components/agent-selector/use-agent-availability',
  () => ({ useAgentAvailability: () => mocks.options })
);

vi.mock('@core/features/agents/browser/components/agent-selector/agent-info-card', async () => {
  const { createElement } = await import('react');
  return {
    AgentInfoCard: ({ id }: { id: string }) =>
      createElement('div', { 'data-testid': 'agent-details' }, `Details for ${id}`),
  };
});

vi.mock('@core/features/agents/contributions/browser/agent-icon', async () => {
  const { createElement } = await import('react');
  return {
    AgentIcon: ({ id }: { id: string }) =>
      createElement('span', { 'aria-hidden': true, 'data-agent-icon': id }),
  };
});

beforeAll(() => {
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
});

describe('AgentSelector', () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    mocks.options[1].disabledReason = undefined;
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
  });

  it('shows both inline options and applies a single selection by click or keyboard', async () => {
    const onChange = vi.fn();
    function Controlled() {
      const [value, setValue] = useState<AgentProviderId>('codex');
      return (
        <AgentSelector
          value={value}
          onChange={(id) => {
            setValue(id);
            onChange(id);
          }}
        />
      );
    }

    await act(async () => root.render(<Controlled />));

    expect(page.getByRole('radiogroup', { name: '代理' }).element()).toBeDefined();
    await expect.element(page.getByRole('combobox')).not.toBeInTheDocument();
    const codex = page.getByRole('radio', { name: 'Codex' });
    const claude = page.getByRole('radio', { name: 'Claude Code' });
    await expect.element(codex).toBeChecked();
    await expect.element(claude).not.toBeChecked();

    await act(async () => page.getByText('Claude Code', { exact: true }).click());
    await expect.element(claude).toBeChecked();
    await expect.element(codex).not.toBeChecked();
    expect(onChange).toHaveBeenLastCalledWith('claude');

    await act(async () => {
      const control = claude.element() as HTMLElement;
      control.focus();
      control.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    });
    await expect.element(codex).toBeChecked();
    expect(onChange).toHaveBeenLastCalledWith('codex');
  });

  it('shows installation details when an unavailable option is hovered', async () => {
    mocks.options[1].disabledReason = '未安装';
    const onChange = vi.fn();
    await act(async () => root.render(<AgentSelector value={null} onChange={onChange} />));

    const claude = page.getByRole('radio', { name: 'Claude Code' });
    await expect.element(claude).toBeDisabled();
    await expect.element(claude).not.toBeChecked();
    await expect.element(claude).toHaveAccessibleDescription('未安装');

    const label = page.getByText('Claude Code', { exact: true });
    await act(async () => (label.element() as HTMLElement).click());
    expect(onChange).not.toHaveBeenCalled();

    await act(async () => {
      await label.hover();
      await new Promise((resolve) => setTimeout(resolve, 550));
    });
    await expect.element(page.getByText('Details for claude')).toBeVisible();
  });
});
