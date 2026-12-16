import {archiveNotes} from '../src/domain/archiveKnowledge.ts'
import assert from 'node:assert/strict'
import test from 'node:test'
import {deliverySelection} from '../src/application/commitDelivery.ts'
import {attributeChanges} from '../src/domain/taskRuns.ts'
import {requestPlanReferences,requestReviewReportPath} from '../src/domain/planFiles.ts'
import {newTask,request} from '../src/domain/workflow.ts'

const root='/projects/calc',branch='refs/heads/ply/req',head='head'
const change=(before,after,beforeVersion,afterVersion,path='sum.js')=>
  ({root,branch,head,path,before,after,beforeVersion,afterVersion,status:'modified'})

function acceptedTask(r,name,before,after){
  const task=newTask(r,name,'calc',[],[])
  attributeChanges(r,task,before,after)
  task.phase='已验收'
  task.review=task.test=task.accepted=task.rev
  return task
}

test('归档不提交混有任务前编辑或未关联的路径',()=>{
  const r=request('合计','calc')
  r.primaryRoot=root
  const original=change('base','existing','100644:base','100644:prior:prior')
  const current=change('base','task after existing','100644:base','100644:now:now')
  const t=acceptedTask(r,'接口',[original],[current])
  assert.deepEqual(deliverySelection(r,root,branch,head,[current]),[])
  assert.deepEqual(deliverySelection(r,root,branch,head,[]),[])
  assert.throws(()=>deliverySelection(r,root,branch,'other',[current]),/分支或版本已变化/)
  const unrelated=change('','user edit','','100644:unrelated:unrelated','mine.txt')
  const {path}=requestPlanReferences(r)[0]
  const plan={...unrelated,path,after:r.tasks[0].files[0].text}
  assert.deepEqual(deliverySelection(r,root,branch,head,[{...plan,after:'external edit'}]),[])
  assert.deepEqual(deliverySelection(r,root,branch,head,[unrelated,plan]),[plan])
  const report={...unrelated,path:requestReviewReportPath(r).path,after:'<!doctype html><h1>评审通过</h1>'}
  assert.equal(report.path,path.replace(/product\.md$/,'review.html'))
  assert.deepEqual(deliverySelection(r,root,branch,head,[report]),[])
  r.reviewReport={html:report.after}
  assert.deepEqual(deliverySelection(r,root,branch,head,[{...report,after:report.after+'外部修改'}]),[])
  assert.deepEqual(deliverySelection(r,root,branch,head,[{...report,path:report.path.replace(r.id,crypto.randomUUID())}]),[])
  assert.deepEqual(deliverySelection(r,root,branch,head,[report]),[report])
  assert.equal(t.changes[0].commit,undefined)
})

test('任务提交失败由原会话接续；提交受审版本后才解锁整体评审，归档不重复认领',async()=>{
  const {completeTask}=await import('../src/application/completeTask.ts')
  const {acceptVerifiedTask,nextDeliveryNode}=await import('../src/domain/autoDelivery.ts')
  const {seed}=await import('../src/data/seed.ts')
  const r=request('合计','calc')
  r.primaryRoot=root
  r.autoDeliver=true
  r.flow.current='review'
  const expected=change('base','verified delta','100644:base','100644:verified:verified')
  const t=newTask(r,'实现合计','calc',[],[])
  attributeChanges(r,t,[],[expected])
  Object.assign(t,{phase:'验收',review:t.rev,test:t.rev,evidence:'Tests passed',
    run:{rev:t.rev,passed:true,output:'Tests passed'},qualityLog:[{stage:'审查',rev:t.rev,passed:true,summary:'Diff verified'}]})
  const turn={id:'verify',text:'验收当前任务',options:{agent:'Codex'}}
  t.talk.active={turn,index:0,started:0,scope:root}
  const w=seed()
  w.requests=[r]
  const calls=[]
  const unrelated=change('','draft','','100644:unrelated:unrelated','notes.txt')
  let snapshot=[{...expected,after:'unreviewed rewrite',afterVersion:'100644:rewrite:rewrite'},unrelated]
  const prior=globalThis.window
  globalThis.window={__TAURI__:{core:{async invoke(name,args){
    if(name==='snapshot_task_changes')return snapshot
    assert.equal(name,'commit_task_changes')
    calls.push(args.files)
    return 'reviewed-commit'
  }}}}
  const host={w,running:[{channel:t.talk,roots:[root]}],edit(fn){fn();return true},async exclusive(fn){await fn()}}
  const input={turnId:turn.id,originalRequest:turn.text}
  function finish(){
    assert.equal(t.changes[0].commit,'reviewed-commit','接受前必须先记录提交')
    assert.equal(acceptVerifiedTask(r,t),true)
  }
  try{
    await assert.rejects(completeTask(host,r,t,input,()=>{},finish),/无法提交|could not be committed/)
    assert.equal(t.phase,'验收')
    assert.equal(t.talk.clarification.turnId,turn.id)
    assert.deepEqual(calls,[])
    assert.equal(nextDeliveryNode(r),undefined)
    delete t.talk.clarification
    snapshot=[expected,unrelated]
    await completeTask(host,r,t,input,()=>{},finish)
    assert.deepEqual(calls,[[expected]])
    assert.deepEqual(t.changeCommits.map(c=>[c.hash,c.paths]),[['reviewed-commit',['sum.js']]])
    delete t.talk.active
    assert.equal(nextDeliveryNode(r),'review')
    assert.deepEqual(deliverySelection(r,root,branch,head,[expected,unrelated]),[])
  }finally{
    if(prior===undefined)delete globalThis.window
    else globalThis.window=prior
  }
})

