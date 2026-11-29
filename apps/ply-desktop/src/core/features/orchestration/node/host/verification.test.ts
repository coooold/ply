import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { resolveRepositoryBaseline, resolveRepositoryIdentity } from './git';
import { runFixedVerification, type VerificationInput } from './verification';

const roots: string[] = [];
async function root() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'ply-host-tests-')));
  roots.push(root);
  return root;
}
afterEach(async () => {
  await Promise.all(roots.splice(0).map((path) => rm(path, { force: true, recursive: true })));
});

function git(cwd: string, ...args: string[]) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
}
async function repository(path: string, verification?: string) {
  await mkdir(path, { recursive: true });
  git(path, 'init', '-b', 'main');
  git(path, 'config', 'user.name', 'Ply Tests');
  git(path, 'config', 'user.email', 'ply-tests@example.test');
  await writeFile(join(path, 'feature.txt'), 'old');
  if (verification) {
    await mkdir(join(path, '.ply'));
    await writeFile(join(path, '.ply', 'verification.json'), verification);
  }
  git(path, 'add', '.');
  git(path, 'commit', '-m', 'baseline');
  return git(path, 'rev-parse', 'HEAD');
}

async function commit(path: string, content: string) {
  await writeFile(join(path, 'feature.txt'), content);
  git(path, 'add', '.');
  git(path, 'commit', '-m', 'delivery');
  return git(path, 'rev-parse', 'HEAD');
}

describe('本地宿主 Git 验证', () => {
  it('只接受 Git 根并锁定完整基线，链接工作树与主树共用仓库身份', async () => {
    const scratch = await root();
    const path = join(scratch, 'api');
    const fixed = await repository(path);
    const tree = join(scratch, 'other');
    git(path, 'worktree', 'add', '--detach', tree, fixed);
    await mkdir(join(path, 'nested'));
    await expect(
      resolveRepositoryBaseline(join(path, 'nested'), { type: 'local', branch: 'main' })
    ).rejects.toThrow();
    await expect(
      resolveRepositoryBaseline(scratch, { type: 'local', branch: 'main' })
    ).rejects.toThrow();
    await expect(resolveRepositoryIdentity(tree)).resolves.toBe(
      await resolveRepositoryIdentity(path)
    );
    await expect(resolveRepositoryBaseline(path, { type: 'local', branch: 'main' })).resolves.toBe(
      fixed
    );
  });

  it.skipIf(process.platform !== 'darwin')(
    '锁定两仓组合，使用原基线命令并拒绝访问其他工作树',
    async () => {
      const scratch = await root();
      const api = join(scratch, 'api');
      const web = join(scratch, 'web');
      const unrelated = join(scratch, 'private.txt');
      await writeFile(unrelated, 'private-data');
      // Builtins suffice; no implicit child processes or local machine tools allowed.
      const check = [
        'set -eu',
        'case "$PLY_VERIFICATION_WORKTREES" in *repo-1*) ;; *) exit 2 ;; esac',
        'if ( IFS= read -r forbidden < "$1" ) 2>/dev/null; then exit 3; fi',
        'if ( echo forbidden > "$1" ) 2>/dev/null; then exit 4; fi',
        'IFS= read -r api < feature.txt || [ -n "$api" ]',
        'IFS= read -r web < ../repo-1/feature.txt || [ -n "$web" ]',
        '[ "$api/$web" = "api-v2/web-v1" ]',
      ].join('\n');
      const apiBase = await repository(
        api,
        JSON.stringify({
          combination: { executable: '/bin/bash', args: ['-c', check, '_', unrelated] },
        })
      );
      const webBase = await repository(web);
      const broken = await commit(api, 'api-v1');
      await writeFile(
        join(api, '.ply', 'verification.json'),
        JSON.stringify({
          combination: { executable: '/usr/bin/false' },
        })
      );
      const fixed = await commit(api, 'api-v2');
      const webCommit = await commit(web, 'web-v1');
      // Actual workspace content differs from both snapshots.
      await writeFile(join(web, 'feature.txt'), 'uncommitted');
      const repositories = [
        { repositoryId: 'api', path: api, baselineCommit: apiBase },
        { repositoryId: 'web', path: web, baselineCommit: webBase },
      ];
      function input(commitId: string): VerificationInput {
        return {
          candidates: [
            { repositoryId: 'api', commit: commitId },
            { repositoryId: 'web', commit: webCommit },
          ],
          scope: 'bundle',
          scenarios: [
            {
              id: 'combination',
              title: '取消订单',
              scope: 'bundle',
              method: 'automatic',
              repositoryIds: ['api', 'web'],
              steps: ['运行组合测试'],
              expected: '固定版本提供兼容的取消流程',
              taskIds: [],
            },
          ],
        };
      }
      const signal = new AbortController().signal;
      await expect(
        runFixedVerification(input(broken), repositories, signal)
      ).resolves.toMatchObject({
        kind: 'verified',
        results: [{ scenarioId: 'combination', status: 'fail' }],
      });
      await expect(runFixedVerification(input(fixed), repositories, signal)).resolves.toMatchObject(
        {
          kind: 'verified',
          results: [{ scenarioId: 'combination', status: 'pass' }],
        }
      );
      await expect(readFile(unrelated, 'utf8')).resolves.toBe('private-data');
      await expect(readFile(join(web, 'feature.txt'), 'utf8')).resolves.toBe('uncommitted');
    },
    20_000
  );
});
