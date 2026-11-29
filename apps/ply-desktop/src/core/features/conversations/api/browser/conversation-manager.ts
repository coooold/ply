import type { SerializedHostRef } from '@ply/core/primitives/host/api';
import type { SessionSummary } from '@ply/core/runtimes/acp/api/client';
import { createScope, type Disposable } from '@ply/shared/concurrency';
import { observe, remote } from '@ply/wire/state';
import { action, computed, makeObservable, observable, reaction, runInAction } from 'mobx';
import { conversationsContract } from '@core/features/conversations/api';
import {
  classifyLiveRuntimeObservation,
  type LiveRuntimeObservation,
} from '@core/features/projects/api/browser/live-runtime-observation';
import type { ProjectHostAccess } from '@core/features/projects/api/browser/stores/project-context';
import { type AgentStatus, type NotificationType } from '@core/primitives/agents/api';
import { Resource } from '@core/primitives/async-resource/browser/resource';
import {
  type Conversation,
  type ConversationEvent,
  type CreateConversationParams,
} from '@core/primitives/conversations/api';
import { getConversationsClient } from './client';

export class ConversationManagerStore implements Disposable {
  private offAgentStatusChanged: (() => void) | null = null;
  private offAcpSessionState: (() => void) | null = null;
  private offConversationCreated: (() => void) | null = null;
  private offConversationChanges: (() => void) | null = null;
  private offConversationDeleted: (() => void) | null = null;
  private _hasObservedAcpSessions = false;
  private _disposed = false;
  private _membershipChangesDuringLoad: Set<string> | null = null;
  private readonly _pendingDeletions = new Map<string, { confirmed: boolean }>();

  /** Data layer: plain Conversation records loaded from the main process. */
  readonly list: Resource<Conversation[]>;
  /** Runtime state stores reconciled from successful loads and conversation events. */
  conversations = observable.map<string, ConversationStore>();
  activeAcpSessionIds = observable.set<string>();

  constructor(
    private readonly projectId: string,
    private readonly taskId: string | null,
    preloaded: Conversation[] | undefined,
    private readonly sessionHost: () => SerializedHostRef,
    readonly hostAccess?: ProjectHostAccess
  ) {
    makeObservable<ConversationManagerStore, '_hasObservedAcpSessions'>(this, {
      conversations: observable,
      activeAcpSessionIds: observable,
      _hasObservedAcpSessions: observable,
      taskStatus: computed,
      runtimeObservation: computed,
    });

    const hasPreloaded = preloaded !== undefined;
    this.list = new Resource<Conversation[]>(
      () => this.loadConversations(),
      hasPreloaded ? [] : [{ kind: 'demand' }],
      hasPreloaded ? { init: preloaded } : undefined
    );

    // When preloaded data is available, populate the maps synchronously so
    // they are accessible immediately, including inside an outer MobX action.
    if (preloaded) {
      runInAction(() => {
        for (const conversation of preloaded) {
          this.addConversation(conversation);
        }
      });
    }
    this.offAgentStatusChanged = this.listenToAgentStatusChanged();
    this.offAcpSessionState = this.listenToAcpSessionState();
    this.offConversationCreated = this.listenToConversationCreated();
    this.offConversationChanges = this.listenToConversationChanges();
    this.offConversationDeleted = this.listenToConversationDeleted();
    if (!hasPreloaded) void this.list.load();
  }

  private addConversation(conversation: Conversation): void {
    if (conversation.projectId !== this.projectId || conversation.taskId !== this.taskId) return;
    if (this._disposed || this._pendingDeletions.has(conversation.id)) return;
    this._membershipChangesDuringLoad?.add(conversation.id);
    if (!this.conversations.has(conversation.id)) {
      this.conversations.set(conversation.id, new ConversationStore(conversation));
    }
  }

  private removeConversation(conversationId: string): void {
    this._membershipChangesDuringLoad?.add(conversationId);
    this.conversations.delete(conversationId);
  }

  private async loadConversations(): Promise<Conversation[]> {
    const changed = new Set<string>();
    this._membershipChangesDuringLoad = changed;
    try {
      const client = await getConversationsClient();
      const data =
        this.taskId === null
          ? await client.getProjectRootConversations({ projectId: this.projectId })
          : await client.getConversationsForTask({
              projectId: this.projectId,
              taskId: this.taskId,
            });
      if (this._disposed) return data;
      runInAction(() => {
        const present = new Set(data.map((conversation) => conversation.id));
        for (const id of this.conversations.keys()) {
          if (!present.has(id) && !changed.has(id)) this.removeConversation(id);
        }
        for (const conversation of data) {
          if (!changed.has(conversation.id)) this.addConversation(conversation);
        }
      });
      return data;
    } finally {
      this._membershipChangesDuringLoad = null;
    }
  }

