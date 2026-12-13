import {defaultAgentOptions,type Agent,type AgentOptions} from './agents.ts'
import {affected,checks,get,invalidate,taskReasonText,testEvidence,type Request,type SoloChat,type Task,type TaskChange,type TaskReason,type Workspace} from './workflow.ts'
import {requestScope} from './directories.ts'
import {checkpointDiff} from './checkpoints.ts'
import {committedChangeKey,type FileChange} from '../platform/taskChanges.ts'
import type {AutoTestResult} from '../platform/autoTests.ts'
import {createI18n} from '../i18n/messages.ts'
import {testReportOutput,type TestReportReceipt} from './testReports.ts'

const defaultTranslation=createI18n(undefined).t

export type Automation={reviewer:Agent|'自动'|'人工',tests:boolean,repairs:number}
export type QualityStep={kind:'审查'|'测试'|'修复'|'验收',rev:number,attempt:number,developer:AgentOptions}
export type QualityRecord={rev:number,at:string,stage:QualityStep['kind'],by:string,summary:string,passed?:boolean}
export type Contract={name:string,provider:number,consumers:number[],text:string}
export const policy=(r:Request):Automation=>r.automation??{reviewer:'自动',tests:true,repairs:2}

function log(t:Task,stage:QualityStep['kind'],by:string,summary:string,passed?:boolean){
  ;(t.qualityLog??=[]).push({rev:t.rev,at:new Date().toISOString(),stage,by,summary,passed})
}
function schedule(t:Task,step:QualityStep,options:AgentOptions,text:string){
  const queue=t.talk.queue??=[]
  queue.unshift({id:crypto.randomUUID(),at:Date.now(),text,automatic:true,quality:step,options})
}
export function reviewTask(r:Request,t:Task,developer:AgentOptions,attempt=0,manual=false){
  const {reviewer}=policy(r)
  if(t.phase!=='审查'||!t.changes?.length||t.changesError||(!manual&&reviewer==='人工'))return
  const options=reviewer==='自动'||reviewer==='人工'?developer:defaultAgentOptions(reviewer)
  schedule(t,{kind:'审查',rev:t.rev,developer,attempt},options,'独立审查任务变更 · v'+t.rev)
}
export function testTask(t:Task,developer:AgentOptions,attempt=0){
  if(t.phase==='测试'&&t.review===t.rev)
    schedule(t,{kind:'测试',rev:t.rev,developer,attempt},developer,'运行项目测试 · v'+t.rev)
}
export function deferAcceptance(r:Request,t:Task,step:QualityStep){
  if(!r.autoDeliver||t.phase!=='验收'||t.rev!==step.rev||(!r.paused&&!t.talk.queue?.length))return
  const queue=t.talk.queue??=[]
  if(queue.some(turn=>turn.quality?.kind==='验收'&&turn.quality.rev===step.rev))return
  queue.push({id:crypto.randomUUID(),at:Date.now(),automatic:true,options:step.developer,
    quality:{...step,kind:'验收'},text:'核对文件并验收 · v'+t.rev})
}
function failed(r:Request,t:Task,step:QualityStep,detail:TaskReason){
  t.reason=detail
  if(step.attempt>=policy(r).repairs)return
  const attempt=step.attempt+1
  t.phase='开发'
  delete t.review;delete t.test;delete t.evidence;delete t.accepted
  const guidance=attempt>=2?'先对照交接文件中历次问题定位共同根因，补充能复现问题的最小回归，再集中修复。':''
  schedule(t,{...step,kind:'修复',attempt},step.developer,'第 '+attempt+' 次自动修复 · '+step.kind+'未通过。'+guidance+'请修复当前任务并说明改动和验证结果。\n'+taskReasonText(detail)!.slice(-8000))
}
export function reviewContext(t:Task,maxBytes=24000){
  const history=t.qualityLog??[]
  const previous=history.slice().reverse().find(line=>line.rev<t.rev&&line.stage==='审查')
  const checkpoint=t.changeCheckpoints?.at(-1)
  // Only an adjacent repair with a recorded delta has a reliable review
  // baseline. Manual edits, rollbacks and missing revisions get full review.
  const incremental=previous?.rev===t.rev-1&&checkpoint?.version===t.rev&&!checkpoint.restoredAt&&
    checkpoint.files.length>0&&history.some(line=>line.rev===t.rev&&line.stage==='修复')
  const changes=incremental?checkpointDiff(checkpoint):t.changes??[]
  const budget=Math.floor(maxBytes/(2*Math.max(1,changes.length)))
  const files=changes.map(f=>({root:f.root,path:f.path,status:f.status,commit:f.commit,
    before:f.before.slice(0,budget),after:f.after.slice(0,budget),binary:f.binary,
    truncated:Math.max(f.before.length,f.after.length)>budget}))
  const issues=history.filter(line=>line.passed===false&&line.rev<=t.rev).slice(-2)
    .map(({rev,stage,summary})=>({rev,stage,summary:summary.slice(-Math.min(1600,Math.floor(maxBytes/4)))}))
  return {验收条件:checks(t),开发结果:t.result?.slice(-3000),任务差异:files,
    审查范围:incremental?'增量':'完整',上轮版本:incremental?previous.rev:undefined,
    全部变更:incremental?t.changes?.map(file=>({root:file.root,path:file.path})):undefined,
    历次问题:issues.length?issues:undefined}
}
export function reviewPrompt(t:Task,context=reviewContext(t)){
  return ['只检查本次任务的核心用户操作和本轮改动。优先复用已有测试结果。只有主要操作无法完成、数据丢失或本次变更引入的严重回归才阻塞。边界情况和可选改进作为建议，不阻塞交付。',
    '首轮一次列全可复现的阻塞问题。返修后只复核这些问题与修复直接影响的路径，不重复全面审查。',
    '仅返回 JSON 对象 {"passed":true,"summary":"审查依据"}。如有阻塞问题，passed 为 false，summary 列出文件、行号、问题和修复建议。',
    JSON.stringify(context)].join('\n')
}
export function currentStep(t:Task,s:QualityStep){
  return s.rev===t.rev&&(s.kind==='修复'?t.phase==='开发':s.kind===t.phase)&&
    (s.kind!=='测试'||t.review===t.rev)
}
export function applyReview(r:Request,t:Task,step:QualityStep,agent:Agent,answer:string,translate=defaultTranslation){
  if(!currentStep(t,step))return translate('chat.quality.staleReview')
  let value
  try{value=JSON.parse(answer.trim().replace(/^\x60{3}(?:json)?\s*/i,'').replace(/\s*\x60{3}$/,''))}catch{/* Keep the original reply for manual review. */}
  if(typeof value?.passed!=='boolean'||typeof value.summary!=='string'||!value.summary.trim()){
    const summary=translate('chat.quality.unclearReview')
    log(t,'审查',agent,summary)
    t.reason={key:'chat.quality.unclearReview'}
    return summary+'\n'+answer
  }
  const summary=value.summary.trim()
  log(t,'审查',agent,summary,value.passed)
  if(value.passed){
    t.review=t.rev;t.phase='测试';t.view='test';delete t.reason
    if(policy(r).tests)testTask(t,step.developer,step.attempt)
  }else failed(r,t,step,summary)
  return translate(value.passed?'chat.quality.reviewPassed':'chat.quality.reviewFailed',{version:String(step.rev)})+'\n'+summary
}
export function applyTests(r:Request,t:Task,step:QualityStep,result:AutoTestResult,translate=defaultTranslation):TestReportReceipt|undefined{
  if(!currentStep(t,step))return
  const {runner,output,passed,unavailable,diagnostics}=result
  const receipt={report:result,version:step.rev}
  const reason={testReport:result}
  if(unavailable){
    log(t,'测试','本地',testReportOutput(result,translate))
    t.reason=reason
    if(r.autoDeliver&&step.attempt<policy(r).repairs){
      failed(r,t,step,{key:'chat.quality.missingTestCommand',detail:reason})
      return {...receipt,state:'addTests'}
    }
    return {...receipt,state:'recordTests'}
  }
  const at=new Date().toISOString()
  t.run={rev:t.rev,at,runner,output,passed,diagnostics}
  log(t,'测试',runner,testReportOutput(result,translate,2800),passed)
  if(passed){
    t.test=t.rev;t.phase='验收';t.evidence=testEvidence(t.run);delete t.reason
    deferAcceptance(r,t,step)
  }else failed(r,t,step,reason)
  return {...receipt,state:passed?'passed':'failed'}
}
export function repaired(r:Request,t:Task,step:QualityStep,answer:string,changed=true){
  log(t,'修复',step.developer.agent,answer.slice(-2000))
  t.result=answer;t.phase='审查'
  if(!changed){
    t.reason={key:'chat.quality.unchangedRepair',params:{attempt:step.attempt},detail:t.reason||answer}
    return
  }
  delete t.reason
  reviewTask(r,t,step.developer,step.attempt)
}
export function matchesChangeVersion(change:TaskChange,files:FileChange[],committed:ReadonlySet<string>){
  const live=files.find(f=>f.root===change.root&&f.path===change.path)
  if(change.commit)return !live&&committed.has(committedChangeKey(change))
  return !!live&&(!change.branch||live.branch===change.branch)&&
    (change.baseVersion!==undefined?live.beforeVersion===change.baseVersion:!change.head||live.head===change.head)&&
    (live.status==='deleted')===(change.status==='deleted')&&
    (change.afterVersion!==undefined?change.afterVersion===live.afterVersion:change.after===live.after)
}
export function matchesVersion(t:Task,files:FileChange[],committed:ReadonlySet<string>=new Set()){
  const latest=new Map((t.changes??[]).map(change=>[JSON.stringify([change.root,change.path]),change]))
  return [...latest.values()].every(change=>matchesChangeVersion(change,files,committed))
}
export function qualityTurnText(kind:QualityStep['kind'],translate:typeof defaultTranslation){
  const labels={审查:'review',测试:'test',修复:'repair',验收:'accept'} as const
  return translate(`chat.quality.turn.${labels[kind]}`)
}
export const projectKey=(r:Request,root:string)=>r.gitFlow?.workspaces.find(ws=>ws.workspaceRoot===root)?.projectRoot??root
export function projectGuidance(w:Workspace,r:Request,t?:Task,allContracts=r.contracts??[]){
  const knowledge=requestScope(r).flatMap(p=>{
    const text=p.root&&w.knowledge?.[projectKey(r,p.root)]
    return text&&(!t?.scopedProject||p.name===t.project)?[{project:p.name,text}]:[]
  })
  const contracts=allContracts.filter(c=>!t||c.provider===t.id||c.consumers.includes(t.id))
  return {knowledge,contracts}
}
export function guidance(w:Workspace,r:Request,t?:Task,allContracts?:Contract[]){
  const {knowledge,contracts}=projectGuidance(w,r,t,allContracts)
  return knowledge.length||contracts.length?JSON.stringify({项目知识:knowledge,接口约定:contracts})+'\n':''
}
export function soloKnowledge(w:Workspace,solo:SoloChat){
  return (solo.projects??[]).flatMap(({root,name})=>{
    const text=root&&w.knowledge?.[root]
    return text?[{project:name,text}]:[]
  })
}
export function soloGuidance(w:Workspace,solo:SoloChat){
  const knowledge=soloKnowledge(w,solo)
  return knowledge.length?JSON.stringify({项目知识:knowledge})+'\n':''
}
export function contractImpact(r:Request,c:Contract){
  const up=get(r,c.provider)
  if(!c.name.trim()||!c.text.trim()||!c.consumers.length)throw Error('请补齐接口名称、约定和使用任务。')
  const downstream=c.consumers.map(id=>get(r,id))
  if(downstream.some(t=>affected(r,t).includes(up)))throw Error('此依赖会形成循环。')
  const tasks=new Set([up,...downstream].flatMap(t=>affected(r,t)))
  return [...tasks]
}
export function setContract(r:Request,c:Contract){
  const scope=contractImpact(r,c)
  const previous=r.contracts?.find(x=>x.name===c.name)
  if(previous&&previous.provider!==c.provider)throw Error('同名接口已经指定了提供任务。')
  if(JSON.stringify(previous)===JSON.stringify(c))return
  if(scope.some(t=>t.talk.active||t.draft||t.talk.pending))throw Error('请先处理受影响任务的执行或人工编辑。')
  for(const id of c.consumers){
    const consumer=get(r,id)
    if(!consumer.deps.includes(c.provider))consumer.deps.push(c.provider)
  }
  invalidate(r,get(r,c.provider))
  if(previous)Object.assign(previous,c)
  else (r.contracts??=[]).push(c)
}
