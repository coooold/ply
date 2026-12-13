import test from 'node:test'
import assert from 'node:assert/strict'
import {applyReview,applyTests,contractImpact,guidance,matchesVersion,reviewTask,setContract} from '../src/domain/automation.ts'
import {defaultAgentOptions} from '../src/domain/agents.ts'
import {request,newTask,invalidate,done,advance} from '../src/domain/workflow.ts'
import {readyTurns,inbox} from '../src/domain/taskRuns.ts'

function setup(){
  const r=request('订单合计','api')
  r.projects=['api','web']
  r.projectRoots=['/api','/web']
  const t=newTask(r,'接口','api',[],[])
  const consumer=newTask(r,'结算页','web',[],[])
  const w={requests:[r],chats:[],limit:1,knowledge:{'/api':'金额为分','/web':'数字格式'}}
  t.scopedProject=true
  t.phase='审查'
  t.changes=[{root:'/api',path:'sum.ts',after:'v2',before:'v1',status:'modified'}]
  reviewTask(r,t,defaultAgentOptions('Codex'))
  return {r,t,consumer,w}
}
test('独立审查缺少结论时保留人工入口，暂停后不会继续运行已安排的测试',()=>{
  const {r,t,w}=setup()
  const step=t.talk.queue.shift().quality
  applyReview(r,t,step,'Codex','看起来没问题')
  assert.equal(t.review,undefined)
  assert.equal(inbox(w)[0].reason,'待审查')
  r.paused=true
  applyReview(r,t,step,'Codex','{"passed":true,"summary":"核对过金额计算"}')
  assert.equal(t.phase,'测试')
  assert.equal(readyTurns(w,[]).length,0)
  r.paused=false
  assert.equal(readyTurns(w,[]).length,1)
  const check=t.talk.queue[0].quality
  invalidate(r,t)
  assert.equal(t.talk.queue.length,0)
  applyTests(r,t,check,{passed:true,runner:'npm test',output:'ok'})
  assert.equal(t.test,undefined)
  assert.equal(t.phase,'开发')
})
test('没有可运行测试时保留待测试，真实失败用完修复次数后进入收件箱',()=>{
  const {r,t,w}=setup()
  const review=t.talk.queue.shift().quality
  applyReview(r,t,review,'Claude','{"passed":true,"summary":"接口兼容"}')
  const step=t.talk.queue.shift().quality
  applyTests(r,t,step,{unavailable:true,runner:'',passed:false,output:'没有测试'})
  assert.equal(t.run,undefined)
  assert.equal(inbox(w)[0].reason,'待测试')
  applyTests(r,t,{...step,attempt:2},{runner:'npm test',passed:false,output:'expected 13'})
  assert.equal(t.talk.queue.length,0)
  assert.equal(t.test,undefined)
  assert.equal(inbox(w)[0].reason,'测试失败')
  assert.equal(matchesVersion(t,[{...t.changes[0],after:'外部版本'}]),false)
})
test('预览和拒绝循环依赖均不改动数据，确认接口修订使整条依赖链的旧验收失效',()=>{
  const {r,t,w,consumer}=setup()
  t.talk.queue=[]
  const leaf=newTask(r,'验算','web',[consumer.id],[])
  const contract={name:'合计',provider:t.id,consumers:[consumer.id],text:'含税金额'}
  const before=structuredClone(r)
  assert.deepEqual(contractImpact(r,contract).map(x=>x.id),[t.id,consumer.id,leaf.id])
  assert.deepEqual(r,before)
  setContract(r,contract)
  assert.match(guidance(w,r,t),/含税金额/)
  assert.doesNotMatch(guidance(w,r,t),/数字格式/)
  for(const item of [t,consumer,leaf]){
    item.result='实现完成'
    advance(r,item);advance(r,item);advance(r,item,'示例订单数值正确');advance(r,item)
    assert.ok(done(item))
  }
  const accepted=structuredClone(r)
  assert.throws(()=>setContract(r,{...contract,provider:leaf.id,consumers:[t.id]}),/循环/)
  assert.deepEqual(r,accepted)
  setContract(r,{...contract,text:'含税金额与折扣'})
  for(const item of [t,consumer,leaf]){
    assert.equal(item.accepted,undefined)
    assert.equal(item.test,undefined)
    assert.equal(item.review,undefined)
  }
})
