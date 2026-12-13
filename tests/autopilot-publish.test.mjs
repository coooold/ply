import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {test} from 'node:test'
import {commit,fork,snapshot} from '../scripts/autopilot/git.mjs'
import {publish} from '../scripts/autopilot/publish.mjs'
import {bundleSnapshot,frontendSnapshot,sourceSnapshot} from '../scripts/validation/source.mjs'

const windows=process.platform==='win32'
const supported=windows||process.platform==='darwin'
const runId='fixture-run'

function delivery(t) {
  const root=mkdtempSync(join(tmpdir(),'ply2-publish-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8',stdio:['ignore','pipe','pipe']})
  git('init','--quiet')
  writeFileSync(join(root,'.gitignore'),'.cache/\nartifacts/\n')
  writeFileSync(join(root,'changed.txt'),'initial\n')
  writeFileSync(join(root,'other.txt'),'initial\n')
  git('add','.')
  git('-c','user.name=Ply2','-c','user.email=ply2@example.com','commit','--quiet','--no-gpg-sign','-m','fixture')

  const dir=join(root,'.cache','auto','fixture')
  mkdirSync(dir,{recursive:true})
  const cwd=join(dir,'candidate'),baseCwd=join(dir,'base')
  const base={cwd:baseCwd,commit:snapshot(root,baseCwd),original:sourceSnapshot(root)}
  fork(baseCwd,cwd)
  writeFileSync(join(cwd,'changed.txt'),'candidate\n')
  writeFileSync(join(cwd,'new.txt'),'candidate addition\n')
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
    plan:{native:true,shell:true},
    checks:['types','unit','build','native','desktop',
      ...(windows?['windows-smoke']:[]),'benchmark','package'].map(id=>({id,status:'passed',code:0,signal:null})),
    frontend:frontendSnapshot(dist),bundles:[bundle]}
  if (windows) report.checks.find(check=>check.id==='windows-smoke').command=
    ['pwsh','-NoProfile','-File','scripts/test-windows.ps1','-ProjectsOnly']
  for (const target of [run,artifacts]) writeFileSync(join(target,'report.json'),JSON.stringify(report,null,2)+'\n')
  writeFileSync(join(artifacts,'SHA256SUMS'),bundle.sha256+'  '+bundle.file+'\n')

  const state={id:'fixture',request:'测试自动交付',started:'2026-12-12T00:00:00.000Z',
    done:{plan:{result:{product:'产品目标',technical:'实现路径',tasks:[{wave:1,goal:'开发内容'}],criteria:['Fixture behavior']}}},
    rounds:[{review:{result:{verdict:'pass'}},acceptance:{result:{verdict:'pass'}}}]}
  const job={root,state,dir,temp:label=>mkdtempSync(join(dir,label+'-'))}
  const out=join(root,'artifacts','auto-fixture')
  return {root,out,git,bundle,commit:source.commit,
    publish:()=>publish(job,base,candidate,{ok:true,runId}),
    evidence:()=>JSON.parse(readFileSync(join(out,'workflow.json'),'utf8'))}
}

test('publication waits for conflict resolution and preserves the verified package and staged changes',{skip:!supported},t=>{
  const release=delivery(t)
  const other=join(release.root,'other.txt')
  writeFileSync(other,'user staged\n')
  release.git('add','other.txt')
  const staged=release.git('diff','--cached')
  const changed=join(release.root,'changed.txt')
  writeFileSync(changed,'concurrent edit\n')
  assert.throws(release.publish,/工作区文件已更改.*changed\.txt/)
  assert.equal(readFileSync(changed,'utf8'),'concurrent edit\n')
  assert.equal(existsSync(join(release.root,'new.txt')),false)
  assert.equal(existsSync(release.out),false)

  writeFileSync(changed,'initial\n')
  assert.equal(release.publish(),release.out)
  assert.equal(readFileSync(join(release.root,'changed.txt'),'utf8'),'candidate\n')
  assert.equal(readFileSync(join(release.root,'new.txt'),'utf8'),'candidate addition\n')
  assert.equal(readFileSync(other,'utf8'),'user staged\n')
  assert.equal(release.git('diff','--cached'),staged)
  const evidence=release.evidence()
  assert.deepEqual(evidence.workspaceBefore.drift,['other.txt'])
  assert.deepEqual(evidence.workspaceAfter.drift,['other.txt'])
  assert.equal(evidence.rounds[0].review.result.verdict,'pass')
  assert.equal(evidence.rounds[0].acceptance.result.verdict,'pass')
  assert.deepEqual(bundleSnapshot(join(release.out,release.bundle.file)),release.bundle)
  const readme=readFileSync(join(release.out,'README.md'),'utf8')
  assert.match(readme,new RegExp(release.commit))
  assert.match(readme,/产品目标.*实现路径.*第 1 批 · 开发内容.*Fixture behavior/s)
  assert.equal(release.publish(),release.out)
})
