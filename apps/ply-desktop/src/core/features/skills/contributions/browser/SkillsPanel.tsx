import type { HostRef } from '@ply/core/primitives/host/api';
import { PageLayout } from '@ply/ui/react/patterns';
import { useState } from 'react';
import { SkillHubSettings } from '@core/features/skills/browser/components/SkillHubSettings';
import { SkillsList } from '@core/features/skills/browser/components/SkillsList';
import { SkillsToolbar } from '@core/features/skills/browser/components/SkillsToolbar';
import { useSkills } from '@core/features/skills/browser/components/useSkills';
import { useSkillHubLiveModel } from '@core/features/skills/browser/live-model-hooks';
import { useOpenModal } from '@core/manifests/browser/modal-api';

type SkillsPanelProps = {
  host: HostRef;
  header?: { title: string; description: string };
};

export function SkillsPanel({ host, header }: SkillsPanelProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const skills = useSkills({ host, searchQuery });
  const skillHub = useSkillHubLiveModel();
  const openCreateSkillModal = useOpenModal('createSkillModal');

  const toolbar = (
    <SkillsToolbar
      searchQuery={searchQuery}
      onSearchQueryChange={setSearchQuery}
      onRefresh={skills.refresh}
      isRefreshing={skills.isRefreshing}
      onCreateSkill={() => void openCreateSkillModal({ host })}
    />
  );

  return (
    <div className="flex flex-col text-foreground">
      {header ? (
        <PageLayout.Header
          sticky
          title={header.title}
          description={header.description}
          actions={toolbar}
        />
      ) : (
        toolbar
      )}
      <SkillHubSettings model={skillHub} />
      <SkillsList skills={skills} hubSkills={skillHub.value?.skills ?? []} />
    </div>
  );
}
