import {readdirSync} from 'node:fs'
import {execFileSync} from 'node:child_process'
import {join} from 'node:path'

// Top-level .mjs files are executable tests. Shared helpers belong in subdirectories.
export function browserSuites(cwd='.') {
  return readdirSync(join(cwd,'tests')).filter(name =>
    name.endsWith('.mjs') && !name.endsWith('.test.mjs') && name !== 'desktop-fixture.mjs'
  ).map(name => name.slice(0,-4)).sort()
}

export const areas = {
  editor: {
    matches: /^(editor|code-editor|markdown|file-tree|global-search)/,
    paths: /^src\/(domain\/(documents|localNavigation|structure|symbols|search)|ui\/(CodeEditor|Editor|Markdown|editor|markdown|code-editor|GlobalSearch|global-search|useSearch)|searchWorker)/,
    extra: ['layout','session-workspace','parallel-plans','ui'],
    scenarios: ['large-file-tree','editor-unsaved','editor-save-conflict','workspace-restore']
  },
  requirements: {
    matches: /^(requirements|request-flow|parallel-plans|task-|chat-|projects-|auto-|automation|repair-resume)/,
    paths: /^src\/(domain\/(auto|flow|plan|request|requirements|task|conversation|chat)|ui\/(Chat|chat|Delivery|RunControls|NewRequest|Task|task|useAutoMerge|useChat|usePlanning|sessionActions)|application\/commitDelivery|platform\/(planStorage|taskChanges|autoTests))/,
    extra: ['layout','session-workspace','bridge','ui'],
    scenarios: ['agent-running','agent-failed','requirement-paused','dependency-blocked','multiple-projects']
  },
  workspace: {
    matches: /^(preferences|projects-|local-projects|extensions|languages|session-workspace|file-tree|global-search)/,
    paths: /^src\/(ui\/(Settings|Project|Extensions|Language|useProjects)|domain\/(directories|extensions|explorer)|platform\/gitFlow)/,
    extra: ['bridge','parallel-plans','ui','layout','editor-tabs'],
    scenarios: ['empty-workspace','multiple-projects','workspace-restore','editor-save-conflict','large-file-tree']
  }
}

const git = args => execFileSync('git',args,{encoding:'utf8',maxBuffer:16*1024*1024}).trimEnd()

export function changedPaths(base) {
  const untracked = git(['ls-files','-z','--others','--exclude-standard']).split('\0').filter(Boolean)
  const diff = ref => git(['diff','--no-renames','--name-only','-z',ref,'--']).split('\0').filter(Boolean)
  const paths = [...diff(base ? git(['merge-base',base,'HEAD']) : 'HEAD'),...untracked]
  if (paths.length || base) return paths
  return git(['diff-tree','--root','--no-commit-id','--first-parent','-r','-m','--name-only','-z','HEAD'])
    .split('\0').filter(Boolean)
}

export function chooseSuites(target,paths,available,scenarios) {
  const ui = new Set(), selected = new Set()
  let native = false, shell = false
  function include(area) {
    for (const id of available) if (area.matches.test(id) || area.extra.includes(id)) ui.add(id)
    for (const id of area.scenarios) selected.add(id)
  }
  function full() {
    native = shell = true
    available.forEach(id => ui.add(id))
    scenarios.forEach(id => selected.add(id))
  }
  if (target === 'all' || target === 'deliver') full()
  else if (target === 'ui') available.forEach(id => ui.add(id))
  else if (target === 'smoke') {
    for (const id of ['ui','session-workspace','request-flow-ui','global-search']) ui.add(id)
    for (const id of ['editor-save-conflict','workspace-restore','dependency-blocked']) selected.add(id)
  } else if (target === 'changed') {
    if (!paths.length) full()
    for (const file of paths) {
      if (/^(docs\/|\.agents\/|.*\.md$)/.test(file) && !file.startsWith('skills/')) continue
      if (file.startsWith('native/') || file.startsWith('src-tauri/')) { full(); break }
      const suite = /^tests\/([^/]+)\.mjs$/.exec(file)?.[1]
      if (available.includes(suite)) { ui.add(suite); continue }
      const areasForFile = Object.values(areas).filter(area => area.paths.test(file))
      if (!areasForFile.length) { full(); break }
      areasForFile.forEach(include)
    }
  } else if (Object.hasOwn(areas,target)) include(areas[target])
  else if (target === 'native') native = shell = true
  else if (target === 'scenarios') scenarios.forEach(id => selected.add(id))
  else if (target.startsWith('scenario/') && scenarios.includes(target.slice(9))) selected.add(target.slice(9))
  else if (target.startsWith('ui/') && available.includes(target.slice(3))) ui.add(target.slice(3))
  else if (target !== 'check') throw Error('未知验证目标 '+target+'，用 npm run verify -- --list 查看可用项')
  return {ui:[...ui],scenarios:[...selected],native,shell}
}
