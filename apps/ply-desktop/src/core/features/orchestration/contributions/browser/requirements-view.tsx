import { Fragment } from 'react';
import { BorderlessTitlebar } from '@core/features/workbench/contributions/browser/BorderlessTitlebar';
import { useCurrentViewParams } from '@core/primitives/navigation/browser/navigation-hooks';
import { getNavigation } from '@core/primitives/navigation/browser/navigation-selectors';
import { defineViewRuntime } from '@core/primitives/views/react';
import { WorkbenchWorkflow } from '../../browser/workbench-workflow';
import { requirementSubject, requirementsViewDef } from '../views';
import { PlanBoard } from './plan-board';

function RequirementsTitlebar() {
  return (
    <BorderlessTitlebar inFlow>
      <span className="truncate px-3 text-sm font-medium">需求</span>
    </BorderlessTitlebar>
  );
}

export function RequirementsView() {
  const {
    params: { requirementId },
  } = useCurrentViewParams(requirementsViewDef);
  return (
    <section
      aria-label="需求"
      className="mx-auto flex h-full min-h-0 w-full max-w-screen-xl flex-col px-4 py-3"
    >
      <WorkbenchWorkflow
        key={requirementId}
        requirementId={requirementId}
        renderLegacy={(projectId, legacyRequirementId) => (
          <PlanBoard
            projectId={projectId}
            requirementId={legacyRequirementId}
            onDeleted={() =>
              getNavigation().invalidateSubject(requirementSubject({ requirementId }))
            }
          />
        )}
      />
    </section>
  );
}

export const requirementsViewRuntime = defineViewRuntime(requirementsViewDef, {
  slots: {
    wrap: Fragment,
    titlebar: RequirementsTitlebar,
    main: RequirementsView,
  },
});
