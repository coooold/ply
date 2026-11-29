import { openFixture } from '@tooling/utils/db';
import { expect, it, vi } from 'vitest';
import { createConversationRegistry } from '@core/features/conversations/api/node/registry';
import { workspaceRegistryTable } from '@core/features/workspaces/api/node/registry';
import { projects, tasks } from '@core/services/app-db/node/schema';
import { createOpenTaskWindowOperation } from './task-window-operations';

it('opens only a real local task and permits only its own live conversation', async () => {
  const fixture = await openFixture('empty');
  try {
    const { db } = fixture;
    await db.insert(workspaceRegistryTable).values([
      { id: 'local', type: 'local', kind: 'repository', location: 'local', path: '/local' },
      {
        id: 'remote',
        type: 'project-ssh',
        kind: 'repository',
        location: 'remote',
        path: '/remote',
      },
    ]);
    await db.insert(projects).values([
      { id: 'project', name: 'Local project', repositoryWorkspaceId: 'local' },
      { id: 'remote-project', name: 'Remote project', repositoryWorkspaceId: 'remote' },
    ]);
    await db.insert(tasks).values([
      { id: 'task', name: 'Task', projectId: 'project', status: 'in_progress' },
      { id: 'other', name: 'Another task', projectId: 'project', status: 'in_progress' },
      {
        id: 'remote-task',
        name: 'Remote task',
        projectId: 'remote-project',
        status: 'in_progress',
      },
      {
        id: 'deleted',
        name: 'Deleted',
        projectId: 'project',
        status: 'in_progress',
        deletedAt: 'now',
      },
    ]);
    const registry = createConversationRegistry(db);
    for (const [id, taskId] of [
      ['owned', 'task'],
      ['foreign', 'other'],
    ]) {
      registry.adopt({
        id,
        title: id,
        provider: 'claude',
        type: 'acp',
        location: 'local',
        workspacePath: '/local',
        lastObservedAt: '2026-01-01T00:00:00.000Z',
        observedStatus: 'present',
      });
      registry.annotate(id, { projectId: 'project', taskId });
    }

    const open = vi.fn(async () => {});
    const run = createOpenTaskWindowOperation(db, open);
    const target = { projectId: 'project', taskId: 'task', conversationId: 'owned' };

    await expect(run({ ...target, taskId: 'deleted' })).resolves.toMatchObject({ success: false });
    await expect(run({ ...target, projectId: 'wrong' })).resolves.toMatchObject({ success: false });
    await expect(run({ ...target, conversationId: 'foreign' })).resolves.toMatchObject({
      success: false,
    });
    await expect(
      run({ projectId: 'remote-project', taskId: 'remote-task' })
    ).resolves.toMatchObject({
      success: false,
    });
    expect(open).not.toHaveBeenCalled();
    await expect(run(target)).resolves.toEqual({ success: true });
    expect(open).toHaveBeenCalledExactlyOnceWith(target);
  } finally {
    fixture.close();
  }
});
