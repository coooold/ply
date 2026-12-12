import {join} from 'node:path'
import {existsSync,writeFileSync,readFileSync,unlinkSync} from 'node:fs'
import {execFileSync} from 'node:child_process'
import {ask} from './agent.mjs'
import {snapshot,fork,commit,diff,integrate} from './git.mjs'
import {schemas,prompt,files,context,applyEdits,validatePlan} from './protocol.mjs'
import {sourceSnapshot} from '../validation/source.mjs'

const show=data=>JSON.stringify(data,null,2)
export function clean(candidate) {
  const now=sourceSnapshot(candidate.cwd)
  if(now.commit!==candidate.commit || now.changes.length || now.sha256!==candidate.sha256)
    throw Error('候选已在调度器外改变，无法复用已有结论 '+candidate.cwd)
  return now
}
export function baseCopy(job) {
  const before=sourceSnapshot(job.root)
  const cwd=job.temp('base')
  const commit=snapshot(job.root,cwd)
  const {sha256}=sourceSnapshot(cwd)
  if(before.sha256!==sha256 || before.sha256!==sourceSnapshot(job.root).sha256)
    throw Error('创建快照时源码发生变化，恢复任务即可重新采集')
  return {cwd,commit,sha256,original:before}
}
export async function parallel(operations){
  const results=await Promise.allSettled(operations)
  const failed=results.find(r=>r.status==='rejected')
  if(failed) throw failed.reason
  return results.map(r=>r.value)
}
export function team(job,invoke=ask){
  const {state,stage,temp,signal}=job
  const request=state.request
  async function call(source,role,body){
    const model=role==='plan'?'gpt-6.3-astra':'gpt-6.2-sol'
    const cwd=temp(role)
    fork(source,cwd)
    let error
    for(let n=0;n<2;n++){
      const dir=temp('log-'+role)
      job.event(role,dir)
      try {
        const result=await invoke({cwd,dir,model,signal,role,prompt:prompt(role,request,body),schema:schemas[role]})
        return {result,dir,model}
      }catch(e){
        signal?.throwIfAborted()
        error=e
        job.event(role,e.message)
      }
    }
    throw error
  }
  async function plan(base){
    return stage('plan',async()=>{
      const answer=await call(base.cwd,'plan','仓库路径\n'+files(base.cwd).join('\n')+
        context(base.cwd,['ARCHITECTURE.md','AGENTS.md','package.json']))
      validatePlan(answer.result)
      return answer
    })
  }
  const sources=plan=>[...plan.tasks.flatMap(t=>t.files),...plan.testFiles]
  async function test(base,plan,feedback=''){
    const names=[...plan.testFiles,...sources(plan),'tests/AGENTS.md','package.json']
    let problem=feedback
    for(let i=0;i<3;i++){
      const answer=await call(base.cwd,'test',show({criteria:plan.criteria,feedback:problem,existing:files(base.cwd).filter(n=>n.startsWith('tests/'))})+context(base.cwd,names))
      const {path,code}=answer.result
      if(/^tests\/[a-z0-9][a-z0-9_-]*(?:\.test)?\.mjs$/.test(path) && !existsSync(join(base.cwd,path)) && code.trim()) return answer
      problem='独立用例须返回新的 tests/<英文语义名>.test.mjs 或 tests/<英文语义名>.mjs 和完整代码。请重新生成。'
    }
    throw Error(problem)
  }
  async function implementation(cwd,plan,task,feedback){
    const role=feedback?'repair':'develop'
    let issue='',extra=''
    for(let n=0;n<5;n++){
      const body=show({plan,assignment:task.goal,feedback,issue,paths:files(cwd)})+extra+
        context(cwd,[...task.files,...sources(plan),'package.json'])
      const answer=await call(cwd,role,body)
      if(answer.result.reads?.length){
        const known=new Set(files(cwd))
        extra=answer.result.reads.map(({path,line})=>{
          if(!known.has(path)) return '\n路径不存在 '+path
          const from=Math.max(0,line-1)
          return '\n--- '+path+' 从第 '+(from+1)+' 行起 ---\n'+readFileSync(join(cwd,path),'utf8')
            .split('\n').slice(from,from+500).join('\n').slice(0,30000)
        }).join('').slice(0,85000)
        issue='已附加请求的源码，请继续给出 edits。'
        continue
      }
      const draft=temp('edit')
      const start=fork(cwd,draft)
      try{
        applyEdits(draft,answer.result.edits)
        commit(draft,task.goal)
        return {patch:diff(draft,start),dir:answer.dir,summary:answer.result.summary}
      }catch(error){
        issue=error.message
        job.event(role,issue)
      }
    }
    throw Error(issue)
  }
  async function develop(previous,plan,feedback){
    clean(previous)
    const cwd=temp('code')
    fork(previous.cwd,cwd)
    const tasks=feedback?[{wave:1,goal:'修复上轮未通过的全部项目',files:feedback.files}]:plan.tasks
    const changes=[]
    for(const wave of [...new Set(tasks.map(t=>t.wave))].sort((a,b)=>a-b)){
      const group=tasks.filter(t=>t.wave===wave)
      for(let i=0;i<group.length;i+=3){
        const batch=group.slice(i,i+3)
        const patches=await parallel(batch.map(task=>implementation(cwd,plan,task,feedback)))
        for(const [index,item] of patches.entries()){
          let applied=item
          try { integrate(cwd,item.patch) }
          catch(error){
            job.event('conflict',error.message)
            applied=await implementation(cwd,plan,batch[index],feedback)
            integrate(cwd,applied.patch)
          }
          commit(cwd,batch[index].goal)
          changes.push({dir:applied.dir,summary:applied.summary})
        }
      }
    }
    return {cwd,...sourceSnapshot(cwd),changesByAgent:changes}
  }
  function candidate(code,proof,oldTest){
    clean(code)
    const cwd=temp('v')
    fork(code.cwd,cwd)
    if(oldTest && oldTest!==proof.path && existsSync(join(cwd,oldTest))) unlinkSync(join(cwd,oldTest))
    writeFileSync(join(cwd,proof.path),proof.code)
    commit(cwd,'Integrate independent regression '+proof.path)
    return {cwd,...sourceSnapshot(cwd),test:proof.path}
  }
  async function evaluate(role,base,candidate,plan,record){
    clean(candidate)
    const patch=diff(candidate.cwd,base.commit)
    const overview=execFileSync('git',['diff','--stat',base.commit,'HEAD'],{cwd:candidate.cwd,encoding:'utf8'})
    const body=show({plan,commit:candidate.commit,record})+'\n变动清单\n'+overview+'\n候选差异\n'+
      patch.slice(0,90000)+'\n独立用例\n'+readFileSync(join(candidate.cwd,candidate.test),'utf8')+
      context(candidate.cwd,sources(plan),65000)
    const answer=await call(candidate.cwd,role,body)
    return {...answer,commit:candidate.commit,sha256:candidate.sha256}
  }
  return {plan,test,develop,candidate,evaluate}
}
