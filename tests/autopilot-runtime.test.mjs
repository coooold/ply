import assert from 'node:assert/strict'
import {existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test from 'node:test'
import {withDependencies} from '../scripts/autopilot/runtime.mjs'

test('复用已归还的锁定依赖，活跃进程、验证与 Agent 目录各自独占',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'ply2-runtime-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const job={dir,event(){}}
  let installed=0
  const prepare=(_,cwd)=>{
    const tree=join(cwd,'node_modules')
    mkdirSync(tree)
    writeFileSync(join(tree,'.package-lock.json'),String(++installed))
  }
  const use=(name,run,lock='v1')=>{
    const cwd=join(dir,name)
    mkdirSync(cwd)
    writeFileSync(join(cwd,'package-lock.json'),lock)
    return withDependencies(job,cwd,()=>run(cwd,readFileSync(join(cwd,'node_modules','.package-lock.json'),'utf8')),prepare)
  }
  await use('product-1',async(cwd,id)=>{
    assert.equal(id,'1')
    await use('develop-2',(_,other)=>assert.notEqual(id,other))
    assert.ok(existsSync(join(cwd,'node_modules')))
  })
  await use('review-3',(_,id)=>assert.ok(['1','2'].includes(id)))
  assert.equal(installed,2)
  await use('before-4',(_,id)=>assert.equal(id,'3'))
  await use('v-5',(_,id)=>assert.equal(id,'3'))
  await use('repair-6',cwd=>writeFileSync(join(cwd,'package-lock.json'),'v3'),'v2')
  await use('repair-7',(_,id)=>assert.equal(id,'5'),'v2')
})
