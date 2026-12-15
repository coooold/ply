import {flowOf} from './requestFlow.ts'
import {planningStep} from './flowDefinition.ts'
import {advance,done,thread,waiting,type Request,type Task} from './workflow.ts'

export function nextDeliveryNode(r:Request){
  if(r.paused)return
  const flow=r.flow
  const id=flow?.current
  if(!id)return
  const blocked=(c:Request['tasks'][number]['talk'])=>c.pending||c.active||c.hold||c.interrupted||c.awaitingReply||c.queue?.length
  const channel=flow.sessions[id]
  if(channel&&(blocked(channel)||(channel.deliveryScheduled??channel.messages.length)))return
  if(planningStep(flow.definition,id)){
    const index=flow.definition.nodes.findIndex(node=>node.id===id)
    const previous=flow.definition.nodes[index-1]
    if(!Object.values(flow.sessions).some(c=>c.active)&&
      (previous&&Object.hasOwn(flow.results,previous.id)||r.autoDeliver&&channel?.deliveryScheduled===false))return id
    return
  }
  if(!r.autoDeliver||!r.primaryRoot||(id!=='review'&&id!=='archive')||
    r.tasks.some(t=>t.draft||blocked(t.talk))||Object.values(flow.sessions).some(c=>c.active))return
  const tasks=r.tasks.filter(t=>t.kind!=='设计')
  if(tasks.length&&tasks.every(done))return id
}

export function prepareDeliveryNode(r:Request,id:string){
  const flow=flowOf(r)
  if(flow.current!==id)throw Error('尚未到达该流程节点')
  const channel=flow.sessions[id]??={...thread(r.talk.agent),model:r.talk.model}
  channel.deliveryScheduled=true
  const text=id==='product'?'请完成产品方案。':id==='technical'?'请完成技术方案。':
    id==='plan'?'请拆解开发计划。':id==='review'?'请完成整体 CR。':id==='archive'?'请完成需求归档。':
    '请完成当前节点。'
  return {channel,text}
}

export function acceptVerifiedTask(r:Request,t:Task){
  if(!r.autoDeliver||r.paused||t.phase!=='验收'||t.draft||t.talk.pending||t.talk.hold||
    t.talk.queue?.length||waiting(r,t).length||!t.changes?.length||
    t.review!==t.rev||t.test!==t.rev||!t.evidence?.trim()||t.run?.rev!==t.rev||!t.run.passed||
    !t.qualityLog?.some(line=>line.stage==='审查'&&line.rev===t.rev&&line.passed))return false
  advance(r,t)
  return true
}
