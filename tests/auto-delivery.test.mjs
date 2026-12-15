import assert from 'node:assert/strict'
import test from 'node:test'
import {acceptVerifiedTask,nextDeliveryNode,prepareDeliveryNode} from '../src/domain/autoDelivery.ts'
import {applyReview,applyTests,reviewTask} from '../src/domain/automation.ts'
import {defaultAgentOptions} from '../src/domain/agents.ts'
import {handoffWorkflow,nodeCapability} from '../src/domain/requestFlow.ts'
import {attributeChanges,inbox,readyTurns} from '../src/domain/taskRuns.ts'
import {done,invalidate,newTask,request} from '../src/domain/workflow.ts'

const dev=defaultAgentOptions('Codex')
const advance={name:'advance_node',arguments:{summary:'已有成果'}}
function fixture(delegateEarly){
  const r=request('账单','api')
  Object.assign(r,{primaryRoot:'/api',projectRoots:['/api'],projects:['api'],brief:'账单总价'})
  const w={chats:[],requests:[r],limit:1}
  for(const [node,content] of [['product','## 目标\n含税合计\n## 验收\n小数金额正确'],['technical','## 实现\n用整数分计算\n## 验证\n负数退款']]){
    if(node==='technical')prepareDeliveryNode(r,node)
    nodeCapability(r,node).execute([{name:'write_plan',arguments:{document:node,markdown:content}},
      delegateEarly&&node==='product'?{...advance,arguments:{...advance.arguments,deliver:true}}:advance])
    assert.equal(r.tasks.some(t=>t.talk.queue?.length),false)
  }
  return {w,r}
}
function reviewed(delegateEarly=false){
  const {w,r}=fixture(delegateEarly)
  prepareDeliveryNode(r,'plan')
  nodeCapability(r,'plan').execute([
    {name:'create_tasks',arguments:{tasks:[{name:'金额',project:'api',deps:[]}]}},
    delegateEarly?advance:{...advance,arguments:{...advance.arguments,deliver:true}}
  ])
  const t=r.tasks.at(-1)
  assert.equal(t.talk.queue.shift().execute,true)
  t.changes=[{root:'/api',head:'a1',path:'sum.ts',before:'0',after:'1',status:'modified'}]
  t.phase='审查'
  reviewTask(r,t,dev)
  applyReview(r,t,t.talk.queue.shift().quality,'Codex',JSON.stringify({passed:true,summary:'小数金额正确'}))
  return {w,r,t,step:t.talk.queue.shift().quality}
}
const result={runner:'npm test',output:'2 passed',passed:true}

test('暂停期间收到通过记录，恢复后按当前版本的审查和测试记录验收',()=>{
  const {r,w,t,step}=reviewed()
  r.paused=true
  applyTests(r,t,step,result)
  assert.equal(acceptVerifiedTask(r,t),false)
  assert.equal(readyTurns(w,[]).length,0)
  assert.equal(inbox(w).length,0)
  r.paused=false
  assert.equal(readyTurns(w,[])[0].channel.queue.shift().quality.kind,'验收')
  for(const override of [{draft:[]},{talk:{...t.talk,pending:{}}},{qualityLog:[]},
    {run:{...t.run,rev:0}},{test:0},{review:0},{evidence:''}]){
    assert.equal(acceptVerifiedTask(r,{...t,...override}),false)
  }
  assert.throws(()=>nodeCapability(r,'review').execute([advance]),/验收/)
  t.changesError='磁盘变更与任务记录不一致'
  assert.deepEqual(inbox(w).map(({reason})=>reason),['待验收'])
  assert.equal(acceptVerifiedTask(r,t),true)
  assert.equal(nextDeliveryNode(r),'review')
  const entry=handoffWorkflow(r).tasks.find(task=>task.id===t.id)
  assert.equal(Object.hasOwn(entry,'changesError'),false)
  assert.equal(Object.hasOwn(entry.reviewContext,'变更待核对'),false)
  invalidate(r,t)
  assert.equal(done(t),false)
  assert.equal(nextDeliveryNode(r),undefined)
})

test('归档后录入新的任务改动，旧归档和评审失效',()=>{
  const {r,t,step}=reviewed(true)
  applyTests(r,t,step,result)
  assert.ok(acceptVerifiedTask(r,t))
  const last=newTask(r,'格式','api',[t.id],[])
  Object.assign(last,{phase:'已验收',review:1,test:1,accepted:1,run:{...t.run,at:'2099-01-01T00:00:00Z'},
    changes:[{...t.changes[0],before:'1',after:'2'}]})
  assert.equal(prepareDeliveryNode(r,'review').text,'请完成整体 CR。')
  r.reviewReport={html:'<!doctype html><h1>评审报告</h1>'}
  nodeCapability(r,'review').execute([advance])
  prepareDeliveryNode(r,'archive')
  nodeCapability(r,'archive').execute([advance])
  assert.equal(r.flow.current,null)
  assert.ok(attributeChanges(r,last,last.changes,[{...last.changes[0],after:'3'}]))
  assert.equal(r.flow.current,'review')
  assert.equal(r.flow.results.archive,undefined)
  assert.equal(r.flow.results.review,undefined)
  assert.equal(r.reviewReport,undefined)
  assert.equal(nextDeliveryNode(r),undefined)
  assert.ok(done(t))
  Object.assign(last,{phase:'已验收',review:last.rev,test:last.rev,accepted:last.rev})
  assert.equal(nextDeliveryNode(r),'review')
})
