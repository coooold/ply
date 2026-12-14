import {requestThreads} from './directories.ts'
import {flowOf} from './requestFlow.ts'
import {planningStep} from './flowDefinition.ts'
import {advance,done,manualAcceptance,thread,waiting,type Request,type Task} from './workflow.ts'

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
    if(previous&&Object.hasOwn(flow.results,previous.id)&&!Object.values(flow.sessions).some(c=>c.active))return id
    return
  }
  if(!r.autoDeliver||!r.primaryRoot||(id!=='review'&&id!=='archive')||
    r.tasks.some(t=>t.draft)||requestThreads(r).some(blocked))return
  const tasks=r.tasks.filter(t=>t.kind!=='设计')
  if(tasks.length&&tasks.every(done))return id
}

export function prepareDeliveryNode(r:Request,id:string){
  const flow=flowOf(r)
  if(flow.current!==id)throw Error('尚未到达该流程节点')
  const channel=flow.sessions[id]??={...thread(r.talk.agent),model:r.talk.model}
  channel.deliveryScheduled=true
  const text=id==='technical'?'依据已保存的产品方案继续技术设计。':
    id==='plan'?'依据已保存的两份方案继续拆解开发计划。':
    id==='review'?'对照需求、实际代码和任务的审查测试记录，完成整体评审。通过后调用 advance_node，有阻塞请指出任务、文件和具体原因。':
    '核对交付内容、版本和测试证据，完成需求归档并调用 advance_node。'
  const acceptance=['review','archive'].includes(id)&&r.tasks.some(manualAcceptance)
    ?' 请同时如实说明用户授权验收和实际审查测试结果。':''
  return {channel,text:text+acceptance}
}

export function acceptVerifiedTask(r:Request,t:Task){
  if(!r.autoDeliver||r.paused||t.phase!=='验收'||t.draft||t.talk.pending||t.talk.hold||
    t.talk.queue?.length||waiting(r,t).length||!t.changes?.length||
    t.review!==t.rev||t.test!==t.rev||!t.evidence?.trim()||t.run?.rev!==t.rev||!t.run.passed||
    !t.qualityLog?.some(line=>line.stage==='审查'&&line.rev===t.rev&&line.passed))return false
  advance(r,t)
  return true
}
