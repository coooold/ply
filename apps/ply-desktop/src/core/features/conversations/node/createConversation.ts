import { randomUUID } from 'node:crypto';
import {
  formatHostRef,
  hostRefEquals,
  type HostRef,
  type SerializedHostRef,
} from '@ply/core/primitives/host/api';
import { and, eq, isNull } from 'drizzle-orm';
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
import {
  mapConversationRowToConversation,
  mapProjectRootConversation,
} from '@core/features/conversations/api/node/utils';
import type { ConversationsRuntimeBroker } from '@core/features/conversations/api/runtime-adapter';
import type { ProjectProvider } from '@core/features/projects/api/node/project-provider';
import { type ConversationConfig } from '@core/primitives/conversations/api';
import {
  type Conversation,
  type CreateConversationParams,
} from '@core/primitives/conversations/api';
import type { AppDb } from '@core/services/app-db/node/db';
import { appDbPokes } from '@core/services/app-db/node/pokes';
import { projects, tasks } from '@core/services/app-db/node/schema';

type ConversationCreateDb = Pick<AppDb, 'delete' | 'insert' | 'select' | 'update'>;

export type ConversationWorkspaceIdentityResolver = Readonly<{
  resolve(workspaceId: string): Promise<{ host: HostRef; path: string } | null>;
}>;
type AttachedProjectRoot = Pick<ProjectProvider, 'project' | 'host' | 'repoPath'>;

function activeProjectRootWorkspaceId(db: ConversationCreateDb, projectId: string) {
  return db
    .select({ workspaceId: projects.repositoryWorkspaceId })
    .from(projects)
    .where(and(eq(projects.id, projectId), isNull(projects.deletedAt)))
    .get()?.workspaceId;
}

export async function createConversation(
  params: CreateConversationParams,
  dependencies: {
    db: ConversationCreateDb;
    runtimes: ConversationsRuntimeBroker;
    hostIsReachable: (hostRef: SerializedHostRef) => boolean;
    workspaceIdentity: ConversationWorkspaceIdentityResolver;
    attachedProject?: AttachedProjectRoot;
  }
): Promise<Conversation> {
  const provider = toAgentProviderId(params.provider);
  const { db: database, runtimes } = dependencies;
  const id = params.id ?? randomUUID();
  const projectRoot = params.taskId === null;
  const { attachedProject } = dependencies;
  let workspaceId: string | null | undefined;
  if (params.taskId === null) {
    workspaceId = activeProjectRootWorkspaceId(database, params.projectId);
    if (
      !attachedProject ||
      attachedProject.project.id !== params.projectId ||
      attachedProject.project.repositoryWorkspaceId !== workspaceId
    ) {
      throw new Error('createConversation: the project has no attached root workspace');
    }
  } else {
    const [taskRow] = await database
      .select({ workspaceId: tasks.workspaceId })
      .from(tasks)
      .where(
        and(
          eq(tasks.id, params.taskId),
          eq(tasks.projectId, params.projectId),
          isNull(tasks.deletedAt)
        )
      )
      .limit(1);
    workspaceId = taskRow?.workspaceId;
  }
  const identity = workspaceId ? await dependencies.workspaceIdentity.resolve(workspaceId) : null;
  if (
    !identity ||
    (projectRoot &&
      (!attachedProject ||
        !hostRefEquals(identity.host, attachedProject.host) ||
        identity.path !== attachedProject.repoPath))
  )
    throw new Error('createConversation: no resolvable workspace for the conversation owner');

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
    // The host call can outlive project deletion or a root workspace change.
    if (projectRoot && activeProjectRootWorkspaceId(database, params.projectId) !== workspaceId) {
      throw new Error('createConversation: the project root changed while creating a conversation');
    }
    row = registry.register({
      id,
      projectId: params.projectId,
      taskId: params.taskId,
      title: params.title,
      provider,
      config,
      // Native session IDs are written after the ACP session starts.
      providerSessionId: null,
      isInitialConversation: !projectRoot && (params.isInitialConversation ?? false),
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

  const conversation = projectRoot
    ? mapProjectRootConversation(row)
    : mapConversationRowToConversation(row);
  if (conversation === null) {
    throw new Error(`createConversation: inserted row for ${id} is missing its owner`);
  }

  conversationEvents._emit('conversation:created', conversation);
  conversationWireEvents.emit(undefined, { type: 'created', conversation });
  appDbPokes.conversations.poke({
    projectId: params.projectId,
    taskId: params.taskId ?? undefined,
  });

  return conversation;
}
