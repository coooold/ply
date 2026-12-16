import assert from 'node:assert/strict'
import {existsSync,readFileSync} from 'node:fs'
import {registerHooks} from 'node:module'
import test from 'node:test'
import {transformSync} from 'esbuild'
import {act,createElement as h,useReducer} from 'react'
import {createRoot} from 'react-dom/client'
import {renderToStaticMarkup} from 'react-dom/server'
import {seed,upgrade} from '../src/data/seed.ts'
import {openTaskSession} from '../src/domain/sessionEditor.ts'
import {addPlanTask} from '../src/application/addPlanTask.ts'
import {attributeChanges,runScope,taskTreeActions} from '../src/domain/taskRuns.ts'
import {createI18n} from '../src/i18n/messages.ts'
import {invalidate,newTask,openTask,request,schedule,thread} from '../src/domain/workflow.ts'

// Use the app's JSX transform and render the real sidebar and session controller.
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
const [{Navigation},{Context},{useSessionActions},{flush,persist},{I18nProvider},{TaskChanges}]=await Promise.all([
  import('../src/ui/Navigation.tsx'),import('../src/ui/context.ts'),import('../src/ui/sessionActions.ts'),
  import('../src/platform/persistence.ts'),import('../src/i18n/index.ts'),import('../src/ui/TaskChanges.tsx')
]).finally(()=>hook.deregister())

const repo='/workspace/ledger'
const mismatch='磁盘变更与任务记录不一致，请从「变更」重新关联后送审。'
function fileChange(path,after,afterVersion){
  return {root:repo,path,head:'a'.repeat(40),branch:'refs/heads/ply/ledger',status:'modified',
    before:'original\n',beforeVersion:'100644:base',after,afterVersion:`100644:${afterVersion}:${afterVersion}`}
}

function fixture(phase='开发'){
  const w=seed()
  const r=request('账本导出需求','ledger')
  w.requests=[r]
  w.chats=[]
  w.projects=[{root:repo,name:'ledger',folder:false}]
  w.settings.locale='zh-CN'
  r.automation={reviewer:'人工',tests:false,repairs:0}
  const task=newTask(r,'导出账本记录','ledger',[],[])
  Object.assign(task,{root:repo,phase})
  openTask(w,0,task)
  return {w,r,task}
}

function renderSidebar(w,r,task){
  return renderToStaticMarkup(h(I18nProvider,{locale:'zh-CN'},h(Context.Provider,{
    value:{w,r,t:task,projects:[],jobs:schedule(w),running:[]}
  },h(Navigation))))
}

function rowActions(w,r,task){
  const sidebar=renderSidebar(w,r,task)
  const row=sidebar.match(/<li\b[^>]*>(?:(?!<li\b)[\s\S])*?导出账本记录(?:(?!<li\b)[\s\S])*?<\/li>/)?.[0]
  assert.ok(row,'侧栏应显示账本任务行')
  return [...row.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/g)].flatMap(([,attributes,content])=>{
    if(/\sdisabled(?:=|\s|$)/.test(attributes))return []
    return [attributes.match(/\baria-label="([^"]*)"/)?.[1]??content.replace(/<[^>]*>/g,'').trim()]
  })
}

