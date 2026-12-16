import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFileSync, spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join, relative } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { jobPath, readJob } from '../scripts/autopilot/job.mjs'
import { readSnapshot } from '../scripts/autopilot/protocol.mjs'
import { execute } from '../scripts/autopilot/pipeline.mjs'
import { codexCommand } from '../scripts/autopilot/agent.mjs'

const macosOnly = { skip: process.platform !== 'darwin' }
const missingCodex = /找不到本机 Codex CLI，请检查安装及 PATH/

function codexFixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'ply codex lookup '))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const home = join(root, 'home')
  const bin = join(home, '.local', 'bin')
  mkdirSync(bin, { recursive: true })
  return { root, home, bin, fallback: join(bin, 'codex') }
}

function runAsk(root, dir, env) {
  const agentUrl = new URL('../scripts/autopilot/agent.mjs', import.meta.url).href
  return spawnSync(process.execPath, ['--input-type=module', '--eval', `
    import { ask } from ${JSON.stringify(agentUrl)}
    const reply = await ask({
      cwd: process.cwd(), dir: process.argv[1], role: 'plan',
      prompt: 'Codex fixture prompt\\n', schema: { type: 'object' }
    })
    console.log(JSON.stringify(reply))
  `, dir], { cwd: root, env, encoding: 'utf8', timeout: 5000 })
}

test('ask on macOS launches a symlinked home Codex and reads its structured reply without extending PATH', macosOnly, t => {
  const { root, home, fallback } = codexFixture(t)
  const installed = join(home, 'installed-codex')
  writeFileSync(installed, `#!/bin/sh
set -eu
IFS= read -r prompt
[ "$prompt" = 'Codex fixture prompt' ]
while [ "$#" -gt 1 ]; do
  if [ "$1" = --output-last-message ]; then
    printf '%s\\n' '{"summary":"fallback executed"}' > "$2"
    printf '%s\\n' "$PATH"
    exit 0
  fi
  shift
done
exit 1
`, { mode: 0o755 })
  symlinkSync(installed, fallback)
  const path = join(root, 'empty-bin')
  mkdirSync(path)
  const dir = join(root, 'logs')
  const result = runAsk(root, dir, { HOME: home, PATH: ['relative-bin', path].join(delimiter) })
  assert.ifError(result.error)
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(JSON.parse(result.stdout), { summary: 'fallback executed' })
  assert.equal(readFileSync(join(dir, 'stdout.jsonl'), 'utf8').trimEnd(), path)
})

test('macOS lookup keeps the first executable on PATH even when home Codex exists', macosOnly, async t => {
  const { root, home, fallback } = codexFixture(t)
  const paths = ['non-executable', 'first', 'second'].map(name => join(root, name))
  for (const [index, path] of paths.entries()) {
    mkdirSync(path)
    writeFileSync(join(path, 'codex'), '#!/bin/sh\n', { mode: index === 0 ? 0o644 : 0o755 })
  }
  writeFileSync(fallback, '#!/bin/sh\n', { mode: 0o755 })
  assert.deepEqual(await codexCommand(paths.join(delimiter), home), [join(paths[1], 'codex')])
  await assert.rejects(codexCommand('', relative(process.cwd(), home)), missingCodex)
})

test('macOS ask preserves role, installation guidance and log directory when Codex cannot be resolved', macosOnly, async t => {
  const { root, home, fallback } = codexFixture(t)
  const dir = join(root, 'logs')
  await assert.rejects(codexCommand('', home), missingCodex)
  mkdirSync(fallback)
  await assert.rejects(codexCommand('', home), missingCodex)
  rmSync(fallback, { recursive: true })
  writeFileSync(fallback, '#!/bin/sh\n', { mode: 0o644 })
  await assert.rejects(codexCommand('', home), missingCodex)
  rmSync(fallback)
  symlinkSync(join(root, 'missing'), fallback)
  const result = runAsk(root, dir, { HOME: home, PATH: '' })
  assert.ifError(result.error)
  assert.equal(result.status, 1, result.stderr)
  const diagnostic = result.stderr.split('\n').find(line => line.startsWith('Error: plan调用失败。'))
  assert.match(diagnostic ?? '', missingCodex)
  assert.ok(diagnostic.endsWith('记录目录：' + dir))
})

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
  // The proof registers node:test cases itself; a second runner process is unnecessary.
  const result = spawnSync(process.execPath, [path], {
    cwd, env, encoding: 'utf8', windowsHide: true,
  })
  if (result.error) throw result.error
  return { ok: result.status === 0, code: result.status, timedOut: false, phase: 'test', output: result.stdout + result.stderr }
}

const authoredReport = commit => `<!doctype html>\r\n<html><h1>状态交付评审</h1><p>${commit}</p><a href="technical.json">技术方案</a></html>\r\n`

