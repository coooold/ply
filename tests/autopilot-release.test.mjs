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
  mkdirSync(join(cwd,'tests','scenarios'),{recursive:true})
  writeFileSync(join(cwd,'.gitignore'),'.cache/\nartifacts/\n')
  writeFileSync(join(cwd,'tests','scenarios','index.mjs'),"export const scenarios={'candidate-extra':()=>{}}\n")
  writeFileSync(join(cwd,'tests','candidate-ui.mjs'),'export {}\n')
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
    plan:{ui:['candidate-ui'],scenarios:['candidate-extra'],native:true,shell:true},
    checks:['types','unit','build','native','desktop','scenario-candidate-extra','ui-candidate-ui',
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
  return {cwd,dist,artifacts,packagePath,sums,checksum,report,syncReport,validate:()=>validateRelease(cwd,runId,source.commit)}
}

test('delivery verifies a clean candidate and uses its own suite and scenario registrations',{skip:!supported},t=>{
  const release=delivery(t)
  assert.deepEqual(release.validate(),release.report)
  assert.throws(()=>validateRelease(release.cwd,runId,'0'.repeat(40)),/候选版本/)
  assert.throws(()=>validateRelease(release.cwd,'../'+runId,release.report.source.commit),/运行编号/)
  writeFileSync(join(release.cwd,'tests','candidate-ui.mjs'),'export const changed=true\n')
  assert.throws(release.validate,/候选版本/)
})

test('delivery rejects a failed report, altered source digest, and incomplete validation',{skip:!supported},t=>{
  const {report,syncReport,validate}=delivery(t)
  report.status='failed'
  syncReport()
  assert.throws(validate,/交付报告与本次验证不匹配/)
  report.status='passed'
  const digest=report.source.sha256
  report.source.sha256='0'.repeat(64)
  syncReport()
  assert.throws(validate,/候选版本/)
  report.source.sha256=digest
  const scenarios=report.plan.scenarios
  report.plan.scenarios=[]
  syncReport()
  assert.throws(validate,/全量验证计划/)
  report.plan.scenarios=scenarios
  const check=report.checks.pop()
  syncReport()
  assert.throws(validate,/全量验证结果/)
  report.checks.push(check)
  check.code=1
  syncReport()
  assert.throws(validate,/全量验证结果/)
})

test('Windows delivery requires the real project window smoke check',{skip:!windows},t=>{
  const {report,syncReport,validate}=delivery(t)
  const index=report.checks.findIndex(check=>check.id==='windows-smoke')
  const [smoke]=report.checks.splice(index,1)
  syncReport()
  assert.throws(validate,/全量验证结果/)
  smoke.command=['node','simulated-window.mjs']
  report.checks.splice(index,0,smoke)
  syncReport()
  assert.throws(validate,/真实 Windows 窗口烟测命令/)
})

test('delivery rejects missing and modified evidence',{skip:!supported},t=>{
  const {dist,artifacts,packagePath,sums,checksum,syncReport,validate}=delivery(t)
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
