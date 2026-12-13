import assert from 'node:assert/strict'
import {saveNodePlans, syncPlans} from '../src/application/planActions.ts'
import {requestPlanPath} from '../src/domain/planFiles.ts'
import {nodeCapability} from '../src/domain/requestFlow.ts'
import {request} from '../src/domain/workflow.ts'

const root = '/benchmark/orders'
const first = request('按地区导出', 'orders')
const second = request('批量下载发票', 'orders', undefined, '人工补充')
first.primaryRoot = second.primaryRoot = root
const firstPath = requestPlanPath(first, 'product.md').path
const secondPath = requestPlanPath(second, 'product.md').path
assert.notEqual(firstPath, secondPath)

const files = new Map()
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
  const saved = {path: args.path, text: args.text, base: '', head: 'baseline', branch: 'main'}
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
const firstProduct = files.get(firstPath).text
const manualProduct = files.get(secondPath).text
assert.match(firstProduct, /按地区导出/u)
assert.match(manualProduct, /人工补充/u)

const calls = [
  {name: 'write_plan', arguments: {document: 'product', markdown: updated}},
  {name: 'advance_node', arguments: {summary: '产品方案完成'}}
]
const runProduct = () => {
  const product = nodeCapability(second, 'product')
  return saveNodePlans(second, () => product.preview(calls), () => product.execute(calls))
}

const pausedRun = runProduct()
await Promise.race([writeStarted.promise, pausedRun])
assert.equal(files.get(secondPath).text, updated)
second.paused = true
allowWriteToFinish.resolve()
await assert.rejects(pausedRun, /需求已暂停/u)
assert.equal(second.flow.current, 'product')
assert.equal(second.tasks[0].files[0].text, manualProduct)
assert.equal(files.get(secondPath).text, manualProduct, 'E06 暂停后应恢复人工补充的方案')
assert.equal(files.get(firstPath).text, firstProduct)

second.paused = false
await runProduct()
assert.equal(second.flow.current, 'technical')
assert.equal(second.tasks[0].files[0].text, updated)
assert.equal(files.get(secondPath).text, updated)
assert.equal(files.get(firstPath).text, firstProduct)
