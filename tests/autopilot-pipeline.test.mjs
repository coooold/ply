import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fork } from '../scripts/autopilot/git.mjs'
import { jobPath, readJob } from '../scripts/autopilot/job.mjs'
import { execute } from '../scripts/autopilot/pipeline.mjs'

const request = '将状态变更为已验收并可正式交付。'
const source = 'status.mjs'
const proofPath = 'tests/independent-status.test.mjs'
const proofCode = `import assert from 'node:assert/strict'
import { test } from 'node:test'
import { status } from '../status.mjs'

test('status reports acceptance', () => assert.match(status, /^accepted /))
`
const baseline = "export const status = 'baseline'\n"
const developed = "export const status = 'accepted preview'\n"
const repaired = "export const status = 'accepted ready'\n"

function judgment(findings = []) {
  return {
    verdict: findings.length ? 'repair' : 'pass',
    summary: '核对状态及验收证据',
    criteria: [{ id: 1, met: !findings.length, evidence: source }],
    findings,
  }
}

function runProof(cwd, path) {
  const env = { ...process.env }
  delete env.NODE_TEST_CONTEXT
  const result = spawnSync(process.execPath, ['--test', '--test-reporter=tap', path], {
    cwd, env, encoding: 'utf8', windowsHide: true,
  })
  if (result.error) throw result.error
  return { ok: result.status === 0, code: result.status, timedOut: false, phase: 'test', output: result.stdout + result.stderr }
}

function fixture(t, { review = () => judgment(), accept = () => judgment(), deliver = () => ({ ok: true, runId: 'release' }) } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'ply2 autopilot pipeline '))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', windowsHide: true }).trim()
  git('init', '--quiet', '--template=')
  git('config', 'core.autocrlf', 'false')
  writeFileSync(join(root, '.gitignore'), '.cache/\n')
  writeFileSync(join(root, source), baseline)
  mkdirSync(join(root, 'tests'))
  writeFileSync(join(root, 'tests', 'fixture.txt'), 'fixture\n')
  git('add', '.')
  git('-c', 'user.name=Ply2 Test', '-c', 'user.email=test@example.invalid', 'commit', '--quiet', '--no-gpg-sign', '-m', 'Fixture')

  const calls = []
  const run = {
    before(job, base, proof) {
      calls.push({ name: 'baseline', commit: base.commit })
      const cwd = job.temp('test-baseline')
      fork(base.cwd, cwd)
      writeFileSync(join(cwd, proof.path), proof.code)
      return runProof(cwd, proof.path)
    },
    verify(job, candidate) {
      calls.push({ name: 'verify', commit: candidate.commit })
      const proof = runProof(candidate.cwd, candidate.test)
      return { ok: proof.ok, proof, check: { ok: true } }
    },
    deliver(job, candidate) {
      calls.push({ name: 'deliver', commit: candidate.commit })
      return deliver(job, candidate)
    },
  }

  function invoke({ role, prompt, cwd }) {
    const commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd, encoding: 'utf8', windowsHide: true }).trim()
    const contents = readFileSync(join(cwd, source), 'utf8')
    calls.push({ name: role, prompt, commit, contents })
    switch (role) {
      case 'plan':
        return { summary: request, baseline: 'regression', criteria: [request],
          tasks: [{ wave: 1, goal: request, files: [source] }], testFiles: [source] }
      case 'test':
        return { summary: '执行独立回归', path: proofPath, code: proofCode }
      case 'develop':
      case 'repair':
        return { summary: request, edits: [{ path: source, before: contents, after: role === 'develop' ? developed : repaired }] }
      case 'review':
        return review({ contents, commit, prompt })
      case 'accept':
        return accept({ contents, commit, prompt })
      default:
        assert.fail(`Unexpected role ${role}`)
    }
  }

  function finish(job, base, candidate, result) {
    calls.push({ name: 'finish', commit: candidate.commit })
    const output = join(job.dir, result.runId + '.txt')
    writeFileSync(output, readFileSync(join(candidate.cwd, source)))
    return output
  }

  function stored() {
    const ids = readdirSync(join(root, '.cache', 'auto'))
    assert.equal(ids.length, 1)
    return readJob(root, ids[0])
  }

  return {
    root, calls, stored,
    names: () => calls.map(call => call.name),
    execute: options => execute(root, { request, invoke, run, finish, ...options }),
  }
}

