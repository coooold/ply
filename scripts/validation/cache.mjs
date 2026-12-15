import {execFileSync} from 'node:child_process'
import {createHash,randomUUID} from 'node:crypto'
import {copyFileSync,cpSync,existsSync,mkdirSync,readFileSync,readdirSync,readlinkSync,realpathSync,renameSync,rmSync,statSync,utimesSync,writeFileSync} from 'node:fs'
import {basename,delimiter,dirname,join,resolve} from 'node:path'
import {setTimeout as sleep} from 'node:timers/promises'
import {frontendSnapshot} from './source.mjs'

const digest=parts=>createHash('sha256').update(JSON.stringify(parts)).digest('hex')
const hashFile=path=>createHash('sha256').update(readFileSync(path)).digest('hex')
const version=(program,args)=>execFileSync(program,args,{encoding:'utf8',windowsHide:true,timeout:10000}).trim()

export function verificationRoot() {
  return resolve(process.env.PLY_VERIFY_CACHE_DIR || '.cache/validation')
}

function environmentKey(key,value) {
  const name=key.toLowerCase()
  const comparable=path=>process.platform==='win32'?path.toLowerCase():path
  const cwd=comparable(process.cwd())
  if (name==='path') {
    const localBin=comparable(resolve('node_modules','.bin'))
    return [name,value.split(delimiter).map(path=>comparable(path)===localBin?'$WORKSPACE_NODE_BIN':path)]
  }
  if (name==='npm_config_local_prefix' && comparable(value)===cwd) return [name,'$WORKSPACE']
  return [name,value]
}

export function nodeInputs(driver) {
  const modules=resolve('node_modules')
  // Hash installed bytes as well as package-lock.json in the source snapshot.
  // A missing, modified or platform-specific install must yield a different result.
  if (!existsSync(modules)) return
  const dependencies=[]
  for (const entry of readdirSync(modules,{recursive:true,withFileTypes:true})) {
    const relative=join(entry.parentPath.slice(modules.length),entry.name)
    if (entry.isSymbolicLink()) {
      // npm's generated Unix launchers point to packages already covered here.
      if (entry.parentPath===join(modules,'.bin')) {
        dependencies.push([relative,readlinkSync(join(entry.parentPath,entry.name))])
        continue
      }
      return
    }
    if (entry.isFile()) dependencies.push([relative,hashFile(join(entry.parentPath,entry.name))])
  }
  dependencies.sort(([a],[b])=>a<b?-1:a>b?1:0)
  const scripts=['verify.mjs',...readdirSync(join(driver,'validation')).sort()
    .filter(file=>file.endsWith('.mjs')).map(file=>'validation/'+file)]
  const configEnv=Object.entries(process.env)
    .filter(([key])=>/^(?:CI$|TZ$|LANG$|LC_|PATH$|NODE_|ESBUILD_|GIT_|npm_config_)/i.test(key))
    .map(([key,value])=>environmentKey(key,value))
    .sort(([a],[b])=>a<b?-1:a>b?1:0)
  return digest({
    platform:process.platform,arch:process.arch,node:hashFile(process.execPath),git:version('git',['--version']),
    dependencies,configEnv,driver:scripts.map(file=>[file,hashFile(join(driver,file))])
  })
}

export function rustTargets(root) {
  const configEnv=Object.entries(process.env)
    .filter(([key])=>/^(?:RUST|CARGO_BUILD_TARGET$|CARGO_BUILD_RUST|CC(?:_|$)|CXX(?:_|$)|VCINSTALLDIR$|VCTOOLS|WINDOWSSDK)/i.test(key))
    .sort(([a],[b])=>a<b?-1:a>b?1:0)
  const toolchain=digest([
    process.platform,process.arch,version('cargo',['--version','--verbose']),version('rustc',['--version','--verbose']),configEnv
  ])
  return join(root,'cargo',toolchain.slice(0,16))
}

