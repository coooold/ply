import {execFileSync} from 'node:child_process'

export const areas={
  editor:['documents','editor','local-navigation','search'],
  requirements:['auto-delivery','commit-delivery','conversation','flow-deliverables','request-flow',
    'requirements','schedule','task-checkpoints','task-runs','workflow'],
  workspace:['agent-bridge','editor','i18n','pstack','session-prompt','solo-projects']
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

export function chooseSuites(target,paths=[]) {
  if (!['check','changed','native','all','deliver'].includes(target) && !Object.hasOwn(areas,target)) {
    throw Error('未知验证目标 '+target+'，用 npm run verify -- --list 查看可用项')
  }
  const native=['native','all','deliver'].includes(target) || (target==='changed' &&
    (!paths.length || paths.some(path=>!path.endsWith('.md') || path.startsWith('skills/'))))
  return {native,shell:native}
}
