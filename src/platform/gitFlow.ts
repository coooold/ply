import type {GitFlow,GitMergeConflict,GitMode,GitWorkspace,Request,Workspace} from '../domain/workflow.ts'
import type {Association} from '../domain/requirements.ts'
import {flush,invoke} from './persistence'
import {projectsBusy,requestThreads} from '../domain/directories.ts'

export const workflowNames={default:'默认分支',branch:'独立分支',worktree:'独立 Worktree'}

function hasDrafts(w:Workspace,roots:string[]){
  const affected=(root?:string)=>!!root&&roots.includes(root)
  const tasks=w.requests.flatMap(r=>r.tasks)
  const editors=[w.editor,...w.chats.map(c=>c.editor),...w.requests.flatMap(r=>[r.editor,...requestThreads(r).map(c=>c.editor)])]
  return tasks.some(t=>affected(t.root)&&(t.draft||t.talk.pending))||
    editors.some(e=>e?.tabs.some(tab=>affected(tab.root)&&tab.draft!==undefined))
}

export function checkDrafts(w:Workspace,roots:string[]){
  if(hasDrafts(w,roots))throw Error('项目中还有未保存的修改，请先保存或关闭相关草稿。')
}

export async function prepareGitFlow(w:Workspace,selection:Association[],mode:GitMode,merge:boolean,running:{channel:Request['talk']}[]):Promise<GitFlow>{
  const id=crypto.randomUUID()
  const roots=selection.map(p=>p.root!)
  const switchBlockers:Record<string,'agent'|'draft'>={}
  if(mode!=='worktree')for(const root of roots){
    if(projectsBusy(w,running,[root]))switchBlockers[root]='agent'
    else if(hasDrafts(w,[root]))switchBlockers[root]='draft'
  }
  await flush()
  const workspaces=await invoke<GitWorkspace[]>('prepare_git_flow',{id,mode,roots,switchBlockers})
  return {id,mode,workspaces,merge:mode!=='default'&&merge,...(mode==='branch'&&merge?{autoMerge:true}:{})}
}

export async function verifyGitFlow(r:Request){
  if(!r.gitFlow)return
  await invoke('verify_git_flow',{workspaces:r.gitFlow.workspaces})
}

export async function changeGitFlow(w:Workspace,flow:GitFlow,action:'activate'|'merge'|'keep'){
  const {id,workspaces}=flow
  checkDrafts(w,workspaces.flatMap(ws=>[ws.workspaceRoot,ws.projectRoot]))
  await flush()
  if(action==='activate')await invoke('activate_git_flow',{id,workspaces})
  else await invoke('finish_git_flow',{id,workspaces,merge:action==='merge'})
}

export async function autoMergeGitFlow(w:Workspace,flow:GitFlow,expectedHeads?:string[]){
  const {id,workspaces}=flow
  checkDrafts(w,workspaces.flatMap(ws=>[ws.workspaceRoot,ws.projectRoot]))
  await flush()
  return invoke<{status:'merged'}|{status:'conflict',conflicts:GitMergeConflict[]}>('auto_merge_git_flow',{id,workspaces,expectedHeads})
}
