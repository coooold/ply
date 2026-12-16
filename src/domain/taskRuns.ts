import {done,invalidate,label,state,taskAutoDelivery,waiting,type QueuedTurn,type Request,type Task,type Thread,type Workspace,type SoloChat,type TaskChange} from './workflow.ts'
import {reviewRepairsPending} from './autoDelivery.ts'
import {requestScope} from './directories.ts'
import type {FileChange} from '../platform/taskChanges.ts'
import {openTaskSession} from './sessionEditor.ts'
import {selectNode} from './requestFlow.ts'
import {planPending} from './developmentQueue.ts'
export {planPending,planCandidates,scheduleDevelopment} from './developmentQueue.ts'
import {planningStep} from './flowDefinition.ts'
import {requestPlanFile} from './planFiles.ts'
import {createI18n} from '../i18n/messages.ts'
import {basePack} from '../i18n/registry.ts'

export type Target={channel:Thread,title:string,request?:Request,task?:Task,node?:string,solo?:SoloChat}
export function targetIsBound(w:Workspace,{channel,request,task,node,solo}:Target){
  if(solo)return solo===channel&&w.chats.includes(solo)
  if(!request||!w.requests.includes(request))return false
  if(task)return request.tasks.includes(task)&&task.talk===channel
  return node!==undefined&&request.flow?.sessions[node]===channel
}

export function targets(w:Workspace):Target[]{
  const list:Target[]=w.chats.map(solo=>({channel:solo,title:solo.title,solo}))
  for(const request of w.requests){
    for(const task of request.tasks)list.push({channel:task.talk,title:label(task),request,task})
    for(const [node,channel] of Object.entries(request.flow?.sessions??{})){
      const title=request.flow!.definition.nodes.find(n=>n.id===node)?.title??node
      list.push({channel,title,request,node})
    }
  }
  return list
}

export function visit(w:Workspace,{request,task,solo,node}:Target){
  if(solo)w.chat=w.chats.indexOf(solo)
  else if(request&&task)openTaskSession(w,w.requests.indexOf(request),task)
  else if(request&&node)selectNode(w,request,node)
}

export function runScope(target:Target){
  const {solo,request,task}=target
  const projects=solo?solo.projects??[]:requestScope(request!)
  return task?.scopedProject?projects.filter(p=>p.name===task.project):projects
}
export const rootsOf=(target:Target)=>runScope(target).flatMap(p=>p.root?[p.root]:[])
// A node can still discuss its product or technical work while resolving an interrupted turn.
export function runProjects(w:Workspace,target:Target,turn:QueuedTurn){
  return turn.control&&!target.node?[]:runScope(target).flatMap(({name,root})=>
    root&&!w.projects?.some(project=>project.root===root&&project.folder)?[{name,root}]:[])
}
export function nextTurn(target:Target){
  const queue=target.channel.queue
  const control=queue?.find(turn=>turn.control)
  if(control)return control
  const clarification=target.channel.clarification
  if(clarification)return blocked(target,defaultRunLabels,true)?undefined:
    queue?.find(turn=>turn.clarificationReply===clarification.turnId)
  return blocked(target)?undefined:queue?.[0]
}

export function clarificationReply(channel:Thread,turn:QueuedTurn):QueuedTurn{
  return channel.clarification?{...turn,clarificationReply:channel.clarification.turnId}:turn
}

export function resumeClarifiedTurn(channel:Thread,turn:QueuedTurn):QueuedTurn{
  const clarification=channel.clarification
  if(!clarification||turn.clarificationReply!==clarification.turnId)return turn
  const {question,impact,originalRequest,execute,quality}=clarification
  return {...turn,execute,quality,clarificationContext:{question,impact,originalRequest}}
}

export function resumeInterrupted(channel:Thread,preserveDraft=false){
  const saved=channel.interrupted?.turn
  if(!channel.hold||!saved)return false
  delete channel.hold
  ;(channel.queue??=[]).unshift({...saved,id:crypto.randomUUID(),at:Date.now(),resume:true,
    ...(preserveDraft?{preserveDraft:true}:{})})
  if(!preserveDraft&&channel.draft===saved.text)channel.draft=''
  return true
}

const defaultRunLabels=createI18n(basePack.locale).t
const holdLabels={
  失败:'sidebar.state.failed',
  中断:'sidebar.state.interrupted',
  已停止:'sidebar.state.stopped'
} as const

