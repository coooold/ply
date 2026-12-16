import test from 'node:test'
import assert from 'node:assert/strict'
import {nodeCapability,parseFlowReply,toolResponse} from '../src/domain/requestFlow.ts'
import {request} from '../src/domain/workflow.ts'

const advance={name:'advance_node',arguments:{summary:'方案已就绪'}}
const write={name:'write_plan',arguments:{document:'product',markdown:'# 商品查询'}}
const read={name:'read_task',arguments:{id:1}}

test('节点提示词在工作流变化前保持相同的工具前缀',()=>{
  const r=request('商品查询','web')
  const before=nodeCapability(r,'product').prompt('初版')
  r.tasks[0].files[0].text='已修订的方案草稿'
  const after=nodeCapability(r,'product').prompt('修改初版')
  const stablePrefix=before.split(',"workflow":')[0]
  assert.match(stablePrefix,/"name":"read_task"/)
  assert.equal(after.split(',"workflow":')[0],stablePrefix)
  const payload=JSON.parse(after.split('\n').at(-1))
  assert.equal(payload.workflow.tasks[0].files[0].text,'已修订的方案草稿')
  assert.deepEqual(payload.messages,[{role:'user',content:'修改初版'}])
})

test('节点已续接时只发本轮新增消息并沿用工具调用 ID',()=>{
  const r=request('商品查询','web')
  const receipts=toolResponse('',[{...read,id:'read-design'}],['当前方案'])
  const prompt=nodeCapability(r,'product').prompt('读取设计任务',receipts,undefined,true)
  const payload=JSON.parse(prompt.split('\n').at(-1))
  assert.deepEqual(payload,{messages:receipts})
  assert.equal(payload.messages[1].tool_call_id,'read-design')
})

test('已暂停、跳步、重复、过期和格式错误的调用不会推进节点或覆盖方案',()=>{
  const r=request('商品查询','web')
  // Make the future node's document valid so only the node order blocks its submission.
  r.tasks[1].files[0].text='# 技术方案\n\n复用商品查询接口。'
  const original=structuredClone(r)
  const current=nodeCapability(r,'product')
  assert.throws(()=>nodeCapability(r,'technical').execute([advance]),/当前流程节点/)
  assert.throws(()=>current.execute([advance,advance]),/最后/)
  assert.throws(()=>current.execute([write,{...advance,arguments:{}}]),/摘要/)
  assert.throws(()=>current.execute([{...write,arguments:{...write.arguments,document:'technical'}},advance]),/不一致/)
  assert.throws(()=>current.execute([write,{name:'missing',arguments:{}}]),/没有工具/)
  assert.deepEqual(r,original)
  r.paused=true
  assert.throws(()=>current.execute([advance]),/暂停/)
  r.paused=false
  r.tasks[0].files[0].text='人工刚刚保存'
  assert.throws(()=>current.execute([write,advance]),/已更新/)
  assert.equal(r.tasks[0].files[0].text,'人工刚刚保存')
  assert.equal(r.flow.current,'product')
  const result=nodeCapability(r,'product').execute([read])
  assert.equal(JSON.parse(result[0].result).files[0].text,'人工刚刚保存')
  nodeCapability(r,'product').execute([write,advance])
  assert.equal(r.flow.current,'technical')
  nodeCapability(r,'technical').execute([advance])
  assert.equal(r.flow.current,'plan')
})

test('节点工具只恢复最后一个调用缺少的外层括号，参数残缺时仍拒绝整批',()=>{
  const reply='{"role":"assistant","content":null,"tool_calls":[{"id":"a","type":"function","function":{"name":"advance_node","arguments":{"summary":"方案已就绪","deliver":true}}]}'
  assert.deepEqual(parseFlowReply(reply).calls,[{...advance,id:'a',arguments:{summary:'方案已就绪',deliver:true}}])
  assert.throws(()=>parseFlowReply(reply.replace('true}}','true}')))
  assert.throws(()=>parseFlowReply(reply.slice(0,-2)))
})
