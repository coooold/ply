import test from 'node:test'
import assert from 'node:assert/strict'
import {taskStage} from '../src/domain/pstack.ts'
import {advance,file,newTask,reject,request} from '../src/domain/workflow.ts'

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
