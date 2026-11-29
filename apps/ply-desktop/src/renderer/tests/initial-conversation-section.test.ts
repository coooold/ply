import { formatHostRef, hostRef, LOCAL_HOST_REF } from '@ply/core/primitives/host/api';
import type { AgentProviderId } from '@ply/plugins/agents/types';
import type { ChatComposerProps, PromptEditorRef } from '@ply/ui/react/components';
import { JSDOM } from 'jsdom';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useAutomationFormState } from '@core/features/automations/browser/useAutomationFormState';
import { useAutomationSettingsAutoSave } from '@core/features/automations/browser/useAutomationSettingsAutoSave';
import { patchProviderSettings } from '@core/features/conversations/api/browser/provider-preferences';
import type {
  ProviderPreferencePatch,
  ProviderSettingsSnapshot,
} from '@core/features/conversations/api/provider-settings';
import type * as WorkspaceConfigModule from '@core/features/tasks/api/browser/create-task-modal/use-workspace-config';
import { MISSING_BRANCH_REASON } from '@core/features/tasks/api/browser/create-task-modal/use-workspace-config';
import {
  InitialConversationField,
  useInitialConversationState,
  type InitialConversationState,
} from '@core/features/tasks/contributions/browser/task-config/initial-conversation-section';
import type { Automation } from '@core/primitives/automations/api';
import { issueMentionToken } from '@core/primitives/issues/api/issue-context';
import type { LinkedIssue } from '@core/primitives/linked-issues/api';

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const mocks = vi.hoisted(() => ({
  getProjectSshConnectionId: vi.fn(),
  setProviderOverride: vi.fn(),
  editorText: '',
  editorApi: {
    focus: vi.fn(),
    clear: vi.fn(),
    getText: vi.fn(() => mocks.editorText),
    setText: vi.fn((text: string) => {
      mocks.editorText = text;
    }),
    insertMention: vi.fn(),
    prependMention: vi.fn(),
    removeMention: vi.fn(),
    setMentionPending: vi.fn(),
  },
  lastChatComposerProps: null as unknown,
  agentSelector: vi.fn(() => null),
  updateAutomation: vi.fn(async () => {}),
  missingBranch: false,
  branchConflict: false,
  autoApproveKind: 'supported',
  providerId: 'claude',
  acpKind: 'supported',
  preferencesReady: true,
  preferences: { version: '1', entries: {} } as {
    version: string;
    entries: Record<string, ProviderSettingsSnapshot>;
  },
}));

vi.mock('@core/features/tasks/api/browser/create-task-modal/use-project-git-context', () => ({
  useProjectGitContext: () => ({ defaultBranch: 'main', hasRepository: true }),
}));
vi.mock('@core/features/tasks/api/browser/create-task-modal/use-task-name', () => ({
  useTaskName: () => ({ effectiveTaskName: 'Review changes' }),
}));
vi.mock(
  '@core/features/tasks/api/browser/create-task-modal/use-workspace-config',
  async (importOriginal) => ({
    ...(await importOriginal<typeof WorkspaceConfigModule>()),
    useWorkspaceConfig: () => ({
      isValid: !mocks.missingBranch && !mocks.branchConflict,
      missingBranch: mocks.missingBranch,
      resolvedConfig: {
        version: '2',
        git: { kind: 'none' },
        workspace: { kind: 'repository-instance', workspaceId: 'workspace-1' },
      },
    }),
  })
);
vi.mock('@core/features/automations/browser/use-automations', () => ({
  useUpdateAutomation: () => ({ mutateAsync: mocks.updateAutomation }),
  useAutomationTargetAvailability: () => ({ data: { available: true } }),
}));

