import { PageLayout } from '@ply/ui/react/patterns';
import { PluginSettingsList } from '../components/PluginSettingsList';

export function PluginsSettingsPage() {
  return (
    <div className="space-y-4 pb-10">
      <PageLayout.Header
        sticky
        draggable
        title="插件"
        description="查看已安装的插件，并按需启用或停用。"
      />
      <PluginSettingsList />
    </div>
  );
}
