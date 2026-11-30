import type { HostRef } from '@ply/core/primitives/host/api';
import { CardGridSection } from '@ply/ui/react/components';
import { Loader2 } from 'lucide-react';
import React from 'react';
import { McpCard } from '@core/features/mcp/browser/components/McpCard';
import { McpDrawer, type McpDrawerMode } from '@core/features/mcp/browser/components/McpDrawer';
import type { UseMcpsResult } from '@core/features/mcp/browser/components/useMcps';
import { useOpenModal } from '@core/manifests/browser/modal-api';

type McpServersListProps = {
  mcp: UseMcpsResult;
  host: HostRef;
  search?: string;
  drawerMode: McpDrawerMode | null;
  onDrawerModeChange: (mode: McpDrawerMode | null) => void;
};

export const McpServersList: React.FC<McpServersListProps> = ({
  mcp,
  host,
  search = '',
  drawerMode,
  onDrawerModeChange,
}) => {
  const openConfirm = useOpenModal('confirmActionModal');

  const handleRemoveRequest = (serverName: string) => {
    onDrawerModeChange(null);
    void openConfirm({
      title: '移除 MCP 服务器？',
      description: `将从所有智能体中移除「${serverName}」。此操作无法撤销。`,
      confirmLabel: 'Remove',
    }).then((outcome) => {
      if (outcome.success) void mcp.removeServer(serverName);
    });
  };

  const lowerSearch = search.toLowerCase();
  const filteredInstalled = mcp.installed.filter(
    (server) => !search || server.name.toLowerCase().includes(lowerSearch)
  );

  if (mcp.isLoading) {
    return (
      <div className="flex min-h-64 items-center justify-center text-foreground">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  return (
    <div className="flex flex-col text-foreground">
      <McpDrawer
        open={drawerMode !== null}
        mode={drawerMode}
        host={host}
        providers={mcp.providers}
        onOpenChange={(open) => {
          if (!open) onDrawerModeChange(null);
        }}
        onSave={mcp.saveServer}
        onRemove={handleRemoveRequest}
      />
      <div className="flex flex-col gap-8 pt-3 pb-8">
        {filteredInstalled.length > 0 && (
          <CardGridSection title="已添加">
            {filteredInstalled.map((server) => (
              <McpCard
                key={server.name}
                server={server}
                providers={mcp.providers}
                onEdit={(nextServer) => onDrawerModeChange({ type: 'edit', server: nextServer })}
              />
            ))}
          </CardGridSection>
        )}

        {filteredInstalled.length === 0 && (
          <div className="py-12 text-center">
            <p className="text-sm text-muted-foreground">
              {search ? 'No servers match your search.' : 'No servers available.'}
            </p>
          </div>
        )}
      </div>
    </div>
  );
};