vi.mock('@core/features/conversations/api/browser/provider-preferences', async () => {
  const { useSyncExternalStore } = await import('react');
  const { emptyProviderSettings } =
    await import('@core/features/conversations/api/provider-settings');
  const listeners = new Set<() => void>();
  const key = (scope: { host: string; providerId: string }) =>
    JSON.stringify([scope.host, scope.providerId]);
  const read = (scope: { host: string; providerId: string }) =>
    mocks.preferences.entries[key(scope)] ?? emptyProviderSettings;
  const write = (scope: { host: string; providerId: string }, value: ProviderSettingsSnapshot) => {
    mocks.preferences = {
      version: '1',
      entries: { ...mocks.preferences.entries, [key(scope)]: value },
    };
    for (const listener of listeners) listener();
  };
  return {
    useProviderSettings: (scope: { host: string; providerId: string } | null) => {
      const settings = useSyncExternalStore(
        (listener) => {
          listeners.add(listener);
          return () => {
            listeners.delete(listener);
          };
        },
        () => (scope ? read(scope) : emptyProviderSettings)
      );
      return { settings, ready: mocks.preferencesReady };
    },
    readProviderSettings: async (scope: { host: string; providerId: string }) => read(scope),
    patchProviderSettings: async (
      scope: { host: string; providerId: string },
      patch: ProviderPreferencePatch
    ) => {
      const settings = read(scope);
      write(
        scope,
        patch.transport === 'acp'
          ? {
              ...settings,
              acp: { ...settings.acp, options: { ...settings.acp.options, ...patch.options } },
            }
          : { ...settings, pty: { ...settings.pty, autoApprove: patch.autoApprove } }
      );
    },
  };
});

vi.mock('@ply/ui/react/components', () => ({
  ChatComposer: (props: unknown) => {
    mocks.lastChatComposerProps = props;
    const { editorApiRef } = props as { editorApiRef?: React.Ref<PromptEditorRef> };
    if (typeof editorApiRef === 'function') {
      editorApiRef(mocks.editorApi as unknown as PromptEditorRef);
    } else if (editorApiRef) {
      editorApiRef.current = mocks.editorApi as unknown as PromptEditorRef;
    }
    return null;
  },
}));

vi.mock('@core/features/projects/api/browser/stores/project-selectors', () => ({
  getProjectSshConnectionId: mocks.getProjectSshConnectionId,
  asAvailableProject: vi.fn(() => ({})),
  firstAvailableProjectId: () => 'project-1',
  projectData: () => ({ repositoryWorkspaceId: 'workspace-1' }),
  getProjectStore: vi.fn(() => undefined),
  getProjectViewStore: vi.fn(() => undefined),
}));

vi.mock('@core/features/integrations/contributions/browser/integration-icon', () => ({
  IntegrationIcon: () => null,
}));

vi.mock('@core/features/library/api/browser/prompts/use-prompt-library', () => ({
  usePromptLibrary: () => ({ value: [] }),
}));

vi.mock('@core/features/agents/contributions/browser/agent-selector', () => ({
  AgentSelector: mocks.agentSelector,
}));

vi.mock('@core/features/tasks/browser/create-task-modal/use-prompt-file-drop', () => ({
  usePromptFileDrop: () => ({ isDragOver: false, dropHandlers: {} }),
}));

vi.mock('@core/features/tasks/browser/context-bar/add-context-popover', () => ({
  AddContextPopover: () => null,
}));

vi.mock('@core/features/agents/api/browser/use-agents', () => ({
  useAgents: () => ({
    data: [
      {
        id: mocks.providerId,
        capabilities: {
          acp: { kind: mocks.acpKind },
          autoApprove: { kind: mocks.autoApproveKind },
          models: { kind: 'none' },
        },
      },
    ],
  }),
}));

vi.mock('@core/primitives/logging/browser/logger', () => ({
  log: { warn: vi.fn() },
}));

