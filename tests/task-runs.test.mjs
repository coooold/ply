import assert from 'node:assert/strict'
import test from 'node:test'
import {request,newTask,thread,done,advance} from '../src/domain/workflow.ts'
import {readyTurns,inbox,recoverRuns,nextTurn,targets} from '../src/domain/taskRuns.ts'

function setup(){
  const r=request('导出','api')
  r.projects=['api','web']
  r.projectRoots=['/api','/web']
  const first=newTask(r,'接口','api',[],[])
  const next=newTask(r,'页面','web',[first.id],[])
  const peer=newTask(r,'登录','web',[],[])
  for(const t of [first,next,peer]){
    t.scopedProject=true
    t.talk.queue=[{at:t.id,text:t.name,id:String(t.id)}]
  }
  return {w:{requests:[r],chats:[],limit:2},r,first,next,peer}
}

test('按项目并行，继承需求的任务独占涉及的工作树，暂停及前置任务验收联动',()=>{
  const {w,r,first,next,peer}=setup()
  const ready=()=>readyTurns(w,[]).map(item=>item.task)
  assert.deepEqual(ready(),[first,peer])
  w.limit=1
  assert.deepEqual(ready(),[first])
  w.limit=2
  first.scopedProject=false
  assert.deepEqual(ready(),[first])
  first.talk.queue=[]
  peer.talk.queue=[]
  assert.deepEqual(ready(),[])
  first.result='接口修改完成'
  advance(r,first);advance(r,first);advance(r,first,'导出 CSV 共 3 行，内容正确')
  assert.equal(inbox(w)[0].reason,'待验收')
  assert.deepEqual(ready(),[])
  advance(r,first)
  assert.ok(done(first))
  assert.deepEqual(ready(),[next])
  first.talk.queue=[{at:4,text:'复核接口',id:'4'}]
  assert.deepEqual(ready(),[first])
  first.talk.queue=[]
  first.talk.hold='中断'
  assert.deepEqual(ready(),[])
  delete first.talk.hold
  assert.deepEqual(readyTurns(w,[{channel:peer.talk,roots:['/web']}]),[])
  r.paused=true
  assert.deepEqual(ready(),[])
  r.paused=false
  next.talk.pending={id:next.id,type:'discard',rev:1}
  assert.deepEqual(ready(),[])
  assert.equal(inbox(w)[0].reason,'待确认')
  delete next.talk.pending
  next.draft=[]
  assert.deepEqual(ready(),[])
  assert.equal(inbox(w)[0].reason,'人工接管')
  const control={at:5,text:'请预览交还影响',id:'control',control:true}
  next.talk.queue.push(control)
  const [item]=readyTurns(w,[{channel:peer.talk,roots:['/web']}])
  assert.equal(item.task,next)
  assert.equal(nextTurn(item),control)
  assert.equal(next.talk.queue[0].id,String(next.id))
})

test('未提交的自动任务阻止同工作树新开发，但不阻止质检、澄清或其他工作树',()=>{
  const {w,r,first,peer}=setup()
  const pending=newTask(r,'后续任务','api',[],[])
  const prior=newTask(r,'已测试的旧任务','api',[],[])
  const options={agent:'Codex'}
  const turn=(id,at,flags={})=>({id,at,text:id,options,...flags})
  const step=(task,kind)=>({kind,rev:task.rev,attempt:0,developer:options})
  const change={root:'/api',path:'api.ts',base:'旧版',before:'旧版',after:'新版',status:'modified'}
  const ready=()=>readyTurns(w,[]).map(item=>item.task)
  r.autoDeliver=true
  pending.scopedProject=prior.scopedProject=true
  pending.talk.queue=[turn('未启动开发',0,{automatic:true,execute:true})]
  peer.talk.queue=[turn('另一工作树的开发',2,{automatic:true,execute:true})]
  first.phase='审查'
  first.changes=[{...change}]
  first.talk.queue=[turn('轻审',1,{automatic:true,quality:step(first,'审查')})]
  assert.deepEqual(ready(),[first,peer])

  for(const task of [first,prior]){
    task.phase='验收'
    task.review=task.test=task.rev
    task.changes=[{...change}]
    task.talk.queue=[]
    task.talk.clarification={question:'如何处理提交归属？',impact:'等待提交',originalRequest:'验收',
      turnId:'等待-'+task.id,quality:step(task,'验收')}
  }
  assert.deepEqual(ready(),[peer],'等待澄清期间，不用其他开发覆盖尚未提交的改动')
  first.talk.queue=[turn('回复第一个任务',3,{clarificationReply:first.talk.clarification.turnId})]
  assert.deepEqual(ready(),[peer,first],'曾经重叠的任务可回复澄清，不互相锁死')

  first.talk.queue=[]
  delete first.talk.clarification
  first.changes[0].commit='committed-first'
  assert.deepEqual(ready(),[peer],'第一个任务提交后仍保留第二个未提交任务的工作树')
  prior.talk.queue=[turn('回复第二个任务',4,{clarificationReply:prior.talk.clarification.turnId})]
  assert.deepEqual(ready(),[peer,prior])
  prior.talk.queue=[]
  delete prior.talk.clarification
  prior.changes[0].commit='committed-prior'
  assert.deepEqual(ready(),[pending,peer],'提交后同一工作树继续正常调度')
})

test('运行中断以原任务为单位恢复，一次展示一个待办，队列不越过断点',()=>{
  const {w,first}=setup()
  const c=first.talk
  c.active={turn:c.queue[0],index:0,scope:'["/api"]',started:10000,
    steps:[{id:'progress',title:'读取文件',status:'running',startedAt:950}],
    rounds:[{startedAt:100,finishedAt:900,outcome:'done',usage:{inputTokens:40,outputTokens:12}},{startedAt:940}]}
  c.active.turn.options={agent:'Codex'}
  c.messages.push({from:'我',text:'实现接口'})
  w.chats.push({...thread('Claude'),title:'独立会话',hold:'失败'})
  const loaded=structuredClone(w)
  assert.ok(recoverRuns(loaded))
  assert.ok(!recoverRuns(loaded))
  assert.deepEqual(inbox(loaded).map(i=>i.reason),['执行失败','执行中断'])
  assert.ok(readyTurns(loaded,[]).every(item=>item.task?.id!==first.id))
  assert.ok(targets(loaded).find(item=>item.task?.id===first.id).channel.interrupted)
  const trace=targets(loaded).find(item=>item.task?.id===first.id).channel.messages[0].trace
  assert.deepEqual(trace.rounds.map(round=>[round.outcome,round.usage?.inputTokens]),[['done',40],['stopped',undefined]])
  assert.equal(trace.steps[0].status,'unknown')
  assert.equal(trace.duration,950)
})
