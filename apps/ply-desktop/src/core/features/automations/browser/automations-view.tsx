import { type ReactNode } from 'react';
import { automationsViewDef } from '@core/features/automations/contributions/views';
import { Titlebar } from '@core/features/workbench/contributions/browser/Titlebar';
import {
  useCurrentViewParams,
  useNavigate,
} from '@core/primitives/navigation/browser/navigation-hooks';
import { defineViewRuntime } from '@core/primitives/views/react';
import { AutomationsBreadcrumb } from './components/AutomationsBreadcrumb';
import { AutomationsView } from './components/AutomationsView';

export function AutomationsViewWrapper({
  children,
  automationId: _automationId,
}: {
  children: ReactNode;
  automationId?: string;
}) {
  return <>{children}</>;
}

export function AutomationsTitlebar() {
  return <Titlebar leftSlot={<AutomationsBreadcrumb />} />;
}

export function AutomationsMainPanel() {
  const { navigate } = useNavigate();
  const { params, setParams } = useCurrentViewParams(automationsViewDef);
  return (
    <AutomationsView
      automationId={params.automationId}
      onAutomationChange={(automationId, mode) => {
        if (mode === 'select') {
          navigate(automationsViewDef({ automationId }));
        } else {
          setParams({ automationId });
        }
      }}
    />
  );
}

export const automationsViewRuntime = defineViewRuntime(automationsViewDef, {
  slots: {
    wrap: AutomationsViewWrapper,
    titlebar: AutomationsTitlebar,
    main: AutomationsMainPanel,
  },
});
