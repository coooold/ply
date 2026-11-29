import { formatHostRef, LOCAL_HOST_REF } from '@ply/core/primitives/host/api';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { conversationRegistry } from '@core/features/conversations/api/browser/stores/conversation-registry';
import type { Conversation } from '@core/primitives/conversations/api';
import { createTabRegistry } from '@core/primitives/workbench-shell/browser/tabs/core/tab-provider-registry';
import { PaneLayoutStore } from '@core/primitives/workbench-shell/browser/tabs/pane-layout-store';
import { PaneStore } from '@core/primitives/workbench-shell/browser/tabs/pane-store';
import { releaseAcpChatResourceManager } from './acp-chat-resource-manager';
import { acpChatTabProvider } from './acp-chat-tab-provider';

const { markConversationSeen, getProjectRootConversations } = vi.hoisted(() => ({
  markConversationSeen: vi.fn(),
  getProjectRootConversations: vi.fn(),
}));

vi.mock('@core/features/projects/api/browser/stores/project-selectors', () => ({
  getProjectHostAccess: () => undefined,
}));
vi.mock('@core/features/terminals/api/browser/pty/pty', () => ({
  FrontendPty: class {
    connect = vi.fn();
    dispose = vi.fn();
  },
}));
vi.mock('@core/features/conversations/api/browser/client', () => ({
  getConversationsClient: async () => ({ markConversationSeen, getProjectRootConversations }),
}));
// Exercise the real provider, tab lifecycle and conversation stores without booting an agent or DOM.
vi.mock('./acp-chat-store', () => ({
  AcpChatStore: class {
    constructor(
      readonly conversationId: string,
      readonly projectId: string,
      readonly taskId: string | null
    ) {}
    bootstrap() {}
    dispose() {}
  },
}));
vi.mock('./acp-chat-panel', () => ({ AcpChatPanel: () => null }));
vi.mock('../conversation-agent-icon', () => ({ ConversationAgentIcon: () => null }));
vi.mock('@core/primitives/workbench-shell/browser/tabs/tab-bar/generic-tab-item', () => ({
  GenericTabDragPreview: () => null,
  GenericTabItem: () => null,
}));

afterEach(() => {
  releaseAcpChatResourceManager('task-1');
  conversationRegistry.release('task-1');
  conversationRegistry.releaseProject('task-1');
  vi.clearAllMocks();
});

describe('ACP tab notification acknowledgement', () => {
  it('opens a project conversation in the same ACP tab provider without using a task registry', async () => {
    const projectId = 'task-1'; // Deliberately collides with a task registry key.
    const projectChat: Conversation<null> = {
      id: 'project-chat',
      projectId,
      taskId: null,
      providerId: 'codex',
      title: 'Project chat',
      lastInteractedAt: null,
      isInitialConversation: false,
      agentStatus: 'completed',
      agentStatusSeen: false,
    };
    getProjectRootConversations.mockResolvedValue([projectChat]);
    const host = () => formatHostRef(LOCAL_HOST_REF);
    const taskManager = conversationRegistry.acquire('task-1', 'project-1', host, []);
    const projectManager = conversationRegistry.acquireProject(projectId, host);
    await projectManager.list.load();
    expect(taskManager.conversations.size).toBe(0);
    const context = { viewId: 'project:task-1', projectId, taskId: null };
    const pane = new PaneStore(createTabRegistry([acpChatTabProvider]), context, {
      isViewActive: () => true,
    });

    try {
      pane.open('acp-chat', { conversationId: projectChat.id });
      expect(pane.resolvedTabs).toHaveLength(1);
      expect(pane.resolvedTabs[0]?.resource).toMatchObject({
        store: { projectId, taskId: null, conversationId: projectChat.id },
      });
      expect(projectManager.conversations.get(projectChat.id)?.seen).toBe(true);
      await vi.waitFor(() =>
        expect(markConversationSeen).toHaveBeenCalledWith({ conversationId: projectChat.id })
      );
    } finally {
      pane.dispose();
    }
  });

  it('acknowledges a closed background tab while allowing later attention with no open tabs', async () => {
    const records: Conversation[] = ['conversation-1', 'conversation-2'].map((id) => ({
      id,
      projectId: 'project-1',
      taskId: 'task-1',
      providerId: 'codex',
      title: id,
      type: 'acp',
      lastInteractedAt: null,
      isInitialConversation: false,
    }));
    const manager = conversationRegistry.acquire(
      'task-1',
      'project-1',
      () => formatHostRef(LOCAL_HOST_REF),
      records
    );
    const context = { viewId: 'task-1', projectId: 'project-1', taskId: 'task-1' };
    const pane = new PaneStore(createTabRegistry([acpChatTabProvider]), context, {
      isViewActive: () => true,
    });
    try {
      pane.open('acp-chat', { conversationId: 'conversation-1' });
      const firstTabId = pane.activeTabId;
      const first = manager.conversations.get('conversation-1');
      if (!firstTabId || !first) throw new Error('Missing conversation fixture');
      pane.open('acp-chat', { conversationId: 'conversation-2' });
      first.setAwaitingInput('permission_prompt');
      expect(manager.taskStatus).toBe('awaiting-input');

      pane.requestCloseTab(firstTabId);
      pane.closeActiveTab();

      expect(pane.resolvedTabs).toHaveLength(0);
      expect(manager.taskStatus).toBeNull();
      expect(first.status).toBe('awaiting-input');
      await vi.waitFor(() =>
        expect(markConversationSeen).toHaveBeenCalledWith({
          conversationId: 'conversation-1',
        })
      );

      first.setAwaitingInput('permission_prompt');
      expect(manager.taskStatus).toBe('awaiting-input');
    } finally {
      pane.dispose();
    }
  });

  it.each([
    'restore',
    'retarget',
    'pane disposal',
    'layout disposal',
    'programmatic close',
  ] as const)('preserves unseen notifications during %s', async (operation) => {
    const records: Conversation[] = ['conversation-1', 'conversation-2'].map((id) => ({
      id,
      projectId: 'project-1',
      taskId: 'task-1',
      providerId: 'codex',
      title: id,
      type: 'acp',
      lastInteractedAt: null,
      isInitialConversation: false,
      agentStatus: 'awaiting-input',
      agentStatusSeen: false,
    }));
    const manager = conversationRegistry.acquire(
      'task-1',
      'project-1',
      () => formatHostRef(LOCAL_HOST_REF),
      records
    );
    const context = { viewId: 'task-1', projectId: 'project-1', taskId: 'task-1' };
    const layout = new PaneLayoutStore(createTabRegistry([acpChatTabProvider]), context);
    const pane = layout.focusedPane;
    try {
      pane.open('acp-chat', { conversationId: 'conversation-1' });
      const first = manager.conversations.get('conversation-1');
      const tabId = pane.activeTabId;
      if (!first || !tabId) throw new Error('Missing conversation fixture');
      expect(first.seen).toBe(false);

      if (operation === 'restore') pane.restoreSnapshot(pane.snapshot);
      else if (operation === 'retarget') {
        pane.retargetEntry(tabId, { state: { conversationId: 'conversation-2' } });
      } else if (operation === 'pane disposal') pane.dispose();
      else if (operation === 'layout disposal') layout.dispose();
      else pane.closeTab(tabId);

      expect(first.seen).toBe(false);
      expect(manager.taskStatus).toBe('awaiting-input');
      await Promise.resolve();
      expect(markConversationSeen).not.toHaveBeenCalled();
    } finally {
      layout.dispose();
    }
  });
});
