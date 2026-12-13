import {recordCheckpoint} from '../domain/checkpoints.ts'
import {acceptVerifiedTask,nextDeliveryNode,prepareDeliveryNode,staleDeliveryFile} from '../domain/autoDelivery.ts'
import {applyReview,applyTests,currentStep,deferAcceptance,guidance,soloGuidance,matchesVersion,repaired,reviewPrompt,reviewTask} from '../domain/automation.ts'
import {autoTests} from '../platform/autoTests.ts'
import {useEffect} from 'react'
import {defaultAgentOptions,supportsFast,type Agent} from '../domain/agents.ts'
import {flowOf,nodeCapability,parseFlowReply,selectNode} from '../domain/requestFlow.ts'
import {continuationPrompt} from '../domain/sessionPrompt.ts'
import {discussProjects} from '../domain/soloProjects.ts'
import {prepareContext} from '../domain/chatAttachments.ts'
import {executionContext,soloContext} from '../domain/chatContext.ts'
import {nodeStage,taskStage} from '../domain/pstack.ts'
import {invalidate,openTask,waiting,type ChatMessage,type QueuedTurn,type Request,type Thread,type Checkpoint} from '../domain/workflow.ts'
import {attributeChanges,planCandidates,readyTurns,runScope,type Target} from '../domain/taskRuns.ts'
import {ChatRun} from './ChatRun'
import {ask,flush} from '../platform/persistence'
import {verifyGitFlow} from '../platform/gitFlow'
import {snapshot} from '../platform/taskChanges.ts'
import {listProject} from '../platform/projects.ts'
import {saveNodePlans,syncPlans} from '../application/planActions.ts'
import {loadAgentHandoff,persistAgentHandoff} from '../application/agentHandoff.ts'
import {isRequestHandoffFile,requestHandoffPath,withRequestPlanPaths} from '../domain/planFiles.ts'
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

  function queueTasks(request:Request,candidates=planCandidates(request)){
    for(const t of candidates){
      const turn=turnFor(t.talk,'请根据需求方案完成当前任务，验证改动并说明结果。',true)
      turn.execute=true
      t.talk.queue=[turn]
    }
  }
  function enqueuePlan(request:Request){
    const candidates=planCandidates(request)
    if(!candidates.length)return notify('没有尚未安排的开发任务')
    edit(()=>queueTasks(request,candidates))
    notify('已安排 '+candidates.length+' 个任务，按依赖执行')
  }

  async function retry(channel:Thread,index:number){
    const question=channel.messages[index]
    const saved=channel.interrupted
    if(saved?.index===index&&(saved.turn.publishOnly||question?.quality)){resume(channel);return}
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
    if(locked)return
    for(const r of w.requests){
      if(!r.autoDeliver||running.some(job=>job.channel===r.talk))continue
      const id=nextDeliveryNode(r)
      if(id)edit(()=>{
        const {channel,text}=prepareDeliveryNode(r,id)
        channel.queue=[turnFor(channel,text,true)]
        if(id==='plan'&&r===w.requests[w.active]&&w.chat<0&&!r.activeNode&&r.selected===1)r.activeNode=id
      })
    }
    for(const target of readyTurns(w,running))void start(target)
  })

  async function start(target:Target){
    const {channel,request,solo,task,node:id}=target
    const turn=channel.queue?.[0]
    if(!turn||channel.active)return
    const {options:tuning,text:input,attachments,retryOf}=turn
    const stage=turn.quality
    if(stage&&(!task||!currentStep(task,stage))){
      edit(()=>{channel.queue!.shift();delete channel.interrupted})
      return
    }
    const reviewing=stage?.kind==='审查',testing=stage?.kind==='测试'||stage?.kind==='验收'
    const separate=reviewing||testing
    const agent=tuning.agent
    const roots=runScope(target).flatMap(p=>p.root&&!w.projects?.some(x=>x.root===p.root&&x.folder)?[p.root]:[])
    const directories=roots.length?{cwd:roots[0],...(roots.length>1?{related:roots.slice(1)}:{})}:undefined
    const scope=JSON.stringify(roots)
    const saved=turn.resume?channel.interrupted:undefined
    const prior=channel.nativeSession
    const continuing=!separate&&(agent==='Codex'||roots.length>0)&&prior?.scope===scope&&prior.agent===agent&&(retryOf===undefined||turn.resume)
    const pstack=id?nodeStage(id):task?taskStage(task):undefined
    const question:ChatMessage={from:'我',quality:stage?.kind,text:input,attachments,retryOf:saved?.index??retryOf}
    const checkpoint:Checkpoint={turn,index:channel.messages.length,started:Date.now(),scope}
    const run=new ChatRun(question,agent,nativeId=>{
      if(!separate&&channel.active===checkpoint)edit(()=>{channel.nativeSession={id:nativeId,agent,scope}})
    },tuning.model)
    const history=channel.messages.slice(0,saved?.index??retryOf)
    const context=prepareContext(input.replace(/^@(Codex|Claude)\s+/i,''),attachments)
    const previous=saved&&channel.messages[saved.index]?.trace
    const continuation=saved?'上次执行中断。请先核对已完成的步骤和当前文件，从剩余工作继续。\n'+
      (previous?.steps.map(s=>s.title+' · '+s.status).join('\n')??'')+'\n'+(previous?.partial?.slice(-2000)??'')+'\n原指令\n':''
    const projectHandoff=request&&requestHandoffPath(request)
    const prompt=continuation+(projectHandoff&&stage?.kind==='修复'?context.prompt.split('\n')[0]:context.prompt)
    const inputWithHistory=continuing?prompt:continuationPrompt(prompt,history)
    const invoke=(message:string)=>run.ask(live=>ask(agent,message,tuning.model,directories,{
      effort:tuning.effort,fast:tuning.fast&&supportsFast(tuning),...(pstack?{pstack}:{}),
      ...(context.images.length?{images:context.images}:{}),sessionId:separate?'':channel.nativeSession?.id??''
    },live),!!id)
    if(!edit(()=>{
      if(solo&&!channel.messages.length&&solo.title==='新会话')solo.title=(input.split('\n')[0]||attachments?.[0]?.name||'新会话').slice(0,30)
      channel.queue!.shift()
      if(!separate&&!continuing)delete channel.nativeSession
      delete channel.interrupted
      delete channel.awaitingReply
      channel.active=checkpoint
      channel.messages.push(question)
    }))return
    setRunning(prev=>[...prev,{channel,agent,run,roots,testing}])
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
    const capture=async()=> (await Promise.all(roots.map(root=>snapshot(root,true)))).flat().filter(f=>!isRequestHandoffFile(f.path))
    let finished=false,handoffChanged=false
    async function collect(interrupted=false){
      if(!task||!request||!checkpoint.baseline||finished)return false
      finished=true
      try{
        const after=await capture()
        let changed=false
        edit(()=>{
          const plain=(files:typeof after)=>files.map(({afterBytes,...file})=>file)
          const resumeRepair=interrupted&&stage?.kind==='修复'&&currentStep(task,stage)
          changed=attributeChanges(request,task,plain(checkpoint.baseline!),plain(after))
          if(changed){
            handoffChanged=true
            recordCheckpoint(task,checkpoint.baseline!,after,input)
          }
          // Keep the same repair attempt when its partial edits advance the version.
          if(changed&&resumeRepair)checkpoint.turn={...checkpoint.turn,quality:{...stage,rev:task.rev}}
          delete task.changesError
        })
        return changed
      }catch(error){edit(()=>{task.changesError=String(error)});return false}
    }
    try{
      if(saved&&saved.scope!==scope)throw Error('工作目录已变化。请恢复原项目后继续，或重新发送指令。')
      if(turn.publishOnly&&request){
        await run.perform('写入需求交接',()=>persistAgentHandoff(request))
        run.finish('done')
        return
      }
      if(request){
        if(request.gitFlow)await run.perform('核对工作区分支',()=>verifyGitFlow(request))
        if(projectHandoff&&!request.needsPlan)
          await run.perform('同步方案文档',()=>syncPlans(request,edit))
      }
      const loadHandoff=()=>projectHandoff?run.perform('读取项目交接文件',()=>loadAgentHandoff(request!)):undefined
      let handoff=await loadHandoff()
      if(task&&request&&((stage&&!currentStep(task,stage))||waiting(request,task).length))
        throw Error('方案或前置任务版本已变化。请核对任务状态后继续。')
      run.check()
      if(task&&task.kind!=='设计'&&roots.length){
        try{checkpoint.baseline=saved?.baseline??await capture();edit(()=>{})}
        catch(error){edit(()=>{task.changesError=String(error)})}
      }
      await flush()
      if(stage&&task&&request){
        if(!checkpoint.baseline||!matchesVersion(task,checkpoint.baseline)){
          edit(()=>{
            run.finish('done')
            task.changesError='磁盘变更与任务记录不一致，请从「变更」重新关联后送审。'
            channel.messages.push({from:'系统',text:task.changesError})
          })
          return
        }
        if(stage.kind==='验收'){
          edit(()=>{
            run.finish('done')
            if(acceptVerifiedTask(request,task)){
              handoffChanged=true
              channel.messages.push({from:'系统',text:'已自动验收 · v'+stage.rev})
            }
            else deferAcceptance(request,task,stage)
          })
          return
        }
        if(testing){
          const result=await run.perform('运行项目测试',()=>autoTests(roots))
          run.check()
          const current=await capture()
          edit(()=>{
            run.finish('done')
            if(!matchesVersion(task,current)){
              task.changesError='测试期间任务文件已改变，请重新关联变更并审查。'
              channel.messages.push({from:'系统',text:task.changesError})
            }else{
              const summary=applyTests(request,task,stage,result)
              const accepted=acceptVerifiedTask(request,task)
              handoffChanged=true
              channel.messages.push({from:'系统',text:accepted?summary.replace('测试通过，待验收','测试通过，已自动验收'):summary})
            }
          })
          return
        }
      }
      if(!id||!request){
        if(solo)question.context=soloContext(w,solo)
        let message=(solo?soloGuidance(w,solo):'')+inputWithHistory
        if(task&&request){
          const current=handoff?.workflow.tasks.find(t=>t.id===task.id)
          if(handoff&&(!current||current.rev!==task.rev))throw Error('任务版本已变化，请重新读取项目交接文件。')
          const source=current??task
          const dependencies=source.deps.map(dep=>(handoff?.workflow.tasks??request.tasks).find(t=>t.id===dep)!).map(t=>({
            task:'T'+t.id+' '+t.name,version:t.rev,result:t.result?.slice(-1500),evidence:t.evidence
          }))
          question.context=executionContext(w,request,task,!handoff)
          if(handoff)question.context.push({kind:'上游成果',label:'需求交接',path:handoff.path})
          const plans=handoff?.plans??request.tasks.filter(t=>t.kind==='设计').flatMap(t=>t.files.map(f=>f.text))
          const details={需求:handoff?.workflow.requirement.title??request.title,任务:'T'+source.id+' '+source.name,
            任务说明:source.description,验收条件:source.acceptanceCriteria,项目:runScope(target).map(p=>p.name),
            版本:source.rev,前置成果:dependencies,方案:plans,项目交接:handoff?.path,
            ...(current&&stage?.kind==='修复'?{修复反馈:current.reason,验证记录:current.verification}:{})}
          message=JSON.stringify(details)+'\n'+guidance(w,request,task,handoff?.workflow.contracts)+
            (reviewing?reviewPrompt(task,current?.reviewContext):message)
          if(request.autoDeliver&&!reviewing)
            message+='\n请在工作区保留本轮文件改动，交由 Ply2 按需求的开发方式统一处理提交。说明实现与实测结果，最终验收由 Ply2 在独立审查和测试后判定。'
          message=withRequestPlanPaths(request,message)
        }
        const reply=solo?await discussProjects(w,solo,message,invoke,fn=>run.perform('查询已有项目',fn)):{text:await invoke(message)}
        const answer=reply.text
        const changed=await collect()
        edit(()=>{
          run.finish('done')
          if(request&&task&&stage&&reviewing){
            if(changed||task.changesError){
              task.phase='审查'
              channel.messages.push({from:'系统',text:'审查期间变更已更新，需要重新核对当前版本。'})
            }else{
              handoffChanged=true
              channel.messages.push({from:agent,text:applyReview(request,task,stage,agent,answer)})
            }
            return
          }
          channel.messages.push({from:agent,...reply})
          if(request&&task)handoffChanged=true
          if(request&&task&&stage?.kind==='修复'){
            handoffChanged=true
            repaired(request,task,stage,answer,changed||!!turn.resume)
          }else if(request&&task&&task.kind!=='设计'&&(turn.execute||changed)){
            handoffChanged=true
            task.result=answer
            task.phase='审查'
            if(request.autoDeliver&&!task.changes?.length&&!task.changesError)
              task.reason='未检测到任务改动，请核对实现和项目目录。'
            if(turn.execute||request.autoDeliver)reviewTask(request,task,tuning)
          }
        })
        return
      }
      const outputs:unknown[]=[]
      const queries=new Set<string>()
      const deferNode=(reply?:QueuedTurn['deferredNode'])=>edit(()=>{
        run.finish('done')
        ;(channel.queue??=[]).unshift({...turn,id:crypto.randomUUID(),deferredNode:reply})
      })
      let deferred=turn.deferredNode
      for(;;){
        if(request.paused&&request.autoDeliver){deferNode(deferred);return}
        if(request.paused)throw Error('需求已暂停')
        const capability=nodeCapability(request,id,undefined,handoff)
        question.context=[...new Map([...(question.context??[]),...executionContext(w,request,id)]
          .map(reference=>[JSON.stringify(reference),reference])).values()]
        if(handoff&&!question.context.some(reference=>reference.path===handoff?.path))
          question.context.push({kind:'上游成果',label:'需求交接',path:handoff.path})
        const answer=deferred?.snapshot===capability.snapshot?deferred.answer:
          await invoke(capability.prompt(guidance(w,request,undefined,handoff?.workflow.contracts)+inputWithHistory,outputs))
        deferred=undefined
        if(request.paused&&request.autoDeliver){deferNode({snapshot:capability.snapshot,answer});return}
        const {message,calls}=parseFlowReply(answer)
        if(request.autoDeliver&&(id==='review'||id==='archive')&&calls.at(-1)?.name==='advance_node'){
          const stale=await run.perform('核对已验收文件',async()=>{
            const committed=new Set(request.tasks.flatMap(t=>t.changes?.filter(f=>f.commit).map(f=>f.root)??[]))
            const heads=new Map(await Promise.all([...committed].map(async root=>[root,(await listProject(root)).head] as const)))
            return staleDeliveryFile(request,await capture(),heads)
          })
          run.check()
          if(request.paused){deferNode({snapshot:capability.snapshot,answer});return}
          if(stale){
            edit(()=>{
              invalidate(request,stale.task)
              handoffChanged=true
              stale.task.changesError=stale.path+' 在验收后已变化，请重新关联并审查。'
              channel.messages.push({from:'系统',text:stale.task.changesError})
              run.finish('done')
            })
            return
          }
        }
        const receipts:string[]=[]
        const execute=()=>calls.length?capability.execute(calls,text=>receipts.push(text),(call,status)=>run.record(call,status)):[]
        let followUp=false
        const failReply=(error:unknown)=>{
          run.finish('failed')
          receipts.push(error instanceof Error?error.message:String(error))
        }
        const publishReply=(results:ReturnType<typeof execute>)=>{
          if(results.some(result=>!result.query))handoffChanged=true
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
            if(advanced&&id==='plan'&&request.autoDeliver){
              const candidates=planCandidates(request)
              queueTasks(request,candidates)
              if(candidates.length&&w.chat<0&&w.requests[w.active]===request&&request.activeNode==='plan')
                openTask(w,w.active,candidates[0])
            }
            if(!advanced&&message&&!calls.length&&flowOf(request).current===id)channel.awaitingReply=message
            const summary=flowOf(request).results[id]
            if(advanced&&summary!==message)channel.messages.push({from:agent,text:summary})
            followUp=results.length>0&&!advanced&&(results.some(x=>x.query)||!message||!!request.autoDeliver)
          }catch(error){failReply(error)}
          for(const text of receipts)channel.messages.push({from:'系统',text})
        }
        const writingPlan=calls.some(call=>call.name==='write_plan')
        if(projectHandoff&&calls.some(call=>call.name!=='get_workflow'&&call.name!=='read_task')){
          await run.perform(writingPlan?'保存方案文档':'写入需求交接',()=>saveNodePlans(request,()=>{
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
        handoff=await loadHandoff()
        run.check()
      }
    }catch(error){
      if(!testing)await collect(true)
      edit(()=>{
        run.finish(run.stopping?'stopped':'failed')
        if(!run.stopping){
          if(!separate&&String(error).includes('原生会话不可用'))delete channel.nativeSession
          channel.messages.push({from:'系统',text:String(error)})
          if(!turn.automatic&&!channel.draft&&!channel.attachments?.length&&!attachments?.length)channel.draft=input
        }
      })
    }finally{
      if(projectHandoff&&handoffChanged&&!run.stopping){
        try{await run.perform('写入需求交接',()=>persistAgentHandoff(request!))}
        catch(error){
          if(question.trace?.outcome==='done'){
            checkpoint.turn={...turn,quality:undefined,publishOnly:true,text:'重试写入需求交接'}
          }
          run.finish('failed')
          edit(()=>channel.messages.push({from:'系统',text:'需求交接写入失败。'+String(error)}))
        }
        run.finish(question.trace?.outcome??'done')
      }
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
      run.settle()
      for(const root of roots)void loadProject(root,true).catch(error=>notify(String(error)))
    }
  }
  return {showNode,openNode,send,retry,enqueuePlan,resume}
}
