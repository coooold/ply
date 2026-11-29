import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppDb } from '@core/services/app-db/node/db';
import type { LockedTemplate, TemplateNode } from '../../api/plugins/graph';
import type { Ref } from '../../api/plugins/protocol';
import type { WorkflowState } from '../../api/workflow-state';
import type { HostRequest } from '../engine/engine';
import type { AttemptWorkspace } from '../host/jobs';
import type { WorkbenchRequirement } from '../workbench-repository';
import { deliveryGit } from './git-retention';
import { createWorkbenchDeliveryService } from './workbench-delivery-service';
import { createWorkbenchRollbackService } from './workbench-rollback-service';

const records = new Map<string, WorkbenchRequirement<WorkflowState>>();
vi.mock('../workbench-repository', () => ({
  createWorkbenchRepository: () => ({ get: (id: string) => records.get(id) ?? null }),
}));
vi.setConfig({ testTimeout: 30_000 });

const now = '2026-11-29T00:00:00.000Z';
let root: string;
beforeEach(async () => {
  root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'ply-workbench-delivery-')));
});
afterEach(async () => {
  records.clear();
  await rm(root, { recursive: true, force: true });
});

function git(cwd: string, ...args: string[]) {
  return deliveryGit(cwd)
    .exec(args)
    .then(({ stdout }) => stdout.trim());
}

function node(id: string, type: string, deps: TemplateNode['deps'] = []): TemplateNode {
  return { id, type, version: '1.0.0', config: {}, scope: {}, deps, inputs: {} };
}

async function fixture() {
  const repositoryPath = path.join(root, 'repo');
  await git(root, 'init', '--initial-branch=main', repositoryPath);
  await git(repositoryPath, 'config', 'user.name', 'Local test');
  await git(repositoryPath, 'config', 'user.email', 'local@example.invalid');
  await git(repositoryPath, 'commit', '--allow-empty', '-m', 'initial');
  const baseline = await git(repositoryPath, 'rev-parse', 'HEAD');
  const checkoutPath = path.join(root, 'impl');
  await git(repositoryPath, 'worktree', 'add', '-b', 'ply/attempt', checkoutPath, baseline);
  await writeFile(path.join(checkoutPath, 'work'), 'task contribution');
  await git(checkoutPath, 'add', 'work');
  await git(checkoutPath, 'commit', '-m', 'Implement');
  const commit = await git(checkoutPath, 'rev-parse', 'HEAD');
  const commits = [{ repositoryId: 'repo', commit }];
  const bundle: Ref = { kind: 'candidate.set', schemaVersion: 1, id: 'bundle', revision: '1' };
  const template: LockedTemplate = {
    protocol: 1,
    id: 'template',
    version: '1',
    title: 'fixture',
    nodes: [
      node('impl', 'ply.repo-task'),
      node('milestone', 'ply.milestone-gate'),
      node('accept', 'ply.manual-acceptance'),
      node('archive', 'ply.archive', [{ nodeId: 'accept', gate: 'accepted' }]),
    ],
  };
  const state: WorkflowState = {
    protocol: 1,
    template,
    baseTemplate: template,
    repositoryIds: ['repo'],
    active: { archive: 'archive-1', impl: 'impl-1' },
    selected: { accept: 'accept-1', milestone: 'milestone-1' },
    attempts: [
      {
        id: 'archive-1',
        nodeId: 'archive',
        status: 'waiting',
        inputs: { bundle: [bundle] },
        startedAt: now,
        consumedEvents: [],
      },
      {
        id: 'impl-1',
        nodeId: 'impl',
        status: 'cancelled',
        inputs: {},
        startedAt: now,
        consumedEvents: [],
      },
    ],
    deliveries: ['accept', 'milestone'].map((nodeId) => ({
      id: nodeId + '-1',
      nodeId,
      attemptId: nodeId + '-attempt',
      inputs: {},
      outputs: { bundle: [bundle] },
      candidate: bundle,
      report: bundle,
      check: 'pass',
      createdAt: now,
    })),
    decisions: ['accept', 'milestone'].map((nodeId) => ({
      deliveryId: nodeId + '-1',
      nodeId,
      ownerId: 'owner',
      kind: 'accepted',
      candidate: bundle,
      note: '',
      createdAt: now,
    })),
    artifacts: [{ ref: bundle, value: { candidates: commits } }],
    reviews: [],
    revisions: [],
    operations: [
      {
        attemptId: 'impl-1',
        key: 'task',
        service: 'repo.task',
        request: {},
        result: { id: 'known-job' },
      },
    ],
  };
  const record = {
    id: 'requirement',
    kind: 'workflow',
    revision: 1,
    title: 'Fixture',
    goal: 'Ship',
    createdAt: 1,
    updatedAt: 1,
    state,
    strategy: 'independent-branch',
    template: { id: 'template', version: 1 },
    projects: [
      {
        projectId: 'project',
        repositoryId: 'repo',
        baselineCommit: baseline,
        integrationBranch: 'ply/integration',
        targetBranch: 'main',
      },
    ],
  } satisfies WorkbenchRequirement<WorkflowState>;
  records.set(record.id, record);
  const workspace: AttemptWorkspace = {
    requirementId: record.id,
    attemptId: 'impl-1',
    nodeId: 'impl',
    provenance: 'task-service',
    taskId: 'task',
    workspaceId: 'workspace',
    repositoryId: 'repo',
    projectId: 'project',
    repositoryPath,
    path: checkoutPath,
    branch: 'ply/attempt',
    baselineCommit: baseline,
  };
  const db = {} as AppDb;
  const loadProject = async (id: string) =>
    id === 'project'
      ? { id, type: 'local' as const, path: repositoryPath, repositoryWorkspaceId: 'repo' }
      : null;
  const request: HostRequest = {
    context: {
      requirementId: record.id,
      nodeId: 'archive',
      attemptId: 'archive-1',
      repositoryIds: ['repo'],
      config: {},
      inputs: {},
      signal: new AbortController().signal,
    },
    key: 'inspect',
    service: 'delivery.inspect',
    request: { candidates: commits, strategy: 'independent' },
    read: async () => ({}),
  };
  return { record, db, loadProject, workspace, request, commit };
}

