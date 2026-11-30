import { PageLayout, SettingsSection } from '@ply/ui/react/patterns';
import { SearchInput } from '@ply/ui/react/primitives';
import { useState } from 'react';
import { SkillHubSettings } from '@core/features/skills/browser/components/SkillHubSettings';
import { SkillsList } from '@core/features/skills/browser/components/SkillsList';
import { useSkillHubLiveModel } from '@core/features/skills/browser/live-model-hooks';

export function SkillsPanel() {
  const [searchQuery, setSearchQuery] = useState('');
  const skillHub = useSkillHubLiveModel();
  const skills = skillHub.value?.skills ?? [];

  return (
    <div className="space-y-8 pb-10">
      <PageLayout.Header sticky title="技能" description="管理 SkillHub 技能库，查看同步的技能。" />
      <SettingsSection title="Git 仓库" bare>
        <div className="rounded-(--em-radius-lg) bg-(--em-surface-base) p-4">
          <SkillHubSettings model={skillHub} />
        </div>
      </SettingsSection>
      <SettingsSection title="技能库" bare>
        <div className="flex min-w-0 flex-col gap-3 rounded-(--em-radius-lg) bg-(--em-surface-base) p-4">
          <div className="rounded-(--em-radius-md) bg-background-secondary px-2 focus-within:outline-2 focus-within:outline-border-primary">
            <SearchInput
              aria-label="搜索技能"
              placeholder="搜索技能…"
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
              onClear={() => setSearchQuery('')}
              disabled={skills.length === 0}
              bare
            />
          </div>
          {skills.length > 0 ? (
            <SkillsList skills={skills} searchQuery={searchQuery} />
          ) : (
            <p className="text-sm text-foreground-muted">
              {skillHub.isLoading || skillHub.value?.status === 'checking'
                ? '正在读取技能…'
                : '仓库同步成功后，技能会显示在这里。'}
            </p>
          )}
        </div>
      </SettingsSection>
    </div>
  );
}
