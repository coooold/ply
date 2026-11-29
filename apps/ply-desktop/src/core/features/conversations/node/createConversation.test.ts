import { hostRef, LOCAL_HOST_REF } from '@ply/core/primitives/host/api';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createConversation } from './createConversation';

vi.mock('@core/features/conversations/api/node', () => ({
  conversationWireEvents: { emit: vi.fn() },
}));
vi.mock('@core/features/conversations/api/node/conversation-events', () => ({
  conversationEvents: { _emit: vi.fn() },
}));
vi.mock('@core/services/app-db/node/pokes', () => ({
  appDbPokes: { conversations: { poke: vi.fn() } },
}));
const conversationRow = {
  id: 'conv-1',
  projectId: 'project-1',
  taskId: 'task-1',
  title: 'Chat',
  provider: 'claude',
  type: 'acp',
  config: { version: '1', type: 'acp' },
  isInitialConversation: false,
  agentStatus: null,
  agentStatusSeen: 1,
  createdAt: '2026-01-01 00:00:00',
  updatedAt: '2026-01-01 00:00:00',
  providerSessionId: null,
  cwd: '/work/repo',
  workspacePath: '/work/repo',
  idRegime: 'provider-minted',
  lastSessionActivityAt: '2026-01-01T00:00:00.000Z',
  observedStatus: null,
  lastObservedAt: null,
  origin: 'registered',
  location: 'local',
  sshConnectionId: null,
  untrackedAt: null,
  deletionTombstone: null,
};

function fakeDatabase(
  options: { failInsert?: boolean; rootWorkspaceId?: () => string | null } = {}
) {
  const inserted: unknown[] = [];
  return {
    inserted,
    select: vi.fn(() => ({
      from: () => ({
        where: () => ({
          limit: async () => [{ id: 'other-conv', workspaceId: 'workspace-1' }],
          get: () => {
            const workspaceId = options.rootWorkspaceId?.();
            return workspaceId ? { workspaceId } : undefined;
          },
          // Registry purge's tracked-rows check: untrack always ran first, so none remain.
          all: () => [],
        }),
      }),
    })),
    insert: vi.fn(() => ({
      values: (values: unknown) => ({
        onConflictDoUpdate: () => ({
          returning: () => ({
            get: () => {
              if (options.failInsert) throw new Error('constraint violation');
              inserted.push(values);
              return { ...conversationRow, ...(values as object) };
            },
          }),
        }),
      }),
    })),
    delete: vi.fn(() => ({
      where: () => ({ execute: async () => {}, run: () => ({ changes: 1 }) }),
    })),
    update: vi.fn(() => ({
      set: () => ({ where: () => ({ run: () => ({ changes: 1 }) }) }),
    })),
  };
}

const hostConversations = {
  create: vi.fn(async (input: { id: string }) => ({ success: true as const, data: input })),
  delete: vi.fn(async () => ({ success: true as const, data: undefined })),
};
const runtimes = {
  client: vi.fn(async () => ({
    success: true as const,
    data: { conversations: hostConversations },
  })),
} as never;

function dependencies(overrides: Partial<Parameters<typeof createConversation>[1]> = {}) {
  return {
    db: fakeDatabase() as never,
    runtimes,
    hostIsReachable: vi.fn(() => true),
    workspaceIdentity: {
      resolve: vi.fn(async () => ({ host: LOCAL_HOST_REF, path: '/work/repo' })),
    },
    ...overrides,
  };
}

const baseParams = {
  projectId: 'project-1',
  taskId: 'task-1',
  provider: 'claude',
  title: 'Chat',
  id: 'conv-1',
};

const attachedProject = {
  host: LOCAL_HOST_REF,
  repoPath: '/work/repo',
  project: {
    id: 'project-1',
    name: 'Project',
    type: 'local' as const,
    path: '/work/repo',
    baseRef: null,
    repositoryWorkspaceId: 'workspace-root',
    createdAt: '2026-01-01',
    updatedAt: '2026-01-01',
  },
};

