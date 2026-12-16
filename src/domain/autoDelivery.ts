import {flowOf} from './requestFlow.ts'
import {nodePrompt,planningStep} from './flowDefinition.ts'
import {createI18n} from '../i18n/messages.ts'
import {advance,done,taskAutoDelivery,thread,waiting,type Request,type Task} from './workflow.ts'

const blocked=(c:Request['tasks'][number]['talk'])=>c.pending||c.clarification||c.active||c.hold||c.interrupted||c.awaitingReply||c.queue?.length
const awaitingReviewTask=(r:Request)=>r.tasks.some(t=>t.kind==='开发'&&(!done(t)||t.draft||blocked(t.talk)))

export function reviewRepairsPending(r:Request){
  return r.flow?.current==='review'&&!!r.flow.reviewRepairs&&awaitingReviewTask(r)
}

export function nextDeliveryNode(r:Request){
  if(r.paused||r.executionMode==='manual')return
  const flow=r.flow
  const id=flow?.current
  if(!id)return
  const channel=flow.sessions[id]
  if(channel&&(blocked(channel)||
    (channel.deliveryScheduled??channel.messages.length)))return
  const deliveryNode=id==='review'||id==='archive'
  if(!deliveryNode){
    if(channel?.draft.trim()||channel?.attachments?.length)return
    const index=flow.definition.nodes.findIndex(node=>node.id===id)
    const previous=flow.definition.nodes[index-1]
    if(!r.autoDeliver&&!planningStep(flow.definition,id)&&
      flow.definition.nodes.slice(0,index).some(node=>['plan','review','archive'].includes(node.id)))return
    if(!Object.values(flow.sessions).some(c=>c.active)&&
      (previous&&Object.hasOwn(flow.results,previous.id)||
        planningStep(flow.definition,id)&&r.autoDeliver&&channel?.deliveryScheduled===false))return id
    return
  }
  const rereview=id==='review'&&!!flow.reviewRepairs
  if(rereview&&(channel?.draft.trim()||channel?.attachments?.length))return
  if((!r.autoDeliver&&!rereview)||!r.primaryRoot||
    r.tasks.some(t=>t.draft||blocked(t.talk))||Object.values(flow.sessions).some(c=>c.active))return
  const tasks=r.tasks.filter(t=>t.kind!=='设计')
  if(tasks.length&&tasks.every(done))return id
}

export function prepareDeliveryNode(r:Request,id:string,translate?:ReturnType<typeof createI18n>['t'],resume=false){
  const flow=flowOf(r)
  const node=flow.definition.nodes.find(node=>node.id===id)
  if(!node||flow.current!==id)throw Error('尚未到达该流程节点')
  const channel=flow.sessions[id]??={...thread(r.talk.agent),model:r.talk.model}
  channel.deliveryScheduled=true
  const t=translate??createI18n(undefined).t
  const firstRequest=r.executionMode==='manual'&&node===flow.definition.nodes[0]&&!channel.messages.length&&r.brief
  const text=firstRequest||(id==='review'&&flow.reviewRepairs?t('chat.request.rereview'):nodePrompt(flow.definition,node,t,resume))
  return {channel,text}
}

export function canAutomaticallyAccept(r:Request,t:Task){
  return !!(taskAutoDelivery(r,t)&&!r.paused&&t.phase==='验收'&&!t.draft&&!t.talk.pending&&!t.talk.hold&&
    !t.talk.queue?.length&&!waiting(r,t).length&&t.changes?.length&&
    t.review===t.rev&&t.test===t.rev&&t.evidence?.trim()&&t.run?.rev===t.rev&&t.run.passed&&
    t.qualityLog?.some(line=>line.stage==='审查'&&line.rev===t.rev&&line.passed))
}

export function acceptVerifiedTask(r:Request,t:Task){
  if(!canAutomaticallyAccept(r,t))return false
  advance(r,t)
  return true
}
