import assert from 'node:assert/strict'
import test from 'node:test'
import {nextDeliveryNode,prepareDeliveryNode,reviewRepairsPending} from '../src/domain/autoDelivery.ts'
import {nodeCapability,selectNode} from '../src/domain/requestFlow.ts'
import {canOpenFlowNode,done,newTask,request,taskAutoDelivery,thread} from '../src/domain/workflow.ts'

const accept=t=>Object.assign(t,{phase:'已验收',accepted:t.rev,review:t.rev,test:t.rev})
const advance={name:'advance_node',arguments:{summary:'对照验证通过，可归档'}}
function reviewed(){
  const r=request('围栏迁移','routing')
  r.primaryRoot='/worktrees/routing'
  r.projectRoots=[r.primaryRoot]
  Object.assign(r.flow,{current:'review',results:{product:'产品方案',technical:'技术方案',plan:'开发计划'}})
  const original=accept(newTask(r,'迁移查询','routing',[],[]))
  const review=r.flow.sessions.review=thread(r.talk.agent)
  review.deliveryScheduled=true
  review.nativeSession={id:'original-cr',agent:review.agent,scope:'[]'}
  review.messages.push({from:'我',text:'请做整体评审'})
  const repairs={name:'request_review_repairs',arguments:{summary:'空值返回不同，缺少回归覆盖',tasks:[{
    rootCause:'empty-receipt',severity:'P1',blocking:true,contract:'空围栏保持 PHP 回执',impact:'迁移后空消息会重试',
    name:'恢复空围栏的响应兼容性',project:'routing',deps:[original.id],
    description:'查询处理器为空时保持原回执。',acceptanceCriteria:['用空围栏报文重放并比较 PHP 和 Go 回执。']
  }]}}
  return {r,original,review,repairs}
}

test('整体审查失败只调度新修复任务，验收后原会话重新评审，未委托时不自动归档',()=>{
  const {r,original,review,repairs}=reviewed()
  const w={requests:[r]}
  const capability=nodeCapability(r,'review')
  assert.equal(JSON.parse(capability.prompt('评审').split('\n').at(-1)).reviewContext.mode,'full')
  assert.throws(()=>capability.execute([repairs,advance]),{key:'chat.flow.reviewRepairLast'})
  assert.equal(r.flow.reviewRepairs,undefined)
  capability.execute([repairs])
  const repair=r.tasks.at(-1)
  assert.equal(r.flow.current,'review')
  assert.equal(r.flow.results.review,undefined)
  assert.deepEqual(r.flow.reviewRepairs.taskIds,[repair.id])
  assert.equal(r.flow.results.plan,'开发计划')
  assert.equal(done(original),true)
  assert.deepEqual(repair.deps,[original.id])
  assert.equal(original.talk.queue,undefined)
  assert.equal(repair.talk.queue[0].execute,true)
  assert.equal(taskAutoDelivery(r,repair),true)
  assert.equal(taskAutoDelivery(r,original),false)
  assert.equal(reviewRepairsPending(r),true)
  assert.equal(canOpenFlowNode(r,'review'),false)
  assert.throws(()=>selectNode(w,r,'review'),{key:'chat.flow.tasksNotAccepted'})
  assert.equal(nextDeliveryNode(r),undefined)
  assert.throws(()=>nodeCapability(r,'review').execute([advance]),{key:'chat.flow.tasksNotAccepted'})
  accept(repair)
  assert.equal(reviewRepairsPending(r),true,'新版本验收后仍须等开发回合退出')
  repair.talk.active={turn:repair.talk.queue.shift()}
  assert.equal(canOpenFlowNode(r,'review'),false,'返修验收轮次退出前，仍不可进入整体评审')
  delete repair.talk.active
  assert.equal(nextDeliveryNode(r),'review')
  assert.equal(selectNode(w,r,'review'),review)
  const resumed=prepareDeliveryNode(r,'review')
  const context=JSON.parse(nodeCapability(r,'review').prompt(resumed.text).split('\n').at(-1)).reviewContext
  assert.equal(context.mode,'incremental')
  assert.equal(context.round,2)
  assert.deepEqual(context.previous.taskIds,[repair.id])
  assert.equal(context.previous.blockers[0].rootCause,'empty-receipt')
  assert.equal(resumed.channel,review)
  assert.equal(review.nativeSession.id,'original-cr')
  assert.deepEqual(review.messages,[{from:'我',text:'请做整体评审'}])
  assert.match(resumed.text,/复查上次评审/)
  assert.equal(nextDeliveryNode(r),undefined,'同一次返修只发起一个复审轮次')
  nodeCapability(r,'review').execute([advance])
  assert.equal(r.flow.current,'archive')
  assert.equal(r.flow.reviewRepairs,undefined)
  assert.equal(nextDeliveryNode(r),undefined,'局部修复调度不授予自动归档')
})

