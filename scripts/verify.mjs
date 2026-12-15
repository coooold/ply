import {spawn} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {mkdirSync,writeFileSync,createWriteStream,copyFileSync,cpSync,existsSync,readdirSync,rmSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {parseArgs} from 'node:util'
import {changedFilesSinceSnapshot,writeSourceSnapshot} from './validation/snapshot.mjs'
import {areas,changedPaths,chooseSuites,unitFiles} from './validation/suites.mjs'
import {sourceSnapshot,frontendSnapshot,collectBundles,tauriFrontend} from './validation/source.mjs'
import {nodeInputs,resultCache,rustTargets,verificationRoot,withLock,withRustCheckout} from './validation/cache.mjs'

const {positionals,values}=parseArgs({allowPositionals:true,options:{
  work:{type:'boolean'},name:{type:'string'},snapshot:{type:'string'},
  list:{type:'boolean'},json:{type:'boolean'},base:{type:'string'},'windows-smoke':{type:'boolean'}
}})
const [target='changed']=positionals
if (values.list) {
  const targets=['quick','build','check','changed',...Object.keys(areas),'native','all']
  if (values.json) {
    const list={targets}
    await new Promise(done=>process.stdout.write(JSON.stringify(list)+'\n',done))
  } else {
    const labels=targets.map(id=>['quick','changed'].includes(id)?id+' [--base REF | --snapshot FILE]':id)
    console.log('验证范围  '+labels.join('  '))
  }
  process.exit(0)
}
if (positionals.length>1) throw Error('请指定一个验证目标')
const name=values.name??'default'
if (values.name!==undefined&&!values.work) throw Error('--name 仅用于 npm run work')
if (values.work&&(!/^[\p{L}\p{N}_-]{1,64}$/u.test(name)||!['start','quick','changed'].includes(target)))
  throw Error('npm run work -- [start|quick|changed] [--name 名称]')
if ([values.work,values.snapshot!==undefined,values.base!==undefined].filter(Boolean).length>1)
  throw Error('需求快照、--snapshot 和 --base 只能选一种')
const snapshot=values.work?join('.cache','work','baseline-'+name+'.json'):values.snapshot
if (values.work&&target==='start') {
  writeSourceSnapshot(process.cwd(),snapshot)
  console.log('已记录需求基线',snapshot)
  // A cold cache can contain gigabytes of files. Its daily sweep must not
  // delay the first edit or keep the caller's output pipes open.
  const sweep=spawn(process.execPath,[join(import.meta.dirname,'cache.mjs'),'auto'],
    {detached:true,stdio:'ignore',windowsHide:true})
  sweep.on('error',error=>console.warn('缓存回收启动失败：',error.message))
  sweep.unref()
  await new Promise(done=>process.stdout.write('',done))
  process.exit(0)
}
const scoped=['quick','changed'].includes(target)
if (!scoped&&(values.base!==undefined||snapshot!==undefined)) throw Error('基线仅用于 quick 或 changed')
if (snapshot!==undefined&&!existsSync(snapshot))
  throw Error('未找到基线 '+snapshot+(values.work?'，修改前先运行 npm run work -- start --name '+name:''))
const paths=snapshot!==undefined?changedFilesSinceSnapshot(process.cwd(),snapshot):scoped?changedPaths(values.base):[]
const plan=chooseSuites(target,paths,{snapshot:snapshot!==undefined})
if (snapshot) console.log('本次变更',paths.length,'个文件，选中',plan.tests.length,'个测试文件',plan.native?'，含原生验证':'')
const runId=new Date().toISOString().replaceAll(':','-')+'-'+randomUUID().slice(0,8)
const out=join('.cache','runs',runId)
const dist=resolve(out,'dist')
mkdirSync(out,{recursive:true})
const start=Date.now()
const report={runId,target,pid:process.pid,platform:process.platform,startedAt:new Date(start).toISOString(),
  source:sourceSnapshot(),snapshot,paths,plan,status:'running',checks:[]}
const cacheRoot=verificationRoot()
const assertRunning=()=>{if (interrupted) throw Error(interrupted)}
const cached=resultCache(cacheRoot,assertRunning)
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

async function check(id,executable,args,retry,{env={},input,artifact,before}={}) {
  assertRunning()
  const dir=join(out,id)
  mkdirSync(dir,{recursive:true})
  const started=Date.now()
  const record={id,command:[executable,...args],retry,startedAt:new Date(started).toISOString(),status:'running'}
  report.checks.push(record)
  save()
  console.log('\n▶ '+id)
  const logPath=join(dir,'output.log')
  const command=[id,executable,...args.map(arg=>arg===artifact?'$BUILD_OUTPUT':arg)]
  const result=await cached({input:input&&[report.source.sha256,input],command,log:logPath,artifact,
    stillCurrent:()=>!interrupted&&sourceSnapshot().sha256===report.source.sha256},async()=>{
    assertRunning()
    const log=createWriteStream(logPath)
    const emit=chunk=>{log.write(chunk);process.stdout.write(chunk)}
    const execute=(program,argv)=>{
      assertRunning()
      const child=spawn(program,argv,{windowsHide:true,stdio:['ignore','pipe','pipe'],
        env:{...process.env,...env}})
      active=child
      child.stdout.on('data',emit)
      child.stderr.on('data',emit)
      child.on('error',error=>emit(error.message+'\n'))
      return new Promise(done=>child.once('close',(code,signal)=>done({code,signal})))
    }
    try {
      if (before) {
        const result=await execute(...before)
        if (result.code!==0) return result
      }
      return await execute(executable,args)
    } finally {
      active=undefined
      await new Promise(done=>log.end(done))
    }
  })
  assertRunning()
  Object.assign(record,result,{elapsedMs:Date.now()-started,status:result.code===0?'passed':'failed'})
  if (result.cache?.hit) console.log('复用通过结果',id)
  save()
  if (record.status==='failed') console.error('FAIL',id,'\n重跑',retry,'\n证据',dir)
  return record.status==='passed'
}
const node=(id,args,retry,options)=>check(id,process.execPath,args,retry,options)
const passed=()=>report.checks.every(r=>r.status==='passed')

function cargoEnvironment(cargoTarget) {
  return {CARGO_TARGET_DIR:cargoTarget,CARGO_BUILD_BUILD_DIR:cargoTarget}
}

function cargoClean(manifest,packages) {
  return ['cargo',['clean','--locked','--manifest-path',manifest,...packages.flatMap(pkg=>['-p',pkg])]]
}

async function cargoTest(cargoRoot,id,manifest,packages) {
  const cargoTarget=join(cargoRoot,id)
  const env=cargoEnvironment(cargoTarget)
  const retry='npm run verify -- native'
  await withLock(cargoTarget+'.lock',assertRunning,()=>withRustCheckout(cargoTarget,clean=>{
    const before=clean?cargoClean(manifest,packages):undefined
    return check(id,'cargo',['test','--locked','--manifest-path',manifest],retry,{env,before})
  },{refresh:target==='deliver'}))
}

async function run() {
  if (values['windows-smoke'] && process.platform!=='win32') throw Error('原生窗口烟测需要 Windows 与 WebView2')
  // A local edit loop reruns the selected tests directly. Avoid reading all
  // installed dependency bytes for a cache key on every keystroke.
  const local=!!snapshot||target==='quick'
  const input=local?undefined:nodeInputs(import.meta.dirname)
  const build=()=>node('build',['scripts/build.mjs','--outdir',dist],'npm run build',{input,artifact:dist})
  if (target==='build') {
    if (await build()) {
      report.frontend=frontendSnapshot(dist)
      cpSync(dist,resolve('dist'),{recursive:true})
    }
    return
  }
  const types=['node_modules/typescript/bin/tsc','--noEmit']
  if (local) {
    const info=join('.cache','work','types.tsbuildinfo')
    await withLock(info+'.lock',assertRunning,()=>node('types',
      [...types,'--incremental','--tsBuildInfoFile',info],'npx tsc --noEmit'))
  } else await node('types',types,'npm run check',{input})
  // A failed independent proof already blocks this candidate. Report unrelated failures separately.
  const failedProof=['check','changed'].includes(target)&&process.env.PLY_AUTO_FAILED_PROOF
  const files=(areas[target]?.map(name=>'tests/'+name+'.test.mjs') ?? plan.tests ?? unitFiles())
    .filter(path=>path!==failedProof)
  if (files.length) await node('unit',['--experimental-strip-types','--test',...files],
    local?'node --experimental-strip-types --test '+files.join(' '):'npm test',{input})
  let built=true
  if (plan.shell || plan.build || values['windows-smoke']) {
    built=await build()
    if (built) report.frontend=frontendSnapshot(dist)
  }
  const cargoRoot=plan.native||plan.shell||values['windows-smoke']?rustTargets(cacheRoot):undefined
  if (plan.native) await cargoTest(cargoRoot,'native','native/Cargo.toml',['ply-store'])
  if (built && plan.shell) await cargoTest(cargoRoot,'desktop','src-tauri/Cargo.toml',['ply','ply-store'])
  if (!built) return
  if (values['windows-smoke'] || (target==='deliver' && process.platform==='win32' && !process.env.CI)) {
    const cargoTarget=join(cargoRoot,'release')
    await withLock(cargoTarget+'.lock',assertRunning,()=>check('windows-smoke','pwsh',
      ['-NoProfile','-File','scripts/test-windows.ps1','-ProjectsOnly'],
      'pwsh -NoProfile -File scripts/test-windows.ps1 -ProjectsOnly',
      {env:{PLY_TAURI_DIST:tauriFrontend(dist),PLY_SMOKE_TARGET:cargoTarget}}))
  }
  if (target!=='deliver'||!passed()) return
  if (!await node('benchmark',['scripts/benchmark.mjs','self-check','all'],'npm run benchmark -- self-check all')) return
  const cargoTarget=join(cargoRoot,'release')
  mkdirSync(cargoTarget,{recursive:true})
  const config=resolve(out,'tauri.delivery.json')
  writeFileSync(config,JSON.stringify({build:{beforeBuildCommand:null,frontendDist:tauriFrontend(dist)}}))
  if (report.frontend!==frontendSnapshot(dist)) throw Error('验收后前端文件发生变化')
  await withLock(cargoTarget+'.lock',assertRunning,async()=>{
    rmSync(join(cargoTarget,'release','ply.exe'),{force:true})
    const bundleDir=join(cargoTarget,'release','bundle','dmg')
    if (existsSync(bundleDir)) for (const file of readdirSync(bundleDir).filter(file=>file.endsWith('.dmg'))) {
      rmSync(join(bundleDir,file),{force:true})
    }
    if (!await node('package',['node_modules/@tauri-apps/cli/tauri.js','build','--config',config],
      'npm run deliver',{env:cargoEnvironment(cargoTarget),before:cargoClean('src-tauri/Cargo.toml',['ply','ply-store'])})) return
    const after=sourceSnapshot()
    if (after.sha256!==report.source.sha256 || after.commit!==report.source.commit || report.frontend!==frontendSnapshot(dist))
      throw Error('构建期间源码发生变化，请重新执行 npm run deliver')
    report.bundles=collectBundles(join('artifacts',runId),cargoTarget)
  })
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
