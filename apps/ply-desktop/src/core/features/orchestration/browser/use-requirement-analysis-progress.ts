import { useEffect, useState } from 'react';
import { getOrchestrationClient } from '../api/client';
import type { RequirementAnalysisProgress } from '../api/requirement-analysis-progress';

const activities = {
  preparing: '正在准备只读分析会话',
  analyzing: '正在分析需求和澄清说明',
  writing: '正在更新需求文档',
  repairing: '正在校正需求文档结构',
  reviewing: 'Agent 验收中…',
  validating: '正在校验文档和验收条件',
} satisfies Record<RequirementAnalysisProgress['phase'], string>;

export function useRequirementAnalysisProgress(
  requirementId: string,
  attemptId?: string,
  jobId?: string,
  initial?: RequirementAnalysisProgress,
  documentLabel = '需求文档'
) {
  const [received, setReceived] = useState<{
    requirementId: string;
    frame: RequirementAnalysisProgress;
  }>();
  useEffect(() => {
    setReceived(undefined);
    if (!attemptId || !jobId) return;
    const controller = new AbortController();
    let unsubscribe: (() => void) | undefined;
    const accept = (frame?: RequirementAnalysisProgress) => {
      if (controller.signal.aborted || frame?.attemptId !== attemptId || frame.jobId !== jobId)
        return;
      setReceived((old) =>
        old?.requirementId === requirementId &&
        old.frame.attemptId === attemptId &&
        old.frame.jobId === jobId &&
        old.frame.sequence >= frame.sequence
          ? old
          : { requirementId, frame }
      );
    };
    void (async () => {
      const client = await getOrchestrationClient();
      if (controller.signal.aborted) return;
      let reading = false;
      let missedWhileReading = false;
      const resync = async () => {
        if (controller.signal.aborted) return;
        if (reading) {
          missedWhileReading = true;
          return;
        }
        reading = true;
        try {
          do {
            missedWhileReading = false;
            accept((await client.workbenchGet({ id: requirementId })).requirementAnalysisProgress);
          } while (missedWhileReading && !controller.signal.aborted);
        } catch {
          // Progress is advisory. Job errors and the final draft come from the workflow detail.
        } finally {
          reading = false;
        }
      };
      unsubscribe = await client.requirementAnalysisProgress.subscribe(requirementId, {
        onEvent: accept,
        onGap: () => void resync(),
        signal: controller.signal,
      });
      if (controller.signal.aborted) unsubscribe();
      else await resync(); // Close the snapshot/subscribe window when reopening an in-flight job.
    })().catch(() => {
      // The validated document still arrives through the normal workflow change notification.
    });
    return () => {
      controller.abort();
      unsubscribe?.();
    };
  }, [requirementId, attemptId, jobId]);
  const matches = (frame?: RequirementAnalysisProgress) =>
    frame && attemptId && jobId && frame.attemptId === attemptId && frame.jobId === jobId;
  const snapshot = matches(initial) ? initial : undefined;
  const frame = received?.requirementId === requirementId ? received.frame : undefined;
  const latest =
    matches(frame) && frame && (!snapshot || frame.sequence > snapshot.sequence) ? frame : snapshot;
  if (!latest) return;
  const activity =
    documentLabel === '需求文档'
      ? activities[latest.phase]
      : {
          ...activities,
          analyzing: '正在分析已签收需求和澄清说明',
          writing: `正在更新${documentLabel}`,
          repairing: `正在校正${documentLabel}结构`,
        }[latest.phase];
  return { ...latest, activity };
}
