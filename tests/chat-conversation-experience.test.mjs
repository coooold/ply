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
import {createRequirement} from '../src/domain/requirements.ts'
import {sessionEditor} from '../src/domain/sessionEditor.ts'
import {inbox} from '../src/domain/taskRuns.ts'
import {upgrade,seed} from '../src/data/seed.ts'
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

test('only explicit authorization for the current version accepts a task with a rewritten reviewed file',async t=>{
  const root=mkdtempSync(join(tmpdir(),'ply-task-accept-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const git=(...args)=>execFileSync('git',['-C',root,...args],{encoding:'utf8'}).trim()
  git('init','-q','-b','main')
  git('config','user.name','Ply Test')
  git('config','user.email','ply@example.invalid')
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
    const send=input=>act(async()=>{
      task.talk.draft=input
      assert.equal(await actions.send(task.talk),true)
    })
    const accept=index=>act(async()=>requests[index].resolve(JSON.stringify({
      calls:[{name:'update_task_stage',arguments:{action:'accept'}}]
    })))
    await send('Can this task be accepted?')

    commit('app.ts','// new contents\n')
    const path='second.txt'
    const after='reviewed b'
    const hash=commit(path,after)
    task.changes.push({...task.changes[0],path,after,afterVersion:version(path,hash),commit:hash})
    task.changeCommits=[{root,hash,paths:[path],at:'2026-01-02'}]

    await accept(0)
    assert.equal(task.phase,'验收')
    assert.equal(task.accepted,undefined)
    assert.equal(schedule(w).rows.find(row=>row.t===downstream).status,'等待依赖')
    assert.match(task.talk.messages.at(-1).text,/confirm acceptance/i)

    await send('Confirm acceptance.')
    task.rev++
    await accept(1)
    assert.equal(task.accepted,undefined)
    assert.equal(schedule(w).rows.find(row=>row.t===downstream).status,'等待依赖')
    assert.match(task.talk.messages.at(-1).text,/changed/i)

    await send('Confirm acceptance.')
    await accept(2)
    assert.equal(task.phase,'已验收')
    assert.equal(task.accepted,3)
    assert.equal(task.manualAcceptance?.source,'user')
    assert.equal(task.manualAcceptance?.differences,undefined)
    assert.equal(task.review,2)
    assert.equal(task.test,2)
    assert.equal(task.run.rev,2)
    assert.equal(task.evidence,'Current test evidence')
    assert.equal(schedule(w).rows.find(row=>row.t===downstream).status,'可执行')
    assert.match(task.talk.messages.at(-1).text,/accepted.*user|user.*accepted/i)
    await flush()
  },(command,args)=>{
    assert.equal(args.root,root)
    if(command==='list_project')return {root,head:git('rev-parse','HEAD'),branch:git('branch','--show-current')}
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

test('the Chat Agent hands off from product to technical to planning without starting development',()=>
  withChat(async ({w,requests,actions})=>{
    const r=createRequirement(w,'在便签列表按标题搜索',[])
    await act(async()=>{actions.showNode(r,'product')})
    const product=r.flow.sessions.product
    const send=text=>act(async()=>{
      product.draft=text
      assert.equal(await actions.send(product),true)
    })
    const reply=(index,...calls)=>act(async()=>requests[index].resolve(JSON.stringify({
      role:'assistant',content:null,tool_calls:calls.map(({name,arguments:args},i)=>({
        id:'call_'+index+'_'+i,type:'function',function:{name,arguments:JSON.stringify(args)}
      }))
    })))
    const plan=markdown=>({name:'write_plan',arguments:{document:'product',markdown}})
    const pause=paused=>({name:'set_request_paused',arguments:{paused}})
    const advance={name:'advance_node',arguments:{summary:'产品设计完成'}}
    const corrected='## 搜索\n### 新方案：前缀搜索\n仅匹配开头'

    await send('只匹配标题开头')
    await reply(0,plan('旧方案：按子串搜索'),advance)
    assert.equal(r.flow.current,'product')
    assert.equal(r.flow.sessions.technical,undefined)
    assert.match(requests[1].args.prompt,/只匹配标题开头/)
    await reply(1,plan(corrected))
    const history=JSON.parse(requests[2].args.prompt.split('\n').at(-1)).messages
    assert.equal(history.at(-1).role,'tool')
    assert.equal(history.at(-1).tool_call_id,'call_1_0')

    await send('请先暂停一下这项需求。')
    await reply(2,advance)
    assert.match(requests[3].args.prompt,/请先暂停一下这项需求/)
    await reply(3,pause(true))
    assert.equal(r.paused,true)
    assert.equal(r.flow.current,'product')
    assert.equal(r.flow.sessions.technical,undefined)
    assert.equal(requests.length,4,'暂停后不启动下一轮')

    await send('现在可以继续了。')
    assert.match(requests[4].args.prompt,/现在可以继续了/)
    await reply(4,pause(false))
    assert.equal(r.paused,false)
    assert.equal(r.flow.sessions.product,product)
    assert.match(requests[5].args.prompt,/新方案：前缀搜索/)
    await reply(5,advance)
    assert.equal(r.flow.current,'technical')
    assert.equal(requests.length,7)
    assert.match(requests[6].args.prompt,/新方案：前缀搜索/)
    assert.doesNotMatch(requests[6].args.prompt,/旧方案：按子串搜索/)
    const technical=r.flow.sessions.technical
    assert.notEqual(technical,product)
    assert.equal(technical.messages[0].text,'Please complete the technical design based on the saved product design.')
    const implementation='## 标题查询\n复用列表查询入口，按标题前缀匹配。'
    await reply(6,{name:'write_plan',arguments:{document:'technical',markdown:implementation}},
      {name:'advance_node',arguments:{summary:'已保存查询设计'}})
    assert.equal(r.flow.current,'plan')
    assert.equal(requests.length,8)
    const planning=r.flow.sessions.plan
    assert.notEqual(planning,technical)
    assert.equal(planning.messages[0].text,'Please break down the development plan based on the saved product and technical designs.')
    assert.match(requests[7].args.prompt,/复用列表查询入口/)
    await reply(7,{name:'create_tasks',arguments:{tasks:[
      {name:'交付标题前缀查询',project:'',deps:[],description:'匹配列表中以输入开头的标题。',
        acceptanceCriteria:['输入半个标题即可匹配；只出现在中间的字符串不命中。']}
    ]}},{name:'advance_node',arguments:{summary:'已保存开发计划'}})
    assert.equal(r.flow.results.plan,'已保存开发计划')
    for(const [index,channel] of [[6,technical],[7,planning]]){
      const envelope=JSON.parse(requests[index].args.prompt.split('\n').at(-1))
      const [user,reply]=channel.messages
      assert.deepEqual(envelope.messages,[{role:'user',content:user.text}])
      assert.equal(envelope.trigger,'chat')
      assert.equal(user.from,'我')
      assert.equal(reply.from,channel.agent)
      assert.equal(channel.messages.length,2,'工具结果不应变成路径、任务清单或交接通知')
      assert.ok(user.trace.steps.some(step=>step.titleKey==='chat.action.advance_node'&&step.status==='done'))
    }
    assert.equal(r.tasks.at(-1).name,'交付标题前缀查询')
    assert.equal(r.tasks.at(-1).talk.queue,undefined)
    assert.equal(requests.length,8,'仅规划不调度开发或评审')
  }))

test('a design-only advance waits for the project copy before starting the next Chat',()=>{
  const root='/workspace/search',project={name:'search',root}
  const allowSave=Promise.withResolvers()
  let pendingPath
  const markdown='# 标题搜索\n\n匹配便签标题的开头。'
  const files=new Map()
  return withChat(async ({w,requests,actions})=>{
    w.projects=[project]
    let r
    await act(async()=>{
      r=createRequirement(w,'按标题检索便签',[project])
      // A manually prepared design can already exist in the workspace state
      // while the project copy still needs to be written.
      r.tasks[0].files[0].text=markdown
      actions.showNode(r,'product')
    })
    await act(async()=>requests[0].resolve(JSON.stringify({calls:[
      {name:'advance_node',arguments:{summary:'已有完整方案'}}
    ]})))
    assert.ok(pendingPath?.endsWith('/product.md'))
    assert.equal(r.flow.current,'product')
    assert.equal(requests.length,1)
    await act(async()=>allowSave.resolve())
    assert.equal(files.get(pendingPath),markdown)
    assert.equal(r.flow.current,'technical')
    assert.equal(requests.length,2)
  },async(command,{path,text})=>{
    if(command==='read_plan_file')return files.has(path)?{path,text:files.get(path)}:null
    if(command==='write_plan_file'){
      if(path.endsWith('/product.md')&&!files.has(path)){
        pendingPath=path
        await allowSave.promise
      }
      files.set(path,text)
      return {path,text}
    }
    assert.fail(command)
  })
})

test('manual product design can find its bound worktree before and after an interrupted turn',()=>{
  const projectRoot='/workspace/geo-fence'
  const workspaceRoot='/workspace/worktrees/geo-fence'
  return withChat(async ({w,requests,actions})=>{
    const project={name:'geo-fence',root:projectRoot}
    w.projects=[project]
    let r
    await act(async()=>{
      r=createRequirement(w,'迁移 /iapi/mq/geoFence',[project],{
        id:crypto.randomUUID(),mode:'worktree',merge:false,workspaces:[
          {projectId:'geo-fence',projectRoot,workspaceRoot,mode:'worktree',defaultBranch:'main',branch:'ply/test'}
        ]
      })
      actions.showNode(r,'product')
    })
    const product=r.flow.sessions.product
    assert.deepEqual(requests[0].args.directories,{cwd:workspaceRoot})
    const envelope=JSON.parse(requests[0].args.prompt.split('\n').at(-1))
    assert.deepEqual(envelope.workflow.requirement.projects,[{name:project.name,root:workspaceRoot}])
    await act(async()=>requests[0].reject(Error('Agent connection lost')))
    assert.ok(product.interrupted)

    await act(async()=>assert.equal(await actions.sendUserText(product,'不接着上次步骤，先梳理现有接口行为。'),true))
    assert.deepEqual(requests[1].args.directories,{cwd:workspaceRoot})
    const latest=JSON.parse(requests[1].args.prompt.split('\n').at(-1))
    assert.deepEqual(latest.workflow.requirement.projects,envelope.workflow.requirement.projects)
    assert.equal(latest.messages[0].content,'不接着上次步骤，先梳理现有接口行为。')
    assert.ok(latest.tools.some(tool=>tool.function.name==='write_plan'))
    const write={id:'p',type:'function',function:{name:'write_plan',arguments:{document:'product',markdown:'## 目标\n保留原回调'}}}
    const advance={id:'a',type:'function',function:{name:'advance_node',arguments:{summary:'兼容迁移'}}}
    const response=JSON.stringify({role:'assistant',tool_calls:[write,advance]})
    await act(async()=>requests[1].resolve(response.replace('}},{','},{')))
    assert.equal(r.flow.current,'product')
    assert.equal(product.hold,undefined)
    await act(async()=>requests[2].resolve(response))
    assert.equal(r.flow.current,'technical')
    assert.equal(r.tasks[0].files[0].text,write.function.arguments.markdown)
    assert.equal(product.messages.some(m=>m.text.includes('tool_calls')),false)
  },(command,args)=>{
    if(command==='verify_git_flow')return
    if(command==='read_plan_file')return null
    if(command==='write_plan_file')return {path:args.path,text:args.text,branch:'ply/test',head:'abc'}
    assert.fail(command)
  })
})

test('任务轻审、返修与复审沿用原生会话，只审查任务差异',async()=>{
  const root='/workspace/demo'
  const unchanged='const unrelated = "unchanged line";'
  const source=text=>unchanged+'\n'+text+'\n'
  const file={root,path:'feature.ts',branch:'refs/heads/main',status:'modified',head:'abc',
    before:source('const value = 0;'),after:source('const value = -1;')}
  let workspace=[file,{...file,path:'outside.ts',after:'outside of this task'}]
  await withChat(async ({w,requests,actions})=>{
    window.__TAURI__.core.Channel=class {}
    const r=request('Review','demo')
    // An old setting must not send the task to another reviewer or conversation.
    r.automation={reviewer:'Claude',tests:true,repairs:2}
    const task=newTask(r,'Feature','demo',[],[])
    Object.assign(task,{root,phase:'审查',changes:[{...file,base:file.before,after:source('const value = 1;')}]})
    w.requests=[r]
    openTask(w,0,task)
    await act(async()=>{await actions.sendUserText(task.talk,'Review these changes')})
    await act(async()=>{
      requests[0].args.events.onmessage({type:'session',id:'task-session'})
      requests[0].resolve(JSON.stringify({calls:[{name:'update_task_stage',arguments:{action:'review'}}]}))
    })
    assert.match(requests[1].args.prompt,/任务文件工作区变化/,'提醒核对工作区变化的任务文件')
    assert.match(requests[1].args.prompt,/const value = 1;/)
    assert.doesNotMatch(requests[1].args.prompt,/const value = -1;|unchanged line|outside\.ts|outside of this task/)
    assert.equal(requests[1].args.sessionId,'task-session')
    await act(async()=>requests[1].resolve(JSON.stringify({calls:[{name:'request_clarification',
      arguments:{question:'负数应报错还是钳制？',impact:'决定本次改动的输出契约。'}}]})))
    assert.equal(requests.length,2)
    assert.equal(task.talk.clarification.quality.kind,'审查')
    await act(async()=>{await actions.sendUserText(task.talk,'负数应钳制为零。')})
    assert.equal(requests[2].args.sessionId,'task-session')
    assert.match(requests[2].args.prompt,/决定本次改动的输出契约/)
    const reviewInput=JSON.parse(requests[2].args.prompt.split('\n').at(-1))
    assert.deepEqual(reviewInput.messages,[{role:'user',content:'负数应钳制为零。'}])
    await act(async()=>requests[2].resolve(JSON.stringify({passed:false,summary:'负数结果偏离要求。'})))
    assert.equal(requests[3].args.sessionId,'task-session')
    assert.match(requests[3].args.prompt,/负数结果偏离要求/)
    assert.doesNotMatch(task.talk.messages.at(-1).text,/负数结果偏离要求/)
    workspace=[{...file,after:source('const value = Math.max(0, -1);')},workspace[1]]
    await act(async()=>requests[3].resolve('已修复负数结果。'))
    assert.equal(requests[4].args.sessionId,'task-session')
    assert.match(requests[4].args.prompt,/Math.max/)
    assert.doesNotMatch(requests[4].args.prompt,/unchanged line|outside\.ts/)
    await act(async()=>requests[4].resolve(JSON.stringify({passed:true,summary:'Reviewed actual changes'})))
    assert.ok(task.talk.messages.some(m=>m.from==='我'&&m.text==='负数应钳制为零。'&&!m.quality))
    assert.ok(task.talk.messages.some(m=>m.text.includes('Repair attempt 1')))
    assert.equal(task.phase,'验收')
    assert.equal(task.run.output,'2 passing')
    assert.deepEqual(task.changes.map(change=>change.path),['feature.ts'])
    assert.equal(task.accepted,undefined)
  },command=>{
    if(command==='snapshot_task_changes')return workspace
    if(command==='run_auto_tests')return {passed:true,output:'2 passing',runner:'npm test'}
    if(command==='list_project')return {root,head:'abc',branch:'main'}
    assert.fail(command)
  })
})

test('项目聊天的临时 CR 在原轮切换主审，后续问答仍使用原配置',()=>withChat(async ({w,requests,actions})=>{
  const project={name:'billing',root:'/workspace/billing'}
  const chat={...thread(),title:'临时复核',projects:[project],composer:{...claude,fast:false}}
  w.projects=[project]
  w.chats=[chat]
  w.chat=0
  const send=text=>act(async()=>assert.ok(await actions.sendUserText(chat,text)))
  const reply=(n,text)=>act(async()=>requests[n].resolve(text))
  await send('帮我看看这次退款改得对不对')
  const payload=n=>JSON.parse(requests[n].args.prompt.split('\n').at(-1))
  const offered=n=>payload(n).tools.some(item=>item.function.name==='start_code_review')
  assert.ok(offered(0))
  await reply(0,JSON.stringify({calls:[{id:'promote',name:'start_code_review',arguments:{}}]}))
  assert.equal(requests[1].args.pstack,'meeting')
  assert.equal(payload(1).messages.at(-1).tool_call_id,'promote')
  assert.ok(!offered(1))
  await reply(1,'评审已完成，见 docs/review.html。')
  await send('解释一下刚才的结果')
  assert.equal(requests[2].args.pstack,undefined)
  assert.deepEqual(configuration(requests[2]),claude)
  await reply(2,'有一项退款精度问题。')
}))

test('整体 CR 回读模型亲写的 HTML，旧稿不能代替新一轮，阻塞也保留报告',()=>{
  const root='/workspace/billing',files=new Map()
  return withChat(async ({w,requests,actions})=>{
    const r=request('计费精度','billing')
    Object.assign(r,{projects:['billing'],primaryRoot:root,projectRoots:[root]})
    w.projects=[{name:'billing',root}]
    w.requests=[r]
    r.flow.current='review'
    const path='.ply/requirements/'+r.id+'/review.html'
    await act(async()=>actions.showNode(r,'review'))
    const reportTab=sessionEditor(w).documentPath
    assert.deepEqual(reportTab,{name:'billing',root,path})
    const channel=r.flow.sessions.review
    const send=text=>act(async()=>assert.ok(await actions.sendUserText(channel,text)))
    const reply=(i,text)=>act(async()=>requests[i].resolve(text))
    channel.hold='已停止'
    channel.messages.push({from:'我',text:'上一轮不应继承的长指令',trace:{outcome:'stopped',steps:[]}})
    channel.nativeSession={agent:channel.agent,id:'stale',scope:JSON.stringify([root])}
    await send('请完成CR')
    assert.ok(!requests[0].args.prompt.includes('上一轮不应继承的长指令'))
    assert.ok(!requests[0].args.sessionId)
    assert.equal(requests[0].args.pstack,'meeting')
    assert.equal(JSON.parse(requests[0].args.prompt.split('\n').at(-1)).workflow.requirement.reviewReport,path)
    const draft='<!doctype html><html><body>负数退款丢失精度</body></html>'
    files.set(path,draft.slice(0,-7))
    await reply(0,'评审已完成')
    assert.equal(r.reviewReport,undefined)
    assert.equal(requests.length,2)
    files.set(path,draft)
    await reply(1,'未通过，见 review.html。')
    assert.equal(r.flow.current,'review')
    assert.equal(r.reviewReport.html,draft)
    const advance=JSON.stringify({calls:[{name:'advance_node',arguments:{summary:'修复后通过'}}]})
    await send('修复后复审')
    await reply(2,advance)
    assert.equal(r.flow.current,'review')
    const final='<!doctype html>\r\n<html><body>退款精度已修复</body></html>'
    files.set(path,final)
    await reply(3,advance)
    assert.equal(r.flow.current,'archive')
    assert.equal(r.reviewReport.html,final)
    assert.ok(channel.messages.some(m=>m.context?.some(ref=>ref.path===path)))
    assert.ok(channel.messages.every(m=>m.text!==path),'报告路径属于成果引用，不是独立消息')
    assert.ok(channel.messages.every(m=>!m.text.includes('<html>')))

    // A short CR from a different node must also pick up the new file, not the archived draft.
    r.flow.results.product="产品方案已保存"
    await act(async()=>actions.showNode(r,'product'))
    await act(async()=>actions.sendUserText(r.flow.sessions.product,'请完成CR'))
    await reply(4,JSON.stringify({calls:[{id:'promote',name:'start_code_review',arguments:{}}]}))
    assert.equal(requests[5].args.pstack,'meeting')
    await reply(5,'评审完成')
    assert.equal(requests.length,7)
    files.set(path,draft)
    await reply(6,'复核未通过')
    assert.equal(r.reviewReport.html,draft)
    assert.equal(r.flow.current,'archive')
    assert.notEqual(sessionEditor(w).documentPath,reportTab)
    await act(async()=>actions.showNode(r,'review'))
    assert.equal(sessionEditor(w).documentPath,reportTab)
    assert.equal(r.flow.sessions.review,channel)
  },(command,{path,text})=>{
    if(command==='read_plan_file')return files.has(path)?{path,text:files.get(path)}:null
    if(command==='write_plan_file'){
      assert.ok(!path.endsWith('.html'),'HTML 应由模型直接生成')
      files.set(path,text)
      return {path,text}
    }
    assert.fail(command)
  })
})

test('节点工具轮次只续传最新回执，原生上下文耗尽时在原聊天重建一次',()=>withChat(async ({w,requests,actions})=>{
  window.__TAURI__.core.Channel=class {}
  const r=createRequirement(w,'按标题查找便签',[])
  const node=r.flow.sessions.product
  node.composer={...codex,fast:false}
  await act(async()=>{actions.showNode(r,'product')})
  const answer=(i,id,result)=>act(async()=>{
    requests[i].args.events.onmessage({type:'session',id})
    requests[i].resolve(result)
  })
  await answer(0,'old','已确定只匹配标题开头')
  await act(async()=>{await actions.sendUserText(node,'检查现有成果')})
  assert.equal(requests[1].args.sessionId,'old')
  await answer(1,'old',JSON.stringify({calls:[{id:'read-1',name:'get_workflow',arguments:{}}]}))
  const payload=i=>JSON.parse(requests[i].args.prompt.split('\n').at(-1))
  assert.equal(payload(2).messages[0].role,'assistant')
  assert.equal(payload(2).messages.at(-1).tool_call_id,'read-1')
  assert.equal(payload(2).tools,undefined)
  await act(async()=>requests[2].reject('Codex 原生会话上下文已满'))
  assert.equal(requests[3].args.sessionId,'')
  assert.match(requests[3].args.prompt,/只匹配标题开头/)
  assert.match(requests[3].args.prompt,/检查现有成果/)
  assert.equal(payload(3).messages.at(-1).tool_call_id,'read-1')
  await answer(3,'new','已检查')
  assert.equal(node.nativeSession.id,'new')
  assert.equal(node.messages.filter(m=>m.text==='检查现有成果').length,1)
  await act(async()=>{node.draft='继续';await actions.send(node)})
  assert.equal(requests[4].args.sessionId,'new')
  await act(async()=>requests[4].reject('Codex 原生会话不可用'))
  await act(async()=>requests[5].reject('模型输入过长'))
  assert.equal(requests.length,6)
  assert.equal(node.draft,'继续')
}))

test('清空节点会话后重启不重跑，继续发言不带旧上下文',()=>withChat(async ({w,requests,actions})=>{
  const r=createRequirement(w,'便签搜索',[])
  const node=r.flow.sessions.product
  r.autoDeliver=true
  await act(async()=>{actions.showNode(r,'product')})
  await act(async()=>requests[0].resolve('旧消息：等待确认'))
  node.nativeSession={id:'old',scope:'[]',agent:'Codex'}
  node.draft='未发草稿'
  await act(async()=>actions.clearChat(node))
  assert.equal(node.draft,'未发草稿')
  const reopened=upgrade(structuredClone(w))
  const restored=reopened.requests[0].flow.sessions.product
  assert.deepEqual(restored.messages,[])
  assert.equal(restored.queue?.length??0,0)
  assert.equal(inbox(reopened).length,0)
  assert.equal(requests.length,1)
  await act(async()=>{await actions.send(node)})
  assert.equal(requests[1].args.sessionId,'')
  assert.doesNotMatch(requests[1].args.prompt,/旧消息/)
  assert.match(requests[1].args.prompt,/未发草稿/)
  await act(async()=>requests[1].resolve('收到'))
}))

test('清空生成中的独立会话，迟到的回复和排队消息不会重新出现',()=>withChat(async ({w,requests,actions})=>{
  const chat={...thread(),title:'独立会话',composer:{...codex,fast:false}}
  w.chats=[chat]
  w.chat=0
  await act(async()=>{await actions.sendUserText(chat,'第一条')})
  await act(async()=>{await actions.sendUserText(chat,'第二条')})
  await act(async()=>{
    const clearing=actions.clearChat(chat)
    requests[0].resolve('迟到的旧回复')
    await clearing
  })
  assert.deepEqual(chat.messages,[])
  assert.equal(chat.hold,undefined)
  assert.equal(chat.interrupted,undefined)
  assert.equal(chat.queue?.length??0,0)
  assert.equal(requests.length,1)
  assert.equal(w.chats[0],chat)
  assert.deepEqual(chat.composer,{...codex,fast:false})
}))

test('an important planning clarification stops the handoff and the reply advances from the same Chat',()=>
  withChat(async ({w,requests,actions})=>{
    const r=createRequirement(w,'保留原导出兼容性',[])
    await act(async()=>actions.showNode(r,'product'))
    const channel=r.flow.sessions.product
    const originalRequest=channel.messages[0].text
    const question='旧版调用方仍会发送空标题吗？'
    const impact='需要决定兼容旧版的空标题行为。'
    const reply=(index,calls)=>act(async()=>requests[index].resolve(JSON.stringify({calls})))
    await reply(0,[{id:'ask-user',name:'request_clarification',arguments:{question,impact}}])
    assert.equal(r.flow.current,'product')
    assert.equal(requests.length,1)
    assert.deepEqual(channel.messages.map(m=>m.from),['我',channel.agent])
    assert.match(channel.messages.at(-1).text,/旧版调用方仍会发送空标题吗/)
    assert.equal(inbox(w).find(row=>row.reason==='待澄清').channel,channel)
    const answer='会，旧版传空标题时返回所有结果。'
    await act(async()=>assert.equal(await actions.sendUserText(channel,answer),true))
    const payload=JSON.parse(requests[1].args.prompt.split('\n').at(-1))
    assert.deepEqual(payload.messages,[{role:'user',content:answer}])
    assert.deepEqual(payload.conversation.clarificationContext,{question,impact,originalRequest})
    assert.equal(channel.messages.at(-1).text,answer)
    await reply(1,[{name:'write_plan',arguments:{document:'product',markdown:'## 兼容性\n空标题时返回所有结果。'}},
      {name:'advance_node',arguments:{summary:'保留空标题的兼容行为'}}])
    assert.equal(r.flow.current,'technical')
    assert.equal(channel.clarification,undefined)
    assert.ok(!inbox(w).some(row=>row.channel===channel&&row.reason==='待澄清'))
    assert.match(requests[2].args.prompt,/空标题时返回所有结果/)
  }))

test('终审未通过后实际走完返修、轻审、测试、提交，在原终审会话复验',async()=>{
  const root='/workspace/billing',files=new Map(),commits=[]
  let workspace=[]
  await withChat(async({w,requests,actions})=>{
    window.__TAURI__.core.Channel=class {}
    const r=request('退款','billing')
    Object.assign(r,{projects:['billing'],primaryRoot:root,projectRoots:[root]})
    w.projects=[{name:'billing',root}]
    w.requests=[r]
    Object.assign(r.flow,{current:'review',results:{product:'退款',technical:'金额取整',plan:'迁移'}})
    const original=newTask(r,'迁移退款','billing',[],[])
    Object.assign(original,{phase:'已验收',review:original.rev,test:original.rev,accepted:original.rev})
    await act(async()=>actions.showNode(r,'review'))
    const channel=r.flow.sessions.review
    const path='.ply/requirements/'+r.id+'/review.html'
    const reply=(i,output)=>act(async()=>requests[i].resolve(typeof output==='string'?output:JSON.stringify(output)))
    await act(async()=>actions.sendUserText(channel,'执行最终代码评审'))
    await act(async()=>requests[0].args.events.onmessage({type:'session',id:'final-review'}))
    files.set(path,'<html><body>负数金额错误</body></html>')
    await reply(0,{calls:[{name:'request_review_repairs',arguments:{summary:'负数金额错误',tasks:[{
      blocking:true,severity:'P1',rootCause:'sign',contract:'退款保留符号',impact:'迁移后负数变为正数',
      project:'billing',name:'修复负数',deps:[original.id],description:'恢复退款精度',acceptanceCriteria:['退款 -1 分仍为 -1 分']
    }]}}]})
    const repair=r.tasks.at(-1)
    assert.notEqual(repair,original)
    assert.equal(r.reviewReport.html,files.get(path))
    assert.equal(channel.messages.at(-1).text,'负数金额错误')
    assert.equal(requests[1].args.pstack,'develop')
    workspace=[{root,path:'amount.ts',branch:'refs/heads/main',status:'modified',head:'abc',before:'abs(n)',after:'n'}]
    await reply(1,{message:'保留负数。',calls:[{name:'update_task_stage',arguments:{action:'submit'}}]})
    assert.equal(requests.length,3)
    await reply(2,{passed:true,summary:'保留负号'})
    assert.deepEqual(commits,[['amount.ts']])
    assert.equal(repair.accepted,repair.rev)
    assert.equal(requests[3].args.sessionId,'final-review')
    assert.equal(requests[3].args.pstack,'meeting')
    const review=JSON.parse(requests[3].args.prompt.split('\n').at(-1)).reviewContext
    assert.equal(review.mode,'incremental')
    assert.deepEqual(review.previous.taskIds,[repair.id])
    files.set(path,'<html><body>负数金额一致，建议优化命名</body></html>')
    await reply(3,{calls:[{id:'note',name:'request_review_repairs',arguments:{summary:'命名',tasks:[{
      name:'更名',project:'billing',deps:[],description:'优化命名',acceptanceCriteria:['名称可读'],severity:'P3',blocking:false
    }]}}]})
    assert.equal(r.tasks.at(-1),repair)
    assert.equal(requests[4].args.sessionId,'final-review')
    const receipt=JSON.parse(requests[4].args.prompt.split('\n').at(-1)).messages.at(-1)
    assert.equal(receipt.role,'tool')
    assert.equal(receipt.tool_call_id,'note')
    await reply(4,{calls:[{name:'advance_node',arguments:{summary:'退款验收通过，命名建议不阻断',verdict:'pass_with_notes'}}]})
    assert.equal(r.flow.reviewVerdict,'pass_with_notes')
    assert.equal(r.flow.current,'archive')
    assert.equal(r.flow.reviewRepairs,undefined)
    assert.equal(requests.length,5)
  },(command,{path,text,files:changes})=>{
    if(command==='read_plan_file')return files.has(path)?{path,text:files.get(path)}:null
    if(command==='write_plan_file'){files.set(path,text);return {path,text}}
    if(command==='snapshot_task_changes')return workspace
    if(command==='run_auto_tests')return {passed:true,output:'2 passing',runner:'npm test'}
    if(command==='commit_task_changes'){commits.push(changes.map(f=>f.path));workspace=[];return 'def'}
    if(command==='list_project')return {root,head:'def',branch:'main'}
    assert.fail(command)
  })
})

test('Cooper 知识库链接交给 Agent 查询，不预取登录页或改写用户原话',async t=>{
  const source='https://cooper.didichuxing.com/knowledge/123/456'
  for(const brief of [source,`按照${source}开发`,`按照[${source}](${source})开发`])await t.test(brief,async()=>{
    await withChat(async({w,requests,actions})=>{
      let r
      await act(async()=>{
        r=createRequirement(w,brief,[])
        actions.showNode(r,'product')
      })
      assert.equal(r.brief,brief)
      assert.equal(r.title,'cooper.didichuxing.com · 456')
      assert.equal(requests.length,1,'Agent 可以立即开始查询，不被无凭证的预取拦截')
      const payload=JSON.parse(requests[0].args.prompt.split('\n').at(-1))
      assert.deepEqual(payload.messages,[{role:'user',content:brief}])
      assert.ok(payload.context.includes(source))
      assert.equal(r.briefContent,undefined,'登录页不能成为需求正文')
      assert.ok(payload.tools.some(tool=>tool.function.name==='name_requirement'))
      await act(async()=>requests[0].resolve(JSON.stringify({calls:[
        {name:'name_requirement',arguments:{title:'按筛选条件导出订单'}}
      ]})))
      assert.equal(r.title,'按筛选条件导出订单')
      assert.equal(r.brief,brief)
      await act(async()=>requests[1].resolve('已读取需求正文，继续设计产品方案。'))
    })
  })
})

test('执行意图在同一轮继续，旧工具参数也不能变成用户发言',()=>
  withChat(async({w,requests,actions})=>{
    const r=request('导出','demo')
    const t=newTask(r,'导出合计','demo',[],[])
    w.requests=[r]
    openTask(w,0,t)
    await act(async()=>actions.sendUserText(t.talk,'开始开发。'))
    await act(async()=>requests[0].resolve(JSON.stringify({calls:[{id:'run',name:'execute_task',arguments:{instructions:'长篇实现指令'}}]})))
    assert.equal(requests.length,2)
    assert.match(requests[1].args.prompt,/tool_call_id.*run/)
    assert.deepEqual(t.talk.messages.filter(m=>m.from==='我').map(m=>m.text),['开始开发。'])
    assert.equal(t.talk.queue?.length??0,0)
    await act(async()=>requests[1].resolve('完成。'))
    assert.equal(t.phase,'审查')
  }))
