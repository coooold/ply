import test from 'node:test'
import assert from 'node:assert/strict'
import {seed} from '../src/data/seed.ts'
import {advance, get, newTask, file, request, release, take, reject} from '../src/domain/workflow.ts'
import {planningHistory, trackPlanning} from '../src/domain/planning.ts'

function setup(){
  const w=seed(),r=request('月度账单导出','billing')
  w.requests.push(r)
  const task=newTask(r,'建立导出协议','billing',[],[file('format.js','export const separator = ","')])
  const downstream=newTask(r,'核对生成的账单','billing',[task.id],[file('check.md','核对列序和金额')],'测试')
  return {w,r,task,downstream}
}

test('任务历史保留修订前的版本和测试结果', () => {
  const {w,r,task,downstream} = setup()
  const evidence = '对照三份账单核对表头、逗号转义和记录个数'
  for (const step of ['', '', evidence, '']) advance(r,task,step)
  assert.equal(planningHistory(task).find(record => record.kind === '已验收').at, undefined)

  trackPlanning(w, () => take(r,task))
  task.draft[0]='export const separator = ";"'
  trackPlanning(w, () => release(r,task,true))
  const records = planningHistory(task)
  assert.equal(records.find(record => record.kind === '测试通过' && record.rev === 1).detail, evidence)
  assert.ok(records.some(record => record.kind === '版本失效' && record.rev === 1 && record.at))
  assert.ok(records.some(record => record.kind === '提交审查' && record.rev === 2 && record.at))
  assert.ok(!planningHistory(downstream).some(e=>e.rev===2&&e.kind==='提交审查'))

  trackPlanning(w, () => advance(r, task))
  trackPlanning(w, () => advance(r, task, '复核新版协议及客户端兼容'))
  trackPlanning(w, () => advance(r, task))
  assert.ok(planningHistory(task).some(record => record.kind === '已验收' && record.rev === 2 && record.at))
  const persisted = JSON.parse(JSON.stringify(w))
  assert.deepEqual(planningHistory(get(persisted.requests[0], task.id)), planningHistory(task))
})

test('任务切换不会生成实际记录，退回关联新版本', () => {
  const {w,r,task} = setup()
  trackPlanning(w, () => {r.selected = task.id})
  assert.equal(task.planningEvents, undefined)
  trackPlanning(w, () => advance(r, task))
  trackPlanning(w, () => reject(r, task, '需要补充分支用例'))
  const record = planningHistory(task).find(event => event.kind === '已退回')
  assert.equal(record.rev, task.rev)
  assert.equal(record.detail, '需要补充分支用例')
  assert.ok(record.at)
})
