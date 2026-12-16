import type {archiveNotes} from '../domain/archiveKnowledge.ts'
import {queuePlanOperation,readPlan,writePlan} from '../platform/planStorage.ts'
import {requestScope} from '../domain/directories.ts'
import {requestHandoffPath,requestPlanFile,requestPlanPath,requestPlanReferences,requestReviewReportPath} from '../domain/planFiles.ts'
import {done,type Request,type Task,type Workspace} from '../domain/workflow.ts'
import {checkDrafts,gitWorkspaceStatus,type GitWorkspaceStatus} from '../platform/gitFlow.ts'
import {commitFiles,snapshot,type FileChange} from '../platform/taskChanges.ts'
import {handoffText,persistAgentHandoff} from './agentHandoff.ts'

type Notes=ReturnType<typeof archiveNotes>
type KnowledgeFile={path:string,text:string}

async function saveKnowledge(request:Request,notes:Notes,check:()=>void){
  const saved=new Map<string,KnowledgeFile>()
  for(const {root,path,sections} of notes){
    const disk=await readPlan(request,root,path)
    check()
    const append=(prior:string)=>{
      const existing='\n'+prior+'\n'
      const additions=sections.filter(section=>!existing.includes('\n'+section+'\n'))
      if(!additions.length)return prior
      const prefix=prior||'# '+request.title
      return prefix+(prefix.endsWith('\n')?'\n':'\n\n')+additions.join('\n\n')+'\n'
    }
    const text=append(disk?.text??'')
    if(text!==disk?.text)await writePlan(request,root,path,text,disk)
    // Only own a retry or a clean append, not edits already in the working copy.
    if(text===append(disk?.base??''))saved.set(root,{path,text})
  }
  return saved
}

function deliveryOwners(request:Request,root:string){
  const owners=new Map<string,Set<Task>>()
  function add(path:string,task:Task){
    const tasks=owners.get(path)??new Set()
    tasks.add(task)
    owners.set(path,tasks)
  }
  for(const task of request.tasks.filter(done)){
    for(const file of task.changes??[])if(file.root===root&&!file.commit)add(file.path,task)
  }
  for(const {document,path} of requestPlanReferences(request)??[]){
    if(requestPlanPath(request,path)?.root===root)add(path,requestPlanFile(request,document)!.task)
  }
  return owners
}

export function deliverySelection(request:Request,root:string,branch:string,head:string,files:FileChange[],
  changes:GitWorkspaceStatus['changes']=[],knowledge?:KnowledgeFile){
  const known=new Set(deliveryOwners(request,root).keys())
  const handoff=requestHandoffPath(request)
  const review=requestReviewReportPath(request)
  const report=request.reviewReport
  const reviewPath=review?.root===root?review.path:undefined
  const documents=new Map<string,string>()
  if(knowledge){
    known.add(knowledge.path)
    documents.set(knowledge.path,knowledge.text)
  }
  if(handoff?.root===root){
    known.add(handoff.path)
    documents.set(handoff.path,handoffText(request))
  }
  for(const plan of requestPlanReferences(request)??[]){
    if(known.has(plan.path))documents.set(plan.path,requestPlanFile(request,plan.document)!.source.text)
  }
  if(reviewPath){
    if(report){
      known.add(reviewPath)
      documents.set(reviewPath,report.html)
    }else known.delete(reviewPath)
  }

  const available=new Set(files.map(file=>file.path))
  for(const {path,originalPath} of changes){
    if(originalPath&&![path,originalPath].every(path=>known.has(path)&&available.has(path))){
      known.delete(path)
      known.delete(originalPath)
    }
  }
  return files.filter(file=>{
    if(file.root!==root||file.branch!==branch||file.head!==head)
      throw Error(`${file.path} 的 Git 分支或版本已变化，请重新检查交付改动。`)
    if(!known.has(file.path))return false
    if(file.path===reviewPath||file.path===knowledge?.path)return documents.get(file.path)===file.after
    const claims=request.tasks.filter(done).flatMap(t=>t.changes??[])
      .filter(c=>!c.commit&&c.root===root&&c.path===file.path)
    if(!claims.length)return documents.get(file.path)===file.after
    // Walk only the recorded changes from HEAD to the verified working copy.
    let version=file.beforeVersion
    while(claims.length){
      const index=claims.findIndex(c=>c.branch===branch&&c.head===head&&c.beforeVersion===version)
      if(index<0||version===undefined)return false
      version=claims.splice(index,1)[0].afterVersion
    }
    return version!==undefined&&version===file.afterVersion
  })
}

