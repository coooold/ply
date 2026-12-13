import assert from 'node:assert/strict'
import {existsSync,readFileSync} from 'node:fs'
import {registerHooks} from 'node:module'
import test from 'node:test'
import {transformSync} from 'esbuild'
import {act,createElement as h,useReducer} from 'react'
import {createRoot} from 'react-dom/client'
import {renderToStaticMarkup} from 'react-dom/server'
import {seed} from '../src/data/seed.ts'
import {selectNode} from '../src/domain/requestFlow.ts'
import {file,newTask,openTask,request,thread} from '../src/domain/workflow.ts'
import {createI18n,I18nProvider} from '../src/i18n/index.ts'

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
const [{Context},{Chat},{useSessionActions},{readAttachment},{editAttachments}]=await Promise.all([
  import('../src/ui/context.ts'),import('../src/ui/Chat.tsx'),
  import('../src/ui/sessionActions.ts'),
  import('../src/ui/ChatAttachments.tsx'),import('../src/ui/useChatAttachments.ts')
]).finally(()=>hook.deregister())

test('三类 Chat 的双语输入和发送入口，保留消息、项目名和草稿',async t=>{
  const w=seed()
  const project={name:'账簿 Ledger',root:'C:/ledger'}
  w.projects=[project]
  const r=request('对账单归档',project.name)
  r.projects=[project.name]
  r.projectRoots=[project.root]
  w.requests=[r]
  const task=newTask(r,'输出账簿',project.name,[],[file('ledger.txt','原数据')])
  const solo={...thread(),title:'独立对话',projects:[project]}
  w.chats=[solo]
  const surfaces=[
    ['需求',()=>selectNode(w,r,'product')],
    ['任务',()=>{openTask(w,0,task);return task.talk}],
    ['独立会话',()=>{w.chat=0;return solo}]
  ]
  for(const [locale,input,send] of [
    ['zh-CN','输入消息','发送消息'],
    ['en-US','Enter a message','Send message']
  ]) for(const [surface,open] of surfaces) await t.test(locale+' '+surface,()=>{
    w.settings.locale=locale
    const channel=open()
    const draft='  草稿 Draft\n第二行  '
    const question={from:'我',text:'用户原文 User text'}
    const reply={from:'Codex',text:'回复原文 Agent text'}
    channel.draft=draft
    channel.messages=[question,reply]
    channel.queue=[{id:'queued',at:1,options:{agent:'Codex'},text:'待发送原文 Queued text'}]
    const html=renderToStaticMarkup(h(I18nProvider,{locale},h(Context.Provider,{
      value:{w,r,t:task,projects:w.projects,running:[]}
    },h(Chat))))
    const box=html.match(/<textarea\b([^>]*)>([\s\S]*?)<\/textarea>/)
    assert.ok(box,'聊天输入框应存在')
    assert.ok(box[1].includes(`aria-label="${input}"`))
    assert.equal(box[2],draft)
    for(const original of [question.text,reply.text,project.name,channel.queue[0].text])
      assert.ok(html.includes(original),original)
    const buttons=[...html.matchAll(/<button\b([^>]*)>/g)]
      .filter(([,attrs])=>!/\shidden(?:\s|=|$)/.test(attrs))
      .map(([,attrs])=>attrs.match(/\baria-label="([^"]+)"/)?.[1]??'未命名按钮')
    const details=locale==='en-US'?'Conversation details':'会话详情'
    assert.deepEqual(buttons,[details,send],'空闲 Chat 仅显示会话详情和发送操作')
    const header=html.match(/<header>([\s\S]*?)<\/header>/)?.[1]??''
    const trigger=header.match(/<button\b[^>]*>/)?.[0]??''
    assert.ok(trigger.includes(`aria-label="${details}"`))
    assert.ok(trigger.includes('aria-expanded="false"'))
    assert.match(box[1],/aria-keyshortcuts="[^"]*(?:Control|Meta)\+O\b/i,
      '原生文件选择快捷键应在输入框上可发现')
  })
})

