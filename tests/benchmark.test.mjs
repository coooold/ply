import assert from 'node:assert/strict'
import {test} from 'node:test'
import {compare, introduceDefect, measuredMetrics} from '../scripts/benchmark.mjs'

test('只修改唯一的初始代码位置，保留源文件的 CRLF 换行', () => {
  const task = {file: 'src/example.ts', original: 'a\nb', broken: 'c\nd'}
  assert.equal(introduceDefect('first\r\na\r\nb\r\nlast', task), 'first\r\nc\r\nd\r\nlast')
  assert.throws(() => introduceDefect('missing', task), /唯一/u)
  assert.throws(() => introduceDefect('a\nb\na\nb', task), /唯一/u)
})

const startedAt = '2026-12-12T00:00:00Z'
const check = (passed, seconds) => ({passed, finishedAt: '2026-12-12T00:00:' + seconds + 'Z'})

test('首次验收、通过时间和重开次数由验收事件推导', () => {
  assert.deepEqual(measuredMetrics({startedAt, acceptances: []}), {
    firstPass: null, firstAcceptanceMs: null, firstSuccessMs: null, measuredReopens: null
  })
  assert.equal(measuredMetrics({startedAt, acceptances: [check(true, '04')]}).measuredReopens, null)
  assert.equal(measuredMetrics({startedAt, acceptances: [check(true, '04'), check(true, '05')]}).measuredReopens, 0)
  assert.deepEqual(measuredMetrics({startedAt, acceptances: [
    check(false, '02'), check(true, '04'), check(false, '05'), check(false, '08'), check(true, '10'), check(false, '11')
  ]}), {firstPass: false, firstAcceptanceMs: 2000, firstSuccessMs: 4000, measuredReopens: 2})
})

test('比较汇总保留未知和有效零值，人工数据按已填报的样本和货币分组', () => {
  const base = {model: 'Codex', startedAt, acceptances: [], reported: {interventions: null, cost: null}}
  const {models} = compare([
    base,
    {...base, acceptances: [check(true, '02')], reported: {interventions: 0, cost: {amount: 0, currency: 'USD'}}},
    {...base, acceptances: [check(false, '02'), check(true, '06')],
      reported: {interventions: 2, cost: {amount: 0.30, currency: 'USD'}}},
    {...base, reported: {interventions: null, cost: {amount: 1.20, currency: 'CNY'}}}
  ])
  assert.deepEqual(models[0], {
    model: 'Codex', attempts: 4, firstPassed: 1, firstChecked: 2, meanSuccessMs: 4000,
    successCount: 2, meanInterventions: 1, reportedCount: 2, measuredReopens: null, recheckedCount: 0,
    costs: [{currency: 'USD', mean: 0.15, count: 2}, {currency: 'CNY', mean: 1.20, count: 1}]
  })
})
