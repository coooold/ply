import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {readFileSync,readdirSync} from 'node:fs'
import {nodeStage,taskStage} from '../src/domain/pstack.ts'
import {advance,file,newTask,reject,request} from '../src/domain/workflow.ts'

test('内置 SKILL.md 与指定上游提交的 Git 文件对象逐字节一致',()=>{
  const root=new URL('../skills/pstack/',import.meta.url)
  const {blobs}=JSON.parse(readFileSync(new URL('upstream.json',root),'utf8'))
  const names=readdirSync(root,{withFileTypes:true}).filter(f=>f.isDirectory()).map(f=>f.name)
  assert.deepEqual(names.sort(),Object.keys(blobs).sort())
  for(const name of names){
    const bytes=readFileSync(new URL(name+'/SKILL.md',root))
    const id=createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex')
    assert.equal(id,blobs[name],name)
  }
})

test('节点按标识选择技能，扩展节点不继承当前任务的技能',()=>{
  const r=request('评审方案','orders')
  const nodes=r.flow.definition.nodes
  nodes[0].title='代码评审'
  assert.deepEqual(nodes.map(node=>nodeStage(node.id)),['product','technical','plan','review','archive'])
  assert.equal(nodeStage('custom'),undefined)
})

test('设计按文档归属选取，送审、退回和验收随实际阶段切换',()=>{
  const r=request('导出订单','orders')
  r.tasks[0].name='技术方案设计'
  assert.deepEqual(r.tasks.map(taskStage),['product','technical'])
  const product=r.tasks[0]
  product.files[0].text='导出所选订单'
  advance(r,product)
  assert.equal(taskStage(product),'review')
  reject(r,product,'补充验收条件')
  assert.equal(taskStage(product),'product')
  const task=newTask(r,'审查历史导出记录','orders',[],[file('export.ts','export const limit=20')])
  assert.equal(taskStage(task),'develop')
  advance(r,task)
  assert.equal(taskStage(task),'review')
  reject(r,task,'缺少边界用例')
  assert.equal(taskStage(task),'develop')
  advance(r,task)
  advance(r,task)
  assert.equal(taskStage(task),'test')
  advance(r,task,'超过上限时导出 20 条')
  assert.equal(taskStage(task),'accept')
  advance(r,task)
  assert.equal(taskStage(task),'accept')
})
