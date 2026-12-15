import {existsSync,readFileSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {execFileSync} from 'node:child_process'
import {publish} from './publish.mjs'
import {command,openJob} from './job.mjs'
import {executionEnv,withDependencies} from './runtime.mjs'
import {completeAcceptance,pendingScopeDisputes,reviewContext,writeReview} from './review.mjs'
import {createHash} from 'node:crypto'
import {projectChannel,traceTool} from './channel.mjs'
import {baseCopy,team,clean,parallel} from './team.mjs'
import {fork} from './git.mjs'
import {validateRelease} from './release.mjs'
import {accepted} from './protocol.mjs'

function driverFor(job){
  const base=job.state.done.snapshot.cwd
  return join(base,'scripts/verify.mjs')
}

async function proofRun(job,cwd,path){
  const driver=driverFor(job)
  const build=await command(job,cwd,'build',existsSync(join(job.state.done.snapshot.cwd,'scripts/autopilot/runtime.mjs'))?[driver,'build']:['scripts/build.mjs'],
    {env:executionEnv(job)})
  if(!build.ok) return {...build,phase:'build'}
  const result=await command(job,cwd,'proof',['--experimental-strip-types','--test',path],{env:executionEnv(job)})
  if(result.ok && !/(?:ℹ pass |# pass )[1-9]/.test(result.output)){
    result.ok=false
    result.output+='\n没有通过的独立测试'
  }
  return {...result,phase:'test'}
}

export const checks={
  async before(job,base,proof){
    const cwd=job.temp('before')
    fork(base.cwd,cwd)
    writeFileSync(join(cwd,proof.path),proof.code)
    return withDependencies(job,cwd,()=>proofRun(job,cwd,proof.path))
  },
  async verify(job,candidate,previous){
    const {cwd,test}=candidate
    return withDependencies(job,cwd,async()=>{
      const proof=await proofRun(job,cwd,test)
      // The delivery driver already runs types and the repository suite.
      if(job.state.strict===false)return {proof,scope:['独立用例'],ok:proof.ok}
      const failedProof=!proof.ok && proof.phase==='test' && test.endsWith('.test.mjs')
      // Old snapshots may predate separate failure reporting. This diagnostic
      // never qualifies a candidate for delivery, which uses the baseline driver.
      const driver=failedProof?join(import.meta.dirname,'../verify.mjs'):driverFor(job)
      const args=previous?['changed','--base',previous.commit]:['check']
      const check=await command(job,cwd,'check',[driver,...args],{env:{...executionEnv(job),PLY_AUTO_FAILED_PROOF:failedProof?test:''}})
      return {proof,check,scope:args,ok:proof.ok&&check.ok}
    })
  },
  async deliver(job,candidate){
    const driver=join(job.state.done.snapshot.cwd,'scripts/verify.mjs')
    const result=await withDependencies(job,candidate.cwd,()=>command(job,candidate.cwd,'deliver',[driver,'deliver',
      ...(process.platform==='win32'?['--windows-smoke']:[])],{env:executionEnv(job)}))
    if(result.ok){
      try{
        const report=validateRelease(candidate.cwd,result.runId,candidate.commit)
        const runDir=join(candidate.cwd,'.cache','runs',result.runId)
        return {...result,evidence:{
          report:join(runDir,'report.json'),
          windowsSmoke:report.platform==='win32'?join(runDir,'windows-smoke','output.log'):undefined,
          artifacts:join(candidate.cwd,'artifacts',result.runId),
          bundles:report.bundles
        }}
      }
      catch(error){return {...result,ok:false,output:'交付验证未通过 '+error.message}}
    }
    return result
  }
}

function feedbackFiles(candidate,feedback,plan){
  const body=JSON.stringify(feedback).replaceAll('\\\\','/')
  const matches=execFileSync('git',['ls-files','-z'],{cwd:candidate.cwd,encoding:'utf8'}).split('\0')
    .filter(p=>p&&body.includes(p))
  return [...new Set([...matches,...plan.tasks.flatMap(t=>t.files),candidate.test])]
}

export function baselineIssue(plan,baseline){
  if(baseline.phase!=='test'||baseline.timedOut||baseline.code===null) return '原版未完整执行独立测试，请核对基线环境'
  if(plan.baseline==='preserve') return baseline.ok?'':'重构前的既有行为应能通过不变量测试'
  if(baseline.ok) return '新增测试在原版已通过，请独立补充能复现该需求的断言'
  if(!/AssertionError|ERR_ASSERTION|expect\(|TimeoutError|Expected |ERR_MODULE_NOT_FOUND|not a function|does not provide an export/.test(baseline.output))
    return '原版失败未定位到对应断言，请补充可观察的行为断言'
  return ''
}

async function resolvedInputs(job,base,step,record){
  const {state}=job
  const prior=state.rounds[(record.resolution.sourceRound??record.round-1)-1]
  const path=prior.independentTest.path
  const previous=state.done['r'+prior.round+'-candidate']
  clean(previous)
  const original=readFileSync(join(previous.cwd,path),'utf8')
  const merged=await step('develop',()=>{
    if(record.resolution.recheck)return {...previous,changesByAgent:[]}
    const snapshot=baseCopy(job,base)
    const file=join(snapshot.cwd,path)
    const code=existsSync(file)?readFileSync(file,'utf8'):original
    const decision=prior.acceptance?.result??prior.review?.result
    const issue=prior.baselineIssue||decision?.verdict==='invalid-test'||decision?.testIssue||prior.review?.result.testIssue
    if(code!==original && prior.verified?.proof.ok && !issue) throw Error('已通过的独立用例与工作区不同，请保留原用例 '+path)
    return {...snapshot,changesByAgent:[]}
  })
  clean(merged)
  const test=await step('test',()=>{
    const file=join(merged.cwd,path)
    const code=existsSync(file)?readFileSync(file,'utf8'):original
    return {dir:prior.independentTest.dir,result:{path,code},amended:code!==original}
  })
  if(test.amended) record.originalProof=original
  return [test,merged]
}

export async function workflow(job,{invoke,run=checks,finish=publish,maxRounds=5,fromWorkspace,strict=true}={}){
  const {state,stage,save}=job
  if(state.status==='delivered'&&!fromWorkspace) return state.output
  if(fromWorkspace){
    const prior=state.rounds.findLast(r=>r.independentTest && state.done['r'+r.round+'-candidate'])
    if(!prior?.independentTest) throw Error('尚无可重新集成的候选和独立用例')
    state.resolution={round:state.rounds.length+1,sourceRound:prior.round,description:fromWorkspace}
    if(state.output){
      state.resolution.previousOutput=state.output
      delete state.output
    }
    job.event('重新集成',fromWorkspace)
  }
  const agents=team(job,invoke)
  state.strict=strict
  state.status='running'
  delete state.error
  save()
  const base=await stage('snapshot',()=>baseCopy(job))
  clean(base)
  const plan=(await agents.plan(base)).result
  if(!state.rounds.length)writeReview(job,plan,0)
  let previous=base,feedback,proof
  if(state.planStart && state.planStart>(state.resolution?.round??0)){
    const prior=state.rounds.slice(0,state.planStart-1).findLast(r=>r.independentTest && state.done['r'+r.round+'-candidate'])
    if(prior){
      const parent=state.resolution?.round
      state.resolution={round:state.planStart,sourceRound:prior.round,recheck:true,
        previousPublication:parent,
        integrationBase:state.resolution?.integrationBase??(parent?state.done['r'+parent+'-develop']?.commit:base.commit),
        description:'计划映射已更新，对原候选重新验证、审查和验收。'}
    }
    save()
  }
  const start=Math.max(state.planStart??1,state.resolution?.round??1)
  const limit=start-1+state.rounds.slice(start-1).filter(r=>r.failed).length+maxRounds
  for(let n=start;n<=limit;n++){
    const tag='r'+n+'-'
    const step=(label,fn)=>stage(tag+label,fn)
    const record=state.rounds[n-1]??={round:n}
    const resolving=state.resolution?.round===n
    if(resolving) record.resolution=state.resolution
    // On resume, a completed candidate must keep its original proof.
    const rewrite=!proof||state.done[tag+'test']||(!state.done[tag+'candidate']&&feedback?.testProblem)
    const [test,code]=resolving?await resolvedInputs(job,base,step,record):await parallel([
      rewrite?step('test',()=>agents.test(base,plan,feedback?.testProblem)):proof,
      step('develop',()=>feedback?.testOnly
        ? {...previous,changesByAgent:[]}
        : agents.develop(previous,plan,feedback))
    ])
    proof=test
    // Independent rewrites get a new directory but still descend from the
    // same job's previous proof. Preserve both ends of any manual revision.
    const history=state.rounds.slice(0,n-1).filter(r=>r.independentTest)
    record.originalProof??=history.findLast(r=>r.originalProof)?.originalProof
    const last=history.at(-1)
    if(last && last.independentTest.dir!==proof.dir){
      record.proofParent=last.round
      const prior=state.done['r'+last.round+'-candidate']
      if(record.originalProof)record.previousProof=readFileSync(join(prior.cwd,last.independentTest.path),'utf8')
    }
    const candidate=await step('candidate',()=>agents.candidate(code,proof.result,previous.test))
    clean(candidate)
    Object.assign(record,{commit:candidate.commit,sha256:candidate.sha256,development:code.changesByAgent,
      independentTest:{path:proof.result.path,dir:proof.dir}})
    const prior=state.rounds[n-2]
    const reviewScope=reviewContext(state,n)
    // A failed check must be rerun. Only compare to the preceding green
    // candidate, never skip the edits of an intervening failed attempt.
    const incremental=prior?.verified?.ok && prior?.commit===reviewScope.previousCommit &&
      !resolving && prior.delivery?.ok!==false && state.planStart!==n && prior.commit
    record.proofKey=createHash('sha256').update(JSON.stringify([base.sha256,proof.result.path,
      proof.result.code,process.platform,process.arch,process.version])).digest('hex')
    const reuse=prior?.baseline && !prior.baselineIssue && prior.proofKey===record.proofKey && state.planStart!==n
    if(reuse&&!record.baseline)traceTool(job,'reuse',{name:'baseline',round:n,from:prior.baseline.reusedFrom??prior.round})
    const [baseline,verified]=await parallel([
      reuse?{...prior.baseline,reusedFrom:prior.baseline.reusedFrom??prior.round}:step('before',()=>run.before(job,base,proof.result)),
      step('verification',()=>run.verify(job,candidate,incremental?prior:undefined))
    ])
    Object.assign(record,{baseline,verified})
    const issue=baselineIssue(plan,baseline)
    const readyForReleaseCheck=!issue&&verified.ok&&verified.proof.ok&&(verified.check?.ok??!strict)
    record.baselineIssue=issue
    record.reviewMode??=strict?reviewScope.mode:'自动验收'
    verificationFile(job)
    // Review and acceptance can require evidence from the candidate package.
    // Keep it in the isolated checkout until both decisions pass.
    const delivery=record.failed?record.delivery:
      readyForReleaseCheck?await step('deliver',()=>run.deliver(job,candidate)):undefined
    record.delivery=delivery
    verificationFile(job)
    let decision
    if(record.reviewMode==='自动验收'){
      // The release driver runs the complete suite and verifies the bundle.
      // Keep the result separate from a model review, including on resume.
      const result=await step('automatic-acceptance',()=>{
        const ok=Boolean(readyForReleaseCheck&&delivery?.ok)
        const reason=issue||[verified.proof,verified.check,delivery].find(result=>result&&!result.ok)?.log
        const outcome={ok,commit:candidate.commit,runId:delivery?.runId,reason}
        traceTool(job,'automatic-acceptance',outcome)
        return outcome
      })
      record.automaticAcceptance=result
      decision={verdict:result.ok?'pass':'repair',findings:result.ok?[]:[result.reason||'交付检查失败']}
      verificationFile(job)
    }else{
      const initialProof=history.find(r=>r.originalProof)?.originalProof
      const info={baseline,verified,delivery,baselineIssue:issue,resolution:state.resolution,originalProof:record.originalProof,
        chatLog:join(job.root,projectChannel(job.root,state.id),'chat.jsonl'),
        previousProof:record.previousProof??history.findLast(r=>r.previousProof)?.previousProof,
        initialProof:initialProof!==record.originalProof?initialProof:undefined}
      const review=await step('review',()=>agents.evaluate('review',base,candidate,plan,{...info,review:reviewScope}))
      record.review=review
      const readyForAcceptance=delivery?.ok&&accepted(review.result,plan)
      if(readyForAcceptance){
        const scopeDisputes=pendingScopeDisputes(state,n)
        const scopeHandoff=scopeDisputes.length?createHash('sha256')
          .update(JSON.stringify([candidate.commit,scopeDisputes])).digest('hex'):undefined
        const cached=state.done[tag+'accept']
        if(cached&&cached.scopeHandoff!==scopeHandoff){
          // The old reply remains in Chat. Reopen only the decision whose input changed.
          delete state.done[tag+'accept']
          delete record.acceptance
        }
        writeReview(job,plan,n)
        verificationFile(job)
        const acceptance=await step('accept',async()=>{
          traceTool(job,'accept.handoff',{runner:import.meta.url,commit:candidate.commit,
            disputes:scopeDisputes.map(issue=>issue.id)})
          return {...await agents.evaluate('accept',base,candidate,plan,{...info,scopeDisputes}),scopeHandoff}
        })
        record.acceptance={...acceptance,result:completeAcceptance(acceptance.result,scopeDisputes)}
        writeReview(job,plan,n)
        verificationFile(job)
      }else{
        verificationFile(job)
      }
      decision=record.acceptance?.result??review.result
    }
    if(delivery?.ok&&(record.automaticAcceptance?.ok||
        (record.acceptance&&accepted(record.review.result,plan)&&accepted(record.acceptance.result,plan)))){
      clean(candidate)
      state.stage=tag+'integrate'
      save()
      state.output=await finish(job,base,candidate,delivery)
      state.status='delivered'
      save()
      return state.output
    }
    record.failed=true
    save()
    feedback={verified,review:record.review?.result,acceptance:record.acceptance?.result,delivery:record.delivery,
      reviewTracking:record.automaticAcceptance?undefined:writeReview(job,plan,n)}
    const invalidTest=decision.verdict==='invalid-test'
    // Older reviews only identified mixed test and implementation issues by path.
    const testIssue=decision.testIssue??(!verified.proof.ok
      ? decision.findings.filter(f=>f.includes(candidate.test)).join('\n') : '')
    const testOnly=invalidTest && (decision.testIssue===undefined || (testIssue.trim()&&!decision.findings.length))
    if(testOnly && verified.proof.phase==='test' && verified.check?.ok)
      feedback.testOnly=true
    if(invalidTest||testIssue.trim()||issue)
      feedback.testProblem={issue:issue||testIssue,verdict:decision,lastTest:proof.result,baseline,verified}
    feedback.files=feedbackFiles(candidate,feedback,plan)
    previous=candidate
  }
  throw Error('连续 '+maxRounds+' 轮未通过，已保存逐轮运行证据')
}

function verificationFile(job){
  if(!job.root||!job.state.id)return
  const lines=['# 验证记录','']
  for(const r of job.state.rounds){
    if(!r.verified){
      if(r.commit && job.state.rounds.some(next=>next.resolution?.sourceRound===r.round))
        lines.push('## 第 '+r.round+' 轮 · '+r.commit,'','候选已重新集成，验证结论见后续轮次。','')
      continue
    }
    const duration=key=>job.state.elapsedMs?.['r'+r.round+'-'+key]
    const stages=[['开发','develop'],['验证','verification'],['候选打包','deliver'],['审查','review'],['验收','accept']]
    const timings=stages.filter(([,key])=>duration(key)!=null)
      .map(([name,key])=>name+' '+(duration(key)/1000).toFixed(1)+' 秒')
    lines.push('## 第 '+r.round+' 轮 · '+r.commit,'',timings.join(' · '),'',
      '验证范围 '+(r.verified.scope?.join(' ')??'check')+' · 审查模式 '+(r.reviewMode??'待审查'))
    if(r.baseline?.reusedFrom)lines.push('基线复用第 '+r.baseline.reusedFrom+' 轮')
    if(r.automaticAcceptance)lines.push('自动验收 '+(r.automaticAcceptance.ok?'通过':'未通过')+' · 未追加模型复审')
    if(r.review)lines.push('审查 '+r.review.result.verdict)
    if(r.acceptance)lines.push('验收 '+r.acceptance.result.verdict)
    lines.push(r.baselineIssue||'基线符合预期')
    for(const [name,result] of [['原版',r.baseline],['独立用例',r.verified.proof],['候选检查',r.verified.check],['发布验证',r.delivery]]){
      if(result)lines.push('- '+name+' · '+(result.ok?'通过':'未通过')+
        (result.hits?.length?' · 复用 '+result.hits.join('、'):'')+' '+(result.log??''))
    }
    lines.push('')
  }
  writeFileSync(join(job.root,projectChannel(job.root,job.state.id),'verification.md'),lines.join('\n'))
}

export async function execute(root,options){
  const job=openJob(root,options)
  const {state}=job
  try{
    job.event('任务',state.id+' '+state.request)
    const output=await workflow(job,options)
    console.log('交付完成',output)
    if(state.status==='delivered'){
      try{
        const {reclaimDeliveredJob}=await import('../cache.mjs')
        reclaimDeliveredJob(job)
      }catch(error){console.warn('任务缓存回收失败：',error.message)}
    }
    return state
  }catch(error){
    state.status=options.signal?.aborted?'interrupted':'blocked'
    state.error=error.message
    job.save()
    console.error(error.message,'\n任务记录',job.dir,'\n恢复命令 npm run auto -- --resume '+state.id)
    error.jobReported=true
    throw error
  }finally{job.close()}
}
