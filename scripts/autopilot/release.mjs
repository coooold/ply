import {execFileSync} from 'node:child_process'
import {lstatSync,readFileSync,realpathSync,readdirSync} from 'node:fs'
import {isAbsolute,join,relative,sep} from 'node:path'
import {isDeepStrictEqual} from 'node:util'
import {bundleSnapshot,frontendSnapshot,sourceSnapshot} from '../validation/source.mjs'
import {browserSuites,chooseSuites} from '../validation/suites.mjs'

function evidence(root,path,type='file') {
  const target=join(root,path)
  const actual=relative(root,realpathSync(target))
  const entry=lstatSync(target)
  if (actual==='..' || actual.startsWith('..'+sep) || isAbsolute(actual) ||
    !(type==='file'?entry.isFile():entry.isDirectory())) throw Error('交付证据路径无效 '+path)
  return target
}

function deliveryPlan(cwd) {
  const scenarioIds=JSON.parse(execFileSync(process.execPath,['--input-type=module','--eval',
    "import {scenarios} from './tests/scenarios/index.mjs'; console.log(JSON.stringify(Object.keys(scenarios)))"
  ],{cwd,encoding:'utf8'}))
  return chooseSuites('deliver',[],browserSuites(cwd),scenarioIds)
}

const windowsSmoke=['pwsh','-NoProfile','-File','scripts/test-windows.ps1','-ProjectsOnly']

export function validateRelease(cwd,runId,commit) {
  if (typeof runId!=='string' || !/^[a-z0-9][a-z0-9._-]*$/i.test(runId)) throw Error('交付运行编号无效')
  const root=realpathSync(cwd)
  const runDir=join('.cache','runs',runId)
  const artifactDir=join('artifacts',runId)
  const raw=readFileSync(evidence(root,join(runDir,'report.json')))
  const report=JSON.parse(raw)
  if (report?.runId!==runId || report.target!=='deliver' || report.status!=='passed' ||
    report.platform!==process.platform) throw Error('交付报告与本次验证不匹配')

  const source=sourceSnapshot(root)
  if (source.commit!==commit || source.changes.length || !isDeepStrictEqual(report.source,source)) {
    throw Error('交付报告的源码提交、摘要或工作树状态与候选版本不匹配')
  }

  const plan=deliveryPlan(root)
  if (!isDeepStrictEqual(report.plan,plan)) throw Error('交付报告缺少全量验证计划')
  const required=['types','unit','build','native','desktop',
    ...plan.scenarios.map(id=>'scenario-'+id),...plan.ui.map(id=>'ui-'+id),
    ...(report.platform==='win32'?['windows-smoke']:[]),'benchmark','package']
  if (!Array.isArray(report.checks) || report.checks.length!==required.length ||
    !report.checks.every((check,index)=>check?.id===required[index] && check.status==='passed' &&
      check.code===0 && check.signal===null)) throw Error('交付报告的全量验证结果不完整或未通过')
  if (report.platform==='win32' && !isDeepStrictEqual(
    report.checks.find(check=>check.id==='windows-smoke').command,windowsSmoke
  )) throw Error('交付报告缺少真实 Windows 窗口烟测命令')

  const dist=evidence(root,join(runDir,'dist'),'directory')
  if (report.frontend!==frontendSnapshot(dist)) throw Error('已验收前端与交付报告的摘要不匹配')

  const artifacts=evidence(root,artifactDir,'directory')
  const bundles=report.bundles
  const validNames=Array.isArray(bundles) && (report.platform==='win32' ?
    bundles.length===1 && bundles[0]?.file==='Ply2.exe' :
    report.platform==='darwin' && bundles.length>0 && bundles.every(bundle=>
      typeof bundle?.file==='string' && /^[^/\\\r\n]+\.dmg$/.test(bundle.file)))
  if (!validNames) throw Error('交付报告缺少本平台的桌面包')
  const files=['report.json','SHA256SUMS',...bundles.map(bundle=>bundle.file)]
  if (!isDeepStrictEqual(readdirSync(artifacts).sort(),files.sort())) throw Error('交付目录与报告的文件清单不匹配')
  if (!raw.equals(readFileSync(evidence(root,join(artifactDir,'report.json'))))) throw Error('交付报告副本与原件不匹配')
  for (const bundle of bundles) {
    const actual=bundleSnapshot(evidence(root,join(artifactDir,bundle.file)))
    if (!actual.bytes || !isDeepStrictEqual(actual,bundle)) throw Error('交付包大小或摘要不匹配 '+bundle.file)
  }
  const sums=bundles.map(bundle=>bundle.sha256+'  '+bundle.file+'\n').join('')
  if (readFileSync(evidence(root,join(artifactDir,'SHA256SUMS')),'utf8')!==sums) throw Error('交付目录的 SHA256SUMS 不匹配')
  return report
}