test('独立工作树归档提交本需求交接，原项目草稿不阻塞，也不触发合并',async()=>{
  const {commitDelivery}=await import('../src/application/commitDelivery.ts')
  const {handoffText}=await import('../src/application/agentHandoff.ts')
  const projectRoot='/original/calc'
  const r=request('合计','calc')
  const local=branch.slice('refs/heads/'.length)
  Object.assign(r,{primaryRoot:root,autoDeliver:true,gitFlow:{mode:'worktree',
    workspaces:[{projectRoot,workspaceRoot:root,branch:local}]}})
  const w={requests:[r],chats:[],editor:{tabs:[{root:projectRoot,draft:'用户编辑'}]}}
  const prior=globalThis.window
  const markdown='## 负数退款\n截断会丢分，见 refund.test.ts'
  const notes=archiveNotes(r,[{project:'calc',markdown}])
  const path='docs/ply/knowledge/'+r.id+'.md'
  let base=''
  let file,note,committed=false,writes=0
  globalThis.window={__TAURI__:{core:{async invoke(name,args){
    assert.equal(args.root,root)
    switch(name){
      case 'read_plan_file':
        if(args.path===path)return note||base?{path,text:note?.after??base,base,branch:local,head}:null
        file=change('',handoffText(r),'','100644:new:new',args.path)
        return {path:file.path,text:file.after,branch:local}
      case 'write_plan_file':
        assert.equal(args.path,path)
        assert.deepEqual(args.expected,base?{text:base,head}:null)
        assert.equal(args.text,(base||'# 合计\n')+'\n'+markdown+'\n')
        writes++
        note=change(base,args.text,'old','new',path)
        return {path,text:args.text,branch:local,head}
      case 'git_workspace_status':return {branch:local,head:committed?'archived':head,changes:committed?[]:[file,note]}
      case 'snapshot_task_changes':return [file,note]
      case 'commit_task_changes':
        assert.deepEqual(args.files,[file,note])
        committed=true
        return 'archived'
      default:assert.fail(name)
    }
  }}}}
  try{
    const deliver=()=>commitDelivery(r,w,()=>{},fn=>{fn();return true},notes)
    assert.deepEqual(await deliver(),{[root]:'archived'})
    await deliver()
    assert.equal(writes,1)
    base='# 合计\n\n## 原有决策\n整数分\n'
    note=undefined
    committed=false
    await deliver()
    assert.equal(writes,2)
    assert.equal(committed,true)
  }finally{
    if(prior===undefined)delete globalThis.window
    else globalThis.window=prior
  }
})

test('两项已审改动连续命中同一文件时，先提交中间版本，再提交仍在工作树中的末版',async()=>{
  const {commitTaskChanges}=await import('../src/application/taskCommits.ts')
  const {seed}=await import('../src/data/seed.ts')
  const r=request('合计','calc')
  r.primaryRoot=root
  const first=change('base','A','100644:base','100644:a:a')
  const last=change('base','AB','100644:base','100644:b:b')
  const a=newTask(r,'一','calc',[],[]),b=newTask(r,'二','calc',[],[])
  attributeChanges(r,a,[],[first])
  attributeChanges(r,b,[first],[last])
  for(const t of [a,b])Object.assign(t,{phase:'验收',review:t.rev,test:t.rev,run:{rev:t.rev,passed:true}})
  const w=seed()
  w.requests=[r]
  const host={w,running:[],edit(fn){fn();return true}}
  const writes=[]
  let live={...last,after:'user edit'}
  const prior=globalThis.window
  globalThis.window={__TAURI__:{core:{async invoke(name,args){
    if(name==='snapshot_task_changes')return [live]
    assert.equal(name,'commit_task_changes')
    writes.push(args.files)
    return 'hash'+writes.length
  }}}}
  try{
    const commit=t=>commitTaskChanges(host,r,t,undefined,true)
    assert.equal((await commit(a)).skipped.length,1)
    live=last
    assert.equal((await commit(b)).skipped.length,1)
    assert.deepEqual(writes,[])
    await commit(a)
    assert.deepEqual(writes,[[{...last,commitContent:'A',commitVersion:'100644:a:a'}]])
    live={...last,before:'A',beforeVersion:'100644:a',head:'hash1'}
    await commit(b)
    assert.deepEqual(writes[1],[live])
    assert.deepEqual([a,b].map(t=>t.changes[0].commit),['hash1','hash2'])
  }finally{
    if(prior===undefined)delete globalThis.window
    else globalThis.window=prior
  }
})
