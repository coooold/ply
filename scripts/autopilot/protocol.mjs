import {execFileSync} from 'node:child_process'
import {readFileSync,writeFileSync,mkdirSync,existsSync,unlinkSync} from 'node:fs'
import {join,dirname} from 'node:path'

const string={type:'string'}
const array=items=>({type:'array',items})
const object=properties=>({type:'object',additionalProperties:false,properties,required:Object.keys(properties)})
const fields=values=>({type:'string',enum:values})
const response=properties=>object({...properties,reads:array(object({path:string,line:{type:'integer'}}))})
const verdict={verdict:fields(['pass','repair','invalid-test']),summary:string,testIssue:string}
const criterion={id:{type:'integer'},met:{type:'boolean'}}
const severity=fields(['high','medium','low'])
export const schemas={
  product:response({summary:string,criteria:array(string),files:array(string)}),
  technical:response({summary:string,files:array(string)}),
  plan:response({summary:string,baseline:fields(['regression','preserve']),tasks:array(object({
    goal:string,files:array(string),wave:{type:'integer'},criteria:array({type:'integer'}),verification:string
  })),testFiles:array(string),risks:array(object({
    risk:string,severity,criteria:array({type:'integer'}),files:array(string),verification:string
  }))}),
  test:response({summary:string,path:string,code:string}),
  develop:response({summary:string,edits:array(object({path:string,before:string,after:string}))}),
  review:response({...verdict,criteria:array(object(criterion)),issues:array(object({
    id:string,status:fields(['open','resolved','out-of-scope','non-blocking']),severity,problem:string
  })),rootCause:string}),
  accept:response({...verdict,criteria:array(object({...criterion,evidence:string})),findings:array(string),scopeDispositions:array(object({
    id:string,status:fields(['in-scope','out-of-scope']),evidence:string
  }))})
}
schemas.repair=schemas.develop

export function files(cwd) {
  return execFileSync('git',['ls-files','-z'],{cwd,encoding:'utf8'}).split('\0').filter(Boolean)
}
// Quoted labels often have consumers outside the feature's own directory.
export function referencedFiles(cwd,request){
  const phrases=[...request.matchAll(/“([^”\n]+)”|「([^」\n]+)」|"([^"\n]+)"|`([^`\n]+)`/g)]
    .map(match=>match.slice(1).find(Boolean).trim()).filter(text=>text.length>1)
  if(!phrases.length) return []
  try{
    return execFileSync('git',['grep','-Ilz','-F',...phrases.flatMap(p=>['-e',p]),'--',
      'src','tests','scripts','native/src','src-tauri/src'],{cwd,encoding:'utf8'}).split('\0').filter(Boolean)
  }catch(error){
    if(error.status===1) return []
    throw error
  }
}
export function context(cwd,names,limit=115000) {
  let text=''
  const known=new Set(files(cwd))
  for(const path of new Set(names)){
    if(!known.has(path)) continue
    const raw=readFileSync(join(cwd,path))
    if(raw.includes(0)) continue
    const content=raw.toString('utf8').replaceAll('\r\n','\n')
    const room=Math.min(38000,Math.max(0,limit-text.length))
    text+='\n--- '+path+' ---\n'+content.slice(0,room)+(room<content.length?'\n[文件有截断]':'')
    if(text.length>=limit) break
  }
  return text
}

export function readSnapshot(cwd,reads,baseline,previous){
  const current=new Set(files(cwd))
  const original=baseline&&new Set(files(baseline))
  const earlier=previous&&new Set(files(previous))
  let text=''
  for(const {path:requested,line} of reads){
    const baseRead=baseline&&requested.startsWith('@base/')
    const previousRead=previous&&requested.startsWith('@previous/')
    const path=baseRead?requested.slice(6):previousRead?requested.slice(10):requested
    const known=baseRead?original:previousRead?earlier:current
    if(!known.has(path)){
      text+='\n路径不存在 '+requested
      continue
    }
    const from=Math.max(0,line-1)
    const lines=readFileSync(join(baseRead?baseline:previousRead?previous:cwd,path),'utf8').split(/\r?\n/)
    const content=lines.slice(from,from+500).join('\n')
    const part=content.slice(0,30000)
    text+='\n--- '+requested+' 从第 '+(from+1)+' 行起 ---\n'+part
    if(from>=lines.length) text+='[超出文件末尾，共 '+lines.length+' 行]'
    else if(part.length<content.length||from+500<lines.length) text+='\n[文件有截断，可继续请求后续行]'
    if(text.length>85000) return text.slice(0,85000)+'\n[补充源码有截断]'
  }
  return text
}
export function validPath(path) {
  if(typeof path!=='string'||!path||/[\\:\0\n\r]/.test(path)||path.split('/').some(p=>!p||p==='..'||p==='.'||p.toLowerCase()==='.git'))
    throw Error('无效的仓库相对路径 '+path)
  return path
}
export function applyEdits(cwd,edits) {
  const changes=new Map()
  for(const {path,before,after} of edits){
    const name=join(cwd,validPath(path))
    const old=changes.has(name)?changes.get(name):existsSync(name)?readFileSync(name,'utf8'):null
    if(old===null){
      if(before!==''||!after) throw Error('新文件需要空 before 和完整内容 '+path)
      changes.set(name,after)
      continue
    }
    const from=before.replaceAll('\r\n','\n')
    const text=old.replaceAll('\r\n','\n')
    const index=text.indexOf(from)
    if(!from||index<0||index!==text.lastIndexOf(from)) throw Error('修改片段无法唯一定位 '+path+' '+from.slice(0,180))
    // Compute offsets in the original file, preserving mixed line endings outside the edit.
    const offset=n=>{
      let end=n
      for(let i=0;i<end;i++) if(old[i]==='\r' && old[i+1]==='\n') end++
      return end
    }
    const start=offset(index),end=offset(index+from.length)
    const to=after.replaceAll('\r\n','\n').replaceAll('\n',old.includes('\r\n')?'\r\n':'\n')
    changes.set(name,old.slice(0,start)+to+old.slice(end))
  }
  for(const [name,value] of changes){
    if(!value && existsSync(name)) unlinkSync(name)
    else {mkdirSync(dirname(name),{recursive:true});writeFileSync(name,value)}
  }
}

