import { createEventStreamHost } from '@ply/wire/live';
import { allRequirementsEventKey, orchestrationContract } from '../contract';

// Per-project readers and the application-wide project filter share invalidations.
export const requirementEvents = createEventStreamHost(orchestrationContract.events);

// Stream only to observers of this requirement. Do not invalidate every project on each chunk.
export const requirementAnalysisProgressEvents = createEventStreamHost(
  orchestrationContract.requirementAnalysisProgress
);

export function notifyRequirementsChanged(projectId: string): void {
  requirementEvents.emit(projectId, { projectId });
  requirementEvents.emit(allRequirementsEventKey, { projectId });
}
