import {invoke,flush} from './persistence.ts'
import type {TestReport} from './autoTests.ts'
import {get,type Source,type Workspace,type Task,type Request,type SavedProject,invalidate,affected,label} from '../domain/workflow.ts'
import {decideTask} from '../domain/conversation.ts'

export type GitChange={path:string,index:string,worktree:string,originalPath?:string}
export type Project=SavedProject&{branch:string,head:string,paths:string[],directories?:string[],changes?:GitChange[],hiddenPaths?:string[],truncated:boolean}
export type Pick={project:Project,path:string}
const gitProjectRequired='请选择 Git 项目根目录'

export function finishProject(root:string,accept:boolean){
  return invoke<void>('finish_project',{root,accept})
}
export async function listProject(root:string){
  const project=await invoke<Project>('list_project',{root})
  if(project?.root!==root||project.folder)throw Error(gitProjectRequired)
  return project
}
export async function chooseProject(){
  const project=await invoke<Project|null>('choose_project')
  if(project&&(!project.root||project.folder)){
    if(project.root)await finishProject(project.root,false).catch(()=>{})
    throw Error(gitProjectRequired)
  }
  return project
}
export function readFile(root:string,path:string){
  return invoke<Source>('read_project',{root,path})
}
export function openProjectHtml(root:string,path:string){
  return invoke<void>('open_project_html',{root,path})
}
export function createProjectEntry(root:string,path:string,directory:boolean,branch?:string){
  return invoke<void>('create_project_entry',{root,path,directory,branch})
}
export function renameProjectEntry(root:string,path:string,name:string,branch?:string){
  return invoke<string>('rename_project_entry',{root,path,name,branch})
}
export function deleteProjectEntry(root:string,path:string,branch?:string){
  return invoke<void>('delete_project_entry',{root,path,branch})
}
export function revealProjectEntry(root:string,path:string){
  return invoke<void>('reveal_project_entry',{root,path})
}
export function readProjectDiff(root:string,path:string){
  return invoke<Source>('read_project_diff',{root,path})
}
export function snapshot(t:Task){
  const {path,text,head}=t.files[0]
  return {root:t.root,path,expected:text,head:head??''}
}
function batch(files:Source[],updated?:Source[]){
  return files.map(({path,text,head},i)=>({path,expected:text,head:head??'',text:updated?.[i].text??text}))
}
export async function verifyFiles(root:string,files:Source[]){
  if(!files.length)return
  if(files.length===1){
    const {path,text,head}=files[0]
    await invoke('verify_project',{root,path,expected:text,head:head??''})
  }else await invoke('verify_project_files',{root,files:batch(files)})
}

export function taskProjectOperation(w:Workspace,r:Request,t:Task,input:string){
  const root=t.root
  if(!root||!t.files.length)return
  const copy=structuredClone(w)
  const request=copy.requests[w.requests.indexOf(r)]
  const next=get(request,t.id)
  decideTask(copy,request,next,input)
  if(next.rev!==t.rev&&t.talk.pending?.type==='release'&&!next.draft){
    const updated=t.files.map((f,i)=>({...f,text:t.draft![i]}))
    return async()=>{
      await flush()
      if(updated.length===1)await invoke('write_project',{...snapshot(t),text:updated[0].text})
      else await invoke('write_project_files',{root,files:batch(t.files,updated)})
    }
  }
  if((next.phase!==t.phase&&next.rev===t.rev)||(!t.draft&&next.draft)){
    return ()=>verifyFiles(root,t.files)
  }
}
export function refreshSources(r:Request,t:Task,files:Source[]){
  if(t.files.length!==files.length||files.some((f,i)=>f.path!==t.files[i].path)||t.talk.pending)throw Error('请先核对文件与待确认操作')
  const down=affected(r,t).filter(x=>x!==t).map(label)
  invalidate(r,t)
  t.files=files.map((f,i)=>({...f,provisional:t.files[i].provisional}))
  t.talk.messages.push({from:'系统',text:'已同步项目版本 v'+t.rev+'，需要重新审查。'+(t.draft?'已保留人工草稿，请对照变更后再交还。':'')+(down.length?'等待复核 · '+down.join('、'):'')})
  t.view='diff'
}
export type Runner='node'|'cargo'
export async function runTests(t:Task,runner:Runner){
  await flush()
  return invoke<TestReport>('run_tests',{root:t.root,runner})
}
