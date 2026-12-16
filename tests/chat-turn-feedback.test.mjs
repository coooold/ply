import assert from 'node:assert/strict'
import {existsSync,readFileSync} from 'node:fs'
import {registerHooks} from 'node:module'
import test from 'node:test'
import {transformSync} from 'esbuild'
import {act,createElement as h,useReducer} from 'react'
import {createRoot} from 'react-dom/client'
import {renderToStaticMarkup} from 'react-dom/server'
import {seed} from '../src/data/seed.ts'
import {flowOf,selectNode} from '../src/domain/requestFlow.ts'
import {request,schedule,thread} from '../src/domain/workflow.ts'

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
    if(url.startsWith(sourceRoot)&&url.endsWith('.css'))
      return {format:'module',source:'',shortCircuit:true}
    if(url.startsWith(sourceRoot)&&/\.tsx?$/.test(url)){
      const loader=url.endsWith('.tsx')?'tsx':'ts'
      const source=transformSync(readFileSync(new URL(url),'utf8'),{loader,jsx:'automatic'}).code
      return {format:'module',source,shortCircuit:true}
    }
    return next(url,context)
  }
})
const [{Chat},{Context},{I18nProvider},{useSessionActions}]=await Promise.all([
  import('../src/ui/Chat.tsx'),import('../src/ui/context.ts'),import('../src/i18n/index.ts'),import('../src/ui/sessionActions.ts')
]).finally(()=>hook.deregister())

async function withConversations(check){
  const first={...thread(),title:'源会话'}
  const other={...thread(),title:'另一会话'}
  const w={...seed(),limit:1,chats:[first,other],chat:0}
  w.settings.locale='zh-CN'
  const document=new EventTarget()
  const asks=[],cancellations=[]
  const window=Object.assign(new EventTarget(),{HTMLIFrameElement:class {},__TAURI__:{core:{
    Channel:class {},
    async invoke(command,args){
      if(command==='cancel_ask'){cancellations.push(args.runId);return}
      assert.equal(command,'ask')
      const reply=Promise.withResolvers()
      const emit=event=>args.events.onmessage(event)
      asks.push({id:args.runId,agent:args.agent,prompt:args.prompt,images:args.images,emit,resolve:reply.resolve})
      emit({type:'ready'})
      return reply.promise
    }
  }}})
  const globals={window,document,IS_REACT_ACT_ENVIRONMENT:true}
  const previous=Object.fromEntries(Object.keys(globals).map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]))
  for(const [key,value] of Object.entries(globals))Object.defineProperty(globalThis,key,{value,configurable:true,writable:true})
  let root,app,running=[]
  function Controller(){
    const [,redraw]=useReducer(n=>n+1,0)
    const host={w,running,projects:[],jobs:schedule(w),notify:assert.fail,
      edit(change){change();redraw();return true},
      setRunning(update){running=update(running);redraw()}}
    app={...host,...useSessionActions(host)}
    return null
  }
  try{
    const container=Object.assign(new EventTarget(),{nodeType:11,ownerDocument:document})
    root=createRoot(container)
    await act(async()=>root.render(h(Controller)))
    await check({first,other,asks,cancellations,
      send:(channel,text,attachments)=>act(async()=>{
        if(text!==undefined)channel.draft=text
        if(attachments!==undefined)channel.attachments=attachments
        assert.equal(await app.send(channel),true)
      }),
      draft:(channel,text)=>act(async()=>app.edit(()=>{channel.draft=text})),
      visit:index=>act(async()=>app.edit(()=>{w.chat=index})),
      stop:()=>act(async()=>running.find(job=>job.channel===w.chats[w.chat]).run.stop()),
      markup:()=>renderToStaticMarkup(h(I18nProvider,{locale:w.settings.locale},
        h(Context.Provider,{value:app},h(Chat))))
    })
  }finally{
    try{
      if(root)await act(async()=>{
        root.unmount()
        for(const ask of asks)ask.resolve('测试清理')
      })
    }finally{
      for(const [key,descriptor] of Object.entries(previous)){
        if(descriptor)Object.defineProperty(globalThis,key,descriptor)
        else delete globalThis[key]
      }
    }
  }
}

const textOf=markup=>markup.replace(/<[^>]*>/g,' ')
const occurrences=(text,phrase)=>text.split(phrase).length-1
const sendButton=/<button\b(?=[^>]*aria-label="发送消息")(?![^>]*\bdisabled\b)[^>]*>/
const stopButton=/<button\b(?=[^>]*aria-label="停止生成")(?![^>]*\bdisabled\b)[^>]*>/
const waitingForReply=/等待[^<>]*回复|正在(?:生成|启动|处理)/

