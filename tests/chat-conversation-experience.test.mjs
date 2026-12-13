import assert from 'node:assert/strict'
import {existsSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {execFileSync} from 'node:child_process'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {registerHooks} from 'node:module'
import test from 'node:test'
import {transformSync} from 'esbuild'
import {act,createElement as h,useReducer} from 'react'
import {createRoot} from 'react-dom/client'
import {seed} from '../src/data/seed.ts'
import {file,newTask,openTask,request,schedule,thread} from '../src/domain/workflow.ts'

// Load the real components with the application's automatic JSX transform.
const sourceRoot=new URL('../src/',import.meta.url).href
const hook=registerHooks({
  resolve(specifier,context,next){
    if(context.parentURL?.startsWith(sourceRoot)&&specifier.startsWith('.')){
      for(const suffix of ['.ts','.tsx']){
        const target=new URL(specifier+suffix,context.parentURL)
        if(existsSync(target))return next(target.href,context)
      }
    }
    return next(specifier,context)
  },
  load(url,context,next){
    if(url.startsWith(sourceRoot)&&url.endsWith('.css'))return {format:'module',source:'',shortCircuit:true}
    if(url.startsWith(sourceRoot)&&/\.tsx?$/.test(url)){
      const loader=url.endsWith('.tsx')?'tsx':'ts'
      const source=transformSync(readFileSync(new URL(url),'utf8'),{loader,jsx:'automatic'}).code
      return {format:'module',source,shortCircuit:true}
    }
    return next(url,context)
  }
})
const [{useSessionActions},{flush,persist}]=await Promise.all([
  import('../src/ui/sessionActions.ts'),import('../src/platform/persistence.ts')
]).finally(()=>hook.deregister())

async function withChat(check,projectInvoke){
  const w=seed()
  w.settings.locale='en-US'
  const document=new EventTarget()
  const desktop=Object.assign(new EventTarget(),{HTMLIFrameElement:class {}})
  const container=Object.assign(new EventTarget(),{nodeType:11,ownerDocument:document})
  const requests=[],projectWrites=[]
  desktop.__TAURI__={core:{async invoke(command,args){
    if(command==='ask'){
      const response=Promise.withResolvers()
      requests.push({...response,args})
      return response.promise
    }
    if(command==='write_project'){projectWrites.push(args);return}
    if(command!=='save'&&projectInvoke)return projectInvoke(command,args)
    assert.equal(command,'save')
    return args.expected+1
  }}}
  const globals={window:desktop,document,IS_REACT_ACT_ENVIRONMENT:true}
  const previous=Object.fromEntries(Object.keys(globals).map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]))
  for(const [key,value] of Object.entries(globals))Object.defineProperty(globalThis,key,{value,configurable:true,writable:true})
  let root,actions,running=[]
  function Controller(){
    const [,redraw]=useReducer(n=>n+1,0)
    actions=useSessionActions({w,running,exclusive:async fn=>fn(),
      edit(change){change();persist(w,assert.fail);redraw();return true},
      setRunning(update){running=update(running);redraw()},
      loadProject:async()=>{},notify:assert.fail})
    return null
  }
  try{
    root=createRoot(container)
    await act(async()=>root.render(h(Controller)))
    await check({w,requests,projectWrites,actions})
  }finally{
    try{
      if(root)await act(async()=>{
        for(const pending of requests)pending.resolve('End of test')
        root.unmount()
      })
    }finally{
      for(const [key,descriptor] of Object.entries(previous)){
        if(descriptor)Object.defineProperty(globalThis,key,descriptor)
        else delete globalThis[key]
      }
    }
  }
}

test('a confirmation queued before the edit preview leaves the file and draft untouched',()=>
  withChat(async ({w,requests,actions,projectWrites})=>{
    const r=request('Revision','Ledger')
    const task=newTask(r,'Edit','Ledger',[],[file('draft.txt','original')])
    Object.assign(task,{rev:2,draft:['edited'],root:'/workspace/ledger'})
    w.requests=[r]
    openTask(w,0,task)

    async function send(input){
      await act(async()=>{
        task.talk.draft=input
        assert.equal(await actions.send(task.talk),true)
      })
    }
    const reply=(index,action)=>act(async()=>requests[index].resolve(JSON.stringify({
      calls:[{name:'edit_task',arguments:{action}}]
    })))
    await send('Preview handing back the edit')
    await send('Confirm.')
    await reply(0,'release')
    assert.equal(task.talk.pending?.type,'release')
    await reply(1,'confirm')

    assert.equal(task.rev,2)
    assert.equal(task.files[0].text,'original')
    assert.deepEqual(task.draft,['edited'])
    assert.deepEqual(projectWrites,[])
    assert.equal(task.talk.pending?.type,'release')
    assert.match(task.talk.messages.at(-1).text,/reply.*confirm/i)
    await flush()
  }))

