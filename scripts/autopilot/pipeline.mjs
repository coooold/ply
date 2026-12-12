import {writeFileSync} from 'node:fs'
import {join,dirname} from 'node:path'
import {execFileSync} from 'node:child_process'
import {publish} from './publish.mjs'
import {command,openJob} from './job.mjs'
import {baseCopy,team,clean,parallel} from './team.mjs'
import {fork} from './git.mjs'
import {validateRelease} from './release.mjs'
import {accepted} from './protocol.mjs'

async function install(job,cwd){
  const npm=process.env.npm_execpath || join(dirname(process.execPath),'node_modules/npm/bin/npm-cli.js')
  const result=await command(job,cwd,'install',[npm,'ci','--prefer-offline','--no-audit','--no-fund'])
  if(!result.ok) throw Error('安装锁定依赖失败 '+result.output)
  return result
}

async function proofRun(job,cwd,path){
  const build=await command(job,cwd,'build',['scripts/build.mjs'])
  if(!build.ok) return {...build,phase:'build'}
  const args=['--experimental-strip-types',...(path.endsWith('.test.mjs')?['--test']:[]),path]
  const result=await command(job,cwd,'proof',args,{env:{PLY2_DIST:join(cwd,'dist'),PLY2_EVIDENCE:job.temp('evidence')}})
  if(result.ok && path.endsWith('.test.mjs') && !/(?:ℹ pass |# pass )[1-9]/.test(result.output)){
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
    const check=await command(job,cwd,'check',[join(job.state.done.snapshot.cwd,'scripts/verify.mjs'),'check'])
    return {proof,check,ok:proof.ok&&check.ok}
  },
  async deliver(job,candidate){
    const driver=join(job.state.done.snapshot.cwd,'scripts/verify.mjs')
    const result=await command(job,candidate.cwd,'deliver',[driver,'deliver',
      ...(process.platform==='win32'?['--windows-smoke']:[])],{env:{PLY2_AUTO_CANDIDATE:'1'}})
    if(result.ok){
      try{validateRelease(candidate.cwd,result.runId,candidate.commit)}
      catch(error){return {...result,ok:false,output:'交付验证未通过 '+error.message}}
    }
    return result
  }
}

function feedbackFiles(candidate,feedback,plan){
  const body=JSON.stringify(feedback)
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

export async function workflow(job,{invoke,run=checks,finish=publish,maxRounds=5}={}){
  const {state,stage,save}=job
  if(state.status==='delivered') return state.output
  const agents=team(job,invoke)
  state.status='running'
  delete state.error
  save()
  const base=await stage('snapshot',()=>baseCopy(job))
  clean(base)
  const plan=(await agents.plan(base)).result
  let previous=base,feedback,proof
  const limit=state.rounds.filter(r=>r.failed).length+maxRounds
  for(let n=1;n<=limit;n++){
    const tag='r'+n+'-'
    const step=(label,fn)=>stage(tag+label,fn)
    const record=state.rounds[n-1]??={round:n}
    const rewrite=!proof||feedback?.testProblem
    const [test,code]=await parallel([
      rewrite?step('test',()=>agents.test(base,plan,feedback?.testProblem)):proof,
      step('develop',()=>agents.develop(previous,plan,feedback))
    ])
    proof=test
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
    const info={baseline,verified,baselineIssue:issue}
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
    const badTest=[review,record.acceptance].find(a=>a?.result.verdict==='invalid-test')
    if(badTest||issue) feedback.testProblem={issue,verdict:badTest?.result,lastTest:proof.result,baseline,verified}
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
