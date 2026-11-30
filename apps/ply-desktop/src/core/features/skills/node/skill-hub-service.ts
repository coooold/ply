import { randomUUID } from 'node:crypto';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  DEFAULT_SKILL_HUB_URL,
  formatSkillHubContext,
  MAX_SKILL_HUB_CONTEXT_LENGTH,
} from '@ply/builtin-skills';
import { readSkillHubCache, readSkillHubUrl } from '@ply/builtin-skills/node';
import { err, ok, type Result } from '@ply/shared';
import { cell, expose, peek } from '@ply/wire/state';
import { skillsContract } from '../api';
import {
  normalizeSkillHubUrl,
  skillHubSnapshotSchema,
  type SkillHubError,
  type SkillHubState,
} from '../api/skill-hub';
import { fetchSkillHub, SkillHubRepositoryError } from './skill-hub-git';

const UPDATE_TIMEOUT_MS = 30_000;
const CONFIG_ERROR = '无法保存技能仓库地址，请检查应用数据目录权限。';
const CONTEXT_ERROR = `技能仓库内容超过 Agent 可加载的 ${MAX_SKILL_HUB_CONTEXT_LENGTH / 1024} KiB 上限，请缩减技能正文后重试。`;
const CACHE_ERROR = '无法保存技能缓存，请检查应用数据目录权限。';
const NETWORK_ERROR = '无法读取技能仓库。请检查地址、网络及 Git 访问权限后重试。';
const TIMEOUT_ERROR = '检查技能仓库超时，请检查网络后重试。';
const CHANGED_ERROR = '技能仓库地址已更改，请重试。';
const DISPOSED_ERROR = '技能仓库服务已关闭。';

type HubResult = Result<SkillHubState, SkillHubError>;

export type SkillHubService = ReturnType<typeof createSkillHubService>;

export function createSkillHubService(options: {
  directory: string;
  fetch?: typeof fetchSkillHub;
}) {
  const { directory } = options;
  const fetch = options.fetch ?? fetchSkillHub;
  const state = cell<SkillHubState>(
    stateFromCache(normalizeSkillHubUrl(readSkillHubUrl(directory) ?? '') ?? DEFAULT_SKILL_HUB_URL)
  );
  const live = expose(skillsContract.skillHub, { state: () => state });

  let started = false;
  let disposed = false;
  let flight: { controller: AbortController; result: Promise<HubResult> } | undefined;
  let writeTail = Promise.resolve();

  function stateFromCache(url: string): SkillHubState {
    const cached = skillHubSnapshotSchema.safeParse(readSkillHubCache(directory));
    if (
      cached.success &&
      cached.data.url === url &&
      formatSkillHubContext('codex', cached.data.skills)
    ) {
      return { ...cached.data, status: 'ready' };
    }
    return { url, status: 'idle', skills: [] };
  }

  function withWrites<T>(operation: () => T | Promise<T>): Promise<T> {
    const result = writeTail.then(operation);
    writeTail = result.then(
      () => {},
      () => {}
    );
    return result;
  }

  function update(): Promise<HubResult> {
    if (disposed) return Promise.resolve(err({ message: DISPOSED_ERROR }));
    if (flight) return flight.result;

    const { url, revision, skills } = peek(state);
    const controller = new AbortController();
    state.set({ url, ...(revision && { revision }), skills, status: 'checking' });
    const result = check(url, revision, controller).finally(() => {
      if (flight?.controller === controller) flight = undefined;
    });
    flight = { controller, result };
    return result;
  }

  async function check(
    url: string,
    revision: string | undefined,
    controller: AbortController
  ): Promise<HubResult> {
    const timeout = AbortSignal.timeout(UPDATE_TIMEOUT_MS);
    const signal = AbortSignal.any([controller.signal, timeout]);

    try {
      const release = await fetch(url, revision, signal);
      signal.throwIfAborted();
      return await withWrites(async () => {
        if (controller.signal.aborted) return changed();
        if (release) {
          const snapshot = skillHubSnapshotSchema.parse({ url, ...release });
          if (!formatSkillHubContext('codex', snapshot.skills)) return fail(CONTEXT_ERROR);
          try {
            await writeJson(directory, 'snapshot.json', snapshot);
          } catch {
            return fail(CACHE_ERROR);
          }
          state.set({ ...snapshot, status: 'ready' });
        } else if (revision) {
          state.set({ ...peek(state), status: 'ready' });
        } else {
          return fail(NETWORK_ERROR);
        }
        return ok(peek(state));
      });
    } catch (error) {
      return await withWrites(() => {
        if (controller.signal.aborted) return changed();
        return fail(
          timeout.aborted
            ? TIMEOUT_ERROR
            : error instanceof SkillHubRepositoryError
              ? error.message
              : NETWORK_ERROR
        );
      });
    }
  }

  function changed(): HubResult {
    return err({ message: disposed ? DISPOSED_ERROR : CHANGED_ERROR });
  }

  function fail(message: string): HubResult {
    state.set({ ...peek(state), status: 'error', error: message });
    return err({ message });
  }

  async function configure(input: string): Promise<HubResult> {
    const url = normalizeSkillHubUrl(input);
    if (!url) return err({ message: '请输入有效的 SSH 或 HTTPS Git 地址，不要在地址中填写凭据。' });

    return await withWrites(async () => {
      if (disposed) return err({ message: DISPOSED_ERROR });
      try {
        await writeJson(directory, 'config.json', { url });
      } catch {
        return err({ message: CONFIG_ERROR });
      }
      if (disposed) return err({ message: DISPOSED_ERROR });
      if (url !== peek(state).url) {
        flight?.controller.abort();
        flight = undefined;
        state.set(stateFromCache(url));
      }
      void update();
      return ok(peek(state));
    });
  }

  return {
    live,
    current: () => structuredClone(peek(state)),
    start() {
      if (started || disposed) return;
      started = true;
      void update();
    },
    update,
    configure,
    dispose() {
      disposed = true;
      flight?.controller.abort();
      void live.dispose();
    },
  };
}

async function writeJson(
  directory: string,
  name: 'config.json' | 'snapshot.json',
  data: unknown
): Promise<void> {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const temporary = join(directory, `.${name}-${randomUUID()}.tmp`);
  try {
    await writeFile(temporary, JSON.stringify(data), { mode: 0o600, flag: 'wx' });
    await rename(temporary, join(directory, name));
  } finally {
    await rm(temporary, { force: true }).catch(() => {});
  }
}
