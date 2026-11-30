import assert from 'node:assert/strict';
import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { DEFAULT_SKILL_HUB_URL } from '../dist/index.mjs';
import { readSkillHubCache, readSkillHubUrl } from '../dist/node.mjs';

const snapshot = {
  url: DEFAULT_SKILL_HUB_URL,
  revision: 'a'.repeat(40),
  skills: [{ id: 'sample', displayName: '示例', description: '单元测试', content: '示例正文。' }],
};

test('a cache is only usable for the active source, including first launch with defaults', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ply-skillhub-cache-'));
  try {
    const config = join(dir, 'config.json');
    const cache = join(dir, 'snapshot.json');
    assert.equal(readSkillHubCache(dir), undefined);
    await writeFile(cache, JSON.stringify(snapshot));
    assert.deepEqual(readSkillHubCache(dir), snapshot);
    const url = 'ssh://git@example.com/skills.git';
    await writeFile(config, JSON.stringify({ url }));
    assert.equal(readSkillHubUrl(dir), url);
    assert.equal(readSkillHubCache(dir), undefined);
    await writeFile(cache, JSON.stringify({ ...snapshot, url }));
    assert.deepEqual(readSkillHubCache(dir), { ...snapshot, url });
    await writeFile(config, '{');
    await writeFile(cache, JSON.stringify(snapshot));
    assert.equal(readSkillHubCache(dir), undefined);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('the local reader rejects symlinked or invalid snapshots', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ply-skillhub-cache-'));
  try {
    const cache = join(dir, 'snapshot.json');
    const target = join(dir, 'elsewhere.json');
    await writeFile(target, JSON.stringify(snapshot));
    await symlink(target, cache);
    assert.equal(readSkillHubCache(dir), undefined);
    await rm(cache);
    await writeFile(
      cache,
      JSON.stringify({ ...snapshot, skills: [...snapshot.skills, ...snapshot.skills] })
    );
    assert.equal(readSkillHubCache(dir), undefined);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
