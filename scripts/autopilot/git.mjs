import { isUtf8 } from 'node:buffer'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  cpSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

const gitEnvironment = { ...process.env }
const localVariables = execFileSync('git', ['rev-parse', '--local-env-vars'], { encoding: 'utf8' })
for (const key of localVariables.trim().split(/\s+/)) delete gitEnvironment[key]

const rawAttributes = '* -text -crlf -filter -ident -working-tree-encoding\n'
const diffOptions = ['--binary', '--full-index', '--no-renames', '--no-color', '--no-relative',
  '--no-ext-diff', '--no-textconv', '--src-prefix=a/', '--dst-prefix=b/']

function git(cwd, args, input) {
  return execFileSync('git', args, {
    cwd, input, env: gitEnvironment, windowsHide: true, maxBuffer: 128 * 1024 * 1024,
    stdio: ['pipe', 'pipe', 'pipe']
  })
}

function head(cwd) {
  return git(cwd, ['rev-parse', 'HEAD']).toString().trim()
}

function prepare(cwd) {
  git(cwd, ['config', '--local', 'core.autocrlf', 'false'])
  git(cwd, ['config', '--local', 'core.hooksPath', join(cwd, '.git', 'hooks')])
  git(cwd, ['config', '--local', 'ply2.autopilot', 'true'])
  mkdirSync(join(cwd, '.git', 'info'), { recursive: true })
  writeFileSync(join(cwd, '.git', 'info', 'attributes'), rawAttributes)
}

function commitStaged(cwd, message) {
  git(cwd, ['-c', 'user.name=Ply2', '-c', 'user.email=autopilot@ply2.invalid',
    'commit', '--quiet', '--allow-empty', '--no-gpg-sign', '-m', message])
  return head(cwd)
}

function fileStat(path) {
  try { return lstatSync(path) } catch (error) {
    if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error
    return undefined
  }
}

export function snapshot(root, dest) {
  const files = git(root, ['ls-files', '-z', '--cached', '--others', '--exclude-standard'])
    .toString().split('\0').filter(Boolean)
  mkdirSync(dest, { recursive: true })
  if (readdirSync(dest).length) throw new Error(`快照目录须为空：${dest}`)
  for (const path of new Set(files)) {
    if (path.split('/').some(part => ['.git', 'node_modules'].includes(part.toLowerCase()))) continue
    const from = join(root, path)
    const stat = fileStat(from)
    if (!stat?.isFile() && !stat?.isSymbolicLink()) continue
    const to = join(dest, path)
    mkdirSync(dirname(to), { recursive: true })
    cpSync(from, to, { verbatimSymlinks: true })
  }
  git(dest, ['init', '--quiet', '--initial-branch=main', '--template='])
  prepare(dest)
  // The source's index and ignore rules already decided which files to include.
  git(dest, ['add', '--force', '--all'])
  return commitStaged(dest, 'Autopilot baseline')
}

export function fork(source, dest) {
  source = resolve(source)
  dest = resolve(dest)
  mkdirSync(dirname(dest), { recursive: true })
  git(dirname(dest), ['clone', '--quiet', '--no-checkout', '--no-hardlinks', '--template=', '--', source, dest])
  prepare(dest)
  git(dest, ['reset', '--hard', 'HEAD'])
  return head(dest)
}

export function commit(cwd, message) {
  const root = git(cwd, ['rev-parse', '--show-toplevel']).toString().trim()
  if (realpathSync.native(cwd) !== realpathSync.native(root)) {
    throw new Error(`只能在独立的自动研发仓库中提交：${cwd}`)
  }
  git(cwd, ['config', '--local', '--get-regexp', '^ply2\\.autopilot$', '^true$'])
  git(cwd, ['add', '--all'])
  return commitStaged(cwd, message)
}

function patchSections(patch) {
  return patch.split(/(?=^diff --git )/mu).filter(Boolean)
}

export function diff(cwd, base) {
  base = git(cwd, ['rev-parse', '--verify', '--end-of-options', `${base}^{commit}`]).toString().trim()
  const range = [base, 'HEAD', '--']
  let bytes = git(cwd, ['diff', ...diffOptions, ...range])
  if (!isUtf8(bytes)) {
    // Git may emit non-UTF-8 text inline. A binary patch keeps this API lossless.
    const attributes = join(cwd, '.git', 'info', 'attributes')
    const previous = readFileSync(attributes)
    try {
      writeFileSync(attributes, Buffer.concat([previous, Buffer.from('\n* -diff\n')]))
      bytes = git(cwd, ['diff', ...diffOptions, ...range])
    } finally { writeFileSync(attributes, previous) }
  }
  const patch = bytes.toString()
  const sections = patchSections(patch)
  if (sections.every(section => /^index /mu.test(section))) return patch

  // Git omits blob IDs for mode-only changes. Include them for the conflict check.
  const raw = git(cwd, ['diff', '--raw', '-z', '--no-abbrev', '--no-renames', '--no-relative', ...range])
    .toString().split('\0')
  return sections.map((section, index) => {
    if (/^index /mu.test(section)) return section
    const [, , , before, after] = raw[index * 2].split(' ')
    return section + `index ${before}..${after}\n`
  }).join('')
}

function preimageMatches(file, expected) {
  const stat = fileStat(file)
  if (/^0+$/u.test(expected)) return !stat
  if (!stat?.isFile() && !stat?.isSymbolicLink()) return false
  const bytes = stat.isSymbolicLink() ? readlinkSync(file, { encoding: 'buffer' }) : readFileSync(file)
  const hash = createHash(expected.length === 64 ? 'sha256' : 'sha1')
  return hash.update(`blob ${bytes.length}\0`).update(bytes).digest('hex') === expected
}

export function integrate(root, patch) {
  if (!patch) return
  // The snapshot is byte-based. Apply with the same attributes and a separate Git directory.
  const metadata = mkdtempSync(join(tmpdir(), 'ply2-autopilot-apply-'))
  try {
    git(metadata, ['init', '--quiet', '--template='])
    prepare(metadata)
    const args = [`--git-dir=${join(metadata, '.git')}`, `--work-tree=${resolve(root)}`,
      'apply', '--binary', '--whitespace=nowarn']
    // Ask Git to check paths and the whole patch before reading any preimages.
    git(root, [...args, '--check', '-'], patch)
    const paths = git(root, [...args, '--numstat', '-z', '-'], patch).toString().split('\0').filter(Boolean)
    const sections = patchSections(patch)
    if (paths.length !== sections.length) throw new Error('补丁文件列表不完整。')
    for (const [index, path] of paths.entries()) {
      const file = path.replace(/^[^\t]*\t[^\t]*\t/u, '')
      const expected = /^index ([0-9a-f]{40}|[0-9a-f]{64})\.\.[0-9a-f]+/mu.exec(sections[index])?.[1]
      if (!expected || !preimageMatches(join(root, file), expected)) {
        throw new Error(`工作区文件已更改，未应用补丁：${file}`)
      }
    }
    git(root, [...args, '-'], patch)
  } finally {
    rmSync(metadata, { recursive: true, force: true })
  }
}
