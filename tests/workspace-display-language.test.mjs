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
import {renderToStaticMarkup} from 'react-dom/server'
import {upgrade} from '../src/data/seed.ts'
import {file,newTask,openTask,request,schedule} from '../src/domain/workflow.ts'
import {selectNode} from '../src/domain/requestFlow.ts'
import {I18nProvider} from '../src/i18n/index.ts'
import {applyReview,applyTests} from '../src/domain/automation.ts'
import {testReceiptText} from '../src/domain/testReports.ts'
import {createI18n} from '../src/i18n/messages.ts'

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
const [{Context},{SidebarMenus},{Navigation},{Dialogs},{Chat},{ChatRun},{useSessionActions},
  {flush,persist,saveConversationOptions}]=await Promise.all([
  import('../src/ui/context.ts'),import('../src/ui/SidebarMenu.tsx'),import('../src/ui/Navigation.tsx'),
  import('../src/ui/Dialogs.tsx'),import('../src/ui/Chat.tsx'),import('../src/ui/ChatRun.ts'),
  import('../src/ui/sessionActions.ts'),import('../src/platform/persistence.ts')
]).finally(()=>hook.deregister())

function render(w,surface,busy=false,host={}){
  const channel=w.chats[w.chat]
  const running=busy?[{channel,agent:channel.agent,run:new ChatRun(channel.messages[0],channel.agent)}]:[]
  return renderToStaticMarkup(h(I18nProvider,{locale:w.settings.locale},
    h(Context.Provider,{value:{w,running,projects:w.projects,jobs:schedule(w),...host}},surface)))
}
const project={name:'账簿 English',root:'/workspace/ledger'}
const draft='  草稿 English\n下一行  '
const message='历史消息 English'
const reply='Agent 原文 English'
const code='const result = 42'

function reopen(settings){
  const workspace={schema:1,mode:'local',requests:[],active:0,chat:1,limit:6,
    panel:'需求与任务',hideChats:false,hideInbox:false,settings,projects:[project],chats:[
      {title:'另一个会话',agent:'Codex',draft:'',messages:[]},
      {title:'账簿会话',agent:'Codex',draft,messages:[{from:'我',text:message,trace:{agent:'Codex',duration:1000,
        outcome:'done',steps:[{id:'read',title:'Read ledger',status:'done'}]}},
      {from:'Codex',text:reply+'\n\n```js\n'+code+'\n```'}],projects:[project]}
    ]}
  return upgrade(JSON.parse(JSON.stringify(workspace)))
}

function buttonLabel(html,name){
  assert.ok([...html.matchAll(/<button\b[^>]*\baria-label="([^"]+)"/g)]
    .some(([,label])=>name.test(label)),`Missing button name ${name}`)
}

