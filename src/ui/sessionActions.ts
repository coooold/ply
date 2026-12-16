import {archiveNotes} from '../domain/archiveKnowledge.ts'
import {ReviewDecisionError} from '../domain/reviewPolicy.ts'
import {recordCheckpoint} from '../domain/checkpoints.ts'
import {acceptVerifiedTask,canAutomaticallyAccept,nextDeliveryNode,prepareDeliveryNode,reviewRepairsPending} from '../domain/autoDelivery.ts'
import {planningStep} from '../domain/flowDefinition.ts'
import {applyReview,applyTests,changePathKey,currentStep,deferAcceptance,guidance,soloGuidance,repaired,reviewContext,reviewPrompt,reviewTask} from '../domain/automation.ts'
import {testReceiptText} from '../domain/testReports.ts'
import {autoTests} from '../platform/autoTests.ts'
import {useEffect,useRef} from 'react'
import {conversationOptions,supportsFast} from '../domain/agents.ts'
import {flowOf,InvalidToolCallsError,nodeCapability,nodeProjectGuidance,parseFlowReply,selectNode,toolProtocol,toolRequest,toolResponse,type ToolCall} from '../domain/requestFlow.ts'
import {continuationPrompt,conversationHistory,replayReceipts} from '../domain/sessionPrompt.ts'
import {attachmentDisplayName,prepareContext} from '../domain/chatAttachments.ts'
import {executionContext,soloContext} from '../domain/chatContext.ts'
import {nodeStage,taskStage} from '../domain/pstack.ts'
import {taskAutoDelivery,taskReasonText,waiting,type ChatMessage,type QueuedTurn,type Request,type Thread,type Checkpoint} from '../domain/workflow.ts'
import {taskDecision} from '../domain/conversation.ts'
import {attributeChanges,blocked,clarificationReply,resumeClarifiedTurn,nextTurn,readyTurns,resumeInterrupted,runProjects,runScope,scheduleDevelopment,targetIsBound,targets,type Target} from '../domain/taskRuns.ts'
import {ChatRun} from './ChatRun'
import {ask,flush,invoke as desktopInvoke,type SessionDirectories} from '../platform/persistence'
import {readPlan} from '../platform/planStorage.ts'
import {verifyGitFlow} from '../platform/gitFlow'
import {snapshot} from '../platform/taskChanges.ts'
import {saveNodePlans,syncPlans} from '../application/planActions.ts'
import {loadAgentHandoff,persistAgentHandoff} from '../application/agentHandoff.ts'
import {completeTask} from '../application/completeTask.ts'
import {commitDelivery,PendingDeliveryError} from '../application/commitDelivery.ts'
import {isRequestHandoffFile,requestHandoffPath,requestReviewReportPath,withRequestPlanPaths} from '../domain/planFiles.ts'
import {projectsBusy} from '../domain/directories.ts'
import {createI18n,errorText,LocalizedError} from '../i18n/messages.ts'
import type {Controller} from './context'
import {conversationOptionsTool,conversationTools} from './conversationTools'
import {cooperKnowledgeLink,requirementLink} from '../domain/requirements.ts'

export {defaultsFor} from '../domain/agents.ts'

type SessionHost=Pick<Controller,'w'|'edit'|'running'|'setRunning'|'loadProject'|'notify'|'locked'|'exclusive'|'showChanges'|'modal'>&
  Pick<Parameters<typeof conversationTools>[3],'saveConversationOptions'>
type ChatInput=
  {kind:'composer',channel:Thread}|{kind:'explicit',channel:Thread,text:string}|
  {kind:'automatic',channel:Thread,text:string,retryIndex?:number,execute:boolean}|
  {kind:'node',request:Request,id:string,mode:'start'|'handoff'|'resume'}
const parseConversationReply=(reply:string)=>parseFlowReply(reply,conversationOptionsTool)

async function linkedContent(url:string){
  const source=await desktopInvoke<string>('read_requirement_link',{url})
  const template=document.createElement('template')
  template.innerHTML=source
  template.content.querySelectorAll('script,style,noscript,svg,nav,footer,template').forEach(el=>el.remove())
  const body=template.content.querySelector('article,main')??template.content
  const text=body.textContent?.replace(/\s+/g,' ').trim()
  if(!text)throw Error('链接中没有可读取的需求正文。')
  return text.slice(0,7000)
}

function turnFor(channel:Thread,text:string,automatic:boolean,retryOf?:number):QueuedTurn{
  const attachments=retryOf!==undefined?channel.messages[retryOf]?.attachments:automatic?undefined:channel.attachments
  return {id:crypto.randomUUID(),at:Date.now(),text,automatic,retryOf,attachments,options:conversationOptions(channel)}
}

