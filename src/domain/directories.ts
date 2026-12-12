import {requestProjects,type ChatProject,type Request,type SoloChat,type Task,type Workspace} from './workflow.ts'
import {planFiles,requestPlanPath} from './planFiles.ts'

// Resolve inherited directories from the current requirement on use.
export function requestScope(r:Request,_task?:Task):ChatProject[]{
  return requestProjects(r).map((name,i)=>{
    const legacy=r.projects?undefined:r.tasks.find(t=>t.project===name&&(t.root||t.copyFrom))
    return {name,root:(i===0?r.primaryRoot:undefined)??r.projectRoots?.[i]??legacy?.root??legacy?.copyFrom}
  })
}

export function setRequestProjects(r:Request,projects:ChatProject[]){
  if(r.gitFlow)throw Error('此需求已绑定 Git 工作区，无法更换关联项目。')
  const location=(path:string)=>requestPlanPath(r,path)??{name:requestScope(r)[0]?.name||'需求文档',root:undefined,path}
  const plans=Object.values(planFiles).map(path=>({path,before:location(path)}))
  const previousRoot=r.primaryRoot??r.projectRoots?.[0]
  r.projects=projects.map(p=>p.name)
  r.projectRoots=projects.map(p=>p.root??null)
  r.primaryRoot=projects[0]?.root
  for(const {path,before} of plans){
    const next=location(path)
    for(const tab of r.editor?.tabs??[]){
      if(tab.root!==before.root||tab.path!==before.path||(!tab.root&&tab.name!==before.name))continue
      Object.assign(tab,next)
      if(tab.original){
        tab.original.path=next.path
        if(before.root!==next.root){
          delete tab.original.head
          delete tab.original.branch
        }
      }
    }
  }
  // Keep existing file snapshots tied to their original location.
  for(const task of r.tasks){
    if(!task.root&&!task.copyFrom&&(!task.files.length||task.kind==='设计')){
      if(!task.scopedProject)task.project=projects[0]?.name??''
      if(previousRoot!==r.primaryRoot)for(const source of task.files){
        delete source.head
        delete source.branch
      }
    }
  }
}

export function bindChatProject(chat:SoloChat,project:ChatProject){
  if(!project.root)throw Error('请先选择 Git 项目根目录。')
  const projects=chat.projects??=[]
  const byRoot=projects.findIndex(p=>p.root===project.root)
  const index=byRoot>=0?byRoot:projects.findIndex(p=>!p.root&&p.name.toLowerCase()===project.name.toLowerCase())
  if(index<0)projects.push(project)
  else projects[index]=project
}

export function requestThreads(r:Request){
  return [...r.tasks.map(t=>t.talk),...Object.values(r.flow?.sessions??{})]
}

export function projectsBusy(w:Workspace,jobs:{channel:Request['talk']}[],roots:string[]){
  const active=(channel:Request['talk'])=>jobs.some(job=>job.channel===channel)
  const overlaps=(p:ChatProject)=>!!p.root&&roots.includes(p.root)
  return w.chats.some(c=>active(c)&&c.projects?.some(overlaps))||
    w.requests.some(r=>(active(r.talk)||requestThreads(r).some(active))&&requestScope(r).some(overlaps))
}

function directories([primary,...others]:ChatProject[]){
  const cwd=primary?.root
  const related=[...new Set(others.flatMap(p=>p.root&&p.root!==cwd?[p.root]:[]))]
  return related.length?{cwd,related}:cwd?{cwd}:undefined
}

export function requestDirectories(r:Request,task?:Task,allow?:(project:ChatProject)=>boolean){
  const scope=requestScope(r,task)
  return directories(allow?scope.filter(p=>p.root&&allow(p)):scope)
}

export function chatDirectories(chat:SoloChat,allow?:(project:ChatProject)=>boolean){
  const scope=chat.projects??[]
  return directories(allow?scope.filter(p=>p.root&&allow(p)):scope)
}