  private subscribeConversationEvents(onEvent: (event: ConversationEvent) => void): () => void {
    if (typeof window === 'undefined') return () => {};
    let disposed = false;
    let unsubscribe: (() => void) | undefined;
    void getConversationsClient().then(async (client) => {
      const nextUnsubscribe = await client.events.subscribe(undefined, {
        onEvent: (event) => {
          if (!disposed) onEvent(event);
        },
        onGap: () => {
          if (!disposed) this.list.invalidate();
        },
      });
      if (disposed) nextUnsubscribe();
      else unsubscribe = nextUnsubscribe;
    });
    return () => {
      disposed = true;
      unsubscribe?.();
    };
  }

  private listenToAgentStatusChanged(): () => void {
    return this.subscribeConversationEvents((payload) => {
      if (payload.type !== 'agent-status-changed') return;
      if (payload.taskId !== this.taskId || payload.projectId !== this.projectId) return;
      const conversationStore = this.conversations.get(payload.conversationId);
      if (!conversationStore) return;

      runInAction(() => {
        conversationStore.status = payload.status;
        conversationStore.seen = payload.seen;
        if (payload.status !== 'awaiting-input') {
          conversationStore.lastNotificationType = null;
        }
      });
    });
  }

  private listenToAcpSessionState(): () => void {
    if (typeof window === 'undefined') return () => {};
    let currentScope: ReturnType<typeof createScope> | undefined;
    const disposeReaction = reaction(
      () => ({ host: this.sessionHost(), accessKind: this.hostAccess?.state.kind }),
      ({ host, accessKind }) => {
        void currentScope?.dispose();
        currentScope = undefined;
        if (accessKind !== undefined && accessKind !== 'ready') return;
        currentScope = createScope({ label: `conversation-manager:acp-sessions:${host}` });
        const scope = currentScope;
        void (async () => {
          const client = await getConversationsClient();
          if (scope.disposed) return;
          const sessions = remote(conversationsContract.acp.sessions, client.acp.sessions, {
            scope,
            lingerMs: 15_000,
          });
          const member = sessions({ host, projectId: this.projectId });
          observe(
            member.states.list,
            (snapshot) => this.handleAcpSessionListChanged(snapshot.value ?? {}),
            { scope }
          );
        })();
      },
      { fireImmediately: true }
    );
    return () => {
      disposeReaction();
      void currentScope?.dispose();
    };
  }

  private handleAcpSessionListChanged(list: Record<string, SessionSummary>): void {
    runInAction(() => {
      this._hasObservedAcpSessions = true;
      this.activeAcpSessionIds.clear();
      for (const [conversationId, session] of Object.entries(list)) {
        if (session.lifecycle !== 'closed') {
          this.activeAcpSessionIds.add(conversationId);
        }
      }
    });
  }

  private listenToConversationCreated(): () => void {
    return this.subscribeConversationEvents((event) => {
      if (event.type !== 'created') return;
      const { conversation } = event;
      if (conversation.taskId !== this.taskId || conversation.projectId !== this.projectId) return;
      runInAction(() => {
        this.addConversation(conversation);
      });
    });
  }

  private listenToConversationChanges(): () => void {
    return this.subscribeConversationEvents((event) => {
      if (event.type !== 'changed') return;
      if (event.taskId !== this.taskId || event.projectId !== this.projectId) return;
      const store = this.conversations.get(event.conversationId);
      if (!store) return;
      runInAction(() => {
        Object.assign(store.data, event.changes);
      });
    });
  }

  private listenToConversationDeleted(): () => void {
    return this.subscribeConversationEvents((event) => {
      if (event.type !== 'deleted') return;
      if (event.taskId !== this.taskId || event.projectId !== this.projectId) return;
      const pending = this._pendingDeletions.get(event.conversationId);
      if (pending) pending.confirmed = true;
      runInAction(() => this.removeConversation(event.conversationId));
    });
  }

  get taskStatus(): AgentStatus | null {
    let hasWorking = false;
    let hasUnseenError = false;
    let hasUnseenCompleted = false;
    for (const conversation of this.conversations.values()) {
      if (!conversation.seen && conversation.status === 'awaiting-input') return 'awaiting-input';
      if (conversation.status === 'working') hasWorking = true;
      if (!conversation.seen && conversation.status === 'error') hasUnseenError = true;
      if (!conversation.seen && conversation.status === 'completed') hasUnseenCompleted = true;
    }
    if (hasWorking) return 'working';
    if (hasUnseenError) return 'error';
    if (hasUnseenCompleted) return 'completed';
    return null;
  }

  get runtimeObservation(): LiveRuntimeObservation<{
    activeAcpSessionIds: string[];
  }> {
    const observed = this._hasObservedAcpSessions
      ? {
          activeAcpSessionIds: [...this.activeAcpSessionIds],
        }
      : undefined;
    return classifyLiveRuntimeObservation(
      this.hostAccess?.state ?? { kind: 'ready', hostGeneration: 0 },
      observed
    );
  }

  isSessionActive(conversationId: string): boolean {
    return this.activeAcpSessionIds.has(conversationId);
  }

