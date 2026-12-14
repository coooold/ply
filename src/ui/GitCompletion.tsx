import {useState} from 'react'
import type {Request} from '../domain/workflow.ts'
import {archivePending} from '../domain/flowDefinition.ts'
import {changeGitFlow} from '../platform/gitFlow'
import {useI18n} from '../i18n/index.ts'
import {projectsBusy} from '../domain/directories.ts'
import {useApp} from './context'
import {attemptAutoMerge,queueMergeResolution,readyForAutoMerge} from './useAutoMerge'

export function GitCompletion({request}:{request:Request}){
  const app=useApp()
  const {t,locale}=useI18n()
  const {w,locked,running,edit,exclusive,notify,loadProject}=app
  const [error,fail]=useState('')
  const flow=request.gitFlow
  if(!flow)return null
  const {mode,workspaces,merge,completed}=flow
  const legacyMerge=mode==='branch'&&merge&&!flow.autoMerge
  const targets=new Intl.ListFormat(locale,{type:'unit',style:'short'}).format([...new Set(workspaces.map(p=>p.defaultBranch))])
  const inUse=projectsBusy(w,running,workspaces.flatMap(ws=>[ws.workspaceRoot,ws.projectRoot]))
  const busy=locked||inUse
  const waitingForDelivery=merge&&(archivePending(request.flow)||
    (request.autoDeliver&&mode==='branch'&&flow.autoMerge&&!readyForAutoMerge(request)))
  function apply(action:'merge'|'keep'|'activate'){
    if(!flow||busy||(action==='merge'&&waitingForDelivery))return
    fail('')
    if(action==='merge'&&readyForAutoMerge(request)){
      void attemptAutoMerge(app,request)
      return
    }
    void exclusive(async()=>{
      try{
        await changeGitFlow(w,flow,action,request.deliveryHeads)
        if(action!=='activate')edit(()=>{
          flow.completed=action==='merge'?'merged':'kept'
          delete flow.mergeError
          delete flow.mergeConflicts
        })
        if(action!=='keep')await Promise.all(workspaces.map(p=>loadProject(p.projectRoot,true)))
        notify(t(action==='activate'?'sidebar.git.activated':action==='merge'?'sidebar.git.merged':'sidebar.git.kept'))
      }catch(e){fail(e instanceof Error?e.message:String(e))}
    })
  }
  return <div className="git-completion">
    <div className="row"><strong>{t(`sidebar.git.mode.${mode}`)}</strong>
      {mode!=='worktree'&&<button type="button" className="blue" disabled={busy} onClick={()=>apply('activate')}>{t('sidebar.git.activate')}</button>}</div>
    {mode!=='default'&&<>
      {completed&&<small className="green">{t(completed==='merged'?'sidebar.git.lastMerged':'sidebar.git.lastKept',{targets})}</small>}
      <label><input type="checkbox" disabled={busy} checked={merge} onChange={e=>{edit(()=>{
        flow.merge=e.target.checked
        if(mode==='branch'&&e.target.checked)flow.autoMerge=true
        else delete flow.autoMerge
        delete flow.mergeError
        delete flow.mergeConflicts
      });fail('')}}/>{t(mode==='branch'&&!legacyMerge?'sidebar.git.autoMerge':'sidebar.git.merge')} · {targets}</label>
      {legacyMerge&&!completed&&<button type="button" className="blue" disabled={busy} onClick={()=>edit(()=>{flow.autoMerge=true})}>{t('sidebar.git.enableAutoMerge')}</button>}
      <small>{t(merge?(request.autoDeliver&&flow.autoMerge?'sidebar.git.archiveHint':'sidebar.git.mergeHint'):'sidebar.git.keepHint')}</small>
      <button type="button" disabled={busy||waitingForDelivery} className="primary" onClick={()=>apply(merge?'merge':'keep')}>{t(merge?(flow.mergeError?'sidebar.git.retry':'sidebar.git.finishMerge'):'sidebar.git.finishKeep')}</button>
      {flow.mergeError&&<p role="alert" className="amber">{flow.mergeError}</p>}
      {flow.mergeConflicts?.map(({workspace,files})=><div key={workspace.projectId}>
        <small title={workspace.workspaceRoot}>{w.projects?.find(project=>project.root===workspace.projectRoot)?.name??workspace.projectRoot} · {workspace.branch} → {workspace.defaultBranch}</small>
        <ul>{files.map(file=><li key={file}><code>{file}</code></li>)}</ul>
      </div>)}
      {!!flow.mergeConflicts?.length&&<button type="button" className="blue" disabled={busy||!readyForAutoMerge(request)} onClick={()=>queueMergeResolution(app,request)}>{t('sidebar.git.resolve')}</button>}
    </>}
    {inUse&&<small>{t('sidebar.git.busy')}</small>}
    {error&&<p role="alert" className="amber">{error}</p>}
  </div>
}
