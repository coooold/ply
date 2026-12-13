import assert from 'node:assert/strict'
import {mkdtempSync,readFileSync,writeFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test from 'node:test'
import {applyEdits} from '../scripts/autopilot/protocol.mjs'

function temporary(t){
  const cwd=mkdtempSync(join(tmpdir(),'ply2-auto-'))
  t.after(()=>rmSync(cwd,{recursive:true,force:true}))
  return cwd
}

test('exact edits preserve mixed EOL, handle multiple files, and reject ambiguous edits before writing',t=>{
  const cwd=temporary(t)
  const path='新文件.txt'
  const file=join(cwd,path)
  writeFileSync(file,'one\r\ntwo\nthree\r\nfour\n')
  applyEdits(cwd,[{path,before:'two\nthree',after:'2\n3'},{path,before:'four',after:'4'},
    {path:'nested/new',before:'',after:'hello'}])
  assert.equal(readFileSync(file,'utf8'),'one\r\n2\r\n3\r\n4\n')
  assert.equal(readFileSync(join(cwd,'nested/new'),'utf8'),'hello')
  assert.throws(()=>applyEdits(cwd,[{path,before:'4',after:'2'},{path,before:'2',after:'X'}]),/唯一/)
  assert.equal(readFileSync(file,'utf8'),'one\r\n2\r\n3\r\n4\n')
  assert.throws(()=>applyEdits(cwd,[{path:'../outside',before:'',after:'x'}]),/路径/)
})