test('acceptance rejects a rewritten reviewed file even after another task file is committed',async t=>{
  const root=mkdtempSync(join(tmpdir(),'ply2-task-accept-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const git=(...args)=>execFileSync('git',['-C',root,...args],{encoding:'utf8'}).trim()
  git('init','-q','-b','main')
  git('config','user.name','Ply2 Test')
  git('config','user.email','ply2@example.invalid')
  git('config','core.autocrlf','false')
  const branch=git('symbolic-ref','HEAD')
  function commit(path,contents){
    writeFileSync(join(root,path),contents)
    git('add',path)
    git('-c','commit.gpgsign=false','commit','-qm',path)
    return git('rev-parse','HEAD')
  }
  function version(path,hash){
    const [mode,,blob]=git('ls-tree',hash,'--',path).split(/\s+/)
    return `${mode}:${blob}:${git('hash-object','--no-filters',path)}`
  }
  const reviewedText='// reviewed contents\n'
  const reviewed=commit('app.ts',reviewedText)
  const reviewedVersion=version('app.ts',reviewed)
  await withChat(async ({w,requests,actions})=>{
    const r=request('Review','repo')
    const task=newTask(r,'Review','repo',[],[])
    Object.assign(task,{root,phase:'验收',rev:2,review:2,test:2,evidence:'Current test evidence',
      run:{rev:2,runner:'npm test',at:'2026-01-01',passed:true,output:'Current test evidence'},
      changes:[{root,path:'app.ts',status:'added',before:'',after:reviewedText,afterVersion:reviewedVersion,
        base:'',head:'',branch,commit:reviewed}]})
    const downstream=newTask(r,'Next','repo',[task.id],[])
    w.requests=[r]
    openTask(w,0,task)
    await act(async()=>{
      task.talk.draft='Confirm acceptance.'
      assert.equal(await actions.send(task.talk),true)
    })

    commit('app.ts','// new contents\n')
    const path='second.txt'
    const after='reviewed b'
    const hash=commit(path,after)
    task.changes.push({...task.changes[0],path,after,afterVersion:version(path,hash),commit:hash})
    task.changeCommits=[{root,hash,paths:[path],at:'2026-01-02'}]

    await act(async()=>requests[0].resolve(JSON.stringify({
      calls:[{name:'update_task_stage',arguments:{action:'accept'}}]
    })))
    assert.equal(task.phase,'验收')
    assert.equal(task.accepted,undefined)
    assert.equal(schedule(w).rows.find(row=>row.t===downstream).status,'等待依赖')
    assert.match(task.talk.messages.at(-1).text,/files changed/i)
    await flush()
  },(command,args)=>{
    assert.equal(args.root,root)
    if(command==='list_project')return {root,head:git('rev-parse','HEAD'),branch:git('branch','--show-current')}
    if(command==='verify_committed_task_paths')return args.files.map(({path,commit,branch,afterVersion})=>
      git('symbolic-ref','HEAD')===branch&&git('ls-tree',commit,'--',path)===git('ls-tree','HEAD','--',path)&&
      afterVersion===version(path,commit))
    assert.equal(command,'snapshot_task_changes')
    assert.equal(git('status','--porcelain'),'')
    return []
  })
})

function configuration({args:{agent,model,effort}}){
  return {agent,model,effort}
}
const codex={agent:'Codex',model:'gpt-6.3-astra',effort:'medium'}
const claude={agent:'Claude',model:'sonnet',effort:'high'}
const receipt=arguments_=>JSON.stringify({
  message:'',calls:[{name:'set_conversation_options',arguments:arguments_}]
})

test('切换请求由原 Agent 处理，切页后的回执和已排队的下一轮归属发起会话',()=>withChat(async ({w,requests,actions})=>{
  const source={...thread(),title:'发起会话',composer:{...codex,fast:false}}
  const other={...thread(),title:'另一个会话',composer:{...source.composer},draft:'另一个会话的草稿'}
  w.chats=[source,other]
  w.chat=0
  const send=(channel,text)=>act(async()=>{
    channel.draft=text
    assert.equal(await actions.send(channel),true)
  })
  const reply=(index,answer)=>act(async()=>requests[index].resolve(answer))
  await send(source,'请换成 Claude Sonnet，推理强度设为 high。')
  assert.deepEqual(configuration(requests[0]),codex)
  await send(source,'切换后再给一条建议。')
  assert.equal(requests.length,1,'同一会话的第二轮必须等待第一轮')
  w.chat=1
  await reply(0,receipt(claude))
  const result=source.messages.find(message=>message.from==='系统')
  assert.ok(result?.text.trim(),'原会话应收到工具回执')
  assert.deepEqual(other.messages,[])
  assert.equal(other.draft,'另一个会话的草稿')
  assert.equal(w.chat,1)
  assert.equal(requests.length,2,'已排队的下一轮应自动启动')
  assert.deepEqual(configuration(requests[1]),claude)
  await reply(1,'第二轮回复')
  assert.ok(source.messages.some(({from,text})=>from==='Claude'&&text==='第二轮回复'))
  await send(other,'另一会话仍用原配置。')
  assert.deepEqual(configuration(requests[2]),codex)
  await reply(2,'另一会话回复')
  await flush()
}))
