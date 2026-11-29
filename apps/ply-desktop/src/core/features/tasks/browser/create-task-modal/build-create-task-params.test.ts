import { asAgentProviderId, type AgentProviderId } from '@ply/plugins/agents/types';
import { describe, expect, it } from 'vitest';
import { emptyProviderSettings } from '@core/features/conversations/api/provider-settings';
import type { InitialConversationState } from '@core/features/tasks/contributions/browser/task-config/initial-conversation-section';
import { buildInitialConversation } from './build-create-task-params';

const agent = asAgentProviderId;

function makeInitialConversationState(
  provider: AgentProviderId,
  overrides: Partial<InitialConversationState> = {}
): InitialConversationState {
  return {
    provider,
    settingsReady: true,
    settings: emptyProviderSettings,
    options: {},
    setOption: () => {},
    flushSettings: async () => {},
    setProvider: () => {},
    prompt: 'Check this',
    setPrompt: () => {},
    issueContext: null,
    setIssueContext: () => {},
    autoApprove: false,
    setAutoApprove: () => {},
    issueContextEditorOpen: false,
    setIssueContextEditorOpen: () => {},
    model: null,
    setModel: () => {},
    chatOnly: true,
    useChatUi: false,
    setUseChatUi: () => {},
    initialPromptSupported: true,
    issueMentionContexts: {},
    setIssueMentionContext: () => {},
    ...overrides,
  };
}

describe('buildInitialConversation', () => {
  it('builds a chat queue without terminal settings', () => {
    const conversation = buildInitialConversation(
      makeInitialConversationState(agent('claude'), {
        prompt: 'Check (issue:github:123)',
        model: 'ignored-plugin-model',
        options: { model: 'astra', reasoning_effort: 'xhigh' },
        issueContext: 'Pinned issue context',
        issueMentionContexts: {
          'issue:github:123': 'Mention issue context',
        },
      })
    );

    expect(conversation).not.toHaveProperty('model');
    expect(conversation).not.toHaveProperty('initialPrompt');
    expect(conversation).not.toHaveProperty('autoApprove');
    expect(conversation?.options).toEqual({ model: 'astra', reasoning_effort: 'xhigh' });
    expect(conversation?.initialQueue).toEqual([
      {
        text: 'Check (issue:github:123)',
        hiddenContext: 'Pinned issue context\n\nMention issue context',
      },
    ]);
  });

  it('opens an empty chat when no prompt is entered', () => {
    const conversation = buildInitialConversation(
      makeInitialConversationState(agent('claude'), { prompt: '   ' })
    );

    expect(conversation?.initialQueue).toBeUndefined();
  });

  it('does not create a terminal conversation when the provider cannot receive chat prompts', () => {
    const conversation = buildInitialConversation(
      makeInitialConversationState(agent('jules'), {
        initialPromptSupported: false,
      })
    );

    expect(conversation).toBeUndefined();
  });

  it('allows task creation without an initial conversation when no agent is selected', () => {
    expect(
      buildInitialConversation(makeInitialConversationState(agent('claude'), { provider: null }))
    ).toBeUndefined();
  });
});
