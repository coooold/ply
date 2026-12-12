import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {mkdtempSync,readFileSync,writeFileSync,mkdirSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import test from 'node:test'
import {accepted,applyEdits,validatePlan} from '../scripts/autopilot/protocol.mjs'
import {baselineIssue} from '../scripts/autopilot/pipeline.mjs'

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

test('acceptance needs a specific decision for each criterion, with no unresolved finding',()=>{
  const plan=validatePlan({criteria:['a','b'],tasks:[{wave:1,goal:'change',files:['file']}]})
  const verdict={verdict:'pass',findings:[],criteria:[1,2].map(id=>({id,met:true,evidence:'test '+id}))}
  assert.ok(accepted(verdict,plan))
  assert.ok(!accepted({...verdict,findings:['still broken']},plan))
  assert.ok(!accepted({...verdict,criteria:[verdict.criteria[0],verdict.criteria[0]]},plan))
  verdict.criteria[1].evidence=' '
  assert.ok(!accepted(verdict,plan))
  assert.throws(()=>validatePlan({criteria:[],tasks:[]}))
})

test('the regression baseline must exercise an actual failure, not a broken build or timeout',()=>{
  const observed={phase:'test',code:1,ok:false,output:'ERR_ASSERTION'}
  assert.equal(baselineIssue({},observed),'')
  for(const overrides of [{phase:'build'},{ok:true},{timedOut:true},{output:'SyntaxError'}])
    assert.ok(baselineIssue({},{...observed,...overrides}))
  assert.equal(baselineIssue({baseline:'preserve'},{phase:'test',ok:true,code:0}),'')
})

test('the CLI supervisor recovers a lost worker and resumes the same task',t=>{
  const root=temporary(t)
  const id='0123456789'
  const dir=join(root,'.cache/auto',id)
  mkdirSync(dir,{recursive:true})
  writeFileSync(join(dir,'state.json'),JSON.stringify({id,request:'fixture',status:'running',done:{},rounds:[]}))
  const preload=join(root,'worker.cjs')
  writeFileSync(preload,`
    if(process.env.PLY2_AUTO_PROCESS==='worker'){
      const fs=require('node:fs')
      const dir='.cache/auto/0123456789/'
      if(!fs.existsSync(dir+'marker')){
        fs.writeFileSync(dir+'marker','crashed')
        fs.writeFileSync(dir+'owner',String(process.pid))
        process.exit(19)
      }
      const state=JSON.parse(fs.readFileSync(dir+'state.json'))
      state.status='delivered'
      fs.writeFileSync(dir+'state.json',JSON.stringify(state))
      process.exit(0)
    }
  `)
  const cli=fileURLToPath(new URL('../scripts/auto.mjs',import.meta.url))
  const result=spawnSync(process.execPath,['--require',preload,cli,'--resume',id],{cwd:root,encoding:'utf8',timeout:15000})
  assert.equal(result.status,0,result.stderr)
  assert.match(result.stdout,/按断点恢复/)
  assert.equal(JSON.parse(readFileSync(join(dir,'state.json'))).status,'delivered')
})
