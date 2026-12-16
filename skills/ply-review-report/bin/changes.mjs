import {execFileSync} from 'node:child_process'

const patchOptions = [
  '--patch', '--no-ext-diff', '--no-textconv', '--no-color', '--no-relative',
  '--submodule=short', '--src-prefix=a/', '--dst-prefix=b/', '-U3',
]

function git(cwd, args, allowDifference = false) {
  try {
    return execFileSync('git', args, {
      cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'],
    })
  } catch (error) {
    // git diff --no-index reports a successful comparison with differences as exit 1.
    if (allowDifference && error.status === 1 && error.stdout.startsWith('diff --git ')) return error.stdout
    throw error
  }
}

/** Compare the target's merge base with HEAD against the current working tree. */
export function changes(root, base, paths) {
  const selected = paths == null ? null : new Set(paths)
  if (selected?.size === 0) return []
  const includes = path => selected === null || selected.has(path)
  const revision = git(root, ['rev-parse', '--verify', '--end-of-options', `${base}^{commit}`]).trim()
  const mergeBase = git(root, ['merge-base', revision, 'HEAD']).trim()
  const tracked = git(root, ['diff', '--find-renames', '--raw', '-z', ...patchOptions, mergeBase, '--'])
  const result = []

  if (tracked) {
    // Git emits the NUL-separated raw inventory before the patches, in the same order.
    const boundary = tracked.indexOf('\0\0')
    if (boundary < 0) throw new Error('无法分离 Git 差异清单和补丁')
    const fields = tracked.slice(0, boundary).split('\0')
    const patches = tracked.slice(boundary + 2).split(/\n(?=diff --git )/)
    let patchIndex = 0
    for (let i = 0; i < fields.length;) {
      const status = fields[i++].split(' ').at(-1)[0]
      let path = fields[i++]
      let oldPath
      if (status === 'R' || status === 'C') {
        oldPath = path
        path = fields[i++]
      }
      // A type change has one deletion patch and one addition patch for the same entry.
      const count = status === 'T' ? 2 : 1
      const end = patchIndex + count
      const patch = patches.slice(patchIndex, end).join('\n') + (end < patches.length ? '\n' : '')
      patchIndex = end
      if (includes(path) || (oldPath !== undefined && includes(oldPath))) {
        result.push(oldPath === undefined ? {path, status, patch} : {path, oldPath, status, patch})
      }
    }
    if (patchIndex !== patches.length) throw new Error('Git 差异清单与补丁数量不一致')
  }

  const untracked = git(root, ['ls-files', '--others', '--exclude-standard', '-z', '--'])
  for (const path of untracked.split('\0')) {
    if (!path || !includes(path)) continue
    // `-` means stdin to --no-index even after the option separator.
    const file = path === '-' ? './-' : path
    const patch = git(root, ['diff', '--no-index', ...patchOptions, '--', '/dev/null', file], true)
    result.push({path, status: 'A', patch})
  }
  return result
}
