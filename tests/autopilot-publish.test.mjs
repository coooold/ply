import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {chmodSync,existsSync,mkdirSync,mkdtempSync,readFileSync,rmdirSync,rmSync,renameSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {test} from 'node:test'
import {commit,fork,snapshot} from '../scripts/autopilot/git.mjs'
import {publish} from '../scripts/autopilot/publish.mjs'
import {bundleSnapshot,frontendSnapshot,sourceSnapshot} from '../scripts/validation/source.mjs'

const windows=process.platform==='win32'
const supported=windows||process.platform==='darwin'
const runId='fixture-run'

function delivery(t,edit=(cwd)=>writeFileSync(join(cwd,'changed.txt'),'candidate\n')) {
  const root=mkdtempSync(join(tmpdir(),'ply2-publish-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8',stdio:['ignore','pipe','pipe']})
  git('init','--quiet')
  mkdirSync(join(root,'tests','scenarios'),{recursive:true})
  writeFileSync(join(root,'tests','scenarios','index.mjs'),"export const scenarios={fixture:()=>{}}\n")
  writeFileSync(join(root,'tests','fixture.mjs'),'export {}\n')
  writeFileSync(join(root,'.gitignore'),'.cache/\nartifacts/\n')
  writeFileSync(join(root,'changed.txt'),'initial\n')
  writeFileSync(join(root,'other.txt'),'initial\n')
  mkdirSync(join(root,'old-dir'))
  writeFileSync(join(root,'old-dir','leaf.txt'),'initial\n')
  git('add','.')
  git('-c','user.name=Ply2','-c','user.email=ply2@example.com','commit','--quiet','--no-gpg-sign','-m','fixture')

  const dir=join(root,'.cache','auto','fixture')
  mkdirSync(dir,{recursive:true})
  const cwd=join(dir,'candidate'),baseCwd=join(dir,'base')
  const base={cwd:baseCwd,commit:snapshot(root,baseCwd),original:sourceSnapshot(root)}
  fork(baseCwd,cwd)
  edit(cwd)
  commit(cwd,'Candidate changes')
  const source=sourceSnapshot(cwd),candidate={cwd,...source}
  const run=join(cwd,'.cache','runs',runId),dist=join(run,'dist'),artifacts=join(cwd,'artifacts',runId)
  mkdirSync(dist,{recursive:true})
  mkdirSync(artifacts,{recursive:true})
  for (const name of ['index.html','app.js','app.css','searchWorker.js','mermaid.min.js','THIRD_PARTY.txt']) {
    writeFileSync(join(dist,name),name)
  }
  const installer=join(artifacts,windows?'Ply2.exe':'Ply2.dmg')
  writeFileSync(installer,'verified bundle')
  const bundle=bundleSnapshot(installer)
  const report={runId,source,target:'deliver',status:'passed',platform:process.platform,
    plan:{ui:['fixture'],scenarios:['fixture'],native:true,shell:true},
    checks:['types','unit','build','native','desktop','scenario-fixture','ui-fixture',
      ...(windows?['windows-smoke']:[]),'benchmark','package'].map(id=>({id,status:'passed',code:0,signal:null})),
    frontend:frontendSnapshot(dist),bundles:[bundle]}
  if (windows) report.checks.find(check=>check.id==='windows-smoke').command=
    ['pwsh','-NoProfile','-File','scripts/test-windows.ps1','-ProjectsOnly']
  for (const target of [run,artifacts]) writeFileSync(join(target,'report.json'),JSON.stringify(report,null,2)+'\n')
  writeFileSync(join(artifacts,'SHA256SUMS'),bundle.sha256+'  '+bundle.file+'\n')

  const state={id:'fixture',request:'测试自动交付',started:'2026-12-12T00:00:00.000Z',
    done:{plan:{result:{criteria:['Fixture behavior']}}},
    rounds:[{review:{result:{verdict:'pass'}},acceptance:{result:{verdict:'pass'}}}]}
  const job={root,state,dir,temp:label=>mkdtempSync(join(dir,label+'-'))}
  const out=join(root,'artifacts','auto-fixture')
  return {root,out,git,bundle,commit:source.commit,
    publish:()=>publish(job,base,candidate,{ok:true,runId}),
    evidence:()=>JSON.parse(readFileSync(join(out,'workflow.json'),'utf8'))}
}

test('publishes the exact package and review records after integration and preserves unrelated staged drift',{skip:!supported},t=>{
  const release=delivery(t)
  const other=join(release.root,'other.txt')
  writeFileSync(other,'user staged\n')
  release.git('add','other.txt')
  const staged=release.git('diff','--cached')
  assert.equal(release.publish(),release.out)
  assert.equal(readFileSync(join(release.root,'changed.txt'),'utf8'),'candidate\n')
  assert.equal(readFileSync(other,'utf8'),'user staged\n')
  assert.equal(release.git('diff','--cached'),staged)
  const evidence=release.evidence()
  assert.deepEqual(evidence.workspaceBefore.drift,['other.txt'])
  assert.deepEqual(evidence.workspaceAfter.drift,['other.txt'])
  assert.equal(evidence.rounds[0].review.result.verdict,'pass')
  assert.equal(evidence.rounds[0].acceptance.result.verdict,'pass')
  assert.deepEqual(bundleSnapshot(join(release.out,release.bundle.file)),release.bundle)
  assert.match(readFileSync(join(release.out,'README.md'),'utf8'),new RegExp(release.commit))
  assert.equal(release.publish(),release.out)
})

test('rejects a same-file conflict before exposing artifacts or touching other candidate paths',{skip:!supported},t=>{
  const release=delivery(t,cwd=>{
    writeFileSync(join(cwd,'changed.txt'),'candidate\n')
    writeFileSync(join(cwd,'new.txt'),'candidate addition\n')
  })
  writeFileSync(join(release.root,'changed.txt'),'concurrent edit\n')
  assert.throws(release.publish,/工作区文件已更改.*changed\.txt/)
  assert.equal(readFileSync(join(release.root,'changed.txt'),'utf8'),'concurrent edit\n')
  assert.equal(existsSync(join(release.root,'new.txt')),false)
  assert.equal(existsSync(release.out),false)
})

test('resumes an applied patch with no published directory and revalidates existing metadata',{skip:!supported},t=>{
  const release=delivery(t)
  release.publish()
  const before=release.evidence().workspaceBefore
  renameSync(release.out,release.out+'-interrupted')
  assert.equal(release.publish(),release.out)
  assert.deepEqual(release.evidence().workspaceBefore,before)
  for (const name of ['report.json','SHA256SUMS','workflow.json','changes.patch','README.md']) {
    const file=join(release.out,name),bytes=readFileSync(file)
    writeFileSync(file,'altered metadata')
    assert.throws(release.publish,/发布证据摘要不匹配/)
    writeFileSync(file,bytes)
  }
  writeFileSync(join(release.root,'changed.txt'),'source drift after publish\n')
  assert.throws(release.publish,/已发布的源码改动在工作区发生变化/)
})

test('detects file and directory replacements without following the wrong file kind',{skip:!supported},t=>{
  const release=delivery(t,cwd=>{
    const path=join(cwd,'changed.txt')
    rmSync(path)
    mkdirSync(path)
    writeFileSync(join(path,'nested.txt'),'candidate nested file\n')
    rmSync(join(cwd,'old-dir','leaf.txt'))
    rmdirSync(join(cwd,'old-dir'))
    writeFileSync(join(cwd,'old-dir'),'candidate replacement file\n')
  })
  assert.equal(release.publish(),release.out)
  assert.equal(readFileSync(join(release.root,'changed.txt','nested.txt'),'utf8'),'candidate nested file\n')
  assert.equal(readFileSync(join(release.root,'old-dir'),'utf8'),'candidate replacement file\n')
  assert.equal(release.publish(),release.out)
})

test('integrates a mode-only change and records it as matching the candidate',{skip:process.platform!=='darwin'},t=>{
  const release=delivery(t,cwd=>chmodSync(join(cwd,'changed.txt'),0o755))
  assert.equal(release.publish(),release.out)
  assert.match(release.git('diff','--summary'),/mode change 100644 => 100755/)
  assert.deepEqual(release.evidence().workspaceAfter.drift,[])
})
