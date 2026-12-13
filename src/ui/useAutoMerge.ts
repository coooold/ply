import {useEffect} from 'react'
import {projectsBusy,requestScope,requestThreads} from '../domain/directories.ts'
import {targets} from '../domain/taskRuns.ts'
import {done,newTask,openTask,type Request} from '../domain/workflow.ts'
import {deliverySelection,recordDeliveryCommit} from '../application/commitDelivery.ts'
import {autoMergeGitFlow,checkDrafts} from '../platform/gitFlow.ts'
import {flush} from '../platform/persistence.ts'
import {listProject} from '../platform/projects.ts'
import {commitFiles,snapshot} from '../platform/taskChanges.ts'
import type {Controller} from './context'

function developmentTasks(request:Request){
  return request.tasks.filter(task=>task.kind==='开发')
}

export function readyForAutoMerge(request:Request){
  const flow=request.gitFlow
  const tasks=developmentTasks(request)
  return flow?.mode==='branch'&&flow.merge&&flow.autoMerge===true&&!flow.completed&&!request.paused&&
    (!request.autoDeliver||request.flow?.current===null)&&
    tasks.length>0&&tasks.every(done)&&requestThreads(request).every(channel=>
      !channel.active&&!channel.queue?.length&&!channel.interrupted&&!channel.hold&&!channel.pending)
}

function autoMergeBusy(app:Controller,request:Request){
  const roots=request.gitFlow!.workspaces.flatMap(workspace=>[workspace.workspaceRoot,workspace.projectRoot])
  const active=targets(app.w).filter(target=>target.channel.active)
  return app.locked||projectsBusy(app.w,[...app.running,...active],roots)
}

async function commitDelivery(app:Controller,request:Request){
  const flow=request.gitFlow!
  const {workspaces}=flow
  checkDrafts(app.w,workspaces.flatMap(workspace=>[workspace.workspaceRoot,workspace.projectRoot]))
  await flush()
  const roots=new Set(workspaces.map(workspace=>workspace.workspaceRoot))
  const acceptedTasks=request.tasks.filter(done)
  for(const task of acceptedTasks)if(task.changes?.some(file=>!file.commit&&!roots.has(file.root)))
    throw Error(`T${task.id} 的改动不在当前需求分支，请核对关联项目。`)
  // Read and validate all projects before modifying any branch.
  const projects=await Promise.all(workspaces.map(async workspace=>{
    const {workspaceRoot:root,branch}=workspace
    const project=await listProject(root)
    if(project.branch!==branch)throw Error(`${project.name} 当前不在需求分支 ${branch}。`)
    const lastAccepted=acceptedTasks.flatMap(task=>task.changeCommits??[]).filter(commit=>commit.root===root)
      .sort((a,b)=>b.at.localeCompare(a.at))[0]
    const recordedHead=flow.deliveryHeads?.[root]??lastAccepted?.hash
    if(recordedHead&&project.head!==recordedHead)throw Error(`${project.name} 的需求分支出现新的 Git 提交，请核对已验收版本。`)
    const files=await snapshot(root)
    const selection=deliverySelection(request,root,'refs/heads/'+branch,project.head,files)
    const stagedOnly=project.changes?.find(change=>!files.some(file=>file.path===change.path)&&
      !(change.originalPath&&files.some(file=>file.path===change.originalPath)))
    if(stagedOnly)throw Error(`${stagedOnly.path} 有未处理的 Git 改动，请先核对。`)
    return {root,head:project.head,selection}
  }))
  if(!flow.deliveryHeads){
    if(!app.edit(()=>{flow.deliveryHeads=Object.fromEntries(projects.map(({root,head})=>[root,head]))}))
      throw Error('无法保存已核对的 Git 版本。')
    await flush()
  }
  const message='交付 '+request.title
  const heads:string[]=[]
  for(const {root,head,selection} of projects){
    if(!selection.selected.length){heads.push(head);continue}
    const hash=await commitFiles(root,message,selection.selected.map(({file})=>file),true)
    if(!app.edit(()=>{
      flow.deliveryHeads![root]=hash
      recordDeliveryCommit(selection,root,hash,message)
    }))throw Error(`Git 提交 ${hash} 已创建，请核对交付记录。`)
    heads.push(hash)
    await flush()
  }
  return heads
}

export async function attemptAutoMerge(app:Controller,request:Request){
  const flow=request.gitFlow
  if(!flow||!readyForAutoMerge(request)||autoMergeBusy(app,request))return
  await app.exclusive(async()=>{
    try{
      const expectedHeads=request.autoDeliver?await commitDelivery(app,request):undefined
      const result=await autoMergeGitFlow(app.w,flow,expectedHeads)
      if(result.status==='conflict'){
        app.edit(()=>{
          flow.mergeError='自动合并遇到冲突。请处理以下文件。'
          flow.mergeConflicts=result.conflicts
        })
        return
      }
      app.edit(()=>{
        flow.completed='merged'
        delete flow.mergeError
        delete flow.mergeConflicts
      })
    }catch(error){
      const message=error instanceof Error?error.message:String(error)
      app.edit(()=>{
        flow.mergeError=message.includes('正在进行的 Git 合并')
          ?message+'。请使用 Git 完成需求分支的合并提交后重试。'
          :message.includes('未提交')?message+'。请提交需求分支的改动后重试。':message
        delete flow.mergeConflicts
      })
      return
    }
    await Promise.all(flow.workspaces.map(workspace=>app.loadProject(workspace.projectRoot,true)))
    app.notify('已合并到默认分支。')
  })
}

export function queueMergeResolution(app:Controller,request:Request){
  const flow=request.gitFlow
  const conflicts=flow?.mergeConflicts
  if(!flow||!conflicts?.length||!readyForAutoMerge(request)||autoMergeBusy(app,request))return
  const scope=requestScope(request)
  const projects=conflicts.map(({workspace,files})=>({
    project:scope.find(project=>project.root===workspace.workspaceRoot)?.name??workspace.projectRoot,
    directory:workspace.workspaceRoot,
    requirementBranch:workspace.branch,
    defaultBranch:workspace.defaultBranch,
    conflictingFiles:files,
  }))
  const prompt=[
    '请在以下项目的原需求分支解决与默认分支的 Git 合并冲突。',
    JSON.stringify(projects,null,2),
    '核对当前分支和默认分支版本。在每个列出的需求分支上启动默认分支的无提交合并，解决列出的冲突并暂存解决结果。保留默认分支和需求改动的正确行为。',
    '验证合并后的改动并说明处理结果，把合并提交留给用户。请勿推送。',
  ].join('\n')
  let channel:ReturnType<typeof newTask>['talk']|undefined
  if(!app.edit(()=>{
    const tasks=developmentTasks(request)
    const task=newTask(request,'处理合并冲突',scope[0]?.name??'',tasks.map(task=>task.id),[])
    if(projects.length===1&&scope.some(project=>project.name===projects[0].project&&project.root===projects[0].directory)){
      task.project=projects[0].project
      task.scopedProject=true
    }
    delete flow.mergeError
    delete flow.mergeConflicts
    openTask(app.w,app.w.requests.indexOf(request),task)
    channel=task.talk
  })||!channel)return
  void app.send(channel,prompt,undefined,true)
  app.notify('已安排合并冲突处理任务。')
}

export function useAutoMerge(app:Controller){
  useEffect(()=>{
    const ready=app.w.requests.find(request=>readyForAutoMerge(request)&&!request.gitFlow?.mergeError&&!autoMergeBusy(app,request))
    if(ready)void attemptAutoMerge(app,ready)
  })
}
