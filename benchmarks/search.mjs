import assert from 'node:assert/strict'
import {performance} from 'node:perf_hooks'
import {ContentIndex} from '../src/domain/searchContent.ts'

const index = new ContentIndex()
const batchSize = 250
const batches = 20
const marker = 'order-export'
const options = {category: '文本', value: marker, scope: 'root:/benchmark', limit: 40}
let reads = 0
const start = performance.now()

for (let batch = 0; batch < batches; batch++) {
  const files = Array.from({length: batchSize}, (_, offset) => {
    const id = batch * batchSize + offset
    return {
      document: {root: '/benchmark', name: 'orders', path: 'src/order-' + id + '.ts'},
      current: id === batches * batchSize - 1,
      get text() {
        reads++
        return '// 订单导出\nexport const action = "' + marker + '"\n'
      }
    }
  })
  const {results} = index.handle({id: batch, options, files})
  assert.equal(results.total, (batch + 1) * batchSize)
  assert.equal(results.hits.length, options.limit)
}

const {results} = index.handle({id: batches, options})
assert.equal(results.hits[0].document.path, 'src/order-4999.ts')
assert.equal(results.hits[0].line, 2)
console.log('E05 搜索 5,000 个文件与 20 批增量的实测耗时 ' + Math.round(performance.now() - start) + ' 毫秒，读取文本 ' + reads + ' 次')
assert.ok(reads <= batches * batchSize, 'E05 同一查询不应重复扫描已完成的批次')
