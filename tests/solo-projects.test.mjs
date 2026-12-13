import test from 'node:test'
import assert from 'node:assert/strict'
import {conversationTools} from '../src/ui/conversationTools.ts'
import {parseFlowReply} from '../src/domain/requestFlow.ts'
import {seed} from '../src/data/seed.ts'
import {thread} from '../src/domain/workflow.ts'

const first={name:'服务',root:'C:/one'}
const second={name:'服务',root:'C:/two'}
test('Agent 关联本轮选择的同名项目，拒绝无效编号和已经移除的项目',async()=>{
  const w=seed(),chat={...thread(),title:'讨论'}
  w.chats.push(chat)
  w.projects=[first,second]
  const task=conversationTools(w,{channel:chat,title:chat.title,solo:chat},{},{edit:fn=>{fn();return true}})
  const call=ids=>parseFlowReply(JSON.stringify({calls:[{name:'link_projects',arguments:{ids,root:'C:/other'}}]})).calls[0]
  await assert.rejects(()=>task.execute(call([2])))
  await task.execute({name:'list_projects',arguments:{}})
  for(const ids of [[2,2],[1,3],['C:/other'],[]]){
    await assert.rejects(()=>task.execute(call(ids)))
    assert.equal(chat.projects,undefined)
  }
  w.projects=[second]
  await assert.rejects(()=>task.execute(call([1])))
  await task.execute(call([2]))
  assert.deepEqual(chat.projects,[second])
})
