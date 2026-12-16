import {LocalizedError} from '../i18n/messages.ts'
import type {RequestFlow} from './flowDefinition.ts'

export type ReviewBlocker={
  project:string
  rootCause:string
  severity:'P0'|'P1'|'P2'
  contract:string
  impact:string
  reassessment?:string
}

export type RepairRound={summary:string,taskIds:number[],blockers:ReviewBlocker[]}

export function reviewCycle(flow:RequestFlow){
  const pending=flow.reviewRepairs
  // Older workspaces retained just the most recent summary and task IDs.
  const history=pending?.history??(pending?[{summary:pending.summary,taskIds:pending.taskIds,blockers:[]}]:[])
  return {
    mode:pending?'incremental':'full',round:history.length+1,
    previous:history.at(-1),
    history,reassess:history.length>=2
  }
}

export const blockerFields={
  blocking:{type:'boolean',const:true,description:'仅阻断项。非阻断意见留在报告，不创建任务。'},
  severity:{type:'string',enum:['P0','P1','P2'],description:'影响等级，不能代替阻断判断。'},
  rootCause:{type:'string',minLength:1,description:'稳定的根因标识，沿用 history 中同一根因，合并同项目同根因的样本。'},
  contract:{type:'string',minLength:1,description:'本项目违反的业务约定、既有行为或工程规范。'},
  impact:{type:'string',minLength:1,description:'变更引入的可达触发路径、实际后果及为何必须阻断。'},
  reassessment:{type:'string',minLength:1,description:'根因重复或已返修两轮时必填：重新审视职责和更简单方案后仍需修复的原因。'}
}

export class ReviewDecisionError extends LocalizedError {}

export function assessBlockers(flow:RequestFlow,tasks:Record<string,unknown>[]):ReviewBlocker[]{
  const {history,reassess}=reviewCycle(flow)
  const key=(project:string,cause:string)=>JSON.stringify([project,cause.trim().toLowerCase()])
  const prior=new Set(history.flatMap(round=>round.blockers.map(b=>key(b.project,b.rootCause))))
  const seen=new Set<string>()
  return tasks.map(task=>{
    const {blocking,severity}=task
    if(blocking!==true||severity!=='P0'&&severity!=='P1'&&severity!=='P2')
      throw new ReviewDecisionError('chat.flow.blockersOnly')
    const field=(name:string)=>typeof task[name]==='string'?task[name].trim():''
    const project=field('project'),rootCause=field('rootCause'),contract=field('contract'),impact=field('impact')
    if(!rootCause||!contract||!impact)throw new ReviewDecisionError('chat.flow.blockerEvidence')
    const id=key(project,rootCause)
    if(seen.has(id))throw new ReviewDecisionError('chat.flow.combineCauses')
    seen.add(id)
    const reassessment=field('reassessment')||undefined
    if((reassess||prior.has(id))&&!reassessment)throw new ReviewDecisionError('chat.flow.reassessRepair')
    return {project,rootCause,severity,contract,impact,reassessment}
  })
}
