import {projectChannel} from './channel.mjs'
import {existsSync,mkdirSync,renameSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'

function decisionEvidence(result) {
  return [result.summary,...(result.findings??[]),...(result.criteria??[]).map(criterion=>criterion.evidence)]
    .filter(Boolean).join(' · ')
}

function runEvidence(result) {
  return [result?.log,result?.output?.trim().slice(-700)].filter(Boolean).join(' · ')
}

// Preserve earlier observations when an explicit review update is missing.
export function completeReview(result,review) {
  if(!Array.isArray(result.issues)) return result
  const prior=new Map((review?.issues??[]).map(issue=>[issue.id,issue]))
  const signals=new Set((review?.otherIssues??[]).map(issue=>issue.id))
  const observations=[]
  const seen=new Set()
  const issues=result.issues.flatMap((update,index)=>{
    const {id,status,severity,problem,evidence}=update
    const signal=signals.has(id)
    const validId=['open','resolved','out-of-scope','non-blocking'].includes(status)&&(id
      ?(prior.has(id)||signal)&&!seen.has(id)&&status!=='non-blocking'&&(!signal||status!=='out-of-scope')
      :status==='open'||status==='non-blocking')
    if(!validId||!problem.trim()||!evidence.trim())
      throw Error('审查问题需要有效编号、问题描述和可定位证据 '+(id||problem))
    // Only the actual run can close a harness signal. Keep the reviewer's
    // evidence and track any remaining objection as a separate blocker.
    if(signal){
      seen.add(id)
      observations.push(update)
      if(status==='resolved')return []
    }
    const key=(!signal&&id)||'R'+(review?.round??1)+'-'+(index+1)
    seen.add(key)
    return [{id:key,status,severity,problem,evidence}]
  })
  for(const [id,issue] of prior){
    if(!seen.has(id))issues.push({id,status:issue.status,severity:issue.severity,problem:issue.problem,evidence:issue.evidence,carried:true})
  }
  if(review?.mode==='root-cause'&&!result.rootCause?.trim())
    throw Error('连续未收敛，需要提供根因、证据和下一步核查方法')
  const findings=[...new Set([...(result.findings??[]),...issues.filter(issue=>issue.status==='open').map(issue=>issue.problem)])]
  return {...result,issues,...(observations.length?{observations}:{}),findings,verdict:findings.length?'repair':result.verdict}
}

function scopeDispositions(result,disputes) {
  const updates=result.scopeDispositions??[]
  return disputes.flatMap(issue=>{
    const matching=updates.filter(update=>update.id===issue.id)
    const [update]=matching
    if(matching.length!==1||!update.evidence?.trim()||!['in-scope','out-of-scope'].includes(update.status))return []
    const status=update.status==='in-scope'?'open':'scope-confirmed'
    return [{id:issue.id,status,severity:issue.severity,problem:issue.problem,evidence:update.evidence}]
  })
}

export function completeAcceptance(result,disputes=[]) {
  const dispositions=new Map(scopeDispositions(result,disputes).map(issue=>[issue.id,issue.status]))
  const scopeFindings=disputes.flatMap(issue=>{
    const status=dispositions.get(issue.id)
    if(status==='scope-confirmed')return []
    return [issue.id+' · '+(status==='open'?issue.problem:'范围争议尚缺独立复核证据 · '+issue.problem)]
  })
  const findings=[...new Set([...result.findings,...scopeFindings])]
  return {...result,findings,verdict:scopeFindings.length&&result.verdict==='pass'?'repair':result.verdict}
}

function tracking(rounds) {
  const issues=new Map()
  const history=[]
  let noProgress=0,previousOpen,failedRounds=0
  for(const round of rounds){
    const review=round.review?.result
    if(!review) continue
    const n=round.round
    function observe(issue,kind){
      const prior=issues.get(issue.id)
      if(!prior&&issue.status==='resolved')return
      const observation={round:n,commit:round.commit,...issue}
      issues.set(issue.id,{...observation,kind,first:prior?.first??n,title:prior?.title??issue.problem,
        history:[...(prior?.history??[]),observation]})
    }
    function signal(id,kind,problem,evidence,status){
      const prior=issues.get(id)
      if(status==='resolved'&&prior?.status!=='open')return
      observe({id,status,severity:'high',problem:status==='resolved'?prior.problem:problem,evidence},kind)
    }
    for(const issue of review.issues??[]){
      if(!issue.carried)observe(issue,'review')
    }
    const legacy=new Set(review.findings??[])
    for(const [index,problem] of [...legacy].entries()){
      if(review.issues?.some(issue=>issue.problem===problem))continue
      const prior=[...issues.values()].find(issue=>issue.kind==='finding'&&issue.problem===problem)
      signal(prior?.id??'F'+n+'-'+(index+1),'finding',problem,problem,'open')
    }
    if(review.verdict==='pass'&&!review.findings?.length){
      for(const issue of issues.values()){
        if(issue.kind==='finding')signal(issue.id,'finding',issue.problem,decisionEvidence(review),'resolved')
      }
    }
    if(round.baseline)signal('baseline','verification',round.baselineIssue,runEvidence(round.baseline),round.baselineIssue?'open':'resolved')
    const observedTestIssue=round.acceptance?.result.testIssue||review.testIssue
    if(observedTestIssue||review.testIssue!==undefined||round.acceptance?.result.verdict==='pass')
      signal('independent-test','verification',observedTestIssue,decisionEvidence(round.acceptance?.result??review),observedTestIssue?'open':'resolved')
    if(round.verified){
      for(const [key,problem] of [['proof','候选独立用例未通过'],['check','候选检查未通过']]){
        const result=round.verified[key]
        if(result)signal(key,'verification',problem,runEvidence(result),result.ok?'resolved':'open')
      }
    }
    if(round.acceptance){
      const result=round.acceptance.result
      const disputes=[...issues.values()].filter(issue=>issue.status==='out-of-scope')
      for(const disposition of scopeDispositions(result,disputes)){
        // A scope confirmation on a rejected candidate still needs review on the next candidate.
        if(disposition.status==='open'||result.verdict==='pass')observe(disposition,'review')
      }
      signal('acceptance','acceptance',result.findings?.join(' · ')||result.summary,decisionEvidence(result),
        result.verdict==='pass'?'resolved':'open')
    }
    if(round.delivery)signal('delivery','delivery','本地交付验证未通过',runEvidence(round.delivery),round.delivery.ok?'resolved':'open')
    const open=[...issues.values()].filter(issue=>issue.status==='open')
    if(round.failed){
      failedRounds++
      noProgress=previousOpen===undefined||open.length>=previousOpen?noProgress+1:0
      previousOpen=open.length
    }else{
      failedRounds=0
      noProgress=0
      previousOpen=undefined
    }
    history.push({round:n,commit:round.commit,verdict:review.verdict,rootCause:review.rootCause,open:open.length})
  }
  return {issues:[...issues.values()],history,noProgress,failedRounds}
}

export function pendingScopeDisputes(state,n) {
  const rounds=[...state.rounds.slice(0,n-1),{...state.rounds[n-1],acceptance:undefined}]
  return tracking(rounds).issues.filter(issue=>issue.status==='out-of-scope')
    .map(({history,...issue})=>issue)
}

export function reviewContext(state,n) {
  const prior=state.rounds.slice(0,n-1)
  const {issues,noProgress,failedRounds}=tracking(prior)
  const last=prior.findLast(round=>round.review&&round.commit)
  const full=!last||state.planStart===n
  const open=issues.filter(issue=>['open','out-of-scope'].includes(issue.status)).map(({history,...issue})=>issue)
  return {round:n,mode:full?'full':failedRounds>=2?'root-cause':'incremental',
    priorRound:full?undefined:last.round,previousCommit:full?undefined:last.commit,noProgress,
    issues:open.filter(issue=>issue.kind==='review'),otherIssues:open.filter(issue=>issue.kind!=='review')}
}

const cell=value=>String(value??'').replaceAll('|','\\|').replace(/\r?\n/g,'<br>')
const labels={open:'待修复',resolved:'已解决','out-of-scope':'范围争议 · 待独立复核','scope-confirmed':'独立验收确认范围外','non-blocking':'非阻断'}

export function writeReview(job,plan,n) {
  const {state,root}=job
  const {issues,history,noProgress,failedRounds}=tracking(state.rounds.slice(0,n))
  const result={path:projectChannel(root,state.id)+'/review.md',noProgress,failedRounds,
    open:issues.filter(issue=>issue.status==='open').map(({history,...issue})=>issue),
    scopeDisputes:issues.filter(issue=>issue.status==='out-of-scope').map(({history,...issue})=>issue),
    rootCause:history.at(-1)?.rootCause}
  if(!root||!state.id)return result
  const folder=join(root,projectChannel(root,state.id))
  mkdirSync(folder,{recursive:true})
  const ignore=join(folder,'.gitignore')
  if(!existsSync(ignore))writeFileSync(ignore,'*\n')
  const firstPlan=state.rounds.find(round=>round.review)?.plan??plan
  const riskRows=(firstPlan.risks??[]).map(risk=>[risk.severity,risk.risk,risk.criteria.join('、'),risk.files.join('、'),risk.verification])
  const table=(headers,rows)=>[
    '| '+headers.join(' | ')+' |',
    '| '+headers.map(()=>'---').join(' | ')+' |',
    ...rows.map(row=>'| '+row.map(cell).join(' | ')+' |')
  ]
  const findings=issues.flatMap(issue=>[
    '### '+issue.id+' · '+cell(issue.title),
    '',
    '严重度 '+issue.severity+' · '+labels[issue.status]+' · 首次发现第 '+issue.first+' 轮',
    '',
    ...issue.history.map(item=>'- 第 '+item.round+' 轮 · '+labels[item.status]+' · '+cell(item.commit)+' · '+
      (item.problem===issue.title?'':cell(item.problem)+' · ')+cell(item.evidence)),
    ''
  ])
  const document=[
    '# 审查记录','','## 首轮风险矩阵','',
    ...(riskRows.length?table(['严重度','风险','验收条件','源码路径','检查方法'],riskRows):['当前计划未登记风险。']),
    '','## 轮次','',
    ...table(['轮次','候选提交','审查结论','待修复数'],history.map(r=>[r.round,r.commit,r.verdict,r.open])),
    '',
    ...history.filter(r=>r.rootCause).flatMap(r=>['### 第 '+r.round+' 轮根因分析','',r.rootCause,'']),
    '## 问题清单','',...(findings.length?findings:['暂无需跟踪的问题。']),''
  ]
  const target=join(root,result.path)
  writeFileSync(target+'.tmp',document.join('\n'))
  renameSync(target+'.tmp',target)
  return result
}
