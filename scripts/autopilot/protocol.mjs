import {execFileSync} from 'node:child_process'
import {readFileSync,writeFileSync,mkdirSync,existsSync,unlinkSync} from 'node:fs'
import {join,dirname} from 'node:path'

const string={type:'string'}
const array=items=>({type:'array',items})
const object=properties=>({type:'object',additionalProperties:false,properties,required:Object.keys(properties)})
const fields=values=>({type:'string',enum:values})
const response=properties=>object({...properties,reads:array(object({path:string,line:{type:'integer'}}))})
const decision={verdict:fields(['pass','repair','invalid-test']),summary:string,testIssue:string,
  criteria:array(object({id:{type:'integer'},met:{type:'boolean'},evidence:string}))}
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
  review:response({...decision,issues:array(object({
    id:string,status:fields(['open','resolved','out-of-scope']),severity,problem:string,evidence:string
  })),rootCause:string}),
  accept:response({...decision,findings:array(string),scopeDispositions:array(object({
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

export function prompt(role,request,body){
  const goal={
    product:'撰写简洁的产品方案。summary 说明现状、入口、用户操作、预期反馈和需要保留的行为。criteria 逐条列出原需求可观察、可测试的验收标准，避免扩展范围。files 按优先级列出技术设计需要阅读的现有源码、样式和测试路径。',
    technical:'根据产品方案与基线源码撰写技术方案。summary 说明现有实现、改动位置、状态归属、关键边界及验证方法。files 按重要顺序列出实现和回归所需的准确路径，包括依赖的组件、样式及现有测试。',
    plan:'依据产品方案、技术方案和原始需求拆解开发任务。新增行为或修复缺陷时 baseline 为 regression，独立测试应能在旧代码上复现问题。只有要求保持既有行为的重构才选 preserve。tasks 用 wave 从 1 开始表示依赖批次，无文件冲突的独立工作可并行，简单事项一项即可。每项 files 按重要顺序列出实现和理解任务所需的精确路径。testFiles 列出独立测试作者需要参考的源码和测试。已有回归若依赖旧交互，安排相应迁移，保留原业务断言。独立测试、审查、打包与汇报由调度器另行执行，不列入开发任务。',
    test:'你是独立测试作者。仅依据原需求、基线和验收标准设计回归。返回一个全新 tests/<英文语义名>.test.mjs ，使用原生工具在当前副本写好用例后只需返回 path、summary 和空字符串 code，由调度器取回原文。也可在 code 返回用例全文。使用 node:test 和 node:assert/strict。验证真实行为及边界，避免静态源码匹配、假实现或调用全套递归验证。在当前原版快照验证断言即可。你的用例提交后才会集成候选，调度器负责用同一份测试验证两版，无需等待开发结果。',
    develop:'你负责本次分配的开发任务。实现用户要的完整行为，兼容现有入口。独立测试由另一位成员负责。',
    repair:'根据失败日志、独立审查和原始需求修复根因，处理每条反馈，保持独立验收用例的原义。若 reviewTracking.failedRounds 已达到 2，即使问题数减少也要分析反复新增问题的原因，先集中核对反复失败的证据、共同根因和可验证的修复路径，再着手修改。在 summary 记录该分析及复验点。若问题是流程脚本也应修复。不得通过跳过或放宽检查来获得通过。',
    review:'依据本轮审查范围独立审查候选。首轮检查完整候选差异与风险矩阵，一次列全已知阻塞项和复现条件。增量轮次先逐条复验未决问题，按变更文件和首轮风险矩阵核对本轮影响。检查所有原始标准是否仍有证据、是否有重大遗漏、直接回归或测试弱化。对相邻场景先比对原始基线与计划，避免每轮把已存在的外围能力限制升级成新增产品目标。首次发现同一根因时在本轮一并覆盖相关入口。若范围标为 root-cause，先集中分析未收敛问题的共同根因、反复失败的验证和下一步可验证的修改策略，再决定本轮结论。依据代码和实测记录，逐条列出证据与定位。不要接受开发者自述为证据。',
    accept:'你是独立验收者。依据最初需求逐项核对可观察行为、独立测试、实测结果及代码。不依赖开发者或审查者的结论。重点寻找通过测试但没有满足需求的情况。对范围争议逐项独立核实原始需求、基线和候选，若实际违反原始标准或产生回归必须退回。'
  }[role]
  const protocol=role==='develop'||role==='repair'
    ? '优先通过原生命令和文件工具在当前副本完成修改与局部验证。已在当前副本落盘时，edits 和 reads 均填 []，调度器会直接提取该副本相对于起点的 Git 差异。无需重新输出改过的文件。调度器负责实际构建、全量检查和打包。如果只能通过结构化回复交付，使用 edits 逐项落盘，reads 留空数组。path 用 / 分隔的仓库相对路径。before 为当前文件中逐字唯一的连续片段，保留缩进，after 是完整替换文本。新文件用空 before。多处修改按顺序应用。避免整文件重写或省略号。若缺少关键文件内容，返回 reads 指明文件和起始行，调度器将补充源码后继续。'
    : role==='review'||role==='accept'
      ? 'criteria 中每项 id 对应验收标准从 1 起的序号，各列一次，evidence 必须包含可定位证据。满足且无阻塞问题才 pass。新增阻塞项需对应具体未满足的原始验收条件或候选引入的实际回归，提供触发条件、期望和实际结果。对于要求保留已有行为的标准，使用原版代码或实验比较同一路径。保留所有用户明确要求和实测失败的发布门槛。新增的范围外改进建议只记入 summary。核对候选打包、原生烟测以及版本绑定的实测结果。通过验收后才会发布已校验的制品，审查时以同一提交的暂存制品及验证日志为准。testIssue 只填写独立用例本身的具体错误，无误时填空字符串。仅独立用例有误时返回 invalid-test。实现也有缺陷时返回 repair，调度器会将 testIssue 分派给独立测试作者，将实现问题交给开发者。'
      : ''
  const handoff={
    plan:'每项任务用 criteria 列出对应产品验收标准的序号（从 1 起），合计覆盖全部标准。verification 写出该任务可实际操作的验证步骤和预期结果。risks 列出首轮需重点核查的风险，每项关联严重度、验收条件编号、源码路径和验证方法。任务的 wave 表示依赖屏障，独立任务可均使用同一个 wave。files 的前缀和交集会用于避免重叠调度，请准确列出实现与理解任务所需路径。',
    review:'issues 对每条需跟踪的实现问题给出严重度、问题描述和可定位证据。仅复核 review.issues 中的编号。review.otherIssues 中的 delivery、proof、check 等由调度器依据实际结果更新，在 criteria 记录相关观察。新发现的实现问题 id 填空。已有问题只有确认修复且提供验证证据，才能标记 resolved。若复核发现之前的阻塞项不属本次需求，须在 evidence 引用原始标准、原版与候选对照及未覆盖的实际风险，才能标为 out-of-scope 待独立验收者核实。范围存在争议且缺少证据时保持 open。省略旧问题时沿用其状态与证据。对于 root-cause 模式，rootCause 记录共同根因、证据和聚焦后的修复与复验步骤，其他模式留空。',
    accept:'findings 仅列实现中的必修问题，无误时填 []。scopeDispositions 逐条引用 record.scopeDisputes 的 id，核实后填 out-of-scope 或 in-scope，并记录原始标准、基线和候选的独立复验依据。若证据不足可省略该项，争议将留待后续复核。没有争议时填 []。'
  }[role]??''
  const verification=['test','review','accept'].includes(role)
    ? '独立用例由调度器在原版和候选上执行。根据运行记录列明已验证项和证据缺口，原生验证由对应环境执行。':''
  return ['你是 Ply2 自身自动交付团队中已经分配的单个角色。主调度器统一启动并行 Agent、收集代码和独立测试、集成候选并实际验证和打包，项目的并行分工和自动交付要求由主调度器履行。仅完成本角色的工作，按约定提交 JSON。当前目录是本轮副本。上游状态见 harness 传入的 .ply2 文件和下方源码。中文描述。',
    goal,handoff,protocol,verification,'如缺少关键源码或 CLI 不可用，可以返回 reads 请求快照中的文件和起始行，例如 [{"path":"src/main.tsx","line":1}]。调度器将补充源码并在同一阶段继续，此时其他字段仅作占位。提交阶段成果时 reads 填 []。',
    role==='review'||role==='accept'?'reads 默认读取候选，路径前加 @base/ 可读取原版或已删除文件。审查消息含上轮候选时，路径前加 @previous/ 可读取上轮文件。检查人工合入说明、额外范围及独立用例差异，确认断言未弱化。补充观察仅用于定位，核对实测与版本。':'',
    '原始需求',request,body].join('\n')
}
