import { Button } from '@ply/ui/react/primitives';
import { useState } from 'react';
import { getOrchestrationClient, type OrchestrationClient } from '../api/client';
import type { WorkflowAttempt } from '../api/workflow-state';
import { workbenchDate } from './workbench-evidence';

type History = Awaited<ReturnType<OrchestrationClient['workbenchHistory']>>;
const roleLabel = { user: '负责人', assistant: 'Agent' } as const;

export function WorkbenchAttemptHistory({
  requirementId,
  attempt,
}: {
  requirementId: string;
  attempt: WorkflowAttempt;
}) {
  const [result, setResult] = useState<History>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  async function ask(before?: number) {
    if (loading) return;
    setLoading(true);
    setError('');
    try {
      const data = await (
        await getOrchestrationClient()
      ).workbenchHistory({
        requirementId,
        attemptId: attempt.id,
        ...(before === undefined ? {} : { before }),
      });
      if (before !== undefined && data.kind === 'unavailable') {
        setError('更早的消息暂不可读取，仍可查看已加载的记录。');
        return;
      }
      setResult((previous) => {
        if (!previous || before === undefined) return data;
        const messages = [
          ...new Map(
            [...data.messages, ...previous.messages].map((item) => [item.id, item])
          ).values(),
        ];
        return { ...data, messages, truncated: previous.truncated || data.truncated };
      });
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
    } finally {
      setLoading(false);
    }
  }

  return (
    <section className="space-y-2" aria-label="历史会话">
      <p className="text-xs text-foreground-muted">
        历史会话 · {workbenchDate(attempt.startedAt)} ·{' '}
        <code className="break-all">{attempt.id}</code>
      </p>
      {!result && (
        <Button size="sm" disabled={loading} onClick={() => void ask()}>
          {loading ? '读取会话中…' : '查看历史会话'}
        </Button>
      )}
      {result?.kind === 'unavailable' && (
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-sm text-foreground-muted">尚未找到可读取的会话记录。</p>
          <Button size="xs" disabled={loading} onClick={() => void ask()}>
            重新读取
          </Button>
        </div>
      )}
      {result?.kind === 'available' && (
        <>
          {result.nextBefore !== null && (
            <Button
              size="xs"
              disabled={loading}
              onClick={() => void ask(result.nextBefore ?? undefined)}
            >
              加载更早的消息
            </Button>
          )}
          {result.truncated && <p className="text-xs text-foreground-muted">较长消息已截断。</p>}
          {result.messages.length ? (
            <ol className="space-y-2">
              {result.messages.map((message) => (
                <li key={message.id} className="rounded-md bg-background-secondary/50 p-2 text-sm">
                  <strong>{roleLabel[message.role]}</strong>
                  <p className="break-words whitespace-pre-wrap">{message.text}</p>
                </li>
              ))}
            </ol>
          ) : (
            <p className="text-sm text-foreground-muted">没有可展示的消息。</p>
          )}
        </>
      )}
      {error && (
        <p role="alert" className="text-sm break-words">
          {error}
        </p>
      )}
    </section>
  );
}
