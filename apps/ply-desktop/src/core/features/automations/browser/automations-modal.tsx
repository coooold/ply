import { useState } from 'react';
import { useModalController } from '@core/manifests/browser/modal-api';
import { defineModal } from '@core/primitives/modals/react';
import { AutomationsView } from './components/AutomationsView';

function AutomationsModal() {
  const { dismiss } = useModalController('automationsModal');
  const [automationId, setAutomationId] = useState<string>();

  return (
    <AutomationsView
      automationId={automationId}
      onAutomationChange={setAutomationId}
      onCloseModal={dismiss}
    />
  );
}

export const automationsModal = defineModal()({
  id: 'automationsModal',
  component: AutomationsModal,
  size: 'workbench',
});
