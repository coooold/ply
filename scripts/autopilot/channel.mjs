import {appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync} from 'node:fs'
import {basename, join} from 'node:path'

export function projectChannel(root,id){
  const current='.ply/auto/'+id
  const previous='.ply2/auto/'+id
  return root&&!existsSync(join(root,current))&&existsSync(join(root,previous))?previous:current
}

const designs=['product','technical','plan']
function prepare(folder){
  mkdirSync(folder,{recursive:true})
  // The live conversation must not change its own source snapshot.
  if(!existsSync(join(folder,'.gitignore'))) writeFileSync(join(folder,'.gitignore'),'*\n')
}

export function traceTool(job,type,content){
  if(!job.root||!job.state?.id)return
  const folder=join(job.root,projectChannel(job.root,job.state.id))
  prepare(folder)
  appendFileSync(join(folder,'chat.jsonl'),JSON.stringify({
    time:new Date().toISOString(),role:'harness',id:job.state.stage??job.state.id,type,content
  })+'\n')
}

// Only publish validated stages. A partial answer or rejected plan stays in
// its individual Chat turn. Older checkpoints can populate missing files.
export function publishDesign(job,name,answer){
  if(!job.root || !designs.includes(name)) return answer
  const folder=join(job.root,projectChannel(job.root,job.state.id))
  prepare(folder)
  const file=join(folder,name+'.json')
  writeFileSync(file+'.tmp',JSON.stringify(answer.result,null,2)+'\n')
  renameSync(file+'.tmp',file)
  return {...answer,result:JSON.parse(readFileSync(file,'utf8'))}
}

// Parallel authors and retries each have their own input and reply.
export function channel(job,cwd,dir,role,body){
  const {root,state}=job
  if(!root || !state.id) return {body,reply:(value,finalize)=>finalize?finalize(value):value}
  const id=basename(dir)
  const project=projectChannel(root,state.id)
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
  for(const name of ['review.md','review.html','verification.md']){
    const file=join(folder,name)
    if(!existsSync(file))continue
    writeFileSync(join(local,name),readFileSync(file))
    upstream.push(project+'/'+name)
  }
  const relative=project+'/'+id
  const reviewOutput=role==='review'?relative+'/review.html':undefined
  const chat=join(folder,'chat.jsonl')
  const record=(type,content)=>appendFileSync(chat,JSON.stringify({time:new Date().toISOString(),id,role,type,content})+'\n')
  const input=join(root,relative,'input.md')
  mkdirSync(join(root,relative),{recursive:true})
  const handoff=reviewOutput?[
    '本轮请直接在当前工作副本中写入完整离线 HTML：'+reviewOutput+'\n'+
    '最终报告会发布到 '+project+'/review.html，与 technical.json、product.json 同目录；相对链接按最终目录编写。'+
    '暂需补充源码时先返回 reads，完成本轮审查后再写 HTML。完成后仍提交调度 JSON，HTML 不进入 JSON。',
  ]:[]
  writeFileSync(input,['需求原文',state.request,...upstream,...handoff,body].join('\n'))
  mkdirSync(join(cwd,relative),{recursive:true})
  const copy=join(cwd,relative,'input.md')
  writeFileSync(copy,readFileSync(input))
  record('start',relative+'/input.md')
  return {
    body:'本轮交接资料：'+relative+'/input.md；最终 JSON 回执写入同目录 reply.json。\n'+readFileSync(copy,'utf8'),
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
    reply(value,finalize){
      let html
      if(reviewOutput&&!value.reads?.length){
        const draft=join(cwd,reviewOutput)
        try{
          html=readFileSync(draft)
          if(!/<html\b[^>]*>[\s\S]+<\/html>\s*$/i.test(html.toString('utf8')))throw Error('审查 Agent 写入的 HTML 报告不完整')
          writeFileSync(join(root,reviewOutput),html)
        }catch(error){
          const reason=error.code==='ENOENT'&&error.path===draft?'本轮未找到审查 Agent 写入的 HTML 文件':error.message
          record('report.missing',{path:reviewOutput,reason})
          throw Error('未更新 '+reviewOutput+' · '+reason)
        }
        // The scheduler tracks references to this round, not duplicate evidence from the model.
        const link=item=>({...item,evidence:reviewOutput})
        value={...value,criteria:value.criteria.map(link),issues:value.issues?.map(link)}
      }
      const file=join(root,relative,'reply.json')
      writeFileSync(file,JSON.stringify(finalize?finalize(value):value,null,2)+'\n')
      const result=JSON.parse(readFileSync(file,'utf8'))
      record('reply',{file:relative+'/reply.json',summary:result.summary,verdict:result.verdict})
      console.log('Chat · '+role+' · '+(result.verdict??'回复')+' · '+relative+'/reply.json')
      if(html){
        const target=join(folder,'review.html')
        writeFileSync(target+'.tmp',html)
        renameSync(target+'.tmp',target)
        const path=project+'/review.html'
        record('report',{path})
        console.log('Chat · '+role+' · 已保存 '+path)
      }
      return result
    }
  }
}
