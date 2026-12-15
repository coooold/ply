import {execFileSync} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {lstatSync,mkdirSync,readFileSync,readdirSync,realpathSync,renameSync,rmSync,unlinkSync,writeFileSync} from 'node:fs'
import {basename,dirname,isAbsolute,join,relative,resolve,sep} from 'node:path'
import {pathToFileURL} from 'node:url'
import {parseArgs} from 'node:util'
import {withLock} from './validation/cache.mjs'

const day=86_400_000
const gib=1024**3
const defaults={reportCount:30,reportAge:14*day,isolatedCount:2,bundleCount:3,softBytes:15*gib,hardBytes:20*gib}
const runName=/^\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d\.\d{3}Z-[a-f0-9]{8}$/
const jobName=/^[a-f0-9]{10}$/
const releaseName=/^auto-([a-f0-9]{10})(?:-r[1-9]\d*)?$/
const isolatedName=/^dev-[a-z0-9][a-z0-9-]{0,31}$/
const checkoutName=/^(?:base|before|code|task|develop|repair|product|technical|plan|test|review|accept|review-source|edit|v|verified)-[A-Za-z0-9]{6}$/
const terminal=new Set(['passed','failed','interrupted'])
const suiteNames=['native','desktop','release']

function stat(path){
  try{return lstatSync(path)}
  catch(error){if(!['ENOENT','ENOTDIR'].includes(error.code))throw error}
}

// All paths below the repository are checked one component at a time. In
// particular a symlink or junction at .cache/auto, a job, or a child is not
// permission to inspect or remove files in its destination.
function directory(root,...parts){
  let path=root
  for(const part of parts){
    path=join(path,part)
    if(!stat(path)?.isDirectory()) return
  }
  return path
}

function json(path){
  if(!stat(path)?.isFile())return
  try{return JSON.parse(readFileSync(path,'utf8'))}
  catch(error){if(!(error instanceof SyntaxError) && error.code!=='ENOENT')throw error}
}

function processRunning(pid){
  if(!Number.isSafeInteger(pid)||pid<1)return false
  try{process.kill(pid,0);return true}
  catch(error){return error.code!=='ESRCH'}
}

function children(parent){
  if(!parent)return []
  try{return readdirSync(parent,{withFileTypes:true}).filter(item=>item.isDirectory()).map(item=>item.name)}
  catch(error){if(error.code!=='ENOENT')throw error;return []}
}

function bytesAt(path,info=stat(path)){
  if(!info)return 0
  let bytes=info.blocks>0?info.blocks*512:info.size
  if(info.isDirectory()){
    try{
      for(const name of readdirSync(path))bytes+=bytesAt(join(path,name))
    }catch(error){if(!['ENOENT','ENOTDIR'].includes(error.code))throw error}
  }
  return bytes
}

function usageAt(root,cache,artifacts){
  const usage={}
  let bytes=0
  const add=(label,total)=>{
    usage[label]=(usage[label]??0)+total
    bytes+=total
  }
  function visit(path,levels){
    const info=stat(path)
    if(!info)return
    if(!levels || !info.isDirectory()){
      const label=info.isDirectory()?relative(root,path):join(relative(root,dirname(path)),'[文件]')
      add(label,bytesAt(path,info))
      return
    }
    add(join(relative(root,path),'[文件]'),info.blocks>0?info.blocks*512:info.size)
    try{
      for(const name of readdirSync(path))visit(join(path,name),name==='validation'?levels-1:0)
    }catch(error){if(!['ENOENT','ENOTDIR'].includes(error.code))throw error}
  }
  if(cache)visit(cache,2)
  if(artifacts)visit(artifacts,0)
  return {usage,bytes}
}

function newest(items){
  return items.sort((a,b)=>b.time-a.time||(a.name<b.name?1:-1))
}

function acquireFile(path){
  try{writeFileSync(path,String(process.pid),{flag:'wx'})}
  catch(error){if(['EEXIST','ENOENT'].includes(error.code))return;throw error}
  return ()=>unlinkSync(path)
}

// Same nonempty-directory lock as verification, but pruning never waits for an
// in-use entry or attempts to recover a dead owner's lock.
function acquireCheck(path){
  if(stat(path))return
  const owner=process.pid+'-'+randomUUID()
  const pending=path+'.'+owner
  mkdirSync(pending)
  try{
    writeFileSync(join(pending,'owner'),owner)
    try{renameSync(pending,path)}
    catch(error){
      if(['EEXIST','ENOTEMPTY','EPERM','EACCES','ENOENT'].includes(error.code))return
      throw error
    }
    return ()=>{
      renameSync(path,pending)
      rmSync(pending,{recursive:true,force:true})
    }
  }finally{rmSync(pending,{recursive:true,force:true})}
}

