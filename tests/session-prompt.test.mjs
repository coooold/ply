import assert from 'node:assert/strict'
import test from 'node:test'
import {sessionPrompt} from '../src/domain/sessionPrompt.ts'

test('重试保留最新完整答案，忽略动作详情和中止的回复',()=>{
  const prompt=sessionPrompt('继续',[
    {from:'我',text:'第一次提问'},
    {from:'Codex',text:'旧答案'},
    {from:'我',text:'第一次提问',retryOf:0,trace:{outcome:'done',steps:[{detail:'内部命令'}]}},
    {from:'Claude',text:'新答案'},
    {from:'我',text:'第一次提问',retryOf:0,trace:{outcome:'stopped'}},
    {from:'Claude',text:'中断的回复'}
  ])
  assert.match(prompt,/新答案/)
  assert.doesNotMatch(prompt,/旧答案|中断的回复|内部命令/)
})

test('会话提示保留有效问答的原有顺序，省略系统消息和未回答的提问',()=>{
  const prompt=sessionPrompt('接着说明',[
    {from:'我',text:'第一次提问'},
    {from:'Codex',text:'第一次回答'},
    {from:'我',text:'失败提问'},
    {from:'系统',text:'CLI 出错'},
    {from:'我',text:'第二次提问'},
    {from:'Claude',text:'第二次回答'},
    {from:'我',text:'尚未回答的提问'},
  ])
  const history=prompt.slice(prompt.indexOf('['),prompt.lastIndexOf(']')+1)
  assert.deepEqual(JSON.parse(history),[
    {question:'第一次提问',agent:'Codex',answer:'第一次回答'},
    {question:'第二次提问',agent:'Claude',answer:'第二次回答'},
  ])
  assert.ok(prompt.endsWith('本次消息\n接着说明'))
  assert.equal(sessionPrompt('第一条',[]),'第一条')
})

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
