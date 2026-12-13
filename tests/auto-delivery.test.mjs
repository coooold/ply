import assert from 'node:assert/strict'
import test from 'node:test'
import {acceptVerifiedTask,nextDeliveryNode,prepareDeliveryNode} from '../src/domain/autoDelivery.ts'
import {applyReview,applyTests,matchesVersion,repaired,reviewTask} from '../src/domain/automation.ts'
import {defaultAgentOptions} from '../src/domain/agents.ts'
import {nodeCapability} from '../src/domain/requestFlow.ts'
import {fillPlans} from '../src/domain/requirements.ts'
import {inbox,readyTurns} from '../src/domain/taskRuns.ts'
import {done,invalidate,newTask,request} from '../src/domain/workflow.ts'

const dev=defaultAgentOptions('Codex')
const advance={name:'advance_node',arguments:{summary:'已有成果'}}
function fixture(){
  const r=request('账单','api')
  Object.assign(r,{primaryRoot:'/api',projectRoots:['/api'],projects:['api'],needsPlan:true,brief:'账单总价',autoDeliver:true})
  const w={chats:[],requests:[r],limit:1}
  fillPlans(w,r,{title:'账单',goal:'含税合计',criteria:['小数金额正确'],implementation:'用整数分计算',verification:['负数退款']})
  return {w,r}
}
function reviewed(){
  const {w,r}=fixture()
  prepareDeliveryNode(r,'plan')
  const t=newTask(r,'金额','api',[],[])
  nodeCapability(r,'plan').execute([advance])
  t.changes=[{root:'/api',head:'a1',path:'sum.ts',before:'0',after:'1',status:'modified'}]
  t.phase='审查'
  reviewTask(r,t,dev)
  applyReview(r,t,t.talk.queue.shift().quality,'Codex',JSON.stringify({passed:true,summary:'小数金额正确'}))
  return {w,r,t,step:t.talk.queue.shift().quality}
}
const result={runner:'npm test',output:'2 passed',passed:true}

test('自动交付复用已落盘方案，不隐式改变普通需求，也不把设计节点伪造成已验收任务',()=>{
  const {r}=fixture()
  delete r.autoDeliver
  assert.equal(nextDeliveryNode(r),undefined)
  r.autoDeliver=true
  assert.equal(nextDeliveryNode(r),'plan')
  const {channel}=prepareDeliveryNode(r,'plan')
  assert.equal(r.flow.current,'plan')
  assert.match(r.flow.results.product,/小数金额正确/)
  assert.match(r.flow.results.technical,/负数退款/)
  assert.equal(r.tasks.some(done),false)
  assert.throws(()=>nodeCapability(r,'plan').execute([advance]),/开发任务/)
  assert.throws(()=>nodeCapability(r,'plan').execute([{name:'create_tasks',arguments:{tasks:[{name:'合计',project:'api',deps:[2]}]}}]),/设计|方案/)
  channel.queue=[{text:'请拆分'}]
  assert.equal(nextDeliveryNode(r),undefined)
  channel.queue=[]
  channel.awaitingReply='折扣怎么计算？'
  assert.equal(nextDeliveryNode(r),undefined)
})

test('暂停期间收到通过记录，恢复后先核对版本，审查、测试和代码必须属于同一版',()=>{
  const {r,w,t,step}=reviewed()
  r.paused=true
  applyTests(r,t,step,result)
  assert.equal(acceptVerifiedTask(r,t),false)
  assert.equal(readyTurns(w,[]).length,0)
  assert.equal(inbox(w).length,0)
  r.paused=false
  assert.equal(readyTurns(w,[])[0].channel.queue.shift().quality.kind,'验收')
  assert.equal(matchesVersion(t,[{...t.changes[0],head:'external'}]),false)
  for(const override of [{draft:[]},{talk:{...t.talk,pending:{}}},{changesError:'分支已变化'},{qualityLog:[]},
    {run:{...t.run,rev:0}},{test:0},{review:0},{evidence:''}]){
    assert.equal(acceptVerifiedTask(r,{...t,...override}),false)
  }
  assert.throws(()=>nodeCapability(r,'review').execute([advance]),/验收/)
  assert.equal(acceptVerifiedTask(r,t),true)
  assert.equal(nextDeliveryNode(r),'review')
  invalidate(r,t)
  assert.equal(done(t),false)
  assert.equal(nextDeliveryNode(r),undefined)
})

