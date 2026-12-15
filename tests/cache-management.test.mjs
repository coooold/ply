import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {existsSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,symlinkSync,utimesSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname,join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {test} from 'node:test'
import {autoPruneCache,manageCache,reclaimDeliveredJob} from '../scripts/cache.mjs'

const day=86_400_000
const now=Date.UTC(2026,11,14)
function fixture(t){
  const root=realpathSync(mkdtempSync(join(tmpdir(),'ply-cache-')))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const path=local=>join(root,local)
  const put=(local,data='generated')=>{
    mkdirSync(dirname(path(local)),{recursive:true})
    writeFileSync(path(local),typeof data==='string'?data:JSON.stringify(data))
  }
  const exists=local=>existsSync(path(local))
  const age=(local,days)=>{
    const time=new Date(now-days*day)
    utimesSync(path(local),time,time)
  }
  return {root,path,put,exists,age}
}

const makeId=(age,index)=>new Date(now-age*day).toISOString().replaceAll(':','-')+'-'+index.toString(16).padStart(8,'0')

test('prune 的报告数量及期限、冷实例和安装包保留策略分别对应实际产物',t=>{
  const {root,put,exists,age}=fixture(t)
  const report=(days,n,status='passed')=>{
    const runId=makeId(days,n)
    put('.cache/runs/'+runId+'/report.json',{runId,status,startedAt:new Date(now-days*day).toISOString()})
    return '.cache/runs/'+runId
  }
  const latest=Array.from({length:31},(_,i)=>report(1,i))
  const expired=report(15,1)
  const running=report(28,2,'running')
  const isolated=(name,days,lock=false)=>{
    const dir='.cache/isolated/dev-'+name
    for(const part of ['project/user.txt','data/workspace.sqlite','webview/data','target/CACHEDIR.TAG','dist/index.html','tauri.dev.json'])
      put(dir+'/'+part)
    age(dir+'/tauri.dev.json',days)
    if(lock)put(dir+'/running.lock',String(process.pid))
    return dir
  }
  const [first,second,cold,active]=[isolated('first',1),isolated('second',2),isolated('old',4),isolated('active',8,true)]
  const published=Array.from({length:5},(_,i)=>{
    const dir='artifacts/auto-'+i.toString(16).padStart(10,'0')
    const sum='a'.repeat(64)
    put(dir+'/report.json',{target:'deliver',status:'passed',bundles:[{file:'Ply.exe',sha256:sum}]})
    put(dir+'/SHA256SUMS',sum+'  Ply.exe\n')
    for(const file of ['README.md','workflow.json','changes.patch','Ply.exe'])put(dir+'/'+file)
    age(dir+'/SHA256SUMS',i)
    return dir
  })
  put('.cache/auto/0000000003/state.json',{id:'0000000003',status:'blocked'})
  put('artifacts/manual/Ply.exe','外部产物')
  put('release/Ply.exe','独立打包')
  put('.ply/session/data','用户数据')
  const preview=manageCache(root,{mode:'prune',dryRun:true,now})
  assert.equal(exists(expired),true)
  const result=manageCache(root,{mode:'prune',now})
  assert.deepEqual(result.deleted,preview.deleted)
  assert.ok(result.beforeBytes>result.afterBytes)
  assert.ok(result.usage[join('.cache','isolated')]>0)
  assert.deepEqual(latest.filter(exists),latest.slice(1))
  assert.equal(exists(expired),false)
  assert.equal(exists(running),true)
  for(const dir of [first,second,active])assert.equal(exists(dir+'/target/CACHEDIR.TAG'),true)
  assert.equal(exists(cold+'/target'),false)
  assert.equal(exists(cold+'/dist'),false)
  for(const part of ['project/user.txt','data/workspace.sqlite','webview/data'])assert.equal(exists(cold+'/'+part),true)
  assert.deepEqual(published.filter(dir=>exists(dir+'/Ply.exe')),published.slice(0,4))
  for(const file of ['README.md','workflow.json','changes.patch','report.json','SHA256SUMS'])
    assert.equal(exists(published[4]+'/'+file),true)
  for(const dir of ['artifacts/manual/Ply.exe','release/Ply.exe','.ply/session/data'])assert.equal(exists(dir),true)
})

test('成功任务释放临时副本但保留可重新验收的 Git 断点；旧失败仅回收依赖池',t=>{
  const {root,path,put,exists}=fixture(t)
  const job=(id,status,days,owner=false)=>{
    const prefix='.cache/auto/'+id
    const state={id,status,updated:new Date(now-days*day).toISOString(),done:{
      snapshot:{cwd:path(prefix+'/base-xy1234')},'r1-candidate':{cwd:path(prefix+'/v-xy1234')}
    }}
    put(prefix+'/state.json',state)
    if(owner)put(prefix+'/owner',String(process.pid))
    for(const dir of ['base','v','develop']){
      const cwd=prefix+'/'+dir+'-xy1234'
      put(cwd+'/.git/config','[core]\n\trepositoryformatversion = 0\n[ply]\n\tautopilot = true\n')
      put(cwd+'/source.mjs')
    }
    put(prefix+'/deps/agent/key/node_modules/package/index.mjs')
    put(prefix+'/log-review-xy1234/output.log')
    put(prefix+'/publication.json')
    put(prefix+'/unknown-directory/user.txt')
    put(prefix+'/develop-ABC123/.git/config','[core]\n\trepositoryformatversion = 0\n')
    return {root,dir:path(prefix),prefix,state}
  }
  const delivered=job('1111111111','delivered',1,true)
  const blocked=job('2222222222','blocked',4)
  const fresh=job('3333333333','interrupted',2)
  const running=job('4444444444','running',27,true)
  const oldLocked=job('5555555555','interrupted',28,true)
  const tmp=delivered.prefix+'/develop-xy1234'
  manageCache(root,{mode:'prune',now})
  assert.equal(exists(tmp),true,'CLI 不得替持锁任务回收')
  assert.equal(exists(blocked.prefix+'/deps'),false)
  assert.equal(exists(blocked.prefix+'/develop-xy1234'),true)
  for(const item of [fresh,running,oldLocked])assert.equal(exists(item.prefix+'/deps'),true)
  assert.ok(reclaimDeliveredJob(delivered).length)
  assert.equal(exists(tmp),false)
  assert.equal(exists(delivered.prefix+'/deps'),false)
  for(const file of ['base-xy1234/source.mjs','v-xy1234/source.mjs','log-review-xy1234/output.log',
    'publication.json','unknown-directory/user.txt','develop-ABC123/.git/config','state.json','owner'])
    assert.equal(exists(delivered.prefix+'/'+file),true)
  assert.deepEqual(reclaimDeliveredJob(delivered),[])
})

test('硬限额下先回收可再生冷缓存，仍保留正在使用的条目和热工具链',t=>{
  const {root,put,exists,age}=fixture(t)
  const checks='.cache/validation/checks/'
  const check=(char,lock=false)=>{
    const key=char.repeat(64)
    put(checks+key+'/result.json',{key})
    if(lock)put(checks+key+'.lock/owner','正在使用')
    return checks+key
  }
  const [idle,locked]=[check('a'),check('b',true)]
  const cargo='.cache/validation/cargo/'
  const toolchain=(char,days)=>{
    const dir=cargo+char.repeat(16)
    put(dir+'/desktop/.rustc_info.json')
    age(dir,days)
    return dir
  }
  const [hot,recent,cold]=[toolchain('a',1),toolchain('b',2),toolchain('c',3)]
  put(cold+'/native/.rustc_info.json')
  put(cold+'/native.lock/owner','正在使用')
  age(cold,3)
  const result=manageCache(root,{mode:'prune',now,limits:{softBytes:0,hardBytes:1}})
  assert.equal(exists(idle),false)
  assert.equal(exists(locked),true)
  assert.equal(exists(hot+'/desktop'),true)
  assert.equal(exists(recent+'/desktop'),true)
  assert.equal(exists(cold+'/desktop'),false)
  assert.equal(exists(cold+'/desktop.lock'),false)
  assert.equal(exists(cold+'/native'),true)
  assert.equal(result.overHardLimit,true)
})

test('clean 保留仍在校验发布的报告且不跟随链接；日常回收能越过崩溃留下的锁',async t=>{
  const {root,path,put,exists}=fixture(t)
  put('user/0000000001/state.json',{id:'0000000001',status:'delivered'})
  put('user/0000000001/deps/project/data.txt','不属于缓存')
  mkdirSync(path('.cache'))
  symlinkSync(path('user'),path('.cache/auto'),process.platform==='win32'?'junction':'dir')
  const runId=makeId(20,2)
  const report='.cache/runs/'+runId+'/report.json'
  const add=()=>put(report,{runId,status:'failed',startedAt:new Date(now-20*day).toISOString()})
  const child=spawnSync(process.execPath,['-e','console.log(process.pid)'],{encoding:'utf8'})
  assert.equal(child.status,0,child.stderr)
  put('.cache/maintenance.lock/owner',child.stdout.trim()+'-abcd')
  add()
  assert.ok((await autoPruneCache(root,{now})).deleted.length)
  add()
  assert.equal(await autoPruneCache(root,{now:now+day-1}),undefined)
  assert.equal(exists(report),true)
  const publishingId=makeId(0,3)
  const publishing='.cache/runs/'+publishingId+'/report.json'
  put(publishing,{runId:publishingId,status:'passed',pid:process.pid,startedAt:new Date(now).toISOString()})
  const cli=spawnSync(process.execPath,[fileURLToPath(new URL('../scripts/cache.mjs',import.meta.url)),
    'clean','--json'],{cwd:root,encoding:'utf8'})
  assert.equal(cli.status,0,cli.stderr)
  assert.equal(JSON.parse(cli.stdout).mode,'clean')
  assert.equal(exists(report),false)
  assert.equal(exists(publishing),true)
  assert.equal(readFileSync(path('user/0000000001/deps/project/data.txt'),'utf8'),'不属于缓存')
})
