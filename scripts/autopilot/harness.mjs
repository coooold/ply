import {createHash} from 'node:crypto'
import {existsSync,mkdirSync,readFileSync,readdirSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'

// Use the dispatcher's bundled guidance, even for a checkout predating it.
const document=new URL('../../HARNESS.md',import.meta.url)
const pstack=new URL('../../skills/pstack/',import.meta.url)
const upstream=JSON.parse(readFileSync(new URL('upstream.json',pstack),'utf8'))
const sha256=text=>createHash('sha256').update(text).digest('hex')

function skillCatalog(){
  function packages(root){
    if(!existsSync(root))return []
    return readdirSync(root,{withFileTypes:true}).filter(item=>item.isDirectory()).flatMap(item=>{
      const dir=join(root,item.name)
      const path=join(dir,'SKILL.md')
      return existsSync(path)?[{id:item.name,path,root:dir}]:packages(dir)
    })
  }
  return ['../../skills/','../../.agents/skills/']
    .flatMap(dir=>packages(fileURLToPath(new URL(dir,import.meta.url))))
    .sort((a,b)=>a.id.localeCompare(b.id))
}

export function recordHarness(dir,role,request){
  const stage=role==='repair'?'develop':role
  const path=fileURLToPath(document)
  const guidance=readFileSync(document,'utf8')
  // Published designs and the author of review.html write for the user.
  const published=['product','technical','plan','review'].includes(role)
  const instructions=published?guidance:guidance.split(/(?=^## )/m).filter(section=>!section.startsWith('## 文风要求')).join('')
  const skills=skillCatalog()
  const prompt=[
    'Ply 统一工作指南 · '+path,
    instructions.trimEnd(),
    '内置技能目录（本轮均可按需读取；目录路径来自当前调度器，不是候选快照）：',
    ...skills.map(skill=>'- '+skill.id+'：'+skill.path),
    '本轮任务与交付协议',request,
  ].join('\n\n')
  const harness={role,stage,path,documentSha256:sha256(guidance),skills,pstack:upstream,sha256:sha256(prompt)}
  mkdirSync(dir,{recursive:true})
  writeFileSync(join(dir,'harness.json'),JSON.stringify(harness,null,2)+'\n')
  return {prompt,harness}
}
