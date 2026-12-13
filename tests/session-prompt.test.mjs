import assert from 'node:assert/strict'
import test from 'node:test'
import {sessionPrompt} from '../src/domain/sessionPrompt.ts'

test('会话提示按 UTF-8 长度和轮数限制历史，保留本次消息',()=>{
  const history=Array.from({length:10},(_,i)=>[
    {from:'我',text:`历史提问 ${i}`},
    {from:'Codex',text:`历史回答 ${i}`},
  ]).flat()
  const prompt=sessionPrompt('继续',history)
  assert.doesNotMatch(prompt,/历史提问 [01]"/)
  assert.match(prompt,/历史提问 2"/)
  const large='问题'.repeat(5400)
  const bounded=sessionPrompt(large,history)
  assert.ok(Buffer.byteLength(bounded)<=32*1024)
  assert.match(bounded,/历史提问 9"/)
  assert.doesNotMatch(bounded,/历史提问 2"/)
  assert.ok(bounded.endsWith(large))
  const largeReply=sessionPrompt('继续',[
    ...history,
    {from:'我',text:'问题'},
    {from:'Claude',text:'长答案'.repeat(1000)},
  ])
  assert.ok(Buffer.byteLength(largeReply)<9*1024)
  assert.doesNotMatch(largeReply,/长答案/)
})
