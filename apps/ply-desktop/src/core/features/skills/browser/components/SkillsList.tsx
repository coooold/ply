import { CardGridSection } from '@ply/ui/react/components';
import { Button } from '@ply/ui/react/primitives';
import { BookOpen, Loader2 } from 'lucide-react';
import React, { useCallback } from 'react';
import type { SkillHubSkill } from '@core/features/skills/api/skill-hub';
import { SkillCard } from '@core/features/skills/browser/components/SkillCard';
import type { UseSkillsResult } from '@core/features/skills/browser/components/useSkills';
import { useOpenModal } from '@core/manifests/browser/modal-api';

type SkillsListProps = {
  skills: UseSkillsResult;
  hubSkills: readonly SkillHubSkill[];
};

export const SkillsList: React.FC<SkillsListProps> = ({ skills, hubSkills }) => {
  const openConfirm = useOpenModal('confirmActionModal');
  const openSkillDetail = useOpenModal('skillDetailModal');
  const searchQuery = skills.searchQuery.trim().toLowerCase();
  const filteredHubSkills = hubSkills.filter(({ id, displayName, description }) =>
    [id, displayName, description].some((text) => text.toLowerCase().includes(searchQuery))
  );

  const handleUninstallRequest = useCallback(
    async (skillId: string): Promise<boolean> => {
      const displayName =
        skills.catalog?.skills.find((skill) => skill.id === skillId)?.displayName ?? skillId;
      const outcome = await openConfirm({
        title: '卸载技能？',
        description: `将从所有智能体中卸载「${displayName}」。此操作无法撤销。`,
        confirmLabel: 'Uninstall',
      });
      if (!outcome.success) return false;
      return skills.uninstall(skillId);
    },
    [openConfirm, skills]
  );

  const handleOpenDetail = useCallback(
    (skill: UseSkillsResult['filteredSkills'][number]) => {
      void openSkillDetail({
        skill,
        onInstall: skills.install,
        onUninstall: handleUninstallRequest,
      });
    },
    [handleUninstallRequest, openSkillDetail, skills.install]
  );

  return (
    <div className="flex flex-col gap-8 pt-3 pb-8 text-foreground">
      {filteredHubSkills.length > 0 && (
        <CardGridSection title="SkillHub 技能">
          {filteredHubSkills.map((hubSkill) => (
            <Button
              key={hubSkill.id}
              variant="ghost"
              size="lg"
              className="min-w-0"
              onClick={() => void openSkillDetail({ hubSkill })}
            >
              <BookOpen aria-hidden />
              <span className="flex min-w-0 flex-1 flex-col text-left">
                <span className="truncate text-foreground">{hubSkill.displayName}</span>
                <span className="truncate text-xs text-foreground-muted">
                  {hubSkill.description}
                </span>
              </span>
            </Button>
          ))}
        </CardGridSection>
      )}
      {skills.isLoading ? (
        <div className="flex min-h-64 items-center justify-center text-foreground">
          <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
        </div>
      ) : (
        <>
          {skills.installedSkills.length > 0 && (
            <CardGridSection title="已安装">
              {skills.installedSkills.map((skill) => (
                <SkillCard
                  key={skill.id}
                  skill={skill}
                  isInstalled={true}
                  onInstall={skills.install}
                  onUninstall={handleUninstallRequest}
                  onClick={() => handleOpenDetail(skill)}
                />
              ))}
            </CardGridSection>
          )}
          {skills.recommendedSkills.length > 0 && (
            <CardGridSection title="推荐">
              {skills.recommendedSkills.map((skill) => (
                <SkillCard
                  key={skill.id}
                  skill={skill}
                  isInstalled={false}
                  onInstall={skills.install}
                  onUninstall={handleUninstallRequest}
                  onClick={() => handleOpenDetail(skill)}
                />
              ))}
            </CardGridSection>
          )}
          {(skills.isSearchingSkillSh || skills.skillShSearchSkills.length > 0) && (
            <CardGridSection
              title={skills.isSearchingSkillSh ? '正在搜索 Skills.sh…' : 'Skills.sh'}
            >
              {skills.skillShSearchSkills.map((skill) => (
                <SkillCard
                  key={skill.id}
                  skill={skill}
                  isInstalled={false}
                  onInstall={skills.install}
                  onUninstall={handleUninstallRequest}
                  onClick={() => handleOpenDetail(skill)}
                />
              ))}
            </CardGridSection>
          )}
        </>
      )}
    </div>
  );
};
