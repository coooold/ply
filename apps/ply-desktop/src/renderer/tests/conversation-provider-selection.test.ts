import { asAgentProviderId } from '@ply/plugins/agents/types';
import { describe, expect, it } from 'vitest';
import { resolveConversationProviderSelection } from '@core/features/conversations/browser/provider-selection';

const agent = asAgentProviderId;
const orderedProviderIds = [agent('codex'), agent('claude')];

describe('resolveConversationProviderSelection', () => {
  it('keeps default provider while availability is unknown', () => {
    const selection = resolveConversationProviderSelection({
      orderedProviderIds,
      defaultProviderId: agent('claude'),
      providerOverride: null,
      installedProviderIds: [],
      availabilityKnown: false,
    });

    expect(selection.providerId).toBe('claude');
    expect(selection.createDisabled).toBe(false);
  });

  it('falls back to the first installed provider when default is unavailable', () => {
    const selection = resolveConversationProviderSelection({
      orderedProviderIds,
      defaultProviderId: agent('claude'),
      providerOverride: null,
      installedProviderIds: [agent('codex')],
      availabilityKnown: true,
    });

    expect(selection.providerId).toBe('codex');
    expect(selection.createDisabled).toBe(false);
  });

  it('disables creation when no agents are installed', () => {
    const selection = resolveConversationProviderSelection({
      orderedProviderIds,
      defaultProviderId: agent('claude'),
      providerOverride: null,
      installedProviderIds: [],
      availabilityKnown: true,
    });

    expect(selection.providerId).toBeNull();
    expect(selection.createDisabled).toBe(true);
  });

  it('honors an explicit provider override', () => {
    const selection = resolveConversationProviderSelection({
      orderedProviderIds,
      defaultProviderId: agent('claude'),
      providerOverride: agent('codex'),
      installedProviderIds: [agent('codex')],
      availabilityKnown: true,
    });

    expect(selection.providerId).toBe('codex');
    expect(selection.createDisabled).toBe(false);
  });

  it('does not default to an installed provider when an explicit replacement is required', () => {
    const params = {
      orderedProviderIds,
      defaultProviderId: agent('claude'),
      recentProviderId: agent('codex'),
      installedProviderIds: [agent('codex'), agent('claude')],
      requireExplicitProvider: true,
      availabilityKnown: true,
    };
    expect(resolveConversationProviderSelection({ ...params, providerOverride: null })).toEqual({
      providerId: null,
      createDisabled: true,
    });
    expect(
      resolveConversationProviderSelection({ ...params, providerOverride: agent('codex') })
    ).toEqual({ providerId: 'codex', createDisabled: false });
  });

  it('prefers the last used agent over the default', () => {
    expect(
      resolveConversationProviderSelection({
        orderedProviderIds,
        defaultProviderId: agent('claude'),
        providerOverride: null,
        recentProviderId: agent('codex'),
        installedProviderIds: orderedProviderIds,
        availabilityKnown: true,
      })
    ).toEqual({ providerId: 'codex', createDisabled: false });
  });

  it('honors a new selection over the last used agent', () => {
    expect(
      resolveConversationProviderSelection({
        orderedProviderIds,
        defaultProviderId: agent('codex'),
        providerOverride: agent('claude'),
        recentProviderId: agent('codex'),
        installedProviderIds: orderedProviderIds,
        availabilityKnown: true,
      })
    ).toEqual({ providerId: 'claude', createDisabled: false });
  });

  it.each([
    { installed: [agent('claude')], eligible: orderedProviderIds },
    { installed: orderedProviderIds, eligible: [agent('claude')] },
  ])('ignores an uninstalled or ineligible last used agent (%#)', ({ installed, eligible }) => {
    expect(
      resolveConversationProviderSelection({
        orderedProviderIds,
        defaultProviderId: agent('claude'),
        providerOverride: null,
        recentProviderId: agent('codex'),
        installedProviderIds: installed,
        eligibleProviderIds: new Set(eligible),
        availabilityKnown: true,
      })
    ).toEqual({ providerId: 'claude', createDisabled: false });
  });

  it('falls back to an installed eligible provider instead of an ineligible default or override', () => {
    const selection = resolveConversationProviderSelection({
      orderedProviderIds,
      defaultProviderId: agent('claude'),
      providerOverride: agent('claude'),
      installedProviderIds: orderedProviderIds,
      eligibleProviderIds: new Set([agent('codex')]),
      availabilityKnown: true,
    });

    expect(selection).toEqual({ providerId: 'codex', createDisabled: false });
  });

  it('ignores removed agents cached by older installations', () => {
    const legacy = agent('qwen');
    const selection = resolveConversationProviderSelection({
      orderedProviderIds: [legacy, ...orderedProviderIds],
      defaultProviderId: legacy,
      providerOverride: legacy,
      recentProviderId: legacy,
      installedProviderIds: [legacy, agent('codex')],
      availabilityKnown: true,
    });

    expect(selection).toEqual({ providerId: 'codex', createDisabled: false });
  });

  it('does not select a terminal-only agent while chat agent availability is loading', () => {
    const selection = resolveConversationProviderSelection({
      orderedProviderIds,
      defaultProviderId: agent('claude'),
      providerOverride: null,
      installedProviderIds: [],
      eligibleProviderIds: new Set([agent('codex')]),
      availabilityKnown: false,
    });

    expect(selection).toEqual({ providerId: null, createDisabled: true });
  });
});
