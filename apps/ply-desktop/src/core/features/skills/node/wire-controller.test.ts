import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_SKILL_HUB_URL } from '@ply/builtin-skills';
import { encodeTopic } from '@ply/wire/rpc';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { skillsContract } from '../api';
import { createSkillHubService, type SkillHubService } from './skill-hub-service';
import { createSkillsWireController } from './wire-controller';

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
    const controller = createSkillsWireController({ skillHub });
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

  it('does not expose the old installed skills model or its file mutations', async () => {
    const controller = createSkillsWireController({ skillHub });

    expect(controller.acquireLive(encodeTopic('installed.list', undefined))).toBeNull();
    for (const operation of ['install', 'remove', 'create']) {
      await expect(controller.call(operation, undefined)).rejects.toMatchObject({
        code: 'UNKNOWN_PROCEDURE',
      });
    }
  });
});
