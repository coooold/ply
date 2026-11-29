import { deferred } from '@ply/shared/testing';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import type { RequirementAnalysisProgress } from '../api/requirement-analysis-progress';
import { useRequirementAnalysisProgress } from './use-requirement-analysis-progress';

type Handlers = {
  onEvent: (value: RequirementAnalysisProgress) => void;
  onGap: () => void;
  signal: AbortSignal;
};
const client = vi.hoisted(() => ({
  workbenchGet: vi.fn(),
  requirementAnalysisProgress: { subscribe: vi.fn() },
}));
vi.mock('../api/client', () => ({ getOrchestrationClient: async () => client }));
function Probe({ jobId }: { jobId?: string }) {
  const frame = useRequirementAnalysisProgress('r1', 'a1', jobId);
  return <output>{frame?.markdown ?? '无进度'}</output>;
}
it('旧快照不回滚已收到的正文，换轮或停止后不接受上一轮的更新', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const el = document.createElement('div');
  const root = createRoot(el);
  const frame = (
    sequence: number,
    markdown: string,
    jobId = 'job1'
  ): RequirementAnalysisProgress => ({
    attemptId: 'a1',
    jobId,
    sequence,
    markdown,
    phase: 'writing',
  });
  const snapshot = deferred<{ requirementAnalysisProgress: RequirementAnalysisProgress }>();
  client.workbenchGet.mockReturnValueOnce(snapshot.promise).mockResolvedValue({});
  const unsubscribe = vi.fn();
  client.requirementAnalysisProgress.subscribe.mockResolvedValue(unsubscribe);
  const listeners = (): Handlers => client.requirementAnalysisProgress.subscribe.mock.lastCall?.[1];
  try {
    await act(async () => root.render(<Probe jobId="job1" />));
    const old = listeners();
    await act(async () => old.onEvent(frame(3, '当前修改')));
    await act(async () => snapshot.resolve({ requirementAnalysisProgress: frame(2, '旧稿') }));
    await act(async () => old.onEvent(frame(9, '其他作业', 'job2')));
    expect(el.textContent).toBe('当前修改');
    client.workbenchGet.mockResolvedValueOnce({ requirementAnalysisProgress: frame(4, '重连稿') });
    await act(async () => old.onGap());
    expect(el.textContent).toBe('重连稿');
    await act(async () => root.render(<Probe jobId="job2" />));
    expect(old.signal.aborted).toBe(true);
    expect(unsubscribe).toHaveBeenCalledOnce();
    await act(async () => old.onEvent(frame(10, '迟到消息')));
    expect(el.textContent).toBe('无进度');
    const current = listeners();
    await act(async () => current.onEvent(frame(1, '新轮次', 'job2')));
    expect(el.textContent).toBe('新轮次');
    await act(async () => root.render(<Probe />));
    await act(async () => current.onEvent(frame(2, '停机后', 'job2')));
    expect(el.textContent).toBe('无进度');
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});
