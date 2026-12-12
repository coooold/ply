import {useEffect} from 'react'
import {defaultAgentOptions,supportsFast,type Agent} from '../domain/agents.ts'
import {flowOf,nodeCapability,parseFlowReply,selectNode} from '../domain/requestFlow.ts'
import {continuationPrompt} from '../domain/sessionPrompt.ts'
import {prepareContext} from '../domain/chatAttachments.ts'
import {executionContext} from '../domain/chatContext.ts'
import {nodeStage,taskStage} from '../domain/pstack.ts'
import {label,type ChatMessage,type QueuedTurn,type Request,type Thread,type Checkpoint} from '../domain/workflow.ts'
import {attributeChanges,planCandidates,readyTurns,runScope,type Target} from '../domain/taskRuns.ts'
import {ChatRun} from './ChatRun'
import {ask,flush} from '../platform/persistence'
import {verifyGitFlow} from '../platform/gitFlow'
import {snapshot} from '../platform/taskChanges.ts'
import {saveNodePlans,syncPlans} from '../application/planActions.ts'
import {withRequestPlanPaths} from '../domain/planFiles.ts'
import type {Controller} from './context'

export const defaultsFor=(channel:Thread,agent:Agent)=>
  defaultAgentOptions(agent,agent===channel.agent?channel.model||undefined:undefined)

type SessionHost=Pick<Controller,'w'|'edit'|'running'|'setRunning'|'loadProject'|'notify'|'locked'>

function turnFor(channel:Thread,text:string,automatic:boolean,retryOf?:number):QueuedTurn{
  const options=channel.composer??defaultsFor(channel,channel.agent)
  const tagged=text.match(/^@(Codex|Claude)\s+(.+)$/is)
  const agent=tagged?(tagged[1].toLowerCase()==='claude'?'Claude':'Codex'):options.agent
  const attachments=retryOf!==undefined?channel.messages[retryOf]?.attachments:automatic?undefined:channel.attachments
  return {id:crypto.randomUUID(),at:Date.now(),text,automatic,retryOf,attachments,
    options:agent===options.agent?{...options}:defaultsFor(channel,agent)}
}

