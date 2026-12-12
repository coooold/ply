import {spawn} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {mkdirSync,writeFileSync,createWriteStream,copyFileSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {parseArgs} from 'node:util'
import {areas,browserSuites,changedPaths,chooseSuites} from './validation/suites.mjs'
import {sourceSnapshot,frontendSnapshot,collectBundles,tauriFrontend} from './validation/source.mjs'
import {scenarios} from '../tests/scenarios/index.mjs'
import {pathToFileURL} from 'node:url'

const {positionals,values}=parseArgs({allowPositionals:true,options:{
  list:{type:'boolean'},json:{type:'boolean'},hold:{type:'boolean'},base:{type:'string'},'inject-conflict':{type:'boolean'},'windows-smoke':{type:'boolean'}
}})
let [target='changed',name]=positionals
const available=browserSuites(), ids=Object.keys(scenarios)
// Autopilot runs the baseline driver from outside the candidate. Include
// newly added scenarios while keeping existing coverage in the delivery.
if(target==='deliver' && process.env.PLY2_AUTO_CANDIDATE){
  const registry=await import(pathToFileURL(resolve('tests/scenarios/index.mjs')))
  for(const id of Object.keys(registry.scenarios)) if(!ids.includes(id)) ids.push(id)
}
const saveConflictAlias='save-conflict'
if (values.list || (target==='scenario' && !name)) {
  const targets=['check','changed',...Object.keys(areas),'native','smoke','ui','scenarios','all']
  if (values.list && values.json) {
    const list={
      targets:[...new Set(targets)],
      ui:[...new Set(available)],
      scenarios:[...new Set([...ids,saveConflictAlias])]
    }
    await new Promise(done=>process.stdout.write(JSON.stringify(list)+'\n',done))
  } else {
    const labels=targets.map(id=>id==='changed'?'changed [--base REF]':id)
    console.log('验证范围  '+labels.join('  '))
    console.log('npm run verify -- ui/<名称>\n  '+available.join('  '))
    console.log('npm run scenario -- <名称> [--hold]\n  '+ids.join('  ')+'  '+saveConflictAlias)
  }
  process.exit(0)
}
if (positionals.length>1 && (target!=='scenario'||positionals.length>2)) throw Error('请指定一个验证目标')
if (target==='scenario') target='scenario/'+(name===saveConflictAlias?'editor-save-conflict':name)
if (values.hold && !target.startsWith('scenario/')) throw Error('--hold 用于单个场景')
if (values['inject-conflict'] && target!=='scenario/editor-save-conflict') throw Error('--inject-conflict 用于 save-conflict')
if (values.base && target!=='changed') throw Error('--base 用于 changed')
const paths=target==='changed'?changedPaths(values.base):[]
const plan=chooseSuites(target,paths,available,ids)
const runId=new Date().toISOString().replaceAll(':','-')+'-'+randomUUID().slice(0,8)
const out=join('.cache','runs',runId)
const dist=resolve(out,'dist')
mkdirSync(out,{recursive:true})
const start=Date.now()
const report={runId,target,platform:process.platform,startedAt:new Date(start).toISOString(),
  source:sourceSnapshot(),paths,plan,status:'running',checks:[]}
const save=()=>writeFileSync(join(out,'report.json'),JSON.stringify(report,null,2)+'\n')
console.log('验证记录',join(out,'report.json'))
save()
let active,interrupted
for(const signal of ['SIGINT','SIGTERM']){
  process.once(signal,()=>{
    interrupted=signal
    report.status='interrupted'
    report.error=signal
    save()
    active?.kill(signal)
  })
}

async function check(id,executable,args,retry,env={}) {
  if (interrupted) throw Error(interrupted)
  const dir=join(out,id)
  mkdirSync(dir,{recursive:true})
  const started=Date.now()
  const record={id,command:[executable,...args],retry,startedAt:new Date(started).toISOString(),status:'running'}
  report.checks.push(record)
  save()
  console.log('\n▶ '+id)
  const log=createWriteStream(join(dir,'output.log'))
  const child=spawn(executable,args,{windowsHide:true,stdio:['ignore','pipe','pipe'],
    env:{...process.env,PLY2_DIST:dist,PLY2_EVIDENCE:resolve(dir),...env}})
  active=child
  const emit=chunk=>{log.write(chunk);process.stdout.write(chunk)}
  child.stdout.on('data',emit)
  child.stderr.on('data',emit)
  child.on('error',error=>emit(error.message+'\n'))
  await new Promise(done=>child.once('close',(code,signal)=>{
    Object.assign(record,{code,signal,elapsedMs:Date.now()-started,status:code===0?'passed':'failed'})
    log.end(done)
  }))
  active=undefined
  save()
  if (record.status==='failed') console.error('FAIL',id,'\n重跑',retry,'\n证据',dir)
  return record.status==='passed'
}
const node=(id,args,retry,env)=>check(id,process.execPath,args,retry,env)
const passed=()=>report.checks.every(r=>r.status==='passed')

async function run() {
  if (values['windows-smoke'] && process.platform!=='win32') throw Error('原生窗口烟测需要 Windows 与 WebView2')
  const focused=target.startsWith('ui/')||target.startsWith('scenario/')||['ui','scenarios'].includes(target)
  if (!focused) {
    await node('types',['node_modules/typescript/bin/tsc','--noEmit'],'npm run check')
    await node('unit',['--experimental-strip-types','--test','tests/*.test.mjs'],'npm test')
  }
  let built=true
  if (plan.ui.length || plan.scenarios.length || plan.shell) {
    built=await node('build',['scripts/build.mjs','--outdir',dist],'npm run build')
    if (built) report.frontend=frontendSnapshot(dist)
  }
  if (plan.native) await check('native','cargo',['test','--locked','--manifest-path','native/Cargo.toml'],'npm run verify -- native')
  if (built && plan.shell) await check('desktop','cargo',['test','--locked','--manifest-path','src-tauri/Cargo.toml'],'npm run verify -- native')
  if (!built) return
  for (const id of plan.scenarios) {
    const inject=id==='editor-save-conflict' && (values['inject-conflict'] || process.env.PLY2_INJECT_CONFLICT==='1')
    await node('scenario-'+id,['tests/scenarios/run.mjs',id,...(values.hold?['--hold']:[])],
      'npm run scenario -- '+id+(inject?' --inject-conflict':''),inject?{PLY2_INJECT_CONFLICT:'1'}:{})
  }
  for (const id of plan.ui) {
    await node('ui-'+id,['--experimental-strip-types','tests/'+id+'.mjs'],'npm run verify -- ui/'+id)
  }
  if (values['windows-smoke'] || (target==='deliver' && process.platform==='win32' && !process.env.CI)) {
    await check('windows-smoke','pwsh',['-NoProfile','-File','scripts/test-windows.ps1','-ProjectsOnly'],
      'pwsh -NoProfile -File scripts/test-windows.ps1 -ProjectsOnly',{PLY2_TAURI_DIST:tauriFrontend(dist)})
  }
  if (target!=='deliver'||!passed()) return
  if (!await node('benchmark',['scripts/benchmark.mjs','self-check','all'],'npm run benchmark -- self-check all')) return
  const cargoTarget=resolve('.cache','delivery',runId.slice(-8))
  mkdirSync(cargoTarget,{recursive:true})
  const config=resolve(out,'tauri.delivery.json')
  writeFileSync(config,JSON.stringify({build:{beforeBuildCommand:null,frontendDist:tauriFrontend(dist)}}))
  if (report.frontend!==frontendSnapshot(dist)) throw Error('验收后前端文件发生变化')
  if (!await node('package',['node_modules/@tauri-apps/cli/tauri.js','build','--config',config],
    'npm run deliver',{CARGO_TARGET_DIR:cargoTarget,CARGO_BUILD_BUILD_DIR:cargoTarget})) return
  const after=sourceSnapshot()
  if (after.sha256!==report.source.sha256 || after.commit!==report.source.commit || report.frontend!==frontendSnapshot(dist))
    throw Error('构建期间源码发生变化，请重新执行 npm run deliver')
  report.bundles=collectBundles(join('artifacts',runId),cargoTarget)
}

try {
  await run()
  report.status=passed()?'passed':'failed'
} catch(error) {
  report.status='failed'
  report.error=String(error)
  console.error(error)
}
report.elapsedMs=Date.now()-start
save()
if (report.bundles) {
  const dir=join('artifacts',runId)
  copyFileSync(join(out,'report.json'),join(dir,'report.json'))
  writeFileSync(join(dir,'SHA256SUMS'),report.bundles.map(b=>b.sha256+'  '+b.file+'\n').join(''))
  console.log('交付目录',dir)
}
const failed=report.checks.filter(r=>r.status!=='passed')
console.log('\n'+report.status.toUpperCase(),target,report.checks.length-failed.length+'/'+report.checks.length,
  Math.round(report.elapsedMs/1000)+'s',join(out,'report.json'))
for (const item of failed) console.error('  '+item.id+' → '+item.retry)
if (report.status!=='passed') process.exitCode=1