test('节点交接以用户消息显示，旧的内部工具回执不进入消息流',()=>{
  const w=seed(),r=request('围栏迁移','api')
  const flow=flowOf(r)
  flow.current='plan'
  w.requests=[r]
  const channel=selectNode(w,r,'plan')
  const turn={id:'plan-turn',text:'请拆解开发计划。',automatic:true}
  channel.queue=[turn]
  const markup=()=>renderToStaticMarkup(h(I18nProvider,{locale:'zh-CN'},
    h(Context.Provider,{value:{w,r,running:[]}},h(Chat))))
  const queued=textOf(markup())
  assert.equal(occurrences(queued,turn.text),1)
  assert.match(queued,/自动发送/)
  assert.match(queued,/排队|等待/)
  channel.queue=[]
  const path='.ply/requirements/request123/product.md · v2'
  const report='.ply/requirements/request123/review.html'
  const list='T3 固化回放基线\nT4 适配缓存'
  const failure='无法保存计划：工作区分支已变化'
  const output='已保存 2 项任务，可以分别验收。'
  const question={from:'我',text:turn.text,automatic:true,turnId:turn.id}
  channel.messages=[question]
  assert.equal(occurrences(textOf(markup()),turn.text),1)
  question.trace={outcome:'done',steps:['write_plan','create_tasks','advance_node'].map(action=>({
    id:action,titleKey:'chat.action.'+action,status:'done'
  }))}
  channel.messages=[
    question,{from:'系统',text:path},{from:'系统',text:list},{from:'系统',text:'已进入「代码评审」'},
    {from:'Codex',text:output},{from:'系统',text:report},{from:'系统',text:failure}
  ]
  const completed=markup()
  assert.match(completed,/<p class="bubble">请拆解开发计划。<\/p>/)
  assert.equal(occurrences(completed,turn.text),1)
  for(const hidden of [path,report,'T3 固化回放基线','T4 适配缓存','已进入「代码评审」'])assert.ok(!completed.includes(hidden),hidden)
  for(const visible of [output,failure])assert.ok(completed.includes(visible),visible)
})

test('并发占满时原会话立即回显一次，切回后保留草稿，开跑时原消息不重复',()=>withConversations(async ({first,other,asks,send,draft,visit,markup})=>{
  const queued='请生成本周的发货摘要'
  const savedDraft='下一条草稿仍在源会话'
  await send(other,'占用唯一的并发名额')
  await send(first,queued)
  assert.equal(asks.length,1,'占满时不能提前请求 Agent')
  const queuedView=textOf(markup())
  await draft(first,savedDraft)
  await visit(1)
  assert.doesNotMatch(textOf(markup()),/发货摘要|下一条草稿/)
  await act(async()=>asks[0].resolve('另一会话的回复'))
  await visit(0)
  assert.equal(asks.length,2)
  assert.match(asks[1].prompt,/请生成本周的发货摘要/)
  assert.equal(occurrences(textOf(markup()),queued),1,'启动后排队和运行气泡不能重复')
  assert.match(textOf(markup()),waitingForReply)
  assert.match(markup(),/<textarea\b[^>]*>下一条草稿仍在源会话<\/textarea>/)
  await act(async()=>asks[1].resolve('发货统计已汇总'))
  assert.equal(occurrences(textOf(markup()),'发货统计已汇总'),1)
  assert.doesNotMatch(textOf(markup()),/另一会话的回复/)
  assert.equal(occurrences(queuedView,queued),1,'已提交的内容应在排队期间回显一次')
  assert.match(queuedView,/排队|等待.*(?:并发|空位)/)
}))

test('有新草稿时仍可停止，已收到正文及新草稿在停止后保留',()=>withConversations(async ({first,asks,cancellations,send,draft,stop,markup})=>{
  await send(first,'请列出三个运输方案')
  await act(async()=>asks[0].emit({type:'text',text:'铁路适合大批量货物'}))
  await draft(first,'另一个问题：公路需要多久？')
  assert.ok(sendButton.test(markup()),'补充消息仍可提交')
  assert.ok(stopButton.test(markup()),'新草稿不能取代停止操作')
  await stop()
  assert.deepEqual(cancellations,[asks[0].id])
  assert.match(textOf(markup()),/正在停止/)
  await act(async()=>asks[0].resolve({result:{Err:'已停止生成'},events:[]}))
  const output=markup()
  assert.equal(occurrences(textOf(output),'铁路适合大批量货物'),1)
  assert.match(textOf(output),/已停止|生成已停止/)
  assert.match(output,/<textarea\b[^>]*>另一个问题：公路需要多久？<\/textarea>/)
  assert.doesNotMatch(output,stopButton)
}))

