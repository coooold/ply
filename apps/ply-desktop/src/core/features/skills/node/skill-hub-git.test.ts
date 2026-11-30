import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_SKILL_HUB_URL } from '@ply/builtin-skills';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { normalizeSkillHubUrl, SKILL_HUB_MAX_FILE_BYTES } from '../api/skill-hub';
import { readSkillHubTree } from './skill-hub-git';

describe('SkillHub transport address', () => {
  it.each([
    DEFAULT_SKILL_HUB_URL,
    'ssh://git@code.example.test:2222/team/skills.git',
    'https://code.example.test/team/skills.git',
  ])('accepts an explicit SSH or HTTPS Git address: %s', (url) => {
    expect(normalizeSkillHubUrl(url)).toBe(url);
  });

  it('resets blank addresses to the default Git repository', () => {
    expect(normalizeSkillHubUrl('  ')).toBe(DEFAULT_SKILL_HUB_URL);
  });

  it.each([
    '/tmp/repository',
    'file:///tmp/repository',
    'file:/tmp/repository',
    'http://code.example.test/team/skills.git',
    'git://code.example.test/team/skills.git',
    'ext::helper',
    '-c',
    '-host:team/skills.git',
    'git@host:../skills.git',
    'git@host:team/skills with spaces.git',
    'https://user:secret@code.example.test/team/skills.git',
    'ssh://git:secret@code.example.test/team/skills.git',
    'ssh://git%40name@code.example.test/team/skills.git',
    'https://code.example.test/team/skills.git?token=secret',
  ])('rejects a non-repository, unsafe transport, or credential-bearing address: %s', (url) => {
    expect(normalizeSkillHubUrl(url)).toBeUndefined();
  });
});

describe('SkillHub Git data extraction', () => {
  let repository: string;

  beforeEach(() => {
    repository = mkdtempSync(join(tmpdir(), 'ply-skill-hub-test-'));
    git('init', '--quiet', '-b', 'main', '--template=');
  });

  afterEach(() => {
    rmSync(repository, { recursive: true, force: true });
  });

  function git(...args: string[]) {
    return execFileSync(
      'git',
      [
        '-c',
        'user.name=SkillHub Test',
        '-c',
        'user.email=skill-test@example.test',
        '-c',
        'commit.gpgSign=false',
        ...args,
      ],
      { cwd: repository, encoding: 'utf8' }
    ).trim();
  }

  function path(id: string) {
    const directory = join(repository, 'skills', id);
    mkdirSync(directory, { recursive: true });
    return join(directory, 'SKILL.md');
  }

  function commit() {
    git('add', '.');
    git('commit', '-m', 'fixture');
    return git('rev-parse', 'HEAD');
  }

  it('reads pinned Markdown blobs, not uncommitted files or arbitrary other repository files', async () => {
    const file = path('test-skill');
    writeFileSync(
      file,
      '---\nname: test-skill\ndescription: A test\ndisplay-name: 测试技能\n---\n# Instructions\n'
    );
    writeFileSync(join(repository, 'ignore.txt'), 'Other repository data');
    const revision = commit();
    writeFileSync(file, 'uncommitted text');

    await expect(
      readSkillHubTree(repository, 'HEAD', AbortSignal.timeout(10_000))
    ).resolves.toEqual({
      revision,
      skills: [
        {
          id: 'test-skill',
          displayName: '测试技能',
          description: 'A test',
          content: '# Instructions',
        },
      ],
    });
  });

  it('rejects a symlink at a skill file instead of reading its target', async () => {
    const file = path('linked-skill');
    writeFileSync(join(repository, 'target'), 'arbitrary content');
    symlinkSync('../../target', file);
    commit();
    await expect(readSkillHubTree(repository, 'HEAD', AbortSignal.timeout(10_000))).rejects.toThrow(
      /普通文件/u
    );
  });

  it('rejects a blob over the extraction limit', async () => {
    writeFileSync(path('large-skill'), 'x'.repeat(SKILL_HUB_MAX_FILE_BYTES + 1));
    commit();
    await expect(readSkillHubTree(repository, 'HEAD', AbortSignal.timeout(10_000))).rejects.toThrow(
      /超过限制/u
    );
  });

  it('rejects a frontmatter name that differs from the skill directory', async () => {
    writeFileSync(
      path('actual-name'),
      '---\nname: wrong-name\ndescription: A test\n---\nContent\n'
    );
    commit();
    await expect(readSkillHubTree(repository, 'HEAD', AbortSignal.timeout(10_000))).rejects.toThrow(
      /目录名一致/u
    );
  });
});
