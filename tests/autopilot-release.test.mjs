import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test} from 'node:test'
import {validateRelease} from '../scripts/autopilot/release.mjs'
import {bundleSnapshot,frontendSnapshot,sourceSnapshot} from '../scripts/validation/source.mjs'

const windows=process.platform==='win32'
const supported=windows || process.platform==='darwin'
const runId='2026-12-12T05-00-00.000Z-0123abcd'

function delivery(t) {
  const cwd=mkdtempSync(join(tmpdir(),'ply2-release-'))
  t.after(()=>rmSync(cwd,{recursive:true,force:true}))
  const git=(...args)=>execFileSync('git',args,{cwd,stdio:'pipe'})
  git('init','--quiet')
  writeFileSync(join(cwd,'.gitignore'),'.cache/\nartifacts/\n')
  git('add','.')
  git('-c','user.name=Ply2','-c','user.email=ply2@example.com','-c','commit.gpgsign=false','commit','--quiet','-m','candidate')

  const run=join(cwd,'.cache','runs',runId)
  const dist=join(run,'dist')
  const artifacts=join(cwd,'artifacts',runId)
  mkdirSync(dist,{recursive:true})
  mkdirSync(artifacts,{recursive:true})
  for (const file of ['index.html','app.js','app.css','searchWorker.js','mermaid.min.js','THIRD_PARTY.txt']) {
    writeFileSync(join(dist,file),file)
  }
  const packagePath=join(artifacts,windows?'Ply2.exe':'Ply2.dmg')
  writeFileSync(packagePath,'valid installer')
  const bundle=bundleSnapshot(packagePath)
  const sums=join(artifacts,'SHA256SUMS')
  const checksum=bundle.sha256+'  '+bundle.file+'\n'
  writeFileSync(sums,checksum)

  const source=sourceSnapshot(cwd)
  const report={runId,target:'deliver',status:'passed',platform:process.platform,source,
    plan:{native:true,shell:true},
    checks:['types','unit','build','native','desktop',
      ...(windows?['windows-smoke']:[]),'benchmark','package'].map(id=>({id,status:'passed',code:0,signal:null})),
    frontend:frontendSnapshot(dist),bundles:[bundle]}
  if (windows) report.checks.find(check=>check.id==='windows-smoke').command=
    ['pwsh','-NoProfile','-File','scripts/test-windows.ps1','-ProjectsOnly']
  const syncReport=()=>{
    const json=JSON.stringify(report,null,2)+'\n'
    writeFileSync(join(run,'report.json'),json)
    writeFileSync(join(artifacts,'report.json'),json)
  }
  syncReport()
  return {dist,artifacts,packagePath,sums,checksum,report,syncReport,validate:()=>validateRelease(cwd,runId,source.commit)}
}

test('delivery requires passing validation and rejects tampered frontend or installer evidence',{skip:!supported},t=>{
  const {dist,artifacts,packagePath,sums,checksum,report,syncReport,validate}=delivery(t)
  assert.deepEqual(validate(),report)
  const check=report.checks.pop()
  syncReport()
  assert.throws(validate,/全量验证结果/)
  report.checks.push(check)
  syncReport()
  const app=join(dist,'app.js')
  rmSync(app)
  assert.throws(validate,/前端构建缺少 app.js/)
  writeFileSync(app,'changed')
  assert.throws(validate,/前端.*摘要/)
  writeFileSync(app,'app.js')
  writeFileSync(join(artifacts,'report.json'),'{}')
  assert.throws(validate,/报告副本/)
  syncReport()
  writeFileSync(sums,checksum.replace(/^./,'z'))
  assert.throws(validate,/SHA256SUMS/)
  writeFileSync(sums,checksum)
  writeFileSync(packagePath,'altered package')
  assert.throws(validate,/交付包大小或摘要/)
  rmSync(packagePath)
  assert.throws(validate,/文件清单/)
})
