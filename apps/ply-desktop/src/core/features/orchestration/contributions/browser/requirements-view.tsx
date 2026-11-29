import { useCurrentViewParams } from '@core/primitives/navigation/browser/navigation-hooks';
import { defineViewRuntime } from '@core/primitives/views/react';
import {
  WorkbenchRequirementTitlebar,
  WorkbenchRequirementTitlebarProvider,
} from '../../browser/workbench-requirement-titlebar';
import { WorkbenchWorkflow } from '../../browser/workbench-workflow';
import { requirementsViewDef } from '../views';
import { LegacyRequirement } from './legacy-requirement';

export function RequirementsView() {
  const {
    params: { requirementId },
  } = useCurrentViewParams(requirementsViewDef);
  return (
    <section
      aria-label="需求"
      className="mx-auto flex h-full min-h-0 w-full max-w-screen-xl flex-col px-4 pt-2"
    >
      <WorkbenchWorkflow
        key={requirementId}
        requirementId={requirementId}
        renderLegacy={(projectId, legacyRequirementId) => (
          <LegacyRequirement projectId={projectId} requirementId={legacyRequirementId} />
        )}
      />
    </section>
  );
}

export const requirementsViewRuntime = defineViewRuntime(requirementsViewDef, {
  slots: {
    wrap: WorkbenchRequirementTitlebarProvider,
    titlebar: WorkbenchRequirementTitlebar,
    main: RequirementsView,
  },
});
