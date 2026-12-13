import {existsSync,readFileSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {execFileSync} from 'node:child_process'
import {publish} from './publish.mjs'
import {command,install,openJob} from './job.mjs'
import {baseCopy,team,clean,parallel} from './team.mjs'
import {fork} from './git.mjs'
import {validateRelease} from './release.mjs'
import {accepted} from './protocol.mjs'

async function proofRun(job,cwd,path){
  const build=await command(job,cwd,'build',['scripts/build.mjs'])
  if(!build.ok) return {...build,phase:'build'}
  const result=await command(job,cwd,'proof',['--experimental-strip-types','--test',path])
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
    await install(job,cwd)
    return proofRun(job,cwd,proof.path)
  },
  async verify(job,candidate){
    const {cwd,test}=candidate
    await install(job,cwd)
    const proof=await proofRun(job,cwd,test)
    const failedProof=!proof.ok && proof.phase==='test' && test.endsWith('.test.mjs')
    // Old snapshots may predate separate failure reporting. This diagnostic
    // never qualifies a candidate for delivery, which uses the baseline driver.
    const driver=failedProof?join(import.meta.dirname,'../verify.mjs'):join(job.state.done.snapshot.cwd,'scripts/verify.mjs')
    const check=await command(job,cwd,'check',[driver,'check'],{env:{PLY2_AUTO_FAILED_PROOF:failedProof?test:''}})
    return {proof,check,ok:proof.ok&&check.ok}
  },
  async deliver(job,candidate){
    const driver=join(job.state.done.snapshot.cwd,'scripts/verify.mjs')
    const result=await command(job,candidate.cwd,'deliver',[driver,'deliver',
      ...(process.platform==='win32'?['--windows-smoke']:[])])
    if(result.ok){
      try{validateRelease(candidate.cwd,result.runId,candidate.commit)}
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

export async function workflow(job,{invoke,run=checks,finish=publish,maxRounds=5,fromWorkspace}={}){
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
  state.status='running'
  delete state.error
  save()
  const base=await stage('snapshot',()=>baseCopy(job))
  clean(base)
  const plan=(await agents.plan(base)).result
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
    const [baseline,verified]=await parallel([
      rewrite?step('before',()=>run.before(job,base,proof.result)):state.rounds[n-2].baseline,
      step('verification',()=>run.verify(job,candidate))
    ])
    Object.assign(record,{baseline,verified})
    const issue=baselineIssue(plan,baseline)
    const initialProof=history.find(r=>r.originalProof)?.originalProof
    const info={baseline,verified,baselineIssue:issue,resolution:state.resolution,originalProof:record.originalProof,
      previousProof:record.previousProof??history.findLast(r=>r.previousProof)?.previousProof,
      initialProof:initialProof!==record.originalProof?initialProof:undefined}
    record.baselineIssue=issue
    const review=await step('review',()=>agents.evaluate('review',base,candidate,plan,info))
    record.review=review
    if(!issue && verified.ok && verified.proof.ok && verified.check.ok && accepted(review.result,plan)){
      const acceptance=await step('accept',()=>agents.evaluate('accept',base,candidate,plan,info))
      record.acceptance=acceptance
      if(accepted(acceptance.result,plan)){
        clean(candidate)
        const result=await step('deliver',()=>run.deliver(job,candidate))
        record.delivery=result
        if(result.ok){
          clean(candidate)
          save()
          state.stage=tag+'integrate'
          save()
          state.output=await finish(job,base,candidate,result)
          state.status='delivered'
          save()
          return state.output
        }
      }
    }
    record.failed=true
    save()
    feedback={verified,review:review.result,acceptance:record.acceptance?.result,delivery:record.delivery}
    const decision=record.acceptance?.result??review.result
    const invalidTest=decision.verdict==='invalid-test'
    // Older reviews only identified mixed test and implementation issues by path.
    const testIssue=decision.testIssue??(!verified.proof.ok
      ? decision.findings.filter(f=>f.includes(candidate.test)).join('\n') : '')
    const testOnly=invalidTest && (decision.testIssue===undefined || (testIssue.trim()&&!decision.findings.length))
    if(testOnly && verified.proof.phase==='test' && verified.check.ok)
      feedback.testOnly=true
    if(invalidTest||testIssue.trim()||issue)
      feedback.testProblem={issue:issue||testIssue,verdict:decision,lastTest:proof.result,baseline,verified}
    feedback.files=feedbackFiles(candidate,feedback,plan)
    previous=candidate
  }
  throw Error('连续 '+maxRounds+' 轮未通过，已保存逐轮运行证据')
}

export async function execute(root,options){
  const job=openJob(root,options)
  const {state}=job
  try{
    job.event('任务',state.id+' '+state.request)
    const output=await workflow(job,options)
    console.log('交付完成',output)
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
