import { createTestWire } from '@ply/wire/testing';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  appSettingsContributions,
  getDefaultForKey,
} from '@core/manifests/node/settings-contributions';
import {
  AppSettingsKeys,
  type AppSettings,
  type AppSettingsKey,
} from '@core/manifests/shared/settings-contributions';
import { generalAgentTaskExecutionSchema } from '@core/primitives/agents/api/general-agent-task-execution';
import {
  defineSettingsContribution,
  type SettingsContributionMap,
} from '@core/primitives/settings/api';
import { appSettingsContract } from '../api/contract';
import { AppSettingsService } from './app-settings-service';
import { createAppSettingsWireController } from './wire-controller';

const rows = vi.hoisted(() => new Map<string, string>());

vi.mock('drizzle-orm', () => ({
  eq: vi.fn((column, value) => ({ column, value })),
}));

vi.mock('@core/services/app-db/node/schema', () => ({
  appSettings: { key: 'key', value: 'value' },
}));

const db = {
  select: vi.fn(() => ({
    from: vi.fn(() => ({
      where: vi.fn((predicate: { value: string }) => ({
        get: vi.fn(() => {
          const value = rows.get(predicate.value);
          return value === undefined ? undefined : { key: predicate.value, value };
        }),
      })),
    })),
  })),
  insert: vi.fn(() => ({
    values: vi.fn((row: { key: string; value: string }) => ({
      onConflictDoUpdate: vi.fn(() => ({
        execute: vi.fn(async () => {
          rows.set(row.key, row.value);
        }),
      })),
    })),
  })),
  delete: vi.fn(() => ({
    where: vi.fn((predicate: { value: string }) => ({
      execute: vi.fn(async () => {
        rows.delete(predicate.value);
      }),
    })),
  })),
} as never;

const { SettingsStore } = await import('./settings-store');

async function roundTripDefault<K extends AppSettingsKey>(key: K): Promise<void> {
  const settings = new SettingsStore(db, appSettingsContributions);
  const value = getDefaultForKey(key);
  await settings.update(key, value);
  expect(await settings.get(key)).toEqual(value);
}