export function useSessionActions(host:SessionHost){
  const {w,edit,running,setRunning,loadProject,notify,locked}=host
  const runningJobs=useRef(running)
  const pausing=useRef(new WeakMap<Request,Promise<void>>())
  function clearChat(channel:Thread){
    return host.exclusive(async()=>{
      const run=runningJobs.current.find(job=>job.channel===channel)?.run
      if(run){
        await run.stop()
        await run.settled
      }
      const target=targets(w).find(item=>item.channel===channel)
      if(!target)return
      edit(()=>{
        // An intentionally empty node is not a newly reached node, even after restart.
        if(target.node)channel.deliveryScheduled='cleared'
        channel.messages=[]
        delete channel.nativeSession
        delete channel.awaitingReply
        delete channel.clarification
        delete channel.interrupted
        delete channel.hold
        delete channel.queue
      })
    })
  }
  function showNode(r:Request,id:string){
    return edit(()=>selectNode(w,r,id))
  }
  function openNode(request:Request,id:string){
    if(!showNode(request,id))return
    const flow=flowOf(request)
    const channel=flow.sessions[id]
    if(request.paused||id!==flow.current||channel.active)return
    if(channel.hold){retryNode(request);return}
    const title=flow.definition.nodes.find(n=>n.id===id)!.title
    if(channel.awaitingReply||channel.queue?.length||blocked({request,channel,node:id,title}))return
    void enqueue({kind:'node',request,id,mode:'start'})
  }

  function retryNode(request:Request){
    const flow=request.flow
    const channel=flow?.current?flow.sessions[flow.current]:undefined
    if(!channel||channel.active||request.paused)return
    edit(()=>resumeInterrupted(channel))
  }
  async function setRequestPaused(request:Request,paused:boolean,origin?:Thread){
    const stopping=pausing.current.get(request)
    if(stopping){
      if(paused)return true
      await stopping
    }
    let resumeNode:string|undefined
    if(!w.requests.includes(request)||!edit(()=>{
      const resuming=request.paused&&!paused
      request.paused=paused
      if(resuming){
        const flow=request.flow
        const channel=flow?.current?flow.sessions[flow.current]:undefined
        if(channel&&(!channel.active||channel===origin)){
          if(channel.hold==='已停止')resumeInterrupted(channel)
          else if(!channel.hold&&!channel.clarification&&!channel.awaitingReply&&!channel.queue?.length&&flow?.current&&
            channel.deliveryScheduled!=='cleared'&&((request.executionMode!=='manual'&&planningStep(flow.definition,flow.current))||
              channel.messages.some(message=>message.from==='我')))
            resumeNode=flow.current
        }
      }
    }))return false
    if(resumeNode)await enqueue({kind:'node',request,id:resumeNode,mode:'resume'})
    if(paused){
      const sessions=Object.values(request.flow?.sessions??{})
      const stopped=Promise.all(runningJobs.current.filter(job=>job.channel!==origin&&sessions.includes(job.channel)&&
        !job.channel.active?.continueQueue).map(async({run})=>{
        try{await run.stop(true)}
        catch(error){notify(String(error))}
        await run.settled
      })).then(()=>{})
      pausing.current.set(request,stopped)
      try{await stopped}
      finally{pausing.current.delete(request)}
    }
    return true
  }
  function enqueuePlan(request:Request){
    let count=0
    if(edit(()=>{count=scheduleDevelopment(request)}))
      notify(count?'已安排 '+count+' 个任务，按依赖执行':'没有尚未安排的开发任务')
  }

  function sendUserText(channel:Thread,text:string){
    return enqueue({kind:'explicit',channel,text})
  }
  function send(channel:Thread,automatic?:string,retryIndex?:number,execute=false){
    return enqueue(automatic===undefined?{kind:'composer',channel}:{kind:'automatic',channel,text:automatic,retryIndex,execute})
  }
  async function enqueue(source:ChatInput){
    let interrupt:ChatRun|undefined
    let sent=false
    if(source.kind==='explicit'&&!source.text.trim())return false
    const saved=edit(()=>{
      let channel:Thread,text:string
      if(source.kind==='node'){
        const {request,id,mode}=source
        const flow=request.flow
        if(!flow||flow.current!==id||request.paused||!w.requests.includes(request)||
          mode==='handoff'&&nextDeliveryNode(request)!==id)return
        const previous=flow.definition.nodes[flow.definition.nodes.findIndex(node=>node.id===id)-1]
        const input=prepareDeliveryNode(request,id,createI18n(w.settings.locale).t,mode==='resume')
        channel=input.channel
        text=input.text
        if(mode==='handoff'&&previous&&w.requests[w.active]===request&&w.chat<0&&w.panel==='需求与任务'&&
          request.activeNode===previous.id&&!flow.sessions[previous.id]?.draft)selectNode(w,request,id)
      }else{
        channel=source.channel
        text=(source.kind==='composer'?channel.draft:source.text).trim()
      }
      const retryIndex=source.kind==='automatic'?source.retryIndex:undefined
      const turn=turnFor(channel,text,source.kind!=='composer',retryIndex)
      if(source.kind==='node'&&source.mode==='start'&&source.request.executionMode==='manual'){
        turn.automatic=false
        turn.preserveDraft=true
      }
      if(source.kind==='explicit'){
        if(!text||[channel.active?.turn,...channel.queue??[]].some(item=>item?.preserveDraft&&item.text===text))return
        turn.automatic=false
        turn.preserveDraft=true
      }
      const execute=source.kind==='automatic'&&source.execute
      if(execute)turn.execute=true
      if(!text&&!turn.attachments?.length)return
      const target=source.kind==='composer'||source.kind==='explicit'?targets(w).find(item=>item.channel===channel):undefined
      if(source.kind==='explicit'&&!target)return
      interrupt=target?.node&&target.request?.flow?.current===target.node&&channel.active&&
        !channel.messages[channel.active.index]?.trace&&
        !channel.active.turn.control&&!channel.active.continueQueue?
        runningJobs.current.find(job=>job.channel===channel)?.run:undefined
      const queue=channel.queue??=[]
      if(target?.task&&channel.hold&&!channel.interrupted)delete channel.hold
      // A fresh node message needs the same planning tools as the first turn, even after CLI failure.
      if(target?.node&&target.request?.flow?.current===target.node&&!target.request.paused&&
        (channel.hold==='失败'||channel.hold==='已停止')&&!channel.interrupted?.turn.publishOnly&&!queue.length){
        delete channel.nativeSession
        delete channel.hold
        delete channel.interrupted
      }
      // A blocked turn can still ask the Agent to resolve its own blocker. A
      // request about queued messages must be considered before those messages.
      if(target&&((!target.node||target.request?.paused||channel.hold||
        target.node==='review'&&target.request&&reviewRepairsPending(target.request))&&!!blocked(target)||
        queue.length>0&&/排队|队列|queued|queue/i.test(text)))turn.control=true
      if(target?.task&&channel.pending)
        turn.editConfirmationId=channel.pending.confirmationId??=crypto.randomUUID()
      if(target?.task)turn.taskDecision=taskDecision(target.task,text)
      if(interrupt&&channel.active)channel.active.continueQueue=true
      if(target&&channel.clarification&&!channel.hold&&!target.request?.paused){
        delete turn.control
        queue.unshift(clarificationReply(channel,turn))
      }else if(channel.hold&&!turn.control){
        delete channel.hold
        delete channel.interrupted
        queue.unshift(turn)
      }else queue.push(turn)
      if(source.kind==='composer'){channel.draft='';delete channel.attachments}
      else if(retryIndex!==undefined&&channel.draft.trim()===text)channel.draft=''
      sent=true
    })
    // Let the node Agent handle the new message before the previous proposal can commit.
    if(saved&&interrupt)void interrupt.stop(true).catch(error=>notify(String(error)))
    return saved&&sent
  }

  // Re-evaluate after every workspace or running-set change. Claim slots before the first await.
  useEffect(()=>{
    if(locked)return
    for(const r of w.requests){
      const id=nextDeliveryNode(r)
      if(id)void enqueue({kind:'node',request:r,id,mode:'handoff'})
    }
    for(const target of readyTurns(w,runningJobs.current))void start(target)
  })

  async function start(target:Target){
    const {channel,request,solo,task,node:id}=target
    const tr:ReturnType<typeof createI18n>['t']=(key,params)=>createI18n(w.settings.locale).t(key,params)
    const queued=nextTurn(target)
    if(!queued||channel.active)return
    const normalTurn=!queued.automatic&&!queued.resume&&!queued.quality&&!queued.publishOnly?
      {...queued,options:conversationOptions(channel)}:queued
    const turn=resumeClarifiedTurn(channel,normalTurn)
    if(turn.clarificationContext&&turn.quality&&(!task||!currentStep(task,turn.quality)))delete turn.quality
    const control=!!turn.control
    const {text:input,attachments,retryOf}=turn
    const stage=turn.quality
    const tuning=stage?.developer??turn.options
    if(stage&&(!task||!currentStep(task,stage))){
      edit(()=>{channel.queue!.splice(channel.queue!.indexOf(queued),1);delete channel.interrupted})
      return
    }
    const reviewing=stage?.kind==='审查',testing=stage?.kind==='测试'||stage?.kind==='验收'
    const separate=testing||control
    const agent=tuning.agent
    const projects=runProjects(w,target,turn)
    const roots=projects.map(project=>project.root)
    const report=request&&requestReviewReportPath(request)
    const directories:SessionDirectories|undefined=roots.length?{cwd:roots[0],...(roots.length>1?{related:roots.slice(1)}:{})}:undefined
    if(directories&&task&&report&&!roots.includes(report.root))directories.review=[report.root,report.path]
    const scope=JSON.stringify(roots)
    const saved=turn.resume?channel.interrupted:undefined
    const prior=channel.nativeSession
    const reusable=!separate&&(agent==='Codex'||roots.length>0)
    const continuing=reusable&&prior?.scope===scope&&prior.agent===agent&&(retryOf===undefined||turn.resume)
    let pstack=id?nodeStage(id):task?taskStage(task):undefined
    const question:ChatMessage={from:'我',turnId:turn.id,automatic:turn.automatic,quality:turn.clarificationContext?undefined:stage?.kind,text:input,attachments,retryOf:saved?.index??retryOf}
    const checkpoint:Checkpoint={turn,index:channel.messages.length,started:Date.now(),scope}
    const run=new ChatRun(question,agent,nativeId=>{
      if(reusable&&channel.active===checkpoint)edit(()=>{channel.nativeSession={id:nativeId,agent,scope}})
    },tuning.model,reviewing)
    const history=channel.messages.slice(0,saved?.index??retryOf)
    const context=prepareContext(input,attachments)
    const previous=saved&&channel.messages[saved.index]?.trace
    const continuation=saved?'上次执行中断。请先核对已完成的步骤和当前文件，从剩余工作继续。\n'+
      (previous?.steps.map(s=>s.title+' · '+s.status).join('\n')??'')+'\n'+(previous?.partial?.slice(-2000)??'')+'\n原指令\n':''
    const projectHandoff=request&&requestHandoffPath(request)
    const prompt=continuation+(projectHandoff&&stage?.kind==='修复'?context.prompt.split('\n')[0]:context.prompt)
    const inputWithHistory=continuing||id&&!control?prompt:continuationPrompt(prompt,history)
    // CLI resume carries the previous request, attachments and all earlier tool batches.
    // Build the full payload lazily: only a cold start or a lost context needs it.
    async function invoke(full:string|(()=>string),delta?:string,rebuild?:()=>string){
      const sessionId=reusable?channel.nativeSession?.id??'':''
      const payload=()=>typeof full==='string'?full:full()
      const send=(message:string,sessionId:string,incremental=false)=>run.ask(live=>ask(agent,message,tuning.model,directories,{
        effort:tuning.effort,fast:tuning.fast&&supportsFast(tuning),...(pstack&&!control?{pstack}:{}),
        ...(!incremental&&context.images.length?{images:context.images}:{}),sessionId
      },live))
      try{
        return await (sessionId&&delta?send(delta,sessionId,true):send(payload(),sessionId))
      }catch(error){
        if(!sessionId||run.stopping||!(/原生会话不可用|原生会话上下文已满/.test(String(error))))throw error
        checkRunning()
        edit(()=>{delete channel.nativeSession})
        // A provider command might already have modified the workspace. Never replay it blindly.
        if(run.currentActions.length)throw error
        run.clearText()
        const recovery=rebuild?rebuild():continuing?continuationPrompt(payload(),history,8*1024):payload()
        return send(recovery,'')
      }
    }
    function checkRunning(){
      run.check()
      if(!targetIsBound(w,target)||channel.active!==checkpoint)throw new LocalizedError('chat.tool.closed')
      if(id&&!control&&request?.paused)throw new LocalizedError('chat.flow.paused')
    }
    // Let the conversation identify an ad-hoc CR. Promote only the remainder of this turn.
    const canReview=directories&&!turn.automatic&&!control&&!stage&&pstack!=='review'&&pstack!=='meeting'
    const toolOperations={...host,send,startReview:canReview?()=>{pstack='meeting'}:undefined,commitHost:{...host,get running(){return runningJobs.current}},
      setRequestPaused:(r:Request,paused:boolean)=>setRequestPaused(r,paused,channel),
      projectBusy:(roots:string[])=>projectsBusy(w,runningJobs.current.filter(job=>job.channel!==channel),roots)}
    let tools=conversationTools(w,target,turn,toolOperations,checkpoint)
    async function enterReview(call:ToolCall){
      const result=await tools.execute(call,checkRunning)
      run.record(call,'done')
      tools=conversationTools(w,target,turn,{...toolOperations,startReview:undefined},checkpoint)
      return result
    }
    async function askConversation(message:string,instructions=''){
      const reply=parseConversationReply(await invoke(instructions+tools.prompt(message)))
      const call=reply.calls[0]
      if(reply.calls.length===1&&call.name==='start_code_review'&&tools.has(call.name)){
        const result=await enterReview(call)
        return parseConversationReply(await invoke(instructions+tools.prompt(message,toolResponse(reply.message,reply.calls,[result]))))
      }
      if(reply.calls.length!==1||!['execute_task','list_projects'].includes(call.name)||!tools.has(call.name))return reply
      const result=await tools.execute(call)
      run.record(call,'done')
      if(call.name==='execute_task')tools=conversationTools(w,target,turn,toolOperations,checkpoint)
      const receipt=toolResponse(reply.message,reply.calls,[result])
      return parseConversationReply(await invoke(()=>instructions+tools.prompt(message,receipt),tools.prompt('',receipt,true)))
    }
    function finishTool(call:ToolCall,output:string,failed:boolean,message=''){
      run.record(call,failed?'failed':'done')
      edit(()=>{
        if(!failed&&call.name==='request_clarification'){
          channel.messages.push({from:agent,text:output})
          delete channel.awaitingReply
        }else{
          if(message&&!failed)channel.messages.push({from:agent,text:message})
          channel.messages.push({from:'系统',text:output})
        }
        if(failed&&(call.name===conversationOptionsTool||call.name==='update_task_stage'))checkpoint.continueQueue=true
        run.finish(failed?'failed':'done')
      })
    }
    async function handleTool(message:string,calls:ToolCall[]){
      checkRunning()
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
        output=await capability.execute(call,checkRunning)
        if(task&&(call.name==='edit_task'||call.name==='update_task_stage'))handoffChanged=true
      }catch(error){
        if(configCall||run.stopping)checkRunning()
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
      if(turn.clarificationContext&&queued.clarificationReply===channel.clarification?.turnId)
        delete channel.clarification
      channel.active=checkpoint
      channel.messages.push(question)
    }))return
    const job={channel,agent,run,roots,testing}
    runningJobs.current=[...runningJobs.current,job]
    setRunning(prev=>[...prev,job])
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
    const capture=async()=> (await Promise.all(roots.map(root=>snapshot(root,true)))).flat()
      .filter(f=>!isRequestHandoffFile(f.path)&&!(report&&f.root===report.root&&f.path===report.path))
    const reportCaptureFailure=(error:unknown)=>edit(()=>channel.messages.push({from:'系统',
      text:tr('chat.quality.captureFailed',{error:errorText(error,tr)})}))
    let finished=false,handoffChanged=false,collectedChanges=false
    async function collect(interrupted=false){
      if(!task||!request||!checkpoint.baseline||finished)return false
      finished=true
      try{
        const after=await capture()
        let changed=false
        edit(()=>{
          const plain=(files:typeof after)=>files.map(({afterBytes,...file})=>file)
          const resumeRepair=(interrupted||run.stopping)&&stage?.kind==='修复'&&currentStep(task,stage)
          changed=attributeChanges(request,task,plain(checkpoint.baseline!),plain(after))
          if(changed){
            collectedChanges=true
            handoffChanged=true
            recordCheckpoint(task,checkpoint.baseline!,after,input)
          }
          // Keep the same repair attempt when its partial edits advance the version.
          if(changed&&resumeRepair)checkpoint.turn={...checkpoint.turn,quality:{...stage,rev:task.rev}}
        })
        return changed
      }catch(error){reportCaptureFailure(error);return false}
    }
    try{
      if(control){
        await flush()
        const {message,calls}=await askConversation(inputWithHistory,id?nodeProjectGuidance(id,projects):'')
        checkRunning()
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
        if(projectHandoff)
          await run.perform('chat.action.syncPlans',()=>syncPlans(request,edit))
      }
      const loadHandoff=()=>projectHandoff?run.perform('chat.action.readHandoff',()=>loadAgentHandoff(request!)):undefined
      let handoff=await loadHandoff()
      if(task&&request&&((stage&&!currentStep(task,stage))||waiting(request,task).length))
        throw new LocalizedError('chat.run.dependenciesChanged')
      run.check()
      if(task&&task.kind!=='设计'&&roots.length&&!testing){
        try{checkpoint.baseline=(reviewing?undefined:saved?.baseline)??await capture();edit(()=>{})}
        catch(error){reportCaptureFailure(error)}
      }
      await flush()
      if(stage&&task&&request){
        run.check()
        if(!currentStep(task,stage))throw new LocalizedError('chat.tool.stageVersion')
        const completeIfVerified=async()=>{
          if(!canAutomaticallyAccept(request,task)){
            edit(()=>deferAcceptance(request,task,stage))
            return false
          }
          const pending={turnId:turn.id,originalRequest:turn.text,quality:{...stage,kind:'验收' as const}}
          await run.perform('chat.action.commitTask',()=>completeTask(toolOperations.commitHost,request,task,pending,()=>{
            checkRunning()
            if(!canAutomaticallyAccept(request,task))throw new LocalizedError('chat.tool.stageVersion')
          },()=>{
            if(!acceptVerifiedTask(request,task))throw new LocalizedError('chat.tool.stageVersion')
            handoffChanged=true
          }))
          return true
        }
        if(stage.kind==='验收'){
          if(await completeIfVerified())
            edit(()=>channel.messages.push({from:'系统',text:tr('chat.quality.accepted',{version:String(stage.rev)})}))
          run.finish('done')
          return
        }
        if(testing){
          const result=await run.perform('chat.action.runTests',()=>autoTests(roots,task.goTests,task.changes))
          run.check()
          if(!currentStep(task,stage))throw new LocalizedError('chat.tool.stageVersion')
          let receipt:ReturnType<typeof applyTests>
          edit(()=>{
            receipt=applyTests(request,task,stage,result,tr)
            if(receipt)handoffChanged=true
          })
          if(!receipt){
            edit(()=>channel.messages.push({from:'系统',text:tr('chat.quality.staleTests')}))
            run.finish('done')
            return
          }
          const testReceipt=receipt
          // Keep test status even if the separate commit operation is interrupted or fails.
          const report:ChatMessage={from:'系统',text:testReceiptText(testReceipt,tr),testReceipt}
          edit(()=>channel.messages.push(report))
          if(result.passed&&await completeIfVerified())edit(()=>{
            report.testReceipt={...testReceipt,state:'accepted'}
            report.text=testReceiptText(report.testReceipt,tr)
          })
          run.finish('done')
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
            版本:source.rev,前置成果:dependencies,方案:plans,项目交接:handoff?.path,澄清背景:turn.clarificationContext,
            ...(stage?.kind==='修复'?{修复反馈:current?.reason??taskReasonText(task.reason,tr)?.slice(-8000),验证记录:current?.verification}:{})}
          const paths=reviewing?new Set(task.changes?.map(changePathKey)):undefined
          const liveReviewFiles=paths&&checkpoint.baseline?.filter(file=>paths.has(changePathKey(file)))
          message=JSON.stringify(details)+'\n'+guidance(w,request,task,handoff?.workflow.contracts)+
            (reviewing?reviewPrompt(task,reviewContext(task,24000,liveReviewFiles)):message)
          if(task.kind!=='设计'&&!reviewing)
            message+='\n说明实现与实测结果。轻量审查和测试通过后由 Ply 提交当前任务的变更。'
          message=withRequestPlanPaths(request,message)
        }
        const qualityReviewOrRepair=reviewing||stage?.kind==='修复'
        const clarification=qualityReviewOrRepair&&tools.descriptors.tools.filter(tool=>tool.name==='request_clarification')
        const reply=qualityReviewOrRepair?parseConversationReply(await invoke(message+
          (clarification&&clarification.length?
            '\n遇到无法自行解决且会改变交付结论的问题，请调用下列工具暂停，等待用户在本会话澄清。\n'+toolProtocol:'')+
          '\n'+JSON.stringify(toolRequest(clarification||[],input)))):await askConversation(message)
        if(qualityReviewOrRepair&&reply.calls.some(call=>call.name!=='request_clarification'))
          throw new LocalizedError('chat.flow.invalidCalls')
        const answer=reply.message
        const changed=await collect()
        checkRunning()
        if(reply.calls.length){
          await handleTool(answer,reply.calls)
          if(changed&&stage?.kind==='修复'&&channel.clarification?.turnId===turn.id)
            edit(()=>{channel.clarification!.quality={...stage,rev:task!.rev,changedBeforeClarification:true}})
          return
        }
        edit(()=>{
          run.finish('done')
          if(request&&task&&stage&&reviewing){
            if(!changed&&!currentStep(task,stage)){
              channel.messages.push({from:'系统',text:tr('chat.quality.staleReview')})
            }else if(changed){
              task.phase='审查'
              channel.messages.push({from:'系统',text:tr('chat.quality.reviewChanges')})
            }else{
              handoffChanged=true
              channel.messages.push({from:agent,text:applyReview(request,task,stage,agent,answer,tr)})
            }
            return
          }
          delete channel.awaitingReply
          const text=stage?.kind==='修复'?tr('chat.quality.repairResult',{attempt:stage.attempt})+'\n\n'+answer:answer
          channel.messages.push({from:agent,text})
          if(request&&task)handoffChanged=true
          if(request&&task&&stage?.kind==='修复'){
            handoffChanged=true
            repaired(request,task,stage,answer,changed||!!turn.resume||!!stage.changedBeforeClarification)
          }else if(request&&task&&task.kind!=='设计'&&(turn.execute||changed)){
            handoffChanged=true
            task.result=answer
            task.phase='审查'
            if(taskAutoDelivery(request,task)&&!task.changes?.length)
              task.reason={key:'chat.quality.noChanges'}
            if(request.executionMode!=='manual')reviewTask(task,tuning)
          }
        })
        return
      }
      const readReport=async()=>report&&(await readPlan(request,report.root,report.path))?.text
      let previousReport=id==='review'?await readReport():undefined
      let reminded=false
      let decisionRetry=false
      // Keep whole assistant/tool groups for a cold restart, never orphan a tool_call_id.
      const batches:unknown[][]=[]
      let refresh=false
      function remember(...batch:unknown[]){
        batches.push(batch)
        while(batches.length>1&&new TextEncoder().encode(JSON.stringify(batches)).length>32*1024)batches.shift()
      }
      const queries=new Set<string>()
      const knowledgePage=cooperKnowledgeLink(request.brief??'')
      const link=!knowledgePage&&input===request.brief?requirementLink(input):undefined
      if(link&&!request.briefContent){
        const content=await run.perform('chat.action.readRequirementLink',()=>linkedContent(link.href))
        checkRunning()
        if(!edit(()=>{request.briefContent=content}))throw new LocalizedError('chat.flow.saveFailed')
        await flush()
      }
      for(;;){
        checkRunning()
        const capability=nodeCapability(request,id,undefined,handoff,w.requests)
        question.context=[...new Map([...(question.context??[]),...executionContext(w,request,id)]
          .map(reference=>[JSON.stringify(reference),reference])).values()]
        if(handoff&&!question.context.some(reference=>reference.path===handoff?.path))
          question.context.push({kind:'上游成果',label:'需求交接',path:handoff.path})
        const source=knowledgePage?
          '\nCooper 知识库需求来源（优先通过 Cooper MCP 读取正文并核对业务知识）\n'+knowledgePage.href:
          request.briefContent?'\n需求链接正文\n'+request.briefContent:''
        const latest=batches.at(-1)
        // The bubble and role=user carry exactly the same turn. Project context,
        // attachments and recovery history are not instructions typed by the user.
        const build=(prior:string,outputs:unknown[])=>capability.prompt(input,outputs,{
          ...tools.descriptors,
          context:[guidance(w,request,undefined,handoff?.workflow.contracts),source,prior,continuation,
            attachments?.length?prepareContext('',attachments).prompt:''].filter(Boolean).join('\n')||undefined
        })
        const full=()=>build(continuing?'':conversationHistory(history),batches.flat())
        const rebuild=()=>build(conversationHistory(history,8*1024),replayReceipts(batches.flat()))
        const answer=await invoke(full,latest&&!refresh?capability.prompt('',latest,tools.descriptors,true):undefined,rebuild)
        refresh=false
        checkRunning()
        let reply
        try{reply=parseConversationReply(answer)}
        catch(error){
          if(!(error instanceof InvalidToolCallsError)||error.tool===conversationOptionsTool)throw error
          // No call has been executed. Let the same session repair only the envelope.
          const repair='上次回复的工具 JSON 格式不正确，尚未执行。请保留原内容，仅修正 JSON。arguments 直接用对象。只返回完整的 assistant 消息，不要重复调研。'
          reply=parseConversationReply(await invoke(()=>full()+'\n'+answer+'\n'+repair,repair,()=>rebuild()+'\n'+answer+'\n'+repair))
          checkRunning()
        }
        const {message,calls}=reply
        if(calls.length===1&&calls[0].name==='start_code_review'&&tools.has(calls[0].name)){
          previousReport=await readReport()
          refresh=true
          remember(...toolResponse(message,calls,[await enterReview(calls[0])]))
          continue
        }
        if(calls.some(call=>tools.has(call.name))){
          await handleTool(message,calls)
          return
        }
        const advancing=calls.at(-1)?.name==='advance_node'
        const repairs=calls.at(-1)?.name==='request_review_repairs'
        const handingOff=advancing||repairs
        function checkHandoff(){
          checkRunning()
          if(handingOff&&channel.queue?.some(turn=>!turn.automatic&&!turn.control))
            throw new LocalizedError('chat.flow.pendingInput')
        }
        checkHandoff()
        // A review is a file written by the model, not another JSON deliverable.
        // Do not mistake a previous task's report for the overall review.
        const promotedReview=id!=='review'&&pstack==='meeting'
        const finishingReview=report&&(id==='review'||promotedReview)&&(handingOff||!calls.length)
        const html=finishingReview?await readReport():undefined
        checkHandoff()
        const updated=html!==previousReport
        if(finishingReview&&(promotedReview||handingOff||turn.automatic||updated)&&(!updated||!html||!/<html\b[^>]*>[\s\S]+<\/html>\s*$/i.test(html))){
          if(reminded)throw Error('未找到本轮完整的代码评审报告：'+report.path)
          reminded=true
          remember({role:'assistant',content:message||String(calls.at(-1)?.arguments.summary??'')},
            {role:'user',content:'尚未收到本轮完整的评审报告。请补齐 '+report.path+' 后再回复。'})
          continue
        }
        // A rejected review decision is a tool result, not a new user prompt.
        if(id==='review'&&handingOff&&!decisionRetry){
          try{capability.preview(calls)}
          catch(error){
            if(!(error instanceof ReviewDecisionError))throw error
            decisionRetry=true
            const call=calls.at(-1)!
            run.record(call,'failed')
            remember(...toolResponse(message,[call],[errorText(error,tr)]))
            continue
          }
        }
        const execute=()=>calls.length?capability.execute(calls,undefined,(call,status)=>run.record(call,status),tr):[]
        let followUp=false
        const failReply=(error:unknown)=>{
          run.finish('failed')
          channel.messages.push({from:'系统',text:errorText(error,tr)})
        }
        const publishReply=(results:ReturnType<typeof execute>)=>{
          try{
            if(message){
              channel.messages.push({from:agent,text:message})
              delete checkpoint.partial
              run.clearText()
            }
            for(const [i,result] of results.entries()){
              const {name,arguments:args}=calls[i]
              const key=JSON.stringify([name,args,result.result])
              if(queries.has(key))throw new LocalizedError('chat.flow.repeatedResult')
              queries.add(key)
            }
            if(results.length)remember(...toolResponse(message,calls,results.map(item=>item.result)))
            if(results.length)delete channel.awaitingReply
            if(message&&!calls.length&&flowOf(request).current===id&&
              !channel.queue?.some(turn=>!turn.automatic&&!turn.control))channel.awaitingReply=message
            const summary=repairs?flowOf(request).reviewRepairs?.summary:flowOf(request).results[id]
            if(handingOff&&!message&&summary)channel.messages.push({from:agent,text:summary})
            followUp=results.length>0&&!handingOff
          }catch(error){failReply(error)}
        }
        const changes=calls.some(call=>call.name!=='get_workflow'&&call.name!=='read_task')
        // An advance can use an existing in-memory design, but the next
        // conversation must not start until its project copy is saved.
        if(projectHandoff&&(calls.some(call=>call.name==='write_plan')||
          advancing&&request.flow?.definition.nodes.some(node=>node.id===id&&node.document))){
          await run.perform('chat.action.savePlans',()=>saveNodePlans(request,capability.preview(calls),checkHandoff))
          checkHandoff()
        }
        let deliveryHeads:Request['deliveryHeads']
        if(advancing&&id==='archive'){
          capability.preview(calls)
          const notes=archiveNotes(request,calls.at(-1)!.arguments.knowledge)
          deliveryHeads=await run.perform('chat.action.checkDelivery',()=>commitDelivery(request,w,checkHandoff,edit,notes))
          checkHandoff()
        }
        if(!edit(()=>{
          try{
            const result=execute()
            if(html&&updated){
              request.reviewReport={html}
              if(report)question.context?.push({kind:'上游成果',label:'评审报告',path:report.path})
            }
            if(deliveryHeads)request.deliveryHeads=deliveryHeads
            if(handingOff)checkpoint.continueQueue=true
            if(changes)handoffChanged=true
            publishReply(result)
          }catch(error){failReply(error)}
          if(!followUp&&!question.trace)run.finish('done')
        }))throw new LocalizedError('chat.flow.saveFailed')
        if(changes)await flush()
        if(!followUp)return
        handoff=await loadHandoff()
        checkRunning()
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
        // An interrupted CLI may have emitted its session ID before saving the session.
        if(id&&run.stopping&&!control)delete channel.nativeSession
        const pendingInput=error instanceof LocalizedError&&error.key==='chat.flow.pendingInput'
        const pendingDelivery=error instanceof PendingDeliveryError
        if(pendingInput||pendingDelivery||channel.clarification?.turnId===turn.id)checkpoint.continueQueue=true
        run.finish(run.stopping||pendingInput?'stopped':'failed')
        if(!run.stopping){
          if(!separate&&/原生会话不可用|原生会话上下文已满/.test(String(error)))delete channel.nativeSession
          const text=errorText(error,tr)
          channel.messages.push({from:'系统',text})
          if(pendingDelivery)channel.awaitingReply=text
          if(!pendingInput&&!pendingDelivery&&!turn.automatic&&!turn.preserveDraft&&!channel.draft&&!channel.attachments?.length){
            channel.draft=input
            if(attachments?.length)channel.attachments=attachments
          }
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
      runningJobs.current=runningJobs.current.filter(job=>job.channel!==channel)
      run.settle()
      for(const root of roots)void loadProject(root,true).catch(error=>notify(String(error)))
    }
  }
  return {showNode,openNode,clearChat,send,sendUserText,enqueuePlan,setRequestPaused}
}
