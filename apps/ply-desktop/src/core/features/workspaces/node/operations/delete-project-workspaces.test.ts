import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectWorkspaceRow } from '@core/primitives/workspaces/api';
import { deleteProjectWorkspaces } from './delete-project-workspaces';

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  remove: vi.fn(),
}));
vi.mock('./list-project-workspaces', () => ({
  listProjectWorkspaces: mocks.list,
}));
vi.mock('@core/features/workspaces/api/node/operations/workspace-removal', () => ({
  deleteWorkspacePathThroughRegistry: mocks.remove,
}));

describe('deleteProjectWorkspaces', () => {
  let root: string;
  let planFile: string;
  let rows: ProjectWorkspaceRow[];
  const projectId = 'project';
  const deleteTask = vi.fn();
  function row(id: string, taskIds: string[]): ProjectWorkspaceRow {
    return {
      kind: id === 'main' ? 'root' : 'workspace',
      path: id === 'main' ? root : join(root, id),
      projectId,
      workspaceId: id,
      branch: id,
      tasks: taskIds.map((taskId) => ({
        taskId,
        name: taskId,
        status: 'in_progress' as const,
        updatedAt: '2026-01-01T00:00:00Z',
      })),
      canDelete: id !== 'main',
      canCleanArtifacts: id !== 'main',
      pathState: 'measured',
      hasActiveSessions: false,
      pendingRemoval: false,
      usage: null,
      gitStats: null,
      errors: [],
    };
  }
  async function run(
    paths: string[],
    expectedWorkspaces?: { path: string; workspaceId: string | null }[]
  ) {
    return deleteProjectWorkspaces(
      {
        db: {} as never,
        taskSessions: { getTask: vi.fn() },
        runtimes: { client: vi.fn() },
        taskService: { deleteTask },
      },
      { projectId, paths, expectedWorkspaces }
    );
  }

  beforeEach(async () => {
    vi.resetAllMocks();
    root = await mkdtemp(join(tmpdir(), 'ply-delete-workspaces-'));
    planFile = join(root, '.ply', 'orchestration.json');
    await mkdir(join(root, '.ply'));
    rows = [row('main', []), row('one', ['a', 'b']), row('two', ['c']), row('locked', [])];
    rows[3]!.canDelete = false;
    mocks.list.mockResolvedValue({ rows });
    mocks.remove.mockResolvedValue({ success: true });
  });
  afterEach(async () => rm(root, { recursive: true, force: true }));

  it('removes each confirmed worktree once, including worktrees shared by tasks', async () => {
    mocks.remove.mockImplementation(async (_db, _runtime, input) =>
      input.workspaceId === 'two'
        ? { success: false, error: { message: 'host refused' } }
        : { success: true }
    );
    const result = await run([...rows.map((row) => row.path), join(root, 'unknown')]);
    expect(result.results.map((row) => (row.success ? 'ok' : row.reason))).toEqual([
      'root-refused',
      'ok',
      'delete-failed',
      'unsupported-workspace',
      'workspace-not-found',
    ]);
    expect(deleteTask.mock.calls).toEqual(
      ['a', 'b', 'c'].map((t) => [
        projectId,
        t,
        { deleteWorktree: false, deleteBranch: false, deleteConversations: false },
      ])
    );
    expect(mocks.remove.mock.calls.map((call) => call[2].workspaceId)).toEqual(['one', 'two']);
  });

  it('rejects a replacement at the confirmed path and deletes only the unchanged worktree', async () => {
    const [oldPath, otherPath] = [rows[1]!.path, rows[2]!.path];
    const result = await run(
      [oldPath, otherPath],
      [
        { path: oldPath, workspaceId: 'removed-before-confirmation' },
        { path: otherPath + '/', workspaceId: 'two' },
      ]
    );
    expect(result.results.map((r) => r.success)).toEqual([false, true]);
    expect(deleteTask.mock.calls.map((call) => call[1])).toEqual(['c']);
    expect(mocks.remove.mock.calls.map((call) => call[2].workspaceId)).toEqual(['two']);
  });

  it('fails closed for missing, ambiguous, or unidentifiable snapshots', async () => {
    const path = rows[1]!.path;
    for (const snapshot of [
      [],
      [{ path, workspaceId: null }],
      [
        { path, workspaceId: 'changed' },
        { path, workspaceId: 'one' },
      ],
    ])
      expect((await run([path], snapshot)).failedCount).toBe(1);
    rows[1]!.workspaceId = null;
    expect((await run([path], [{ path, workspaceId: null }])).failedCount).toBe(1);
    expect(deleteTask).not.toHaveBeenCalled();
    expect(mocks.remove).not.toHaveBeenCalled();
  });

  it('can retry the worktree removal after its tasks have detached', async () => {
    mocks.remove.mockResolvedValueOnce({ success: false, error: { message: 'host refused' } });
    expect((await run([rows[1]!.path])).failedCount).toBe(1);
    rows[1]!.tasks = [];
    expect((await run([rows[1]!.path])).succeededCount).toBe(1);
    expect(mocks.remove).toHaveBeenCalledTimes(2);
  });

  it('does not read or edit project orchestration files when deleting checkout records', async () => {
    await writeFile(planFile, '{ invalid');
    const result = await run([rows[1]!.path]);
    expect(result.succeededCount).toBe(1);
    expect(mocks.remove).toHaveBeenCalledOnce();
    expect(await readFile(planFile, 'utf8')).toBe('{ invalid');
  });

  it('does not call the Host deletion when detaching linked tasks fails', async () => {
    deleteTask.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('cannot detach b'));
    expect((await run([rows[1]!.path])).failedCount).toBe(1);
    expect(mocks.remove).not.toHaveBeenCalled();
  });
});