vi.mock('@core/features/conversations/api/browser/use-effective-provider', async () => {
  const { useState } = await import('react');
  return {
    useEffectiveProvider: (
      _connectionId: string | undefined,
      _initialOverride: string | undefined,
      options?: { requireExplicitProvider?: boolean }
    ) => {
      const [chosen, setChosen] = useState<AgentProviderId | null>(null);
      return {
        providerId: options?.requireExplicitProvider ? chosen : mocks.providerId,
        setProviderOverride: (id: AgentProviderId | null) => {
          mocks.setProviderOverride(id);
          setChosen(id);
        },
        createDisabled: options?.requireExplicitProvider && chosen === null,
      };
    },
  };
});

type InitialConversationOptions = Parameters<typeof useInitialConversationState>[2];

let latestState: InitialConversationState | undefined;

function Probe({
  projectId,
  options,
}: {
  projectId: string;
  options?: InitialConversationOptions;
}) {
  latestState = useInitialConversationState(projectId, undefined, options);
  return null;
}

let latestAutomation: ReturnType<typeof useAutomationFormState> | undefined;
function AutomationCreateProbe() {
  latestAutomation = useAutomationFormState();
  return null;
}
let latestAutoSave: ReturnType<typeof useAutomationSettingsAutoSave> | undefined;
function AutomationEditProbe({ automation }: { automation: Automation }) {
  latestAutoSave = useAutomationSettingsAutoSave(automation);
  latestAutomation = latestAutoSave.formState;
  return null;
}

function FieldProbe({
  linkedIssue,
  includeIssueContextByDefault = false,
  placeholder,
}: {
  linkedIssue?: LinkedIssue;
  includeIssueContextByDefault?: boolean;
  placeholder?: string;
}) {
  const state = useInitialConversationState('project-1');
  return React.createElement(InitialConversationField, {
    state,
    linkedIssue,
    includeIssueContextByDefault,
    placeholder,
  });
}

function chatComposerProps(): ChatComposerProps {
  if (!mocks.lastChatComposerProps) {
    throw new Error('ChatComposer was not rendered');
  }
  return mocks.lastChatComposerProps as ChatComposerProps;
}

