import assert from 'node:assert/strict'
import {test} from 'node:test'
import {mkdtempSync,mkdirSync,rmSync,readFileSync,writeFileSync,utimesSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {tmpdir} from 'node:os'
import {build} from 'esbuild'
import {browserSuites,chooseSuites} from '../scripts/validation/suites.mjs'
import {collectBundles,frontendSnapshot,tauriFrontend} from '../scripts/validation/source.mjs'
import {scenarios} from './scenarios/index.mjs'

const available=browserSuites(), ids=Object.keys(scenarios)
const select=(target,paths=[])=>chooseSuites(target,paths,available,ids)

test('every UI script and scenario is included in delivery, with valid targeted reruns',()=>{
  const all=select('deliver')
  assert.deepEqual(all,select('all'))
  assert.ok(all.native && all.shell && all.ui.length && all.scenarios.length)
  for (const id of available) {
    assert.ok(all.ui.includes(id))
    assert.deepEqual(select('ui/'+id).ui,[id])
  }
  for (const id of ids) {
    assert.ok(all.scenarios.includes(id))
    assert.deepEqual(select('scenario/'+id).scenarios,[id])
  }
  for(const target of ['editor','requirements','workspace','smoke']){
    const group=select(target)
    assert.ok(group.ui.length && group.scenarios.length)
    assert.ok(group.ui.every(id=>available.includes(id)))
    assert.ok(group.scenarios.every(id=>Object.hasOwn(scenarios,id)))
  }
  assert.throws(()=>select('scenario/missing'),/未知验证目标/)
  assert.throws(()=>select('ui/unknown'),/未知验证目标/)
})

test('changed combines coverage and falls back to all for shared or unrecognized code',()=>{
  const editor=select('changed',['src/ui/Editor.tsx'])
  assert.deepEqual(editor,select('editor'))
  const mixed=select('changed',['src/ui/Editor.tsx','src/ui/Chat.tsx'])
  assert.ok(mixed.ui.includes('chat-ui') && mixed.ui.includes('editor-menu'))
  assert.equal(new Set(mixed.ui).size,mixed.ui.length)
  assert.deepEqual(select('changed',['tests/session-workspace.mjs']).ui,['session-workspace'])
  assert.equal(select('changed',['docs/guide.md']).ui.length,0)
  for(const path of ['src/main.tsx','scripts/build.mjs','native/src/lib.rs','src-tauri/src/main.rs',
    'tests/desktop-fixture.mjs','tests/scenarios/workflow.mjs','src/unknown.ts','skills/pstack/architect/SKILL.md']){
    assert.deepEqual(select('changed',[path]),select('all'),path)
  }
})

test('domain modules have no runtime path to React, Tauri, UI, application or platform implementations',async()=>{
  const result=await build({entryPoints:['src/domain/*.ts'],bundle:true,write:false,metafile:true,
    outdir:'dist',packages:'external',platform:'node'})
  const violations=[]
  for(const [file,info] of Object.entries(result.metafile.inputs)) {
    for(const {path} of info.imports) {
      if (/^(react(?:-dom)?(?:\/|$)|@tauri-apps\/|src\/(?:ui|application|platform)\/)/.test(path)) violations.push([file,path])
    }
  }
  assert.deepEqual(violations,[])
})

test('Tauri embeds the tested directory using a relative path, including on Windows',()=>{
  const dist=resolve('.cache/runs/test/dist')
  assert.equal(tauriFrontend(dist),'../.cache/runs/test/dist')
  assert.equal(resolve('src-tauri',tauriFrontend(dist)),dist)
})

test('bundle selection binds the given cargo target, and frontend hashes detect edits',t=>{
  const root=mkdtempSync(join(tmpdir(),'ply2-evidence-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const dist=join(root,'dist'),release=join(root,'target','release'),out=join(root,'out')
  mkdirSync(dist)
  mkdirSync(join(release,'bundle','dmg'),{recursive:true})
  for (const name of ['app.js','app.css','searchWorker.js','index.html','THIRD_PARTY.txt','mermaid.min.js']) {
    writeFileSync(join(dist,name),name)
  }
  const initial=frontendSnapshot(dist)
  writeFileSync(join(dist,'app.js'),'changed')
  assert.notEqual(frontendSnapshot(dist),initial)
  const win=join(release,'ply2.exe')
  writeFileSync(win,'abc')
  utimesSync(win,0,0)
  const target=join(root,'target')
  assert.deepEqual(collectBundles(out,target,'win32'),[{file:'Ply2.exe',bytes:3,
    sha256:'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'}])
  assert.equal(readFileSync(join(out,'Ply2.exe'),'utf8'),'abc')
  assert.throws(()=>collectBundles(out,target,'darwin'),/没有本次构建/)
  writeFileSync(join(release,'bundle/dmg/Ply2.dmg'),'apple')
  assert.equal(collectBundles(out,target,'darwin')[0].file,'Ply2.dmg')
})