test('侧栏先显示收件箱，前 8 条会话后显示更多，再显示需求；选中的较早会话仍有标识',()=>{
  const {w,r,task}=fixture()
  const titles=Array.from({length:10},(_,i)=>`独立记录 ${i+1}`)
  w.chats=titles.map(title=>({...thread(),title}))
  w.chat=8
  const sidebar=renderSidebar(w,r,task)
  const sections=['aria-label="收件箱"','aria-label="独立会话"','>需求</span>'].map(mark=>sidebar.indexOf(mark))
  assert.ok(sections[0]>=0 && sections[0]<sections[1] && sections[1]<sections[2])
  assert.deepEqual([...sidebar.matchAll(/<button class="line"[^>]*title="(独立记录 \d+)"/g)].map(match=>match[1]),titles.slice(0,8))
  assert.match(sidebar,/aria-haspopup="dialog" aria-label="更多 · 独立记录 9"/)
  w.chats=w.chats.slice(0,8)
  w.chat=7
  assert.doesNotMatch(renderSidebar(w,r,task),/aria-label="更多/)
})

test('手动流程在可启动节点行显示文字启动按钮，且不影响自动模式',()=>{
  const {w,r,task}=fixture('已验收')
  task.review=task.test=task.accepted=task.rev
  const starts=()=>[...renderSidebar(w,r,task).matchAll(/<button\b[^>]*aria-label="启动 · ([^"]+)"[^>]*>启动<\/button>/g)].map(match=>match[1])
  assert.match(renderSidebar(w,r,task),/<button\b[^>]*aria-label="执行产品方案设计"/)
  assert.deepEqual(starts(),[])
  r.executionMode='manual'
  for(const [id,title] of [['product','产品方案设计'],['technical','技术方案设计'],['plan','开发计划拆解'],['review','代码评审'],['archive','需求归档']]){
    r.flow.current=id
    assert.deepEqual(starts(),[title],id)
  }
  r.flow.current='review'
  delete task.accepted
  assert.deepEqual(starts(),[])
})

test('侧栏任务行在各停滞状态提供启动，待审查且有未提交文件时提供通过并提交',async t=>{
  const cases=[
    ['闲置','开发',{},true,false],
    ['已停止','开发',{hold:'已停止'},true,false],
    ['中断','开发',{hold:'中断'},true,false],
    ['执行失败','开发',{hold:'失败'},true,false],
    ['待审查','审查',{},true,true],
    ['待审查且无未提交文件','审查',{},true,false],
    ['待测试','测试',{},true,false],
    ['待验收','验收',{},true,false],
    ['旧版差异标记','开发',{},true,false],
    ['已完成','已验收',{},false,false]
  ]
  for(const [state,phase,talk,start,commit] of cases)await t.test(state,()=>{
    const {w,r,task}=fixture(phase)
    Object.assign(task.talk,talk)
    if(state==='待审查')task.changes=[fileChange('ledger.csv','task edit\n','task')]
    if(state==='待审查且无未提交文件')
      task.changes=[{...fileChange('ledger.csv','task edit\n','task'),commit:'b'.repeat(40)}]
    if(state==='旧版差异标记')task.changesError=mismatch
    if(state==='已完成')task.review=task.test=task.accepted=task.rev
    const actions=rowActions(w,r,task)
    assert.deepEqual({start:actions.some(label=>label.includes('启动')),
      commit:actions.some(label=>label.includes('通过并提交'))},{start,commit},actions.join(' / '))
    if(commit){
      const changes=mode=>renderToStaticMarkup(h(I18nProvider,{locale:'zh-CN'},h(Context.Provider,{
        value:{w,r,t:task,running:[]}
      },h(TaskChanges,{request:r,task,mode,rev:task.rev}))))
      assert.match(changes('review'),/通过并提交/)
      assert.doesNotMatch(changes('review'),/添加项目变更|Git 提交/)
      assert.match(changes('changes'),/添加项目变更/)
    }
  })
})

test('侧栏不能打开等待依赖的开发任务，前置验收后开放同一入口',()=>{
  const {w,r,task}=fixture()
  r.projects=['portal','ledger']
  r.projectRoots=['/workspace/portal',repo]
  task.scopedProject=true
  const appended=addPlanTask(w,r,'追加任务','Codex')
  assert.deepEqual(appended.deps,[task.id])
  const downstream=addPlanTask(w,r,'显示完整的开发任务名称，便于辨认长标题','Claude',{target:task,position:'after'})
  assert.deepEqual(downstream.deps,[task.id])
  assert.equal(downstream.talk.agent,'Claude')
  assert.equal(downstream.project,'portal')
  assert.deepEqual(runScope({request:r,task:downstream}).map(p=>p.root),r.projectRoots)
  const button=()=>renderSidebar(w,r,task).match(new RegExp('<button[^>]* data-task="'+downstream.id+'"[^>]*>.*?</button>'))?.[0]
  assert.match(button(),/aria-disabled="true"/)
  assert.match(button(),/等待依赖/)
  assert.equal(openTaskSession(w,0,downstream),false)
  assert.equal(r.selected,task.id)

  task.phase='已验收'
  task.review=task.test=task.accepted=task.rev
  assert.doesNotMatch(button(),/aria-disabled|等待依赖/)
  assert.equal(openTaskSession(w,0,downstream),true)
  assert.equal(r.selected,downstream.id)
})

async function withConversation(w,{files=[],commit,respond,runTests},check){
  const document=new EventTarget()
  const window=Object.assign(new EventTarget(),{HTMLIFrameElement:class {}})
  const container=Object.assign(new EventTarget(),{nodeType:11,ownerDocument:document})
  const calls=[],prompts=[],unexpected=[]
  let saved
  window.__TAURI__={core:{async invoke(command,args){
    if(command==='save'){
      saved=args.data
      return args.expected+1
    }
    if(command==='ask'){
      prompts.push(args.prompt)
      return respond(args.prompt,prompts.length)
    }
    if(command==='snapshot_task_changes'&&args.root===repo)return structuredClone(files)
    calls.push({command,args})
    if(command==='commit_task_changes'&&commit)return commit(args)
    if(command==='run_auto_tests'&&runTests)return runTests(args)
    unexpected.push(command)
    throw Error(`未预期的桌面请求 ${command}`)
  }}}
  const globals={window,document,IS_REACT_ACT_ENVIRONMENT:true}
  const previous=Object.fromEntries(Object.keys(globals).map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]))
  for(const [key,value] of Object.entries(globals))Object.defineProperty(globalThis,key,{value,configurable:true,writable:true})
  let actions,running=[]
  function Controller(){
    const [,redraw]=useReducer(n=>n+1,0)
    actions=useSessionActions({w,running,exclusive:async fn=>fn(),
      edit(change){change();persist(w,assert.fail);redraw();return true},
      setRunning(update){running=update(running);redraw()},loadProject:async()=>{},
      projects:w.projects,notify:message=>unexpected.push(message)})
    return null
  }
  const root=createRoot(container)
  try{
    await act(async()=>root.render(h(Controller)))
    const send=(task,text)=>act(async()=>{
      task.talk.draft=text
      assert.equal(await actions.send(task.talk),true)
    })
    const startTask=(request,task)=>act(async()=>{
      const {start}=taskTreeActions(request,task,running)
      assert.equal(await actions.sendUserText(task.talk,createI18n(w.settings.locale).t(start)),true)
    })
    await check({send,startTask,calls,prompts,readSaved:async()=>{
      await flush()
      return upgrade(JSON.parse(saved))
    }})
    assert.deepEqual(unexpected,[])
  }finally{
    try{await act(async()=>root.unmount());await flush()}
    finally{
      for(const [key,descriptor] of Object.entries(previous)){
        if(descriptor)Object.defineProperty(globalThis,key,descriptor)
        else delete globalThis[key]
      }
    }
  }
}