describe('useInitialConversationState', () => {
  let dom: JSDOM;
  let root: Root;
  let container: HTMLDivElement;

  beforeEach(() => {
    latestState = undefined;
    mocks.preferences = { version: '1', entries: {} };
    mocks.providerId = 'claude';
    mocks.acpKind = 'supported';
    mocks.preferencesReady = true;
    mocks.missingBranch = false;
    mocks.branchConflict = false;
    mocks.editorText = '';
    mocks.lastChatComposerProps = null;
    mocks.getProjectSshConnectionId.mockReturnValue(undefined);

    dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'http://localhost',
    });
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('window', dom.window);
    vi.stubGlobal('document', dom.window.document);
    vi.stubGlobal('HTMLElement', dom.window.HTMLElement);
    vi.stubGlobal('Element', dom.window.Element);
    vi.stubGlobal('Node', dom.window.Node);
    vi.stubGlobal('Event', dom.window.Event);
    vi.stubGlobal('localStorage', dom.window.localStorage);
    dom.window.localStorage.clear();

    container = dom.window.document.getElementById('root') as HTMLDivElement;
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    vi.unstubAllGlobals();
    vi.clearAllMocks();
    dom.window.close();
  });

  async function renderProbe(projectId: string, options?: InitialConversationOptions) {
    await act(async () => {
      root.render(React.createElement(Probe, { projectId, options }));
    });
  }

  async function setPrompt(prompt: string) {
    await act(async () => {
      latestState?.setPrompt(prompt);
    });
  }

  it('resets the prompt by default when the project changes', async () => {
    await renderProbe('project-1');
    await setPrompt('Keep this for project one');

    expect(latestState?.prompt).toBe('Keep this for project one');

    await renderProbe('project-2');

    expect(latestState?.prompt).toBe('');
  });

  it('can preserve the prompt when the project changes', async () => {
    await renderProbe('project-1', { resetPromptOnProjectChange: false });
    await setPrompt('Keep this automation prompt');

    expect(latestState?.prompt).toBe('Keep this automation prompt');

    await renderProbe('project-2', { resetPromptOnProjectChange: false });

    expect(latestState?.prompt).toBe('Keep this automation prompt');
  });

  it('retains explicit chat settings when switching projects on the same host', async () => {
    await renderProbe('project-1');
    await act(async () => {
      latestState?.setOption('model', 'sonnet');
      latestState?.setOption('effort', 'high');
    });
    await renderProbe('project-2');
    expect(latestState?.useChatUi).toBe(true);
    expect(latestState?.options).toEqual({ model: 'sonnet', effort: 'high' });
    mocks.getProjectSshConnectionId.mockReturnValue('remote-1');
    await renderProbe('project-3');
    expect(latestState?.options).toEqual({});
  });

  it('edits saved automation policy without changing interactive preferences', async () => {
    const options = { launchSettings: { autoApprove: true, useChatUi: false } };
    await renderProbe('project-1', options);
    expect(latestState?.autoApprove).toBe(true);
    expect(latestState?.useChatUi).toBe(false);
    await act(async () => latestState?.setAutoApprove(false));
    expect(latestState?.autoApprove).toBe(false);
    expect(mocks.preferences.entries).toEqual({});
  });

  it('serializes automation opt-in and autosaves edits without changing interactive preferences', async () => {
    dom.window.localStorage.setItem('initial-conversation:chat-ui-enabled', 'true');
    await act(async () => root.render(React.createElement(AutomationCreateProbe)));
    expect(latestAutomation?.initialConversation.autoApprove).toBe(false);
    expect(latestAutomation?.initialConversation.useChatUi).toBe(false);
    await act(async () => {
      latestAutomation?.initialConversation.setPrompt('Review changes');
      latestAutomation?.initialConversation.setAutoApprove(true);
    });
    const config = latestAutomation?.buildConversationConfig();
    expect(config).toMatchObject({
      autoApprove: true,
      type: 'pty',
    });
    expect(mocks.preferences.entries).toEqual({});
    const automation: Automation = {
      id: 'automation-1',
      name: 'Review',
      projectId: 'project-1',
      enabled: true,
      revision: 1,
      createdAt: 1,
      updatedAt: 1,
      conversationConfig: config!,
      triggerConfig: { expr: '0 9 * * *', tz: 'UTC' },
      taskConfig: {
        version: '1',
        taskConfig: { version: '1', name: 'Review' },
        workspaceConfig: {
          version: '2',
          git: { kind: 'none' },
          workspace: { kind: 'repository-instance', workspaceId: 'workspace-1' },
        },
      },
    };
    await act(async () => root.render(React.createElement(AutomationEditProbe, { automation })));
    expect(latestAutomation?.initialConversation.autoApprove).toBe(true);
    mocks.updateAutomation.mockClear();
    await act(async () => latestAutomation?.initialConversation.setAutoApprove(false));
    expect(mocks.updateAutomation).toHaveBeenCalledWith(
      expect.objectContaining({
        patch: expect.objectContaining({
          conversationConfig: expect.objectContaining({ autoApprove: false, type: 'pty' }),
        }),
      })
    );
    expect(mocks.preferences.entries).toEqual({});
  });

  it('uses shared chat preferences for new automations and remembers explicit changes', async () => {
    const scope = { host: formatHostRef(LOCAL_HOST_REF), providerId: 'claude' };
    const saved = { model: 'sonnet', effort: 'high', mode: 'bypass', fast: true };
    await patchProviderSettings(scope, { transport: 'acp', options: saved });
    await patchProviderSettings(scope, { transport: 'pty', autoApprove: true });
    await act(async () => root.render(React.createElement(AutomationCreateProbe)));
    expect(latestAutomation?.initialConversation.options).toEqual(saved);
    expect(latestAutomation?.initialConversation.autoApprove).toBe(false);
    await act(async () => {
      latestAutomation?.initialConversation.setUseChatUi(true);
      latestAutomation?.initialConversation.setOption('effort', 'max');
    });
    expect(latestAutomation?.buildConversationConfig()).toMatchObject({
      type: 'acp',
      options: { ...saved, effort: 'max' },
      autoApprove: false,
    });
    await act(async () => root.render(React.createElement(Probe, { projectId: 'project-2' })));
    expect(latestState?.options).toEqual({ ...saved, effort: 'max' });
    await act(async () => latestState?.setOption('fast', false));
    await act(async () => root.render(React.createElement(AutomationCreateProbe)));
    expect(latestAutomation?.initialConversation.options).toEqual({
      ...saved,
      effort: 'max',
      fast: false,
    });
  });

  it('updates an open new automation from shared preferences and scopes them by host and provider', async () => {
    const local = { host: formatHostRef(LOCAL_HOST_REF), providerId: 'claude' };
    const remote = { host: formatHostRef(hostRef('remote', 'remote-1')), providerId: 'claude' };
    await patchProviderSettings(local, { transport: 'acp', options: { model: 'sonnet' } });
    await patchProviderSettings(remote, { transport: 'acp', options: { model: 'opus' } });
    await patchProviderSettings(
      { ...remote, providerId: 'codex' },
      { transport: 'acp', options: { model: 'astra', reasoning_effort: 'xhigh' } }
    );
    await act(async () => root.render(React.createElement(AutomationCreateProbe)));
    await act(async () => {
      await patchProviderSettings(local, { transport: 'acp', options: { effort: 'high' } });
    });
    expect(latestAutomation?.initialConversation.options).toEqual({
      model: 'sonnet',
      effort: 'high',
    });
    await act(async () => latestAutomation?.setProjectId('project-2'));
    expect(latestAutomation?.initialConversation.options).toEqual({
      model: 'sonnet',
      effort: 'high',
    });
    mocks.getProjectSshConnectionId.mockReturnValue('remote-1');
    await act(async () => latestAutomation?.setProjectId('project-3'));
    expect(latestAutomation?.initialConversation.options).toEqual({ model: 'opus' });
    mocks.providerId = 'codex';
    await act(async () => root.render(React.createElement(AutomationCreateProbe)));
    expect(latestAutomation?.initialConversation.options).toEqual({
      model: 'astra',
      reasoning_effort: 'xhigh',
    });
  });

  it.each<Record<string, string | boolean> | undefined>([
    undefined,
    {},
    { model: 'opus', effort: 'low' },
  ])(
    'preserves saved automation options %j while remembering explicit edits',
    async (savedOptions) => {
      const scope = { host: formatHostRef(LOCAL_HOST_REF), providerId: 'claude' };
      await patchProviderSettings(scope, {
        transport: 'acp',
        options: { model: 'sonnet', effort: 'high', mode: 'bypass' },
      });
      const automation: Automation = {
        id: 'automation-1',
        name: 'Review',
        projectId: 'project-1',
        enabled: true,
        revision: 1,
        createdAt: 1,
        updatedAt: 1,
        conversationConfig: {
          provider: 'claude',
          type: 'acp',
          prompt: 'Review changes',
          autoApprove: false,
          options: savedOptions,
        },
      };
      await act(async () => root.render(React.createElement(AutomationEditProbe, { automation })));
      expect(latestAutomation?.initialConversation.options).toEqual(savedOptions ?? {});
      mocks.updateAutomation.mockClear();
      await act(async () => {
        await patchProviderSettings(scope, { transport: 'acp', options: { effort: 'max' } });
      });
      expect(latestAutomation?.initialConversation.options).toEqual(savedOptions ?? {});
      expect(mocks.updateAutomation).not.toHaveBeenCalled();
      await act(async () => latestAutomation?.initialConversation.setOption('effort', 'medium'));
      expect(mocks.updateAutomation).toHaveBeenCalledWith(
        expect.objectContaining({
          patch: expect.objectContaining({
            conversationConfig: expect.objectContaining({
              options: { ...savedOptions, effort: 'medium' },
            }),
          }),
        })
      );
      expect(
        mocks.preferences.entries[JSON.stringify([scope.host, scope.providerId])]?.acp.options
      ).toEqual({ model: 'sonnet', effort: 'medium', mode: 'bypass' });

      // A provider change must still autosave when its preferences finish loading empty.
      mocks.updateAutomation.mockClear();
      mocks.preferencesReady = false;
      mocks.providerId = 'codex';
      await act(async () => root.render(React.createElement(AutomationEditProbe, { automation })));
      expect(mocks.updateAutomation).not.toHaveBeenCalled();
      mocks.preferencesReady = true;
      await act(async () => root.render(React.createElement(AutomationEditProbe, { automation })));
      expect(mocks.updateAutomation).toHaveBeenCalledWith(
        expect.objectContaining({
          patch: expect.objectContaining({
            conversationConfig: expect.objectContaining({ provider: 'codex', options: {} }),
          }),
        })
      );
      mocks.updateAutomation.mockClear();
      await act(async () => {
        await patchProviderSettings(
          { ...scope, providerId: 'codex' },
          { transport: 'acp', options: { model: 'astra' } }
        );
      });
      expect(latestAutomation?.initialConversation.options).toEqual({});
      expect(mocks.updateAutomation).not.toHaveBeenCalled();
    }
  );

  it('waits for preferences before a new automation can be saved', async () => {
    mocks.preferencesReady = false;
    await act(async () => root.render(React.createElement(AutomationCreateProbe)));
    await act(async () => {
      latestAutomation?.setName('Review');
      latestAutomation?.initialConversation.setPrompt('Review changes');
      latestAutomation?.initialConversation.setUseChatUi(true);
    });
    expect(latestAutomation?.canSave).toBe(false);
    expect(latestAutomation?.buildConversationConfig()).toBeNull();
    mocks.preferencesReady = true;
    await act(async () => {
      await patchProviderSettings(
        { host: formatHostRef(LOCAL_HOST_REF), providerId: 'claude' },
        { transport: 'acp', options: { model: 'sonnet', effort: 'high' } }
      );
    });
    expect(latestAutomation?.canSave).toBe(true);
    expect(latestAutomation?.buildConversationConfig()).toMatchObject({
      options: { model: 'sonnet', effort: 'high' },
    });
  });

  it('explains why an automation without a base branch cannot be saved', async () => {
    mocks.missingBranch = true;
    await act(async () => root.render(React.createElement(AutomationCreateProbe)));
    await act(async () => {
      latestAutomation?.setName('Review');
      latestAutomation?.initialConversation.setPrompt('Review changes');
    });
    expect(latestAutomation?.canSave).toBe(false);
    expect(latestAutomation?.saveBlockedReason).toBe(MISSING_BRANCH_REASON);

    mocks.missingBranch = false;
    await act(async () => root.render(React.createElement(AutomationCreateProbe)));
    expect(latestAutomation?.canSave).toBe(true);
    expect(latestAutomation?.saveBlockedReason).toBeUndefined();
  });

  const scheduledAutomation: Automation = {
    id: 'automation-1',
    name: 'Review',
    projectId: 'project-1',
    enabled: true,
    revision: 1,
    createdAt: 1,
    updatedAt: 1,
    conversationConfig: {
      provider: 'claude',
      type: 'pty',
      prompt: 'Review changes',
      autoApprove: false,
    },
  };

  it('does not autosave an automation with a removed agent until a replacement is picked', async () => {
    const automation: Automation = {
      ...scheduledAutomation,
      conversationConfig: {
        ...scheduledAutomation.conversationConfig!,
        provider: 'qwen',
        autoApprove: true,
        model: 'old-model',
        options: { model: 'old-model' },
      },
    };
    mocks.updateAutomation.mockClear();
    await act(async () => root.render(React.createElement(AutomationEditProbe, { automation })));

    expect(latestAutomation?.provider).toBeNull();
    expect(latestAutomation?.buildConversationConfig()).toBeNull();
    expect(latestAutoSave?.saveError).toContain('qwen');
    await act(async () => latestAutoSave?.handlePromptBlur());
    expect(mocks.updateAutomation).not.toHaveBeenCalled();

    await act(async () => latestAutomation?.initialConversation.setProvider('claude'));
    expect(mocks.updateAutomation).toHaveBeenCalledWith(
      expect.objectContaining({
        patch: expect.objectContaining({
          conversationConfig: {
            provider: 'claude',
            prompt: 'Review changes',
            type: 'acp',
            options: {},
            autoApprove: false,
          },
        }),
      })
    );
  });

  it('saves only the schedule while the base branch is missing and says why', async () => {
    mocks.missingBranch = true;
    await act(async () =>
      root.render(React.createElement(AutomationEditProbe, { automation: scheduledAutomation }))
    );
    expect(latestAutoSave?.saveError).toBe(MISSING_BRANCH_REASON);
    mocks.updateAutomation.mockClear();
    await act(async () => latestAutoSave?.setCronExpr('0 9 * * 1'));
    // The fallback workspace config an unresolved branch produces must not be saved.
    expect(mocks.updateAutomation).toHaveBeenCalledExactlyOnceWith({
      id: 'automation-1',
      patch: { triggerConfig: { expr: '0 9 * * 1', tz: expect.any(String) } },
    });

    mocks.missingBranch = false;
    await act(async () =>
      root.render(React.createElement(AutomationEditProbe, { automation: scheduledAutomation }))
    );
    expect(latestAutoSave?.saveError).toBeNull();
  });

  it('keeps a schedule change made while the form is invalid', async () => {
    mocks.branchConflict = true;
    await act(async () =>
      root.render(React.createElement(AutomationEditProbe, { automation: scheduledAutomation }))
    );
    mocks.updateAutomation.mockClear();
    await act(async () => latestAutoSave?.setCronExpr('0 9 * * 1'));
    // Clearing the conflict changes neither the selection nor the resolved
    // workspace config, so nothing would save the schedule later.
    mocks.branchConflict = false;
    await act(async () =>
      root.render(React.createElement(AutomationEditProbe, { automation: scheduledAutomation }))
    );
    expect(mocks.updateAutomation).toHaveBeenCalledWith(
      expect.objectContaining({
        patch: expect.objectContaining({
          triggerConfig: expect.objectContaining({ expr: '0 9 * * 1' }),
        }),
      })
    );
  });

  it('locks interactive tasks to chat without inheriting terminal auto-approval', async () => {
    await patchProviderSettings(
      { host: formatHostRef(LOCAL_HOST_REF), providerId: 'claude' },
      { transport: 'pty', autoApprove: true }
    );
    await renderProbe('project-1');
    await act(async () => latestState?.setUseChatUi(false));

    expect(latestState?.useChatUi).toBe(true);
    expect(latestState?.initialPromptSupported).toBe(true);
    expect(latestState?.autoApprove).toBe(false);
  });

  it('does not enable terminal prompt delivery when a provider does not support chat', async () => {
    mocks.acpKind = 'unsupported';
    await renderProbe('project-1');
    expect(latestState?.initialPromptSupported).toBe(false);
  });
});

