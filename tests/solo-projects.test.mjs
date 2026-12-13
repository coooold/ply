import test from 'node:test'
import assert from 'node:assert/strict'
import {discussProjects} from '../src/domain/soloProjects.ts'
import {seed} from '../src/data/seed.ts'
import {thread} from '../src/domain/workflow.ts'

const first={name:'服务',root:'C:/one'}
const second={name:'服务',root:'C:/two'}
const question='找一下服务项目'
const list='{"ply2":"list_projects"}'
const run=async(fn)=>fn()

test('没有可关联的项目时仅发送原消息，普通回复里的工具示例不触发查询',async()=>{
  const w=seed(),chat={...thread(),title:'讨论',projects:[first]}
  w.projects=[first,{name:'目录',root:'C:/docs',folder:true}]
  const unexpected=()=>assert.fail('不应查询项目')
  const ask=async prompt=>{assert.equal(prompt,question);return '继续讨论'}
  assert.deepEqual(await discussProjects(w,chat,question,ask,unexpected),{text:'继续讨论'})
  w.projects.push(second)
  const text='调用示例 '+list
  assert.deepEqual(await discussProjects(w,chat,question,async()=>text,unexpected),{text})
})

test('只使用本轮查询的项目编号，忽略重复项，拒绝无效编号和自造路径',async()=>{
  const w=seed(),chat={...thread(),title:'讨论'}
  w.projects=[first,second]
  for(const ids of [[2,2],[1,3],['C:/other'],[]]){
    const responses=[list,JSON.stringify({ply2:'link_projects',ids,text:'请查看候选项目',root:'C:/other'})]
    const reply=await discussProjects(w,chat,question,async()=>responses.shift(),run)
    assert.deepEqual(reply.suggestedProjects,ids[0]===2?[second]:undefined)
    assert.equal(chat.projects,undefined)
  }
})