export function useSessionActions({w,edit,running,setRunning,loadProject,notify,locked}:SessionHost){
  function showNode(r:Request,id:string){
    return edit(()=>selectNode(w,r,id))
  }
  function openNode(request:Request,id:string){
    if(!showNode(request,id))return
    const flow=flowOf(request)
    if(flow.sessions[id].active||flow.sessions[id].queue?.length)return
    const title=flow.definition.nodes.find(n=>n.id===id)!.title
    void send(flow.sessions[id],'请执行「'+title+'」节点。')
  }

  function enqueuePlan(request:Request){
    const candidates=planCandidates(request)
    if(!candidates.length)return notify('没有尚未安排的开发任务')
    edit(()=>{
      for(const t of candidates){
        const turn=turnFor(t.talk,'请根据需求方案完成当前任务，验证改动并说明结果。',true)
        turn.execute=true
        t.talk.queue=[turn]
      }
    })
    notify('已安排 '+candidates.length+' 个任务，按依赖执行')
  }

  async function retry(channel:Thread,index:number){
    const question=channel.messages[index]
    if(question?.from==='我')await send(channel,question.text,question.retryOf??index)
  }
  function resume(channel:Thread){
    const saved=channel.interrupted
    if(!saved)return
    edit(()=>{
      const queue=channel.queue??=[]
      queue.unshift({...saved.turn,id:crypto.randomUUID(),at:Date.now(),resume:true})
      if(channel.draft===saved.turn.text)channel.draft=''
      delete channel.hold
    })
  }
  async function send(channel:Thread,automatic?:string,retryIndex?:number,execute=false){
    const text=(automatic??channel.draft).trim()
    const turn=turnFor(channel,text,automatic!==undefined,retryIndex)
    if(execute)turn.execute=true
    if(!text&&!turn.attachments?.length)return false
    return edit(()=>{
      const queue=channel.queue??=[]
      if(channel.hold){
        delete channel.hold
        delete channel.interrupted
        queue.unshift(turn)
      }else queue.push(turn)
      if(automatic===undefined){channel.draft='';delete channel.attachments}
      else if(retryIndex!==undefined&&channel.draft.trim()===text)channel.draft=''
    })
  }

  // Re-evaluate after every workspace or running-set change. Claim slots before the first await.
  useEffect(()=>{
    if(!locked)for(const target of readyTurns(w,running))void start(target)
  })

  async function start(target:Target){
    const {channel,request,solo,task,node:id}=target
    const turn=channel.queue?.[0]
    if(!turn||channel.active)return
    const {options:tuning,text:input,attachments,retryOf}=turn
    const agent=tuning.agent
    const roots=runScope(target).flatMap(p=>p.root&&!w.projects?.some(x=>x.root===p.root&&x.folder)?[p.root]:[])
    const directories=roots.length?{cwd:roots[0],...(roots.length>1?{related:roots.slice(1)}:{})}:undefined
    const scope=JSON.stringify(roots)
    const saved=turn.resume?channel.interrupted:undefined
    const prior=channel.nativeSession
    const continuing=(agent==='Codex'||roots.length>0)&&prior?.scope===scope&&prior.agent===agent&&(retryOf===undefined||turn.resume)
    const pstack=id?nodeStage(id):task?taskStage(task):undefined
    const question:ChatMessage={from:'我',text:input,attachments,retryOf:saved?.index??retryOf}
    const checkpoint:Checkpoint={turn,index:channel.messages.length,started:Date.now(),scope}
    const run=new ChatRun(question,agent,nativeId=>{
      if(channel.active===checkpoint)edit(()=>{channel.nativeSession={id:nativeId,agent,scope}})
    },tuning.model)
    const history=channel.messages.slice(0,saved?.index??retryOf)
    const context=prepareContext(input.replace(/^@(Codex|Claude)\s+/i,''),attachments)
    const previous=saved&&channel.messages[saved.index]?.trace
    const continuation=saved?'上次执行中断。请先核对已完成的步骤和当前文件，从剩余工作继续。\n'+
      (previous?.steps.map(s=>s.title+' · '+s.status).join('\n')??'')+'\n'+(previous?.partial?.slice(-2000)??'')+'\n原指令\n':''
    const prompt=continuation+context.prompt
    const inputWithHistory=continuing?prompt:continuationPrompt(prompt,history)
    const invoke=(message:string)=>run.ask(live=>ask(agent,message,tuning.model,directories,{
      effort:tuning.effort,fast:tuning.fast&&supportsFast(tuning),...(pstack?{pstack}:{}),
      ...(context.images.length?{images:context.images}:{}),sessionId:channel.nativeSession?.id??''
    },live),!!id)
    if(!edit(()=>{
      if(solo&&!channel.messages.length&&solo.title==='新会话')solo.title=(input.split('\n')[0]||attachments?.[0]?.name||'新会话').slice(0,30)
      channel.queue!.shift()
      if(!continuing)delete channel.nativeSession
      delete channel.interrupted
      delete channel.awaitingReply
      channel.active=checkpoint
      channel.messages.push(question)
    }))return
    setRunning(prev=>[...prev,{channel,agent,run,roots}])
    // The native process can disappear without a final event if the window closes.
    let timer:ReturnType<typeof setTimeout>|undefined
    function saveProgress(){
      if(timer!==undefined)clearTimeout(timer)
      timer=undefined
      if(channel.active!==checkpoint||question.trace)return
      checkpoint.steps=run.actions.map(step=>({...step}))
      checkpoint.rounds=run.rounds.map(round=>({...round}))
      checkpoint.partial=run.text.slice(-4000)
      edit(()=>{})
    }
    const unsubscribe=run.subscribe(()=>{
      if(timer===undefined)timer=setTimeout(saveProgress,1200)
    })
    window.addEventListener('pagehide',saveProgress)
    const capture=async()=> (await Promise.all(roots.map(snapshot))).flat()
    let finished=false
    async function collect(){
      if(!task||!request||!checkpoint.baseline||finished)return false
      finished=true
      try{
        const after=await capture()
        let changed=false
        edit(()=>{
          changed=attributeChanges(request,task,checkpoint.baseline!,after)
          delete task.changesError
        })
        return changed
      }catch(error){edit(()=>{task.changesError=String(error)});return false}
    }
    try{
      if(saved&&saved.scope!==scope)throw Error('工作目录已变化。请恢复原项目后继续，或重新发送指令。')
      if(request){
        if(request.gitFlow)await run.perform('核对工作区分支',()=>verifyGitFlow(request))
        if((id||task?.kind==='设计')&&(request.primaryRoot||request.projectRoots?.[0])&&!request.needsPlan)
          await run.perform('同步方案文档',()=>syncPlans(request,edit))
      }
      if(task&&task.kind!=='设计'&&roots.length){
        try{checkpoint.baseline=saved?.baseline??await capture();edit(()=>{})}
        catch(error){edit(()=>{task.changesError=String(error)})}
      }
      await flush()
      if(!id||!request){
        let message=inputWithHistory
        if(task&&request){
          const dependencies=task.deps.map(dep=>request.tasks.find(t=>t.id===dep)!).map(t=>({
            task:label(t),version:t.rev,result:t.result?.slice(-1500),evidence:t.evidence
          }))
          const needsPlanText=task.scopedProject&&request.primaryRoot!==roots[0]
          const plans=needsPlanText?request.tasks.filter(t=>t.kind==='设计').flatMap(t=>t.files.map(f=>f.text)):undefined
          question.context=executionContext(request,task,needsPlanText)
          const details={需求:request.title,任务:label(task),项目:runScope(target).map(p=>p.name),版本:task.rev,前置成果:dependencies,方案:plans}
          message=JSON.stringify(details)+'\n'+message
          if(!needsPlanText)message=withRequestPlanPaths(request,message)
        }
        const answer=await invoke(message)
        const changed=await collect()
        edit(()=>{
          run.finish('done')
          channel.messages.push({from:agent,text:answer})
          if(task&&task.kind!=='设计'&&(turn.execute||changed)){
            task.result=answer
            task.phase='审查'
          }
        })
        return
      }
      const outputs:unknown[]=[]
      const queries=new Set<string>()
      for(;;){
        if(request.paused)throw Error('需求已暂停')
        const capability=nodeCapability(request,id)
        question.context=[...new Map([...(question.context??[]),...executionContext(request,id)]
          .map(reference=>[JSON.stringify(reference),reference])).values()]
        const answer=await invoke(capability.prompt(inputWithHistory,outputs))
        const {message,calls}=parseFlowReply(answer)
        const receipts:string[]=[]
        const execute=()=>calls.length?capability.execute(calls,text=>receipts.push(text),(call,status)=>run.record(call,status)):[]
        let followUp=false
        const failReply=(error:unknown)=>{
          run.finish('failed')
          receipts.push(error instanceof Error?error.message:String(error))
        }
        const publishReply=(results:ReturnType<typeof execute>)=>{
          try{
            if(message)channel.messages.push({from:agent,text:message})
            for(const [i,result] of results.entries()){
              const output={call:calls[i],result:result.result}
              const key=JSON.stringify(output)
              if(queries.has(key))throw Error('工具返回结果未变化，请补充节点指令。')
              queries.add(key)
              outputs.push(output)
            }
            const advanced=results.at(-1)?.name==='advance_node'
            if(!advanced&&message&&!calls.length&&flowOf(request).current===id)channel.awaitingReply=message
            const summary=flowOf(request).results[id]
            if(advanced&&summary!==message)channel.messages.push({from:agent,text:summary})
            followUp=results.length>0&&!advanced&&(results.some(x=>x.query)||!message)
          }catch(error){failReply(error)}
          for(const text of receipts)channel.messages.push({from:'系统',text})
        }
        if((request.primaryRoot||request.projectRoots?.[0])&&calls.some(call=>call.name==='write_plan')){
          await run.perform('保存方案文档',()=>saveNodePlans(request,()=>{
            run.check()
            return capability.preview(calls)
          },()=>{
            let failure:{error:unknown}|undefined
            const edited=edit(()=>{
              try{publishReply(execute())}
              catch(error){failure={error}}
            })
            if(failure)throw failure.error
            if(!edited)throw Error('方案保存失败。')
          }))
        }else edit(()=>{
          try{publishReply(execute())}
          catch(error){failReply(error);for(const text of receipts)channel.messages.push({from:'系统',text})}
        })
        if(!followUp){
          if(!question.trace)run.finish('done')
          return
        }
      }
    }catch(error){
      await collect()
      edit(()=>{
        run.finish(run.stopping?'stopped':'failed')
        if(!run.stopping){
          if(String(error).includes('原生会话不可用'))delete channel.nativeSession
          channel.messages.push({from:'系统',text:String(error)})
          if(!turn.automatic&&!channel.draft&&!channel.attachments?.length&&!attachments?.length)channel.draft=input
        }
      })
    }finally{
      unsubscribe()
      window.removeEventListener('pagehide',saveProgress)
      clearTimeout(timer)
      edit(()=>{
        if(question.trace?.outcome!=='done'){
          channel.hold=run.stopping?'已停止':'失败'
          channel.interrupted={...checkpoint,baseline:undefined}
        }
        delete channel.active
      })
      setRunning(prev=>prev.filter(job=>job.channel!==channel))
      for(const root of roots)void loadProject(root,true).catch(error=>notify(String(error)))
    }
  }
  return {showNode,openNode,send,retry,enqueuePlan,resume}
}
