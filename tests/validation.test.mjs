import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test} from 'node:test'
import {resultCache} from '../scripts/validation/cache.mjs'
import {changedPaths,chooseSuites} from '../scripts/validation/suites.mjs'

test('相同验证输入合并并发执行，失败或输入变动会再次验证',async t=>{
  const root=mkdtempSync(join(tmpdir(),'ply2-validation-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const cached=resultCache(root,()=>{})
  let execution=0
  async function check(input,name,code=0) {
    const log=join(root,name)
    const result=await cached({input,command:['node','test.mjs'],log,stillCurrent:()=>true},()=>{
      writeFileSync(log,String(++execution))
      return {code,signal:null}
    })
    return {code:result.code,hit:result.cache?.hit,log:readFileSync(log,'utf8')}
  }
  const first=await check('candidate','failure',1)
  assert.equal(first.code,1)
  const pair=await Promise.all([check('candidate','first'),check('candidate','duplicate')])
  assert.deepEqual(pair.map(run=>run.log),['2','2'])
  assert.equal(pair.filter(run=>run.hit).length,1)
  assert.deepEqual(await check('repaired','edited'),{code:0,hit:false,log:'3'})
})

test('返修改动按依赖选测，未知配置和原生变更保留对应验证',()=>{
  const quick=chooseSuites('quick',['src/domain/localNavigation.ts'])
  assert.equal(quick.native,false)
  assert.equal(quick.shell,false)
  assert.ok(quick.tests.includes('tests/local-navigation.test.mjs'))
  const app=chooseSuites('changed',['src/domain/localNavigation.ts'])
  assert.ok(app.tests.includes('tests/local-navigation.test.mjs'))
  assert.ok(!app.tests.includes('tests/autopilot-pipeline.test.mjs'))
  assert.equal(app.native,false)
  const worker=chooseSuites('changed',['scripts/autopilot/pipeline.mjs'])
  assert.ok(worker.tests.includes('tests/autopilot-pipeline.test.mjs'))
  assert.ok(!worker.tests.includes('tests/autopilot-agent.test.mjs'))
  assert.equal(chooseSuites('changed',['native/src/lib.rs']).native,true)
  const config=chooseSuites('changed',['package-lock.json'])
  assert.ok(config.tests.includes('tests/autopilot-pipeline.test.mjs'))
  assert.equal(config.native,true)
})

test('返修和上次通过的提交分叉时仍识别已经撤回的改动',t=>{
  const cwd=mkdtempSync(join(tmpdir(),'ply2-verify-base-'))
  t.after(()=>rmSync(cwd,{recursive:true,force:true}))
  const git=(...args)=>execFileSync('git',args,{cwd,encoding:'utf8',stdio:['ignore','pipe','pipe'],windowsHide:true}).trim()
  const commit=()=>git('-c','user.name=Ply2','-c','user.email=test@example.invalid',
    'commit','--quiet','--allow-empty','--no-gpg-sign','-m','验证版本')
  git('init','--quiet','--template=')
  commit()
  const start=git('rev-parse','HEAD')
  writeFileSync(join(cwd,'previous-only.ts'),'previous')
  git('add','previous-only.ts')
  commit()
  const previous=git('rev-parse','HEAD')
  git('checkout','--quiet','--detach',start)
  writeFileSync(join(cwd,'current-only.ts'),'current')
  assert.deepEqual(changedPaths(previous,cwd).sort(),['current-only.ts','previous-only.ts'])
})
