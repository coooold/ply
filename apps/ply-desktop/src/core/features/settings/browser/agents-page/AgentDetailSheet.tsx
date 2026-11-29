import { LOCAL_HOST_REF } from '@ply/core/primitives/host/api';
import { MicroLabel, Sheet } from '@ply/ui/react/primitives';
import { observer } from 'mobx-react-lite';
import { useLayoutEffect } from 'react';
import { useAgentSettings } from '@core/features/agents/api/browser/use-agent-settings';
import { useAgents } from '@core/features/agents/api/browser/use-agents';
import { AgentHooksSection } from '@core/features/settings/browser/agents-page/AgentIntegrationSection';
import {
  AgentMcpSection,
  useManageMcpSettingsNavigation,
} from '@core/features/settings/browser/agents-page/AgentMcpSection';
import { AgentSheetHeaderSection } from '@core/features/settings/browser/agents-page/AgentSheetHeaderSection';
import { InstalledAgentContent } from '@core/features/settings/browser/agents-page/InstalledAgentContent';
import { InstallSection } from '@core/features/settings/contributions/browser/agents-page/InstallSection';
import { modalScope } from '@core/features/workbench/contributions/scopes';
import { hidden, type ViewScopeImpl } from '@core/primitives/view-scopes/api';
import { scopes } from '@core/primitives/view-scopes/browser';
import { useViewScope } from '@core/primitives/view-scopes/react';

interface AgentDetailSheetProps {
  agentId: string | null;
  onClose: () => void;
}

const AgentDetailSheetContent = observer(function AgentDetailSheetContent({
  agentId,
}: {
  agentId: string;
}) {
  const { data: agents } = useAgents(LOCAL_HOST_REF);
  const agentPayload = agents?.find((a) => a.id === agentId);

  const {
    value: storedConfig,
    isOverridden,
    isLoading,
    update,
    reset,
  } = useAgentSettings(agentId, LOCAL_HOST_REF);
  const navigateToMcpSettings = useManageMcpSettingsNavigation();

  const isInstalled = agentPayload?.status === 'available';

  return (
    <>
      <Sheet.Header>
        <MicroLabel>{isInstalled ? '智能体设置' : '安装智能体'}</MicroLabel>
      </Sheet.Header>
      <div className="overflow-y-auto px-4">
        {agentPayload && (
          <div className="space-y-6">
            <AgentSheetHeaderSection agent={agentPayload} />
            <InstallSection
              agentId={agentId}
              agentPayload={agentPayload}
              installOptions={agentPayload.installOptions}
              installDocs={agentPayload.installDocs}
              hideOverrideOptions={!isInstalled}
            />
            {isInstalled && <AgentHooksSection agent={agentPayload} host={LOCAL_HOST_REF} />}
            {isInstalled && (
              <AgentMcpSection
                agentId={agentId}
                host={LOCAL_HOST_REF}
                onManage={navigateToMcpSettings}
              />
            )}
          </div>
        )}
      </div>
      {agentPayload && isInstalled && (
        <InstalledAgentContent
          storedConfig={storedConfig}
          isOverridden={isOverridden}
          isLoading={isLoading}
          update={update}
          reset={reset}
        />
      )}
    </>
  );
});

export function AgentDetailSheet({ agentId, onClose }: AgentDetailSheetProps) {
  const open = agentId !== null;
  const implementation = {
    'modal.close': () => ({ execute: onClose }),
    'app.confirm': () => ({ availability: () => hidden, execute: () => {} }),
  } satisfies ViewScopeImpl<typeof modalScope>;
  const { attachRef, instance } = useViewScope(modalScope(), implementation);

  useLayoutEffect(() => {
    if (!open || !instance) return;
    return scopes.activateCapture(instance);
  }, [open, instance]);

  return (
    <Sheet.Root open={open} onOpenChange={(nextOpen) => !nextOpen && onClose()}>
      <Sheet.Content ref={attachRef} side="right" className="flex flex-col gap-0 p-0">
        {agentId && <AgentDetailSheetContent agentId={agentId} />}
      </Sheet.Content>
    </Sheet.Root>
  );
}
