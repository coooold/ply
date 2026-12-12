import type {GitChange, Project} from '../platform/projects'
import {requestScope} from './directories.ts'
import {requestPlanPath} from './planFiles.ts'
import type {Request, SavedProject, ChatProject, WorkspaceDocument, Task, Workspace} from './workflow.ts'

type ExplorerFile = {kind: 'file', name: string, path: string, projectPath?: string, change?: GitChange}
type ExplorerDirectory = {kind: 'directory', name: string, path: string, children: ExplorerNode[], changed: number}
export type ExplorerNode = ExplorerDirectory | ExplorerFile
export type ExplorerProject = {
  id: string, name: string, root?: string, primary: boolean, project?: Project, children: ExplorerNode[], changed: number
}

type ProjectEntry = Omit<ExplorerProject, 'children' | 'changed'> & {
  files: Map<string, {projectPath?: string, change?: GitChange}>
}

const order = new Intl.Collator('zh-CN', {numeric: true, sensitivity: 'base'})

export function explorerPath(path: string) {
  return path.split(/[\\/]/).filter(part => part && part !== '.').join('/')
}

function addFile(files: ProjectEntry['files'], path: string, projectPath?: string, change?: GitChange) {
  const key = explorerPath(path)
  if (!key) return
  const file = files.get(key)
  if (!file) files.set(key, {projectPath, change})
  else if (change && !file.change) file.change = change
}

function directoryTree(files: ProjectEntry['files'], paths: readonly string[] = []) {
  const root: ExplorerNode[] = []
  const directories = new Map<string, ExplorerDirectory>()
  let changed = 0
  function directoryChildren(parts: string[], change?: GitChange) {
    let prefix = ''
    let children = root
    for (const part of parts) {
      prefix = prefix ? prefix + '/' + part : part
      let directory = directories.get(prefix)
      if (!directory) {
        directory = {kind: 'directory', name: part, path: prefix, children: [], changed: 0}
        directories.set(prefix, directory)
        children.push(directory)
      }
      if (change) directory.changed++
      children = directory.children
    }
    return children
  }
  for (const path of paths) directoryChildren(explorerPath(path).split('/').filter(Boolean))
  for (const [path, file] of files) {
    const parts = path.split('/')
    const name = parts.pop()!
    const children = directoryChildren(parts,file.change)
    if (file.change) changed++
    children.push({kind: 'file', path, name, ...file})
  }

  const compare = (a: ExplorerNode, b: ExplorerNode) => {
    if (a.kind !== b.kind) return a.kind === 'directory' ? -1 : 1
    return order.compare(a.name, b.name) || a.name.localeCompare(b.name)
  }
  root.sort(compare)
  for (const directory of directories.values()) directory.children.sort(compare)
  return {children: root, changed}
}

export function sessionProjects(w:Workspace){
  const chat=w.chats[w.chat],r=w.requests[w.active]
  const projects=chat?chat.projects??[]:r?requestScope(r):w.projects??[]
  return projects.filter(p=>!p.root||!w.projects?.some(entry=>entry.root===p.root&&entry.folder))
}

export function requestFiles(r:Request){
  const scope=requestScope(r)
  const files:(WorkspaceDocument & {task?:Task,index?:number})[]=[]
  const visible=(root?:string)=>!root||scope.some(p=>p.root===root)
  function include(t:Task){
    const root=t.root??t.copyFrom
    if(!visible(root))return
    const name=root||scope.some(p=>!p.root&&p.name===t.project)?t.project:'需求文档'
    t.files.forEach((source,index)=>{
      const plan=t.kind==='设计'&&!root&&requestPlanPath(r,source.path)
      files.push({...plan||{name,root,path:source.path},source,task:t,index})
    })
  }
  // File ownership must not change when the conversation changes.
  for(const task of r.tasks)if(task.draft||task.kind==='设计')include(task)
  for(const d of r.documents??[]){
    if(!visible(d.root))continue
    if(files.some(f=>f.task?.kind==='设计'&&f.source.path===d.path&&!d.root&&(d.name===f.task.project||d.name==='需求文档')))continue
    files.push(d)
  }
  for(const task of r.tasks)if(!task.draft&&task.kind!=='设计')include(task)
  return files
}

export function projectTree(scope:readonly ChatProject[],connected:readonly Project[],documents:readonly WorkspaceDocument[]){
  const available=new Map(connected.map(project=>[project.root,project]))
  const entries=new Map<string,ProjectEntry>()
  function addProject(name:string,root?:string,primary=false){
    const id=root?'root:'+root:'name:'+name
    const existing=entries.get(id)
    if(existing)return existing
    const project=root?available.get(root):undefined
    const entry:ProjectEntry={id,name,root,primary,project,files:new Map()}
    for(const path of project?.paths??[])addFile(entry.files,path,path)
    for(const change of project?.changes??[])addFile(entry.files,change.path,undefined,change)
    entries.set(id,entry)
    return entry
  }
  scope.forEach(({name,root},i)=>addProject(name,root,i===0))
  for(const {name,root,path} of documents)addFile(addProject(name,root).files,path)
  return [...entries.values()].map(({files,...project})=>({...project,...directoryTree(files,project.project?.directories)}))
}

export function explorerProjects(request:Request|undefined,connected:readonly Project[],saved:readonly SavedProject[]=[]){
  return request?projectTree(requestScope(request),connected,requestFiles(request)):projectTree([...connected,...saved],connected,[])
}
