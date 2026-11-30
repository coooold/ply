import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { devNull, tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseFrontmatter } from '@ply/core/primitives/skills/api';
import {
  normalizeSkillHubUrl,
  SKILL_HUB_ID_PATTERN,
  SKILL_HUB_MAX_CATALOG_BYTES,
  SKILL_HUB_MAX_FILE_BYTES,
  SKILL_HUB_MAX_SKILLS,
  SKILL_HUB_REVISION_PATTERN,
  type SkillHubSnapshot,
} from '../api/skill-hub';

const MAX_TREE_BYTES = 512 * 1024;
const MAX_COMMAND_BYTES = 16 * 1024;

export type SkillHubRelease = Pick<SkillHubSnapshot, 'revision' | 'skills'>;

export class SkillHubRepositoryError extends Error {}

export async function fetchSkillHub(
  url: string,
  previousRevision: string | undefined,
  signal: AbortSignal
): Promise<SkillHubRelease | undefined> {
  if (normalizeSkillHubUrl(url) !== url) throw new SkillHubRepositoryError('技能仓库地址无效。');

  // No checkout, submodule initialization, scripts, filters, or hooks from the repository.
  const directory = await mkdtemp(join(tmpdir(), 'ply-skill-hub-'));
  try {
    if (previousRevision) {
      const remoteHead = await git(
        directory,
        ['ls-remote', '--exit-code', '--', url, 'HEAD'],
        signal
      );
      if (remoteHead.toString('ascii').trim() === `${previousRevision}\tHEAD`) return undefined;
    }
    await git(directory, ['init', '--bare', '--template='], signal);
    await git(
      directory,
      [
        'fetch',
        '--depth=1',
        `--filter=blob:limit=${SKILL_HUB_MAX_FILE_BYTES + 1}`,
        '--no-tags',
        '--no-recurse-submodules',
        '--',
        url,
        'HEAD',
      ],
      signal
    );
    return await readSkillHubTree(directory, 'FETCH_HEAD', signal);
  } finally {
    await rm(directory, { recursive: true, force: true }).catch(() => {});
  }
}