  async createConversation(params: CreateConversationParams): Promise<Conversation> {
    if (params.projectId !== this.projectId || params.taskId !== this.taskId) {
      throw new Error('Conversation owner does not match this workbench.');
    }
    if (this.hostAccess?.liveAction.kind === 'disabled') {
      throw new Error('Live actions are unavailable for this Project.');
    }
    const result = await (await getConversationsClient()).createConversation(params);
    if (!result.success) throw new Error(result.error.type);
    const conversation = result.data;
    runInAction(() => {
      this.addConversation(conversation);
    });
    return conversation;
  }

  async deleteConversation(conversationId: string): Promise<void> {
    const store = this.conversations.get(conversationId);
    if (!store) return;
    const pending = { confirmed: false };
    this._pendingDeletions.set(conversationId, pending);
    // Retain the original stores until the command settles so failure can roll back.
    runInAction(() => this.removeConversation(conversationId));

    try {
      await (
        await getConversationsClient()
      ).deleteConversation({
        projectId: this.projectId,
        taskId: this.taskId,
        conversationId,
      });
    } catch (err) {
      if (!pending.confirmed && !this._disposed) {
        runInAction(() => {
          this.conversations.set(conversationId, store);
        });
      }
      throw err;
    } finally {
      this._pendingDeletions.delete(conversationId);
      this._membershipChangesDuringLoad?.add(conversationId);
    }
  }

  async killSession(conversationId: string): Promise<void> {
    const conversation = this.conversations.get(conversationId);
    if (!conversation) return;
    if (this.hostAccess?.liveAction.kind === 'disabled') {
      throw new Error('Live actions are unavailable for this Project.');
    }
    const client = await getConversationsClient();
    const result = await client.acp.terminate({ conversationId });
    if (!result.success) {
      throw new Error(
        conversationErrorMessage(result.error, `Failed to kill session '${conversationId}'`)
      );
    }
    runInAction(() => {
      this.activeAcpSessionIds.delete(conversationId);
    });
  }

  async renameConversation(conversationId: string, name: string): Promise<void> {
    const store = this.conversations.get(conversationId);
    if (!store) return;

    const previousTitle = store.data.title;

    runInAction(() => {
      store.data.title = name;
    });

    try {
      await (
        await getConversationsClient()
      ).renameConversation({
        conversationId,
        name,
      });
    } catch (err) {
      runInAction(() => {
        store.data.title = previousTitle;
      });
      throw err;
    }
  }

  dispose(): void {
    this._disposed = true;
    this.list.dispose();
    this.offAgentStatusChanged?.();
    this.offAgentStatusChanged = null;
    this.offAcpSessionState?.();
    this.offAcpSessionState = null;
    this.offConversationCreated?.();
    this.offConversationCreated = null;
    this.offConversationChanges?.();
    this.offConversationChanges = null;
    this.offConversationDeleted?.();
    this.offConversationDeleted = null;
  }
}

function conversationErrorMessage(
  error: { type: string; message?: string },
  fallback = `Conversation operation failed: ${error.type}`
): string {
  return error.message ?? fallback;
}

export class ConversationStore {
  data: Conversation;
  status: AgentStatus;
  seen: boolean;
  lastNotificationType: NotificationType | null = null;

  constructor(conversation: Conversation) {
    this.data = conversation;
    this.status = conversation.agentStatus ?? 'idle';
    this.seen = conversation.agentStatusSeen ?? true;
    makeObservable(this, {
      data: observable,
      status: observable,
      seen: observable,
      lastNotificationType: observable,
      setStatus: action,
      setAwaitingInput: action,
      setWorking: action,
      clearWorking: action,
      markSeen: action,
      isInitialConversation: computed,
      indicatorStatus: computed,
    });
  }

  get isInitialConversation(): boolean {
    return this.data.isInitialConversation === true;
  }

  get indicatorStatus(): AgentStatus | null {
    if (this.status === 'working') return 'working';
    if (this.seen) return null;
    if (this.status === 'awaiting-input') return 'awaiting-input';
    if (this.status === 'error') return 'error';
    if (this.status === 'completed') return 'completed';
    return null;
  }

  setStatus(status: AgentStatus) {
    this.status = status;
    this.seen = status === 'idle' || status === 'working';
    if (status !== 'awaiting-input') {
      this.lastNotificationType = null;
    }
  }

  setAwaitingInput(notificationType: NotificationType) {
    this.lastNotificationType = notificationType;
    this.setStatus('awaiting-input');
  }

  setWorking() {
    if (this.status === 'awaiting-input' && this.lastNotificationType === 'permission_prompt') {
      return;
    }
    this.lastNotificationType = null;
    this.setStatus('working');
  }

  clearWorking() {
    if (this.status === 'working' || this.status === 'awaiting-input') {
      this.setStatus('idle');
    }
  }

  markSeen() {
    this.seen = true;
    void getConversationsClient().then((client) =>
      client.markConversationSeen({ conversationId: this.data.id })
    );
  }
}
