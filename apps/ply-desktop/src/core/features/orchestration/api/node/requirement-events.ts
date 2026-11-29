import { createEventStreamHost } from '@ply/wire/live';
import { allRequirementsEventKey, orchestrationContract } from '../contract';

// Per-project readers and the application-wide project filter share invalidations.
export const requirementEvents = createEventStreamHost(orchestrationContract.events);

export function notifyRequirementsChanged(projectId: string): void {
  requirementEvents.emit(projectId, { projectId });
  requirementEvents.emit(allRequirementsEventKey, { projectId });
}
