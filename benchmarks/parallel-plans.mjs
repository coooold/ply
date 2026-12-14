import assert from 'node:assert/strict'
import {saveNodePlans, syncPlans} from '../src/application/planActions.ts'
import {requestPlanPath} from '../src/domain/planFiles.ts'
import {nodeCapability} from '../src/domain/requestFlow.ts'
import {request} from '../src/domain/workflow.ts'

const root = '/benchmark/orders'
const first = request('按地区导出', 'orders')
const second = request('批量下载发票', 'orders')
first.primaryRoot = second.primaryRoot = root
const firstPath = requestPlanPath(first, 'product.md').path
const secondPath = requestPlanPath(second, 'product.md').path
assert.notEqual(firstPath, secondPath)

const firstProduct = '# 按地区导出\n\n导出所选地区的订单。'
const manualProduct = '# 批量下载发票\n\n人工补充：按账期筛选后下载。'
const source = (path, text) => ({path, text, base: '', head: 'baseline', branch: 'main'})
const files = new Map([[secondPath, source(secondPath, manualProduct)]])
const writeStarted = Promise.withResolvers()
const allowWriteToFinish = Promise.withResolvers()
const updated = '# 修订的产品目标'
let delayUpdate = true
globalThis.window = {__TAURI__: {core: {async invoke(command, args) {
  assert.equal(args.root, root)
  const current = files.get(args.path)
  if (command === 'read_plan_file') return current ? {...current} : null
  assert.equal(command, 'write_plan_file')
  assert.deepEqual(args.expected, current ? {text: current.text, head: current.head} : null)
  const saved = source(args.path, args.text)
  files.set(args.path, saved)
  if (delayUpdate && args.path === secondPath && args.text === updated) {
    delayUpdate = false
    writeStarted.resolve()
    await allowWriteToFinish.promise
  }
  return {...saved}
}}}}

const edit = action => {
  action()
  return true
}
await Promise.all([syncPlans(first, edit), syncPlans(second, edit)])
assert.equal(second.tasks[0].files[0].text, manualProduct)

const runProduct = async (requirement, markdown) => {
  const calls = [
    {name: 'write_plan', arguments: {document: 'product', markdown}},
    {name: 'advance_node', arguments: {summary: '产品方案完成'}}
  ]
  const product = nodeCapability(requirement, 'product')
  await saveNodePlans(requirement, product.preview(calls), () => {})
  product.execute(calls)
}

const firstRun = runProduct(first, firstProduct)
const pausedRun = runProduct(second, updated)
await Promise.race([writeStarted.promise, pausedRun])
assert.equal(files.get(secondPath).text, updated)
await firstRun
assert.equal(first.flow.current, 'technical')
assert.equal(files.get(firstPath).text, firstProduct)
second.paused = true
allowWriteToFinish.resolve()
await assert.rejects(pausedRun, /需求已暂停/u, 'E06 暂停期间不能推进节点')
assert.equal(second.flow.current, 'product')
assert.equal(second.tasks[0].files[0].text, manualProduct)
assert.equal(files.get(secondPath).text, updated, '已完成的写入应保留')
assert.equal(files.get(firstPath).text, firstProduct)

second.paused = false
await syncPlans(second, edit)
assert.equal(second.tasks[0].files[0].text, updated)
nodeCapability(second, 'product').execute([{name: 'advance_node', arguments: {summary: '复用已保存的产品方案'}}])
assert.equal(second.flow.current, 'technical')
assert.equal(second.tasks[0].files[0].text, updated)
assert.equal(files.get(secondPath).text, updated)
assert.equal(files.get(firstPath).text, firstProduct)
