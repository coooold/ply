import type {GitChange, Project} from '../platform/projects'
import {requestScope} from './directories.ts'
import {requestPlanPath} from './planFiles.ts'
import type {Request, SavedProject, ChatProject, WorkspaceDocument, Task, TaskChange, TaskChangeCommit, Workspace} from './workflow.ts'

export type ChangeHistory = {task: Task, snapshots: TaskChange[], commit?: TaskChangeCommit}
type ExplorerFileDetails = {projectPath?: string, change?: GitChange, history?: ChangeHistory[]}
type ExplorerFile = {kind: 'file', name: string, path: string} & ExplorerFileDetails
type ExplorerDirectory = {kind: 'directory', name: string, path: string, children: ExplorerNode[], changed: number}
export type ExplorerNode = ExplorerDirectory | ExplorerFile
export type ExplorerProject = {
  id: string, name: string, root?: string, primary: boolean, project?: Project, children: ExplorerNode[], changed: number
}

type ProjectEntry = Omit<ExplorerProject, 'children' | 'changed'> & {
  files: Map<string, ExplorerFileDetails>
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

const isChanged = (file: ExplorerFileDetails) => Boolean(file.change || file.history?.length)

function directoryTree(files: ProjectEntry['files'], paths: readonly string[] = []) {
  const root: ExplorerNode[] = []
  const directories = new Map<string, ExplorerDirectory>()
  let changed = 0
  function directoryChildren(parts: string[], fileChanged = false) {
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
      if (fileChanged) directory.changed++
      children = directory.children
    }
    return children
  }
  for (const path of paths) directoryChildren(explorerPath(path).split('/').filter(Boolean))
  for (const [path, file] of files) {
    const parts = path.split('/')
    const name = parts.pop()!
    const fileChanged = isChanged(file)
    const children = directoryChildren(parts,fileChanged)
    if (fileChanged) changed++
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

export function requestChangeTree(r:Request):ExplorerProject[]{
  const entries=new Map<string,ProjectEntry>()
  requestScope(r).forEach(({name,root},i)=>{
    if(root&&!entries.has(root))entries.set(root,{id:'root:'+root,name,root,primary:i===0,files:new Map()})
  })
  const aliases=new Map<string,ProjectEntry>()
  for(const {projectRoot,workspaceRoot} of r.gitFlow?.workspaces??[]){
    const workspace=entries.get(workspaceRoot),project=entries.get(projectRoot)
    if(workspace)aliases.set(projectRoot,workspace)
    if(project)aliases.set(workspaceRoot,project)
  }
  function track(task:Task,root:string,path:string){
    const files=(entries.get(root)??aliases.get(root))?.files
    const key=explorerPath(path)
    if(!files||!key)return
    const history=files.get(key)?.history??[]
    if(!history.length)files.set(key,{history})
    // A task can commit a path and then edit it again. Keep both snapshots.
    if(history.at(-1)?.task!==task)history.push({task,snapshots:[]})
    return history.at(-1)!
  }
  for(const task of r.tasks){
    for(const file of task.changes??[])track(task,file.root,file.path)?.snapshots.push(file)
    for(const commit of task.changeCommits??[])for(const path of commit.paths){
      const entry=track(task,commit.root,path)
      if(entry)entry.commit=commit
    }
  }
  return [...entries.values()].filter(({files})=>files.size).map(({files,...project})=>({...project,...directoryTree(files)}))
}

export function requestFileHistory(tree:readonly ExplorerProject[],root:string|undefined,path:string):ChangeHistory[]{
  let nodes=tree.find(project=>project.root===root)?.children
  const parts=explorerPath(path).split('/')
  const name=parts.pop()
  for(const part of parts){
    const directory=nodes?.find(node=>node.kind==='directory'&&node.name===part)
    nodes=directory?.kind==='directory'?directory.children:undefined
  }
  const file=nodes?.find(node=>node.kind==='file'&&node.name===name)
  return file?.kind==='file'?file.history??[]:[]
}

export function visibleProjectTree(roots:ExplorerProject[],showHidden:boolean){
  if(showHidden)return roots
  // Virtual documents may not be part of the native listing (e.g. ignored requirement plans).
  const dotFilesHidden=!/^Win/i.test(globalThis.navigator?.platform??'')
  return roots.map(root=>{
    const hidden=new Set(root.project?.hiddenPaths?.map(explorerPath))
    function filter(nodes:ExplorerNode[]){
      let changed=0
      const children:ExplorerNode[]=[]
      for(const node of nodes){
        if(hidden.has(node.path)||(dotFilesHidden&&node.name.startsWith('.')))continue
        if(node.kind==='directory'){
          const visible=filter(node.children)
          changed+=visible.changed
          children.push({...node,...visible})
        }else{
          if(isChanged(node))changed++
          children.push(node)
        }
      }
      return {children,changed}
    }
    return {...root,...filter(root.children)}
  })
}

export function explorerProjects(request:Request|undefined,connected:readonly Project[],saved:readonly SavedProject[]=[]){
  return request?projectTree(requestScope(request),connected,requestFiles(request)):projectTree([...connected,...saved],connected,[])
}