describe('durable workbench delivery facade', () => {
  it('validates the durable decision and reconciles a missing Git branch after restart', async () => {
    const { record, db, loadProject, request, workspace, commit } = await fixture();
    const service = createWorkbenchDeliveryService(db, loadProject);
    const decisions = record.state.decisions;
    record.state.decisions = decisions.filter((item) => item.nodeId !== 'accept');
    await expect(service.inspect(request)).rejects.toThrow('负责人签收');
    record.state.decisions = decisions;
    await expect(
      service.inspect({
        ...request,
        request: { strategy: 'merge-main', candidates: [{ repositoryId: 'repo', commit }] },
      })
    ).rejects.toThrow('无权');
    await expect(service.inspect(request)).resolves.toMatchObject({
      kind: 'delivery',
      repositories: [{ repositoryId: 'repo', actualCommit: commit, status: 'retained' }],
    });
    expect(await git(workspace.repositoryPath, 'rev-parse', 'ply/integration')).toBe(commit);
  });

  it('persists pending cleanup and replays a rollback after restart with a confirmed host lease', async () => {
    const { record, db, loadProject, workspace } = await fixture();
    const options = {
      db,
      loadProject,
      directory: path.join(root, 'rollback-ledger'),
      readAttemptWorkspaces: vi.fn(async () => [workspace]),
    };
    const rollback = createWorkbenchRollbackService(options);
    await expect(rollback.recordRollback(record.id, ['impl-1'])).rejects.toThrow('确认回退');
    delete record.state.active.impl;
    record.state.revisions.push({
      nodeId: 'impl',
      kind: 'rollback',
      reason: 'Rollback',
      affected: [],
      attemptIds: ['impl-1'],
      createdAt: now,
    });
    await expect(rollback.recordRollback(record.id, ['impl-1'])).resolves.toMatchObject({
      cleanup: [{ status: 'pending', workspaceId: workspace.workspaceId }],
    });
    const resumed = createWorkbenchRollbackService({
      ...options,
      withStoppedWorkspace: async (_workspace, action) => action(),
    });
    await expect(resumed.recover(record.id)).resolves.toMatchObject({
      cleanup: [{ status: 'cleaned', workspaceId: workspace.workspaceId }],
    });
    await expect(resumed.recover(record.id)).resolves.toMatchObject({
      cleanup: [{ status: 'cleaned', workspaceId: workspace.workspaceId }],
    });
    expect(options.readAttemptWorkspaces).toHaveBeenCalledWith(
      { requirementId: record.id, attemptId: 'impl-1', nodeId: 'impl' },
      ['known-job']
    );
  });

  it('recognizes a manually removed task tree after the project is no longer available', async () => {
    const { record, db, loadProject, workspace } = await fixture();
    const options = {
      db,
      loadProject,
      directory: path.join(root, 'rollback-ledger'),
      readAttemptWorkspaces: vi.fn(async () => [workspace]),
    };
    record.state.operations.push({
      attemptId: 'impl-1',
      service: 'repo.task',
      key: 'without-db-ack',
      request: {},
    });
    delete record.state.active.impl;
    record.state.revisions.push({
      nodeId: 'impl',
      kind: 'rollback',
      reason: 'Rollback',
      affected: [],
      attemptIds: ['impl-1'],
      createdAt: now,
    });
    const before = createWorkbenchRollbackService(options);
    await expect(before.recordRollback(record.id, ['impl-1'])).resolves.toMatchObject({
      cleanup: [{ status: 'pending', workspaceId: workspace.workspaceId }],
    });
    expect(options.readAttemptWorkspaces).toHaveBeenCalledWith(
      { requirementId: record.id, attemptId: 'impl-1', nodeId: 'impl' },
      undefined
    );
    await git(workspace.repositoryPath, 'worktree', 'remove', '--', workspace.path);
    const reopened = createWorkbenchRollbackService({ ...options, loadProject: async () => null });
    await expect(reopened.recover(record.id)).resolves.toMatchObject({
      cleanup: [{ status: 'absent', workspaceId: workspace.workspaceId }],
    });
    options.readAttemptWorkspaces.mockResolvedValue([]);
    await expect(reopened.recover(record.id)).resolves.toMatchObject({
      cleanup: [{ status: 'absent', workspaceId: workspace.workspaceId }],
    });
  });
});
