import test from 'node:test'
import assert from 'node:assert/strict'
import {movePlanTask,planChildren,planChildrenByParent,removePlanTask} from '../src/domain/planTree.ts'
import {get,newTask,nextTaskId,openTask,request,waiting} from '../src/domain/workflow.ts'

const add=(r,name,deps=[])=>newTask(r,name,'web',deps,[])

test('legacy plans show only development tasks in request order',()=>{
  const r=request('交付需求','web')
  const first=add(r,'界面',[2])
  newTask(r,'验证','web',[first.id],[],'测试')
  const second=add(r,'接口',[2])
  delete r.lastTaskId
  assert.deepEqual(planChildren(r),[first,second])
  assert.equal(nextTaskId(r),second.id+1)
})

test('tree moves reorder siblings, preserve subtrees and leave dependencies intact',()=>{
  const r=request('交付需求','web')
  const a=add(r,'界面',[2]),b=add(r,'接口',[2]),c=add(r,'适配',[b.id]),d=add(r,'数据',[a.id])
  const original=[...r.tasks]
  movePlanTask(r,c,b,'inside')
  movePlanTask(r,d,c,'after')
  movePlanTask(r,b,a,'before')
  const groups=planChildrenByParent(r)
  assert.deepEqual(groups.get(undefined),[b,a])
  assert.deepEqual(groups.get(b.id),[c,d])
  assert.throws(()=>movePlanTask(r,b,d,'inside'),/子任务/)
  assert.throws(()=>movePlanTask(r,b,d,'before'),/子任务/)
  assert.deepEqual(planChildren(r),[b,a])
  assert.deepEqual(planChildren(r,b.id),[c,d])
  assert.deepEqual(r.tasks,original)
  assert.deepEqual(waiting(r,d),[a])
  movePlanTask(r,d,a,'after')
  assert.deepEqual(planChildren(r),[b,a,d])
  assert.deepEqual(planChildren(r,b.id),[c])
  const added=add(r,'日志')
  assert.deepEqual(planChildren(r),[b,a,d,added])
})

test('deletion promotes children in place and preserves stable IDs across reload',()=>{
  const r=request('交付需求','web')
  const a=add(r,'界面',[2]),b=add(r,'接口',[2]),c=add(r,'适配',[a.id,b.id]),d=add(r,'数据',[c.id])
  const parent=add(r,'核心',[2])
  movePlanTask(r,parent,a,'after')
  movePlanTask(r,c,parent,'inside')
  movePlanTask(r,d,c,'inside')
  r.selected=parent.id
  r.activeNode='plan'
  r.collapsedBranches=['plan:'+parent.id,'plan:'+b.id]
  delete r.lastTaskId
  removePlanTask(r,parent)
  assert.deepEqual(planChildren(r),[a,c,b])
  assert.deepEqual(planChildren(r,c.id),[d])
  assert.equal(r.selected,c.id)
  assert.equal(r.activeNode,'plan')
  assert.deepEqual(r.collapsedBranches,['plan:'+b.id])
  removePlanTask(r,b)
  assert.deepEqual(c.deps,[a.id])
  assert.deepEqual(waiting(r,d),[c])
  const restored=JSON.parse(JSON.stringify(r))
  assert.equal(add(restored,'日志').id,parent.id+1)
  assert.deepEqual(planChildren(restored).map(task=>task.name),['界面','适配','日志'])
  assert.deepEqual(planChildren(restored,c.id).map(task=>task.name),['数据'])
})

test('opening a task reveals its plan ancestors',()=>{
  const r=request('交付需求','web')
  const a=add(r,'界面'),b=add(r,'接口'),c=add(r,'适配'),d=add(r,'数据')
  movePlanTask(r,b,a,'inside')
  movePlanTask(r,c,b,'inside')
  r.collapsedBranches=[a,b,d].map(task=>'plan:'+task.id)
  openTask({requests:[r]},0,c)
  assert.equal(r.selected,c.id)
  assert.deepEqual(r.collapsedBranches,['plan:'+d.id])
})

test('nesting and deleting reveal the selected plan branch and preserve the design fallback',()=>{
  const r=request('交付需求','web')
  const root=add(r,'界面'),child=add(r,'接口'),leaf=add(r,'适配')
  movePlanTask(r,child,root,'inside')
  r.collapsedBranches=[root,child].map(task=>'plan:'+task.id)
  movePlanTask(r,leaf,child,'inside')
  assert.deepEqual(r.collapsedBranches,[])

  r.selected=child.id
  r.collapsedBranches=['plan:'+root.id]
  removePlanTask(r,child)
  assert.equal(r.selected,leaf.id)
  assert.deepEqual(r.collapsedBranches,[])
  removePlanTask(r,leaf)
  assert.equal(r.selected,root.id)
  removePlanTask(r,root)
  assert.equal(get(r,r.selected).kind,'设计')
  assert.deepEqual(planChildren(r),[])
})
