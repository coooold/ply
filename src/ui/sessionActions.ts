import {recordCheckpoint} from '../domain/checkpoints.ts'
import {acceptVerifiedTask,nextDeliveryNode,prepareDeliveryNode,staleDeliveryFile} from '../domain/autoDelivery.ts'
import {applyReview,applyTests,currentStep,deferAcceptance,guidance,soloGuidance,matchesVersion,repaired,reviewPrompt,reviewTask} from '../domain/automation.ts'
import {testReceiptText} from '../domain/testReports.ts'
import {autoTests} from '../platform/autoTests.ts'
import {useEffect,useRef} from 'react'
import {conversationOptions,supportsFast} from '../domain/agents.ts'
import {flowOf,InvalidToolCallsError,nodeCapability,parseFlowReply,selectNode,type ToolCall} from '../domain/requestFlow.ts'
import {continuationPrompt} from '../domain/sessionPrompt.ts'
import {attachmentDisplayName,prepareContext} from '../domain/chatAttachments.ts'
import {executionContext,soloContext} from '../domain/chatContext.ts'
import {nodeStage,taskStage} from '../domain/pstack.ts'
import {invalidate,openTask,waiting,type ChatMessage,type QueuedTurn,type Request,type Thread,type Checkpoint} from '../domain/workflow.ts'
import {taskDecision} from '../domain/conversation.ts'
import {attributeChanges,blocked,nextTurn,planCandidates,readyTurns,runScope,targets,type Target} from '../domain/taskRuns.ts'
import {ChatRun} from './ChatRun'
import {ask,flush} from '../platform/persistence'
import {verifyGitFlow} from '../platform/gitFlow'
import {readCommittedChanges,snapshot} from '../platform/taskChanges.ts'
import {saveNodePlans,syncPlans} from '../application/planActions.ts'
import {loadAgentHandoff,persistAgentHandoff} from '../application/agentHandoff.ts'
import {isRequestHandoffFile,requestHandoffPath,withRequestPlanPaths} from '../domain/planFiles.ts'
import {projectsBusy} from '../domain/directories.ts'
import {createI18n,errorText,LocalizedError} from '../i18n/messages.ts'
import type {Controller} from './context'
import {conversationOptionsTool,conversationTools} from './conversationTools'
import {planWithHost} from './usePlanning'

export {defaultsFor} from '../domain/agents.ts'

type SessionHost=Pick<Controller,'w'|'edit'|'running'|'setRunning'|'loadProject'|'notify'|'locked'|'exclusive'|'showChanges'|'modal'>&
  Pick<Parameters<typeof conversationTools>[3],'saveConversationOptions'>
const parseConversationReply=(reply:string)=>parseFlowReply(reply,conversationOptionsTool)

function turnFor(channel:Thread,text:string,automatic:boolean,retryOf?:number):QueuedTurn{
  const attachments=retryOf!==undefined?channel.messages[retryOf]?.attachments:automatic?undefined:channel.attachments
  return {id:crypto.randomUUID(),at:Date.now(),text,automatic,retryOf,attachments,options:conversationOptions(channel)}
}