const stageReply=action=>JSON.stringify({calls:[{name:'update_task_stage',arguments:{action}}]})

test('手动任务等待用户逐步启动，审查失败不自动修复，测试通过也不自动验收',async()=>{
  const {w,r,task}=fixture()
  r.executionMode='manual'
  r.autoDeliver=true
  r.automation={reviewer:'自动',tests:true,repairs:2}
  const files=[]
  const own=fileChange('ledger.csv','task edit\n','ledger')
  let replies=[]
  await withConversation(w,{files,commit:()=>'abc123',runTests:()=>({runner:'npm test',passed:true,output:'1 passed'}),
    respond:()=>{
      assert.ok(replies.length,'不应自动发起其他阶段')
      const reply=replies.shift()
      return typeof reply==='function'?reply():reply
    }},
  async ({startTask,send,calls})=>{
    function at(phase){
      assert.equal(task.phase,phase,task.talk.messages.at(-1)?.text)
      assert.equal(task.talk.queue?.length??0,0,phase+'阶段等待手动启动，不应有排队轮次')
      assert.equal(replies.length,0)
    }
    replies=[JSON.stringify({calls:[{name:'execute_task',arguments:{}}]}),()=>{
      files.push(own)
      return JSON.stringify({message:'已实现账本导出。'})
    }]
    await startTask(r,task)
    at('审查')

    replies=[stageReply('review'),JSON.stringify({passed:false,summary:'缺少边界覆盖'})]
    await startTask(r,task)
    at('审查')
    assert.equal(task.qualityLog.at(-1)?.passed,false)
    replies=[stageReply('review'),JSON.stringify({passed:true,summary:'复核通过'})]
    await startTask(r,task)
    at('测试')
    assert.equal(calls.some(({command})=>command==='run_auto_tests'),false)

    replies=[stageReply('test')]
    await startTask(r,task)
    at('验收')
    assert.equal(task.test,task.rev)
    assert.equal(calls.some(({command})=>command==='commit_task_changes'),false)

    replies=[JSON.stringify({message:'已核对验收条件，可以确认验收。'})]
    await startTask(r,task)
    at('验收')
    assert.equal(task.accepted,undefined)
    replies=[stageReply('accept')]
    await send(task,'确认验收')
    at('已验收')
    assert.equal(task.accepted,task.rev)
    assert.deepEqual(calls.map(({command})=>command),['run_auto_tests','commit_task_changes'])
  })
})

