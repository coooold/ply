import {test} from 'node:test'
import assert from 'node:assert/strict'
import {seed, upgrade} from '../src/data/seed.ts'
import {schedule, done, request, newTask, file, take, release, advance} from '../src/domain/workflow.ts'

test('收件箱引用真实待办并随确认、验收及依赖状态更新',()=>{
  const w=seed(),r=request('记录导入','records')
  w.requests.push(r)
  const t=newTask(r,'导入脚本','records',[],[file('import.js','export const version = 1')])
  const downstream=newTask(r,'核对导入量','records',[t.id],[file('verify.md','对照总列数')])
  assert.deepEqual(schedule(w).pending,[])
  take(r,t)
  assert.equal(schedule(w).pending[0].status,'人工接管')
  t.talk.pending={id:t.id,rev:t.rev,type:'discard'}
  assert.equal(schedule(w).pending[0].status,'待确认')
  assert.equal(schedule(w).pending[0].t,t)
  delete t.talk.pending
  release(r,t)
  advance(r,t)
  advance(r,t)
  advance(r,t,'对照源文件核对日期列与导入完成后的计数')
  assert.equal(schedule(w).pending[0].status,'待验收')
  assert.equal(schedule(w).rows.find(row=>row.t===downstream).status,'等待依赖')
  advance(r,t)
  assert.deepEqual(schedule(w).pending,[])
  assert.equal(schedule(w).rows.find(row=>row.t===downstream).status,'可执行')
})

test('升级标记已完成的旧人工 Git 验收，保留进度、下游任务、草稿和偏好',()=>{
  const w=seed(),r=request('记录导入','records')
  w.requests.push(r)
  w.queue=[]
  w.settings={chat:'Claude'}
  w.limit=4
  r.talk.draft='原草稿'
  const t=newTask(r,'导入脚本','records',[],[file('import.js','export const version = 1')])
  advance(r,t)
  advance(r,t)
  advance(r,t,'按两份含重名数据的输入核对导入行数')
  advance(r,t)
  const dependent=newTask(r,'登记导入记录','records',[t.id],[file('report.md','核对日期区间')])
  for (const step of ['', '', '对照导出报表核对日期区间与记录数', '']) advance(r,dependent,step)
  take(r,dependent)
  dependent.draft[0]+='\n人工补充说明'
  t.root='/workspace/records'
  upgrade(w)
  assert.equal(w.limit,4)
  assert.equal(w.settings.workspace,'本地工作区')
  assert.equal(w.settings.chat,'Claude')
  assert.equal(r.talk.draft,'原草稿')
  assert.equal(w.queue,undefined)
  assert.ok(done(t))
  assert.equal(t.rev,1)
  assert.equal(t.legacyManualAcceptance,t.rev)
  assert.equal(t.planningEvents.find(event=>event.kind==='测试通过').detail,'按两份含重名数据的输入核对导入行数')
  assert.match(t.planningEvents.find(event=>event.kind==='已验收'&&event.rev===1).detail,/历史人工验收/)
  assert.equal(dependent.rev,1)
  assert.ok(done(dependent))
  assert.match(dependent.draft[0],/人工补充说明/)
  assert.deepEqual(upgrade(structuredClone(w)),w)
  dependent.draft[0]=dependent.files[0].text
  release(r,dependent)
  take(r,t)
  t.draft[0]+='\nexport const revision = 2'
  release(r,t,true)
  assert.notEqual(t.legacyManualAcceptance,t.rev)
  assert.equal(schedule(w).rows.find(row=>row.t===dependent).status,'等待依赖')
  advance(r,t)
  assert.throws(()=>advance(r,t,'按两份输入核对行数'),/项目测试/)
})

test('升级保留尚待验收的旧人工测试证据，当前 Git 任务回到测试阶段',()=>{
  const w=seed(),r=request('记录导入','records')
  w.requests.push(r)
  const task=newTask(r,'导入脚本','records',[],[file('import.js','export const version = 1')])
  advance(r,task)
  advance(r,task)
  const evidence='核对含引号的 CSV 输入'
  advance(r,task,evidence)
  task.root='/workspace/records'
  upgrade(w)
  assert.equal(task.legacyManualAcceptance,undefined)
  assert.equal(task.phase,'测试')
  assert.equal(task.review,task.rev)
  assert.equal(task.test,undefined)
  assert.ok(task.planningEvents.some(event=>event.kind==='测试通过'&&event.detail.startsWith('历史人工测试。')&&event.detail.includes(evidence)))
  assert.deepEqual(upgrade(structuredClone(w)),w)
})

test('占位内容不能交还或提交',()=>{
  const r=request('记录导入','records'),t=r.tasks[0]
  assert.throws(()=>advance(r,t),/待补充/)
  take(r,t)
  t.draft[0]+='\n## 验收条件\n已确认'
  assert.throws(()=>release(r,t,true),/待补充/)
  assert.equal(t.phase,'设计')
  assert.ok(t.draft)
})
