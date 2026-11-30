import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_SKILL_HUB_URL } from '@ply/builtin-skills';
import { deferred } from '@ply/shared/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SkillHubRelease } from './skill-hub-git';
import { createSkillHubService, type SkillHubService } from './skill-hub-service';

const CUSTOM_URL = 'https://code.example.test/team/skills.git';
const first: SkillHubRelease = {
  revision: 'c'.repeat(40),
  skills: [
    {
      id: 'sample-skill',
      displayName: '示例技能',
      description: 'A sample',
      content: 'A sample prompt.',
    },
  ],
};
const second: SkillHubRelease = {
  revision: 'd'.repeat(40),
  skills: [{ ...first.skills[0], content: 'Updated sample prompt.' }],
};

describe('SkillHub startup and refresh', () => {
  let directory: string;
  let services: SkillHubService[];

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'ply-skill-hub-service-test-'));
    services = [];
  });

  afterEach(async () => {
    for (const service of services) service.dispose();
    await rm(directory, { recursive: true, force: true });
  });

  function service(fetch: NonNullable<Parameters<typeof createSkillHubService>[0]['fetch']>) {
    const result = createSkillHubService({ directory, fetch });
    services.push(result);
    return result;
  }

  it('starts a non-blocking check once and coalesces manual refresh while it is running', async () => {
    const remote = deferred<SkillHubRelease>();
    const fetch = vi.fn(async () => remote.promise);
    const hub = service(fetch);

    expect(hub.current()).toEqual({ url: DEFAULT_SKILL_HUB_URL, status: 'idle', skills: [] });
    hub.start();
    hub.start();
    const pending = hub.update();
    expect(hub.update()).toBe(pending);
    expect(hub.current().status).toBe('checking');
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledWith(DEFAULT_SKILL_HUB_URL, undefined, expect.any(AbortSignal));
    remote.resolve(first);

    await expect(pending).resolves.toEqual({
      success: true,
      data: { url: DEFAULT_SKILL_HUB_URL, status: 'ready', ...first },
    });
    expect(JSON.parse(await readFile(join(directory, 'snapshot.json'), 'utf8'))).toEqual({
      url: DEFAULT_SKILL_HUB_URL,
      ...first,
    });
    hub.start();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('starts with the same-source cached revision and keeps it when refresh fails offline', async () => {
    await service(async () => first).update();
    const fetch = vi.fn(async () => {
      throw new Error('raw invocation: not user-facing diagnostics');
    });
    const restarted = service(fetch);
    expect(restarted.current()).toEqual({ url: DEFAULT_SKILL_HUB_URL, status: 'ready', ...first });

    restarted.start();
    expect(restarted.current()).toMatchObject({ status: 'checking', ...first });
    await expect(restarted.update()).resolves.toEqual({
      success: false,
      error: { message: expect.stringMatching(/无法读取技能仓库/u) },
    });
    expect(fetch).toHaveBeenCalledWith(
      DEFAULT_SKILL_HUB_URL,
      first.revision,
      expect.any(AbortSignal)
    );
    expect(restarted.current()).toMatchObject({ status: 'error', ...first });
    expect(restarted.current().error).not.toContain('raw invocation');
  });

  it('retains the current revision when no new Git revision is available', async () => {
    await service(async () => first).update();
    const fetch = vi.fn(async () => undefined);
    const restarted = service(fetch);

    await expect(restarted.update()).resolves.toEqual({
      success: true,
      data: { url: DEFAULT_SKILL_HUB_URL, status: 'ready', ...first },
    });
    expect(fetch).toHaveBeenCalledWith(
      DEFAULT_SKILL_HUB_URL,
      first.revision,
      expect.any(AbortSignal)
    );
  });

  it('persists a custom URL, never shows stale content from another source and discards late results', async () => {
    await service(async () => first).update();
    const oldRemote = deferred<SkillHubRelease>();
    const newRemote = deferred<SkillHubRelease>();
    const fetch = vi.fn(async (url: string) =>
      url === DEFAULT_SKILL_HUB_URL ? oldRemote.promise : newRemote.promise
    );
    const hub = service(fetch);
    const oldCheck = hub.update();
    await expect(hub.configure(CUSTOM_URL)).resolves.toEqual({
      success: true,
      data: { url: CUSTOM_URL, status: 'checking', skills: [] },
    });
    expect(JSON.parse(await readFile(join(directory, 'config.json'), 'utf8'))).toEqual({
      url: CUSTOM_URL,
    });
    expect(service(async () => second).current()).toEqual({
      url: CUSTOM_URL,
      status: 'idle',
      skills: [],
    });

    const newCheck = hub.update();
    newRemote.resolve(second);
    await expect(newCheck).resolves.toMatchObject({
      success: true,
      data: { url: CUSTOM_URL, ...second },
    });
    oldRemote.resolve(first);
    await expect(oldCheck).resolves.toMatchObject({ success: false });
    expect(hub.current()).toEqual({ url: CUSTOM_URL, status: 'ready', ...second });
    expect(service(async () => second).current()).toEqual({
      url: CUSTOM_URL,
      status: 'ready',
      ...second,
    });
  });

  it('rejects URLs containing credentials, and blank input restores the configured default', async () => {
    const hub = service(async () => first);
    await hub.configure(CUSTOM_URL);
    await hub.update();
    await expect(hub.configure('https://user:password@host.example/repo')).resolves.toMatchObject({
      success: false,
    });
    expect(hub.current().url).toBe(CUSTOM_URL);

    await hub.configure(' ');
    await hub.update();
    expect(hub.current().url).toBe(DEFAULT_SKILL_HUB_URL);
    expect(JSON.parse(await readFile(join(directory, 'config.json'), 'utf8'))).toEqual({
      url: DEFAULT_SKILL_HUB_URL,
    });
  });

  it('rejects a catalog that cannot fit in the Agent context without replacing the last good cache', async () => {
    await service(async () => first).update();
    const large: SkillHubRelease = {
      ...second,
      skills: [{ ...second.skills[0], content: '字'.repeat(10_000) }],
    };
    const hub = service(async () => large);
    await expect(hub.update()).resolves.toMatchObject({
      success: false,
      error: { message: expect.stringContaining('24 KiB') },
    });
    expect(hub.current()).toMatchObject({ status: 'error', ...first });
    expect(service(async () => second).current()).toMatchObject({ status: 'ready', ...first });
  });

  it('does not consume a default cache if an existing configuration is corrupt', async () => {
    await service(async () => first).update();
    await writeFile(join(directory, 'config.json'), '{malformed');
    const hub = service(async () => second);
    expect(hub.current()).toEqual({ url: DEFAULT_SKILL_HUB_URL, status: 'idle', skills: [] });
    await hub.configure('');
    await hub.update();
    expect(service(async () => first).current()).toEqual({
      url: DEFAULT_SKILL_HUB_URL,
      status: 'ready',
      ...second,
    });
  });
});