test('磁盘内容偏离任务记录时，原任务会话仍能发起审查',async()=>{
  const {w,task}=fixture('审查')
  const recorded=fileChange('ledger.csv','recorded export\n','recorded')
  task.changes=[recorded]
  task.changesError=mismatch
  const live=fileChange(recorded.path,'current disk export\n','disk')
  await withConversation(w,{files:[live],respond:(_prompt,index)=>index===1?
    stageReply('review'):JSON.stringify({passed:true,summary:'已核对磁盘上的实际导出内容'})},
  async ({send,prompts})=>{
    await send(task,'请继续审查当前任务的代码变更。')
    assert.ok(prompts.slice(1).some(prompt=>prompt.includes(live.path)),
      `应把当前文件交给审查 Agent，原会话回执 ${task.talk.messages.at(-1)?.text}`)
  })
})

test('是否明确授权决定当前版本能否验收，验收后保留实际失败记录并解锁下游',async t=>{
  for(const [input,allowed] of [['当前任务还有哪些验收条件需要核对？',false],['确认验收',true]])await t.test(input,async()=>{
    const {w,r,task}=fixture('验收')
    const downstream=newTask(r,'汇总导出结果','ledger',[task.id],[])
    const recorded=fileChange('ledger.csv','recorded export\n','recorded')
    task.changes=[{...recorded,base:recorded.before,baseVersion:recorded.beforeVersion}]
    task.changesError=mismatch
    task.review=task.rev
    const failedRun={rev:task.rev,runner:'npm test',at:'2026-01-01T00:00:00Z',passed:false,output:'金额列测试失败'}
    task.run={...failedRun}
    const rows=workspace=>schedule(workspace).rows.filter(row=>[task.id,downstream.id].includes(row.t.id))
    const live=fileChange(recorded.path,'current disk export\n','disk')
    const files=[live]
    await withConversation(w,{files,commit:()=>'abc123',respond:()=>stageReply('accept')},async ({send,readSaved,calls})=>{
      assert.deepEqual(rows(w).map(row=>row.status),['待验收','等待依赖'])
      await send(task,input)
      assert.equal(task.accepted,undefined,'磁盘与任务记录不一致，不能提交未核对的版本')
      assert.equal(calls.length,0)
      if(allowed){
        assert.ok(task.talk.clarification?.question.includes(recorded.path))
        assert.equal(rows(w)[1].status,'等待依赖')
        files[0]=recorded
        await send(task,input)
        assert.equal(task.changes[0].commit,'abc123')
      }
      assert.equal(task.accepted,allowed?task.rev:undefined,task.talk.messages.at(-1)?.text)
      assert.deepEqual(task.run,failedRun)
      assert.equal(task.review,task.rev)
      assert.equal(task.test,undefined)
      assert.equal(task.evidence,undefined)
      if(!allowed){
        assert.deepEqual(rows(w).map(row=>row.status),['待验收','等待依赖'])
        return
      }
      const reloaded=await readSaved()
      assert.deepEqual(rows(reloaded).map(row=>row.status),['已完成','可执行'])
      const restored=reloaded.requests[0].tasks.find(item=>item.id===task.id)
      assert.deepEqual(restored.run,failedRun)
      invalidate(reloaded.requests[0],restored)
      assert.equal(rows(reloaded)[1].status,'等待依赖')
    })
  })
})

