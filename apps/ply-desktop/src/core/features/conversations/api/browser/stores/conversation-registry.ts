import type { SerializedHostRef } from '@ply/core/primitives/host/api';
import { ConversationManagerStore } from '@core/features/conversations/api/browser/conversation-manager';
import { releaseProjectAcpChatResourceManager } from '@core/features/conversations/browser/acp/acp-chat-resource-manager';
import type { ProjectHostAccess } from '@core/features/projects/api/browser/stores/project-context';
import { getProjectHostAccess } from '@core/features/projects/api/browser/stores/project-selectors';
import type { Conversation } from '@core/primitives/conversations/api';

export class ConversationRegistry {
  private readonly entries = new Map<string, ConversationManagerStore>();
  private readonly projectEntries = new Map<string, ConversationManagerStore>();

  acquire(
    taskId: string,
    projectId: string,
    sessionHost: () => SerializedHostRef,
    preloaded?: Conversation[]
  ): ConversationManagerStore {
    const existing = this.entries.get(taskId);
    if (existing) return existing;
    const store = new ConversationManagerStore(
      projectId,
      taskId,
      preloaded,
      sessionHost,
      getProjectHostAccess(projectId)
    );
    this.entries.set(taskId, store);
    return store;
  }

  get(taskId: string): ConversationManagerStore | undefined {
    return this.entries.get(taskId);
  }

  getForOwner(projectId: string, taskId: string | null): ConversationManagerStore | undefined {
    return taskId === null ? this.projectEntries.get(projectId) : this.get(taskId);
  }

  acquireProject(
    projectId: string,
    sessionHost: () => SerializedHostRef,
    hostAccess?: ProjectHostAccess
  ): ConversationManagerStore {
    const existing = this.projectEntries.get(projectId);
    if (existing) return existing;
    const store = new ConversationManagerStore(
      projectId,
      null,
      undefined,
      sessionHost,
      hostAccess ?? getProjectHostAccess(projectId)
    );
    this.projectEntries.set(projectId, store);
    return store;
  }

  releaseProject(projectId: string): void {
    releaseProjectAcpChatResourceManager(projectId);
    this.projectEntries.get(projectId)?.dispose();
    this.projectEntries.delete(projectId);
  }

  release(taskId: string): void {
    const store = this.entries.get(taskId);
    if (!store) return;
    store.dispose();
    this.entries.delete(taskId);
  }
}

export const conversationRegistry = new ConversationRegistry();
