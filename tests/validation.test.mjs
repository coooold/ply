import assert from 'node:assert/strict'
import {mkdirSync,mkdtempSync,readFileSync,renameSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test} from 'node:test'
import {resultCache,withRustCheckout} from '../scripts/validation/cache.mjs'
import {chooseSuites} from '../scripts/validation/suites.mjs'

test('相同验证输入合并并发执行，失败或输入变动会再次验证',async t=>{
  const root=mkdtempSync(join(tmpdir(),'ply-validation-'))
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

test('同一工作副本的本地 Rust 修改保留增量，正式验证重新清理',async t=>{
  const root=mkdtempSync(join(tmpdir(),'ply-cargo-cache-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const target=join(root,'target')
  async function check(expected,refresh=false) {
    await withRustCheckout(target,clean=>{assert.equal(clean,expected);return true},{cwd:root,refresh})
  }
  await check(false)
  writeFileSync(join(root,'lib.rs'),'local edit')
  await check(false)
  await check(true,true)
  await check(false)
})

test('切换 Rust 验证副本要清理本地包，失败的切换不恢复旧副本所有权',async t=>{
  const root=mkdtempSync(join(tmpdir(),'ply-cargo-checkout-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const [target,a,b]=['target','a','b'].map(name=>join(root,name))
  for (const path of [target,a,b]) mkdirSync(path)
  async function check(cwd,expected,passed=true) {
    await withRustCheckout(target,clean=>{assert.equal(clean,expected);return passed},{cwd})
  }
  await check(a,true) // 前一版留下的无来源标记缓存
  await check(b,true,false)
  await check(a,true)
  await check(b,true)
  await check(a,true)
  renameSync(a,join(root,'old-a'))
  mkdirSync(a)
  await check(a,true) // 同一路径被全新副本替换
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
  const releaseTest='tests/autopilot-release.test.mjs'
  const worker=chooseSuites('changed',['scripts/autopilot/pipeline.mjs'])
  assert.ok(worker.tests.includes('tests/autopilot-pipeline.test.mjs'))
  assert.ok(!worker.tests.includes(releaseTest))
  assert.equal(chooseSuites('changed',['native/src/lib.rs']).native,true)
  const config=chooseSuites('changed',['package-lock.json'])
  assert.ok(config.tests.includes('tests/autopilot-pipeline.test.mjs'))
  assert.ok(config.tests.includes(releaseTest))
  assert.equal(config.native,true)

  for (const [paths,expected] of [
    [['src/i18n/locales/zh-CN/chat.json'],['i18n','chat-conversation-experience']],
    [['src/ui/ChatLog.tsx','index.html'],['chat-turn-feedback']],
    [['scripts/cache.mjs','scripts/validation/snapshot.mjs','scripts/verify.mjs'],['validation']],
    [['scripts/build.mjs','scripts/isolated.mjs'],['workspace-settings']]
  ]) {
    const selection=chooseSuites('changed',paths)
    for (const name of expected) assert.ok(selection.tests.includes('tests/'+name+'.test.mjs'),paths.join(', '))
    assert.equal(selection.native,false,paths.join(', '))
    assert.ok(!selection.tests.includes(releaseTest),paths.join(', '))
    assert.ok(!selection.tests.includes('tests/editor.test.mjs'),paths.join(', '))
  }
  const chatStyle=chooseSuites('changed',['src/ui/chat.css'])
  assert.equal(chatStyle.build,true)
  assert.equal(chatStyle.native,false)
  assert.equal(chatStyle.tests.length,1)
  assert.match(chatStyle.tests[0],/^tests\/chat-composer-(?:compact-layout|projects)\.test\.mjs$/)
  const editorStyle=chooseSuites('changed',['src/ui/editor-theme.css'])
  assert.equal(editorStyle.build,true)
  assert.deepEqual(editorStyle.tests,[])
  const bridge=chooseSuites('changed',['src/platform/persistence.ts'])
  assert.equal(bridge.native,true)
  assert.equal(bridge.shell,true)
  assert.ok(bridge.tests.includes('tests/agent-bridge.test.mjs'))
  assert.deepEqual(chooseSuites('changed',[],{snapshot:true}),{native:false,shell:false,build:false,tests:[]})
})
