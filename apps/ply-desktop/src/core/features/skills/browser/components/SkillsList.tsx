import { BookOpen, ChevronRight } from 'lucide-react';
import type { SkillHubSkill } from '@core/features/skills/api/skill-hub';
import { useOpenModal } from '@core/manifests/browser/modal-api';

export function SkillsList({
  skills,
  searchQuery,
}: {
  skills: readonly SkillHubSkill[];
  searchQuery: string;
}) {
  const openSkillDetail = useOpenModal('skillDetailModal');
  const query = searchQuery.trim().toLowerCase();
  const filtered = skills.filter(({ id, displayName, description }) =>
    [id, displayName, description].some((text) => text.toLowerCase().includes(query))
  );

  if (filtered.length === 0) {
    return <p className="text-sm text-foreground-muted">未找到匹配的技能。</p>;
  }

  return (
    <ul aria-label="SkillHub 技能" className="flex min-w-0 flex-col gap-1">
      {filtered.map((hubSkill) => (
        <li key={hubSkill.id} className="min-w-0">
          <button
            type="button"
            className="flex w-full items-center gap-2 rounded-(--em-radius-md) px-2 py-2 text-left text-sm hover:bg-background-secondary focus-visible:outline-2 focus-visible:outline-border-primary"
            onClick={() => void openSkillDetail({ hubSkill })}
          >
            <BookOpen aria-hidden="true" className="size-4 shrink-0 text-foreground-muted" />
            <span className="flex min-w-0 flex-1 flex-col gap-0.5 wrap-anywhere">
              <span className="font-medium text-foreground">{hubSkill.displayName}</span>
              <span className="text-sm font-normal text-foreground-muted">
                {hubSkill.description}
              </span>
            </span>
            <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-foreground-muted" />
          </button>
        </li>
      ))}
    </ul>
  );
}
