import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { lstat, mkdir, mkdtemp, open, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { buildFrontend } from './build.mjs'

export function isolatedPaths(root, name) {
  if (!/^[a-z0-9][a-z0-9-]{0,31}$/u.test(name)) {
    throw new Error('实例名须为 1–32 个小写字母、数字或连字符，并以字母或数字开头。')
  }
  const worktree = process.platform === 'win32' ? root.toLowerCase() : root
  const hash = createHash('sha256').update(worktree).update('\0').update(name).digest('hex').slice(0, 32)
  const directory = join(root, '.cache', 'isolated', `dev-${name}`)
  return {
    name, directory, identifier: `app.ply2.dev${hash}`,
    data: join(directory, 'data'), webview: join(directory, 'webview'),
    dist: join(directory, 'dist'), target: join(directory, 'target'), fixture: join(directory, 'project')
  }
}

export async function ensureFixture(directory, fixture) {
  const gitEnv = { ...process.env }
  for (const key of execFileSync('git', ['rev-parse', '--local-env-vars'], { encoding: 'utf8' }).trim().split(/\s+/)) {
    delete gitEnv[key]
  }
  const git = (cwd, ...args) => execFileSync('git', args, { cwd, env: gitEnv, encoding: 'utf8' }).trim()
  const existing = await lstat(fixture).catch(error => {
    if (error.code !== 'ENOENT') throw error
  })
  if (existing) {
    if (!existing.isDirectory() || await realpath(git(fixture, 'rev-parse', '--show-toplevel')) !== await realpath(fixture)) {
      throw new Error(`测试项目必须位于独立的 Git 仓库：${fixture}`)
    }
    return
  }

  const temporary = await mkdtemp(join(directory, 'project-'))
  try {
    await writeFile(join(temporary, 'README.md'), '# Ply2 隔离测试项目\n\n运行 `node --test` 验证示例。\n')
    await writeFile(join(temporary, 'value.mjs'), 'export const value = 1;\n')
    await writeFile(join(temporary, 'value.test.mjs'), `import assert from 'node:assert/strict';
import { test } from 'node:test';
import { value } from './value.mjs';

test('fixture value', () => assert.equal(value, 1));
`)
    git(temporary, 'init', '-q', '--initial-branch=main', '--template=')
    git(temporary, 'config', 'core.autocrlf', 'false')
    git(temporary, 'add', '.')
    git(temporary, '-c', 'user.name=Ply2 fixture', '-c', 'user.email=fixture@example.invalid',
      'commit', '-qm', 'Fixture baseline', '--no-gpg-sign')
    await rename(temporary, fixture)
  } finally {
    await rm(temporary, { recursive: true, force: true })
  }
}

export function isolatedConfig(paths, url, windows) {
  return {
    identifier: paths.identifier,
    build: { beforeDevCommand: null, devUrl: url },
    app: {
      appDirectoriesOverride: {
        config: paths.data, data: paths.data, localData: paths.webview,
        cache: join(paths.directory, 'cache'), log: join(paths.directory, 'logs')
      },
      windows: windows.map(window => ({ ...window, title: `${window.title} · 隔离开发 ${paths.name} (${paths.identifier.slice(-8)})` }))
    }
  }
}

async function launch(name) {
  const root = await realpath(fileURLToPath(new URL('../', import.meta.url)))
  process.chdir(root)
  const paths = isolatedPaths(root, name)
  await mkdir(paths.directory, { recursive: true })
  const lockPath = join(paths.directory, 'running.lock')
  const lock = await open(lockPath, 'wx').catch(error => {
    if (error.code !== 'EEXIST') throw error
    throw new Error(`实例 ${name} 已锁定。若已确认实例关闭，可删除 ${lockPath} 后重新启动。`)
  })
  const windowsHost = process.platform === 'win32'
  let server
  let child
  let interruption
  const stop = signal => {
    interruption = signal
    process.exitCode = signal === 'SIGINT' ? 130 : 143
    if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return
    if (windowsHost) {
      const killer = spawn('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
      killer.on('error', () => child.kill())
    } else {
      try { process.kill(-child.pid, signal) } catch (error) { if (error.code !== 'ESRCH') throw error }
    }
  }
  process.on('SIGINT', stop)
  process.on('SIGTERM', stop)
  try {
    await lock.writeFile(`${process.pid}\n`)
    await ensureFixture(paths.directory, paths.fixture)
    server = await buildFrontend({ outdir: paths.dist, watch: true, port: 0 })
    const { default: tauri } = await import('../src-tauri/tauri.conf.json', { with: { type: 'json' } })
    const configPath = join(paths.directory, 'tauri.dev.json')
    await writeFile(configPath, JSON.stringify(isolatedConfig(paths, server.url, tauri.app.windows), null, 2) + '\n')
    if (interruption) return
    console.log(`隔离实例 ${name} (${paths.identifier})\n开发地址 ${server.url}\n应用数据 ${paths.data}\n测试项目 ${paths.fixture}`)

    const env = { ...process.env, CARGO_TARGET_DIR: paths.target, CARGO_BUILD_BUILD_DIR: paths.target }
    if (!env.CI) {
      env.RUSTUP_DIST_SERVER ||= 'https://rsproxy.cn'
      env.RUSTUP_UPDATE_ROOT ||= 'https://rsproxy.cn/rustup'
    }
    if (windowsHost) env.WEBVIEW2_USER_DATA_FOLDER = paths.webview
    child = spawn(process.execPath, ['node_modules/@tauri-apps/cli/tauri.js', 'dev', '--no-dev-server', '--config', configPath], {
      env, stdio: 'inherit', detached: !windowsHost
    })
    const [code, signal] = await once(child, 'exit')
    if (!interruption) process.exitCode = code ?? (signal === 'SIGINT' ? 130 : 1)
  } finally {
    try {
      await server?.dispose()
    } finally {
      await lock.close()
      await rm(lockPath)
      process.off('SIGINT', stop)
      process.off('SIGTERM', stop)
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { values } = parseArgs({ options: { name: { type: 'string', default: 'default' } } })
  await launch(values.name)
}