// This root mounts the real React effects without rendering any DOM elements.
// The only simulated external service is the desktop Agent IPC endpoint.
async function withChat(run){
  const w=seed()
  const source={...thread(),title:'发起会话',composer:{agent:'Codex',model:'gpt-6.3-astra',effort:'medium',fast:false}}
  const other={...thread(),title:'另一个会话',composer:{...source.composer},draft:'另一个会话的草稿'}
  w.chats=[source,other]
  w.chat=0
  const desktop=new EventTarget()
  const document=new EventTarget()
  const container=Object.assign(new EventTarget(),{nodeType:11,ownerDocument:document})
  const requests=[]
  desktop.HTMLIFrameElement=class {}
  desktop.__TAURI__={core:{invoke(command,args){
    assert.equal(command,'ask')
    const response=Promise.withResolvers()
    requests.push({args,reply:response.resolve})
    return response.promise
  }}}
  const stubs={window:desktop,document,IS_REACT_ACT_ENVIRONMENT:true}
  const previous=Object.fromEntries(Object.keys(stubs).map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]))
  for(const [key,value] of Object.entries(stubs))Object.defineProperty(globalThis,key,{value,configurable:true,writable:true})
  let root,actions
  let running=[]
  function Controller(){
    const [,redraw]=useReducer(n=>n+1,0)
    actions=useSessionActions({
      w,running,locked:false,
      setRunning(update){running=update(running);redraw()},
      edit(change){change();redraw();return true},
      loadProject:async()=>{},notify:assert.fail
    })
    return null
  }
  try{
    root=createRoot(container)
    await act(async()=>root.render(h(Controller)))
    async function send(channel,text){
      await act(async()=>{
        channel.draft=text
        assert.equal(await actions.send(channel),true)
      })
    }
    async function reply(index,answer){
      await act(async()=>requests[index].reply(answer))
    }
    await run({w,source,other,requests,send,reply})
  }finally{
    try{if(root)await act(async()=>root.unmount())}
    finally{
      for(const [key,descriptor] of Object.entries(previous)){
        if(descriptor)Object.defineProperty(globalThis,key,descriptor)
        else delete globalThis[key]
      }
    }
  }
}

function configuration({args:{agent,model,effort}}){
  return {agent,model,effort}
}
const codex={agent:'Codex',model:'gpt-6.3-astra',effort:'medium'}
const claude={agent:'Claude',model:'sonnet',effort:'high'}
const receipt=arguments_=>JSON.stringify({
  message:'',calls:[{name:'set_conversation_options',arguments:arguments_}]
})

test('切换请求由原 Agent 处理，切页后的回执和已排队的下一轮归属发起会话',()=>withChat(async ({
  w,source,other,requests,send,reply
})=>{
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
}))

test('会话配置工具部分参数无效时给出原因，后续轮次仍用原配置',()=>withChat(async ({
  source,requests,send,reply
})=>{
  await send(source,'请换到 Claude Sonnet，设置一个未知的推理强度。')
  await reply(0,receipt({...claude,effort:'invalid-effort'}))
  const failure=source.messages.find(message=>message.from==='系统')
  assert.match(failure?.text??'',/推理|effort|invalid-effort/i)
  await send(source,'继续回答问题。')
  assert.deepEqual(configuration(requests[1]),codex)
  await reply(1,'仍由原 Agent 回复')
  assert.ok(source.messages.some(({from,text})=>from==='Codex'&&text==='仍由原 Agent 回复'))
}))

test('消息包含 Agent 前缀和操作词时仍按原配置完整发送',()=>withChat(async ({
  w,requests,send,reply
})=>{
  const r=request('对账单归档','ledger')
  const task=newTask(r,'输出账簿','ledger',[],[file('ledger.txt','原数据')])
  w.requests=[r]
  openTask(w,0,task)
  const input='@Claude 请解释“切换模型、暂停、送审”这些用语。'
  await send(task.talk,input)
  const first=requests[0]
  await reply(0,'对用语的说明')
  assert.deepEqual(configuration(first),codex)
  assert.ok(first.args.prompt.includes(input),'自然语言和前缀应原样交给 Agent')
  assert.equal(r.paused,false)
  assert.equal(task.phase,'开发')
  assert.equal(task.rev,1)
  assert.deepEqual(task.talk.messages.slice(-2).map(({from,text})=>({from,text})),[
    {from:'我',text:input},{from:'Codex',text:'对用语的说明'}
  ])
}))

test('读取的文本文件随消息送入 Agent 并保留在原会话历史中',()=>withChat(async ({
  w,source,other,requests,send,reply
})=>{
  const contents='收据编号 Receipt 928\n数量 3'
  const name='账簿 Ledger.txt'
  const i18n=createI18n('en-US')
  const attachment=await readAttachment(new File([contents],name,{type:'text/plain'}),i18n.t)
  editAttachments({w,edit:change=>{change();return true},notify:assert.fail},source,[attachment],i18n.t)
  await send(source,'请核对附件。')
  const prompt=requests[0].args.prompt
  assert.ok(prompt.includes(name))
  assert.ok(prompt.includes(JSON.stringify(contents)))
  await reply(0,'附件已核对')
  const question=source.messages.find(({from})=>from==='我')
  assert.deepEqual(question.attachments.map(({name,text})=>({name,text})),[{name,text:contents}])
  assert.ok(!source.attachments?.length)
  assert.ok(!other.attachments?.length)
}))