export function useSessionActions(host:SessionHost){
  const {w,edit,running,setRunning,loadProject,notify,locked}=host
  const runningJobs=useRef(running)
  runningJobs.current=running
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

  async function send(channel:Thread,automatic?:string,retryIndex?:number,execute=false){
    const text=(automatic??channel.draft).trim()
    const turn=turnFor(channel,text,automatic!==undefined,retryIndex)
    if(execute)turn.execute=true
    if(!text&&!turn.attachments?.length)return false
    return edit(()=>{
      const queue=channel.queue??=[]
      const target=automatic===undefined?targets(w).find(item=>item.channel===channel):undefined
      // A blocked turn can still ask the Agent to resolve its own blocker. A
      // request about queued messages must be considered before those messages.
      if(target&&(!!blocked(target)||!!target.request?.planError&&target.node===target.request.flow?.definition.nodes[0]?.id||
        queue.length>0&&/排队|队列|queued|queue/i.test(text)))turn.control=true
      if(target?.task&&channel.pending)
        turn.editConfirmationId=channel.pending.confirmationId??=crypto.randomUUID()
      if(target?.task)turn.taskDecision=taskDecision(target.task,text)
      if(channel.hold&&!turn.control){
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
    const tr:ReturnType<typeof createI18n>['t']=(key,params)=>createI18n(w.settings.locale).t(key,params)
    const queued=nextTurn(target)
    if(!queued||channel.active)return
    const turn=!queued.automatic&&!queued.resume&&!queued.quality&&!queued.publishOnly&&queued.deferredNode===undefined?
      {...queued,options:conversationOptions(channel)}:queued
    const control=!!turn.control
    const {options:tuning,text:input,attachments,retryOf}=turn
    const stage=turn.quality
    if(stage&&(!task||!currentStep(task,stage))){
      edit(()=>{channel.queue!.splice(channel.queue!.indexOf(queued),1);delete channel.interrupted})
      return
    }
    const reviewing=stage?.kind==='审查',testing=stage?.kind==='测试'||stage?.kind==='验收'
    const separate=reviewing||testing||control
    const agent=tuning.agent
    const roots=control?[]:runScope(target).flatMap(p=>p.root&&!w.projects?.some(x=>x.root===p.root&&x.folder)?[p.root]:[])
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
    const context=prepareContext(input,attachments)
    const previous=saved&&channel.messages[saved.index]?.trace
    const continuation=saved?'上次执行中断。请先核对已完成的步骤和当前文件，从剩余工作继续。\n'+
      (previous?.steps.map(s=>s.title+' · '+s.status).join('\n')??'')+'\n'+(previous?.partial?.slice(-2000)??'')+'\n原指令\n':''
    const projectHandoff=request&&requestHandoffPath(request)
    const prompt=continuation+(projectHandoff&&stage?.kind==='修复'?context.prompt.split('\n')[0]:context.prompt)
    const inputWithHistory=continuing?prompt:continuationPrompt(prompt,history)
    const invoke=(message:string,structured=!!id||control)=>run.ask(live=>ask(agent,message,tuning.model,directories,{
      effort:tuning.effort,fast:tuning.fast&&supportsFast(tuning),...(pstack&&!control?{pstack}:{}),
      ...(context.images.length?{images:context.images}:{}),sessionId:separate?'':channel.nativeSession?.id??''
    },live),structured)
    let retryPlanning:Request|undefined
    const toolOperations={...host,send,queueTasks,
      projectBusy:(roots:string[])=>projectsBusy(w,runningJobs.current.filter(job=>job.channel!==channel),roots),
      retryPlanning:(r:Request)=>{retryPlanning=r},
      syncPlanning:(r:Request)=>run.perform('chat.action.syncPlans',async()=>{
        await syncPlans(r,edit)
        await persistAgentHandoff(r)
        if(r.primaryRoot)await loadProject(r.primaryRoot,true)
        edit(()=>{delete r.planError})
      })}
    const tools=conversationTools(w,target,turn,toolOperations,checkpoint)
    async function askConversation(message:string){
      const reply=parseConversationReply(await invoke(tools.prompt(message)))
      const call=reply.calls[0]
      if(reply.calls.length!==1||call.name!=='list_projects'||!tools.has(call.name))return reply
      const result=await tools.execute(call)
      run.record(call,'done')
      return parseConversationReply(await invoke(tools.prompt(message,{call:call.name,result:JSON.parse(result)})))
    }
    function finishTool(call:ToolCall,output:string,failed:boolean,message=''){
      run.record(call,failed?'failed':'done')
      edit(()=>{
        if(message&&!failed)channel.messages.push({from:agent,text:message})
        channel.messages.push({from:'系统',text:output})
        if(failed&&call.name===conversationOptionsTool)checkpoint.continueQueue=true
        run.finish(failed?'failed':'done')
      })
    }
    async function handleTool(message:string,calls:ToolCall[]){
      run.check()
      const configCall=calls.find(call=>call.name===conversationOptionsTool)
      if(calls.length!==1&&!configCall)throw new LocalizedError('chat.tool.single')
      const call=configCall??calls[0]
      const translate=configCall&&createI18n(w.settings.locale).t
      let output:string
      let failed=false
      try{
        if(translate&&calls.length!==1)throw Error(translate('chat.optionsTool.single'))
        // A submission may include files this very turn just produced. Bind
        // the action to the version created by collection in that one case.
        const capability=call.name==='update_task_stage'&&call.arguments.action==='submit'&&collectedChanges?
          conversationTools(w,target,turn,toolOperations):tools
        output=await capability.execute(call,()=>run.check())
        if(task&&(call.name==='edit_task'||call.name==='update_task_stage'))handoffChanged=true
      }catch(error){
        if(configCall)run.check()
        output=errorText(error,tr)
        failed=true
      }
      finishTool(call,output,failed,message)
    }
    if(!edit(()=>{
      if(solo&&!channel.messages.length&&(solo.untitled??solo.title==='新会话')){
        const first=attachments?.[0]
        const translate=createI18n(w.settings.locale).t
        const title=input.split('\n')[0]||(first&&attachmentDisplayName(first,()=>translate('chat.clipboardImage')))||
          translate('sidebar.untitled')
        solo.title=title.slice(0,30)
        delete solo.untitled
      }
      channel.queue!.splice(channel.queue!.indexOf(queued),1)
      if(!separate&&!continuing)delete channel.nativeSession
      if(!control)delete channel.interrupted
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
    const committedChanges=()=>readCommittedChanges(task?.changes??[])
    let collectedFiles:Awaited<ReturnType<typeof capture>>|undefined
    let finished=false,handoffChanged=false,collectedChanges=false
    async function collect(interrupted=false){
      if(!task||!request||!checkpoint.baseline||finished)return false
      finished=true
      try{
        const after=await capture()
        collectedFiles=after
        let changed=false
        edit(()=>{
          const plain=(files:typeof after)=>files.map(({afterBytes,...file})=>file)
          const resumeRepair=interrupted&&stage?.kind==='修复'&&currentStep(task,stage)
          changed=attributeChanges(request,task,plain(checkpoint.baseline!),plain(after))
          if(changed){
            collectedChanges=true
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
      if(control){
        await flush()
        const {message,calls}=await askConversation(inputWithHistory)
        if(calls.length)await handleTool(message,calls)
        else edit(()=>{channel.messages.push({from:agent,text:message});run.finish('done')})
        return
      }
      if(saved&&saved.scope!==scope)throw new LocalizedError('chat.run.directoryChanged')
      if(turn.publishOnly&&request){
        await run.perform('chat.action.writeHandoff',()=>persistAgentHandoff(request))
        run.finish('done')
        return
      }
      if(request){
        if(request.gitFlow)await run.perform('chat.action.verifyBranch',()=>verifyGitFlow(request))
        if(projectHandoff&&!request.needsPlan)
          await run.perform('chat.action.syncPlans',()=>syncPlans(request,edit))
      }
      const loadHandoff=()=>projectHandoff?run.perform('chat.action.readHandoff',()=>loadAgentHandoff(request!)):undefined
      let handoff=await loadHandoff()
      if(task&&request&&((stage&&!currentStep(task,stage))||waiting(request,task).length))
        throw new LocalizedError('chat.run.dependenciesChanged')
      run.check()
      if(task&&task.kind!=='设计'&&roots.length){
        try{checkpoint.baseline=saved?.baseline??await capture();edit(()=>{})}
        catch(error){edit(()=>{task.changesError=String(error)})}
      }
      await flush()
      if(stage&&task&&request){
        const current=saved?await capture():checkpoint.baseline
        const committed=await committedChanges()
        run.check()
        if(!currentStep(task,stage))throw new LocalizedError('chat.tool.stageVersion')
        if(!current||!matchesVersion(task,current,committed)){
          edit(()=>{
            run.finish('done')
            task.changesError=tr('chat.quality.missingChanges')
            channel.messages.push({from:'系统',text:task.changesError})
          })
          return
        }
        if(stage.kind==='验收'){
          edit(()=>{
            run.finish('done')
            if(acceptVerifiedTask(request,task)){
              handoffChanged=true
              channel.messages.push({from:'系统',text:tr('chat.quality.accepted',{version:String(stage.rev)})})
            }
            else deferAcceptance(request,task,stage)
          })
          return
        }
        if(testing){
          const result=await run.perform('chat.action.runTests',()=>autoTests(roots))
          const current=await capture()
          const committed=await committedChanges()
          run.check()
          if(!currentStep(task,stage))throw new LocalizedError('chat.tool.stageVersion')
          edit(()=>{
            run.finish('done')
            if(!matchesVersion(task,current,committed)){
              task.changesError=tr('chat.quality.testChanges')
              channel.messages.push({from:'系统',text:task.changesError})
            }else{
              const receipt=applyTests(request,task,stage,result,tr)
              if(!receipt){
                channel.messages.push({from:'系统',text:tr('chat.quality.staleTests')})
                return
              }
              const testReceipt=acceptVerifiedTask(request,task)?{...receipt,state:'accepted' as const}:receipt
              handoffChanged=true
              channel.messages.push({from:'系统',text:testReceiptText(testReceipt,tr),testReceipt})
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
          if(handoff&&(!current||current.rev!==task.rev))throw new LocalizedError('chat.flow.staleTask')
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
        const reply=reviewing||stage?.kind==='修复'?{message:await invoke(message),calls:[]}:await askConversation(message)
        const answer=reply.message
        const changed=await collect()
        const staleReview=reviewing&&task&&!changed&&!task.changesError&&
          (!collectedFiles||!matchesVersion(task,collectedFiles,await committedChanges()))
        if(reviewing)run.check()
        if(reply.calls.length){
          await handleTool(answer,reply.calls)
          return
        }
        edit(()=>{
          run.finish('done')
          if(request&&task&&stage&&reviewing){
            if(changed||task.changesError||staleReview){
              task.phase='审查'
              if(staleReview)task.changesError=tr('chat.quality.missingChanges')
              channel.messages.push({from:'系统',text:tr('chat.quality.reviewChanges')})
            }else{
              handoffChanged=true
              channel.messages.push({from:agent,text:applyReview(request,task,stage,agent,answer,tr)})
            }
            return
          }
          delete channel.awaitingReply
          channel.messages.push({from:agent,text:answer})
          if(request&&task)handoffChanged=true
          if(request&&task&&stage?.kind==='修复'){
            handoffChanged=true
            repaired(request,task,stage,answer,changed||!!turn.resume)
          }else if(request&&task&&task.kind!=='设计'&&(turn.execute||changed)){
            handoffChanged=true
            task.result=answer
            task.phase='审查'
            if(request.autoDeliver&&!task.changes?.length&&!task.changesError)
              task.reason={key:'chat.quality.noChanges'}
            if(turn.execute||request.autoDeliver)reviewTask(request,task,tuning)
          }
        })
        return
      }
      const outputs:unknown[]=[]
      const queries=new Set<string>()
      const deferNode=(reply?:QueuedTurn['deferredNode'])=>edit(()=>{
        run.finish('done')
        ;(channel.queue??=[]).unshift({...turn,id:crypto.randomUUID(),deferredNode:reply??null})
      })
      let deferred=turn.deferredNode??undefined
      for(;;){
        if(request.paused&&request.autoDeliver){deferNode(deferred);return}
        if(request.paused)throw new LocalizedError('chat.flow.paused')
        const capability=nodeCapability(request,id,undefined,handoff)
        question.context=[...new Map([...(question.context??[]),...executionContext(w,request,id)]
          .map(reference=>[JSON.stringify(reference),reference])).values()]
        if(handoff&&!question.context.some(reference=>reference.path===handoff?.path))
          question.context.push({kind:'上游成果',label:'需求交接',path:handoff.path})
        const answer=deferred?.snapshot===capability.snapshot?deferred.answer:
          await invoke(capability.prompt(guidance(w,request,undefined,handoff?.workflow.contracts)+inputWithHistory,outputs,tools.descriptors))
        deferred=undefined
        if(request.paused&&request.autoDeliver){deferNode({snapshot:capability.snapshot,answer});return}
        const {message,calls}=parseConversationReply(answer)
        if(calls.some(call=>tools.has(call.name))){
          await handleTool(message,calls)
          return
        }
        if(request.autoDeliver&&(id==='review'||id==='archive')&&calls.at(-1)?.name==='advance_node'){
          const stale=await run.perform('chat.action.verifyAcceptedFiles',async()=>{
            const committed=await readCommittedChanges(request.tasks.flatMap(t=>t.changes??[]))
            return staleDeliveryFile(request,await capture(),committed)
          })
          run.check()
          if(request.paused){deferNode({snapshot:capability.snapshot,answer});return}
          if(stale){
            edit(()=>{
              invalidate(request,stale.task)
              handoffChanged=true
              stale.task.changesError=tr('chat.quality.acceptedChanges',{path:stale.path})
              channel.messages.push({from:'系统',text:stale.task.changesError})
              run.finish('done')
            })
            return
          }
        }
        const receipts:string[]=[]
        const execute=()=>calls.length?capability.execute(calls,text=>receipts.push(text),(call,status)=>run.record(call,status),tr):[]
        let followUp=false
        const failReply=(error:unknown)=>{
          run.finish('failed')
          receipts.push(errorText(error,tr))
        }
        const publishReply=(results:ReturnType<typeof execute>)=>{
          if(results.some(result=>!result.query))handoffChanged=true
          try{
            if(message)channel.messages.push({from:agent,text:message})
            for(const [i,result] of results.entries()){
              const output={call:calls[i],result:result.result}
              const key=JSON.stringify(output)
              if(queries.has(key))throw new LocalizedError('chat.flow.repeatedResult')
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
          await run.perform(writingPlan?'chat.action.savePlans':'chat.action.writeHandoff',()=>saveNodePlans(request,()=>{
            run.check()
            return capability.preview(calls)
          },()=>{
            let failure:{error:unknown}|undefined
            const edited=edit(()=>{
              try{publishReply(execute())}
              catch(error){failure={error}}
            })
            if(failure)throw failure.error
            if(!edited)throw new LocalizedError('chat.flow.saveFailed')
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
      if(error instanceof InvalidToolCallsError&&error.tool===conversationOptionsTool&&!run.stopping){
        await collect()
        if(!run.stopping){
          finishTool({name:error.tool,arguments:{}},createI18n(w.settings.locale).t('chat.optionsTool.invalidBatch'),true)
          return
        }
      }
      if(!testing)await collect(true)
      edit(()=>{
        run.finish(run.stopping?'stopped':'failed')
        if(!run.stopping){
          if(!separate&&String(error).includes('原生会话不可用'))delete channel.nativeSession
          channel.messages.push({from:'系统',text:errorText(error,tr)})
          if(!turn.automatic&&!channel.draft&&!channel.attachments?.length&&!attachments?.length)channel.draft=input
        }
      })
    }finally{
      if(projectHandoff&&handoffChanged&&!run.stopping){
        try{await run.perform('chat.action.writeHandoff',()=>persistAgentHandoff(request!))}
        catch(error){
          if(question.trace?.outcome==='done'){
            checkpoint.turn={...turn,quality:undefined,publishOnly:true,text:'重试写入需求交接'}
          }
          run.finish('failed')
          edit(()=>channel.messages.push({from:'系统',text:tr('chat.flow.handoffFailed',{error:errorText(error,tr)})}))
        }
        run.finish(question.trace?.outcome??'done')
      }
      unsubscribe()
      window.removeEventListener('pagehide',saveProgress)
      clearTimeout(timer)
      edit(()=>{
        if(channel.active!==checkpoint)return
        if(question.trace?.outcome!=='done'&&!checkpoint.continueQueue&&(!control||run.stopping&&!channel.hold)){
          channel.hold=run.stopping?'已停止':'失败'
          channel.interrupted={...checkpoint,baseline:undefined}
        }
        delete channel.active
      })
      setRunning(prev=>prev.filter(job=>job.channel!==channel))
      run.settle()
      for(const root of roots)void loadProject(root,true).catch(error=>notify(String(error)))
      if(retryPlanning)void planWithHost(host)(retryPlanning)
    }
  }
  return {showNode,openNode,send,enqueuePlan}
}