test('acceptance findings trigger repair and re-verification before delivery', async t => {
  const work = fixture(t, {
    accept: ({ contents }) => judgment(contents === developed ? ['status.mjs 仍显示预览状态'] : []),
  })
  const state = await work.execute({ maxRounds: 2 })
  assert.equal(state.status, 'delivered')
  assert.equal(state.rounds[0].baseline.ok, false)
  assert.equal(state.rounds[0].baseline.code, 1)
  assert.match(state.rounds[0].baseline.output, /AssertionError|ERR_ASSERTION/)
  assert.equal(state.rounds[0].verified.proof.ok, true)
  assert.equal(state.rounds[0].review.result.verdict, 'pass')
  assert.equal(state.rounds[0].acceptance.result.verdict, 'repair')
  assert.equal(state.rounds[0].failed, true)
  assert.equal(state.rounds[0].delivery, undefined)
  assert.notEqual(state.rounds[1].commit, state.rounds[0].commit)
  assert.equal(state.rounds[1].acceptance.commit, state.rounds[1].commit)
  assert.equal(readFileSync(state.output, 'utf8'), repaired)
  assert.match(work.calls.find(call => call.name === 'repair').prompt, /仍显示预览状态/)
  assert.deepEqual(work.names(), [
    'plan', 'test', 'develop', 'baseline', 'verify', 'review', 'accept',
    'repair', 'verify', 'review', 'accept', 'deliver', 'finish',
  ])
})

test('independent review blocks acceptance and packaging despite a passing proof', async t => {
  const work = fixture(t, { review: () => judgment(['status.mjs 审查缺陷']) })
  await assert.rejects(work.execute({ maxRounds: 1 }), /连续 1 轮未通过/)
  const state = work.stored()
  assert.equal(state.status, 'blocked')
  assert.equal(state.rounds[0].verified.ok, true)
  assert.equal(state.rounds[0].review.result.verdict, 'repair')
  assert.equal(state.rounds[0].acceptance, undefined)
  assert.equal(state.rounds[0].delivery, undefined)
  assert.equal(readFileSync(join(work.root, source), 'utf8'), baseline)
  assert.deepEqual(work.names(), ['plan', 'test', 'develop', 'baseline', 'verify', 'review'])
})

test('resuming an interrupted delivery reuses proofs and decisions for the same candidate', async t => {
  const controller = new AbortController()
  const interruption = new Error('交付中断')
  const work = fixture(t, {
    deliver(job) {
      if (job.signal) {
        controller.abort(interruption)
        job.signal.throwIfAborted()
      }
      return { ok: true, runId: 'resumed' }
    },
  })
  await assert.rejects(work.execute({ signal: controller.signal }), error => error === interruption)
  const interrupted = work.stored()
  assert.equal(interrupted.status, 'interrupted')
  assert.ok(interrupted.done['r1-review'])
  assert.ok(interrupted.done['r1-accept'])
  assert.equal(interrupted.done['r1-deliver'], undefined)
  assert.equal(existsSync(join(jobPath(work.root, interrupted.id), 'owner')), false)
  const callsBeforeResume = work.calls.length
  const resumed = await work.execute({ id: interrupted.id })
  assert.equal(resumed.status, 'delivered')
  assert.equal(resumed.rounds.length, 1)
  const commit = interrupted.done['r1-candidate'].commit
  assert.deepEqual(work.calls.slice(callsBeforeResume), [{ name: 'deliver', commit }, { name: 'finish', commit }])
  assert.equal(readFileSync(resumed.output, 'utf8'), developed)
})

test('a full delivery failure requires repair and fresh decisions for the new revision', async t => {
  const output = '平台打包目标失败'
  const work = fixture(t, {
    deliver(job, candidate) {
      return readFileSync(join(candidate.cwd, source), 'utf8') === developed
        ? { ok: false, output }
        : { ok: true, runId: 'repaired-release' }
    },
  })
  const state = await work.execute({ maxRounds: 2 })
  const [first, second] = state.rounds
  assert.equal(first.acceptance.result.verdict, 'pass')
  assert.deepEqual(first.delivery, { ok: false, output })
  assert.equal(first.failed, true)
  assert.notEqual(second.commit, first.commit)
  assert.match(work.calls.find(call => call.name === 'repair').prompt, new RegExp(output))
  assert.deepEqual(work.calls.filter(call => ['review', 'accept', 'deliver', 'finish'].includes(call.name))
    .map(({ name, commit }) => [name, commit]), [
    ['review', first.commit], ['accept', first.commit], ['deliver', first.commit],
    ['review', second.commit], ['accept', second.commit], ['deliver', second.commit], ['finish', second.commit],
  ])
  assert.equal(state.status, 'delivered')
  assert.equal(readFileSync(state.output, 'utf8'), repaired)
})