type DeliveryProject={root:string,branch?:string}

export class PendingDeliveryError extends Error {}

function deliveryProjects(request:Request,w:Workspace):DeliveryProject[]{
  if(request.gitFlow?.workspaces.length)
    return request.gitFlow.workspaces.map(({workspaceRoot:root,branch})=>({root,branch}))
  const roots=new Set([request.primaryRoot,...request.projectRoots??[],...requestScope(request).map(p=>p.root)])
  return [...roots].flatMap(root=>root&&!w.projects?.some(p=>p.root===root&&p.folder)?[{root}]:[])
}

async function readStatus({root,branch}:DeliveryProject){
  try{
    const status=await gitWorkspaceStatus(root)
    if(branch&&status.branch!==branch)throw Error('请切回需求分支 '+branch+'。')
    return {root,...status}
  }catch(error){throw Error(root+' · '+messageOf(error))}
}

const messageOf=(error:unknown)=>error instanceof Error?error.message:String(error)

function recordCommit(request:Request,root:string,files:FileChange[],hash:string,message:string){
  const owners=deliveryOwners(request,root)
  const pathsByTask=new Map<Task,string[]>()
  for(const {path} of files)for(const task of owners.get(path)??[]){
    const paths=pathsByTask.get(task)??[]
    paths.push(path)
    pathsByTask.set(task,paths)
  }
  const at=new Date().toISOString()
  // A delivery commit records the paths Git committed. The stored task diff remains its historical snapshot.
  for(const [task,paths] of pathsByTask)(task.changeCommits??=[]).push({root,hash,paths,message,at})
}

export async function commitDelivery(request:Request,w:Workspace,check:()=>void,edit:(action:()=>void)=>boolean,notes:Notes=[]){
  const projects=deliveryProjects(request,w)
  const flow=request.gitFlow
  const autoCommit=request.autoDeliver&&(flow?.mode==='branch'||flow?.mode==='worktree')
  if(autoCommit)checkDrafts(w,flow.workspaces.map(ws=>ws.workspaceRoot))
  await persistAgentHandoff(request,check)
  check()
  const knowledge=await queuePlanOperation(request,()=>saveKnowledge(request,notes,check))
  check()
  const initial=await Promise.all(projects.map(readStatus))
  const errors:string[]=[]
  if(autoCommit){
    for(const {root,branch,head,changes} of initial){
      if(!changes.length)continue
      try{
        const files=deliverySelection(request,root,'refs/heads/'+branch,head,await snapshot(root),changes,knowledge.get(root))
        check()
        if(!files.length)continue
        const message='交付 '+request.title
        const hash=await commitFiles(root,message,files,true)
        if(!edit(()=>recordCommit(request,root,files,hash,message)))throw Error('已创建 Git 提交 '+hash+'，保存提交记录失败。')
      }catch(error){
        check()
        errors.push(root+' · '+messageOf(error))
      }
    }
  }
  const statuses=autoCommit?await Promise.all(projects.map(readStatus)):initial
  check()
  const pending=statuses.flatMap(({root,changes})=>{
    const paths=new Set(changes.flatMap(({path,originalPath})=>originalPath?[originalPath,path]:[path]))
    return paths.size?[root+'\n'+[...paths].map(path=>'  '+path).join('\n')]:[]
  })
  if(pending.length||errors.length)
    throw new PendingDeliveryError(['请在以下仓库提交剩余 Git 改动，然后重试归档。',...pending,...errors].join('\n'))
  return Object.fromEntries(statuses.map(({root,head})=>[root,head]))
}
