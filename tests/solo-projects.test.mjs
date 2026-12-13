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
