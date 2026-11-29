import { formatHostRef, LOCAL_HOST_REF } from '@ply/core/primitives/host/api';
import { sessionSummarySchema, type SessionSummary } from '@ply/core/runtimes/acp/api/client';
import { ReplicaState } from '@ply/wire/live';
import { useEffect, useMemo, useState } from 'react';
import { z } from 'zod';
import { getConversationsClient } from '@core/features/conversations/api/browser/client';

type RequestIds = { projectId: string; ids: ReadonlySet<string> };
type RequestKind = 'question' | 'permission' | 'none';
type SessionRequests = { projectId: string; kinds: ReadonlyMap<string, RequestKind> };

export type InputRequests = {
  awaitingInput?: ReadonlySet<string>;
  pendingQuestions?: ReadonlySet<string>;
};

export function useInputRequests(projectId: string, hasBoundConversation: boolean): InputRequests {
  const legacyRequests = useAwaitingInput(projectId);
  const liveRequests = useLiveSessionRequests(projectId, hasBoundConversation);
  return useMemo(() => {
    const awaitingInput = new Set(legacyRequests);
    const pendingQuestions = new Set<string>();
    for (const [id, kind] of liveRequests ?? []) {
      // The persisted status bridge may be one update behind ACP. Once a session is
      // observed, use only its live state rather than briefly showing a false permission hint.
      if (kind === 'permission') awaitingInput.add(id);
      else awaitingInput.delete(id);
      if (kind === 'question') pendingQuestions.add(id);
    }
    return { awaitingInput, pendingQuestions };
  }, [legacyRequests, liveRequests]);
}

const summaryListSchema = z.record(z.string(), sessionSummarySchema).optional();

// The host summary lists every session without loading any transcript or opening a chat tab.
// Plan nodes look up only their own bound conversation IDs.
function useLiveSessionRequests(projectId: string, enabled: boolean) {
  const [state, setState] = useState<SessionRequests>();
  useEffect(() => {
    if (!enabled) return;
    let disposed = false;
    let replica: ReplicaState<Record<string, SessionSummary> | undefined> | undefined;
    void (async () => {
      const client = await getConversationsClient();
      if (disposed) return;
      replica = new ReplicaState(
        client.acp.sessions.state({ host: formatHostRef(LOCAL_HOST_REF), projectId }, 'list'),
        {
          schema: summaryListSchema,
          onChange(summaries) {
            if (disposed) return;
            setState((previous) => {
              const current = previous?.projectId === projectId ? previous.kinds : undefined;
              const kinds = new Map<string, RequestKind>();
              // A removed ACP session has no open request, even while its persisted status settles.
              for (const id of current?.keys() ?? []) kinds.set(id, 'none');
              for (const [id, summary] of Object.entries(summaries ?? {})) {
                kinds.set(id, requestKind(summary));
              }
              return current?.size === kinds.size &&
                Array.from(kinds).every(([id, kind]) => current.get(id) === kind)
                ? previous
                : { projectId, kinds };
            });
          },
        }
      );
      await replica.ready;
    })().catch(() => {});
    return () => {
      disposed = true;
      void replica?.dispose().catch(() => {});
    };
  }, [enabled, projectId]);
  return enabled && state?.projectId === projectId ? state.kinds : undefined;
}

function requestKind(summary: SessionSummary): RequestKind {
  if (summary.lifecycle === 'closed' || summary.suspended) return 'none';
  if ((summary.pendingInputRequestCount ?? 0) > 0) return 'question';
  return summary.pendingPermissionCount > 0 ? 'permission' : 'none';
}

// Seen means the notification was read, not that the agent received an answer.
function useAwaitingInput(projectId: string) {
  const [state, setState] = useState<RequestIds>();
  useEffect(() => {
    let disposed = false,
      stop: (() => void) | undefined,
      revision = 0;
    void (async () => {
      const client = await getConversationsClient();
      if (disposed) return;
      const changes = new Map<string, boolean>();
      let loading = true;
      const update = (id: string, needs: boolean) => {
        if (loading) changes.set(id, needs);
        setState((prev) => {
          const ids = new Set(prev?.projectId === projectId ? prev.ids : []);
          if (needs) ids.add(id);
          else ids.delete(id);
          return { projectId, ids };
        });
      };
      async function reload() {
        const request = ++revision;
        loading = true;
        changes.clear();
        const rows = await client.getConversationsForProject({ projectId });
        if (disposed || request !== revision) return;
        const ids = new Set(
          rows.filter((r) => r.agentStatus === 'awaiting-input').map((r) => r.id)
        );
        for (const [id, needs] of changes) {
          if (needs) ids.add(id);
          else ids.delete(id);
        }
        loading = false;
        changes.clear();
        setState({ projectId, ids });
      }
      stop = await client.events.subscribe(undefined, {
        onEvent(e) {
          if (disposed || e.type === 'created' || e.projectId !== projectId) return;
          if (e.type === 'agent-status-changed')
            update(e.conversationId, e.status === 'awaiting-input');
          else if (e.type === 'deleted') update(e.conversationId, false);
        },
        onGap() {
          if (!disposed) void reload().catch(() => {});
        },
      });
      if (disposed) {
        stop();
        return;
      }
      await reload();
    })().catch(() => {});
    return () => {
      disposed = true;
      stop?.();
    };
  }, [projectId]);
  return state?.projectId === projectId ? state.ids : undefined;
}