/** Host-first additional-conversation creation (spec §6.2-6.3). */
describe('createConversation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('registers a project-root chat at the attached root without a task', async () => {
    const database = fakeDatabase({ rootWorkspaceId: () => 'workspace-root' });
    const deps = dependencies({ db: database as never, attachedProject });
    const conversation = await createConversation(
      { ...baseParams, taskId: null, isInitialConversation: true },
      deps
    );
    expect(deps.workspaceIdentity.resolve).toHaveBeenCalledExactlyOnceWith('workspace-root');
    expect(hostConversations.create).toHaveBeenCalledWith(
      expect.objectContaining({ cwd: '/work/repo', workspacePath: '/work/repo' })
    );
    expect(database.inserted).toEqual([
      expect.objectContaining({
        projectId: 'project-1',
        taskId: null,
        cwd: '/work/repo',
        isInitialConversation: false,
      }),
    ]);
    expect(conversation.taskId).toBeNull();
  });

  it('compensates the host create when the project disappears before attaching the chat', async () => {
    const rootWorkspaceId = vi.fn().mockReturnValueOnce('workspace-root').mockReturnValue(null);
    const database = fakeDatabase({ rootWorkspaceId });
    await expect(
      createConversation(
        { ...baseParams, taskId: null },
        dependencies({ db: database as never, attachedProject })
      )
    ).rejects.toThrow('project root changed');
    expect(hostConversations.delete).toHaveBeenCalledWith({ conversationId: baseParams.id });
    expect(database.inserted).toEqual([]);
  });

  it('rejects mismatching project-root identity rather than creating in another directory', async () => {
    const database = fakeDatabase({ rootWorkspaceId: () => 'workspace-root' });
    await expect(
      createConversation(
        { ...baseParams, taskId: null },
        dependencies({
          db: database as never,
          attachedProject,
          workspaceIdentity: {
            resolve: async () => ({ host: LOCAL_HOST_REF, path: '/another/repo' }),
          },
        })
      )
    ).rejects.toThrow('no resolvable workspace');
    expect(hostConversations.create).not.toHaveBeenCalled();
  });

  it('rejects removed providers before writing a conversation', async () => {
    const deps = dependencies();
    await expect(createConversation({ ...baseParams, provider: 'opencode' }, deps)).rejects.toThrow(
      'Unknown agent provider'
    );
    expect(deps.db.select).not.toHaveBeenCalled();
    expect(hostConversations.create).not.toHaveBeenCalled();
  });

  it('registers the host record before the client row, with the workspace path frozen', async () => {
    const deps = dependencies();
    const conversation = await createConversation(
      { ...baseParams, initialQueue: [{ text: 'hello' }] },
      deps
    );

    expect(conversation).toMatchObject({ id: 'conv-1', type: 'acp' });
    expect(hostConversations.create).toHaveBeenCalledTimes(1);
    const hostInput = hostConversations.create.mock.calls[0][0] as Record<string, unknown>;
    expect(hostInput).toMatchObject({
      conversationId: 'conv-1',
      cwd: '/work/repo',
      workspacePath: '/work/repo',
      idRegime: 'provider-minted',
      config: expect.objectContaining({ initialQueue: [{ text: 'hello' }] }),
    });
    const db = deps.db as unknown as ReturnType<typeof fakeDatabase>;
    expect(hostConversations.create.mock.invocationCallOrder[0]).toBeLessThan(
      db.insert.mock.invocationCallOrder[0]
    );
    expect(db.inserted[0]).toMatchObject({ cwd: '/work/repo', workspacePath: '/work/repo' });
  });

  it('stores provider-native ACP configuration defaults', async () => {
    await createConversation(
      {
        ...baseParams,
        options: {
          model: 'sonnet',
          mode: 'agent-full-access',
          reasoning_effort: 'high',
          collaboration_mode: 'plan',
        },
      },
      dependencies()
    );

    expect(hostConversations.create).toHaveBeenCalledWith(
      expect.objectContaining({
        config: expect.objectContaining({
          options: {
            model: 'sonnet',
            mode: 'agent-full-access',
            reasoning_effort: 'high',
            collaboration_mode: 'plan',
          },
        }),
      })
    );
  });

  it('refuses creation against an unreachable remote host before touching the host or DB', async () => {
    const deps = dependencies({
      hostIsReachable: vi.fn(() => false),
      workspaceIdentity: {
        resolve: vi.fn(async () => ({ host: hostRef('remote', 'conn-1'), path: '/work/repo' })),
      },
    });

    await expect(createConversation(baseParams, deps)).rejects.toThrow(
      'The workspace host is offline'
    );
    expect(hostConversations.create).not.toHaveBeenCalled();
    expect((deps.db as unknown as ReturnType<typeof fakeDatabase>).insert).not.toHaveBeenCalled();
  });

  it('compensates with a direct host delete when the client insert fails', async () => {
    const deps = dependencies({ db: fakeDatabase({ failInsert: true }) as never });

    await expect(createConversation(baseParams, deps)).rejects.toThrow('constraint violation');
    expect(hostConversations.create).toHaveBeenCalledTimes(1);
    expect(hostConversations.delete).toHaveBeenCalledWith({ conversationId: 'conv-1' });
  });

  it('fails without a client insert when host registration fails', async () => {
    hostConversations.create.mockResolvedValueOnce({
      success: false,
      error: { type: 'immutable-field-mismatch', message: 'id reuse' },
    } as never);
    const deps = dependencies();

    await expect(createConversation(baseParams, deps)).rejects.toThrow('id reuse');
    expect((deps.db as unknown as ReturnType<typeof fakeDatabase>).insert).not.toHaveBeenCalled();
    expect(hostConversations.delete).not.toHaveBeenCalled();
  });
});
