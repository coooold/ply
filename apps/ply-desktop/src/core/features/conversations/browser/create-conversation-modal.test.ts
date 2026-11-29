import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyProviderSettings, type ProviderSettingsSnapshot } from '../api/provider-settings';
import { CreateConversationModal } from './create-conversation-modal';

const mocks = vi.hoisted(() => ({
  providerId: 'claude',
  preferences: null as ProviderSettingsSnapshot | null,
  createConversation: vi.fn<(...args: unknown[]) => Promise<void>>().mockResolvedValue(undefined),
  complete: vi.fn(),
  select: vi.fn(({ children }: { children?: ReactNode; value: string }) => children),
  confirm: vi.fn((_props: { onClick(): void }) => null),
}));

vi.mock('@core/features/agents/contributions/browser/agent-selector', () => ({
  AgentSelector: () => null,
}));
vi.mock('@core/features/conversations/api/browser/stores/conversation-registry', () => ({
  conversationRegistry: {
    getForOwner: () => ({ conversations: new Map(), createConversation: mocks.createConversation }),
  },
}));
vi.mock('@core/features/conversations/api/browser/use-effective-provider', () => ({
  useEffectiveProvider: () => ({ providerId: mocks.providerId, createDisabled: false }),
}));
vi.mock('@core/features/projects/api/browser/stores/project-selectors', () => ({
  getProjectSshConnectionId: () => undefined,
}));
vi.mock('@core/manifests/browser/project-availability-ui', () => ({
  projectAvailabilityUi: { getLiveActionDisabledReason: () => null },
}));
vi.mock('@core/manifests/browser/modal-api', () => ({
  useModalController: () => ({ complete: mocks.complete }),
}));
vi.mock('@core/primitives/modals/react/use-close-guard', () => ({
  useCloseGuard: () => {},
}));
vi.mock('@core/features/conversations/api/browser/provider-preferences', () => ({
  readProviderSettings: async () => mocks.preferences,
  useProviderSettings: () => ({ ready: true }),
}));
vi.mock('@core/primitives/keybindings/browser/confirm-button', () => ({
  ConfirmButton: mocks.confirm,
}));
vi.mock('@ply/ui/react/primitives', () => {
  const container = ({ children }: { children?: ReactNode }) => children;
  return {
    Dialog: { Header: container, Title: container, Body: container, Footer: container },
    Field: { Root: container, Label: container, Group: container },
    Select: {
      Root: mocks.select,
      Trigger: container,
      Value: container,
      Content: container,
      Item: container,
    },
    Switch: () => null,
  };
});

beforeEach(() => {
  mocks.providerId = 'claude';
  mocks.preferences = structuredClone(emptyProviderSettings);
  vi.clearAllMocks();
});
async function createConversation(taskId: string | null = 'task') {
  renderToStaticMarkup(createElement(CreateConversationModal, { projectId: 'project', taskId }));
  mocks.confirm.mock.lastCall![0].onClick();
  await vi.waitFor(() => expect(mocks.complete).toHaveBeenCalledOnce());
}
describe('conversation creation settings', () => {
  it('inherits all explicit ACP options without a redundant model picker', async () => {
    const options = {
      model: 'outside-plugin-list',
      reasoning_effort: 'xhigh',
      mode: 'full-access',
      fast: true,
    };
    mocks.preferences!.acp.options = options;
    await createConversation();
    expect(mocks.select).not.toHaveBeenCalled();
    expect(mocks.createConversation).toHaveBeenCalledWith(expect.objectContaining({ options }));
  });
  it('starts without provider overrides when nothing was selected', async () => {
    await createConversation();
    expect(mocks.createConversation).toHaveBeenCalledWith(expect.objectContaining({ options: {} }));
  });

  it('creates an independent project conversation using the same modal', async () => {
    await createConversation(null);
    expect(mocks.createConversation).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: 'project', taskId: null, provider: 'claude' })
    );
  });
});
