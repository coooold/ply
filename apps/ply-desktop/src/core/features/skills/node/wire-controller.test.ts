import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_SKILL_HUB_URL } from '@ply/builtin-skills';
import { hostRef } from '@ply/core/primitives/host/api';
import { ok } from '@ply/shared';
import type { LiveSource } from '@ply/wire/rpc';
import { encodeTopic } from '@ply/wire/rpc';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { skillsContract } from '../api';
import { createSkillHubService, type SkillHubService } from './skill-hub-service';
import { createSkillsWireController } from './wire-controller';

const remoteHost = hostRef('remote', 'ssh-3');

describe('createSkillsWireController', () => {
  let directory: string;
  let skillHub: SkillHubService;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'ply-skill-hub-wire-test-'));
    skillHub = createSkillHubService({
      directory,
      fetch: async () => ({
        revision: 'a'.repeat(40),
        skills: [
          { id: 'skill', displayName: 'Skill', description: 'Test', content: 'Instructions' },
        ],
      }),
    });
  });

  afterEach(async () => {
    skillHub.dispose();
    await rm(directory, { recursive: true, force: true });
  });

  it('provides a keyless SkillHub state and live updates through the skills domain', async () => {
    const controller = createSkillsWireController({ runtimes: {} as never, skillHub });
    const lease = controller.acquireLive(
      encodeTopic(skillsContract.skillHub.states.state.id, undefined)
    );
    const source = await lease?.ready();
    expect(await source?.snapshot()).toMatchObject({
      data: { url: DEFAULT_SKILL_HUB_URL, status: 'idle', skills: [] },
    });

    const updates = vi.fn();
    const unsubscribe = await source?.subscribe(updates);
    await expect(controller.call('updateSkillHub', undefined)).resolves.toMatchObject({
      success: true,
      data: { status: 'ready', skills: [{ id: 'skill' }] },
    });
    expect(await source?.snapshot()).toMatchObject({ data: { status: 'ready' } });
    expect(updates).toHaveBeenCalled();

    await expect(
      controller.call('configureSkillHub', { url: 'file:///tmp/skills' })
    ).resolves.toMatchObject({
      success: false,
    });

    unsubscribe?.();
    await lease?.release();
  });

  it('forwards skill procedures to the selected host', async () => {
    const installSkill = vi.fn(async () => ok({ skills: [] }));
    const client = vi.fn(async () => ok({ agentConfig: { installSkill } }));
    const controller = createSkillsWireController({ runtimes: { client } as never, skillHub });
    const skill = {
      id: 'review-code',
      skillMdContent: '# Review code',
      source: 'local' as const,
    };

    await expect(controller.call('install', { host: remoteHost, skill })).resolves.toEqual(
      ok({ skills: [] })
    );

    expect(client).toHaveBeenCalledWith(remoteHost);
    expect(installSkill).toHaveBeenCalledWith({ skill }, {});
  });

  it('resolves the host for the installed-skills model', async () => {
    const source = liveSource([]);
    const state = vi.fn(() => ({ asLiveSource: () => source }));
    const controller = createSkillsWireController({
      skillHub,
      runtimes: {
        client: async () => ok({ agentConfig: { skills: { state } } }),
      } as never,
    });
    const topic = encodeTopic(skillsContract.installed.states.list.id, { host: remoteHost });

    const lease = controller.acquireLive(topic);
    await expect(lease?.ready()).resolves.toBe(source);
    expect(state).toHaveBeenCalledWith(undefined, 'list');

    await lease?.release();
  });
});

function liveSource(data: unknown): LiveSource {
  return {
    snapshot: async () => ({ generation: 1, sequence: 0, timestamp: 0, data }),
    subscribe: () => () => {},
  };
}