describe('SettingsStore contributions', () => {
  it('persists the general Agent task profile independently of the new task Agent default', async () => {
    rows.clear();
    const settings = new SettingsStore(db, appSettingsContributions);
    await expect(settings.get('generalAgentTask')).resolves.toEqual({ provider: 'codex' });
    const claude = {
      provider: 'claude',
      model: { key: 'model', value: 'sonnet' },
      effort: { key: 'effort', value: 'high' },
    } satisfies AppSettings['generalAgentTask'];
    await settings.update('generalAgentTask', claude);
    const restarted = new SettingsStore(db, appSettingsContributions);
    await expect(restarted.get('generalAgentTask')).resolves.toEqual(claude);
    await expect(restarted.get('defaultAgent')).resolves.toBe(getDefaultForKey('defaultAgent'));
    expect(
      generalAgentTaskExecutionSchema.safeParse({
        ...claude,
        effort: { key: 'reasoning_effort', value: 'medium' },
      }).success
    ).toBe(false);
    await restarted.update('generalAgentTask', { provider: 'claude' });
    await expect(
      new SettingsStore(db, appSettingsContributions).get('generalAgentTask')
    ).resolves.toEqual({ provider: 'claude' });
  });
  it('applies tray visibility immediately through Wire updates and resets', async () => {
    rows.clear();
    const service = new AppSettingsService(new SettingsStore(db, appSettingsContributions));
    const setTrayVisible = vi.fn();
    const wire = createTestWire(
      appSettingsContract,
      createAppSettingsWireController(service, {
        setTrayVisible,
        setTheme: vi.fn(),
        setKeyboardSettings: vi.fn(),
        setBrowserSettings: vi.fn(),
      })
    );
    try {
      const value = { ...getDefaultForKey('interface'), showTrayIcon: false };
      await wire.client.update({ key: 'interface', value });
      expect(setTrayVisible).toHaveBeenLastCalledWith(false);
      await wire.client.resetField({ key: 'interface', field: 'showTrayIcon' });
      expect(setTrayVisible).toHaveBeenLastCalledWith(true);
      await wire.client.update({ key: 'interface', value });
      await wire.client.reset({ key: 'interface' });
      expect(setTrayVisible).toHaveBeenLastCalledWith(true);
    } finally {
      await wire.dispose();
    }
  });

  it('starts with a visible tray and remembers a disabled tray across restarts', async () => {
    rows.clear();
    rows.set('interface', JSON.stringify({}));
    const settings = new SettingsStore(db, appSettingsContributions);
    const value = await settings.get('interface');
    expect(value.showTrayIcon).toBe(true);

    await settings.update('interface', { ...value, showTrayIcon: false });
    const restarted = new SettingsStore(db, appSettingsContributions);
    expect(await restarted.get('interface')).toEqual({ ...value, showTrayIcon: false });

    await restarted.resetField('interface', 'showTrayIcon');
    expect(await restarted.get('interface')).toEqual(value);
  });

  it('persists plugin preferences through Wire by stable ID and defaults to enabled', async () => {
    rows.clear();
    const service = new AppSettingsService(new SettingsStore(db, appSettingsContributions));
    const wire = createTestWire(
      appSettingsContract,
      createAppSettingsWireController(service, {
        setTrayVisible: vi.fn(),
        setTheme: vi.fn(),
        setKeyboardSettings: vi.fn(),
        setBrowserSettings: vi.fn(),
      })
    );
    try {
      await expect(wire.client.get({ key: 'plugins' })).resolves.toEqual({
        disabledPluginIds: [],
      });
      const value = { disabledPluginIds: ['ply.repo-task', 'ply.previously-installed'] };
      await wire.client.update({ key: 'plugins', value });
      const restarted = new SettingsStore(db, appSettingsContributions);
      await expect(restarted.get('plugins')).resolves.toEqual(value);

      await wire.client.update({
        key: 'plugins',
        value: { disabledPluginIds: ['ply.previously-installed'] },
      });
      await expect(new SettingsStore(db, appSettingsContributions).get('plugins')).resolves.toEqual(
        {
          disabledPluginIds: ['ply.previously-installed'],
        }
      );
    } finally {
      await wire.dispose();
    }
  });

  it('preserves multiline plugin settings, rejects unknown writes, and retains removed fields', async () => {
    rows.clear();
    rows.set('plugins', JSON.stringify({ textOverrides: { 'ply.removed': { rules: '旧文本' } } }));
    const service = new AppSettingsService(new SettingsStore(db, appSettingsContributions));
    const wire = createTestWire(
      appSettingsContract,
      createAppSettingsWireController(service, {
        setTrayVisible: vi.fn(),
        setTheme: vi.fn(),
        setKeyboardSettings: vi.fn(),
        setBrowserSettings: vi.fn(),
      })
    );
    const value = {
      disabledPluginIds: ['ply.requirements'],
      textOverrides: {
        'ply.removed': { rules: '旧文本' },
        'ply.requirements': { documentInstructions: '  保留缩进\n\n第二段\n' },
      },
    };
    try {
      await wire.client.update({ key: 'plugins', value });
      await expect(new SettingsStore(db, appSettingsContributions).get('plugins')).resolves.toEqual(
        value
      );
      await expect(
        wire.client.update({
          key: 'plugins',
          value: { ...value, textOverrides: { 'ply.missing': { rules: '不能新增' } } },
        })
      ).rejects.toThrow('插件未声明文本设置');
      await expect(
        wire.client.update({
          key: 'plugins',
          value: { ...value, textOverrides: { 'ply.requirements': { unknown: '不能新增' } } },
        })
      ).rejects.toThrow('插件未声明文本设置');
      await expect(
        wire.client.update({
          key: 'plugins',
          value: { ...value, textOverrides: { 'ply.removed': { rules: '不能修改' } } },
        })
      ).rejects.toThrow('插件未声明文本设置');
      await expect(
        wire.client.update({
          key: 'plugins',
          value: {
            ...value,
            textOverrides: { 'ply.requirements': { documentInstructions: '取'.repeat(128_001) } },
          },
        })
      ).rejects.toThrow();
      await expect(wire.client.get({ key: 'plugins' })).resolves.toEqual(value);
      await wire.client.update({
        key: 'plugins',
        value: { ...value, textOverrides: {} },
      });
      await expect(new SettingsStore(db, appSettingsContributions).get('plugins')).resolves.toEqual(
        {
          disabledPluginIds: value.disabledPluginIds,
        }
      );
    } finally {
      await wire.dispose();
    }
  });

  for (const key of AppSettingsKeys) {
    it(`round-trips the ${key} contribution defaults`, async () => {
      rows.clear();
      await roundTripDefault(key);
    });
  }

  it('adopts legacy object deltas and preserves unversioned delta writes', async () => {
    rows.set('tasks', JSON.stringify({ autoGenerateName: false }));
    const settings = new SettingsStore(db, appSettingsContributions);

    expect(await settings.get('tasks')).toEqual({
      ...getDefaultForKey('tasks'),
      autoGenerateName: false,
    });

    const value: AppSettings['tasks'] = {
      ...getDefaultForKey('tasks'),
      createBranchAndWorktree: false,
    };
    await settings.update('tasks', value);
    expect(JSON.parse(rows.get('tasks')!)).toEqual({ createBranchAndWorktree: false });
  });

  it('adopts legacy scalar values', async () => {
    rows.set('theme', JSON.stringify('emdark'));
    const settings = new SettingsStore(db, appSettingsContributions);
    await expect(settings.get('theme')).resolves.toBe('emdark');
  });

  it('persists named themes and defaults legacy system mode to the built-in light theme', async () => {
    rows.set('theme', JSON.stringify(null));
    const settings = new SettingsStore(db, appSettingsContributions);
    await expect(settings.get('theme')).resolves.toBe('emlight');
    for (const theme of [
      'emdark-plus',
      'emsolarized-light',
      'emsolarized-dark',
      'emlight-plus',
    ] as const) {
      await settings.update('theme', theme);
      const reopened = new SettingsStore(db, appSettingsContributions);
      await expect(reopened.get('theme')).resolves.toBe(theme);
    }
  });

  it('treats a single value field as a setting delta, not a storage envelope', async () => {
    const valueContribution = defineSettingsContribution({
      key: 'browserPreview',
      schema: z.object({ value: z.string() }),
      defaults: { value: 'default' },
    });
    const contributions = {
      ...appSettingsContributions,
      browserPreview: valueContribution,
    } as unknown as SettingsContributionMap<AppSettings>;
    rows.set('browserPreview', JSON.stringify({ value: 'custom' }));

    const settings = new SettingsStore(db, contributions);

    await expect(settings.get('browserPreview')).resolves.toEqual({ value: 'custom' });
  });

  it('reports scalar overrides without returning the scalar as an overrides object', async () => {
    rows.set('theme', JSON.stringify('emdark'));
    const settings = new SettingsStore(db, appSettingsContributions);

    await expect(settings.getWithMeta('theme')).resolves.toEqual({
      value: 'emdark',
      defaults: getDefaultForKey('theme'),
      overrides: {},
    });
  });
});
