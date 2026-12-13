import {execFileSync} from 'node:child_process'
import {existsSync,readFileSync,readdirSync} from 'node:fs'
import {posix} from 'node:path'

export const areas={
  editor:['documents','editor','local-navigation','search'],
  requirements:['auto-delivery','commit-delivery','conversation','flow-deliverables','request-flow',
    'schedule','task-checkpoints','task-runs','workflow'],
  workspace:['agent-bridge','editor','i18n','solo-projects',
    'chat-conversation-experience','workspace-settings']
}

export function changedPaths(base,cwd=process.cwd()) {
  const git=args=>execFileSync('git',args,{cwd,encoding:'utf8',maxBuffer:16*1024*1024,windowsHide:true}).trimEnd()
  const untracked = git(['ls-files','-z','--others','--exclude-standard']).split('\0').filter(Boolean)
  const diff = ref => git(['diff','--no-renames','--name-only','-z',ref,'--']).split('\0').filter(Boolean)
  const ref=base ? git(['rev-parse','--verify','--end-of-options',base+'^{commit}']) : 'HEAD'
  const paths = [...new Set([...diff(ref),...untracked])]
  if (paths.length || base) return paths
  return git(['diff-tree','--root','--no-commit-id','--first-parent','-r','-m','--name-only','-z','HEAD'])
    .split('\0').filter(Boolean)
}

export const unitFiles=()=>readdirSync('tests').filter(name=>name.endsWith('.test.mjs')).sort()
  .map(name=>'tests/'+name)

function relatedTests(files,paths) {
  const imports=new Map()
  function dependencies(file) {
    if (!imports.has(file)) {
      const deps=existsSync(file) && /\.[cm]?[jt]sx?$/.test(file)
        ? [...readFileSync(file,'utf8').matchAll(/(?:\b(?:from|import)\s*|\bimport\s*\(\s*)['"]([.]{1,2}\/[^'"]+)['"]/g)]
          .map(([,path])=>posix.normalize(posix.join(posix.dirname(file),path)))
          .map(path=>[path,path+'.ts',path+'.tsx',path+'/index.ts',path+'/index.tsx'].find(
            candidate=>paths.has(candidate)||existsSync(candidate)&&posix.extname(candidate))??path)
        : []
      imports.set(file,deps)
    }
    return imports.get(file)
  }
  function visits(file,seen) {
    if (paths.has(file)) return true
    if (seen.has(file)) return false
    seen.add(file)
    return dependencies(file).some(dep=>visits(dep,seen))
  }
  return files.filter(file=>visits(file,new Set()))
}

function changedSuites(paths) {
  const docs=path=>path.endsWith('.md')&&!path.startsWith('skills/')
  const actionable=paths.filter(path=>!docs(path))
  const relevant=new Set(actionable)
  const files=unitFiles()
  const related=relatedTests(files,relevant)
  const app=actionable.some(path=>path.startsWith('src/')||path==='index.html')
  const native=actionable.some(path=>/^(?:native\/|src-tauri\/|\.cargo\/|rust-toolchain)/.test(path))
  const workflow=actionable.some(path=>path==='scripts/auto.mjs'||path.startsWith('scripts/autopilot/'))
  const known=path=>docs(path)||/^(?:src\/|src-tauri\/|native\/|tests\/[^/]+\.test\.mjs$|scripts\/autopilot\/)/.test(path)||
    ['index.html','scripts/auto.mjs'].includes(path)
  if (!paths.length||paths.some(path=>!known(path))) return {native:true,shell:true,tests:files}

  // Views and generated bindings may have no direct Node importer.
  const fallback=app&&!related.some(file=>!file.startsWith('tests/autopilot-'))
    ? files.filter(file=>!file.startsWith('tests/autopilot-')) : []
  const workflowFallback=workflow&&!related.some(file=>file.startsWith('tests/autopilot-'))
    ? files.filter(file=>file.startsWith('tests/autopilot-')) : []
  return {native,shell:native,build:app,tests:[...new Set([...related,...fallback,...workflowFallback])].sort()}
}

export function chooseSuites(target,paths=[]) {
  if (target==='quick') return {native:false,shell:false,tests:changedSuites(paths).tests}
  if (!['build','check','changed','native','all','deliver'].includes(target) && !Object.hasOwn(areas,target)) {
    throw Error('未知验证目标 '+target+'，用 npm run verify -- --list 查看可用项')
  }
  if (target==='changed') return changedSuites(paths)
  const native=['native','all','deliver'].includes(target)
  return {native,shell:native}
}
