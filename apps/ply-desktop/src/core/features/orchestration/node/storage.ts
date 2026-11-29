import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, realpath, rename, unlink } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { createDefaultState, type OrchestrationState, validateState } from '../api/model';

export const PLAN_FILENAME = 'orchestration.json';
const MAX_BYTES = 16 * 1024 * 1024;
const writers = new Map<string, Promise<void>>();

function codeIs(err: unknown, code: string) {
  return err instanceof Error && 'code' in err && err.code === code;
}

async function projectDir(root: string) {
  // The controller resolves a local project's root; never accept a path from the renderer.
  if (!isAbsolute(root)) throw new Error('项目根目录必须是绝对路径。');
  return join(await realpath(root), '.ply');
}

async function checkDir(dir: string, create: boolean): Promise<boolean> {
  if (create) {
    try {
      await mkdir(dir, { mode: 0o700 });
    } catch (err) {
      if (!codeIs(err, 'EEXIST')) throw err;
    }
  }
  try {
    if (!(await lstat(dir)).isDirectory() || (await realpath(dir)) !== dir) {
      throw new Error('流程配置目录不是项目内的普通目录。');
    }
    return true;
  } catch (err) {
    if (codeIs(err, 'ENOENT') && !create) return false;
    throw err;
  }
}

function projectSettings({ version, execution, roles, templates }: OrchestrationState) {
  return { version, execution, roles, templates };
}

function parseProjectSettings(input: unknown): OrchestrationState {
  // This file owns project settings, not requirement instances or intake jobs.
  // Ignore obsolete copies before validating so they cannot block project settings.
  const state = validateState(
    typeof input === 'object' && input !== null
      ? { ...input, plans: [], intakes: undefined }
      : input
  );
  return { ...projectSettings(state), plans: [] };
}

async function load(
  dir: string
): Promise<{ state: OrchestrationState; hasObsoleteState: boolean }> {
  if (!(await checkDir(dir, false)))
    return { state: parseProjectSettings(createDefaultState()), hasObsoleteState: false };
  const fd = await open(
    join(dir, PLAN_FILENAME),
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
  ).catch((err: unknown) => {
    if (codeIs(err, 'ENOENT')) return null;
    throw err;
  });
  if (!fd) return { state: parseProjectSettings(createDefaultState()), hasObsoleteState: false };
  try {
    const st = await fd.stat();
    if (!st.isFile() || st.size > MAX_BYTES) throw new Error('流程配置文件类型或大小无效。');
    const raw: unknown = JSON.parse(await fd.readFile('utf8'));
    return {
      state: parseProjectSettings(raw),
      hasObsoleteState:
        typeof raw === 'object' && raw !== null && ('plans' in raw || 'intakes' in raw),
    };
  } finally {
    await fd.close();
  }
}

export async function readPlan(root: string): Promise<OrchestrationState> {
  return (await load(await projectDir(root))).state;
}

type Mutation = (
  state: OrchestrationState
) => OrchestrationState | false | Promise<OrchestrationState | false>;

// Serialize the entire read-modify-write cycle per canonical project root. A short-lived
// exclusive file also prevents two desktop processes from publishing divergent snapshots.
export async function updatePlan(
  root: string,
  mutate: Mutation,
  onCommitted?: () => void
): Promise<OrchestrationState> {
  const dir = await projectDir(root);
  const previous = writers.get(dir) ?? Promise.resolve();
  const op = previous.then(async () => {
    await checkDir(dir, true);
    const lockPath = join(dir, '.' + PLAN_FILENAME + '.lock');
    const lock = await open(lockPath, 'wx', 0o600).catch((err: unknown) => {
      if (codeIs(err, 'EEXIST')) {
        throw new Error(
          '流程配置正在写入。若应用意外退出，请确认没有其他实例写入后移除 .ply/.orchestration.json.lock。'
        );
      }
      throw err;
    });
    try {
      await lock.writeFile(String(process.pid));
      const { state: current, hasObsoleteState } = await load(dir);
      const before = JSON.stringify(projectSettings(current));
      const next = await mutate(current);
      if (next === false) return parseProjectSettings(JSON.parse(before));
      const state = parseProjectSettings(next);
      const settings = projectSettings(state);
      if (!hasObsoleteState && JSON.stringify(settings) === before) return state;
      const text = JSON.stringify(settings, null, 2) + '\n';
      if (Buffer.byteLength(text) > MAX_BYTES) throw new Error('流程配置文件超过大小限制。');
      if (!(await checkDir(dir, false))) throw new Error('流程配置目录在写入期间被移除。');
      const tmp = join(dir, '.' + randomUUID() + '.tmp');
      const fd = await open(tmp, 'wx', 0o600);
      try {
        try {
          await fd.writeFile(text, 'utf8');
          await fd.sync();
        } finally {
          await fd.close();
        }
        if (!(await checkDir(dir, false))) throw new Error('流程配置目录在写入期间被移除。');
        await rename(tmp, join(dir, PLAN_FILENAME));
      } finally {
        if (await checkDir(dir, false)) {
          await unlink(tmp).catch((err: unknown) => {
            if (!codeIs(err, 'ENOENT')) throw err;
          });
        }
      }
      onCommitted?.();
      return state;
    } finally {
      await lock.close();
      if (await checkDir(dir, false)) await unlink(lockPath);
    }
  });
  const tail = op.then(
    () => undefined,
    () => undefined
  );
  writers.set(dir, tail);
  try {
    return await op;
  } finally {
    if (writers.get(dir) === tail) writers.delete(dir);
  }
}