test('reopened settings show the saved language or Simplified Chinese fallback',async t=>{
  for(const [name,settings,locale] of [
    ['旧工作区',{},'zh-CN'],['未知值',{locale:'fr-FR'},'zh-CN'],
    ['非字符串',{locale:['en-US']},'zh-CN'],['已保存英文',{locale:'en-US'},'en-US']
  ]) await t.test(name,()=>{
    const w=reopen(settings)
    assert.equal(w.settings.locale,locale)
    const html=render(w,h(Dialogs,{kind:'settings'}))
    const english=locale==='en-US'
    assert.equal(html.match(/<h2\b[^>]*>([^<]+)<\/h2>/)?.[1],english?'General':'常规')
    const select=[...html.matchAll(/<select\b([^>]*)>([\s\S]*?)<\/select>/g)]
      .find(([,attrs])=>attrs.includes(`aria-label="${english?'Display Language':'界面语言'}"`))
    assert.ok(select,'Missing accessible display-language selector')
    const options=[...select[2].matchAll(/<option\b([^>]*)>([^<]+)<\/option>/g)]
      .map(([,attrs,label])=>({value:attrs.match(/\bvalue="([^"]+)"/)?.[1],label,selected:/\sselected(?:\s|=|$)/.test(attrs)}))
    assert.deepEqual(options.map(({label})=>label).sort(),['English','简体中文'])
    assert.deepEqual(options.filter(option=>option.selected).map(option=>option.value),[locale])
    assert.match(html,english?/>Save Settings<\/button>/:/>保存设置<\/button>/)
    assert.match(html,english?/>Cancel<\/button>/:/>取消<\/button>/)
  })
})

test('sidebar action names follow the locale without translating the active session or project',()=>{
  const cases=[
    ['zh-CN',[/^新建会话$/,/^新建需求$/,/^设置$/]],
    ['en-US',[/^New (Chat|Conversation|Session)$/i,/^New (Request|Requirement)$/i,/^Settings$/i]]
  ]
  for(const [locale,names] of cases){
    const html=render(reopen({locale}),h(SidebarMenus,null,h(Navigation)))
    for(const name of names)buttonLabel(html,name)
    const active=html.match(/<button\b[^>]*aria-current="true"[^>]*>([\s\S]*?)<\/button>/)
    assert.ok(active?.[1].includes('账簿会话'),'The second session should remain selected')
    assert.ok(html.includes(project.name))
  }
})

test('Chat labels send and queue separately while preserving input and history',()=>{
  const cases=[
    ['zh-CN','输入消息',/给.*Codex.*发送消息/,/^发送消息$/,/^加入发送队列$/],
    ['en-US','Enter a message',/\b(?:message|send|ask)\b.*Codex/i,
      /^Send message$/i,/\b(?:queue|enqueue)\b/i]
  ]
  for(const [locale,input,placeholder,send,queue] of cases){
    const workspace=reopen({locale})
    const question=workspace.chats[workspace.chat].messages[0]
    const taskRun=new ChatRun(question,'Codex')
    taskRun.record({name:'update_task_stage',arguments:{action:'submit'}},'done')
    taskRun.record({name:'write_plan',arguments:{document:'product'}},'done')
    question.trace.steps.push(
      ...taskRun.actions,
      {id:'local-legacy',title:'写入需求交接',status:'done'},
      {id:'agent-step',title:'读取任务',status:'done'}
    )
    const html=render(workspace,h(Chat))
    const box=html.match(/<textarea\b([^>]*)>([\s\S]*?)<\/textarea>/)
    assert.ok(box,'Missing Chat input')
    assert.ok(box[1].includes(`aria-label="${input}"`),`Missing input name ${input}`)
    assert.match(box[1].match(/\bplaceholder="([^"]*)"/)?.[1]??'',placeholder)
    assert.equal(box[2],draft)
    assert.ok(html.includes(message))
    assert.ok(html.includes(reply))
    assert.ok(html.includes(code))
    assert.ok(html.includes(project.name))
    assert.match(html,/<details>\s*<summary>[\s\S]*Read ledger/)
    assert.ok(html.includes(locale==='en-US'?'Update task stage':'处理任务阶段'))
    assert.ok(html.includes(locale==='en-US'?'Save requirement handoff':'写入需求交接'))
    assert.ok(html.includes(locale==='en-US'?'<code>Product plan</code>':'<code>产品方案</code>'))
    assert.ok(html.includes('读取任务'))
    assert.equal([...html.matchAll(/<button\b/g)].length,2)
    const details=locale==='en-US'?/^Conversation details$/:/^会话详情$/
    buttonLabel(html,details)
    buttonLabel(html,send)
    const busy=render(workspace,h(Chat),true)
    buttonLabel(busy,details)
    buttonLabel(busy,queue)
    buttonLabel(busy,locale==='en-US'?/^Stop generating$/:/^停止生成$/)
    assert.equal([...busy.matchAll(/<button\b/g)].length,3)
  }
})

test('requirement Chat localizes built-in node labels and preserves a renamed node',()=>{
  const w=reopen({locale:'zh-CN'})
  const r=request('用户需求',project.name)
  w.requests=[r]
  r.flow.results.product='产品方案原文'
  r.flow.current='technical'
  selectNode(w,r,'product')
  const t=r.tasks[0]
  for(const [locale,title,current] of [
    ['zh-CN','产品方案设计','当前 · 技术方案设计'],
    ['en-US','Product Design','Current · Technical Design']
  ]){
    w.settings.locale=locale
    const html=render(w,h(Chat),false,{r,t})
    assert.ok(html.includes(`aria-label="${title}"`),`Missing node title ${title}`)
    assert.ok(html.includes(current),`Missing current node ${current}`)
    assert.ok(html.includes(r.title))
  }
  const node=r.flow.definition.nodes.find(node=>node.id==='product')
  assert.equal(node.title,'产品方案设计')
  node.title='自定义 Product'
  assert.match(render(w,h(Chat),false,{r,t}),/aria-label="自定义 Product"/)
})

test('the Chat input opens the native picker and sends the selected file with the draft',async()=>{
  for(const locale of ['zh-CN','en-US']){
    const w=reopen({locale})
    const channel=w.chats[w.chat]
    let input,picker,opened=0,sent
    function capture(element){
      if(!element||typeof element!=='object')return
      if(element.type==='textarea')input=element.props
      if(element.type==='input'&&element.props.type==='file')picker=element.props
      for(const child of [element.props?.children].flat(Infinity))capture(child)
    }
    function CaptureChat(){
      const chat=Chat()
      capture(chat)
      return chat
    }
    const host={edit:commit=>{commit();return true},send:thread=>{sent={draft:thread.draft,attachments:thread.attachments}}}
    render(w,h(CaptureChat),false,host)
    picker.ref.current={click:()=>opened++}
    function key(name,mod){
      let handled=false
      input.onKeyDown({key:name,[mod]:true,nativeEvent:{isComposing:false},preventDefault:()=>{handled=true}})
      return handled
    }
    assert.equal(key('o','ctrlKey'),true,'Ctrl+O should open the native picker')
    assert.equal(opened,1)
    const selected={files:[new File(['内容 English'],'notes.txt')],value:'notes.txt'}
    const reading=picker.onChange({currentTarget:selected})
    w.chat=0
    await reading
    assert.equal(w.chats[0].attachments,undefined)
    assert.equal(selected.value,'')
    w.chat=1
    assert.equal(key('o','metaKey'),true,'Cmd+O should also open the native picker')
    assert.equal(opened,2)
    await picker.onChange({currentTarget:{files:[],value:''}})
    assert.equal(channel.draft,draft)
    assert.deepEqual(channel.attachments?.map(({name,text})=>({name,text})),[{name:'notes.txt',text:'内容 English'}])
    assert.equal(key('Enter','ctrlKey'),true)
    assert.deepEqual(sent,{draft,attachments:channel.attachments})
  }
})

async function withConfigurationSession(check,projectInvoke){
  const w=reopen({locale:'en-US'})
  const origin=w.chat
  const channel=w.chats[origin]
  const document=new EventTarget()
  const desktop=Object.assign(new EventTarget(),{HTMLIFrameElement:class {}})
  const container=Object.assign(new EventTarget(),{nodeType:11,ownerDocument:document})
  const release=Promise.withResolvers()
  const started=Promise.withResolvers()
  const writes=[],requests=[],projectWrites=[]
  let blockNext=false
  desktop.__TAURI__={core:{async invoke(command,args){
    if(command==='ask'){
      const response=Promise.withResolvers()
      requests.push({...response,args})
      return response.promise
    }
    if(command==='write_project'){projectWrites.push(args);return}
    if(command!=='save'&&projectInvoke)return projectInvoke(command,args)
    assert.equal(command,'save')
    const snapshot=JSON.parse(args.data).chats[origin]
    writes.push(snapshot)
    if(blockNext){
      blockNext=false
      started.resolve()
      await release.promise
    }
    return args.expected+1
  }}}
  const globals={window:desktop,document,IS_REACT_ACT_ENVIRONMENT:true}
  const previous=Object.fromEntries(Object.keys(globals).map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]))
  for(const [key,value] of Object.entries(globals))Object.defineProperty(globalThis,key,{value,configurable:true,writable:true})
  let root,actions,running=[]
  function Controller(){
    const [,redraw]=useReducer(n=>n+1,0)
    actions=useSessionActions({w,running,saveConversationOptions,exclusive:async fn=>fn(),
      edit(change){change();persist(w,assert.fail);redraw();return true},
      setRunning(update){running=update(running);redraw()},
      loadProject:async()=>{},notify:assert.fail})
    return null
  }
  try{
    root=createRoot(container)
    await act(async()=>root.render(h(Controller)))
    await check({w,channel,requests,writes,projectWrites,release,started,actions,
      activeRun:()=>running[0].run,blockSave:()=>{blockNext=true}})
  }finally{
    release.resolve()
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

test('task Chat explains rejected edit and acceptance actions in the selected language',async t=>{
  for(const [locale,name,action,reason] of [
    ['en-US','edit_task','take',/open.*file.*edit/i],
    ['en-US','update_task_stage','accept',/review and test the current version/i],
    ['zh-CN','edit_task','take',/打开要修改的文件/],
    ['zh-CN','update_task_stage','accept',/重新审查和测试当前版本/]
  ])await t.test(locale+' '+action,()=>withConfigurationSession(async ({w,requests,actions})=>{
    const r=request('用户需求',project.name)
    const task=newTask(r,'用户任务',project.name,[],[])
    if(action==='accept')Object.assign(task,{phase:'验收',rev:2,review:2,test:1,evidence:'旧版本测试'})
    w.requests=[r]
    w.settings.locale=locale
    openTask(w,0,task)
    const before={...task,talk:undefined}
    await act(async()=>{
      task.talk.draft='Original request'
      assert.equal(await actions.send(task.talk),true)
    })
    await act(async()=>{
      task.talk.draft='  未发送的 Draft  '
      requests[0].resolve(JSON.stringify({calls:[{name,arguments:{action}}]}))
    })
    const receipt=task.talk.messages.at(-1)
    assert.equal(receipt.from,'系统')
    assert.match(receipt.text,reason)
    assert.equal(task.talk.draft,'  未发送的 Draft  ')
    assert.deepEqual({...task,talk:undefined},before)
    await flush()
  }))
})

test('task Chat requires the user to confirm an existing edit preview',async t=>{
  for(const [input,approved,early=false] of [
    ['Confirm.',true],['确认。',true],['Do not confirm. Keep my draft.',false],
    ['What would this change?',false],['Confirm.',false,true]
  ])await t.test(early?'confirmation queued before preview':input,()=>withConfigurationSession(async ({w,requests,actions,projectWrites})=>{
    const r=request('Revision',project.name)
    const task=newTask(r,'Edit',project.name,[],[file('draft.txt','original')])
    Object.assign(task,{rev:2,draft:['edited'],root:project.root})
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
    if(early)await send(input)
    await reply(0,'release')
    assert.equal(task.talk.pending?.type,'release')
    if(!early)await send(input)
    await reply(1,'confirm')
    assert.equal(task.rev,approved?3:2)
    assert.equal(task.files[0].text,approved?'edited':'original')
    assert.deepEqual(task.draft,approved?undefined:['edited'])
    assert.deepEqual(projectWrites.map(({expected,text})=>({expected,text})),approved?[{expected:'original',text:'edited'}]:[])
    assert.equal(task.talk.pending?.type,approved?undefined:'release')
    assert.match(task.talk.messages.at(-1).text,approved?/Version 3 is in review/i:/reply.*confirm/i)
    await flush()
  }))
})

test('task Chat binds explicit human acceptance to the version and results available at send time',async t=>{
  for(const [name,locale,input,early,accepted,receipt] of [
    ['refusal','en-US','Do not accept this task. Summarize the test results.',false,false,/confirm acceptance/i],
    ['question','en-US','Can I accept this task?',false,false,/confirm acceptance/i],
    ['English approval','en-US','Please accept this task.',false,true,/v2 · Accepted/],
    ['Chinese approval','zh-CN','确认验收。',false,true,/v2 · 已验收/],
    ['queued before current results','en-US','Confirm acceptance.',true,false,/confirm acceptance/i]
  ])await t.test(name,()=>withConfigurationSession(async ({w,requests,actions})=>{
    w.settings.locale=locale
    const r=request('Review',project.name)
    const task=newTask(r,'Review',project.name,[],[])
    Object.assign(task,{phase:'验收',rev:2,review:2,test:early?1:2,evidence:'Current test evidence'})
    w.requests=[r]
    openTask(w,0,task)
    const send=async input=>{task.talk.draft=input;assert.equal(await actions.send(task.talk),true)}
    if(early)await act(async()=>send('Summarize the tests.'))
    await act(async()=>send(input))
    if(early)await act(async()=>{
      task.test=2
      requests[0].resolve('Test summary')
    })
    await act(async()=>requests.at(-1).resolve(JSON.stringify({
      calls:[{name:'update_task_stage',arguments:{action:'accept'}}]
    })))
    assert.equal(task.phase,accepted?'已验收':'验收')
    assert.equal(task.accepted,accepted?2:undefined)
    assert.match(task.talk.messages.at(-1).text,receipt)
    await flush()
  }))
})

test('task Chat binds manual review and external test results to the user’s decision',async t=>{
  for(const [input,phase,action,passed] of [
    ['Do not mark this review as passed. Summarize the changes.','审查','pass_review',false],
    ['审查通过。','审查','pass_review',true],
    ['I have not run any tests. Explain what to run.','测试','record_test',false],
    ['Tests passed: Opened the report and verified the totals.','测试','record_test',true]
  ])await t.test(input,()=>withConfigurationSession(async ({w,requests,actions})=>{
    const r=request('Review',project.name)
    const task=newTask(r,'Review',project.name,[],[])
    Object.assign(task,{phase,rev:2,review:phase==='测试'?2:undefined})
    w.requests=[r]
    openTask(w,0,task)
    await act(async()=>{
      task.talk.draft=input
      assert.equal(await actions.send(task.talk),true)
    })
    await act(async()=>requests[0].resolve(JSON.stringify({
      calls:[{name:'update_task_stage',arguments:{action,evidence:'Agent-invented results'}}]
    })))
    assert.equal(task.phase,passed?(action==='pass_review'?'测试':'验收'):phase)
    assert.equal(task.test,passed&&action==='record_test'?2:undefined)
    assert.equal(task.evidence,passed&&action==='record_test'?'Opened the report and verified the totals.':undefined)
    if(!passed)assert.match(task.talk.messages.at(-1).text,action==='pass_review'?/review passed/i:/actual test results/i)
    await flush()
  }))
})

test('task Chat verifies committed files before recording acceptance',async t=>{
  const root=mkdtempSync(join(tmpdir(),'ply2-task-accept-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const git=(...args)=>execFileSync('git',['-C',root,...args],{encoding:'utf8'}).trim()
  git('init','-q','-b','main')
  git('config','user.name','Ply2 Test')
  git('config','user.email','ply2@example.invalid')
  git('config','core.autocrlf','false')
  writeFileSync(join(root,'.gitattributes'),'app.ts text eol=crlf\n')
  git('add','.gitattributes')
  function commit(contents){
    writeFileSync(join(root,'app.ts'),contents)
    git('add','app.ts')
    git('-c','commit.gpgsign=false','commit','-qm',contents)
    return git('rev-parse','HEAD')
  }
  const reviewedText='// reviewed contents\r\n'
  const reviewed=commit(reviewedText)
  const reviewedBlob=git('rev-parse',reviewed+':app.ts')
  const reviewedVersion=`100644:${reviewedBlob}:${git('hash-object','--no-filters','app.ts')}`
  for(const scenario of ['current','rewritten','unrelated','rewrite then unrelated','normalized line endings'])await t.test(scenario,()=>
    withConfigurationSession(async ({w,requests,actions})=>{
      const rewritten=scenario.includes('rewrit')
      const normalized=scenario==='normalized line endings'
      const changed=rewritten||normalized
      const unrelated=scenario.includes('unrelated')
      if(git('rev-parse','HEAD:app.ts')!==reviewedBlob)commit(reviewedText)
      const r=request('Review','repo')
      const task=newTask(r,'Review','repo',[],[])
      Object.assign(task,{root,phase:'验收',rev:2,review:2,test:2,evidence:'Current test evidence',
        run:{rev:2,runner:'npm test',at:'2026-01-01',passed:true,output:'Current test evidence'},
        changes:[{root,path:'app.ts',status:'added',before:'',after:reviewedText,afterVersion:reviewedVersion,
          base:'',head:'',branch:git('symbolic-ref','HEAD'),commit:reviewed}]})
      const downstream=newTask(r,'Next','repo',[task.id],[])
      w.requests=[r]
      openTask(w,0,task)
      await act(async()=>{
        task.talk.draft='Confirm acceptance.'
        assert.equal(await actions.send(task.talk),true)
      })
      if(rewritten)commit('// new contents\r\n')
      if(normalized){
        git('update-index','--assume-unchanged','app.ts')
        writeFileSync(join(root,'app.ts'),reviewedText.replace('\r\n','\n'))
        assert.equal(git('hash-object','--path=app.ts','app.ts'),reviewedBlob)
        // A prior record for the same Git blob cannot stand in for the current review.
        task.changes.unshift({...task.changes[0],afterVersion:`100644:${reviewedBlob}:${reviewedBlob}`})
      }
      if(unrelated){
        const path=changed?'second.txt':'other.txt'
        writeFileSync(join(root,path),'reviewed b')
        git('add',path)
        git('-c','commit.gpgsign=false','commit','-qm','other','--',path)
        const hash=git('rev-parse','HEAD')
        const blob=git('rev-parse',hash+':'+path)
        task.changes.push({...task.changes[0],path,after:'reviewed b',afterVersion:`100644:${blob}:${blob}`,commit:hash})
        task.changeCommits=[{root,hash,paths:[path],at:'2026-01-02'}]
      }
      await act(async()=>requests[0].resolve(JSON.stringify({
        calls:[{name:'update_task_stage',arguments:{action:'accept'}}]
      })))
      assert.equal(task.phase,changed?'验收':'已验收')
      assert.equal(task.accepted,changed?undefined:2)
      assert.equal(schedule(w).rows.find(row=>row.t===downstream).status,changed?'等待依赖':'可执行')
      assert.match(task.talk.messages.at(-1).text,changed?/files changed/i:/v2 · Accepted/)
      await flush()
    },(command,args)=>{
      assert.equal(args.root,root)
      if(command==='list_project')return {root,head:git('rev-parse','HEAD'),branch:git('branch','--show-current')}
      if(command==='verify_committed_task_paths')return args.files.map(({path,commit,branch,afterVersion})=>{
        if(scenario==='normalized line endings')assert.equal(args.files.length,2)
        const entry=git('ls-tree',commit,'--',path)
        const [mode,,oid]=entry.split(/\s+/)
        return git('symbolic-ref','HEAD')===branch&&entry===git('ls-tree','HEAD','--',path)&&
          afterVersion===`${mode}:${oid}:${git('hash-object','--no-filters',path)}`
      })
      assert.equal(command,'snapshot_task_changes')
      assert.equal(git('status','--porcelain'),'')
      return []
    }))
})

test('Chat localizes automatic delivery status and generated quality details after a locale switch',()=>{
  const w=reopen({locale:'zh-CN'})
  const r=request('用户需求',project.name)
  w.requests=[r]
  r.autoDeliver=true
  selectNode(w,r,'product')
  const surface=t=>render(w,h(Chat),false,{r,t})
  assert.match(surface(r.tasks[0]),/自动交付 · 产品方案设计/)
  w.settings.locale='en-US'
  assert.match(surface(r.tasks[0]),/Automatic delivery · Product Design/)

  const task=newTask(r,'用户任务',project.name,[],[])
  r.autoDeliver=false
  openTask(w,0,task)
  task.phase='审查'
  const step={kind:'审查',rev:task.rev,developer:{agent:'Codex'},attempt:0}
  applyReview(r,task,step,'Codex','Reviewer 原文')
  assert.match(surface(task),/The review returned no clear decision/)
  assert.doesNotMatch(surface(task),/未取得明确结论/)
  Object.assign(task,{phase:'测试',review:task.rev})
  applyTests(r,task,{...step,kind:'测试'},{runner:'node',passed:true,output:'Test output 原文'})
  assert.match(surface(task),/node tests passed · /)
  assert.doesNotMatch(surface(task),/node 测试通过 · /)
  assert.match(surface(task),/Test output 原文/)
  w.settings.locale='zh-CN'
  assert.match(surface(task),/node 测试通过 · /)

  r.autoDeliver=true
  Object.assign(task,{phase:'测试',review:task.rev})
  const output='Test runner output 原文\n  indented output'
  const testReceipt=applyTests(r,task,{...step,kind:'测试'},{runner:'node',passed:false,unavailable:true,output,
    diagnostics:[{kind:'missingSuite',heading:'/用户项目'}]})
  task.talk.messages.push({from:'系统',text:testReceiptText(testReceipt,createI18n('zh-CN').t),testReceipt})
  assert.match(surface(task),/未找到可运行的项目测试/)
  assert.match(surface(task),/请按项目已有技术栈补齐/)
  w.settings.locale='en-US'
  assert.match(surface(task),/Add tests and a test command/)
  assert.match(surface(task),/No runnable project tests were found/)
  assert.doesNotMatch(surface(task),/未找到可运行的项目测试/)
  assert.doesNotMatch(surface(task),/请按项目已有技术栈补齐/)
  assert.ok(surface(task).includes(output))
})

test('requirement Chat localizes a rejected task move and preserves the task tree',()=>
  withConfigurationSession(async ({w,requests,actions})=>{
    const r=request('Workflow',project.name)
    const parent=newTask(r,'Parent',project.name,[],[])
    const child=newTask(r,'Child',project.name,[],[])
    child.parentId=parent.id
    r.flow.current='plan'
    w.requests=[r]
    const channel=selectNode(w,r,'plan')
    await act(async()=>{
      channel.draft='Move Parent inside Child'
      assert.equal(await actions.send(channel),true)
    })
    await act(async()=>requests[0].resolve(JSON.stringify({
      calls:[{name:'arrange_tasks',arguments:{moves:[{taskId:parent.id,targetId:child.id,position:'inside'}]}}]
    })))
    assert.match(channel.messages.at(-1).text,/cannot move a task under one of its own subtasks/i)
    assert.equal(parent.parentId,undefined)
    assert.equal(child.parentId,parent.id)
    await flush()
  }))

test('requirement Chat localizes advancement and the rejection of an out-of-order advance',()=>
  withConfigurationSession(async ({w,requests,actions})=>{
    const r=request('Workflow',project.name)
    w.requests=[r]
    const channel=selectNode(w,r,'product')
    const advance=async(index,summary)=>{
      await act(async()=>{
        channel.draft='Advance this node'
        assert.equal(await actions.send(channel),true)
      })
      await act(async()=>requests[index].resolve(JSON.stringify({
        calls:[{name:'advance_node',arguments:{summary}}]
      })))
    }
    const summary='An existing result 原文'
    await advance(0,summary)
    assert.ok(channel.messages.some(message=>message.from==='Codex'&&message.text===summary))
    assert.equal(channel.messages.at(-1).text,'Advanced to Technical Design.')
    await advance(1,'A new result')
    assert.equal(r.flow.current,'technical')
    assert.equal(r.flow.results.product,summary)
    assert.match(channel.messages.at(-1).text,/only the current.*step/i)
    await flush()
  }))

test('task Chat localizes the return-to-development receipt and preserves the reason',()=>
  withConfigurationSession(async ({w,requests,actions})=>{
    const r=request('Review',project.name)
    const task=newTask(r,'Review task',project.name,[],[file('draft.txt','original')])
    task.phase='审查'
    w.requests=[r]
    openTask(w,0,task)
    const reason='Preserve this 原文\n  exactly.  '
    await act(async()=>{
      task.talk.draft='Return this task for changes. '+reason
      assert.equal(await actions.send(task.talk),true)
    })
    await act(async()=>requests[0].resolve(JSON.stringify({
      calls:[{name:'update_task_stage',arguments:{action:'reject',evidence:reason}}]
    })))
    assert.equal(task.phase,'开发')
    assert.equal(task.reason,reason)
    assert.deepEqual(task.talk.messages.filter(message=>message.from==='系统').map(message=>message.text),[
      'Returned to development · '+reason
    ])
    await flush()
  }))

test('stopping a configuration change keeps the original settings and holds the queued message',async t=>{
  for(const [name,inFlight,control] of [
    ['waiting behind another save',false,false],
    ['save already sent',true,false],
    ['save already sent in a queue control turn',true,true]
  ])await t.test(name,()=>withConfigurationSession(async ({w,channel,requests,writes,release,started,actions,activeRun,blockSave})=>{
    const switchRequest=control?'Switch to Claude Sonnet while the queue waits':'Switch to Claude Sonnet'
    const followUp='Keep this message queued'
    await act(async()=>{
      if(control)channel.queue=[{id:crypto.randomUUID(),at:Date.now(),text:followUp,options:{agent:'Codex'}}]
      channel.draft=switchRequest
      assert.equal(await actions.send(channel),true)
    })
    if(!control)await act(async()=>{channel.draft=followUp;assert.equal(await actions.send(channel),true)})
    const run=activeRun()
    await flush()
    blockSave()
    if(!inFlight){persist(w,assert.fail);await started.promise}
    await act(async()=>requests[0].resolve(JSON.stringify({calls:[
      {name:'set_conversation_options',arguments:{agent:'Claude',model:'sonnet',effort:'high'}}
    ]})))
    if(inFlight)assert.equal(writes.at(-1).composer?.agent,'Claude','the proposed save reached desktop IPC')
    await act(async()=>run.stop())
    await act(async()=>release.resolve())
    await flush()

    const proposals=writes.filter(snapshot=>snapshot.composer?.agent==='Claude')
    assert.equal(proposals.length,inFlight?1:0)
    if(inFlight){
      const restored=writes[writes.indexOf(proposals[0])+1]
      assert.equal(restored.composer?.agent??restored.agent,'Codex')
      assert.ok(restored.active,'restore the stored configuration before releasing the stopped turn')
    }
    assert.equal(channel.composer?.agent??channel.agent,'Codex')
    assert.equal(writes.at(-1).composer?.agent??writes.at(-1).agent,'Codex')
    assert.equal(run.question.trace.outcome,'stopped')
    assert.equal(channel.interrupted?.turn.text,switchRequest)
    assert.deepEqual(channel.queue.map(turn=>turn.text),[followUp])
    assert.equal(requests.length,1)
    assert.ok(!channel.messages.some(message=>message.from==='系统'))
  }))
})

test('a malformed tool batch rejects the configuration change in its original chat and keeps the queue moving',()=>
  withConfigurationSession(async ({w,channel,requests,writes,actions,activeRun})=>{
    const send=text=>act(async()=>{channel.draft=text;assert.equal(await actions.send(channel),true)})
    await send('Switch to Claude Sonnet')
    await send('Continue with the original options')
    const other=w.chats[0]
    w.chat=0
    const run=activeRun()
    await act(async()=>requests[0].resolve(JSON.stringify({calls:[
      {name:'set_conversation_options',arguments:{agent:'Claude'}},
      {name:'queue_turn',arguments:null}
    ]})))
    assert.equal(requests.length,2,'the queued message starts after the rejected batch')
    const {agent,model,effort}=requests[0].args
    assert.deepEqual([requests[1].args.agent,requests[1].args.model,requests[1].args.effort],[agent,model,effort])
    assert.match(requests[1].args.prompt,/Continue with the original options/)
    assert.equal(channel.composer?.agent??channel.agent,'Codex')
    assert.ok(!writes.some(snapshot=>snapshot.composer?.agent==='Claude'))
    assert.equal(channel.hold,undefined)
    assert.match(channel.messages.find(message=>message.from==='系统')?.text??'',/invalid tool call format/i)
    assert.equal(run.question.trace.outcome,'failed')
    assert.equal(run.question.trace.steps.find(step=>step.titleKey==='chat.action.set_conversation_options')?.status,'failed')
    assert.deepEqual(other.messages,[])
    await act(async()=>requests[1].resolve('Continued'))
    await flush()
  }))
