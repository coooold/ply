import { PageLayout, SettingsSection } from '@ply/ui/react/patterns';
import { GlobalWorkflowTemplateSettings } from '@core/features/orchestration/contributions/browser/global-workflow-template-settings';
import { RequirementDocumentsDirectorySetting } from '../components/RequirementDocumentsDirectorySetting';

export function OrchestrationSettingsPage() {
  return (
    <div className="space-y-4 pb-10">
      <PageLayout.Header sticky draggable title="流程编排" />
      <SettingsSection title="工作流模板" bare>
        <GlobalWorkflowTemplateSettings />
      </SettingsSection>
      <SettingsSection title="需求文档" bare>
        <RequirementDocumentsDirectorySetting />
      </SettingsSection>
    </div>
  );
}
