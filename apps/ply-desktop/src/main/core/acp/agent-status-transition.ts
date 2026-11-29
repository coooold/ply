import type { SessionSummary } from '@ply/core/runtimes/acp/api';
import type { AgentStatusSignal } from '@core/primitives/agents/api';

export type AcpAgentStatusAction =
  | { kind: 'event'; event: AgentStatusSignal }
  | { kind: 'reset'; conversationId: string };

function isBusy(summary: SessionSummary | undefined): boolean {
  return summary?.isGenerating ?? false;
}

function eventBase(summary: SessionSummary): Omit<AgentStatusSignal, 'type' | 'payload'> {
  return {
    source: 'input',
    providerId: summary.providerId,
    conversationId: summary.conversationId,
    timestamp: Date.now(),
  };
}

function eventAction(
  summary: SessionSummary,
  type: 'start' | 'stop' | 'error'
): AcpAgentStatusAction {
  return { kind: 'event', event: { ...eventBase(summary), type, payload: {} } };
}

type AttentionKind = 'permission_prompt' | 'elicitation_dialog';

function attentionKind(summary: SessionSummary | undefined): AttentionKind | undefined {
  if (!summary) return;
  if ((summary.pendingInputRequestCount ?? 0) > 0) return 'elicitation_dialog';
  if (summary.pendingPermissionCount > 0) return 'permission_prompt';
}

function attentionAction(
  summary: SessionSummary,
  notificationType: AttentionKind
): AcpAgentStatusAction {
  return {
    kind: 'event',
    event: {
      ...eventBase(summary),
      type: 'notification',
      payload: { notificationType },
    },
  };
}

function resetAction(conversationId: string): AcpAgentStatusAction {
  return { kind: 'reset', conversationId };
}

function settledAction(summary: SessionSummary): AcpAgentStatusAction | null {
  if (summary.lastTurnErrored) return eventAction(summary, 'error');
  if (summary.lastStopReason === 'cancelled') return resetAction(summary.conversationId);
  if (summary.lastStopReason !== null) return eventAction(summary, 'stop');
  return null;
}

export function projectAcpStatusSnapshot(summary: SessionSummary): AcpAgentStatusAction | null {
  const attention = attentionKind(summary);
  if (attention) return attentionAction(summary, attention);
  if (isBusy(summary)) return eventAction(summary, 'start');
  return settledAction(summary);
}

export function deriveAcpAgentStatusActions(
  previous: SessionSummary | undefined,
  next: SessionSummary | undefined
): AcpAgentStatusAction[] {
  if (!next) {
    if (!previous) return [];
    return [resetAction(previous.conversationId)];
  }

  if (next.lifecycle === 'closed') {
    return previous ? [resetAction(next.conversationId)] : [];
  }

  const attention = attentionKind(next);
  const previousAttention = attentionKind(previous);
  if (attention) {
    return attention !== previousAttention ? [attentionAction(next, attention)] : [];
  }
  if (!previous) return [];

  const wasBusy = isBusy(previous);
  const nowBusy = isBusy(next);
  if (nowBusy && next.lifecycle !== 'cancelling' && (!wasBusy || previousAttention)) {
    return [eventAction(next, 'start')];
  }
  if (!nowBusy && (wasBusy || previousAttention)) {
    return [settledAction(next) ?? resetAction(next.conversationId)];
  }
  return [];
}