describe('InitialConversationField', () => {
  let dom: JSDOM;
  let root: Root;
  let container: HTMLDivElement;

  beforeEach(() => {
    latestState = undefined;
    mocks.preferences = { version: '1', entries: {} };
    mocks.providerId = 'claude';
    mocks.acpKind = 'supported';
    mocks.editorText = '';
    mocks.lastChatComposerProps = null;
    mocks.getProjectSshConnectionId.mockReturnValue(undefined);

    dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'http://localhost',
    });
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('window', dom.window);
    vi.stubGlobal('document', dom.window.document);
    vi.stubGlobal('HTMLElement', dom.window.HTMLElement);
    vi.stubGlobal('Element', dom.window.Element);
    vi.stubGlobal('Node', dom.window.Node);
    vi.stubGlobal('Event', dom.window.Event);
    vi.stubGlobal('localStorage', dom.window.localStorage);
    dom.window.localStorage.clear();

    container = dom.window.document.getElementById('root') as HTMLDivElement;
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    vi.unstubAllGlobals();
    vi.clearAllMocks();
    dom.window.close();
  });

  async function renderField(props: React.ComponentProps<typeof FieldProbe> = {}) {
    await act(async () => {
      root.render(React.createElement(FieldProbe, props));
    });
    await act(async () => {});
  }

  it('does not render an interface switch in the task composer', async () => {
    await renderField();

    expect(mocks.agentSelector).toHaveBeenCalledWith(
      expect.objectContaining({ trailingControl: null }),
      undefined
    );
    expect(chatComposerProps().disabled).toBe(false);
  });

  it('disables @ mention search while preserving slash commands and placeholder override', async () => {
    await renderField();

    const props = chatComposerProps();
    expect(props.mentionProvider).toBeUndefined();
    expect(props.onMentionInsert).toBeUndefined();
    expect(props.queryMentions).toBeUndefined();
    expect(props.queryCommands).toEqual(expect.any(Function));
    expect(props.placeholder).not.toContain('@');
  });

  it('forwards automation placeholder text without enabling @ mentions', async () => {
    await renderField({ placeholder: 'Add a prompt to the automation...' });

    const props = chatComposerProps();
    expect(props.placeholder).toBe('Add a prompt to the automation...');
    expect(props.mentionProvider).toBeUndefined();
  });

  it('preserves the selected linked issue pill', async () => {
    const linkedIssue: LinkedIssue = {
      provider: 'linear',
      identifier: 'ENG-123',
      displayIdentifier: 'ENG-123',
      title: 'Fix flaky tests',
      url: 'https://linear.app/emdash/issue/ENG-123/fix-flaky-tests',
    };

    await renderField({ linkedIssue, includeIssueContextByDefault: true });

    expect(mocks.editorApi.prependMention).toHaveBeenCalledWith(
      expect.objectContaining({
        id: issueMentionToken('linear', 'ENG-123', linkedIssue),
        label: issueMentionToken('linear', 'ENG-123', linkedIssue),
        name: 'ENG-123',
        kind: 'issue',
        description: 'Fix flaky tests',
      })
    );
  });

  it('renders provider icons for every issue mention', async () => {
    const linkedIssue: LinkedIssue = {
      provider: 'linear',
      identifier: 'ENG-123',
      displayIdentifier: 'ENG-123',
      title: 'Fix flaky tests',
      url: 'https://linear.app/emdash/issue/ENG-123/fix-flaky-tests',
    };

    await renderField({ linkedIssue, includeIssueContextByDefault: true });

    const renderMentionIcon = chatComposerProps().renderMentionIcon;
    const firstIcon = renderMentionIcon?.({
      id: 'issue:linear:ENG-123',
      label: 'issue:linear:ENG-123',
      kind: 'issue',
    });
    const secondIcon = renderMentionIcon?.({
      id: 'issue:linear:ENG-456',
      label: 'issue:linear:ENG-456',
      kind: 'issue',
    });

    expect(firstIcon).toMatchObject({ props: { provider: 'linear' } });
    expect(secondIcon).toMatchObject({ props: { provider: 'linear' } });
  });
});
