import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TranscriptTurn } from '@ply/core/runtimes/acp/api/client';
import type { HostRuntimesClient } from '@ply/core/services/runtime-broker/api';
import { ok } from '@ply/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAttemptTranscriptStore } from './attempt-transcript';
import type { AttemptWorkspace } from './jobs';

let directory: string;
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ply-workbench-transcript-'));
});
afterEach(async () => {
  await rm(directory, { force: true, recursive: true });
});

const workspace: AttemptWorkspace = {
  requirementId: 'requirement',
  nodeId: 'develop',
  attemptId: 'attempt',
  taskId: 'task',
  conversationId: 'conversation',
  projectId: 'project',
  workspaceId: 'workspace',
  repositoryId: 'repository',
  repositoryPath: '/disallowed/path',
  path: '/removed/worktree',
  baselineCommit: '1'.repeat(40),
  branch: 'task-branch',
  provenance: 'task-service',
};

function turn(seq: number, text: string): TranscriptTurn {
  return {
    initiator: 'user',
    seq,
    id: 'turn-' + seq,
    items: [
      { kind: 'message', id: 'user', role: 'user', seq: 0, text: '修改取消逻辑' },
      { kind: 'notification', id: 'notice', title: '通知', text: '不投影的诊断', seq: 1 },
      { kind: 'message', id: 'agent', role: 'assistant', seq: 2, text },
    ],
    outcome: { kind: 'done', reason: 'end_turn' },
  };
}

function runtime(initial: TranscriptTurn[]) {
  let attached = true;
  let turns = initial;
  const loadHistory = vi.fn<HostRuntimesClient['acp']['loadHistory']>(
    async ({ conversationId, before, limit }) => {
      expect(conversationId).toBe('conversation');
      if (!attached) return ok({ kind: 'unavailable' });
      const available = before === undefined ? turns : turns.filter((turn) => turn.seq < before);
      const page = available.slice(-limit);
      const nextCursor = available.length > page.length ? (page[0]?.seq ?? null) : null;
      return ok({
        kind: 'available',
        turns: page,
        nextCursor,
        position: {
          generation: 'test',
          historyRevision: 1,
          lastCommittedTurnSeq: page.at(-1)?.seq ?? null,
        },
        coverage: { fromSeq: nextCursor, beforeSeq: before ?? null },
      });
    }
  );
  return {
    loadHistory,
    terminate() {
      attached = false;
    },
    replay(partial: TranscriptTurn[]) {
      turns = partial;
    },
  };
}

describe('独立任务历史会话快照', () => {
  it('ACP 结束、应用重启和工作树消失后仍可读取，且不会保存凭据、附件 URL 或诊断', async () => {
    const store = createAttemptTranscriptStore(directory);
    const acp = runtime([
      turn(
        0,
        '实现见固定提交。Authorization: Bearer SAMPLE_SECRET data:image/png;base64,NOT_ATTACHMENT'
      ),
    ]);
    await store.capture(workspace, acp);
    acp.terminate();
    const reopened = createAttemptTranscriptStore(directory);
    const page = await reopened.read(workspace);
    expect(page).toMatchObject({ kind: 'available', nextBefore: null, truncated: false });
    expect(page.messages.map(({ role }) => role)).toEqual(['user', 'assistant']);
    expect(page.messages[1].text).toContain('[REDACTED]');
    const [snapshot] = await readdir(directory);
    const saved = await readFile(join(directory, snapshot), 'utf8');
    expect(saved).not.toContain('SAMPLE_SECRET');
    expect(saved).not.toContain('NOT_ATTACHMENT');
    expect(saved).not.toContain('不投影的诊断');
    expect(saved).not.toContain(workspace.path);
    expect((await stat(join(directory, snapshot))).mode & 0o777).toBe(0o600);
    await reopened.capture(workspace, acp);
    await expect(reopened.read(workspace)).resolves.toEqual(page);
  });

  it('不同需求、工作树、轮次、任务和会话不能读同一个快照', async () => {
    const store = createAttemptTranscriptStore(directory);
    await store.capture(workspace, runtime([turn(0, '绑定历史')]));
    for (const override of [
      { requirementId: 'wrong' },
      { nodeId: 'wrong' },
      { taskId: 'wrong' },
      { attemptId: 'wrong' },
      { conversationId: 'wrong' },
      { workspaceId: 'wrong' },
      { projectId: 'wrong' },
      { provenance: 'engine-private' as const },
    ]) {
      await expect(store.read({ ...workspace, ...override })).resolves.toMatchObject({
        kind: 'unavailable',
        messages: [],
      });
    }
  });

  it('读取中途被重新关联时不保存外部任务的内容', async () => {
    const store = createAttemptTranscriptStore(directory);
    await store.capture(workspace, runtime([turn(0, '绑定历史')]));
    const acp = runtime([turn(1, '后来关联到别的任务')]);
    await store.capture(workspace, acp, undefined, () => false);
    expect((await store.read(workspace)).messages.at(-1)?.text).toBe('绑定历史');
  });

  it('严格分页，部分重放不覆盖旧记录，已取消的未提交轮次仍留下可读消息', async () => {
    const store = createAttemptTranscriptStore(directory);
    const acp = runtime(Array.from({ length: 28 }, (_, seq) => turn(seq, '回复 ' + seq)));
    await store.capture(workspace, acp, turn(28, '取消前的草稿'));
    const newest = await store.read(workspace);
    expect(newest.messages.length).toBe(48);
    expect(newest.messages.at(-1)?.text).toBe('取消前的草稿');
    expect(newest.nextBefore).toBe(5);

    acp.replay([turn(0, '不完整重放')]);
    await store.capture(workspace, acp);
    await expect(store.read(workspace)).resolves.toEqual(newest);

    const older = await store.read(workspace, newest.nextBefore ?? undefined);
    expect(older.messages.length).toBe(10);
    expect(older.messages.at(-1)?.text).toBe('回复 4');
    expect(older.nextBefore).toBe(null);
  });
});
