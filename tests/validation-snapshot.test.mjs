import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test} from 'node:test'
import {changedFilesSinceSnapshot,writeSourceSnapshot} from '../scripts/validation/snapshot.mjs'

test('按需求开始时的工作树内容选测，不重复验证既有脏改动',t=>{
  const root=mkdtempSync(join(tmpdir(),'ply-validation-snapshot-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const git=(...args)=>execFileSync('git',args,{cwd:root,stdio:'pipe',windowsHide:true})
  const put=(file,content)=>writeFileSync(join(root,file),content)
  git('init','-q')
  put('.gitignore','.cache/\nignored.txt\n')
  for (const file of ['track.txt','overlay.txt','deleted.txt']) put(file,'committed')
  git('add','.')
  git('-c','user.name=Ply','-c','user.email=ply@example.test','-c','commit.gpgsign=false','commit','-qm','base')
  put('track.txt','dirty before start')
  put('overlay.txt','existing change')
  put('untracked.txt','existing new file')
  put('ignored.txt','ignored before start')
  const file=join(root,'.cache','job','baseline.json')
  writeSourceSnapshot(root,file)

  assert.deepEqual(changedFilesSinceSnapshot(root,file),[])
  put('track.txt','edited by work')
  git('add','track.txt','untracked.txt')
  rmSync(join(root,'deleted.txt'))
  mkdirSync(join(root,'deleted.txt'))
  put('deleted.txt/replacement.txt','created by work')
  put('new.txt','created by work')
  put('ignored.txt','ignored during work')
  assert.deepEqual(changedFilesSinceSnapshot(root,file),['deleted.txt','deleted.txt/replacement.txt','new.txt','track.txt'])
})
