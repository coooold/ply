import { Button, Dialog } from '@ply/ui/react/primitives';
import { X } from 'lucide-react';
import { useCallback, useState } from 'react';
import type { SettingsPageTab } from '@core/features/settings/contributions/views';
import { useModalController } from '@core/manifests/browser/modal-api';
import { defineModal } from '@core/primitives/modals/react';
import { SettingsPage } from './components/SettingsPage';
import { SettingsTabProvider } from './settings-tab-context';

type SettingsModalProps = {
  tab?: SettingsPageTab;
  detail?: string[];
};

function SettingsModal({ tab = 'general', detail }: SettingsModalProps) {
  const { dismiss } = useModalController('settingsModal');
  const [location, setLocation] = useState({ tab, detail });

  const onTabChange = useCallback((nextTab: SettingsPageTab) => {
    setLocation({ tab: nextTab, detail: undefined });
  }, []);
  const openDetail = useCallback((detailId: string) => {
    setLocation((previous) => ({
      ...previous,
      detail: [...(previous.detail ?? []), detailId],
    }));
  }, []);
  const closeDetail = useCallback(() => {
    setLocation((previous) => ({
      ...previous,
      detail:
        previous.detail && previous.detail.length > 1 ? previous.detail.slice(0, -1) : undefined,
    }));
  }, []);
  const setDetailPath = useCallback((path: string[] | undefined) => {
    setLocation((previous) => ({
      ...previous,
      detail: path?.length ? path : undefined,
    }));
  }, []);
  const settingsTab = { ...location, onTabChange, openDetail, closeDetail, setDetailPath };

  return (
    <>
      <Dialog.Title className="sr-only">设置</Dialog.Title>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        icon
        aria-label="关闭设置"
        className="absolute top-2 right-2 z-20 bg-background [-webkit-app-region:no-drag]"
        onClick={dismiss}
      >
        <X aria-hidden="true" />
      </Button>
      <div className="[container-type:size] flex min-h-0 flex-1 bg-background">
        <SettingsTabProvider value={settingsTab}>
          <SettingsPage {...settingsTab} presentation="modal" />
        </SettingsTabProvider>
      </div>
    </>
  );
}

export const settingsModalDef = defineModal()({
  id: 'settingsModal',
  component: SettingsModal,
  size: 'workbench',
});
