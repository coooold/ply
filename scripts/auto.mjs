import {parseArgs} from 'node:util'
import {fork} from 'node:child_process'
import {once} from 'node:events'
import {openJob,readJob,jobStatus} from './autopilot/job.mjs'
import {execute} from './autopilot/pipeline.mjs'

// The supervisor can restart a lost worker without mistaking a rejected
// candidate, a deliberate interruption or an exhausted budget for a crash.
async function supervise(root,options){
  let {id}=options
  if(!id){
    const job=openJob(root,options)
    try{job.save();id=job.state.id}finally{job.close()}
  }else readJob(root,id)
  for(let attempt=0;attempt<3;attempt++){
    options.signal.throwIfAborted()
    const child=fork(process.argv[1],['--resume',id,'--max-rounds',String(options.maxRounds),
      ...(options.fromWorkspace && !attempt?['--from-workspace',options.fromWorkspace]:[])],{
      env:{...process.env,PLY2_AUTO_PROCESS:'worker'},windowsHide:true,stdio:'inherit'
    })
    const cancel=()=>child.connected&&child.send('stop')
    options.signal.addEventListener('abort',cancel,{once:true})
    const [code]=await once(child,'exit')
    options.signal.removeEventListener('abort',cancel)
    const state=readJob(root,id)
    if(code===0 && state.status==='delivered') return
    if(options.signal.aborted || state.status!=='interrupted'||attempt===2){
      process.exitCode=1
      return
    }
    console.log('执行进程异常退出，按断点恢复',id,state.stage)
  }
}

const {values,positionals}=parseArgs({allowPositionals:true,options:{
  resume:{type:'string'},status:{type:'string'},'from-workspace':{type:'string'},'max-rounds':{type:'string',default:'5'},help:{type:'boolean'}
}})
const root=process.cwd()
const request=positionals.join(' ').trim()
const maxRounds=Number(values['max-rounds'])
if(values.help){
  console.log('npm run auto -- "需求" [--max-rounds 5]\nnpm run auto -- --status 编号\nnpm run auto -- --resume 编号 [--from-workspace "合入说明"]')
}else if(values.status){
  console.log(JSON.stringify(jobStatus(root,values.status),null,2))
}else{
  if(Boolean(request)===Boolean(values.resume)) throw Error('给出一条需求，或使用 --resume 编号')
  if(!Number.isSafeInteger(maxRounds)||maxRounds<1) throw Error('--max-rounds 应为正整数')
  const abort=new AbortController()
  for(const name of ['SIGINT','SIGTERM']) process.once(name,()=>abort.abort(Error('收到 '+name)))
  const fromWorkspace=values['from-workspace']?.trim()
  if(values['from-workspace']!==undefined&&(!values.resume||!fromWorkspace)) throw Error('用 --resume 指定已有任务，并填写合入说明')
  const options={id:values.resume,request,maxRounds,signal:abort.signal,fromWorkspace}
  try {
    if(process.env.PLY2_AUTO_PROCESS==='worker' && process.send){
      delete process.env.PLY2_AUTO_PROCESS
      process.once('message',message=>{if(message==='stop') abort.abort(Error('用户中断任务'))})
      try {await execute(root,options)}finally{if(process.connected) process.disconnect()}
    }else await supervise(root,options)
  }
  catch(error){
    if(!error.jobReported) console.error(error.message)
    process.exitCode=1
  }
}