function fixture(t, { testCode = () => proofCode, review = () => judgment(), accept = () => judgment(), report = () => true } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'ply autopilot pipeline '))
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }))
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', windowsHide: true }).trim()
  git('init', '--quiet', '--template=')
  git('config', 'core.autocrlf', 'false')
  writeFileSync(join(root, '.gitignore'), '.cache/\n')
  writeFileSync(join(root, source), baseline)
  mkdirSync(join(root, 'tests'))
  writeFileSync(join(root, 'tests', 'fixture.txt'), 'fixture\n')
  git('add', '.')
  git('-c', 'user.name=Ply Test', '-c', 'user.email=test@example.invalid', 'commit', '--quiet', '--no-gpg-sign', '-m', 'Fixture')

  const calls = []
  const run = {
    before(job, base, proof) {
      calls.push({ name: 'baseline', commit: base.commit })
      const cwd = job.temp('test-baseline')
      const testFile = join(cwd, proof.path)
      // The injected proof imports only status.mjs and does not use Git.
      mkdirSync(dirname(testFile), { recursive: true })
      copyFileSync(join(base.cwd, source), join(cwd, source))
      writeFileSync(testFile, proof.code)
      return runProof(cwd, proof.path)
    },
    verify(job, candidate, previous) {
      calls.push({ name: 'verify', commit: candidate.commit, base: previous?.commit })
      const proof = runProof(candidate.cwd, candidate.test)
      return { ok: proof.ok, proof, check: { ok: true } }
    },
    deliver(_job, candidate) {
      calls.push({ name: 'deliver', commit: candidate.commit })
      return { ok: true, runId: 'release' }
    },
  }

  function invoke({ role, prompt, cwd, dir, schema }) {
    const call = { name: role, prompt, dir }
    calls.push(call)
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
      case 'repair': {
        const contents = readFileSync(join(cwd, source), 'utf8')
        return { summary: request, edits: [{ path: source, before: contents, after: repaired }] }
      }
      case 'review':
      case 'accept': {
        call.commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd, encoding: 'utf8', windowsHide: true }).trim()
        const contents = readFileSync(join(cwd, source), 'utf8')
        const input={ contents, commit: call.commit, prompt }
        const judgment=(role==='review'?review:accept)(input)
        if(role==='review'){
          assert.doesNotMatch(JSON.stringify(schema),/"evidence"/)
          judgment.criteria=judgment.criteria.map(({id,met})=>({id,met}))
          judgment.issues=[]
          judgment.rootCause=prompt.includes('"mode": "root-cause"')?'原用例未区分基线与候选，替换后复验两版状态':''
        }
        if(role==='review'&&!judgment.reads?.length&&report(input)){
          const path=prompt.match(/\.ply\/auto\/[a-f0-9]{10}\/log-review-[^/\s]+\/review\.html/)?.[0]
          assert.ok(path,'Review must receive a per-attempt report path')
          writeFileSync(join(cwd,path),authoredReport(call.commit))
        }
        return judgment
      }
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

