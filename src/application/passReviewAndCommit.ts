import type {AgentOptions} from '../domain/agents.ts'
import {testTask} from '../domain/automation.ts'
import {blocked,canPassReviewAndCommit,targetIsBound} from '../domain/taskRuns.ts'
import {advance,label,type Request,type Task} from '../domain/workflow.ts'
import {createI18n,errorText,LocalizedError} from '../i18n/messages.ts'
import {commitTaskChanges,type TaskCommitResult} from './taskCommits.ts'

type Host=Parameters<typeof commitTaskChanges>[0]&{
  exclusive:(fn:()=>Promise<void>)=>Promise<void>
}
type Approval={rev:number,options:AgentOptions}&
  ({source:'page'}|{source:'conversation',turnId:string})

export function passTaskReview(request:Request,task:Task,options:AgentOptions){
  advance(request,task)
  if(request.executionMode!=='manual'&&task.kind==='开发'&&task.changes?.length&&request.automation?.tests!==false)
    testTask(task,options)
}

function commitReceipt({commits,skipped,errors}:TaskCommitResult,tr:ReturnType<typeof createI18n>['t']){
  const heading=commits.length?(errors.length||skipped.length?'partial':'done'):
    errors.length?'failed':'empty'
  return [tr(`chat.commit.${heading}`),
    ...commits.map(({root,hash,paths})=>`${root} · ${hash}\n${paths.join('\n')}`),
    ...skipped.map(({root,path,reason})=>`${root} · ${path} · ${tr(`chat.commit.skip.${reason}`)}`),
    ...errors.map(({root,message})=>root?`${root} · ${message}`:message)
  ].join('\n')
}

export async function passReviewAndCommit(host:Host,request:Request,task:Task,approval:Approval){
  const {t:tr}=createI18n(host.w.settings?.locale)
  const channel=task.talk
  const target={request,task,channel,title:label(task)}
  const turnId=approval.source==='conversation'?approval.turnId:undefined
  let result:{receipt:string,failed:boolean}|undefined
  let failure:unknown
  await host.exclusive(async()=>{
    try{
      if(!targetIsBound(host.w,target)||task.rev!==approval.rev||task.phase!=='审查')
        throw new LocalizedError('chat.tool.stageVersion')
      if(approval.source==='page'?!canPassReviewAndCommit(request,task,host.running,approval.rev):
        blocked(target)||channel.queue?.length)
        throw new LocalizedError('chat.tool.blocked')
      let reviewError:unknown
      const saved=host.edit(()=>{
        try{passTaskReview(request,task,approval.options)}
        catch(error){reviewError=error}
      })
      if(reviewError)throw reviewError
      if(!saved)throw new LocalizedError('chat.tool.unsaved')
      let commits:TaskCommitResult
      try{commits=await commitTaskChanges(host,request,task,turnId)}
      catch(error){commits={commits:[],skipped:[],errors:[{message:errorText(error,tr)}]}}
      const status=`${target.title} · v${approval.rev} · ${tr('sidebar.state.test')}`
      const receipt=status+'\n'+commitReceipt(commits,tr)
      if(approval.source==='page'&&!host.edit(()=>channel.messages.push({from:'系统',text:receipt})))
        throw new LocalizedError('chat.tool.unsaved')
      result={receipt,failed:commits.errors.length>0}
    }catch(error){failure=error}
  })
  if(failure)throw Error(errorText(failure,tr))
  if(!result)throw Error(tr('chat.tool.workspaceBusy'))
  return result
}
