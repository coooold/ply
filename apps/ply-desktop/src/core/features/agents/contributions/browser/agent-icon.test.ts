import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { AgentIcon } from '@core/features/agents/contributions/browser/agent-icon';

vi.mock('@core/primitives/theme/browser', () => ({
  useTheme: () => ({ effectiveTheme: 'emdark' }),
}));
vi.mock('@core/features/agents/api/browser/use-agent-metadata', async () => {
  const { buildAgentMetadataList } =
    await import('@core/features/agents/node/agent-payload-builder');
  const agents = buildAgentMetadataList();
  return { useAgentIcon: (id: string) => agents.find((agent) => agent.id === id)?.icon ?? null };
});

describe('AgentIcon', () => {
  it('renders nothing for an unknown agent id', () => {
    const html = renderToStaticMarkup(createElement(AgentIcon, { id: 'unknown-agent-xyz' }));
    expect(html).toBe('');
  });

  it('renders the Codex SVG in dark mode', () => {
    const html = renderToStaticMarkup(createElement(AgentIcon, { id: 'codex', size: 16 }));
    expect(html).toContain('<svg');
    expect(html).not.toContain('invert');
  });

  it('applies grayscale class when grayscale prop is true', () => {
    const html = renderToStaticMarkup(
      createElement(AgentIcon, { id: 'claude', size: 16, grayscale: true })
    );
    expect(html).toContain('grayscale');
  });

  it('passes className to the wrapper span', () => {
    const html = renderToStaticMarkup(
      createElement(AgentIcon, { id: 'claude', size: 16, className: 'rounded-sm' })
    );
    expect(html).toContain('rounded-sm');
  });
});
