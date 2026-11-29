import { mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDefaultState } from '../api/model';
import { PLAN_FILENAME, readPlan, updatePlan } from './storage';

describe('项目文件存储', () => {
  let root: string;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'ply-plan-'));
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('读取空项目不生成文件；并行修改从最新快照合并并保存到 .ply', async () => {
    const initial = await readPlan(root);
    expect(await readdir(root)).toEqual([]);
    await Promise.all(
      ['template-a', 'template-b'].map((id) =>
        updatePlan(root, (state) => ({
          ...state,
          templates: [...state.templates, { ...state.templates[0], id }],
        }))
      )
    );
    const after = await readPlan(root);
    expect(after.templates).toHaveLength(initial.templates.length + 2);
    const dir = join(root, '.ply');
    const file = join(dir, PLAN_FILENAME);
    expect(await readdir(dir)).toEqual([PLAN_FILENAME]);
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({
      version: after.version,
      execution: after.execution,
      roles: after.roles,
      templates: after.templates,
    });
    expect((await stat(dir)).mode & 0o777).toBe(0o700);
    expect((await stat(file)).mode & 0o777).toBe(0o600);
  });

  it('无差异不创建计划文件，也不通知订阅者', async () => {
    const committed = vi.fn();
    const before = await readPlan(root);
    expect(
      await updatePlan(
        root,
        (state) => {
          state.templates[0].name = '不要写入';
          return false;
        },
        committed
      )
    ).toEqual(before);
    await updatePlan(root, (s) => ({ ...s }), committed);
    expect(await readdir(join(root, '.ply'))).toEqual([]);
    expect(committed).not.toHaveBeenCalled();
    await updatePlan(
      root,
      (s) => {
        s.templates[0].name = '已修改';
        return s;
      },
      committed
    );
    expect(committed).toHaveBeenCalledOnce();
    expect((await readPlan(root)).templates[0].name).toBe('已修改');
  });
  it('回滚失败的修改，且后续写入不被失败的队列阻塞', async () => {
    const previous = await updatePlan(root, (s) => s);
    await expect(updatePlan(root, (s) => ({ ...s, roles: [] }))).rejects.toThrow();
    expect(await updatePlan(root, (s) => s)).toEqual(previous);
  });

  it('损坏的数据保持原样，不用默认配置覆盖', async () => {
    const dir = join(root, '.ply');
    await mkdir(dir);
    await writeFile(join(dir, PLAN_FILENAME), '{broken');
    await expect(updatePlan(root, (s) => s)).rejects.toThrow();
    expect(await readFile(join(dir, PLAN_FILENAME), 'utf8')).toBe('{broken');
  });

  it('已有其他进程的写锁时拒绝保存，不删除锁或改写配置', async () => {
    const dir = join(root, '.ply');
    const file = join(dir, PLAN_FILENAME);
    const lock = join(dir, '.' + PLAN_FILENAME + '.lock');
    await updatePlan(root, (state) => {
      state.templates[0].name = '保留的设置';
      return state;
    });
    const previous = await readFile(file, 'utf8');
    await writeFile(lock, 'other-process');
    await expect(updatePlan(root, (state) => ({ ...state, roles: [] }))).rejects.toThrow(
      '流程配置正在写入'
    );
    expect(await readFile(lock, 'utf8')).toBe('other-process');
    expect(await readFile(file, 'utf8')).toBe(previous);
  });

  it('忽略旧的需求和分析数据，直到保存设置才移除文件中的旧字段', async () => {
    const dir = join(root, '.ply');
    await mkdir(dir);
    const state = createDefaultState();
    state.roles[0].name = '保留旧角色';
    state.templates[0].name = '保留旧模板';
    state.execution = { provider: 'claude' };
    const legacy = JSON.stringify({ ...state, plans: { invalid: 'old shape' }, intakes: 42 });
    const file = join(dir, PLAN_FILENAME);
    await writeFile(file, legacy);
    expect(await readPlan(root)).toEqual(state);
    expect(await readFile(file, 'utf8')).toBe(legacy);
    expect(await updatePlan(root, (settings) => settings)).toEqual(state);
    const stored = JSON.parse(await readFile(file, 'utf8'));
    expect(stored).not.toHaveProperty('plans');
    expect(stored).not.toHaveProperty('intakes');
    expect(stored.roles).toEqual(state.roles);
    expect(stored.templates).toEqual(state.templates);
    expect(stored.execution).toEqual(state.execution);
  });
  it('拒绝符号链接目录和文件，不改动链接目标', async () => {
    const dir = join(root, '.ply'),
      outside = join(root, 'other');
    await mkdir(outside);
    await symlink(outside, dir);
    await expect(updatePlan(root, (s) => s)).rejects.toThrow();
    expect(await readdir(outside)).toEqual([]);
    await rm(dir);
    await mkdir(dir);
    const marker = join(outside, 'marker');
    await writeFile(marker, 'not a plan');
    await symlink(marker, join(dir, PLAN_FILENAME));
    await expect(readPlan(root)).rejects.toThrow();
    await expect(updatePlan(root, (s) => s)).rejects.toThrow();
    expect(await readFile(marker, 'utf8')).toBe('not a plan');
  });
});
