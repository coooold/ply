import {execFileSync} from 'node:child_process'
import {existsSync,readFileSync,readdirSync} from 'node:fs'
import {posix} from 'node:path'

export const areas={
  editor:['documents','editor','local-navigation','plan-preview','search'],
  requirements:['auto-delivery','ongoing-delivery','commit-delivery','conversation','flow-deliverables','request-flow',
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
  if (!paths.size) return []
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

const appPath=path=>path.startsWith('src/')||path==='index.html'
const css=path=>appPath(path)&&path.endsWith('.css')
const locale=path=>/^src\/i18n\/locales\/[^/]+\/[^/]+\.json$/.test(path)
const chat=path=>/^src\/(?:ui\/(?:Chat|chat[-.]|useChat|conversationTools\.ts$)|domain\/chat)/.test(path)
const entry=path=>path==='src/main.tsx'||path==='index.html'
const bridge=path=>/^(?:src\/platform\/persistence\.ts$|src-tauri\/src\/(?:main|storage|workflow|pstack)\.rs$|native\/src\/agent(?:\/|\.rs$))/.test(path)
const nativePath=path=>/^(?:native\/|src-tauri\/|\.cargo\/|rust-toolchain)/.test(path)
const workflowPath=path=>path==='scripts/auto.mjs'||path.startsWith('scripts/autopilot/')
const validationPath=path=>/^scripts\/(?:validation\/|(?:cache|verify)\.mjs$)/.test(path)
const buildPath=path=>path==='scripts/build.mjs'
const isolatedPath=path=>path==='scripts/isolated.mjs'
const chatTests=files=>files.filter(file=>/^tests\/(?:chat-.*|conversation)\.test\.mjs$/.test(file))

function changedSuites(paths,{snapshot=false}={}) {
  const docs=path=>path.endsWith('.md')&&!path.startsWith('skills/')
  const actionable=paths.filter(path=>!docs(path))
  const files=unitFiles()
  const known=path=>appPath(path)||nativePath(path)||workflowPath(path)||validationPath(path)||buildPath(path)||
    isolatedPath(path)||/^tests\/[^/]+\.test\.mjs$/.test(path)
  if ((!paths.length&&!snapshot)||actionable.some(path=>!known(path))) return {native:true,shell:true,tests:files}

  // Styles and message catalogs have build/feature checks instead of following
  // every consumer through the shared React layout or i18n provider.
  const relevant=actionable.filter(path=>!css(path)&&!locale(path))
  const tests=new Set(relatedTests(files,new Set(relevant)))
  const add=(...names)=>names.forEach(name=>tests.add('tests/'+name+'.test.mjs'))
  if (actionable.some(locale)) add('i18n')
  if (actionable.some(path=>locale(path)&&path.endsWith('/settings.json'))) add('workspace-settings','agent-tools-settings')
  if (actionable.some(path=>!css(path)&&chat(path)||locale(path)&&path.endsWith('/chat.json'))) {
    for (const file of chatTests(files)) tests.add(file)
  }
  if (actionable.some(path=>css(path)&&(chat(path)||path==='src/style.css'||path==='src/ui/workspace-layout.css'))) {
    add(files.includes('tests/chat-composer-compact-layout.test.mjs')?'chat-composer-compact-layout':'chat-composer-projects')
  }
  if (actionable.some(entry)||actionable.some(isolatedPath)) add('startup-workspace','workspace-settings')
  if (actionable.some(validationPath)) add('validation')
  if (actionable.some(bridge)) add('agent-bridge','conversation','chat-turn-feedback','workflow','workspace-settings')

  // Unmapped app views and workflow scripts may have no direct Node importer.
  const unmappedApp=relevant.filter(path=>appPath(path)&&!chat(path)&&!entry(path)&&!bridge(path))
  if (unmappedApp.length&&!relatedTests(files,new Set(unmappedApp)).length) {
    for (const file of files.filter(file=>!file.startsWith('tests/autopilot-'))) tests.add(file)
  }
  const workflow=relevant.filter(workflowPath)
  if (workflow.length&&(workflow.includes('scripts/autopilot/protocol.mjs')||
    !relatedTests(files,new Set(workflow)).some(file=>file.startsWith('tests/autopilot-')))) {
    for (const file of files.filter(file=>file.startsWith('tests/autopilot-'))) tests.add(file)
  }
  const native=actionable.some(path=>nativePath(path)||bridge(path))
  return {native,shell:native,build:actionable.some(path=>appPath(path)||buildPath(path)),tests:files.filter(file=>tests.has(file))}
}

export function chooseSuites(target,paths=[],options) {
  if (target==='quick') return {native:false,shell:false,tests:changedSuites(paths,options).tests}
  if (!['build','check','changed','native','all','deliver'].includes(target) && !Object.hasOwn(areas,target)) {
    throw Error('未知验证目标 '+target+'，用 npm run verify -- --list 查看可用项')
  }
  if (target==='changed') return changedSuites(paths,options)
  const native=['native','all','deliver'].includes(target)
  return {native,shell:native}
}
