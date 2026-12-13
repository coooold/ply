import {defaultAgentOptions,type Agent,type AgentOptions} from './agents.ts'
import {affected,checks,done,get,invalidate,label,state,type Request,type SoloChat,type Task,type Workspace} from './workflow.ts'
import {requestScope} from './directories.ts'
import type {FileChange} from '../platform/taskChanges.ts'
import type {AutoTestResult} from '../platform/autoTests.ts'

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
function failed(r:Request,t:Task,step:QualityStep,detail:string){
  t.reason=detail
  if(step.attempt>=policy(r).repairs)return
  const attempt=step.attempt+1
  t.phase='开发'
  delete t.review;delete t.test;delete t.evidence;delete t.accepted
  schedule(t,{...step,kind:'修复',attempt},step.developer,'第 '+attempt+' 次自动修复 · '+step.kind+'未通过。请修复当前任务并说明改动和验证结果。\n'+detail.slice(-8000))
}
export function reviewPrompt(t:Task){
  const changes=t.changes??[]
  const budget=Math.max(160,Math.floor(24000/(2*changes.length)))
  const files=changes.map(f=>({root:f.root,path:f.path,status:f.status,commit:f.commit,
    before:f.before.slice(0,budget),after:f.after.slice(0,budget),binary:f.binary,
    truncated:Math.max(f.before.length,f.after.length)>budget}))
  return ['请作为独立审查者，核对当前版本的实现、任务差异、验收条件与潜在回归。大文件请结合磁盘内容检查。',
    '仅返回 JSON 对象 {"passed":true,"summary":"审查依据"}。如有阻塞问题，passed 为 false，summary 列出文件、行号、问题和修复建议。',
    JSON.stringify({验收条件:checks(t),开发结果:t.result?.slice(-3000),任务差异:files})].join('\n')
}
export function currentStep(t:Task,s:QualityStep){
  return s.rev===t.rev&&(s.kind==='修复'?t.phase==='开发':s.kind===t.phase)&&
    (s.kind!=='测试'||t.review===t.rev)
}
export function applyReview(r:Request,t:Task,step:QualityStep,agent:Agent,answer:string){
  if(!currentStep(t,step))return '任务版本已变化，未采用本轮审查结论。'
  let value
  try{value=JSON.parse(answer.trim().replace(/^\x60{3}(?:json)?\s*/i,'').replace(/\s*\x60{3}$/,''))}catch{/* Keep the original reply for manual review. */}
  if(typeof value?.passed!=='boolean'||typeof value.summary!=='string'||!value.summary.trim()){
    log(t,'审查',agent,'未取得明确结论，待人工审查')
    t.reason='未取得明确结论，请重新审查。'
    return '审查未返回明确结论，请人工核对或重新审查。\n'+answer
  }
  const summary=value.summary.trim()
  log(t,'审查',agent,summary,value.passed)
  if(value.passed){
    t.review=t.rev;t.phase='测试';t.view='test';delete t.reason
    if(policy(r).tests)testTask(t,step.developer,step.attempt)
  }else failed(r,t,step,summary)
  return (value.passed?'审查通过':'审查未通过')+' · v'+step.rev+'\n'+summary
}
export function applyTests(r:Request,t:Task,step:QualityStep,result:AutoTestResult){
  if(!currentStep(t,step))return '任务版本已变化，未采用本轮测试结果。'
  const {runner,output,passed,unavailable}=result
  if(unavailable){
    log(t,'测试','本地',output)
    t.reason=output
    if(r.autoDeliver&&step.attempt<policy(r).repairs){
      failed(r,t,step,'请按项目已有技术栈补齐能验证本任务验收条件的测试和运行入口，保留原有断言。若需要外部环境，请说明缺少的条件。\n'+output)
      return output+'\n已安排补充测试。'
    }
    return output+'\n请登记实际测试结果。'
  }
  const at=new Date().toISOString()
  t.run={rev:t.rev,at,runner,output,passed}
  log(t,'测试',runner,output.slice(-2800),passed)
  if(passed){
    t.test=t.rev;t.phase='验收';t.evidence=runner+' 测试通过 · '+at;delete t.reason
    deferAcceptance(r,t,step)
  }else failed(r,t,step,runner+'\n'+output)
  return runner+' · v'+step.rev+(passed?' 测试通过，待验收':' 测试失败')+'\n'+output.slice(-4000)
}
export function repaired(r:Request,t:Task,step:QualityStep,answer:string,changed=true){
  log(t,'修复',step.developer.agent,answer.slice(-2000))
  t.result=answer;t.phase='审查'
  if(!changed){
    t.reason='第 '+step.attempt+' 次修复没有文件变化。'+(t.reason||answer)
    return
  }
  delete t.reason
  reviewTask(r,t,step.developer,step.attempt)
}
export function matchesVersion(t:Task,files:FileChange[]){
  return (t.changes??[]).filter(change=>!change.commit).every(change=>{
    const live=files.find(f=>f.root===change.root&&f.path===change.path)
    return live&&(!change.branch||live.branch===change.branch)&&(!change.head||live.head===change.head)&&
      (live.status==='deleted')===(change.status==='deleted')&&
      (change.afterVersion!==undefined?change.afterVersion===live.afterVersion:change.after===live.after)
  })
}
export const projectKey=(r:Request,root:string)=>r.gitFlow?.workspaces.find(ws=>ws.workspaceRoot===root)?.projectRoot??root
export function projectGuidance(w:Workspace,r:Request,t?:Task){
  const knowledge=requestScope(r).flatMap(p=>{
    const text=p.root&&w.knowledge?.[projectKey(r,p.root)]
    return text&&(!t?.scopedProject||p.name===t.project)?[{project:p.name,text}]:[]
  })
  const contracts=(r.contracts??[]).filter(c=>!t||c.provider===t.id||c.consumers.includes(t.id))
  return {knowledge,contracts}
}
export function guidance(w:Workspace,r:Request,t?:Task){
  const {knowledge,contracts}=projectGuidance(w,r,t)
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
export function deliveryReport(r:Request){
  const tasks=r.tasks.filter(t=>t.kind!=='设计')
  return ['# '+r.title+' · 交付报告',tasks.filter(done).length+' / '+tasks.length+' 个执行任务已验收',
    ...tasks.map(t=>['## '+label(t)+' · v'+t.rev+' · '+t.phase,
      '项目 '+(t.scopedProject?t.project:requestScope(r).map(p=>p.name).join('、'))+' · '+state(r,t),
      t.deps.length?'前置任务 '+t.deps.map(id=>'T'+id).join('、'):'',
      t.result,t.reason,t.review===t.rev?'审查通过':'',t.test===t.rev?t.evidence:'',
      ...(t.qualityLog??[]).map(a=>'- v'+a.rev+' '+a.stage+' · '+a.by+' · '+(a.passed===undefined?'':a.passed?'通过':'未通过')+' '+a.summary.slice(-800)),
      ...(t.changes??[]).map(f=>'- '+f.path+' · '+(f.commit??'未提交')),
      ...(t.changeCommits??[]).map(c=>'- '+c.hash+' '+c.message)].filter(Boolean).join('\n')),
    ...(r.contracts??[]).map(c=>'## '+c.name+' · T'+c.provider+' → '+c.consumers.map(id=>'T'+id).join('、')+'\n'+c.text),
    r.flow?.results.review&&'## 整体评审\n'+r.flow.results.review,
    r.flow?.results.archive&&'## 需求归档\n'+r.flow.results.archive,
    r.gitFlow?.completed==='merged'?'已合并到默认分支':r.gitFlow?.mergeError].filter(Boolean).join('\n\n')
}
