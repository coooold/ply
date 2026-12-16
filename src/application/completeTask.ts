import type {Clarification,Request,Task} from '../domain/workflow.ts'
import {createI18n,LocalizedError} from '../i18n/messages.ts'
import {commitTaskChanges,latestTaskChanges} from './taskCommits.ts'

type Host=Parameters<typeof commitTaskChanges>[0]&{exclusive:(work:()=>Promise<void>)=>Promise<void>}

/** Do not publish acceptance until the task's recorded change has been committed. */
export async function completeTask(host:Host,request:Request,task:Task,input:Pick<Clarification,'turnId'|'originalRequest'|'quality'>,check:()=>void,finish:()=>void){
  check()
  // Research, integration checks and other evidence-only tasks need no empty Git commit.
  if(task.kind!=='开发'||!latestTaskChanges(task).some(change=>!change.commit)){
    if(!host.edit(finish))throw new LocalizedError('chat.tool.unsaved')
    return
  }
  const {t}=createI18n(host.w.settings.locale)
  let completed=false
  let failure:unknown
  await host.exclusive(async()=>{
    try{
      check()
      const result=await commitTaskChanges(host,request,task,input.turnId,true)
      check()
      const errors=[
        ...result.skipped.map(({path,reason})=>path+' · '+t(`chat.commit.skip.${reason}`)),
        ...result.errors.map(({message})=>message)
      ]
      if(latestTaskChanges(task).some(change=>!change.commit)){
        const error=new LocalizedError('chat.commit.beforeAcceptance',{reason:errors.join('；')||t('chat.commit.empty')})
        const question=t(error.key,error.params)
        if(!host.edit(()=>{task.talk.clarification={...input,question,impact:t('chat.commit.blocksDownstream')}}))
          throw new LocalizedError('chat.tool.unsaved')
        throw error
      }
      if(!host.edit(finish))throw new LocalizedError('chat.tool.unsaved')
      completed=true
    }catch(error){failure=error}
  })
  if(failure)throw failure
  if(!completed)throw new LocalizedError('chat.tool.workspaceBusy')
}
