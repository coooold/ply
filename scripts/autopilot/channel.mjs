import {appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync} from 'node:fs'
import {basename, join} from 'node:path'

const designs=['product','technical','plan']
function prepare(folder){
  mkdirSync(folder,{recursive:true})
  // The live conversation must not change its own source snapshot.
  if(!existsSync(join(folder,'.gitignore'))) writeFileSync(join(folder,'.gitignore'),'*\n')
}

export function traceTool(job,type,content){
  if(!job.root||!job.state?.id)return
  const folder=join(job.root,'.ply2','auto',job.state.id)
  prepare(folder)
  appendFileSync(join(folder,'chat.jsonl'),JSON.stringify({
    time:new Date().toISOString(),role:'harness',id:job.state.stage??job.state.id,type,content
  })+'\n')
}

// Only publish validated stages. A partial answer or rejected plan stays in
// its individual Chat turn. Older checkpoints can populate missing files.
export function publishDesign(job,name,answer){
  if(!job.root || !designs.includes(name)) return answer
  const folder=join(job.root,'.ply2','auto',job.state.id)
  prepare(folder)
  const file=join(folder,name+'.json')
  writeFileSync(file+'.tmp',JSON.stringify(answer.result,null,2)+'\n')
  renameSync(file+'.tmp',file)
  return {...answer,result:JSON.parse(readFileSync(file,'utf8'))}
}

// Parallel authors and retries each have their own input and reply.
export function channel(job,cwd,dir,role,body){
  const {root,state}=job
  if(!root || !state.id) return {body,reply:value=>value}
  const id=basename(dir)
  const project='.ply2/auto/'+state.id
  const folder=join(root,project)
  prepare(folder)
  const local=join(cwd,project)
  prepare(local)
  const upstream=[]
  for(const name of designs){
    if(name===role) break
    if(state.done && !state.done[name])continue
    const file=name+'.json'
    const approved=state.done?.[name]?.result
    if(approved){
      const current=existsSync(join(folder,file))&&readFileSync(join(folder,file),'utf8')
      if(current!==JSON.stringify(approved,null,2)+'\n')publishDesign(job,name,state.done[name])
    }
    if(!existsSync(join(folder,file)))continue
    writeFileSync(join(local,file),readFileSync(join(folder,file)))
    upstream.push(project+'/'+file)
  }
  for(const name of ['review.md','verification.md']){
    const file=join(folder,name)
    if(!existsSync(file))continue
    writeFileSync(join(local,name),readFileSync(file))
    upstream.push(project+'/'+name)
  }
  const relative=project+'/'+id
  const chat=join(folder,'chat.jsonl')
  const record=(type,content)=>appendFileSync(chat,JSON.stringify({time:new Date().toISOString(),id,role,type,content})+'\n')
  const input=join(root,relative,'input.md')
  mkdirSync(join(root,relative),{recursive:true})
  const checks=['develop','repair'].includes(role)
    ? ['在本轮工作副本中用 npm run verify -- quick 做类型与关联单测，说明真实执行结果。集成后由 harness 在候选上运行构建、独立用例和交付验证。']:[]
  writeFileSync(input,['需求原文',state.request,...upstream,...checks,body].join('\n'))
  mkdirSync(join(cwd,relative),{recursive:true})
  const copy=join(cwd,relative,'input.md')
  writeFileSync(copy,readFileSync(input))
  record('start',relative+'/input.md')
  return {
    body:'项目交接通道为 '+relative+'/input.md。以下内容由 harness 从该文件读入，包含本轮所需的上游材料。通过当前 Chat 提交约定的 JSON，harness 会写入同目录 reply.json 并交给下一位 Agent。请在当前工作目录实际执行与任务有关的命令，区分实测和推断。\n'+readFileSync(copy,'utf8'),
    onAction({type,item}){
      if(item.type==='agent_message' && item.phase==='final_answer') return
      const action=item.command??item.text??item.tool??item.changes??item.query??item.type
      record(type,{id:item.id,kind:item.type,action,status:item.status,exit:item.exit_code,
        output:item.aggregated_output?.slice(-1800)})
      const detail=(typeof action==='string'?action:JSON.stringify(action))
        .replace(/^".*?\\(?:pwsh|powershell)\.exe" -Command /i,'').replace(/\s+/g,' ')
      const status=item.exit_code!=null?'退出码 '+item.exit_code:item.status??type
      console.log('Chat · '+role+' · '+status+' · '+detail.slice(0,280))
    },
    error(message){record('error',message)},
    reply(value){
      const file=join(root,relative,'reply.json')
      writeFileSync(file,JSON.stringify(value,null,2)+'\n')
      const result=JSON.parse(readFileSync(file,'utf8'))
      record('reply',{file:relative+'/reply.json',summary:result.summary,verdict:result.verdict})
      console.log('Chat · '+role+' · '+(result.verdict??'回复')+' · '+relative+'/reply.json')
      return result
    }
  }
}