test('发现修复描述不完整时不创建任务，不篡改原节点状态',()=>{
  const {r,original,repairs}=reviewed()
  repairs.arguments.tasks.push({...repairs.arguments.tasks[0],name:'另一个修复',acceptanceCriteria:[]})
  assert.throws(()=>nodeCapability(r,'review').execute([repairs]),{key:'chat.flow.taskCriteria'})
  assert.equal(r.tasks.at(-1),original)
  assert.equal(r.flow.reviewRepairs,undefined)
})

test('手动整体评审创建未启动的返修任务，评审和归档都只接受当前版本',()=>{
  const {r,original,repairs}=reviewed()
  r.executionMode='manual'
  original.rev++
  assert.throws(()=>nodeCapability(r,'review').execute([advance]),{key:'chat.flow.tasksNotAccepted'})
  accept(original)
  nodeCapability(r,'review').execute([repairs])
  const repair=r.tasks.at(-1)
  assert.deepEqual(r.flow.reviewRepairs.taskIds,[repair.id])
  assert.equal(repair.talk.queue,undefined)
  assert.equal(taskAutoDelivery(r,repair),false)
  accept(repair)
  assert.equal(nextDeliveryNode(r),undefined)

  nodeCapability(r,'review').execute([advance])
  assert.equal(r.flow.current,'archive')
  repair.rev++
  assert.throws(()=>nodeCapability(r,'archive').execute([advance]),{key:'chat.flow.tasksNotAccepted'})
  assert.equal(r.flow.current,'archive')
})

test('严重度不代替阻断依据；同项目同一根因不能按样本重复开任务',()=>{
  const {r,repairs}=reviewed()
  const item=repairs.arguments.tasks[0]
  const attempt=(...items)=>nodeCapability(r,'review').execute([{...repairs,arguments:{summary:'校验入口',tasks:items}}])
  const count=r.tasks.length
  for(const changes of [{severity:'P3'},{severity:'P2',blocking:false},{blocking:'true'}])
    assert.throws(()=>attempt({...item,...changes}),{key:'chat.flow.blockersOnly'})
  assert.throws(()=>attempt({...item,contract:' '}),{key:'chat.flow.blockerEvidence'})
  assert.throws(()=>attempt(item,{...item,name:'再换一种输入'}),{key:'chat.flow.combineCauses'})
  assert.throws(()=>nodeCapability(r,'review').execute([{name:'advance_node',arguments:{summary:'还有缺陷',verdict:'failed'}}]),
    {key:'chat.flow.reviewVerdict'})
  assert.equal(r.tasks.length,count)
  assert.equal(r.flow.current,'review')
  attempt({...item,severity:'P2'})
  assert.equal(r.tasks.length,count+1)
})

test('同根因再现或已返修两轮须重新判断修法；真实阻断可继续，不能按轮数自动放行',()=>{
  const {r,repairs}=reviewed()
  const item=repairs.arguments.tasks[0]
  const submit=()=>nodeCapability(r,'review').execute([repairs])
  const finish=()=>{
    const t=r.tasks.at(-1)
    t.talk.queue=[]
    accept(t)
  }
  submit()
  finish()
  item.name='处理空数组'
  assert.throws(submit,{key:'chat.flow.reassessRepair'})
  item.reassessment='原修复只覆盖空串，合并复用既有空值判断，消除重复消费'
  submit()
  finish()
  const context=JSON.parse(nodeCapability(structuredClone(r),'review').prompt('继续').split('\n').at(-1)).reviewContext
  assert.equal(context.reassess,true)
  assert.equal(context.round,3)
  assert.equal(context.history.length,2)
  item.name='修复误重试'
  item.rootCause='retry'
  delete item.reassessment
  assert.throws(submit,{key:'chat.flow.reassessRepair'})
  assert.equal(r.flow.current,'review')
  item.reassessment='复用已有错误码映射，避免有效回执仍触发重试'
  submit()
  assert.equal(r.flow.reviewRepairs.history.length,3)
  assert.equal(r.tasks.at(-1).talk.queue[0].text,'开始开发。')
})
