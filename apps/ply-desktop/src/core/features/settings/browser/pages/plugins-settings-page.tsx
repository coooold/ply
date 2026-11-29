import { PageLayout } from '@ply/ui/react/patterns';
import { PluginSettingsList } from '../components/PluginSettingsList';

export function PluginsSettingsPage() {
  return (
    <div className="space-y-4 pb-10">
      <PageLayout.Header
        sticky
        draggable
        title="插件"
        description="查看、启停插件并编辑插件声明的通用设置。"
      />
      <PluginSettingsList />
    </div>
  );
}
