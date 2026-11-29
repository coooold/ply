import { describe, expect, it } from 'vitest';
import { pluginRegistry } from './registry';
import { isSupportedAgentProviderId } from './types';

describe('agent plugin registry', () => {
  it('ships only Codex and Claude and provides ACP for both', () => {
    const providers = pluginRegistry.getAll();
    expect(providers.map((provider) => provider.metadata.id)).toEqual(['codex', 'claude']);
    for (const provider of providers) {
      expect(isSupportedAgentProviderId(provider.metadata.id)).toBe(true);
      expect(provider.capabilities.acp.kind).toBe('supported');
      expect(provider.behavior.acp?.buildSpawn).toBeTypeOf('function');
    }
    expect(isSupportedAgentProviderId('opencode')).toBe(false);
    expect(isSupportedAgentProviderId(null)).toBe(false);
  });

  it.each([
    ['claude', '--model', 'opus[1m]'],
    ['claude', '--model', 'claude-fable-5-1[1m]'],
    ['claude', '--model', 'sonnet'],
    ['claude', '--model', 'haiku'],
    ['codex', '-m', 'gpt-6-sol'],
    ['codex', '-m', 'gpt-6-luna'],
  ])('offers %s model %s %s and preserves its ID in terminal argv', (providerId, flag, model) => {
    const provider = pluginRegistry.get(providerId)!;
    const models = provider.capabilities.models;
    expect(models.kind).toBe('selectable');
    if (models.kind !== 'selectable') throw new Error('Expected selectable models');
    expect(models.modelOptions[model]).toBeDefined();

    const command = provider.behavior.prompt!.buildCommand({
      cli: providerId,
      autoApprove: false,
      isResuming: false,
      model,
    });
    expect(command.args).toEqual([flag, model]);
  });

  it('keeps every shipped hook integration user-global', () => {
    const hookProviders = pluginRegistry
      .getAll()
      .filter((provider) => provider.capabilities.hooks.kind !== 'none');

    expect(hookProviders.map((provider) => provider.metadata.id)).toEqual(['codex', 'claude']);
    for (const provider of hookProviders) {
      expect(provider.capabilities.hooks).toMatchObject({ scope: 'global' });
    }
  });
});
