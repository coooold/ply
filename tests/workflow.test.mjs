import test from 'node:test'
import assert from 'node:assert/strict'
import {seed} from '../src/data/seed.ts'
import {schedule, advance, affected, done, newTask, file, openTask, release, reject, request, state, take, waiting, recordRun} from '../src/domain/workflow.ts'
import {search} from '../src/domain/search.ts'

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

test('暂停恢复保留依赖阻塞和另一需求的状态', () => {
  const {w,r,api,integration} = setup()
  const another = request('创建归档','tools')
  w.requests.push(another)
  r.paused = true
  assert.equal(state(r,api),'已暂停')
  assert.equal(state(another,another.tasks[0]),'可执行')
  assert.equal(state(r,integration),'等待依赖')
  assert.throws(() => advance(r,api),/阻塞/)
  r.paused = false
  assert.equal(state(r,integration),'等待依赖')
  assert.equal(state(r,api),'可执行')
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

test('独立文件的人工证据绑定当前版本，退回后需重新验证', () => {
  const {r,api} = setup()
  advance(r,api)
  advance(r,api)
  for (const evidence of ['', '通过', 'OK']) assert.throws(() => advance(r,api,evidence),/具体测试项目和结果/)
  advance(r,api,'使用 10 条记录核对导出列序和金额')
  reject(r,api,'取消订单未覆盖')
  assert.equal(api.review,undefined)
  assert.equal(api.test,undefined)
  assert.equal(api.reason,'取消订单未覆盖')
  take(r,api)
  api.draft[0] += '\n// 取消订单处理'
  release(r,api)
  assert.equal(api.rev,3)
  assert.equal(api.phase,'审查')
  assert.ok(!done(api))
})

test('文件与符号按当前需求和项目路径搜索，不绑定任务', () => {
  const {w,r,api} = setup()
  const task = newTask(r,'另一个导出接口','formats',[api.id],[file('./export.ts','export function staleRecords() {}')])
  newTask(r,'扩展导出接口','extension',[],[file('export.ts','export function exportRecords() {}')])
  r.documents = [
    {name:'formats',path:'export.ts',source:file('export.ts','// 需求内的新版本\r\nexport function savedRecords() {}')},
    {name:'formats',path:'docs/imported.ts',source:file('docs/imported.ts','export const imported = 1')}
  ]
  const other = request('另一个需求','other')
  const foreign = newTask(other,'外部任务','other',[],[file('foreign.ts','export const foreign = 0')])
  w.requests.push(other)

  assert.equal(search(w,'export.ts').filter(hit => hit.kind === '文件').length,2)
  assert.deepEqual(search(w,'exportRecords')[0].document,{name:'extension',root:undefined,path:'export.ts'})
  assert.equal(search(w,'savedRecords')[0].line,2)
  assert.equal(search(w,'imported')[0].document.path,'docs/imported.ts')
  assert.equal(search(w,'staleRecords').length,0)
  assert.equal(search(w,'foreign.ts').length,0)
  assert.equal(search(w,'外部任务').find(hit => hit.kind === '任务').id,foreign.id)
  openTask(w,0,task)
  task.draft = ['\n\nexport function draftRecords() {}']
  const draft = search(w,'draftRecords')[0]
  assert.equal(draft.line,3)
  assert.equal(draft.id,undefined)
  assert.equal(draft.document.path,'export.ts')
  assert.equal(search(w,'savedRecords').length,0)
})

test('连接的磁盘文件可用于需求文档或空工作区预览', () => {
  const {w,api} = setup()
  const project = {name:'formats',root:'/formats',paths:['export.ts','disk-only.ts']}
  api.root = project.root
  assert.equal(search(w,'export.ts',[project]).filter(hit=>hit.kind==='文件'||hit.kind==='项目文件').length,1)
  const [live] = search(w,'disk-only.ts',[project])
  assert.deepEqual(live.document,{name:'formats',root:'/formats',path:'disk-only.ts'})
  const [preview] = search(seed(),'disk-only.ts',[project])
  assert.deepEqual(preview.source,{project,path:'disk-only.ts'})
})
