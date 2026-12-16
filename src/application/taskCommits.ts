import {projectsBusy,requestScope} from '../domain/directories.ts'
import {rootsOf,targets} from '../domain/taskRuns.ts'
import {label,type Request,type Task,type TaskChange,type TaskChangeCommit,type Thread,type Workspace} from '../domain/workflow.ts'
import {commitFiles,snapshot,type FileChange} from '../platform/taskChanges.ts'

type ProjectRoot={root:string,name:string,projectRoot:string}
type Host={
  w:Workspace
  running:readonly {channel:Thread,roots?:string[]}[]
  edit:(fn:()=>void)=>boolean
  loadProject?:(root:string,force?:boolean)=>Promise<void>
}

export type TaskCommitSkipReason='outside_scope'|'other_task'|'missing_change'|'branch_changed'|'earlier_changes'|'changed_since_review'
export type TaskCommitResult={
  commits:TaskChangeCommit[]
  skipped:{root:string,path:string,reason:TaskCommitSkipReason}[]
  errors:{root?:string,project?:string,message:string}[]
}

export const fileKey=({root,path}:Pick<FileChange,'root'|'path'>)=>JSON.stringify([root,path])
export const latestTaskChanges=(task:Task)=>[...new Map(task.changes?.map(file=>[fileKey(file),file])).values()]

function scopedRoots(request:Request,task:Task):ProjectRoot[]{
  return requestScope(request).flatMap(project=>{
    if(!project.root||task.scopedProject&&project.name!==task.project)return []
    const workspace=request.gitFlow?.workspaces.find(ws=>ws.workspaceRoot===project.root||ws.projectRoot===project.root)
    return [{root:workspace?.workspaceRoot??project.root,projectRoot:workspace?.projectRoot??project.root,name:project.name}]
  })
}

export function projectRoots(request:Request,task:Task):ProjectRoot[]{
  const projects=scopedRoots(request,task)
  for(const root of [...(task.root?[task.root]:[]),...(task.changes??[]).map(file=>file.root)]){
    if(!projects.some(project=>project.root===root||project.projectRoot===root))
      projects.push({root,projectRoot:root,name:root.split(/[\\/]/).at(-1)||task.project})
  }
  return projects
}

export function matches(current:FileChange,tracked:TaskChange){
  return current.before===tracked.base&&current.after===tracked.after&&
    Boolean(current.binary)===Boolean(tracked.binary)&&
    (current.status==='deleted')===(tracked.status==='deleted')&&
    (!tracked.branch||current.branch===tracked.branch)&&
    (tracked.baseVersion===undefined||current.beforeVersion===tracked.baseVersion)&&
    (tracked.afterVersion===undefined||current.afterVersion===tracked.afterVersion)
}

export function groupFiles<T extends Pick<FileChange,'root'>>(files:T[]){
  const groups=new Map<string,T[]>()
  for(const file of files){
    const group=groups.get(file.root)
    if(group)group.push(file)
    else groups.set(file.root,[file])
  }
  return [...groups]
}

function commitSkip(tracked:TaskChange,live:FileChange,branch?:string):TaskCommitSkipReason|undefined{
  if(!live.branch||tracked.branch&&tracked.branch!==live.branch||branch&&live.branch!=='refs/heads/'+branch)
    return 'branch_changed'
  // Detect pre-existing edits from the task's own starting point, independent of the current disk contents.
  const mixed=tracked.beforeVersion!==undefined&&tracked.baseVersion!==undefined
    ?tracked.beforeVersion!==tracked.baseVersion
    :tracked.base!==undefined&&tracked.before!==tracked.base
  if(mixed)return 'earlier_changes'
}

// Two reviewed edits may have landed in order before the first acceptance.
// Commit only the exact, unfiltered text at the shared boundary. The native
// command checks both the live file and the blob it stages for this commit.
function reviewedBoundary(first:TaskChange,next:TaskChange,live:FileChange){
  if(first.binary||next.binary||live.binary||[first,next,live].some(f=>f.status!=='modified'||
    f.branch!==live.branch||f.head!==live.head))return
  if(!first.afterVersion||first.afterVersion!==next.beforeVersion||first.after!==next.before||
    first.base!==live.before||first.baseVersion!==live.beforeVersion||!matches(live,next))return
  const [mode,oid,raw]=first.afterVersion.split(':')
  if(!oid||oid!==raw||!first.baseVersion?.startsWith(mode+':'))return
  return mode+':'+oid
}

const errorMessage=(error:unknown)=>error instanceof Error?error.message:String(error)