function lockedWork(lock,work,dryRun,acquire=acquireFile){
  if(stat(lock))return
  if(dryRun){work();return}
  const release=acquire(lock)
  if(release)try{work()}finally{release()}
}

function remove(root,path,dryRun,deleted){
  const local=relative(root,path)
  const parts=local.split(sep)
  if(!local||isAbsolute(local)||parts.includes('..')||!directory(root,...parts.slice(0,-1)))return
  const info=stat(path)
  if(!info || !(info.isFile()||info.isDirectory()))return
  const bytes=bytesAt(path,info)
  if(!dryRun)rmSync(path,{recursive:info.isDirectory(),force:true})
  deleted.push({path:local,bytes})
}

function checkoutState(dir,state){
  const done=state?.done
  const entries=Object.entries(done??{}).filter(([key])=>key==='snapshot'||/^r\d+-candidate$/.test(key))
  const protectedNames=new Set()
  for(const [,item] of entries){
    if(typeof item?.cwd!=='string') continue
    const path=resolve(item.cwd)
    const name=basename(path)
    if(!checkoutName.test(name)||!stat(path)?.isDirectory())continue
    if(dirname(realpathSync(path))===dir)protectedNames.add(name)
  }
  return protectedNames
}

function trackedPaths(cwd,paths){
  const env={...process.env}
  for(const key of Object.keys(env))if(/^GIT_/i.test(key))delete env[key]
  try{
    return execFileSync('git',['ls-files','-z','--',...paths],{cwd,env,encoding:'utf8',windowsHide:true})
      .split('\0').filter(Boolean)
  }catch{return undefined}
}

