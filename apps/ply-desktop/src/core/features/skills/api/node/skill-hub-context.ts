import { formatSkillHubContext, type SkillHubSkill } from '@ply/builtin-skills';

let readCurrentSkills: (() => readonly SkillHubSkill[]) | undefined;

/** All desktop Agent entry points consume the same app-scoped snapshot. */
export function registerSkillHubContext(read: () => readonly SkillHubSkill[]): () => void {
  readCurrentSkills = read;
  return () => {
    if (readCurrentSkills === read) readCurrentSkills = undefined;
  };
}

export function getSkillHubContext(providerId: string): string | undefined {
  return formatSkillHubContext(providerId, readCurrentSkills?.() ?? []);
}
