import assert from 'node:assert/strict'
import test from 'node:test'
import {request,newTask,thread,done,advance} from '../src/domain/workflow.ts'
import {attributeChanges,readyTurns,inbox,recoverRuns,targets} from '../src/domain/taskRuns.ts'
import {continuationPrompt} from '../src/domain/sessionPrompt.ts'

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

test('变更归属保留任务开始前的草稿，忽略未触碰的文件，撤回后移除差异',()=>{
  const {first:t,r,next}=setup()
  next.result='旧版本的结果'
  const file=(path,after)=>({root:'/api',path,head:'abc',status:'modified',before:'original',after})
  const dirty=file('x','prior'),untouched=file('a','other task')
  attributeChanges(r,t,[dirty,untouched],[file('x','first'),untouched])
  assert.equal(next.result,undefined)
  assert.deepEqual(t.changes.map(c=>[c.path,c.base,c.before,c.after]),[['x','original','prior','first']])
  attributeChanges(r,t,[file('x','first')],[file('x','second')])
  assert.equal(t.changes[0].before,'prior')
  const rev=t.rev
  attributeChanges(r,t,[file('x','second')],[file('x','second')])
  assert.equal(t.rev,rev)
  attributeChanges(r,t,[file('x','second')],[dirty])
  assert.deepEqual(t.changes,[])
})

test('切换执行者时重建跨轮上下文，保留长对话初始目标、最新成果与附件',()=>{
  const messages=Array.from({length:45},(_,i)=>[{from:'我',text:'第'+i+'轮'},{from:'Codex',text:'成果'+i+'。'.repeat(1500)}]).flat()
  messages[0].attachments=[{kind:'selection',text:'初始函数',name:'a.ts'}]
  const prompt=continuationPrompt('续写',messages)
  assert.match(prompt,/初始函数/)
  assert.match(prompt,/成果44/)
  assert.ok(Buffer.byteLength(prompt)<68*1024)
})
