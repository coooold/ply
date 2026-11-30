import { DEFAULT_SKILL_HUB_URL } from '@ply/builtin-skills';
import { z } from 'zod';

export const SKILL_HUB_MAX_URL_LENGTH = 2048;
export const SKILL_HUB_MAX_FILE_BYTES = 32 * 1024;
export const SKILL_HUB_MAX_SKILLS = 64;
export const SKILL_HUB_MAX_CATALOG_BYTES = 128 * 1024;
export const SKILL_HUB_ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;
export const SKILL_HUB_REVISION_PATTERN = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u;

const skillHubSkillSchema = z.strictObject({
  id: z.string().max(64).regex(SKILL_HUB_ID_PATTERN),
  displayName: z.string().min(1).max(120),
  description: z.string().min(1).max(1024),
  content: z.string().min(1).max(SKILL_HUB_MAX_FILE_BYTES),
});

const revision = z.string().regex(SKILL_HUB_REVISION_PATTERN);
const skillList = z.array(skillHubSkillSchema).max(SKILL_HUB_MAX_SKILLS);
const url = z.string().min(1).max(SKILL_HUB_MAX_URL_LENGTH);

export const skillHubStateSchema = z.strictObject({
  url,
  status: z.enum(['idle', 'checking', 'ready', 'error']),
  revision: revision.optional(),
  skills: skillList,
  error: z.string().optional(),
});

export const skillHubSnapshotSchema = z.strictObject({
  url,
  revision,
  skills: skillList.min(1),
});

export const skillHubErrorSchema = z.strictObject({ message: z.string() });

export type SkillHubSkill = z.infer<typeof skillHubSkillSchema>;
export type SkillHubState = z.infer<typeof skillHubStateSchema>;
export type SkillHubSnapshot = z.infer<typeof skillHubSnapshotSchema>;
export type SkillHubError = z.infer<typeof skillHubErrorSchema>;

const sshUser = /^[a-z0-9][a-z0-9._-]{0,63}$/iu;
const host = /^(?:[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?|\[[a-f0-9:]+\])$/iu;

function isRepositoryPath(path: string): boolean {
  return path
    .split('/')
    .every((part) => /^[a-z0-9_.~][a-z0-9_.~-]*$/iu.test(part) && part !== '.' && part !== '..');
}

/** Limit Git to SSH or HTTPS repositories without embedded credentials or Git options. */
export function normalizeSkillHubUrl(input: string): string | undefined {
  const value = input.trim();
  if (!value) return DEFAULT_SKILL_HUB_URL;
  if (value.length > SKILL_HUB_MAX_URL_LENGTH || /[^\x21-\x7e]/u.test(value)) return;
  if (value.startsWith('ssh://') || value.startsWith('https://')) {
    const protocolEnd = value.indexOf('://') + 3;
    const slash = value.indexOf('/', protocolEnd);
    if (slash < 0 || !isRepositoryPath(value.slice(slash + 1))) return;
    try {
      const parsed = new URL(value);
      const authority = value.slice(protocolEnd, slash);
      const at = authority.indexOf('@');
      if (at >= 0 && (parsed.protocol !== 'ssh:' || !sshUser.test(authority.slice(0, at)))) return;
      const server = /^(\[[a-f0-9:]+\]|[^:]+)(?::([0-9]{1,5}))?$/iu.exec(authority.slice(at + 1));
      if (!server || !host.test(server[1]) || parsed.password) return;
      if (server[2] && (Number(server[2]) < 1 || Number(server[2]) > 65535)) return;
      return value;
    } catch {
      return;
    }
  }

  if (/^(?:ext|file|git|http|https|ssh):/iu.test(value)) return;
  const scp = /^(?:([^@]+)@)?(\[[a-f0-9:]+\]|[^:]+):([^:]+)$/iu.exec(value);
  if (
    scp &&
    (!scp[1] || sshUser.test(scp[1])) &&
    host.test(scp[2]) &&
    isRepositoryPath(scp[3].replace(/^\//u, ''))
  ) {
    return value;
  }
}
