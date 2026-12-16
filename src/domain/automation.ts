import {knowledgeHint} from './archiveKnowledge.ts'
import {diffLines} from 'diff'
import type {Agent,AgentOptions} from './agents.ts'
import {affected,checks,get,invalidate,taskAutoDelivery,testEvidence,type Request,type SoloChat,type Task,type TaskReason,type Workspace} from './workflow.ts'
import {requestScope} from './directories.ts'
import {checkpointDiff} from './checkpoints.ts'
import type {FileChange} from '../platform/taskChanges.ts'
import type {AutoTestResult} from '../platform/autoTests.ts'
import {createI18n} from '../i18n/messages.ts'
import {testReportOutput,type TestReportReceipt} from './testReports.ts'

const defaultTranslation=createI18n(undefined).t

export type Automation={reviewer:Agent|'自动'|'人工',tests:boolean,repairs:number}
export type QualityStep={kind:'审查'|'测试'|'修复'|'验收',rev:number,attempt:number,developer:AgentOptions,changedBeforeClarification?:boolean}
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
export function reviewTask(t:Task,developer:AgentOptions,attempt=0){
  if(t.phase!=='审查'||!t.changes?.length)return
  schedule(t,{kind:'审查',rev:t.rev,developer,attempt},developer,'请轻量审查当前任务的代码差异。')
}
export function testTask(t:Task,developer:AgentOptions,attempt=0){
  if(t.phase==='测试'&&t.review===t.rev)
    schedule(t,{kind:'测试',rev:t.rev,developer,attempt},developer,'请运行项目测试 · v'+t.rev)
}
export function deferAcceptance(r:Request,t:Task,step:QualityStep){
  if(!taskAutoDelivery(r,t)||t.phase!=='验收'||t.rev!==step.rev||(!r.paused&&!t.talk.queue?.length))return
  const queue=t.talk.queue??=[]
  if(queue.some(turn=>turn.quality?.kind==='验收'&&turn.quality.rev===step.rev))return
  queue.push({id:crypto.randomUUID(),at:Date.now(),automatic:true,options:step.developer,
    quality:{...step,kind:'验收'},text:'请验收 · v'+t.rev})
}
function failed(r:Request,t:Task,step:QualityStep,detail:TaskReason){
  t.reason=detail
  if(r.executionMode==='manual'||step.attempt>=policy(r).repairs)return
  const attempt=step.attempt+1
  t.phase='开发'
  delete t.review;delete t.test;delete t.evidence;delete t.accepted
  schedule(t,{...step,kind:'修复',attempt,changedBeforeClarification:undefined},step.developer,'请修复当前问题。')
}
export function reviewContext(t:Task,maxBytes=24000,liveChanges?:readonly FileChange[]){
  const history=t.qualityLog??[]
  const previous=history.slice().reverse().find(line=>line.rev<t.rev&&line.stage==='审查')
  const checkpoint=t.changeCheckpoints?.at(-1)
  // Only an adjacent repair with a recorded delta has a reliable review
  // baseline. Manual edits, rollbacks and missing revisions get full review.
  const incremental=previous?.rev===t.rev-1&&checkpoint?.version===t.rev&&!checkpoint.restoredAt&&
    checkpoint.files.length>0&&history.some(line=>line.rev===t.rev&&line.stage==='修复')
  const changes=incremental?checkpointDiff(checkpoint):t.changes??[]
  const budget=Math.floor(maxBytes/(2*Math.max(1,changes.length)))
  const summarize=(f:FileChange&{commit?:string})=>{
    const parts=f.binary?undefined:diffLines(f.before,f.after,{maxEditLength:1200})
    let before=1,after=1,remaining=2*budget
    let truncated=!f.binary&&!parts
    const differences=parts?.flatMap(part=>{
      const change=part.added||part.removed
      const line=part.added?after:before
      if(!part.added)before+=part.count
      if(!part.removed)after+=part.count
      if(!change)return []
      const text=part.value.slice(0,remaining)
      remaining-=text.length
      if(text!==part.value)truncated=true
      return text?[{side:part.added?'新增':'删除',line,text}]:[]
    })
    return {root:f.root,path:f.path,status:f.status,commit:f.commit,binary:f.binary,differences,truncated}
  }
  const issues=history.filter(line=>line.passed===false&&line.rev<=t.rev).slice(-2)
    .map(({rev,stage,summary})=>({rev,stage,summary:summary.slice(-Math.min(1600,Math.floor(maxBytes/4)))}))
  const recorded=new Map((t.changes??[]).map(file=>[changePathKey(file),file]))
  const drift=liveChanges?.filter(file=>file.after!==recorded.get(changePathKey(file))?.after)
    .map(({root,path})=>({root,path}))
  return {验收条件:checks(t),开发结果:t.result?.slice(-3000),任务差异:changes.map(summarize),
    任务文件工作区变化:drift?.length?drift:undefined,
    审查范围:incremental?'增量':'完整',上轮版本:incremental?previous.rev:undefined,
    全部变更:incremental?t.changes?.map(file=>({root:file.root,path:file.path})):undefined,
    历次问题:issues.length?issues:undefined}
}
export function reviewPrompt(t:Task,context=reviewContext(t)){
  return ['在当前开发会话轻量审查，只审查本任务的变更行；必要时读取相邻代码核实影响。',
    '不要修改文件、启动主审、生成报告或排查与本任务无关的问题。工作区有额外变化时只核实本任务变更行的当前内容，不扩大范围。复审只复验上轮未决问题和新增差异。',
    '仅返回 JSON：{"passed":true,"summary":"简述核对结论"}。仅本次变更违反本项目契约并造成可达的阻断影响时 passed 为 false，说明位置、触发条件和后果。检查过度设计；非阻断建议不退回。',
    JSON.stringify(context)].join('\n')
}
export function currentStep(t:Task,s:QualityStep){
  return s.rev===t.rev&&(s.kind==='修复'?t.phase==='开发':s.kind===t.phase)&&
    (s.kind!=='测试'||t.review===t.rev)
}
export function applyReview(r:Request,t:Task,step:QualityStep,agent:Agent,answer:string,translate=defaultTranslation){
  if(!currentStep(t,step))return translate('chat.quality.staleReview')
  let value
  try{value=JSON.parse(answer.trim().replace(/^\x60{3}(?:json)?\s*/i,'').replace(/\s*\x60{3}$/,''))}catch{/* An invalid result must not pass review. */}
  if(typeof value?.passed!=='boolean'||typeof value.summary!=='string'||!value.summary.trim()){
    const summary=translate('chat.quality.unclearReview')
    log(t,'审查',agent,summary)
    t.reason={key:'chat.quality.unclearReview'}
    return summary
  }
  const summary=value.summary.trim()
  log(t,'审查',agent,summary,value.passed)
  if(value.passed){
    t.review=t.rev;t.phase='测试';t.view='test';delete t.reason
    if(r.executionMode!=='manual'&&policy(r).tests)testTask(t,step.developer,step.attempt)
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
    if(taskAutoDelivery(r,t)&&step.attempt<policy(r).repairs){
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
  if(r.executionMode!=='manual')reviewTask(t,step.developer,step.attempt)
}
export const changePathKey=({root,path}:Pick<FileChange,'root'|'path'>)=>JSON.stringify([root,path])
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
  const plan=t&&r.flow?.results.plan
  const archive=requestScope(r).some(p=>p.root&&(!t?.scopedProject||p.name===t.project))?knowledgeHint:undefined
  return plan||knowledge.length||contracts.length||archive?
    JSON.stringify({开发计划交接:plan,项目知识:knowledge,归档知识:archive,接口约定:contracts})+'\n':''
}
export function soloKnowledge(w:Workspace,solo:SoloChat){
  return (solo.projects??[]).flatMap(({root,name})=>{
    if(!root||!w.knowledge)return []
    const known=w.knowledge[root]===undefined?w.requests.find(r=>projectKey(r,root)!==root):undefined
    const text=w.knowledge[known?projectKey(known,root):root]
    return text?[{project:name,text}]:[]
  })
}
export function soloGuidance(w:Workspace,solo:SoloChat){
  const knowledge=soloKnowledge(w,solo)
  const archive=solo.projects?.some(p=>p.root)?knowledgeHint:undefined
  return knowledge.length||archive?JSON.stringify({项目知识:knowledge,归档知识:archive})+'\n':''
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