function autoCheckout(cwd){
  const metadata=directory(cwd,'.git')
  if(!metadata || !stat(join(metadata,'config'))?.isFile())return false
  return /^\[ply2?\]\r?\n[^[]*^\s*autopilot\s*=\s*true\s*$/m.test(readFileSync(join(metadata,'config'),'utf8'))
}

function jobFiles(root,dir,state,dryRun,deleted){
  const preserved=checkoutState(dir,state)
  if(!preserved.size)return
  for(const name of children(dir)){
    const cwd=directory(dir,name)
    if(!cwd)continue
    if(name==='deps' || (checkoutName.test(name) && !preserved.has(name)
      && (name.startsWith('verified-') || autoCheckout(cwd)))){
      remove(root,cwd,dryRun,deleted)
    }else if(preserved.has(name) && directory(cwd,'.git')){
      const paths=['node_modules','dist','native/target','src-tauri/target','src-tauri/gen']
        .filter(path=>directory(cwd,...path.split('/')))
      if(paths.length){
        const tracked=trackedPaths(cwd,paths)
        if(tracked)for(const path of paths){
          if(!tracked.some(file=>file===path||file.startsWith(path+'/')))remove(root,join(cwd,path),dryRun,deleted)
        }
      }
      // Keep the run reports and logs that delivery history links to. The
      // frontend snapshots and copied platform bundles can be regenerated.
      const runs=directory(cwd,'.cache','runs')
      for(const run of reports(runs)){
        const dist=directory(run.path,'dist')
        if(dist)remove(root,dist,dryRun,deleted)
      }
      const artifacts=directory(cwd,'artifacts')
      for(const release of releases(artifacts,()=>false)){
        for(const file of release.bundles)remove(root,file,dryRun,deleted)
      }
    }
  }
}

export function reclaimDeliveredJob(job){
  const root=realpathSync(job.root)
  const id=job.state?.id
  if(!jobName.test(id??''))return []
  const dir=directory(root,'.cache','auto',id)
  if(!dir||realpathSync(job.dir)!==dir)return []
  const lock=join(dir,'owner')
  if(!stat(lock)?.isFile()||readFileSync(lock,'utf8').trim()!==String(process.pid))return []
  const state=json(join(dir,'state.json'))
  const deleted=[]
  if(state?.id===id && state.status==='delivered')jobFiles(root,dir,state,false,deleted)
  return deleted
}

function reports(parent){
  return newest(children(parent).filter(name=>runName.test(name)).flatMap(name=>{
    const path=directory(parent,name)
    if(!path)return []
    const report=json(join(path,'report.json'))
    if(report?.runId!==name || !terminal.has(report.status) || processRunning(report.pid))return []
    const time=Date.parse(report.startedAt)
    return [{name,path,time:Number.isFinite(time)?time+(Number(report.elapsedMs)||0):stat(path)?.mtimeMs??0}]
  }))
}

function releases(parent,protectedJob){
  return newest(children(parent).flatMap(name=>{
    const match=releaseName.exec(name)
    if(!match&&!runName.test(name))return []
    const path=directory(parent,name)
    if(!path)return []
    const report=json(join(path,'report.json'))
    const manifest=join(path,'SHA256SUMS')
    if(report?.status!=='passed'||report.target!=='deliver'||processRunning(report.pid)||(!match&&report.runId!==name)||
      !Array.isArray(report.bundles)||!stat(manifest)?.isFile())return []
    if(!report.bundles.every(bundle=>typeof bundle?.file==='string'&&
      /^(?:[^/\\\r\n]+\.dmg|Ply2?\.exe)$/.test(bundle.file)&&/^[a-f0-9]{64}$/.test(bundle.sha256))) return []
    if(readFileSync(manifest,'utf8')!==report.bundles.map(bundle=>bundle.sha256+'  '+bundle.file+'\n').join(''))return []
    const bundles=report.bundles.map(bundle=>join(path,bundle.file)).filter(file=>stat(file)?.isFile())
    if(!bundles.length)return []
    return [{name,path,bundles,jobId:match?.[1],protected:match&&protectedJob(match[1]),time:stat(manifest)?.mtimeMs??0}]
  }))
}

export function manageCache(repository,{mode='stats',dryRun=false,now=Date.now(),limits={}}={}){
  if(!['stats','prune','clean'].includes(mode))throw Error('请选择 stats、prune 或 clean')
  const policy={...defaults,...limits}
  const root=realpathSync(repository)
  const cache=directory(root,'.cache')
  const artifacts=directory(root,'artifacts')
  const {usage,bytes:beforeBytes}=usageAt(root,cache,artifacts)
  const deleted=[]
  const prune=mode!=='stats'
  const clean=mode==='clean'
  let accounted=0,reclaimed=0
  const total=()=>{
    while(accounted<deleted.length)reclaimed+=deleted[accounted++].bytes
    return Math.max(0,beforeBytes-reclaimed)
  }
  if(prune){
    const auto=cache&&directory(cache,'auto')
    const readState=path=>json(join(path,'state.json'))
    const protectedJob=id=>{
      const path=auto&&directory(auto,id)
      return path && (stat(join(path,'owner'))||readState(path)?.status!=='delivered')
    }
    for(const id of children(auto).filter(name=>jobName.test(name))){
      const path=directory(auto,id)
      if(!path)continue
      lockedWork(join(path,'owner'),()=>{
        const state=readState(path)
        if(state?.id!==id)return
        if(state.status==='delivered')jobFiles(root,path,state,dryRun,deleted)
        const deps=directory(path,'deps')
        if(deps&&['blocked','interrupted'].includes(state.status)&&now-Date.parse(state.updated)>3*day)
          remove(root,deps,dryRun,deleted)
      },dryRun)
    }
    const runs=reports(cache&&directory(cache,'runs'))
    const retainedRuns=[]
    for(const [index,run] of runs.entries()){
      if(clean||index>=policy.reportCount||now-run.time>policy.reportAge)remove(root,run.path,dryRun,deleted)
      else retainedRuns.push(run)
    }
    const isolated=cache&&directory(cache,'isolated')
    const cold=newest(children(isolated).filter(name=>isolatedName.test(name)).flatMap(name=>{
      const path=directory(isolated,name)
      if(!path||stat(join(path,'running.lock')))return []
      const generated=['target','dist'].filter(part=>directory(path,part))
      if(!generated.length)return []
      const time=stat(join(path,'tauri.dev.json'))?.mtimeMs??stat(path)?.mtimeMs??0
      return [{name,path,time,generated}]
    }))
    for(const [index,item] of cold.entries()){
      if(!clean&&index<policy.isolatedCount)continue
      lockedWork(join(item.path,'running.lock'),()=>{
        for(const name of item.generated)remove(root,join(item.path,name),dryRun,deleted)
      },dryRun)
    }
    const checks=cache&&directory(cache,'validation','checks')
    const idle=newest(children(checks).filter(name=>/^[a-f0-9]{64}$/.test(name)).flatMap(name=>{
      const path=directory(checks,name)
      if(!path||stat(path+'.lock')||json(join(path,'result.json'))?.key!==name)return []
      return [{name,path,time:stat(path)?.mtimeMs??0}]
    })).reverse()
    const evict=({path})=>lockedWork(path+'.lock',()=>remove(root,path,dryRun,deleted),dryRun,acquireCheck)
    const recent=[]
    for(const entry of idle){
      if(clean||now-entry.time>policy.reportAge)evict(entry)
      else recent.push(entry)
    }
    for(const [index,release] of releases(artifacts,protectedJob).entries()){
      if(index>=policy.bundleCount&&!release.protected){
        const path=release.jobId&&auto&&directory(auto,release.jobId)
        const discard=()=>{for(const file of release.bundles)remove(root,file,dryRun,deleted)}
        if(!path)discard()
        else lockedWork(join(path,'owner'),()=>{if(readState(path)?.status==='delivered')discard()},dryRun)
      }
    }
    for(const entry of recent){
      if(total()<=policy.softBytes)break
      evict(entry)
    }
    // The suite lock's creation and removal refreshes the toolchain directory
    // mtime. Keeping two most recently active toolchains avoids starting
    // rustup for routine maintenance, including after a toolchain upgrade.
    const cargo=cache&&directory(cache,'validation','cargo')
    const toolchains=newest(children(cargo).filter(name=>/^[a-f0-9]{16}$/.test(name)).flatMap(name=>{
      const path=directory(cargo,name)
      if(!path||!suiteNames.some(suite=>directory(path,suite)))return []
      return [{name,path,time:stat(path)?.mtimeMs??0}]
    }))
    const pressure=total()>policy.hardBytes
    for(const item of toolchains.slice(2).reverse()){
      if(now-item.time<=policy.reportAge && (!pressure||total()<=policy.softBytes))continue
      for(const suite of suiteNames){
        const target=directory(item.path,suite)
        if(target && (stat(join(target,'.rustc_info.json'))?.isFile()||stat(join(target,'CACHEDIR.TAG'))?.isFile())){
          lockedWork(target+'.lock',()=>remove(root,target,dryRun,deleted),dryRun,acquireCheck)
        }
      }
    }
    if(total()>policy.hardBytes)for(const run of retainedRuns.reverse()){
      if(total()<=policy.softBytes)break
      const dist=directory(run.path,'dist')
      if(dist)remove(root,dist,dryRun,deleted)
    }
  }
  const afterBytes=total()
  return {mode,dryRun,usage,beforeBytes,afterBytes,deleted,softBytes:policy.softBytes,hardBytes:policy.hardBytes,
    overSoftLimit:afterBytes>policy.softBytes,overHardLimit:afterBytes>policy.hardBytes}
}

export async function autoPruneCache(repository,{now=Date.now()}={}){
  const root=realpathSync(repository)
  const cache=directory(root,'.cache')
  if(!cache)return
  const stamp=join(cache,'maintenance.json')
  const last=()=>json(stamp)?.prunedAt
  if(now-last()<day)return
  return withLock(join(cache,'maintenance.lock'),()=>{},()=>{
    if(now-last()<day)return
    const result=manageCache(root,{mode:'prune',now})
    const pending=join(cache,'maintenance-'+randomUUID()+'.json')
    try{
      writeFileSync(pending,JSON.stringify({prunedAt:now})+'\n',{flag:'wx'})
      renameSync(pending,stamp)
    }finally{rmSync(pending,{force:true})}
    return result
  })
}

if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  try{
    const {positionals,values}=parseArgs({allowPositionals:true,options:{
      'dry-run':{type:'boolean'},json:{type:'boolean'},help:{type:'boolean'}
    }})
    if(values.help)console.log('node scripts/cache.mjs stats|prune|clean [--dry-run] [--json]')
    else{
      if(positionals.length!==1)throw Error('请指定 stats、prune 或 clean')
      if(positionals[0]==='auto'&&values['dry-run'])throw Error('预览请使用 prune --dry-run')
      const result=positionals[0]==='auto'?await autoPruneCache(process.cwd()):
        manageCache(process.cwd(),{mode:positionals[0],dryRun:values['dry-run']})
      if(result&&values.json)console.log(JSON.stringify(result,null,2))
      else if(result){
        const size=bytes=>(bytes/gib).toFixed(2)+' GiB'
        console.log('缓存与交付物：'+size(result.beforeBytes)+' → '+size(result.afterBytes)+
          '（软目标 '+size(result.softBytes)+'，硬目标 '+size(result.hardBytes)+'）')
        const detail=bytes=>bytes>=gib?size(bytes):bytes>=1024**2?(bytes/1024**2).toFixed(1)+' MiB':
          bytes>=1024?(bytes/1024).toFixed(1)+' KiB':bytes+' B'
        if(result.mode==='stats')for(const [path,bytes] of Object.entries(result.usage))
          if(bytes)console.log(detail(bytes)+'  '+path)
        for(const item of result.deleted)console.log((result.dryRun?'将清理 ':'已清理 ')+item.path)
        if(result.overHardLimit)console.log('仍超硬目标；保留运行中任务、恢复断点、用户数据和共享 Cargo 缓存。')
      }
    }
  }catch(error){console.error(error.message);process.exitCode=1}
}