// The caller holds the workspace operation lock from review through commit.
export async function commitTaskChanges(host:Host,request:Request,task:Task,turnId?:string,requireVersionMatch=false):Promise<TaskCommitResult>{
  const {w}=host
  const {rev,phase,talk}=task
  const flow=request.gitFlow
  const message=label(task).trim()
  const result:TaskCommitResult={commits:[],skipped:[],errors:[]}
  function checkBinding(){
    if(!w.requests.includes(request)||!request.tasks.includes(task)||task.rev!==rev||request.gitFlow!==flow||
      task.phase!==phase||task.talk!==talk||turnId&&talk.active?.turn.id!==turnId)
      throw Error('任务、阶段或版本已变化，请重新检查代码变更。')
  }
  function checkOccupancy(roots:string[]){
    const jobs=host.running.filter(job=>!turnId||job.channel!==talk)
    const overlaps=(paths:string[])=>paths.some(path=>roots.includes(path))
    if(jobs.some(job=>job.roots&&overlaps(job.roots))||projectsBusy(w,jobs.filter(job=>!job.roots),roots)||
      targets(w).some(target=>target.channel.active&&!target.channel.active.turn.control&&
        (!turnId||target.channel!==talk)&&overlaps(rootsOf(target))))
      throw Error('请等待项目中的 Agent 结束后提交。')
  }
  function skip({root,path}:TaskChange,reason:TaskCommitSkipReason){
    result.skipped.push({root,path,reason})
  }
  const projects=scopedRoots(request,task)
  const candidates=latestTaskChanges(task).filter(file=>!file.commit)
  for(const [root,items] of groupFiles(candidates)){
    const project=projects.find(project=>project.root===root)
    const workspace=flow?.workspaces.find(workspace=>workspace.workspaceRoot===root)
    if(!project){
      items.forEach(item=>skip(item,'outside_scope'))
      continue
    }
    const name=project.name
    const roots=[root,project.projectRoot]
    try{
      checkBinding()
      checkOccupancy(roots)
      const live=new Map((await snapshot(root)).map(file=>[fileKey(file),file]))
      checkBinding()
      checkOccupancy(roots)
      const latest=new Set(latestTaskChanges(task).filter(file=>!file.commit))
      const claims=w.requests.flatMap(owner=>owner.tasks.flatMap(other=>
        other===task?[]:latestTaskChanges(other).filter(change=>!change.commit&&change.root===root)
          .map(change=>({owner,other,change}))))
      const successors=new Map<TaskChange,{next:TaskChange,version:string}>()
      const inScope=scopedRoots(request,task).some(project=>project.root===root)
      const selected=items.flatMap(item=>{
        const key=fileKey(item)
        const fresh=live.get(key)
        if(!inScope){skip(item,'outside_scope');return []}
        if(!latest.has(item)||!fresh){skip(item,'missing_change');return []}
        const reason=commitSkip(item,fresh,workspace?.branch)
        const overlaps=claims.filter(({change})=>change.path===item.path)
        if(overlaps.length){
          const {owner,other,change:next}=overlaps[0]
          const version=reviewedBoundary(item,next,fresh)
          if(reason||!requireVersionMatch||owner!==request||overlaps.length!==1||!version||
            ![task,other].every(t=>t.phase==='验收'&&t.review===t.rev&&t.test===t.rev&&
              t.run?.rev===t.rev&&t.run.passed)){
            skip(item,'other_task');return []
          }
          successors.set(item,{next,version})
          return [{item,file:{...fresh,commitContent:item.after,commitVersion:item.afterVersion}}]
        }
        if(reason){skip(item,reason);return []}
        if(requireVersionMatch&&!matches(fresh,item)){skip(item,'changed_since_review');return []}
        return [{item,file:fresh}]
      })
      if(!selected.length||requireVersionMatch&&selected.length!==items.length)continue
      const hash=await commitFiles(root,message,selected.map(({file})=>file))
      const record={root,hash,message,paths:selected.map(({item})=>item.path),at:new Date().toISOString()}
      result.commits.push(record)
      if(!host.edit(()=>{
        for(const {item,file} of selected){
          const successor=successors.get(item)
          if(successor){
            const {next,version}=successor
            next.base=item.after
            next.baseVersion=next.beforeVersion=version
            next.head=hash
          }
          item.commit=hash
          item.afterVersion??=file.afterVersion
          item.branch??=file.branch
        }
        ;(task.changeCommits??=[]).push(record)
      }))throw Error(`Git 提交 ${hash} 已创建，请核对任务提交记录。`)
      await host.loadProject?.(root,true).catch(error=>{
        result.errors.push({root,project:name,message:'提交已完成，刷新失败 · '+errorMessage(error)})
      })
    }catch(error){result.errors.push({root,project:name,message:errorMessage(error)})}
  }
  return result
}
