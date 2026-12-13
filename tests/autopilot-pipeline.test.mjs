import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fork } from '../scripts/autopilot/git.mjs'
import { jobPath, readJob } from '../scripts/autopilot/job.mjs'
import { readSnapshot } from '../scripts/autopilot/protocol.mjs'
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

function fixture(t, { testCode = () => proofCode, review = () => judgment(), accept = () => judgment(),
  repair = () => repaired, deliver = () => ({ok:true,runId:'release'}) } = {}) {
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
    verify(job, candidate, previous) {
      calls.push({ name: 'verify', commit: candidate.commit, base: previous?.commit })
      const proof = runProof(candidate.cwd, candidate.test)
      return { ok: proof.ok, proof, check: { ok: true } }
    },
    deliver(_job, candidate) {
      calls.push({ name: 'deliver', commit: candidate.commit })
      return deliver()
    },
  }

  function invoke({ role, prompt, cwd }) {
    const commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd, encoding: 'utf8', windowsHide: true }).trim()
    const contents = readFileSync(join(cwd, source), 'utf8')
    calls.push({ name: role, prompt, commit, contents })
    switch (role) {
      case 'product':
        return { summary: '显示正式状态', criteria: [request], files: [source] }
      case 'technical':
        assert.match(prompt, /显示正式状态/)
        assert.ok(prompt.includes(baseline))
        return { summary: '更新状态常量', files: [source] }
      case 'plan':
        assert.match(prompt, /更新状态常量/)
        return { summary: request, baseline: 'regression',
          tasks: [{ wave: 1, goal: request, files: [source], criteria:[1], verification:'运行状态断言' }], testFiles: [source] }
      case 'test':
        return { summary: '执行独立回归', path: proofPath, code: testCode() }
      case 'develop':
        writeFileSync(join(cwd,source),developed)
        return {summary:request,edits:[]}
      case 'repair':
        return { summary: request, edits: [{ path: source, before: contents, after: repair(contents) }] }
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

test('resampling a conflicting workspace uses the last complete candidate and renews delivery decisions', async t => {
  const work=fixture(t)
  await assert.rejects(work.execute({finish(){throw Error('工作区文件已更改')}}),/工作区文件已更改/)
  const stored=work.stored()
  const dir=jobPath(work.root,stored.id)
  delete stored.done.plan.result.tasks[0].criteria
  stored.rounds.push({round:2})
  stored.stage='r2-test'
  stored.status='interrupted'
  stored.done['r2-develop']=stored.done['r1-develop']
  writeFileSync(join(dir,'state.json'),JSON.stringify(stored))
  writeFileSync(join(work.root,source),repaired)
  const first=work.calls.length
  const state=await work.execute({id:stored.id,fromWorkspace:'保留并发修改和状态修复'})
  assert.equal(state.status,'delivered')
  assert.deepEqual(work.names().slice(first),['plan','baseline','verify','deliver','review','accept','finish'])
  assert.deepEqual(state.done.plan.result.tasks[0].criteria,[1])
  assert.match(work.calls.findLast(c=>c.name==='review').prompt,/保留并发修改和状态修复/)
  assert.equal(readFileSync(state.output,'utf8'),repaired)
  assert.equal(state.resolution.sourceRound,1)
  assert.equal(state.resolution.round,3)
  const current=state.done['r3-candidate']
  const base=state.done.snapshot
  assert.notEqual(state.rounds[0].commit,current.commit)
  const files=readSnapshot(current.cwd,[{path:'@base/'+source,line:1},{path:source,line:1}],base.cwd)
  assert.ok(files.includes(baseline)&&files.includes(repaired))
  execFileSync('git',['merge-base','--is-ancestor',base.commit,current.commit],{cwd:current.cwd})
})

test('release evidence reaches both reviewers and acceptance findings block publication', async t => {
  const work = fixture(t, {
    accept: ({ contents }) => judgment(contents === developed ? ['status.mjs 仍显示预览状态'] : []),
  })
  const state = await work.execute({ maxRounds: 2 })
  assert.equal(state.status, 'delivered')
  assert.deepEqual(state.done.plan.result.criteria, [request])
  assert.equal(state.done.plan.result.product, '显示正式状态')
  assert.equal(state.done.plan.result.technical, '更新状态常量')
  assert.match(work.calls.find(call => call.name === 'develop').prompt, /更新状态常量/)
  assert.equal(state.rounds[0].baseline.ok, false)
  assert.equal(state.rounds[0].baseline.code, 1)
  assert.match(state.rounds[0].baseline.output, /AssertionError|ERR_ASSERTION/)
  assert.equal(state.rounds[0].verified.proof.ok, true)
  assert.equal(state.rounds[0].review.result.verdict, 'pass')
  assert.equal(state.rounds[0].acceptance.result.verdict, 'repair')
  assert.equal(state.rounds[0].failed, true)
  assert.equal(state.rounds[0].delivery?.ok, true)
  assert.notEqual(state.rounds[1].commit, state.rounds[0].commit)
  assert.equal(work.calls.findLast(c=>c.name==='verify').base,state.rounds[0].commit)
  assert.equal(state.rounds[1].baseline.reusedFrom,1)
  const folder=join(work.root,'.ply2','auto',state.id)
  assert.match(readFileSync(join(folder,'verification.md'),'utf8'),/基线复用第 1 轮/)
  assert.match(readFileSync(join(folder,'review.md'),'utf8'),/仍显示预览状态/)
  assert.match(readFileSync(join(folder,'chat.jsonl'),'utf8'),/"type":"reuse"/)
  assert.equal(state.rounds[1].acceptance.commit, state.rounds[1].commit)
  assert.equal(readFileSync(state.output, 'utf8'), repaired)
  assert.match(work.calls.findLast(c=>c.name==='review').prompt,/^-export const status = 'accepted preview'$/m)
  assert.doesNotMatch(work.calls.findLast(c=>c.name==='review').prompt,/^-export const status = 'baseline'$/m)
  assert.match(work.calls.findLast(c=>c.name==='accept').prompt,/^-export const status = 'baseline'$/m)
  for(const role of ['review','accept']){
    const {prompt,commit}=work.calls.findLast(call=>call.name===role)
    assert.match(prompt,/"delivery":\s*\{\s*"ok":\s*true,\s*"runId":\s*"release"/)
    assert.equal(commit,state.rounds[1].commit)
  }
  assert.match(work.calls.find(call => call.name === 'repair').prompt, /仍显示预览状态/)
  assert.deepEqual(work.names(), [
    'product', 'technical', 'plan', 'test', 'develop', 'baseline', 'verify', 'deliver', 'review', 'accept',
    'repair', 'verify', 'deliver', 'review', 'accept', 'finish',
  ])
})

test('scope disputes reach acceptance after an interrupted release or a rejected candidate', async t => {
  for (const failure of ['release', 'acceptance']) await t.test(failure, async t => {
    let round = 0
    const issue = {id:'',status:'open',severity:'high',problem:'版本范围争议',evidence:'status.mjs:1 初始观察'}
    const scopeEvidence = 'status.mjs:1 对照基线和本轮候选'
    const work = fixture(t, {
      repair: contents => contents + '// repair\n',
      deliver: () => ({ok:++round !== 2 || failure !== 'release',runId:'release'}),
      review: () => ({...judgment(), rootCause:'核对先前报告的版本范围', issues:round === 1 ? [issue] :
        round === 2 ? [{...issue,id:'R1-1',status:'out-of-scope',evidence:scopeEvidence}] : []}),
      accept: ({prompt}) => {
        const handoff = prompt.match(/"scopeDisputes":\s*\[\s*\{[^}]+\}/u)?.[0]
        assert.match(handoff ?? '', /"id":\s*"R1-1"/)
        assert.ok(handoff.includes(scopeEvidence))
        if (round === 2) return {...judgment(['需要重新验证候选']),scopeDispositions:[
          {id:'R1-1',status:'out-of-scope',evidence:'status.mjs:1 已核对被退回的候选'}
        ]}
        if (failure === 'release') return {...judgment(),scopeDispositions:[
          {id:'R1-1',status:'out-of-scope',evidence:'status.mjs:1 独立核对原始标准及两版'}
        ]}
        return judgment()
      },
    })
    if (failure === 'release') {
      const state = await work.execute({maxRounds:3})
      assert.equal(state.status, 'delivered')
      assert.match(readFileSync(join(work.root,'.ply2','auto',state.id,'review.md'),'utf8'), /独立验收确认范围外/)
    } else {
      await assert.rejects(work.execute({maxRounds:3}), /未通过/)
      assert.match(work.stored().rounds[2].acceptance.result.findings.join('\n'), /R1-1.*独立复核/)
      assert.equal(work.names().includes('finish'), false)
    }
  })
})

test('resuming a legacy acceptance renews the independent handoff for the same candidate', async t => {
  let round = 0
  const issue = {id:'',status:'open',severity:'high',problem:'版本范围争议',evidence:'status.mjs:1'}
  const work = fixture(t, {
    deliver: () => ({ok:++round !== 2,runId:'release'}),
    repair: contents => contents + '// repair\n',
    review: () => ({...judgment(),rootCause:issue.problem,issues:round===1?[issue]:
      round===2?[{...issue,id:'R1-1',status:'out-of-scope'}]:[]}),
    accept: ({prompt}) => {
      assert.match(prompt,/"scopeDisputes":\s*\[\s*\{\s*"round":\s*2/)
      return {...judgment(),scopeDispositions:[{id:'R1-1',status:'out-of-scope',evidence:'status.mjs:1 独立复核'}]}
    },
  })
  await assert.rejects(work.execute({maxRounds:3,finish(){throw Error('publish interrupted')}}),/publish interrupted/)
  const stored=work.stored()
  const candidate=stored.rounds[2].commit
  // A legacy worker recorded a pass without sending the historical issue.
  const legacy={...stored.done['r3-accept'],result:judgment()}
  delete legacy.scopeHandoff
  stored.done['r3-accept']=stored.rounds[2].acceptance=legacy
  writeFileSync(join(jobPath(work.root,stored.id),'state.json'),JSON.stringify(stored))
  const first=work.calls.length
  const resumed=await work.execute({id:stored.id,maxRounds:1})
  assert.deepEqual(work.calls.slice(first).map(({name,commit})=>[name,commit]),[
    ['accept',candidate],['finish',candidate]
  ])
  assert.equal(resumed.rounds[2].acceptance.result.scopeDispositions[0].id,'R1-1')
})

test('a passing baseline blocks delivery and a manual proof remains visible after independent replacement',async t=>{
  const testCode=proofCode.replace('/^accepted /','/./')
  let authors=0
  const work=fixture(t,{
    testCode:()=>++authors===1?testCode:proofCode,
    review:({prompt})=>prompt.includes("assert.equal(status,'accepted ready')")&&authors===1
      ? {...judgment(),verdict:'invalid-test',testIssue:'需要更新独立用例'}
      : judgment(),
  })
  await assert.rejects(work.execute({maxRounds:1}),/未通过/)
  const {id,rounds:[first]}=work.stored()
  assert.ok(first.baseline.ok && first.verified.proof.ok && first.baselineIssue)
  assert.equal(first.acceptance,undefined)
  assert.equal(first.delivery,undefined)
  writeFileSync(join(work.root,source),repaired)
  writeFileSync(join(work.root,proofPath),testCode+"\nassert.equal(status,'accepted ready')\n")
  const state=await work.execute({id,fromWorkspace:'补充最终状态断言',maxRounds:2})
  const [,manual,replacement]=state.rounds
  assert.equal(manual.originalProof,testCode)
  assert.equal(manual.baseline.ok,false)
  assert.ok(manual.verified.proof.ok)
  assert.equal(replacement.proofParent,manual.round)
  assert.notEqual(replacement.independentTest.dir,manual.independentTest.dir)
  assert.equal(replacement.originalProof,testCode)
  assert.equal(state.status,'delivered')
  assert.match(work.calls.filter(call=>call.name==='review')[1].prompt,/^-export const status = 'accepted preview'$/m)
  for(const role of ['review','accept']){
    const {prompt}=work.calls.findLast(call=>call.name===role)
    assert.ok(prompt.includes(JSON.stringify(testCode)))
    assert.ok(prompt.includes("assert.equal(status,'accepted ready')"))
  }
})
