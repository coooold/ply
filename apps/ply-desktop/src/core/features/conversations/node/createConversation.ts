import { randomUUID } from 'node:crypto';
import { formatHostRef, type HostRef, type SerializedHostRef } from '@ply/core/primitives/host/api';
import { eq } from 'drizzle-orm';
import { toAgentProviderId } from '@core/features/agents/api/node/plugin-registry';
import { conversationWireEvents } from '@core/features/conversations/api/node';
import { conversationEvents } from '@core/features/conversations/api/node/conversation-events';
import {
  buildHostConversationCreateInput,
  compensateHostConversationRecord,
  conversationIdRegimeFor,
  createHostConversationRecord,
} from '@core/features/conversations/api/node/host-index';
import {
  createConversationRegistry,
  type conversationRegistryTable as conversations,
} from '@core/features/conversations/api/node/registry';
import { mapConversationRowToConversation } from '@core/features/conversations/api/node/utils';
import type { ConversationsRuntimeBroker } from '@core/features/conversations/api/runtime-adapter';
import { type ConversationConfig } from '@core/primitives/conversations/api';
import {
  type Conversation,
  type CreateConversationParams,
} from '@core/primitives/conversations/api';
import type { AppDb } from '@core/services/app-db/node/db';
import { appDbPokes } from '@core/services/app-db/node/pokes';
import { tasks } from '@core/services/app-db/node/schema';

type ConversationCreateDb = Pick<AppDb, 'delete' | 'insert' | 'select' | 'update'>;

export type ConversationWorkspaceIdentityResolver = Readonly<{
  resolve(workspaceId: string): Promise<{ host: HostRef; path: string } | null>;
}>;

export async function createConversation(
  params: CreateConversationParams,
  dependencies: {
    db: ConversationCreateDb;
    runtimes: ConversationsRuntimeBroker;
    hostIsReachable: (hostRef: SerializedHostRef) => boolean;
    workspaceIdentity: ConversationWorkspaceIdentityResolver;
  }
): Promise<Conversation> {
  const provider = toAgentProviderId(params.provider);
  const { db: database, runtimes } = dependencies;
  const id = params.id ?? randomUUID();
  const [taskRow] = await database
    .select({ workspaceId: tasks.workspaceId })
    .from(tasks)
    .where(eq(tasks.id, params.taskId))
    .limit(1);
  const identity = taskRow?.workspaceId
    ? await dependencies.workspaceIdentity.resolve(taskRow.workspaceId)
    : null;
  if (!identity) {
    throw new Error('createConversation: the task has no resolvable workspace');
  }

  // One rule for creation (spec §6.3): starting anything new against an offline host
  // is refused. This path was previously ungated because it only wrote client SQLite.
  if (
    identity.host.type === 'remote' &&
    !dependencies.hostIsReachable(formatHostRef(identity.host))
  ) {
    throw new Error(
      'The workspace host is offline. Reconnect the machine to create new conversations.'
    );
  }

  const initialQueue = params.initialQueue?.filter((prompt) => prompt.text.trim());
  const config: ConversationConfig = {
    version: '1',
    type: 'acp',
    ...(params.options && { options: params.options }),
    ...(initialQueue?.length && { initialQueue }),
  };

  // Host-first ordering (spec §6.2): the index is authoritative for conversation
  // existence, so the client registry link must never precede the record. Live sync
  // may adopt the record before this call returns; registry.register atomically claims it.
  const registered = await createHostConversationRecord(
    runtimes,
    identity.host,
    buildHostConversationCreateInput({
      id,
      provider,
      type: 'acp',
      title: params.title,
      workspacePath: identity.path,
      config,
      createdAt: Date.now(),
    })
  );
  if (!registered.success) {
    throw new Error(`createConversation: host index registration failed: ${registered.message}`);
  }
  const compensateHostRecord = () => compensateHostConversationRecord(runtimes, identity.host, id);

  // The registry only touches the query-builder subset that ConversationCreateDb carries.
  const registry = createConversationRegistry(database as unknown as AppDb);
  const isRemote = identity.host.type === 'remote';
  let row: typeof conversations.$inferSelect;
  try {
    row = registry.register({
      id,
      projectId: params.projectId,
      taskId: params.taskId,
      title: params.title,
      provider,
      config,
      // Native session IDs are written after the ACP session starts.
      providerSessionId: null,
      isInitialConversation: params.isInitialConversation ?? false,
      type: 'acp',
      lastSessionActivityAt: new Date().toISOString(),
      cwd: identity.path,
      workspacePath: identity.path,
      idRegime: conversationIdRegimeFor('acp'),
      location: isRemote ? 'remote' : 'local',
      sshConnectionId: isRemote ? identity.host.id : null,
    });
  } catch (error) {
    await compensateHostRecord();
    throw error;
  }

  const conversation = mapConversationRowToConversation(row);
  if (conversation === null) {
    throw new Error(`createConversation: inserted row for ${id} is missing its task link`);
  }

  conversationEvents._emit('conversation:created', conversation);
  conversationWireEvents.emit(undefined, { type: 'created', conversation });
  appDbPokes.conversations.poke({ projectId: params.projectId, taskId: params.taskId });

  return conversation;
}
