import { deleteRequirementModal } from '../browser/delete-requirement-modal';
import { requirementsViewRuntime } from './browser/requirements-view';
import { requirementIntakeModal } from './requirement-modal';

export const orchestrationBrowserContributions = {
  views: [requirementsViewRuntime],
  modalDefs: [requirementIntakeModal, deleteRequirementModal],
} as const;
