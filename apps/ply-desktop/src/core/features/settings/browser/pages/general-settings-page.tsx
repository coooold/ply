import { PageLayout, SettingsSection } from '@ply/ui/react/patterns';
import { GlobalWorkflowTemplateSettings } from '@core/features/orchestration/contributions/browser/global-workflow-template-settings';
import NotificationSettingsCard from '../components/NotificationSettingsCard';
import {
  AutoGenerateTaskNamesRow,
  CreateBranchAndWorktreeRow,
  DeleteBranchByDefaultRow,
  EnableTmuxRow,
  PreserveTaskNameCapitalizationRow,
} from '../components/TaskSettingsRows';
import { UpdateCard } from '../components/UpdateCard';

export function GeneralSettingsPage() {
  return (
    <div className="space-y-8 pb-10">
      <PageLayout.Header sticky draggable title="常规" description="管理应用更新和任务偏好。" />
      <SettingsSection title="应用">
        <UpdateCard />
      </SettingsSection>
      <SettingsSection title="通知" bare>
        <NotificationSettingsCard />
      </SettingsSection>
      <SettingsSection title="偏好设置">
        <AutoGenerateTaskNamesRow />
        <CreateBranchAndWorktreeRow />
        <DeleteBranchByDefaultRow />
        <PreserveTaskNameCapitalizationRow />
        <EnableTmuxRow />
      </SettingsSection>
      <SettingsSection title="工作流模板" bare>
        <GlobalWorkflowTemplateSettings />
      </SettingsSection>
    </div>
  );
}