test('通过并提交只把当前任务独有的文件交给桌面 Git，跳过混合文件并把提交标识写回原会话',async()=>{
  const {w,r,task}=fixture()
  r.executionMode='manual'
  r.automation.tests=true
  const other=request('另一项需求','ledger')
  const peer=newTask(other,'排版调整','ledger',[],[])
  peer.root=repo
  w.requests.push(other)
  const own=fileChange('ledger.csv','ledger task only\n','ledger')
  const outside=fileChange('format.css','other task only\n','format')
  const sharedBefore=fileChange('shared.js','other task edited first\n','prior')
  const sharedAfter=fileChange('shared.js','both tasks edited this file\n','both')
  attributeChanges(other,peer,[],[outside,sharedBefore])
  attributeChanges(r,task,[outside,sharedBefore],[own,outside,sharedAfter])
  task.phase='审查'
  const reviewVersion=task.rev
  const hash='f15e08a3b1f92a2a2b998ccc66bec21ee001d8e5'
  const live=fileChange(own.path,'updated after task\n','live')
  await withConversation(w,{files:[live,outside,sharedAfter],commit:()=>hash,
    respond:()=>{
      openTask(w,1,peer)
      return stageReply('pass_review_and_commit')
    }},async ({send,calls})=>{
    await send(task,'通过并提交')
    assert.equal(w.requests[w.active],other)
    assert.equal(task.talk.messages.find(({from})=>from==='我')?.text,'通过并提交')
    assert.equal(task.review,reviewVersion,task.talk.messages.at(-1)?.text)
    assert.deepEqual(calls.map(({command,args})=>[command,args.root,args.files?.map(file=>file.path)]),
      [['commit_task_changes',repo,[own.path]]])
    assert.deepEqual(task.changeCommits?.map(({root,hash,paths})=>({root,hash,paths})),
      [{root:repo,hash,paths:[own.path]}])
    assert.deepEqual(calls[0].args.files,[live])
    assert.equal(task.changes.find(file=>file.path===own.path)?.commit,hash)
    assert.equal(task.changes.find(file=>file.path===sharedAfter.path)?.commit,undefined)
    assert.equal(peer.changeCommits,undefined)
    assert.deepEqual(peer.talk.messages,[])
    const receipt=task.talk.messages.filter(({from})=>from!=='我').map(({text})=>text).join('\n')
    assert.ok(receipt.includes(hash.slice(0,7)),receipt)
    assert.ok(receipt.includes(sharedAfter.path),receipt)
    assert.match(receipt,/混合|混有|其他任务|已有改动|基线|归属|起点/)
  })
})

test('Git 返回失败时保留审查通过和未提交改动，并在原会话显示失败',async()=>{
  const {w,r,task}=fixture()
  const own=fileChange('ledger.csv','ledger task only\n','ledger')
  attributeChanges(r,task,[],[own])
  task.phase='审查'
  const failure='Git fixture rejected the commit'
  await withConversation(w,{files:[own],commit:()=>{throw Error(failure)},
    respond:()=>stageReply('pass_review_and_commit')},async ({send,calls})=>{
    await send(task,'通过并提交')
    assert.equal(task.review,task.rev,task.talk.messages.at(-1)?.text)
    assert.equal(calls.filter(({command})=>command==='commit_task_changes').length,1)
    assert.equal(task.changes[0].commit,undefined)
    assert.equal(task.changeCommits?.length??0,0)
    assert.ok(task.talk.messages.some(({from,text})=>from!=='我'&&text.includes(failure)))
  })
})
