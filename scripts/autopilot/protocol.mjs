import {execFileSync} from 'node:child_process'
import {readFileSync,writeFileSync,mkdirSync,existsSync,unlinkSync} from 'node:fs'
import {join,dirname} from 'node:path'

const string={type:'string'}
const array=items=>({type:'array',items})
const object=properties=>({type:'object',additionalProperties:false,properties,required:Object.keys(properties)})
const fields=values=>({type:'string',enum:values})
const decision=object({verdict:fields(['pass','repair','invalid-test']),summary:string,
  criteria:array(object({id:{type:'integer'},met:{type:'boolean'},evidence:string})),findings:array(string)})
export const schemas={
  plan:object({summary:string,baseline:fields(['regression','preserve']),criteria:array(string),tasks:array(object({goal:string,files:array(string),wave:{type:'integer'}})),testFiles:array(string)}),
  test:object({summary:string,path:string,code:string}),
  develop:object({summary:string,reads:array(object({path:string,line:{type:'integer'}})),edits:array(object({path:string,before:string,after:string}))}),
  review:decision,accept:decision
}
schemas.repair=schemas.develop

export function files(cwd) {
  return execFileSync('git',['ls-files','-z'],{cwd,encoding:'utf8'}).split('\0').filter(Boolean)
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
  return answer.verdict==='pass' && answer.findings.length===0 &&
    answer.criteria.length===plan.criteria.length && plan.criteria.every((_,i)=>
      answer.criteria.some(c=>c.id===i+1 && c.met===true && c.evidence.trim()))
}

export function validatePlan(plan){
  if(!plan.tasks.length || !plan.criteria.length || plan.criteria.some(c=>!c.trim()) ||
      plan.tasks.some(t=>!t.goal.trim()||!Number.isInteger(t.wave)||t.wave<1||!t.files.length))
    throw Error('计划需要明确目标、工作批次、路径和验收条件')
  return plan
}

export function prompt(role,request,body){
  const goal={
    plan:'根据仓库和原始需求制订小而完整的实现计划。新增行为或修复缺陷时 baseline 为 regression，独立测试应能在旧代码上复现问题。只有要求保持既有行为的重构才选 preserve。criteria 是可观察、可测试的验收标准，数组从 1 开始计号。tasks 用 wave 从 1 开始表示依赖批次，无文件冲突的独立工作可并行，简单事项一项即可。每项 files 按重要顺序列出实现和理解任务所需的精确路径。testFiles 列出独立测试作者需要参考的源码和测试。测试、审查、打包与汇报由调度器另行执行，不列入开发任务。',
    test:'你是独立测试作者。仅依据原需求、基线和验收标准设计回归。返回一个全新 tests/<英文语义名>.test.mjs 的完整 code，使用 node:test 和 node:assert/strict。真实浏览器场景可改用 tests/<英文语义名>.mjs，沿用 launchBrowser、openDesktop，使用顶层 await 和 finally 清理。验证真实行为及边界，避免静态源码匹配、假实现或调用全套递归验证。先在原版运行，再在候选上运行。无需安装第三方新库。',
    develop:'你负责本次分配的开发任务。实现用户要的完整行为，兼容现有入口。独立测试由另一位成员负责。',
    repair:'根据失败日志、独立审查和原始需求修复根因，处理每条反馈，保持独立验收用例的原义。若问题是流程脚本也应修复。不得通过跳过或放宽检查来获得通过。',
    review:'你独立审查完整候选差异。对照原始需求和代码上下文检查正确性、边界、回归、并发、测试是否弱化和遗漏。依据代码和实测记录决定，逐条列出具体证据与定位。不要接受开发者自述为证据。',
    accept:'你是独立验收者。依据最初需求逐项核对可观察行为、独立测试、实测结果及代码。不依赖开发者或审查者的结论。重点寻找通过测试但没有满足需求的情况。'
  }[role]
  const protocol=role==='develop'||role==='repair'
    ? '给调度器返回 edits 逐项落盘，reads 留空数组。path 用 / 分隔的仓库相对路径。before 为当前文件中逐字唯一的连续片段，保留缩进，after 是完整替换文本。新文件用空 before。多处修改按顺序应用。避免整文件重写或省略号。若缺少关键文件内容，返回 reads 指明文件和起始行，调度器将补充源码后继续。'
    : role==='review'||role==='accept'
      ? 'criteria 中每项 id 对应验收标准从 1 起的序号，各列一次，evidence 必须包含可定位证据。满足且无阻塞问题才 pass，findings 仅列必修问题，此时应为 []。有缺陷返回 repair。仅当独立新增用例本身不符合原需求或运行机制，才返回 invalid-test 并说明具体错误。'
      : ''
  return ['你是 Ply2 自身自动交付团队的一个子任务。调度器已分配多个子任务，负责写入、执行和本地交付。当前目录为本任务的独立副本。下面是实际源码快照，可直接依据这些材料输出约定 JSON。CLI 工具可能不可用，调用失败时可以直接使用所附源码。中文描述。',goal,protocol,'原始需求',request,body].join('\n')
}
