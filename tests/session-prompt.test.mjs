import assert from 'node:assert/strict'
import {test} from 'node:test'
import {continuationPrompt,replayReceipts} from '../src/domain/sessionPrompt.ts'

const user=(text,extra)=>({from:'我',text,...extra})
const reply=text=>({from:'Codex',text})
const receipt=text=>({from:'系统',text})
const current='\n]\n\n本次消息\n'

function replay(text){
  const start=text.indexOf('\n[')+1
  return JSON.parse(text.slice(start,text.lastIndexOf(current)+2))
}

test('重建会话时保留多步工具回执与最终回复，而不是把第一条回复当作整轮结果',()=>{
  const fresh='沿用已保存的接口。'
  const original=[
    user('为账单添加幂等键。'),reply('使用旧字段。'),
    user('为账单添加幂等键。',{retryOf:0}),reply('核对现有接口。'),
    receipt('已保存 v2 技术方案'),reply('改用 request_id。'),receipt('已更新依赖任务')
  ]
  const output=continuationPrompt(fresh,original)
  const turns=replay(output)
  assert.equal(turns.length,1)
  assert.equal(turns[0].question,original[0].text)
  assert.equal(turns[0].answer,original[5].text)
  assert.deepEqual(turns[0].events,[original[3],original[4],original[6]])
  assert.ok(output.endsWith(fresh))
})

test('长对话在 UTF-8 预算内保留首目标、中段回执及过大的最近轮次',()=>{
  const fresh='本轮新指令：'+'😀"\n'.repeat(4000)
  const goal='为账单添加幂等键。'
  const giant='😀"\n\u0000'.repeat(40000)
  const decision='仍兼容旧客户端，所有新请求必须携带幂等键。'
  const toolReceipt='产品方案 v3 已保存'
  const transcript=[user(goal),reply('收到')]
  for(let i=0;i<20;i++){
    transcript.push(user('自动轮次 '+i,{automatic:true}),reply('例行检查'))
    if(i===8)transcript.push(user(decision),receipt(toolReceipt),reply('将兼容性写入验收条件。'))
  }
  transcript.push(user('最新问题：'+giant+'补充超时配置'),reply('最新回答：'+giant+'结论：超时设为 1 秒'))
  const budget=8*1024
  const output=continuationPrompt(fresh,transcript,budget)
  const turns=replay(output)
  assert.ok(Buffer.byteLength(output.slice(0,-fresh.length))<=budget)
  assert.ok(output.endsWith(fresh))
  assert.equal(turns[0].question,goal)
  assert.ok(turns.some(turn=>turn.question===decision&&turn.events.some(event=>event.text===toolReceipt)))
  assert.match(turns.at(-1).question,/^最新问题：[\s\S]*补充超时配置$/)
  assert.match(turns.at(-1).answer,/^最新回答：[\s\S]*结论：超时设为 1 秒$/)
  assert.ok(turns.every(turn=>Object.values(turn).filter(value=>typeof value==='string').every(value=>value.isWellFormed())))
})

test('超大回执恢复副本保留调用 ID 和可解析的参数，不改写真实结果',()=>{
  const large='中文'.repeat(30000)
  const messages=[{role:'assistant',tool_calls:[{id:'save',function:{name:'write_plan',arguments:JSON.stringify({markdown:large})}}]},
    {role:'tool',tool_call_id:'save',content:large+'末尾'}]
  const restored=replayReceipts(messages)
  assert.ok(Buffer.byteLength(JSON.stringify(restored))<32*1024)
  assert.equal(restored[0].tool_calls[0].id,restored[1].tool_call_id)
  assert.doesNotThrow(()=>JSON.parse(restored[0].tool_calls[0].function.arguments))
  assert.match(restored[1].content,/末尾$/)
  assert.equal(messages[1].content,large+'末尾')
})
