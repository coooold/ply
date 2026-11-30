import { useQueryClient } from '@tanstack/react-query';
import { useCurrentViewParams } from '@core/primitives/navigation/browser/navigation-hooks';
import { getNavigation } from '@core/primitives/navigation/browser/navigation-selectors';
import { defineViewRuntime } from '@core/primitives/views/react';
import {
  WorkbenchRequirementTitlebar,
  WorkbenchRequirementTitlebarProvider,
} from '../../browser/workbench-requirement-titlebar';
import { WorkbenchWorkflow } from '../../browser/workbench-workflow';
import { requirementsViewDef, requirementSubject } from '../views';
import { LegacyRequirement } from './legacy-requirement';
import { workbenchRequirementsKey } from './use-workbench-requirements';

export function RequirementsView() {
  const {
    params: { requirementId },
  } = useCurrentViewParams(requirementsViewDef);
  const queries = useQueryClient();
  return (
    <section aria-label="需求" className="flex h-full min-h-0 w-full min-w-0 flex-col">
      <WorkbenchWorkflow
        key={requirementId}
        requirementId={requirementId}
        renderLegacy={(projectId, legacyRequirementId) => (
          <LegacyRequirement projectId={projectId} requirementId={legacyRequirementId} />
        )}
        onDeleted={(id) => {
          getNavigation().invalidateSubject(requirementSubject({ requirementId: id }));
          void queries.invalidateQueries({ queryKey: workbenchRequirementsKey });
        }}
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