export function blocked({request:r,task:t,channel,node}:Target,translate=defaultRunLabels,ignoreClarification=false){
  if(channel.hold){
    const key=holdLabels[channel.hold]
    return key?translate(key):channel.hold
  }
  if(r?.paused)return translate('sidebar.queuePaused')
  if(node==='review'&&r&&reviewRepairsPending(r))return translate('chat.flow.waitingReviewRepairs')
  if(channel.clarification&&!ignoreClarification)return translate('sidebar.state.clarification')
  if(r?.flow&&node&&node===r.flow.current){
    const step=planningStep(r.flow.definition,node)
    const design=step&&'document' in step?requestPlanFile(r,step.document)?.task:undefined
    if(design?.talk.pending)return translate('sidebar.state.confirm')
    if(design?.draft)return translate('sidebar.state.takeover')
  }
  if(!r||!t)return ''
  if(t.kind==='开发'&&planPending(r))return translate('chat.tool.submitPlanFirst')
  if(t.talk.pending)return translate('sidebar.state.confirm')
  if(t.draft)return translate('sidebar.state.takeover')
  const deps=waiting(r,t)
  if(deps.length)return translate('sidebar.queueDependencies',{ids:deps.map(x=>'T'+x.id).join('、')})
  if(t.scopedProject&&!requestScope(r).some(p=>p.name===t.project&&p.root))return translate('sidebar.queueLink',{project:t.project})
  return ''
}

type Running={channel:Thread,roots?:string[]}
const taskStartByPhase={
  开发:'sidebar.taskStart.develop',
  审查:'sidebar.taskStart.review',
  测试:'sidebar.taskStart.test',
  验收:'sidebar.taskStart.acceptance'
} as const

export function canPassReviewAndCommit(request:Request,task:Task,running:readonly Running[],rev=task.rev){
  const channel=task.talk
  return task.kind==='开发'&&task.phase==='审查'&&task.rev===rev&&!!task.changes?.some(change=>!change.commit)&&
    !channel.active&&!channel.queue?.length&&!running.some(job=>job.channel===channel)&&
    !blocked({request,task,channel,title:label(task)})
}

export function taskTreeActions(request:Request,task:Task,running:Running[]){
  const channel=task.talk
  if(task.kind!=='开发'||task.phase==='设计'||task.phase==='已验收'||channel.active||
    running.some(job=>job.channel===channel))return
  const resuming=!!(channel.hold&&channel.interrupted)
  // Waiting turns behind an interruption cannot run until the Agent addresses it.
  if(channel.clarification)return
  if(channel.queue?.length&&(!resuming||channel.queue.some(turn=>turn.control)))return
  const start=resuming?'sidebar.taskStart.resume':taskStartByPhase[task.phase]
  const passReviewAndCommit=canPassReviewAndCommit(request,task,running)
  return {start,passReviewAndCommit} as const
}

export function readyTurns(w:Workspace,running:Running[]){
  const all=targets(w)
  const occupied=new Set<string>()
  const uncommitted=new Map<string,Set<Task>>()
  const claim=(roots:string[])=>roots.forEach(root=>occupied.add(root))
  const busy=new Set(running.map(j=>j.channel))
  for(const job of running)if(job.roots)claim(job.roots)
  const activeRequests=new Set<Request>(),activeNodes=new Set<Request>()
  function claimRequest({request,node}:Target){
    if(!request)return
    activeRequests.add(request)
    if(node)activeNodes.add(request)
  }
  for(const item of all){
    if(item.channel.active||busy.has(item.channel))claimRequest(item)
    if(item.channel.active||item.task?.draft||busy.has(item.channel))claim(rootsOf(item))
    const {request,task}=item
    if(request&&task?.kind==='开发'&&taskAutoDelivery(request,task)&&!done(task)){
      for(const change of task.changes??[]){
        if(change.commit)continue
        let owners=uncommitted.get(change.root)
        if(!owners)uncommitted.set(change.root,owners=new Set())
        owners.add(task)
      }
    }
  }
  const candidates=all.flatMap(item=>{
    const turn=!item.channel.active&&!busy.has(item.channel)&&nextTurn(item)
    return turn?[{item,turn}]:[]
  })
  candidates.sort((a,b)=>a.turn.at-b.turn.at)
  const ready:Target[]=[]
  for(const {item,turn} of candidates){
    if(running.length+ready.length>=w.limit)break
    if(item.request&&(activeNodes.has(item.request)||item.node&&activeRequests.has(item.request)))continue
    const roots=runProjects(w,item,turn).map(project=>project.root)
    if(roots.some(root=>occupied.has(root)))continue
    // Don't start another automatic development turn on top of an unpublished
    // task. Recovery and quality turns can still drain existing ownership.
    if(item.task&&turn.automatic&&turn.execute&&!turn.quality&&!turn.resume&&!turn.clarificationReply&&
      roots.some(root=>{
        const owners=uncommitted.get(root)
        return owners&&(owners.size>1||!owners.has(item.task!))
      }))continue
    ready.push(item)
    claim(roots)
    claimRequest(item)
  }
  return ready
}