test('首段前以真实步骤替换等待提示，分段的内部协议不进入正文',()=>withConversations(async ({first,asks,send,markup})=>{
  await send(first,'请把会话 Agent 换成 Claude Sonnet')
  assert.match(textOf(markup()),/正在启动 Codex/,'请求已发但进程尚未报告启动')
  await act(async()=>asks[0].emit({type:'phase',phase:'started'}))
  assert.match(textOf(markup()),/Codex 已启动，等待回复/)
  await act(async()=>asks[0].emit({type:'phase',phase:'processing'}))
  assert.match(textOf(markup()),/Codex 正在处理请求/)
  const step={id:'read-shipments',title:'读取文件',detail:'internal-command-or-protocol',status:'running'}
  await act(async()=>asks[0].emit(step))
  assert.match(textOf(markup()),/正在读取文件/)
  assert.doesNotMatch(textOf(markup()),/等待回复|internal-command-or-protocol/)
  const protocol='```json\n'+JSON.stringify({tool_calls:[{
    id:'switch-agent',type:'function',
    function:{name:'set_conversation_options',arguments:JSON.stringify({agent:'Claude',model:'sonnet'})}
  }]})+'\n```'
  await act(async()=>{
    asks[0].emit({...step,status:'done'})
    asks[0].emit({type:'text',text:protocol.slice(0,'```json\n{"tool_'.length)})
  })
  const partialView=textOf(markup())
  assert.match(partialView,/上一步：读取文件 · 已完成/,'两次 Agent 事件之间仍可看到最近的实际动作')
  await act(async()=>asks[0].resolve(protocol))
  assert.match(textOf(markup()),/会话配置已保存[^<>]*Claude/,'工具执行后显示业务回执')
  assert.doesNotMatch(textOf(markup()),/tool_calls|set_conversation_options|上一步：读取文件/)
  await send(first,'请用 JSON 给出包裹数')
  const answer='```json\n{"packages": 3}\n```'
  await act(async()=>asks[1].emit({type:'text',text:answer}))
  assert.match(textOf(markup()),/packages/,'用户可阅读普通 JSON 代码块')
  await act(async()=>asks[1].resolve(answer))
  assert.equal(occurrences(textOf(markup()),'packages'),1,'最终回复接替流式正文')
  assert.doesNotMatch(partialView,/tool_/,'工具协议尚未完整到达时也不能显示')
}))

test('生成失败显示具体原因并保留已收到正文和另行编辑的草稿',()=>withConversations(async ({first,asks,send,draft,markup})=>{
  await send(first,'请计算月末库存')
  await act(async()=>asks[0].emit({type:'text',text:'已汇总三个仓库'}))
  await draft(first,'仍需核对冷库')
  await act(async()=>asks[0].resolve({result:{Err:'连接超时，请稍后再试'},events:[]}))
  const output=markup()
  assert.equal(occurrences(textOf(output),'已汇总三个仓库'),1)
  assert.match(textOf(output),/连接超时，请稍后再试/)
  assert.match(output,/<textarea\b[^>]*>仍需核对冷库<\/textarea>/)
}))

test('Codex CLI 缺失只在原会话报告，恢复输入和附件后可直接重发',()=>withConversations(async ({first,asks,send,visit,markup})=>{
  const input='请核对这张入库单'
  const image={id:crypto.randomUUID(),kind:'image',name:'入库单.png',mediaType:'image/png',size:128}
  const diagnostic='找不到本机 Codex CLI，请检查安装及 PATH。'
  await send(first,input,[image])
  assert.equal(asks[0].agent,'Codex')
  assert.deepEqual(asks[0].images,[image.id])
  await visit(1)
  await act(async()=>asks[0].resolve({result:{Err:diagnostic},events:[]}))
  assert.ok(!textOf(markup()).includes(diagnostic),'其他会话不能显示源会话的错误')
  await visit(0)
  const recovered=markup()
  assert.equal(occurrences(textOf(recovered),diagnostic),1)
  assert.match(recovered,/<textarea\b[^>]*>请核对这张入库单<\/textarea>/)
  assert.match(recovered,/<ul\b[^>]*aria-label="待发送的上下文">[\s\S]*?入库单\.png[\s\S]*?<\/ul>/)
  assert.ok(sendButton.test(recovered))

  await send(first)
  assert.equal(asks.length,2)
  assert.match(asks[1].prompt,/请核对这张入库单/)
  assert.deepEqual(asks[1].images,[image.id])
  await act(async()=>asks[1].resolve({result:{Ok:'入库单已核对'},events:[]}))
  assert.equal(occurrences(textOf(markup()),'入库单已核对'),1)
}))

test('同一条消息的工具续轮不沿用上一轮未结束的动作，但保留执行记录',()=>withConversations(async ({first,asks,send,markup})=>{
  await send(first,'列出可关联项目')
  const step={id:'scan',title:'读取文件',detail:'/private/raw-tool-detail',status:'running'}
  await act(async()=>asks[0].emit(step))
  assert.match(textOf(markup()),/正在读取文件/)
  await act(async()=>asks[0].emit({...step,id:'scan-2'}))
  assert.match(textOf(markup()),/正在读取文件/)
  assert.match(markup(),/<summary[^>]*>.*2 项操作<\/summary>/)
  await act(async()=>asks[0].resolve(JSON.stringify({message:'',calls:[{name:'list_projects',arguments:{}}]})))
  assert.equal(asks.length,2)
  assert.doesNotMatch(textOf(markup()),/正在读取文件/)
  await act(async()=>asks[1].resolve('项目列表已核对'))
  assert.equal(first.messages.find(m=>m.trace).trace.steps.find(s=>s.title===step.title).status,'unknown')
  const history=markup()
  assert.match(history,/<details[^>]*>.*读取文件.*未返回结果.*<\/details>/)
  assert.match(textOf(history),/项目列表已核对/)
  assert.doesNotMatch(history,/raw-tool-detail|正在读取文件/)
}))
