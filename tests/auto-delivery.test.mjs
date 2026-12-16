import assert from 'node:assert/strict'
import test from 'node:test'
import {acceptVerifiedTask,nextDeliveryNode,prepareDeliveryNode} from '../src/domain/autoDelivery.ts'
import {applyReview,applyTests,reviewTask} from '../src/domain/automation.ts'
import {defaultAgentOptions} from '../src/domain/agents.ts'
import {handoffWorkflow,nodeCapability} from '../src/domain/requestFlow.ts'
import {createFeatureBranch} from '../src/domain/featureBranch.ts'
import {createRequirement} from '../src/domain/requirements.ts'
import {createI18n} from '../src/i18n/messages.ts'
import {seed,upgrade} from '../src/data/seed.ts'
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
  reviewTask(t,dev)
  applyReview(r,t,t.talk.queue.shift().quality,'Codex',JSON.stringify({passed:true,summary:'小数金额正确'}))
  return {w,r,t,step:t.talk.queue.shift().quality}
}
const result={runner:'npm test',output:'2 passed',passed:true}

test('分支预览使用本地日期和固定五位随机码，需求 ID 可供 Git 还原同一名称',()=>{
  const feature=createFeatureBranch(new Date(2026,0,2,0,1),'8ea12461-c641-4aa9-b59a-92c01e5a0bc9')
  assert.deepEqual(feature,{id:'8ea12461-c641-8aa9-b59a-9260102a0bc9',branch:'ply-feature/260102-a0bc9'})
})

test('新建需求按所选执行方式启动首节点，手动模式保留待启动的需求原文',()=>{
  const brief='账单精度\n处理负数退款'
  for(const [mode,sendsBrief,autoDeliver] of [['auto',true,true],['manual',false,undefined],[undefined,true,undefined]]){
    const w=seed()
    const r=createRequirement(w,brief,[],undefined,undefined,mode)
    const label=mode??'旧调用'
    const restored=upgrade(structuredClone(w)).requests.at(-1)
    assert.equal(restored.executionMode,mode,label)
    if(mode==='manual'){
      assert.equal(restored.flow.sessions.product.queue?.length??0,0)
      assert.equal(prepareDeliveryNode(restored,'product').text,brief)
    }
    assert.equal(r.autoDeliver,autoDeliver,label)
    assert.equal(r.brief,brief,label)
    assert.equal(r.activeNode,'product',label)
    assert.deepEqual((r.flow.sessions.product.queue??[]).map(turn=>turn.text),sendsBrief?[brief]:[],label)
  }
})

test('a planning handoff waits for a user draft and is not enqueued a second time after restart',()=>{
  const w=seed()
  const r=createRequirement(w,'账单精度',[])
  assert.equal(nextDeliveryNode(r),undefined)
  const first=r.flow.sessions.product
  assert.deepEqual(first.queue.map(turn=>turn.text),['账单精度'])
  first.queue=[]
  nodeCapability(r,'product').execute([
    {name:'write_plan',arguments:{document:'product',markdown:'## 目标\n小数金额正确'}},advance
  ])
  assert.equal(nextDeliveryNode(r),'technical')
  const {channel,text}=prepareDeliveryNode(r,'technical')
  assert.equal(text,'请根据已保存的产品方案完成技术方案设计。')
  assert.equal(nextDeliveryNode(structuredClone(r)),undefined)
  // The user can add a draft at the next reached node before auto-scheduling.
  delete channel.deliveryScheduled
  channel.draft='先核对退款行为'
  assert.equal(nextDeliveryNode(r),undefined)
  channel.draft=''
  r.paused=true
  assert.equal(nextDeliveryNode(r),undefined)
  r.paused=false
  assert.equal(nextDeliveryNode(r),'technical')
})

test('自定义前置节点沿用相同的会话接力，不把节点约定当成用户消息',()=>{
  const w=seed()
  const r=createRequirement(w,'账单精度',[],undefined,{id:'custom',nodes:[
    {id:'intake',title:'核对范围',instruction:'理解账单需求。'},
    {id:'design',title:'财务口径',instruction:'用业务约定检查税前与税后金额。'},
    {id:'plan',title:'拆解计划',instruction:'核对计划。'},
    {id:'deploy',title:'上线',instruction:'推进交付。'}
  ]})
  assert.deepEqual(r.flow.sessions.intake.queue.map(turn=>turn.text),['账单精度'])
  r.flow.sessions.intake.queue=[]
  nodeCapability(r,'intake').execute([advance])
  assert.equal(nextDeliveryNode(r),'design')
  const en=createI18n('en-US').t
  assert.equal(prepareDeliveryNode(r,'design',en).text,'Please complete "财务口径".')
  assert.equal(prepareDeliveryNode(r,'design',undefined,true).text,'请继续「财务口径」。')
  assert.equal(nextDeliveryNode(r),undefined)
  nodeCapability(r,'design').execute([advance])
  assert.equal(nextDeliveryNode(r),'plan')
  nodeCapability(r,'plan').execute([advance])
  assert.equal(nextDeliveryNode(r),undefined,'自动接力到计划为止；没有授权不开展后续交付')
})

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
  assert.equal(prepareDeliveryNode(r,'review').text,'请根据方案和验收记录完成本需求的代码评审。')
  r.reviewReport={html:'<!doctype html><h1>评审报告</h1>'}
  nodeCapability(r,'review').execute([advance])
  assert.equal(nextDeliveryNode(r),'archive')
  assert.equal(prepareDeliveryNode(r,'archive').text,'请核对交付结果并归档本需求。')
  const archive=nodeCapability(r,'archive')
  const schema=JSON.parse(archive.prompt('归档').split('\n').at(-1)).tools.find(t=>t.function.name==='advance_node')
  assert.deepEqual(schema.function.parameters.properties.knowledge.items.properties.project.enum,['api'])
  const note={project:'api',markdown:'## 退款舍入\n负数分摊不能截断，见 refund.test.ts'}
  const submit=knowledge=>archive.execute([{...advance,arguments:{...advance.arguments,knowledge}}])
  assert.throws(()=>submit([{...note,project:'other'}]),{key:'chat.flow.invalidCalls'})
  assert.equal(r.flow.current,'archive')
  assert.ok(submit([note])[0].result.includes('/api/docs/ply/knowledge/'+r.id+'.md'))
  assert.equal(r.flow.current,null)
  assert.ok(attributeChanges(r,last,last.changes,[{...last.changes[0],after:'3'}]))
  assert.equal(r.flow.current,'review')
  assert.equal(r.flow.results.archive,undefined)
  assert.equal(r.flow.results.review,undefined)
  assert.equal(r.flow.reviewVerdict,undefined)
  assert.equal(r.reviewReport,undefined)
  assert.equal(nextDeliveryNode(r),undefined)
  assert.ok(done(t))
  Object.assign(last,{phase:'已验收',review:last.rev,test:last.rev,accepted:last.rev})
  assert.equal(nextDeliveryNode(r),'review')
})