export function recoverRuns(w:Workspace){
  let changed=false
  for(const {channel} of targets(w)){
    const active=channel.active
    if(!active)continue
    const question=channel.messages[active.index]
    if(!question?.trace||question.trace.outcome!=='done'){
      if(!active.turn.control&&!active.continueQueue){
        channel.hold='中断'
        channel.interrupted=active
      }
      if(question&&!question.trace){
        const steps=active.steps?.map(step=>step.status==='running'?{...step,status:'unknown' as const}:step)??[]
        const rounds=active.rounds?.map(round=>round.outcome?round:{...round,outcome:'stopped' as const})
        const duration=Math.max(0,...steps.map(step=>step.finishedAt??step.startedAt??0),
          ...rounds?.map(round=>round.finishedAt??round.startedAt)??[])
        question.trace={agent:active.turn.options.agent,model:active.turn.options.model,steps,rounds,
          startedAt:active.started,partial:active.partial,duration,outcome:'stopped'}
      }
    }
    delete channel.active
    changed=true
  }
  return changed
}

export function inbox(w:Workspace){
  return targets(w).flatMap(item=>{
    const {request:r,task:t,channel}=item
    if(channel.active)return []
    const status=t?state(r!,t):''
    const automatic=r&&(t?taskAutoDelivery(r,t):r.autoDeliver)
    const reason=t&&r?.gitFlow?.mergeError&&r.tasks.find(x=>x.kind==='开发')===t?'合并待处理':
      channel.hold?('执行'+channel.hold):
      channel.clarification?'待澄清':
      channel.awaitingReply?'待回复':
      channel.queue?.some(q=>q.quality)?'':
      automatic&&channel.queue?.length&&!t?.draft&&!channel.pending&&!blocked(item)?'':
      automatic&&!channel.queue?.length&&!r?.paused&&(
        (t?.phase==='开发'&&status==='可执行')||
        (item.node===r?.flow?.current&&channel.deliveryScheduled===true&&!channel.messages.length))?'待执行':
      ['人工接管','待确认','待验收'].includes(status)?status:
      t&&status==='可执行'&&t.phase==='审查'?'待审查':
      t&&status==='可执行'&&t.phase==='测试'?(t.run?.rev===t.rev&&!t.run.passed?'测试失败':'待测试'):
      t?.changeComments?.some(c=>c.version===t.rev&&!c.resolved&&!c.sentAt)?'待反馈':
      t&&channel.queue?.length&&t.scopedProject&&blocked(item).startsWith('等待关联')?'项目待关联':''
    return reason?[{...item,reason}]:[]
  })
}

export function markChanged(r:Request,t:Task){
  invalidate(r,t)
}

const key=({root,path}:FileChange)=>JSON.stringify([root,path])
const exists=(change:FileChange)=>change.status!=='deleted'
function sameEnd(a:FileChange,b:FileChange){
  if(a.afterVersion!==undefined&&b.afterVersion!==undefined)return a.afterVersion===b.afterVersion
  return a.after===b.after&&exists(a)===exists(b)
}
// Use the pre-run working tree, not HEAD, to exclude edits that predate the task.
export function attributeChanges(r:Request,t:Task,before:FileChange[],after:FileChange[]){
  const previous=new Map(before.map(f=>[key(f),f]))
  const current=new Map(after.map(f=>[key(f),f]))
  const changes:TaskChange[]=[...t.changes??[]]
  let changed=false
  for(const id of new Set([...previous.keys(),...current.keys()])){
    const a=previous.get(id),b=current.get(id)
    if(a&&b&&sameEnd(a,b))continue
    const file=(b??a)!
    const index=changes.findIndex(c=>key(c)===id&&!c.commit)
    const old=changes[index]
    // Extend a task's recorded delta only if its end is still the live start.
    const prior=old&&a&&old.branch===a.branch&&sameEnd(old,a)?old:undefined
    const start=prior?.before??a?.after??file.before
    const startVersion=prior?prior.beforeVersion:a?a.afterVersion:file.beforeVersion
    const present=prior?prior.status!=='added':a?exists(a):file.status!=='added'
    const end=b?b.after:file.before
    const endVersion=b?b.afterVersion:file.beforeVersion
    const now=b?exists(b):file.status!=='added'
    const reverted=startVersion!==undefined&&endVersion!==undefined?startVersion===endVersion:present===now&&start===end
    if(index>=0)changes.splice(index,1)
    if(!reverted){
      changes.push({...file,base:file.before,baseVersion:file.beforeVersion,before:start,after:end,beforeVersion:startVersion,afterVersion:endVersion,
        status:!now?'deleted':!present?'added':'modified'})
    }
    changed=true
  }
  if(changed){
    markChanged(r,t)
    t.changes=changes
  }
  return changed
}