test('CR 报告将取证范围、调用关系和问题弹窗关联到实际代码行',async t=>{
  const {root}=fixture(t)
  const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8'}).trim()
  const base=git('rev-parse','HEAD')
  writeFileSync(join(root,source),'if(enabled) return false\n')
  git('-c','user.name=Test','-c','user.email=test@example.invalid','commit','--quiet','--no-gpg-sign','-am','implement')
  writeFileSync(join(root,'tests','fixture.txt'),'assert(enabled)\n')
  git('add','tests/fixture.txt')
  writeFileSync(join(root,'new test.js'),'test.skip()\n')
  const helper=join(process.cwd(),'skills/ply-review-report/bin/review-scope.mjs')
  const scope=ref=>execFileSync(process.execPath,[helper,root,ref],{encoding:'utf8'})
  const changes=scope(base)
  assert.ok(changes.includes(source)&&changes.includes('tests/fixture.txt')&&changes.includes('new test.js'))
  assert.match(changes,/\+1 复核 skip/)
  const {collect,report}=await import('../skills/ply-review-report/bin/report.mjs')
  const notes=Object.fromEntries([source,'tests/fixture.txt','new test.js'].map(path=>[path,{
    annotations:[{line:1,feature:path,review:'检查 <条件>'}],
  }]))
  notes[source].id='gate'
  notes[source].annotations[0].issue={
    title:'忽略 `enabled`',severity:'P1',impact:'无法启用',cause:'提前返回',fix:'修正返回值',verify:'重跑开关用例',
    cases:[{input:'打开',before:'允许',after:'拒绝',intent:'启用时可用'}],
  }
  const collected=collect([{root,base,notes}])
  const html=report({
    subject:'开关逻辑',verdict:'未通过',business:'允许开启功能',goal:'统一判断',modifications:['调整返回值'],
    calls:[{caller:'main',callee:'gate',effect:'判断开关',code:'gate-n1'}],
  },collected,'<svg></svg>')
  assert.deepEqual([...html.matchAll(/<h2>(.*?)<\/h2>/g)].map(m=>m[1]),['业务逻辑','技术方案','代码走读'])
  assert.ok(html.includes('href="#gate-n1"><code>gate</code>')&&html.includes('检查 &lt;条件&gt;'))
  const popup=html.match(/popovertarget="([^"]+)"/)[1]
  assert.equal(html.match(/popover="auto"/g).length,1)
  assert.ok(html.includes('id="'+popup+'"')&&html.includes('忽略 <code>enabled</code>')&&html.includes('启用时可用'))
  assert.ok(html.includes('data-ply-path="new test.js"')&&html.includes('data-ply-line="1"'))
  assert.ok(html.includes('id="gate-n1"')&&html.includes('href="#gate-n1-note"'))
  assert.ok(html.includes('tests/fixture.txt')&&html.includes('enabled')&&html.includes('test.skip'))
  writeFileSync(join(root,source),'')
  assert.match(scope('HEAD'),/-1 复核 enabled/)
})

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
  const folder=join(work.root,'.ply','auto',state.id)
  assert.match(readFileSync(join(folder,'verification.md'),'utf8'),/基线复用第 1 轮/)
  assert.match(readFileSync(join(folder,'review.md'),'utf8'),/仍显示预览状态/)
  assert.equal(readFileSync(join(folder,'review.html'),'utf8'),authoredReport(state.rounds[1].commit))
  for(const round of state.rounds){
    const report=round.review.result.criteria[0].evidence
    assert.equal(readFileSync(join(work.root,report),'utf8'),authoredReport(round.commit))
  }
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
  const guidePath=fileURLToPath(new URL('../HARNESS.md',import.meta.url))
  const guide=readFileSync(guidePath,'utf8')
  const reviewSkill=fileURLToPath(new URL('../skills/ply-review-report/SKILL.md',import.meta.url))
  const skillBody=readFileSync(reviewSkill,'utf8').trim()
  const hash=text=>createHash('sha256').update(text).digest('hex')
  const reviewManifest=JSON.parse(readFileSync(join(work.calls.find(call=>call.name==='review').dir,'harness.json'),'utf8'))
  assert.ok(guide.includes('ply-review-report')&&guide.includes('tdd'))
  assert.ok(reviewManifest.skills.some(skill=>skill.id==='tdd'))
  for(const {name,dir,prompt} of work.calls.filter(call=>call.dir)){
    const manifest=JSON.parse(readFileSync(join(dir,'harness.json'),'utf8'))
    assert.equal(manifest.role,name)
    assert.equal(manifest.path,guidePath)
    assert.equal(manifest.documentSha256,hash(guide))
    assert.equal(manifest.sha256,hash(prompt))
    assert.deepEqual(manifest.skills,reviewManifest.skills)
    const published=['product','technical','plan','review'].includes(name)
    assert.ok(prompt.includes(guide.split('## 文风要求')[0].trimEnd())&&prompt.includes(reviewSkill))
    assert.equal(prompt.includes('## 文风要求'),published,name)
    if(published)assert.ok(prompt.includes(guide.trimEnd()))
    else assert.ok(!prompt.includes('严禁“强行汉化”'))
    assert.ok(!prompt.includes(skillBody),'catalog points to the skill without injecting its body')
  }
  assert.deepEqual(work.names(), [
    'product', 'technical', 'plan', 'test', 'develop', 'baseline', 'verify', 'deliver', 'review', 'accept',
    'repair', 'verify', 'deliver', 'review', 'accept', 'finish',
  ])
})

test('a passing baseline blocks delivery and a manual proof remains visible after independent replacement',async t=>{
  const testCode=proofCode.replace('/^accepted /','/./')
  let authors=0,reports=0
  const work=fixture(t,{
    testCode:()=>++authors===1?testCode:proofCode,
    report:()=>++reports>1,
    review:({prompt})=>prompt.includes("assert.equal(status,'accepted ready')")&&authors===1
      ? {...judgment(),verdict:'invalid-test',testIssue:'需要更新独立用例'}
      : judgment(),
  })
  await assert.rejects(work.execute({maxRounds:1}),/未通过/)
  const {id,rounds:[first]}=work.stored()
  const chat=readFileSync(join(work.root,'.ply','auto',id,'chat.jsonl'),'utf8')
  assert.match(chat,/"type":"report\.missing"[^\n]*未找到审查 Agent 写入的 HTML 文件/)
  assert.equal(reports,2)
  assert.equal(readFileSync(join(work.root,'.ply','auto',id,'review.html'),'utf8'),authoredReport(first.commit))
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
  assert.match(replacement.review.result.rootCause,/复验两版状态/)
  assert.notEqual(replacement.independentTest.dir,manual.independentTest.dir)
  assert.equal(replacement.originalProof,testCode)
  assert.equal(state.status,'delivered')
  assert.match(work.calls.filter(call=>call.name==='review')[2].prompt,/^-export const status = 'accepted preview'$/m)
  for(const role of ['review','accept']){
    const {prompt}=work.calls.findLast(call=>call.name===role)
    assert.ok(prompt.includes(JSON.stringify(testCode)))
    assert.ok(prompt.includes("assert.equal(status,'accepted ready')"))
  }
})
