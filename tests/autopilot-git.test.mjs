import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { commit, diff, fork, integrate, snapshot } from '../scripts/autopilot/git.mjs'

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'ply2 autopilot '))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trimEnd()
  const write = (file, contents) => writeFileSync(join(root, file), contents)
  git('init', '-q', '--template=')
  git('config', 'core.autocrlf', 'false')
  write('.gitignore', '.cache/\nnode_modules/\n*.ignored\n')
  write('.gitattributes', '*.txt text eol=lf\n')
  write('tracked with spaces.txt', 'committed\n')
  write('unrelated.txt', 'keep\n')
  write('deleted.txt', 'delete me\n')
  write('image.bin', Buffer.from([0, 255, 2]))
  git('add', '.')
  git('-c', 'user.name=Ply2 Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'Fixture')
  return { root, git, write }
}

test('the current worktree becomes an independent byte-exact baseline and a committed fork', t => {
  const { root, git, write } = fixture(t)
  const file = 'tracked with spaces.txt'
  const sourceBytes = Buffer.from('本地工作区\r\n第二行\r\n')
  write(file, 'staged\n')
  git('add', file)
  write(file, sourceBytes)
  write('未跟踪 file.txt', 'untracked\r\n')
  write('private.ignored', 'ignored\n')
  rmSync(join(root, 'deleted.txt'))
  mkdirSync(join(root, 'node_modules'))
  write('node_modules/dependency.js', 'dependency\n')
  const index = readFileSync(join(root, '.git', 'index'))
  const originalHead = git('rev-parse', 'HEAD')
  const source = join(root, '.cache', 'source project')
  const baseline = snapshot(root, source)
  assert.notEqual(baseline, originalHead)
  assert.deepEqual(readFileSync(join(source, file)), sourceBytes)
  assert.equal(readFileSync(join(source, '未跟踪 file.txt'), 'utf8'), 'untracked\r\n')
  for (const path of ['private.ignored', 'node_modules', '.cache', 'deleted.txt']) {
    assert.equal(existsSync(join(source, path)), false, path)
  }
  const candidate = join(root, '.cache', 'candidate project')
  writeFileSync(join(source, file), 'dirty candidate\n')
  assert.equal(fork(source, candidate), baseline)
  assert.deepEqual(readFileSync(join(candidate, file)), sourceBytes)
  assert.notEqual(commit(candidate, 'Empty candidate'), baseline)
  assert.equal(git('rev-parse', 'HEAD'), originalHead)
  assert.deepEqual(readFileSync(join(root, '.git', 'index')), index)
})

test('integration carries only candidate changes into an unstaged worktree', t => {
  const { root, git, write } = fixture(t)
  const file = 'tracked with spaces.txt'
  const oldBytes = Buffer.from('本地内容\r\n保留这一行\r\n')
  const newBytes = Buffer.from('修改后的内容\r\n保留这一行\r\n')
  write(file, 'staged before autopilot\n')
  git('add', file)
  write(file, oldBytes)
  write('备注 file.txt', 'untracked\r\n')
  write('extended.bin', Buffer.from([233, 234, 10]))
  const index = readFileSync(join(root, '.git', 'index'))
  const source = join(root, '.cache', 'source')
  const baseline = snapshot(root, source)
  const candidate = join(root, '.cache', 'candidate')
  fork(source, candidate)
  write('unrelated.txt', 'unrelated concurrent change\n')
  writeFileSync(join(candidate, file), newBytes)
  writeFileSync(join(candidate, 'new file.txt'), 'created\r\n')
  writeFileSync(join(candidate, '备注 file.txt'), 'edited untracked\r\n')
  rmSync(join(candidate, 'deleted.txt'))
  const newBinary = Buffer.from([0, 254, 1, 3, 128])
  writeFileSync(join(candidate, 'image.bin'), newBinary)
  const first = commit(candidate, 'Candidate changes')
  const patch = diff(candidate, baseline)
  assert.match(patch, /GIT binary patch/u)
  assert.match(patch, /\+修改后的内容\r\n/u)
  integrate(root, patch)
  assert.deepEqual(readFileSync(join(root, file)), newBytes)
  assert.equal(readFileSync(join(root, 'unrelated.txt'), 'utf8'), 'unrelated concurrent change\n')
  assert.equal(readFileSync(join(root, 'new file.txt'), 'utf8'), 'created\r\n')
  assert.equal(readFileSync(join(root, '备注 file.txt'), 'utf8'), 'edited untracked\r\n')
  assert.equal(existsSync(join(root, 'deleted.txt')), false)
  assert.deepEqual(readFileSync(join(root, 'image.bin')), newBinary)
  const extended = Buffer.from([233, 245, 10])
  writeFileSync(join(candidate, 'extended.bin'), extended)
  commit(candidate, 'Edit a non-UTF-8 file')
  integrate(root, diff(candidate, first))
  assert.deepEqual(readFileSync(join(root, 'extended.bin')), extended)
  assert.deepEqual(readFileSync(join(root, '.git', 'index')), index)
  assert.equal(git('diff', '--cached', '--name-only'), file)
})

test('a concurrent change outside a candidate hunk prevents applying any part of the patch', t => {
  const { root, write } = fixture(t)
  const file = 'tracked with spaces.txt'
  const tail = Array.from({ length: 12 }, (_, index) => `line ${index}`).join('\n')
  write(file, `original\n${tail}\nlocal\n`)
  const candidate = join(root, '.cache', 'candidate')
  const baseline = snapshot(root, candidate)
  writeFileSync(join(candidate, file), `candidate\n${tail}\nlocal\n`)
  writeFileSync(join(candidate, 'new.txt'), 'unapplied\n')
  commit(candidate, 'Candidate changes')
  write(file, `original\n${tail}\nconcurrent local edit\n`)
  assert.throws(() => integrate(root, diff(candidate, baseline)), /工作区文件已更改/u)
  assert.equal(readFileSync(join(root, file), 'utf8'), `original\n${tail}\nconcurrent local edit\n`)
  assert.equal(existsSync(join(root, 'new.txt')), false)
})
