import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { prepareMacArm64Prebuilds, prepareSqlite } from './local-fast-native.ts';

let workspace: string;
let deploy: string;
beforeEach(() => {
  workspace = mkdtempSync(join(tmpdir(), 'ply-fast-native-'));
  deploy = join(workspace, 'deploy');
  write('pnpm-lock.yaml', 'first lockfile');
  write('deploy/node_modules/better-sqlite3/package.json', '{"version":"13.2.0"}');
});
afterEach(() => rmSync(workspace, { recursive: true, force: true }));

function write(relative: string, content: string): string {
  const file = join(workspace, relative);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
  return file;
}

const binding = 'deploy/node_modules/better-sqlite3/build/Release/better_sqlite3.node';

it('prefers the bundled SQLite prebuild to any staged build', () => {
  write(binding, 'staged compilation');
  write('deploy/node_modules/better-sqlite3/prebuilds/darwin-arm64.node', 'N-API');
  const rebuild = vi.fn();
  expect(prepareSqlite(workspace, deploy, '45.4.1', rebuild)).toBe('prebuild');
  expect(existsSync(join(workspace, binding))).toBe(false);
  expect(rebuild).not.toHaveBeenCalled();
});

it('rebuilds an Electron binding instead of accepting a staged system-Node binary', () => {
  write(binding, 'wrong ABI');
  const rebuild = vi.fn(() => {
    expect(existsSync(join(workspace, binding))).toBe(false);
    write(binding, 'Electron ABI');
  });

  expect(prepareSqlite(workspace, deploy, '45.4.1', rebuild)).toBe('miss');
  expect(rebuild).toHaveBeenCalledTimes(1);
  write(binding, 'wrong ABI again');
  expect(prepareSqlite(workspace, deploy, '45.4.1', rebuild)).toBe('hit');
  expect(rebuild).toHaveBeenCalledTimes(1);
  expect(readFileSync(join(workspace, binding), 'utf8')).toBe('Electron ABI');
});

it('invalidates cached bindings when Electron, the lockfile, or staged SQLite changes', () => {
  const rebuild = vi.fn(() => write(binding, 'Electron ABI'));
  expect(prepareSqlite(workspace, deploy, '45.4.1', rebuild)).toBe('miss');
  expect(prepareSqlite(workspace, deploy, '45.4.2', rebuild)).toBe('miss');
  write('pnpm-lock.yaml', 'different lockfile');
  expect(prepareSqlite(workspace, deploy, '45.4.2', rebuild)).toBe('miss');
  write('deploy/node_modules/better-sqlite3/package.json', '{"version":"13.2.1"}');
  expect(prepareSqlite(workspace, deploy, '45.4.2', rebuild)).toBe('miss');
  expect(rebuild).toHaveBeenCalledTimes(4);
});

it('does not cache a failed or missing rebuild output', () => {
  const rebuild = vi.fn();
  expect(() => prepareSqlite(workspace, deploy, '45.4.1', rebuild)).toThrow(
    'SQLite rebuild did not produce'
  );
  rebuild.mockImplementation(() => write(binding, 'Electron ABI'));
  expect(prepareSqlite(workspace, deploy, '45.4.1', rebuild)).toBe('miss');
});

it.skipIf(process.platform === 'win32')('prepares only staged macOS prebuilds', () => {
  const pty = 'deploy/node_modules/node-pty';
  const watcher = 'deploy/node_modules/@parcel';
  write(`${pty}/prebuilds/darwin-arm64/pty.node`, 'N-API');
  const helper = join(workspace, pty, 'prebuilds/darwin-arm64/spawn-helper');
  const storeHelper = write('shared-store/spawn-helper', 'helper');
  linkSync(storeHelper, helper);
  const compiledPty = write(`${pty}/build/Release/pty.node`, 'unused');
  const compiledWatcher = write(`${watcher}/watcher/build/Release/watcher.node`, 'unused');

  expect(() => prepareMacArm64Prebuilds(deploy)).toThrow('Missing macOS arm64 prebuild');
  write(`${watcher}/watcher-darwin-arm64/watcher.node`, 'N-API');
  prepareMacArm64Prebuilds(deploy);
  expect(existsSync(compiledPty)).toBe(false);
  expect(existsSync(compiledWatcher)).toBe(false);
  expect(statSync(helper).mode & 0o100).toBe(0o100);
  expect(statSync(storeHelper).mode & 0o100).toBe(0);
});
