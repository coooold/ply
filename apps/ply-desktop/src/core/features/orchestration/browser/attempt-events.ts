import {
  sessionStateSchema,
  type SessionState,
  type TranscriptTurn,
} from '@ply/core/runtimes/acp/api/client';
import { redactSecrets } from '@ply/shared/logger';
import { ReplicaState } from '@ply/wire/live';
import { getConversationsClient } from '@core/features/conversations/api/browser/client';
import { getOrchestrationClient } from '../api/client';

export interface OrchestrationAttempt {
  projectId: string;
  planId: string;
  nodeId: string;
  attemptId: string;
  conversationId: string;
}

/** An ACK, idle status, agent-initiated turn, or an unrelated user turn is not completion. */
export function attemptOutcome(turns: readonly TranscriptTurn[], promptId: string) {
  const turn = turns.find(
    (candidate) =>
      candidate.initiator === 'user' &&
      candidate.items.some(
        (item) => item.kind === 'message' && item.role === 'user' && item.promptId === promptId
      )
  );
  if (!turn?.outcome) return undefined;
  if (turn.outcome.kind === 'done' && turn.outcome.reason === 'end_turn') {
    const final = turn.items
      .flatMap((item) => (item.kind === 'message' && item.role === 'assistant' ? [item.text] : []))
      .at(-1);
    return { success: true, ...(final ? { output: redactSecrets(final).slice(-8000) } : {}) };
  }
  return { success: false, error: turn.outcome.reason ?? turn.outcome.kind };
}

const watches = new Map<string, { projectId: string; stop: () => void }>();

/** Called after an authoritative plan read. Release subscriptions for paused/retried attempts. */
export function pruneOrchestrationAttempts(projectId: string, running: ReadonlySet<string>) {
  for (const [id, watch] of watches) {
    if (watch.projectId === projectId && !running.has(id)) watch.stop();
  }
}

/** Retain the subscription across board navigation; reacquire and replay on renderer recovery. */
export function watchOrchestrationAttempt(
  input: OrchestrationAttempt,
  onSettled?: () => void
): void {
  const { projectId, planId: graphId, nodeId, conversationId, attemptId } = input;
  if (watches.has(attemptId)) return;
  let stopped = false,
    busy = false,
    dirty = false,
    revision = '',
    failures = 0;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let replica: ReplicaState<SessionState | undefined> | undefined;
  function stop() {
    stopped = true;
    watches.delete(attemptId);
    clearTimeout(retry);
    void replica?.dispose().catch(() => {});
  }
  watches.set(attemptId, { projectId, stop });
  // Acquisition can race conversation creation. A transport failure is not a provider failure.
  function retryLater() {
    if (stopped || retry) return;
    retry = setTimeout(
      () => {
        retry = undefined;
        void recover();
      },
      Math.min(30000, 500 * 2 ** Math.min(failures++, 6))
    );
  }
  async function recover() {
    try {
      const state = await (await getOrchestrationClient()).load({ projectId });
      if (stopped) return;
      const n = state.plans.find((g) => g.id === graphId)?.nodes.find((x) => x.id === nodeId);
      if (
        n?.status !== 'running' ||
        n.attemptId !== attemptId ||
        n.conversationId !== conversationId
      )
        return stop();
      if (!replica) await connect();
      else await inspect();
    } catch {
      retryLater();
    }
  }
  async function inspect() {
    if (stopped) return;
    dirty = true;
    if (busy) return;
    busy = true;
    try {
      const client = await getConversationsClient();
      while (dirty && !stopped) {
        dirty = false;
        let before: number | undefined;
        do {
          const page = await client.acp.loadHistory({ conversationId, before, limit: 32 });
          if (stopped) return;
          if (!page.success || page.data.kind === 'unavailable') {
            retryLater();
            break;
          }
          const outcome = attemptOutcome(page.data.turns, attemptId);
          if (outcome) {
            await (
              await getOrchestrationClient()
            ).finish({ projectId, graphId, nodeId, attemptId, conversationId, ...outcome });
            stop();
            onSettled?.();
            return;
          }
          const cursor = page.data.nextCursor;
          if (cursor === null || (before !== undefined && cursor >= before)) break;
          before = cursor;
        } while (!stopped);
      }
    } catch {
      retryLater();
    } finally {
      busy = false;
    }
  }
  async function connect() {
    try {
      const { acp } = await getConversationsClient();
      if (stopped) return;
      replica = new ReplicaState(acp.session.state({ conversationId }, 'state'), {
        schema: sessionStateSchema.optional(),
        onChange(state) {
          if (stopped || !state) return;
          const position = state.transcript;
          if (!position) return;
          const key = JSON.stringify([
            position.generation,
            position.historyRevision,
            position.lastCommittedTurnSeq,
          ]);
          if (key !== revision) {
            revision = key;
            void inspect();
          }
        },
      });
      await replica.ready;
      if (!stopped) await inspect();
    } catch {
      await replica?.dispose().catch(() => {});
      replica = undefined;
      retryLater();
    }
  }
  void connect();
}
