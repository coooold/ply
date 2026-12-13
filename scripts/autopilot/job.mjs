import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {randomUUID} from 'node:crypto'
import {existsSync,mkdirSync,mkdtempSync,readFileSync,writeFileSync,renameSync,unlinkSync,openSync,closeSync,appendFileSync} from 'node:fs'
import {dirname,join} from 'node:path'
import {agentEnvironment,stopProcessTree} from './agent.mjs'
import {publishDesign,traceTool} from './channel.mjs'

const stamp=()=>new Date().toISOString()
const json=path=>JSON.parse(readFileSync(path,'utf8'))
export function jobPath(root,id) {
  if(!/^[a-f0-9]{10}$/.test(id)) throw Error('请指定有效的任务编号')
  return join(root,'.cache','auto',id)
}
function running(pid){
  try{process.kill(pid,0);return true}catch(e){return e.code!=='ESRCH'}
}
export function readJob(root,id) {
  const dir=jobPath(root,id)
  const data=json(join(dir,'state.json'))
  const owner=join(dir,'owner')
  if(data.status==='running' && (!existsSync(owner)||!running(Number(readFileSync(owner,'utf8'))))) data.status='interrupted'
  return data
}

export function jobStatus(root,id){
  const {request,status,stage,rounds,error,output,updated,done}=readJob(root,id)
  const dir=jobPath(root,id)
  const result={id,request,status,stage,completed:Object.keys(done),rounds:rounds.length,error,output,updated,dir}
  if(status==='interrupted'||status==='blocked') result.resume='npm run auto -- --resume '+id
  const history=join(dir,'history.jsonl')
  if(status!=='running'||!existsSync(history)) return result
  for(const row of readFileSync(history,'utf8').trimEnd().split('\n').reverse()){
    let event
    try {event=JSON.parse(row)}catch{continue}
    if(!event.detail.startsWith(dir)) continue
    const path=event.detail
    if(path.endsWith('output.log')&&existsSync(path)){
      const log=readFileSync(path,'utf8').trimEnd().split(/\r?\n/)
      result.command={name:event.name,log:path,lastLine:log.at(-1).slice(0,400)}
      break
    }
    const stderr=join(path,'stderr.log')
    if(!existsSync(stderr)) continue
    result.agent={role:event.name,dir:path}
    const notices=readFileSync(stderr,'utf8').matchAll(/^(\S+).*delay=([\d.]+)s .*http_status_code=429/gm)
    const retry=[...notices].at(-1)
    if(retry){
      const next=Date.parse(retry[1])+Number(retry[2])*1000
      if(next>Date.now()) result.agent.retryAfterRateLimit=new Date(next).toISOString()
    }
    break
  }
  return result
}

export function openJob(root,{id,request,signal}) {
  const fresh=!id
  if(fresh) id=randomUUID().replaceAll('-','').slice(0,10)
  const dir=jobPath(root,id)
  if(fresh) mkdirSync(dir,{recursive:true})
  const lock=join(dir,'owner')
  if(existsSync(lock)){
    const pid=Number(readFileSync(lock,'utf8'))
    if(running(pid)) throw Error('任务仍在运行，进程 '+pid)
    // A competing recovery may already have replaced the dead owner's file.
    const recovery=lock+'.recover-'+pid
    writeFileSync(recovery,String(process.pid),{flag:'wx'})
    try{
      if(Number(readFileSync(lock,'utf8'))!==pid) throw Error('任务正在恢复')
      unlinkSync(lock)
    }finally{unlinkSync(recovery)}
  }
  writeFileSync(lock,String(process.pid),{flag:'wx'})
  let state
  try{
    state=fresh?{id,request,status:'starting',started:stamp(),done:{},rounds:[]} : readJob(root,id)
  }catch(error){unlinkSync(lock);throw error}
  function save(){
    state.updated=stamp()
    const file=join(dir,'state.json')
    writeFileSync(file+'.tmp',JSON.stringify(state,null,2)+'\n')
    renameSync(file+'.tmp',file)
  }
  function event(name,detail=''){
    const time=stamp()
    console.log(time,name,detail)
    appendFileSync(join(dir,'history.jsonl'),JSON.stringify({time,name,detail})+'\n')
    if(name==='dependencies'||name==='conflict')traceTool({root,state},name,detail)
  }
  const temp=label=>mkdtempSync(join(dir,label+'-'))
  async function stage(name,run){
    signal?.throwIfAborted()
    if(Object.hasOwn(state.done,name)) return state.done[name]
    state.stage=name
    save()
    const started=Date.now()
    event(name)
    const result=publishDesign({root,state},name,await run())
    ;(state.elapsedMs??={})[name]=Date.now()-started
    state.done[name]=result
    save()
    event(name,'完成')
    return result
  }
  return {dir,state,root,event,stage,save,temp,signal,close:()=>unlinkSync(lock)}
}

// Capture output exactly once. Only an excerpt goes back to a repair conversation.
export async function command(job,cwd,label,args,{timeout=45*60*1000,env={}}={}){
  job.signal?.throwIfAborted()
  const log=join(job.temp(label),'output.log')
  const started=Date.now()
  traceTool(job,'tool.start',{name:label,args,cwd,log})
  const fd=openSync(log,'w')
  const child=spawn(process.execPath,args,{cwd,stdio:['ignore',fd,fd],windowsHide:true,
    detached:process.platform!=='win32',env:{...agentEnvironment(),...env}})
  closeSync(fd)
  const stopped=once(child,'close')
  const cancel=()=>stopProcessTree(child)
  job.signal?.addEventListener('abort',cancel,{once:true})
  let timedOut=false
  const timer=setTimeout(()=>{timedOut=true;cancel()},timeout)
  job.event(label,log)
  try{
    const [code]=await stopped
    job.signal?.throwIfAborted()
    const output=readFileSync(log,'utf8')
    const runId=output.match(/验证记录\s+\.cache[\\/]runs[\\/]([^\\/\s]+)/)?.[1]
    traceTool(job,'tool.result',{name:label,log,code,timedOut,runId,elapsedMs:Date.now()-started,
      output:output.slice(-900)})
    let errors=''
    if(runId && code!==0){
      const file=join(cwd,'.cache/runs',runId,'report.json')
      if(existsSync(file)) for(const item of json(file).checks.filter(c=>c.status==='failed')){
        const path=join(cwd,'.cache/runs',runId,item.id,'output.log')
        if(existsSync(path)) errors+='\n'+item.id+'\n'+readFileSync(path,'utf8').slice(-5000)
      }
    }
    const report=runId&&join(cwd,'.cache/runs',runId,'report.json')
    const hits=report&&existsSync(report)?json(report).checks.filter(c=>c.cache?.hit).map(c=>c.id):[]
    return {ok:code===0&&!timedOut,code,timedOut,log,runId,hits,elapsedMs:Date.now()-started,
      output:((timedOut?'执行超时\n':'')+errors.slice(0,15000)+(output.length>6000?output.slice(0,2200)+'\n…\n'+output.slice(-3600):output))}
  }finally{
    clearTimeout(timer)
    job.signal?.removeEventListener('abort',cancel)
  }
}

export async function install(job,cwd){
  const npm=process.env.npm_execpath || join(dirname(process.execPath),'node_modules/npm/bin/npm-cli.js')
  const result=await command(job,cwd,'install',[npm,'ci','--prefer-offline','--no-audit','--no-fund'])
  if(!result.ok) throw Error('安装锁定依赖失败 '+result.output)
  return result
}
