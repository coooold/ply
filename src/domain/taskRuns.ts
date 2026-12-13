import {done,invalidate,label,state,waiting,type Request,type Task,type Thread,type Workspace,type SoloChat,type TaskChange} from './workflow.ts'
import {requestScope} from './directories.ts'
import type {FileChange} from '../platform/taskChanges.ts'
import {openTaskSession} from './sessionEditor.ts'
import {selectNode} from './requestFlow.ts'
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
export function nextTurn(target:Target){
  const queue=target.channel.queue
  return queue?.find(turn=>turn.control)??(blocked(target)?undefined:queue?.[0])
}
const defaultRunLabels=createI18n(basePack.locale).t
const holdLabels={
  失败:'sidebar.state.failed',
  中断:'sidebar.state.interrupted',
  已停止:'sidebar.state.stopped'
} as const

export function blocked({request:r,task:t,channel}:Target,translate=defaultRunLabels){
  if(channel.hold){
    const key=holdLabels[channel.hold]
    return key?translate(key):channel.hold
  }
  if(r?.paused)return translate('sidebar.queuePaused')
  if(!r||!t)return ''
  if(t.talk.pending)return translate('sidebar.state.confirm')
  if(t.draft)return translate('sidebar.state.takeover')
  const deps=waiting(r,t)
  if(deps.length)return translate('sidebar.queueDependencies',{ids:deps.map(x=>'T'+x.id).join('、')})
  if(t.scopedProject&&!requestScope(r).some(p=>p.name===t.project&&p.root))return translate('sidebar.queueLink',{project:t.project})
  return ''
}

type Running={channel:Request['talk'],roots?:string[]}
export function readyTurns(w:Workspace,running:Running[]){
  const all=targets(w)
  const occupied=new Set<string>()
  const claim=(roots:string[])=>roots.forEach(root=>occupied.add(root))
  const busy=new Set(running.map(j=>j.channel))
  for(const job of running){
    if(job.roots)claim(job.roots)
    else{
      const owner=w.requests.find(r=>r.talk===job.channel)
      if(owner){
        claim(requestScope(owner).flatMap(p=>p.root?[p.root]:[]))
        const first=owner.flow?.definition.nodes[0]?.id
        const planning=first&&owner.flow?.sessions[first]
        if(planning)busy.add(planning)
      }
    }
  }
  for(const item of all)if(item.channel.active||item.task?.draft||busy.has(item.channel))claim(rootsOf(item))
  const candidates=all.filter(x=>!x.channel.active&&!busy.has(x.channel)&&nextTurn(x))
  candidates.sort((a,b)=>nextTurn(a)!.at-nextTurn(b)!.at)
  const ready:Target[]=[]
  for(const item of candidates){
    if(running.length+ready.length>=w.limit)break
    const roots=nextTurn(item)?.control?[]:rootsOf(item)
    if(roots.some(root=>occupied.has(root)))continue
    ready.push(item)
    claim(roots)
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
    const reason=t&&r?.gitFlow?.mergeError&&r.tasks.find(x=>x.kind==='开发')===t?'合并待处理':
      t&&r?.tasks[0]===t&&r.planError?(r.needsPlan?'方案生成异常':'方案同步失败'):
      channel.hold?('执行'+channel.hold):
      channel.awaitingReply?'待回复':
      t?.changesError?'变更待核对':
      channel.queue?.some(q=>q.quality)?'':
      r?.autoDeliver&&channel.queue?.length&&!t?.draft&&!channel.pending&&!blocked(item)?'':
      r?.autoDeliver&&!channel.queue?.length&&!r.paused&&(
        (t?.phase==='开发'&&status==='可执行')||
        (item.node===r.flow?.current&&channel.deliveryScheduled&&!channel.messages.length))?'待执行':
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
    const start=old?.before??a?.after??file.before
    const startVersion=old?old.beforeVersion:a?a.afterVersion:file.beforeVersion
    const present=old?old.status!=='added':a?exists(a):file.status!=='added'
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

export function planCandidates(request:Request){
  return request.tasks.filter(t=>t.kind==='开发'&&!done(t)&&t.phase==='开发'&&!t.talk.queue?.length&&!t.talk.active&&!t.talk.hold)
}
