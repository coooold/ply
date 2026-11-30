import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs';
import { join } from 'node:path';
import { DEFAULT_SKILL_HUB_URL, formatSkillHubContext, type SkillHubSkill } from './index';

const MISSING = Symbol('missing');
const CONFIG_BYTES = 4 * 1024;
const SNAPSHOT_BYTES = 384 * 1024;

type Snapshot = Readonly<{ url: string; revision: string; skills: SkillHubSkill[] }>;

function readJson(file: string, limit: number): unknown {
  let fd: number | undefined;
  try {
    // Never open a symlink or wait for a pipe in an Agent's startup path.
    fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size === 0 || stat.size > limit) return;
    const data = Buffer.alloc(stat.size + 1);
    let length = 0;
    while (length < data.length) {
      const read = readSync(fd, data, length, data.length - length, null);
      if (!read) break;
      length += read;
    }
    if (length !== stat.size) return;
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(data.subarray(0, length)));
  } catch (error) {
    if (fd === undefined && error instanceof Error && 'code' in error && error.code === 'ENOENT')
      return MISSING;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function textWithin(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.length <= max && Boolean(value.trim());
}

function readUrl(directory: string): string | undefined | typeof MISSING {
  const config = readJson(join(directory, 'config.json'), CONFIG_BYTES);
  if (config === MISSING) return MISSING;
  if (isObject(config) && textWithin(config.url, 2048)) return config.url;
}

export function readSkillHubUrl(directory: string): string | undefined {
  const url = readUrl(directory);
  return url === MISSING ? undefined : url;
}

function parseSkill(value: unknown): SkillHubSkill | undefined {
  if (!isObject(value)) return;
  const { id, displayName, description, content } = value;
  if (
    !textWithin(id, 64) ||
    !/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(id) ||
    !textWithin(displayName, 120) ||
    /[\r\n]/u.test(displayName) ||
    !textWithin(description, 1024) ||
    !textWithin(content, 32 * 1024) ||
    Buffer.byteLength(content) > 32 * 1024
  )
    return;
  return { id, displayName, description, content };
}

/** Reads only the last successfully validated snapshot for the current source. */
export function readSkillHubCache(directory: string): Snapshot | undefined {
  const configured = readUrl(directory);
  const url = configured === MISSING ? DEFAULT_SKILL_HUB_URL : configured;
  if (!url) return;
  const value = readJson(join(directory, 'snapshot.json'), SNAPSHOT_BYTES);
  if (
    !isObject(value) ||
    value.url !== url ||
    typeof value.revision !== 'string' ||
    !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u.test(value.revision) ||
    !Array.isArray(value.skills) ||
    !value.skills.length ||
    value.skills.length > 64
  )
    return;
  const skills: SkillHubSkill[] = [];
  const ids = new Set<string>();
  for (const entry of value.skills) {
    const skill = parseSkill(entry);
    if (!skill || ids.has(skill.id)) return;
    ids.add(skill.id);
    skills.push(skill);
  }
  // Changing source and writing a snapshot are separate atomic operations. Do not
  // return content read while the active source was changing.
  if (readUrl(directory) !== configured || !formatSkillHubContext('codex', skills)) return;
  return { url, revision: value.revision, skills };
}