/** Read only the regular Markdown blobs at the documented path in the pinned commit. */
export async function readSkillHubTree(
  directory: string,
  ref: 'HEAD' | 'FETCH_HEAD',
  signal: AbortSignal
): Promise<SkillHubRelease> {
  const revision = (await git(directory, ['rev-parse', '--verify', `${ref}^{commit}`], signal))
    .toString('ascii')
    .trim();
  if (!SKILL_HUB_REVISION_PATTERN.test(revision)) {
    throw new SkillHubRepositoryError('技能仓库没有可读取的默认分支。');
  }

  const entries = (
    await git(directory, ['ls-tree', '-rtzl', revision, '--', 'skills'], signal, MAX_TREE_BYTES)
  )
    .toString('utf8')
    .split('\0');
  const skills: SkillHubRelease['skills'] = [];
  let totalBytes = 0;
  for (const entry of entries) {
    const tab = entry.indexOf('\t');
    if (tab < 0) continue;
    const candidate = /^skills\/([^/]+)\/SKILL\.md$/u.exec(entry.slice(tab + 1));
    if (!candidate) continue;
    const [, id] = candidate;
    const [, mode, type, oid, length] =
      /^(\d{6}) (blob|tree|commit) ([a-f0-9]+) +([\d-]+|BAD)$/u.exec(entry.slice(0, tab)) ?? [];
    if (
      !SKILL_HUB_ID_PATTERN.test(id) ||
      id.length > 64 ||
      (mode !== '100644' && mode !== '100755') ||
      type !== 'blob' ||
      !oid ||
      !SKILL_HUB_REVISION_PATTERN.test(oid)
    ) {
      throw new SkillHubRepositoryError(
        '技能仓库中的 SKILL.md 必须是普通文件，目录名须为技能 ID。'
      );
    }
    const bytes = Number(length);
    totalBytes += bytes;
    if (
      !Number.isSafeInteger(bytes) ||
      bytes < 1 ||
      bytes > SKILL_HUB_MAX_FILE_BYTES ||
      totalBytes > SKILL_HUB_MAX_CATALOG_BYTES ||
      skills.length >= SKILL_HUB_MAX_SKILLS
    ) {
      throw new SkillHubRepositoryError('技能数量或 Markdown 文件大小超过限制。');
    }

    const blob = await git(directory, ['cat-file', 'blob', oid], signal, SKILL_HUB_MAX_FILE_BYTES);
    const markdown = decodeSkillMarkdown(blob);
    const { frontmatter, body } = parseFrontmatter(markdown);
    const metadata = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u.exec(markdown)?.[1];
    const label = metadata?.match(/^display-name:[ \t]*(.*)$/mu)?.[1]?.trim();
    const displayName = label?.replace(/^(['"])(.*)\1$/u, '$2').trim() || id;
    const description = frontmatter.description.trim();
    const content = body.trim();
    if (
      frontmatter.name !== id ||
      !description ||
      description.length > 1024 ||
      displayName.length > 120 ||
      !content
    ) {
      throw new SkillHubRepositoryError(
        '技能缺少有效的 name、description 或正文，name 须与目录名一致。'
      );
    }
    skills.push({ id, displayName, description, content });
  }

  if (!skills.length) {
    throw new SkillHubRepositoryError('未在 skills/<技能 ID>/SKILL.md 中找到技能。');
  }
  return { revision, skills };
}

function decodeSkillMarkdown(blob: Buffer): string {
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(blob);
    if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(text)) throw new Error();
    return text;
  } catch {
    throw new SkillHubRepositoryError('技能 Markdown 必须是有效的 UTF-8 文本。');
  }
}

const gitRestrictions = [
  '-c',
  'protocol.allow=never',
  '-c',
  'protocol.ssh.allow=always',
  '-c',
  'protocol.https.allow=always',
  '-c',
  `core.hooksPath=${devNull}`,
  '-c',
  'fetch.recurseSubmodules=false',
  '-c',
  'maintenance.auto=false',
  '-c',
  'gc.auto=0',
  '-c',
  'http.followRedirects=false',
  '-c',
  'http.lowSpeedLimit=1',
  '-c',
  'http.lowSpeedTime=8',
  '-c',
  'transfer.fsckObjects=true',
];

function git(cwd: string, args: string[], signal: AbortSignal, maxBytes = MAX_COMMAND_BYTES) {
  signal.throwIfAborted();
  const env = {
    ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/iu.test(key))),
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: devNull,
    GIT_TERMINAL_PROMPT: '0',
    // When the server supports the size filter, ls-tree must not fetch a missing
    // oversized blob just to report its size. We do not use a worktree.
    GIT_NO_LAZY_FETCH: '1',
    LC_ALL: 'C',
    SSH_ASKPASS_REQUIRE: 'never',
    // Static options: credentials and host verification remain owned by local SSH.
    GIT_SSH_COMMAND:
      'ssh -oBatchMode=yes -oStrictHostKeyChecking=yes -oConnectTimeout=8 ' +
      '-oForwardAgent=no -oPermitLocalCommand=no -oClearAllForwardings=yes',
  };
  return new Promise<Buffer>((resolve, reject) => {
    const grouped = process.platform !== 'win32';
    const child = spawn('git', [...gitRestrictions, ...args], {
      cwd,
      env,
      detached: grouped,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const chunks: Buffer[] = [];
    let bytes = 0;
    let failure: unknown;
    const stop = (error: unknown) => {
      failure ??= error;
      try {
        if (grouped && child.pid) process.kill(-child.pid, 'SIGKILL');
        else child.kill('SIGKILL');
      } catch {
        // A just-finished process does not need to be killed.
      }
    };
    const abort = () => stop(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    child.stdout.on('data', (chunk: Buffer) => {
      if (failure) return;
      bytes += chunk.length;
      if (bytes > maxBytes) {
        stop(new SkillHubRepositoryError('技能仓库返回的数据超过限制。'));
      } else {
        chunks.push(chunk);
      }
    });
    child.on('error', (error) => {
      failure ??= error;
    });
    child.on('close', (status) => {
      signal.removeEventListener('abort', abort);
      if (failure) reject(failure);
      else if (status === 0) resolve(Buffer.concat(chunks, bytes));
      else reject(new Error('Could not read skill repository'));
    });
    if (signal.aborted) abort();
  });
}
