import {createHash} from 'node:crypto'
import {readFileSync} from 'node:fs'

// Load the dispatcher's bundled skills, even for a checkout predating pstack.
const assets=new URL('../../skills/pstack/',import.meta.url)
const stages=JSON.parse(readFileSync(new URL('./pstack-stages.json',import.meta.url),'utf8'))
const {commit,version}=JSON.parse(readFileSync(new URL('upstream.json',assets),'utf8'))
const bodies=new Map([...new Set(Object.values(stages).flat())].map(name=>
  [name,readFileSync(new URL(name+'/SKILL.md',assets),'utf8')]))

export function withPstack(role,request){
  const stage=role==='repair'?'develop':role
  if(!Object.hasOwn(stages,stage))throw Error('未配置自动交付阶段 '+role)
  const skills=stages[stage]
  const arena=['initial','technical','review'].includes(stage)
    ? '涉及 arena 时，按当前项目和用户目标确定同一组评判标准，独立比较可行方案或反例。区分已执行的复现、调度器提供的实测和未验证的推断。':''
  const prompt=[
    'Ply2 内置 pstack · '+stage,
    '本阶段已显式选用以下技能，文件头为上游元数据。按适用条件使用全文，以本次请求的范围、工具协议和输出格式为准。',
    ...skills.map(name=>bodies.get(name)),arena,'本次请求',request
  ].filter(Boolean).join('\n\n')
  const sha256=createHash('sha256').update(prompt).digest('hex')
  return {prompt,pstack:{role,stage,skills,commit,version,sha256}}
}
