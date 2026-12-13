import {LocalizedError} from '../i18n/messages.ts'
import {explorerPath} from './explorer.ts'
import {requestScope} from './directories.ts'
import {label,take,type Request,type DocumentPath,type Task,type Workspace,type WorkspaceDocument} from './workflow.ts'

export function sameDocument(a:DocumentPath,b:DocumentPath){
  return a.root===b.root&&(!!a.root||a.name===b.name)&&explorerPath(a.path)===explorerPath(b.path)
}

export function taskPath(task:Task,index:number,r?:Request):DocumentPath{
  return {name:task.project,root:task.root??task.copyFrom??(r?requestScope(r).find(p=>p.name===task.project)?.root:undefined),path:task.files[index].path}
}

export function documentIndex(task:Task,path:DocumentPath,r?:Request){
  return task.files.findIndex((_,i)=>sameDocument(taskPath(task,i,r),path))
}

export function checkWriter(w:Workspace,t:Task,r=w.requests[w.active]){
  const root=t.root??t.copyFrom
  const owner=(root?w.requests.flatMap(x=>x.tasks):r.tasks).find(other=>
    other!==t&&other.draft&&(root?root===(other.root??other.copyFrom):!other.root&&!other.copyFrom&&other.project===t.project))
  if(owner)throw new LocalizedError('chat.tool.writerExists', {task:label(owner)})
}

export function editDocument(w:Workspace,t:Task,doc:WorkspaceDocument){
  const r=w.requests[w.active]
  if(doc.root!==(t.root??t.copyFrom)||doc.name!==t.project)throw Error('当前任务的工作区为 '+t.project+'，其他项目仅供查阅。')
  checkWriter(w,t)
  if(t.talk.pending||r.paused)throw Error('请先恢复任务或处理待确认事项。')
  if(documentIndex(t,doc)>=0)throw Error('工作区版本已变化，请先核对当前任务的变更。')
  const index=t.files.length
  t.files.push({...doc.source,base:doc.source.text,provisional:true})
  try{
    if(!t.draft)take(r,t)
    else t.draft.push(doc.source.text)
  }catch(error){t.files.pop();throw error}
  t.tabs.push(index)
  t.view=index
}
