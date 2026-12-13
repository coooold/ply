import {useState} from 'react'
import type {Request} from '../domain/workflow.ts'
import {changeGitFlow,workflowNames} from '../platform/gitFlow'
import {projectsBusy} from '../domain/directories.ts'
import {useApp} from './context'
import {attemptAutoMerge,queueMergeResolution,readyForAutoMerge} from './useAutoMerge'

export function GitCompletion({request}:{request:Request}){
  const app=useApp()
  const {w,locked,running,edit,exclusive,notify,loadProject}=app
  const [error,fail]=useState('')
  const flow=request.gitFlow
  if(!flow)return null
  const {mode,workspaces,merge,completed}=flow
  const legacyMerge=mode==='branch'&&merge&&!flow.autoMerge
  const targets=[...new Set(workspaces.map(p=>p.defaultBranch))].join('、')
  const inUse=projectsBusy(w,running,workspaces.flatMap(ws=>[ws.workspaceRoot,ws.projectRoot]))
  const busy=locked||inUse
  const waitingForDelivery=request.autoDeliver&&mode==='branch'&&merge&&flow.autoMerge&&!readyForAutoMerge(request)
  function apply(action:'merge'|'keep'|'activate'){
    if(!flow||busy||(action==='merge'&&waitingForDelivery))return
    fail('')
    if(action==='merge'&&readyForAutoMerge(request)){
      void attemptAutoMerge(app,request)
      return
    }
    void exclusive(async()=>{
      try{
        await changeGitFlow(w,flow,action)
        if(action!=='activate')edit(()=>{
          flow.completed=action==='merge'?'merged':'kept'
          delete flow.mergeError
          delete flow.mergeConflicts
        })
        if(action!=='keep')await Promise.all(workspaces.map(p=>loadProject(p.projectRoot,true)))
        notify(action==='activate'?'已切换到需求分支':action==='merge'?'已合并到默认分支。':'已保留分支，未合并。')
      }catch(e){fail(e instanceof Error?e.message:String(e))}
    })
  }
  return <div className="git-completion">
    <div className="row"><strong>{workflowNames[mode]}</strong>
      {mode!=='worktree'&&<button type="button" className="blue" disabled={busy} onClick={()=>apply('activate')}>切换到需求分支</button>}</div>
    {mode!=='default'&&<>
      {completed&&<small className="green">{completed==='merged'?'上次已合并到 '+targets:'上次已保留分支，未合并'}</small>}
      <label><input type="checkbox" disabled={busy} checked={merge} onChange={e=>{edit(()=>{
        flow.merge=e.target.checked
        if(mode==='branch'&&e.target.checked)flow.autoMerge=true
        else delete flow.autoMerge
        delete flow.mergeError
        delete flow.mergeConflicts
      });fail('')}}/>{mode==='branch'&&!legacyMerge?'全部开发任务验收后自动合并到默认分支':'合并到默认分支'} · {targets}</label>
      {legacyMerge&&!completed&&<button type="button" className="blue" disabled={busy} onClick={()=>edit(()=>{flow.autoMerge=true})}>启用验收后自动合并</button>}
      <small>{merge?(request.autoDeliver&&flow.autoMerge?'归档后自动提交本需求的方案与已验收改动，再合并到默认分支。':'仅合并已提交的改动。请先在 Git 中提交，并保持工作区干净。'):'保留独立分支和工作目录，默认分支不变。'}</small>
      <button type="button" disabled={busy||waitingForDelivery} className="primary" onClick={()=>apply(merge?'merge':'keep')}>{merge?(flow.mergeError?'重试合并':'完成开发并合并'):'完成开发，不合并'}</button>
      {flow.mergeError&&<p role="alert" className="amber">{flow.mergeError}</p>}
      {flow.mergeConflicts?.map(({workspace,files})=><div key={workspace.projectId}>
        <small title={workspace.workspaceRoot}>{w.projects?.find(project=>project.root===workspace.projectRoot)?.name??workspace.projectRoot} · {workspace.branch} → {workspace.defaultBranch}</small>
        <ul>{files.map(file=><li key={file}><code>{file}</code></li>)}</ul>
      </div>)}
      {!!flow.mergeConflicts?.length&&<button type="button" className="blue" disabled={busy||!readyForAutoMerge(request)} onClick={()=>queueMergeResolution(app,request)}>创建冲突处理任务</button>}
    </>}
    {inUse&&<small>请等待该项目的 Agent 结束后再操作。</small>}
    {error&&<p role="alert" className="amber">{error}</p>}
  </div>
}
