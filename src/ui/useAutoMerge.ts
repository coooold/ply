import {useEffect} from 'react'
import {projectsBusy,requestScope,requestThreads} from '../domain/directories.ts'
import {targets} from '../domain/taskRuns.ts'
import {done,newTask,openTask,type Request} from '../domain/workflow.ts'
import {archivePending} from '../domain/flowDefinition.ts'
import {autoMergeGitFlow} from '../platform/gitFlow.ts'
import type {Controller} from './context'

function developmentTasks(request:Request){
  return request.tasks.filter(task=>task.kind==='开发')
}

export function readyForAutoMerge(request:Request){
  const flow=request.gitFlow
  const tasks=developmentTasks(request)
  return flow?.mode==='branch'&&flow.merge&&flow.autoMerge===true&&!flow.completed&&!request.paused&&
    !archivePending(request.flow)&&
    tasks.length>0&&tasks.every(done)&&requestThreads(request).every(channel=>
      !channel.active&&!channel.queue?.length&&!channel.interrupted&&!channel.hold&&!channel.pending)
}

function autoMergeBusy(app:Controller,request:Request){
  const roots=request.gitFlow!.workspaces.flatMap(workspace=>[workspace.workspaceRoot,workspace.projectRoot])
  const active=targets(app.w).filter(target=>target.channel.active)
  return app.locked||projectsBusy(app.w,[...app.running,...active],roots)
}

export async function attemptAutoMerge(app:Controller,request:Request){
  const flow=request.gitFlow
  if(!flow||!readyForAutoMerge(request)||autoMergeBusy(app,request))return
  await app.exclusive(async()=>{
    try{
      const result=await autoMergeGitFlow(app.w,flow,request.deliveryHeads)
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