export function accepted(answer,plan){
  return answer.verdict==='pass' && !answer.testIssue?.trim() && answer.findings.length===0 &&
    !answer.issues?.some(issue=>issue.status==='open') &&
    answer.criteria.length===plan.criteria.length && plan.criteria.every((_,i)=>
      answer.criteria.some(c=>c.id===i+1 && c.met===true && c.evidence.trim()))
}

export function validatePlan(plan){
  if(!plan.tasks.length || !plan.criteria.length || plan.criteria.some(c=>!c.trim()) ||
      plan.tasks.some(t=>!t.goal.trim()||!Number.isInteger(t.wave)||t.wave<1||!t.files.length))
    throw Error('计划需要明确目标、工作批次、路径和验收条件')
  const covered=new Set()
  for(const task of plan.tasks){
    if(!task.verification?.trim() || !task.criteria?.length ||
        task.criteria.some(id=>!Number.isInteger(id)||id<1||id>plan.criteria.length))
      throw Error('任务需要有效的验收标准序号和验证方法 '+task.goal)
    for(const id of task.criteria) covered.add(id)
  }
  const missing=plan.criteria.map((_,i)=>i+1).filter(id=>!covered.has(id))
  if(missing.length) throw Error('尚无任务覆盖验收标准 '+missing.join('、'))
  if(plan.risks?.some(risk=>!risk.risk.trim()||!risk.verification.trim()||!risk.files.length||
      !risk.criteria.length||risk.criteria.some(id=>!Number.isInteger(id)||id<1||id>plan.criteria.length)))
    throw Error('每项审查风险需要关联有效的验收标准、源码路径和核查方法')
  return plan
}

export function prompt(role,body){
  const delivery={
    product:'提交产品方案。criteria 是可观察的验收标准；files 列出技术设计所需的关键文件。',
    technical:'以已保存的产品方案为输入，提交技术方案和需要审查的准确路径。',
    plan:'baseline 为 regression（新增或修复）或 preserve（保持已有行为）。wave 从 1 起，是任务之间的依赖批次；任务 criteria 从 1 起，合计覆盖全部标准。files 用于识别并行冲突；testFiles 给测试作者。risks 逐项关联严重度、验收标准、源码和验证方法。',
    test:'独立测试使用 node:test 与 node:assert/strict，新路径为 tests/<英文语义名>.test.mjs。若已写入工作副本，返回 path 和空 code；否则用 code 返回全文。',
    develop:'实现本轮分配的开发任务。',
    repair:'根据本轮反馈返修。连续两轮未收敛时，在 summary 记录共同根因与复验点。',
    review:'你是本轮 CR 主审，可按实际风险委派原生 ply_cr_reviewer。按 record.review.mode 执行：full 首次全量；incremental 只复核遗留问题、修复差异和受影响调用链；root-cause 在此范围重审反复失败的共同根因、简化方案与复验依据，并填写 rootCause。criteria 只给 id、met。阻断项（open）必须由本次变更引入或放大，说明触发路径、具体影响、违反的需求或契约及归属；severity 只描述影响，非阻断问题填 non-blocking 并可判 pass。问题和影响标到代码行段，详细依据写在弹窗中。同一根因合并，不为多个等价反例分别返修。已证实关闭才标 resolved；既有阻断项的范围争议用 out-of-scope，交独立验收核定，不能改成 non-blocking 来绕过复核。issues 用已有 review.issues 编号，新问题留空。省略旧问题则保留原状态；review.otherIssues 由调度器更新。',
    accept:'独立验收当前候选。criteria.evidence 给可定位证据。findings 只列必修项，无则 []。scopeDispositions 引用 record.scopeDisputes 的 id，核实后标 in-scope 或 out-of-scope 并给证据；证据不足可省略。'
  }[role]
  const edit=['develop','repair'].includes(role)
    ? '原生写入工作副本后返回空 edits，调度器提取 Git 差异。使用 edits 回退时，path 为仓库相对路径，before 为唯一原文片段（新文件为空），after 为完整替换文本。':''
  const decision=['review','accept'].includes(role)
    ? 'criteria 的 id 对应验收标准从 1 起，各列一次。满足且无阻塞才 pass；testIssue 只写独立用例本身的问题，无则留空。仅测试有误用 invalid-test，包含实现缺陷用 repair。reads 默认指向候选，用 @base/ 读取原版；提供了上轮候选时可用 @previous/。':''
  return ['当前角色：'+role+'。当前目录是本轮工作副本，按既有 JSON schema 提交。',
    delivery,edit,decision,
    '需补充源码时用 reads 返回文件路径与起始行，其他字段作占位；提交本轮成果时 reads 填 []。',
    body].filter(Boolean).join('\n')
}
