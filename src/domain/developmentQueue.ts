import {conversationOptions} from './agents.ts'
import {planningStep} from './flowDefinition.ts'
import {done,type Request} from './workflow.ts'
import {LocalizedError} from '../i18n/messages.ts'

export function planPending(r:Request){
  const flow=r.flow
  return !!(r.brief&&flow?.current&&planningStep(flow.definition,flow.current))
}
export function planCandidates(request:Request){
  if(request.paused||planPending(request))return []
  return request.tasks.filter(t=>t.kind==='开发'&&!done(t)&&t.phase==='开发'&&!t.talk.queue?.length&&!t.talk.active&&!t.talk.hold&&!t.talk.clarification)
}

export function scheduleDevelopment(request:Request,repairIds?:number[]){
  const candidates=planCandidates(request).filter(task=>!repairIds||repairIds.includes(task.id))
  if(!request.primaryRoot)throw new LocalizedError('chat.tool.noDeliveryProject')
  if(!repairIds)request.autoDeliver=true
  for(const task of candidates){
    const channel=task.talk
    channel.queue=[{id:crypto.randomUUID(),at:Date.now(),automatic:true,execute:true,
      text:'开始开发。',options:conversationOptions(channel)}]
  }
  return candidates.length
}