test('自动交付遇到缺失测试时尝试补足，未产生改动即停下并只留一条待办',()=>{
  const {r,w,t,step}=reviewed()
  applyTests(r,t,step,{runner:'项目测试',output:'未找到可运行的项目测试',unavailable:true,passed:false})
  assert.equal(t.talk.queue.length,1)
  assert.equal(inbox(w).length,0)
  const turn=t.talk.queue.shift()
  assert.match(turn.text,/未找到可运行的项目测试/)
  assert.equal(turn.quality.kind,'修复')
  repaired(r,t,turn.quality,'缺少运行环境',false)
  assert.equal(t.talk.queue.length,0)
  assert.match(t.reason,/没有文件变化/)
  assert.equal(inbox(w).length,1)
  assert.equal(nextDeliveryNode(r),undefined)
  assert.equal(done(t),false)
})

test('最终评审后又有修改，旧归档和评审失效，同一文件按最后验收的版本核对',async()=>{
  const {staleDeliveryFile}=await import('../src/domain/autoDelivery.ts')
  const {r,t,step}=reviewed()
  applyTests(r,t,step,result)
  assert.ok(acceptVerifiedTask(r,t))
  const last=newTask(r,'格式','api',[t.id],[])
  Object.assign(last,{phase:'已验收',review:1,test:1,accepted:1,run:{...t.run,at:'2099-01-01T00:00:00Z'},
    changes:[{...t.changes[0],before:'1',after:'2'}]})
  assert.equal(staleDeliveryFile(r,last.changes),undefined)
  assert.equal(staleDeliveryFile(r,[{...last.changes[0],after:'3'}]).task,last)
  assert.equal(staleDeliveryFile(r,[]).path,'sum.ts')
  prepareDeliveryNode(r,'review')
  nodeCapability(r,'review').execute([advance])
  prepareDeliveryNode(r,'archive')
  nodeCapability(r,'archive').execute([advance])
  assert.equal(r.flow.current,null)
  invalidate(r,last)
  assert.equal(r.flow.current,'review')
  assert.equal(r.flow.results.archive,undefined)
  assert.equal(r.flow.results.review,undefined)
  assert.equal(nextDeliveryNode(r),undefined)
  assert.ok(done(t))
  Object.assign(last,{phase:'已验收',review:last.rev,test:last.rev,accepted:last.rev})
  assert.equal(nextDeliveryNode(r),'review')
})

test('修改设计文档会使自动交付的旧验收及归档失效，不把方案添加为执行依赖',async()=>{
  const {updatePlanDocument}=await import('../src/domain/planChanges.ts')
  const {r,t,step}=reviewed()
  applyTests(r,t,step,result)
  assert.ok(acceptVerifiedTask(r,t))
  nodeCapability(r,'review').execute([advance])
  nodeCapability(r,'archive').execute([advance])
  updatePlanDocument(r,r.tasks[0],r.tasks[0].files[0],'支持新的税率')
  assert.deepEqual(t.deps,[])
  assert.equal(done(t),false)
  assert.equal(t.accepted,undefined)
  assert.equal(r.flow.current,'review')
  assert.equal(r.flow.results.archive,undefined)
})

test('已提交的任务文件仍核对当前 HEAD 和未提交编辑',async()=>{
  const {staleDeliveryFile}=await import('../src/domain/autoDelivery.ts')
  const {r,t,step}=reviewed()
  applyTests(r,t,step,result)
  assert.ok(acceptVerifiedTask(r,t))
  t.changes[0].commit='tested'
  const heads=new Map([['/api','tested']])
  assert.equal(staleDeliveryFile(r,[],heads),undefined)
  assert.equal(staleDeliveryFile(r,[{...t.changes[0],after:'new'}],heads).task,t)
  assert.equal(staleDeliveryFile(r,[],new Map([['/api','other']])).task,t)
})
