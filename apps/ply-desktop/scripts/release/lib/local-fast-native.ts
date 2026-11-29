import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
} from 'node:fs';
import { release } from 'node:os';
import { dirname, join } from 'node:path';
import type { PackagedLanguageServerApp } from './packaged-language-servers.ts';

const ptyPrebuild = 'node-pty/prebuilds/darwin-arm64';
const watcherPrebuild = '@parcel/watcher-darwin-arm64/watcher.node';
const sqlitePrebuild = 'better-sqlite3/prebuilds/darwin-arm64.node';
const sqliteBinding = 'better-sqlite3/build/Release/better_sqlite3.node';

function isNonemptyFile(filename: string): boolean {
  const stat = statSync(filename, { throwIfNoEntry: false });
  return stat?.isFile() === true && stat.size > 0;
}

/** Use the upstream N-API binaries rather than any locally compiled fallback. */
export function prepareMacArm64Prebuilds(deployDir: string): void {
  const modules = join(deployDir, 'node_modules');
  for (const filename of [
    `${ptyPrebuild}/pty.node`,
    `${ptyPrebuild}/spawn-helper`,
    watcherPrebuild,
  ]) {
    if (!isNonemptyFile(join(modules, filename))) {
      throw new Error(
        `Missing macOS arm64 prebuild: ${filename}. Run pnpm install or use make build.`
      );
    }
  }
  rmSync(join(modules, 'node-pty', 'build'), { recursive: true, force: true });
  rmSync(join(modules, '@parcel/watcher', 'build'), { recursive: true, force: true });

  const helper = join(modules, ptyPrebuild, 'spawn-helper');
  if (!(statSync(helper).mode & 0o100)) {
    // Don't chmod a file pnpm may have hard-linked from its store.
    const temp = mkdtempSync(join(dirname(helper), '.helper-'));
    try {
      const copy = join(temp, 'spawn-helper');
      copyFileSync(helper, copy);
      chmodSync(copy, 0o755);
      renameSync(copy, helper);
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  }
}

export function prepareSqlite(
  workspaceRoot: string,
  deployDir: string,
  electronVersion: string,
  rebuild: () => void
): 'prebuild' | 'hit' | 'miss' {
  const modules = join(deployDir, 'node_modules');
  const binding = join(modules, sqliteBinding);
  // SQLite checks build/ before its prebuild. Don't ship a host-Node build.
  rmSync(join(modules, 'better-sqlite3/build'), { recursive: true, force: true });
  if (isNonemptyFile(join(modules, sqlitePrebuild))) return 'prebuild';

  const key = createHash('sha256')
    .update(`v1/mac-arm64/${release()}/electron-${electronVersion}\0`)
    .update(readFileSync(join(workspaceRoot, 'pnpm-lock.yaml')))
    .update('\0')
    // Legacy deploy can resolve a different version than the workspace install.
    .update(readFileSync(join(modules, 'better-sqlite3/package.json')))
    .digest('hex');
  const cache = join(workspaceRoot, 'node_modules/.cache/ply-fast-build');
  const cachedBinding = join(cache, `${key}.node`);
  if (isNonemptyFile(cachedBinding)) {
    mkdirSync(dirname(binding), { recursive: true });
    copyFileSync(cachedBinding, binding);
    return 'hit';
  }

  rebuild();
  if (!isNonemptyFile(binding))
    throw new Error(`Electron SQLite rebuild did not produce ${binding}`);
  mkdirSync(cache, { recursive: true, mode: 0o700 });
  const temp = mkdtempSync(join(cache, '.new-'));
  try {
    const copy = join(temp, 'better_sqlite3.node');
    copyFileSync(binding, copy);
    renameSync(copy, cachedBinding);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
  return 'miss';
}

/** Test the native binaries and execute node-pty's helper using the signed Electron app. */
export function verifyPackagedMacArm64NativeModules(app: PackagedLanguageServerApp): void {
  execFileSync(
    app.executable,
    [
      '--input-type=module',
      '-e',
      `import assert from 'node:assert/strict';
      import { accessSync, constants } from 'node:fs';
      import { createRequire } from 'node:module';
      import { join } from 'node:path';
      const asar = join(process.argv[1], 'app.asar');
      const loadFromAsar = createRequire(join(asar, 'package.json'));
      const load = (name) => loadFromAsar(join(asar, 'node_modules', name));
      assert.equal(process.arch, 'arm64');
      for (const file of ${JSON.stringify([watcherPrebuild, `${ptyPrebuild}/pty.node`])}) {
        load(file);
      }
      accessSync(join(process.argv[1], 'app.asar.unpacked', 'node_modules',
        ${JSON.stringify(`${ptyPrebuild}/spawn-helper`)}), constants.X_OK);
      const sqlite = new (load('better-sqlite3'))(':memory:');
      assert.equal(sqlite.prepare('SELECT 1 AS ok').get().ok, 1);
      sqlite.close();
      assert.equal(typeof load('@parcel/watcher').subscribe, 'function');
      const pty = load('node-pty').spawn('/bin/sh', ['-c', 'printf ply-pty-ok']);
      let output = '';
      const timeout = setTimeout(() => { pty.kill(); throw new Error('PTY probe timed out'); }, 5000);
      pty.onData((data) => { output += data; });
      pty.onExit(({ exitCode }) => {
        clearTimeout(timeout);
        assert.equal(exitCode, 0);
        assert.match(output, /ply-pty-ok/);
        process.exit(0);
      });`,
      app.resourcesDirectory,
    ],
    { env: { ELECTRON_RUN_AS_NODE: '1', PATH: '' }, timeout: 60_000 }
  );
}