// Keep shared dependency artifacts, but Cargo's local crate fingerprints may
// overlap across snapshots with older mtimes. Call under the target's lock.
export async function withRustCheckout(target,run,{cwd=process.cwd(),refresh=false}={}) {
  const checkout=realpathSync.native(cwd)
  const {dev,ino,birthtimeNs}=statSync(checkout,{bigint:true})
  const owner=digest([checkout,String(dev),String(ino),String(birthtimeNs)])
  const stamp=join(target,'.ply-checkout-v1')
  let previous
  try {previous=readFileSync(stamp,'utf8')}
  catch (error) {if (error.code!=='ENOENT') throw error}
  const clean=existsSync(target)&&(refresh||previous!==owner)
  // A failed or interrupted switch must not leave the old checkout authorized.
  if (clean) rmSync(stamp,{force:true})
  const passed=await run(clean)
  if (passed && (clean||previous!==owner)) {
    mkdirSync(target,{recursive:true})
    writeFileSync(stamp,owner)
  }
  return passed
}

function processRunning(pid) {
  try {process.kill(pid,0);return true}
  catch(error) {return error.code!=='ESRCH'}
}

export async function withLock(path,assertRunning,run) {
  mkdirSync(dirname(path),{recursive:true})
  const owner=process.pid+'-'+randomUUID()
  const pending=path+'.'+owner
  mkdirSync(pending)
  writeFileSync(join(pending,'owner'),owner)
  try {
    for (;;) {
      assertRunning()
      try {
        renameSync(pending,path)
        break
      } catch(error) {
        if (!existsSync(path)) {
          if (['EEXIST','ENOTEMPTY','EPERM','EACCES'].includes(error.code)) {
            await sleep(250)
            continue
          }
          throw error
        }
        let lockOwner
        try {lockOwner=readFileSync(join(path,'owner'),'utf8')}
        catch(error) {if (error.code==='ENOENT') continue;throw error}
        if (/^\d+-[a-f\d-]+$/.test(lockOwner) && !processRunning(Number(lockOwner.split('-')[0]))) {
          // All waiters on a dead owner use one destination. Its existing
          // nonempty directory prevents racing waiters from moving a new lock.
          try {renameSync(path,join(dirname(path),'stale-'+basename(path)+'-'+lockOwner))}
          catch(error) {if (!['EEXIST','ENOTEMPTY','EPERM','EACCES','ENOENT'].includes(error.code)) throw error}
        }
        await sleep(250)
      }
    }
    try {return await run()}
    finally {
      renameSync(path,pending)
    }
  } finally {
    rmSync(pending,{recursive:true,force:true})
  }
}

export function resultCache(root,assertRunning) {
  return async ({input,command,log,artifact,stillCurrent},run)=>{
    if (!input) return run()
    const key=digest({input,command})
    const entry=join(root,'checks',key)
    const saved=join(entry,'result.json')
    function restore() {
      try {
        const result=JSON.parse(readFileSync(saved,'utf8'))
        if (result.key!==key || hashFile(join(entry,'output.log'))!==result.log) return false
        if (artifact && frontendSnapshot(join(entry,'dist'))!==result.frontend) return false
      } catch {return false}
      copyFileSync(join(entry,'output.log'),log)
      if (artifact) cpSync(join(entry,'dist'),artifact,{recursive:true})
      const now=new Date()
      utimesSync(entry,now,now)
      return true
    }
    // Cache eviction and restoration share this lock, including cache hits.
    return withLock(entry+'.lock',assertRunning,async()=>{
      if (restore()) return {code:0,signal:null,cache:{key,hit:true}}
      const result=await run()
      if (result.code!==0 || result.signal!==null || !stillCurrent()) return result
      const pending=entry+'.'+randomUUID()
      mkdirSync(pending)
      try {
        copyFileSync(log,join(pending,'output.log'))
        if (artifact) cpSync(artifact,join(pending,'dist'),{recursive:true})
        const manifest={key,log:hashFile(join(pending,'output.log')),
          frontend:artifact?frontendSnapshot(join(pending,'dist')):undefined}
        writeFileSync(join(pending,'result.json'),JSON.stringify(manifest)+'\n')
        rmSync(entry,{recursive:true,force:true})
        renameSync(pending,entry)
      } finally {
        rmSync(pending,{recursive:true,force:true})
      }
      return {...result,cache:{key,hit:false}}
    })
  }
}
