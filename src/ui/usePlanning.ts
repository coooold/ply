import {guidance} from '../domain/automation.ts'
import {useEffect} from 'react'
import {projectsBusy,requestDirectories} from '../domain/directories.ts'
import {readyTurns} from '../domain/taskRuns.ts'
import {canFillPlans,fillPlans,parsePlan,planPrompt,requirementLink} from '../domain/requirements.ts'
import {flowOf} from '../domain/requestFlow.ts'
import {thread,type ChatMessage,type Request} from '../domain/workflow.ts'
import {ask,invoke} from '../platform/persistence'
import {useApp,type Controller} from './context'
import {ChatRun} from './ChatRun'
import {verifyGitFlow} from '../platform/gitFlow'
import {syncPlans} from '../application/planActions.ts'
import {persistAgentHandoff} from '../application/agentHandoff.ts'

// A newly created request can be waiting for a slot when the app closes.
export function AutomaticPlanning(){
  const {w,running,locked}=useApp()
  const plan=usePlanning()
  useEffect(()=>{
    if(locked||running.length>=w.limit||readyTurns(w,running).length)return
    const next=w.requests.find(r=>r.autoDeliver&&r.primaryRoot&&!r.paused&&!r.planError&&canFillPlans(r)&&
      !projectsBusy(w,running,r.projectRoots?.filter((p):p is string=>!!p)??[r.primaryRoot]))
    if(next)void plan(next)
  })
  return null
}

async function linkedContent(url:string){
  const source=await invoke<string>('read_requirement_link',{url})
  // A detached template keeps scripts, images and frames inert.
  const template=document.createElement('template')
  template.innerHTML=source
  template.content.querySelectorAll('script,style,noscript,svg,nav,footer,template').forEach(el=>el.remove())
  const body=template.content.querySelector('article,main')??template.content
  const text=body.textContent?.replace(/\s+/g,' ').trim()
  if(!text)throw Error('链接中没有可读取的需求正文。')
  return text
}

export function usePlanning(){
  return planWithHost(useApp())
}

export function planWithHost({w,running,setRunning,edit,notify,loadProject}:
  Pick<Controller,'w'|'running'|'setRunning'|'edit'|'notify'|'loadProject'>){

  return async (r:Request,supplement='')=>{
    const channel=r.talk
    if(!canFillPlans(r)||r.paused||running.some(job=>job.channel===channel))return
    const link=requirementLink(r.brief!)
    if(running.length>=w.limit){edit(()=>{r.planError='并发已满，需求已保存。'});return}
    const read=!!link&&!supplement
    const flow=flowOf(r)
    const firstNode=flow.definition.nodes[0].id
    const conversation=flow.sessions[firstNode]??{...thread(channel.agent),model:channel.model}
    const question:ChatMessage={from:'我',text:supplement||r.brief!,planning:true}
    const run=new ChatRun(question,channel.agent,undefined,channel.model)
    if(!edit(()=>{
      flow.sessions[firstNode]=conversation
      conversation.messages.push(question)
    }))return
    const fail=(text:string)=>edit(()=>{
      r.planError=text
      conversation.messages.push({from:'系统',text,planning:true})
    })
    setRunning(prev=>[...prev,{channel,agent:channel.agent,readingLink:read,run}])
    try{
      const content=supplement||(link?await run.perform('chat.action.readRequirementLink',()=>linkedContent(link.href)):r.brief!)
      run.check()
      if(r.autoDeliver&&r.paused)return
      if(r.paused||!canFillPlans(r))throw Error('需求已暂停或方案已变更。')
      if(read)setRunning(prev=>prev.map(job=>job.channel===channel?{...job,readingLink:false}:job))
      if(content.length>7000)notify('需求正文较长，本次生成使用前 7000 个字符。')
      if(r.gitFlow)await run.perform('chat.action.verifyBranch',()=>verifyGitFlow(r))
      if(r.autoDeliver&&r.paused)return
      const result=await run.ask(live=>ask(channel.agent,planPrompt(r,content.slice(0,7000),guidance(w,r)),channel.model,requestDirectories(r),{pstack:'initial'},live),true)
      const plan=parsePlan(result)
      if(r.autoDeliver&&r.paused)return
      if(r.paused||!canFillPlans(r))throw Error('需求已暂停或方案已变更、修订，已保留现有内容。')

      if(edit(()=>{
        fillPlans(w,r,plan)
        conversation.messages.push({from:channel.agent,text:'已生成产品方案和技术方案。\n\n'+plan.goal,planning:true})
      })&&r.primaryRoot){
        try{
          await run.perform('chat.action.syncPlans',()=>syncPlans(r,edit))
          await run.perform('chat.action.writeHandoff',()=>persistAgentHandoff(r))
          await loadProject(r.primaryRoot,true)
        }catch(error){fail('方案已保存在工作区，项目同步失败。'+String(error))}
      }
    }catch(error){
      fail('方案未生成。'+(error instanceof Error?error.message:String(error)))
    }finally{
      edit(()=>run.finish(run.stopping||r.paused&&r.needsPlan?'stopped':r.planError?'failed':'done'))
      setRunning(prev=>prev.filter(job=>job.channel!==channel))
      run.settle()
    }
  }
}
