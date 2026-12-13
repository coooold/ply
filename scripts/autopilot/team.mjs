import {join} from 'node:path'
import {availableParallelism} from 'node:os'
import {existsSync,writeFileSync,readFileSync,unlinkSync} from 'node:fs'
import {execFileSync,spawnSync} from 'node:child_process'
import {ask} from './agent.mjs'
import {channel} from './channel.mjs'
import {withPstack} from './pstack.mjs'
import {withDependencies} from './runtime.mjs'
import {completeAcceptance,completeReview} from './review.mjs'
import {snapshot,fork,commit,diff,integrate} from './git.mjs'
import {schemas,prompt,files,referencedFiles,context,readSnapshot,applyEdits,validatePlan} from './protocol.mjs'
import {sourceSnapshot} from '../validation/source.mjs'

const show=data=>JSON.stringify(data,null,2)
export function clean(candidate) {
  const now=sourceSnapshot(candidate.cwd)
  if(now.commit!==candidate.commit || now.changes.length || now.sha256!==candidate.sha256)
    throw Error('候选已在调度器外改变，无法复用已有结论 '+candidate.cwd)
  return now
}
export function baseCopy(job,base) {
  const before=sourceSnapshot(job.root)
  const cwd=job.temp('base')
  const commit=snapshot(job.root,cwd,base)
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

const pathKey=path=>path.normalize('NFC').toLowerCase().replace(/\/+$/u,'')
const overlaps=(left,right)=>left.some(a=>right.some(b=>a===b||a.startsWith(b+'/')||b.startsWith(a+'/')))

export async function developWave(tasks,limit,work,merge){
  const waiting=tasks.map(task=>({task,paths:task.files.map(pathKey)}))
  const active=new Set()
  try{
    while(waiting.length||active.size){
      for(let i=0;i<waiting.length&&active.size<limit;){
        const entry=waiting[i]
        const earlier=waiting.slice(0,i)
        if([...active,...earlier].some(other=>overlaps(entry.paths,other.paths))){
          i++
          continue
        }
        waiting.splice(i,1)
        active.add(entry)
        entry.done=Promise.resolve().then(()=>work(entry.task)).then(
          item=>({entry,item}),error=>({entry,error,failed:true}))
      }
      const outcome=await Promise.race([...active].map(entry=>entry.done))
      if(outcome.failed)throw outcome.error
      await merge(outcome.entry.task,outcome.item)
      active.delete(outcome.entry)
    }
  }finally{
    await Promise.all([...active].map(entry=>entry.done))
  }
}

export function team(job,invoke=ask){
  const {state,stage,temp,signal}=job
  const request=state.request
  async function attempt(source,role,body,finalize){
    const model=role==='plan'?'gpt-6.3-astra':'gpt-6.2-sol'
    const cwd=temp(role)
    const start=fork(source,cwd)
    let error
    for(let n=0;n<2;n++){
      const dir=temp('log-'+role)
      job.event(role,dir)
      const chat=channel(job,cwd,dir,role,body)
      const input=withPstack(role,prompt(role,request,chat.body))
      try {
        writeFileSync(join(dir,'pstack.json'),JSON.stringify(input.pstack,null,2)+'\n')
        const run=()=>invoke({cwd,dir,model,signal,role,prompt:input.prompt,schema:schemas[role],onAction:chat.onAction})
        const answer=invoke===ask
          ? await withDependencies(job,cwd,run) : await run()
        if(role==='test'&&!answer.reads?.length&&!answer.code?.trim()&&
            /^tests\/[a-z0-9][a-z0-9_-]*\.test\.mjs$/.test(answer.path)&&
            !existsSync(join(source,answer.path))&&existsSync(join(cwd,answer.path))){
          answer.code=readFileSync(join(cwd,answer.path),'utf8')
        }
        const result=chat.reply(finalize&&!answer.reads?.length?finalize(answer):answer)
        return {result,dir,model,pstack:input.pstack,...(['develop','repair'].includes(role)?{cwd,start}:{})}
      }catch(e){
        chat.error?.(e.message)
        signal?.throwIfAborted()
        error=e
        job.event(role,e.message)
      }
    }
    throw error
  }
  async function call(source,role,body,{baseline,prior,finalize}={}){
    let extra=''
    for(let turn=0;turn<5;turn++){
      const answer=await attempt(source,role,body+(extra?'\n已按请求补充源码，请继续完成当前阶段。'+extra:''),finalize)
      if(!answer.result.reads?.length) return answer
      const requested=readSnapshot(source,answer.result.reads,baseline,prior)
      job.event(role,'补充源码 '+answer.result.reads.map(r=>r.path+':'+r.line).join('、'))
      extra=(extra+requested).slice(-85000)
    }
    throw Error(role+' 多次请求源码后未提交阶段成果')
  }
  async function plan(base){
    if(state.done.plan){
      try{
        validatePlan(state.done.plan.result)
        return state.done.plan
      }catch(error){
        job.event('plan','重新拆解已保存计划 '+error.message)
        state.previousPlan=state.done.plan
        // Keep previous decisions attached to the plan they actually evaluated.
        if(state.rounds?.length){
          for(const round of state.rounds) round.plan??=state.previousPlan.result
          state.planStart=state.rounds.length+1
        }
        delete state.done.plan
      }
    }
    const {cwd}=base
    const matches=referencedFiles(cwd,request)
    const index='仓库路径\n'+files(cwd).join('\n')+'\n需求原文引用位置\n'+matches.join('\n')
    const design=(role,input)=>stage(role,async()=>{
      const answer=await call(cwd,role,input)
      const {summary,criteria}=answer.result
      if(!summary.trim() || (role==='product' && (!criteria.length || criteria.some(c=>!c.trim()))))
        throw Error('设计阶段缺少方案或验收标准 '+role)
      return answer
    })
    const product=(await design('product',index+context(cwd,['ARCHITECTURE.md','AGENTS.md','package.json',...matches,
      'docs/product/editor.md','docs/product/requirements.md','docs/product/workspace.md','docs/settings.md']))).result
    const technical=(await design('technical',show({product})+'\n'+index+context(cwd,[...product.files,...matches]))).result
    return stage('plan',async()=>{
      const input=show({product,technical})+'\n'+index+
        context(cwd,[...technical.files,...product.files,...matches])
      let issue=state.previousPlan?'\n上次任务拆解缺少有效覆盖。保留产品范围、任务目标和批次，补齐映射与验证方法。\n'+show(state.previousPlan.result.tasks):''
      for(let n=0;n<3;n++){
        const answer=await call(cwd,'plan',input+issue)
        Object.assign(answer.result,{product:product.summary,technical:technical.summary,criteria:product.criteria})
        try{
          validatePlan(answer.result)
          return answer
        }catch(error){
          job.event('plan',error.message)
          if(n===2) throw error
          issue='\n上次计划需要修正，保留有效任务并重新输出完整计划。\n'+error.message+'\n'+show(answer.result.tasks)
        }
      }
    })
  }
  const sources=plan=>[...plan.tasks.flatMap(t=>t.files),...plan.testFiles]
  const uiContext=plan=>sources(plan).some(path=>/^src\/(ui\/|main\.tsx)/.test(path))
    ? ['src-tauri/tauri.conf.json','src/main.tsx'] : []
  async function test(base,plan,feedback=''){
    const names=['tests/AGENTS.md',...uiContext(plan),...plan.testFiles,...sources(plan),'package.json']
    const revision=feedback?'复核上一版独立用例，只修正有证据的测试问题，保留原有行为断言。\n':''
    let problem=''
    for(let i=0;i<3;i++){
      const answer=await call(base.cwd,'test',revision+show({criteria:plan.criteria,feedback,problem,existing:files(base.cwd).filter(n=>n.startsWith('tests/'))})+context(base.cwd,names))
      const {path,code}=answer.result
      if(/^tests\/[a-z0-9][a-z0-9_-]*\.test\.mjs$/.test(path) && !existsSync(join(base.cwd,path)) && code.trim()) return answer
      problem='独立用例须返回新的 tests/<英文语义名>.test.mjs 和完整代码。请重新生成。'
    }
    throw Error(problem)
  }
  async function implementation(cwd,plan,task,feedback){
    const role=feedback?'repair':'develop'
    let issue=''
    for(let n=0;n<5;n++){
      const body=show({plan,assignment:task.goal,feedback,issue,paths:files(cwd)})+
        context(cwd,[...task.files,...sources(plan),'package.json'])
      const answer=await call(cwd,role,body)
      try{
        // Collect native file edits from the exact checkout that was tested.
        // JSON replacements remain available to older clients and checkpoints.
        const native=answer.result.edits.length===0
        const draft=native?answer.cwd:temp('edit')
        const start=native?answer.start:fork(cwd,draft)
        if(!native)applyEdits(draft,answer.result.edits)
        commit(draft,task.goal)
        const patch=diff(draft,start)
        if(!patch.trim())throw Error('当前开发副本没有源码变化，请在本轮副本落盘或提供 edits。')
        return {patch,dir:answer.dir,summary:answer.result.summary}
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
    const limit=Math.min(10,availableParallelism())
    for(const wave of [...new Set(tasks.map(t=>t.wave))].sort((a,b)=>a-b)){
      const group=tasks.filter(t=>t.wave===wave)
      await developWave(group,limit,task=>{
        signal?.throwIfAborted()
        if(group.length===1)return implementation(cwd,plan,task,feedback)
        const start=temp('task')
        fork(cwd,start)
        return implementation(start,plan,task,feedback)
      },async(task,item)=>{
        signal?.throwIfAborted()
        let applied=item
        try { integrate(cwd,item.patch) }
        catch(error){
          job.event('conflict',error.message)
          applied=await implementation(cwd,plan,task,feedback)
          integrate(cwd,applied.patch)
        }
        commit(cwd,task.goal)
        changes.push({dir:applied.dir,summary:applied.summary})
      })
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
    let review=role==='review'?record.review:undefined
    const previous=review?.priorRound&&state.done['r'+review.priorRound+'-candidate']
    if(review?.previousCommit&&previous?.commit!==review.previousCommit){
      review={...review,mode:review.mode==='root-cause'?review.mode:'full',previousCommit:undefined}
    }
    let source=candidate.cwd
    if(review?.previousCommit&&spawnSync('git',['cat-file','-e',review.previousCommit+'^{commit}'],{cwd:source}).status!==0){
      clean(previous)
      // A manually resolved snapshot need not descend from the reviewed candidate.
      source=temp('review-source')
      fork(candidate.cwd,source)
      execFileSync('git',['fetch','--quiet','--no-tags','--',previous.cwd,
        previous.commit+':refs/heads/ply2-autopilot-prior'],{cwd:source})
    }
    const from=review?.previousCommit??base.commit
    const patch=diff(source,from)
    const gitDiff=(start,...formats)=>execFileSync('git',['diff',...formats,start,'HEAD','--'],{cwd:source,encoding:'utf8'})
    const overview=gitDiff(base.commit,'--stat')
    const changed=gitDiff(from,'--name-only','-z').split('\0').filter(Boolean)
    const truncated=patch.length>180000
    const details={...record,review}
    const riskFiles=plan.risks?.flatMap(risk=>risk.files)??[]
    const openIssues=review?.previousCommit?JSON.stringify([...(review.issues??[]),...(review.otherIssues??[])]):''
    const relevant=openIssues?files(source).filter(path=>openIssues.includes(path)):sources(plan)
    const body=show({plan,commit:candidate.commit,diffFrom:from,record:details})+'\n全量变动清单\n'+overview+
      (review?.previousCommit?'\n上轮到本轮候选差异\n':'\n基线到本轮候选差异\n')+
      patch.slice(0,180000)+(truncated?'\n[差异有截断，请按需取回原版与候选文件]\n独立用例\n'+
        readFileSync(join(candidate.cwd,candidate.test),'utf8'):'')+
      context(source,[...changed,...riskFiles,...relevant,...uiContext(plan)],Math.max(15000,Math.min(65000,175000-patch.length)))
    const finalize=role==='review'?result=>completeReview(result,review):
      result=>completeAcceptance(result,record.scopeDisputes)
    const answer=await call(source,role,body,{baseline:base.cwd,prior:previous?.cwd,finalize})
    return {...answer,commit:candidate.commit,sha256:candidate.sha256}
  }
  return {plan,test,develop,candidate,evaluate}
}
