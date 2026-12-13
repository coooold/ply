import test from 'node:test'
import assert from 'node:assert/strict'
import {seed} from '../src/data/seed.ts'
import {schedule, advance, affected, done, newTask, file, openTask, release, request, state, take, waiting, recordRun} from '../src/domain/workflow.ts'

function setup() {
  const w = seed(), r = request('纸质订单导出', 'orders')
  w.requests.push(r)
  const api = newTask(r, '导出格式', 'formats', [], [file('export.ts', 'export const format = 1')])
  const exporter = newTask(r, '生成文件', 'orders', [api.id], [file('render.ts', 'export function render() {}')])
  const integration = newTask(r, '联调', 'tools', [exporter.id], [file('verify.md', '核对命令行导出结果')], '测试')
  return {w, r, api, exporter, integration}
}

function verify(r,t) {
  while (!done(t)) advance(r,t,'对照样例，确认页数及订单金额与源记录一致')
}

test('确认修订使旧验收失效，沿真实依赖依次恢复', () => {
  const {w,r,api,exporter,integration} = setup()
  for (const task of [api, exporter, integration]) verify(r,task)
  take(r,api)
  api.draft[0] = 'export const format = 2'
  const before = structuredClone(w)
  assert.throws(() => release(r,api), /确认修订/)
  assert.deepEqual(w,before)
  release(r,api,true)
  assert.deepEqual(affected(r,api),[api,exporter,integration])
  assert.equal(api.phase,'审查')
  assert.equal(api.files[0].base,'export const format = 1')
  assert.equal(exporter.files[0].text,before.requests[0].tasks[3].files[0].text)
  assert.equal(r.tasks.filter(done).length,0)
  assert.equal(schedule(w).pending.length,0)
  assert.deepEqual(waiting(r,integration),[exporter])
  verify(r,api)
  assert.equal(state(r,exporter),'可执行')
  assert.equal(state(r,integration),'等待依赖')
  verify(r,exporter)
  verify(r,integration)
  assert.equal(r.tasks.filter(done).length,3)
})

test('恢复需求不解除依赖阻塞，暂停不影响另一需求', () => {
  const {w,r,api,integration} = setup()
  const another = request('创建归档','tools')
  w.requests.push(another)
  r.paused = true
  assert.throws(() => advance(r,api),/阻塞/)
  assert.equal(state(another,another.tasks[0]),'可执行')
  r.paused = false
  assert.equal(state(r,api),'可执行')
  assert.equal(state(r,integration),'等待依赖')
})

test('切换任务保留草稿，存在下游写入时阻止上游修订', () => {
  const {w,r,api,exporter} = setup()
  verify(r,api)
  take(r,exporter)
  openTask(w,0,api)
  assert.ok(exporter.draft)
  take(r,api)
  api.draft[0] += '\n// 更新说明'
  assert.throws(() => release(r,api,true),/请先交还/)
  assert.equal(api.rev,1)
  release(r,exporter)
  release(r,api,true)
  assert.equal(api.rev,2)
  assert.equal(exporter.rev,2)
})

test('绑定 Git 的任务只接受当前版本的真实运行结果', () => {
  const {r,api} = setup()
  api.root = '/workspace/formats'
  advance(r,api)
  advance(r,api)
  assert.throws(() => advance(r,api,'核对结果正确'),/测试运行器/)
  const run = {rev:api.rev, at:'2026-12-12T09:00:00Z', runner:'Node.js', passed:false, output:'有一项测试失败'}
  assert.throws(() => recordRun(r,api,{...run,rev:api.rev-1}),/版本已变化/)
  assert.equal(api.run,undefined)
  recordRun(r,api,run)
  assert.equal(api.run.output,run.output)
  assert.equal(api.phase,'测试')
  assert.equal(api.test,undefined)
  recordRun(r,api,{...run,passed:true,output:'导出格式测试通过'})
  assert.equal(api.phase,'验收')
  advance(r,api)
  assert.ok(done(api))
  take(r,api)
  api.draft[0] += '\n// 改进说明'
  release(r,api,true)
  advance(r,api)
  assert.throws(() => recordRun(r,api,{...run,passed:true}),/版本已变化/)
  assert.equal(api.phase,'测试')
})
