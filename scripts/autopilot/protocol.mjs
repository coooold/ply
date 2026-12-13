import {execFileSync} from 'node:child_process'
import {readFileSync,writeFileSync,mkdirSync,existsSync,unlinkSync} from 'node:fs'
import {join,dirname} from 'node:path'

const string={type:'string'}
const array=items=>({type:'array',items})
const object=properties=>({type:'object',additionalProperties:false,properties,required:Object.keys(properties)})
const fields=values=>({type:'string',enum:values})
const response=properties=>object({...properties,reads:array(object({path:string,line:{type:'integer'}}))})
const decision=response({verdict:fields(['pass','repair','invalid-test']),summary:string,testIssue:string,
  criteria:array(object({id:{type:'integer'},met:{type:'boolean'},evidence:string})),findings:array(string)})
export const schemas={
  product:response({summary:string,criteria:array(string),files:array(string)}),
  technical:response({summary:string,files:array(string)}),
  plan:response({summary:string,baseline:fields(['regression','preserve']),tasks:array(object({
    goal:string,files:array(string),wave:{type:'integer'},criteria:array({type:'integer'}),verification:string
  })),testFiles:array(string)}),
  test:response({summary:string,path:string,code:string}),
  develop:response({summary:string,edits:array(object({path:string,before:string,after:string}))}),
  review:decision,accept:decision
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

export function readSnapshot(cwd,reads,baseline){
  const current=new Set(files(cwd))
  const original=baseline&&new Set(files(baseline))
  let text=''
  for(const {path:requested,line} of reads){
    const prior=baseline&&requested.startsWith('@base/')
    const path=prior?requested.slice(6):requested
    const known=prior?original:current
    if(!known.has(path)){
      text+='\n路径不存在 '+requested
      continue
    }
    const from=Math.max(0,line-1)
    const lines=readFileSync(join(prior?baseline:cwd,path),'utf8').split(/\r?\n/)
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
  return plan
}

export function prompt(role,request,body){
  const goal={
    product:'撰写简洁的产品方案。summary 说明现状、入口、用户操作、预期反馈和需要保留的行为。criteria 逐条列出原需求可观察、可测试的验收标准，避免扩展范围。files 按优先级列出技术设计需要阅读的现有源码、样式和测试路径。',
    technical:'根据产品方案与基线源码撰写技术方案。summary 说明现有实现、改动位置、状态归属、关键边界及验证方法。files 按重要顺序列出实现和回归所需的准确路径，包括依赖的组件、样式及现有测试。',
    plan:'依据产品方案、技术方案和原始需求拆解开发任务。新增行为或修复缺陷时 baseline 为 regression，独立测试应能在旧代码上复现问题。只有要求保持既有行为的重构才选 preserve。tasks 用 wave 从 1 开始表示依赖批次，无文件冲突的独立工作可并行，简单事项一项即可。每项 files 按重要顺序列出实现和理解任务所需的精确路径。testFiles 列出独立测试作者需要参考的源码和测试。已有回归若依赖旧交互，安排相应迁移，保留原业务断言。独立测试、审查、打包与汇报由调度器另行执行，不列入开发任务。',
    test:'你是独立测试作者。仅依据原需求、基线和验收标准设计回归。返回一个全新 tests/<英文语义名>.test.mjs 的完整 code，使用 node:test 和 node:assert/strict。验证真实行为及边界，避免静态源码匹配、假实现或调用全套递归验证。先在原版运行，再在候选上运行。无需安装第三方新库。',
    develop:'你负责本次分配的开发任务。实现用户要的完整行为，兼容现有入口。独立测试由另一位成员负责。',
    repair:'根据失败日志、独立审查和原始需求修复根因，处理每条反馈，保持独立验收用例的原义。若问题是流程脚本也应修复。不得通过跳过或放宽检查来获得通过。',
    review:'你独立审查完整候选差异。对照原始需求和代码上下文检查正确性、边界、回归、并发、测试是否弱化和遗漏。依据代码和实测记录决定，逐条列出具体证据与定位。不要接受开发者自述为证据。',
    accept:'你是独立验收者。依据最初需求逐项核对可观察行为、独立测试、实测结果及代码。不依赖开发者或审查者的结论。重点寻找通过测试但没有满足需求的情况。'
  }[role]
  const protocol=role==='develop'||role==='repair'
    ? '给调度器返回 edits 逐项落盘，reads 留空数组。path 用 / 分隔的仓库相对路径。before 为当前文件中逐字唯一的连续片段，保留缩进，after 是完整替换文本。新文件用空 before。多处修改按顺序应用。避免整文件重写或省略号。若缺少关键文件内容，返回 reads 指明文件和起始行，调度器将补充源码后继续。'
    : role==='review'||role==='accept'
      ? 'criteria 中每项 id 对应验收标准从 1 起的序号，各列一次，evidence 必须包含可定位证据。满足且无阻塞问题才 pass，findings 仅列实现中的必修问题，无误时填 []。testIssue 只填写独立用例本身的具体错误，无误时填空字符串。仅独立用例有误时返回 invalid-test。实现也有缺陷时返回 repair，调度器会将 testIssue 分派给独立测试作者，将实现问题交给开发者。'
      : ''
  const handoff=role==='plan'?'每项任务用 criteria 列出对应产品验收标准的序号（从 1 起），合计覆盖全部标准。verification 写出该任务可实际操作的验证步骤和预期结果。':''
  const verification=['test','review','accept'].includes(role)
    ? '独立用例由调度器在原版和候选上执行。根据运行记录列明已验证项和证据缺口，原生验证由对应环境执行。':''
  return ['你是 Ply2 自身自动交付团队的一个子任务。调度器已分配多个子任务，负责写入、执行和本地交付。当前目录为本任务的独立副本。下面是实际源码快照，可直接依据这些材料输出约定 JSON。中文描述。',
    goal,handoff,protocol,verification,'如缺少关键源码或 CLI 不可用，可以返回 reads 请求快照中的文件和起始行，例如 [{"path":"src/main.tsx","line":1}]。调度器将补充源码并在同一阶段继续，此时其他字段仅作占位。提交阶段成果时 reads 填 []。',
    role==='review'||role==='accept'?'reads 默认读取候选，路径前加 @base/ 可读取原版或已删除文件。检查人工合入说明、额外范围及独立用例差异，确认断言未弱化。补充观察仅用于定位，核对实测与版本。':'',
    '原始需求',request,body].join('\n')
}
