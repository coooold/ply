import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { ensureFixture, isolatedConfig, isolatedPaths } from '../scripts/isolated.mjs'

test('isolated names and worktrees have independent app identifiers, profiles and artifacts', () => {
  const root = join(tmpdir(), 'ply2 development')
  const first = isolatedPaths(root, 'first')
  const second = isolatedPaths(root, 'second')
  const worktree = isolatedPaths(join(root, 'worktree'), 'first')
  assert.deepEqual(first, isolatedPaths(root, 'first'))
  assert.equal(new Set([first.identifier, second.identifier, worktree.identifier]).size, 3)
  assert.equal(new Set([first.target, second.target, worktree.target]).size, 3)
  assert.equal(new Set([first.webview, second.webview, worktree.webview]).size, 3)
  assert.throws(() => isolatedPaths(root, '../../escape'), /实例名/)

  const url = 'http://127.0.0.1:51744'
  const config = isolatedConfig(first, url, [{ label: 'main', title: 'Ply2', width: 1280 }])
  assert.deepEqual(config.build, { beforeDevCommand: null, devUrl: url })
  assert.equal(config.app.appDirectoriesOverride.data, first.data)
  assert.equal(config.app.appDirectoriesOverride.localData, first.webview)
  assert.equal(config.app.windows[0].width, 1280)
})

test('the isolated project is a Git fixture and reopening preserves local changes', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'ply2-fixture-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const fixture = join(directory, 'project')
  await ensureFixture(directory, fixture)
  const git = (...args) => execFileSync('git', args, { cwd: fixture, encoding: 'utf8' }).trim()
  assert.equal(git('branch', '--show-current'), 'main')
  assert.equal(git('status', '--short'), '')
  const env = { ...process.env }
  delete env.NODE_TEST_CONTEXT
  assert.match(execFileSync(process.execPath, ['--test'], { cwd: fixture, env, encoding: 'utf8' }), /fixture value/)
  const head = git('rev-parse', 'HEAD')
  const file = join(fixture, 'value.mjs')
  await writeFile(file, 'export const value = 2;\n')
  await ensureFixture(directory, fixture)
  assert.equal(await readFile(file, 'utf8'), 'export const value = 2;\n')
  assert.equal(git('rev-parse', 'HEAD'), head)
  assert.match(git('status', '--short'), /M value.mjs/)
})
