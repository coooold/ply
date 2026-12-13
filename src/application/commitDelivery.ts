import {requestHandoffPath,requestPlanFile,requestPlanPath,requestPlanReferences} from '../domain/planFiles.ts'
import {done,type Request,type Task,type TaskChange} from '../domain/workflow.ts'
import type {FileChange} from '../platform/taskChanges.ts'
import {handoffText} from './agentHandoff.ts'

type RecordedChange={task:Task,file:TaskChange}

function acceptedChanges(file:FileChange,records:RecordedChange[]){
  if(!file.beforeVersion&&file.status!=='added'||!file.afterVersion&&file.status!=='deleted')return false
  // A later task may continue an earlier task's accepted edit to the same file.
  // Every change must connect Git's base to the exact file we are about to commit.
  const remaining=new Set(records)
  let version=file.beforeVersion
  let content=file.before
  while(remaining.size){
    const next=[...remaining].filter(({file:change})=>change.beforeVersion===version&&change.before===content)
    if(next.length!==1)return false
    const record=next[0],change=record.file
    if(change.branch!==file.branch||change.head!==file.head||change.baseVersion!==file.beforeVersion)return false
    remaining.delete(record)
    version=change.afterVersion
    content=change.after
  }
  return version===file.afterVersion&&content===file.after
}

export function deliverySelection(request:Request,root:string,branch:string,head:string,files:FileChange[]){
  const plans=new Map((requestPlanReferences(request)??[]).flatMap(({document,path})=>{
    const {source,task}=requestPlanFile(request,document)!
    return requestPlanPath(request,path)?.root===root?[[path,{source,task}] as const]:[]
  }))
  const pending=new Map<string,RecordedChange[]>()
  for(const task of request.tasks.filter(done))for(const file of task.changes??[]){
    if(file.commit||file.root!==root)continue
    const records=pending.get(file.path)??[]
    records.push({task,file})
    pending.set(file.path,records)
  }
  const sources=new Map<Task,string[]>()
  const handoff=requestHandoffPath(request)
  const selected=files.map(file=>{
    const {path}=file
    if(file.root!==root||file.branch!==branch||file.head!==head)throw Error(`${path} 的 Git 分支或版本已变化，请核对需求分支。`)
    const records=pending.get(path)
    const plan=plans.get(path)
    if(plan&&file.status!=='deleted'&&!file.binary&&file.after===plan.source.text){
      sources.set(plan.task,[...sources.get(plan.task)??[],path])
    }else if(handoff?.root===root&&handoff.path===path&&file.status!=='deleted'&&!file.binary&&file.after===handoffText(request)){
      return {file,records:[]}
    }else if(!records)throw Error(`${path} 不属于当前需求的已验收变更，请先处理该文件。`)
    if(records&&!acceptedChanges(file,records))throw Error(`${path} 包含与已验收版本不一致的改动，请核对任务变更。`)
    pending.delete(path)
    return {file,records:records??[]}
  })
  if(pending.size)throw Error(`${pending.keys().next().value} 的已验收改动已不在工作区，请核对任务变更。`)
  return {selected,sources}
}

export function recordDeliveryCommit(selection:ReturnType<typeof deliverySelection>,root:string,hash:string,message:string){
  const paths=new Map(selection.sources)
  const at=new Date().toISOString()
  for(const {file,records} of selection.selected)for(const record of records){
    record.file.commit=hash
    paths.set(record.task,[...new Set([...paths.get(record.task)??[],file.path])])
  }
  for(const [task,files] of paths)(task.changeCommits??=[]).push({root,hash,paths:files,message,at})
}
