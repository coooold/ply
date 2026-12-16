import assert from 'node:assert/strict'
import {existsSync,readFileSync} from 'node:fs'
import {registerHooks} from 'node:module'
import test from 'node:test'
import {transformSync} from 'esbuild'
import {act,createElement as h,useState} from 'react'
import {createRoot} from 'react-dom/client'
import {seed} from '../src/data/seed.ts'
import {thread} from '../src/domain/workflow.ts'
import {flush,persist} from '../src/platform/persistence.ts'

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
    if(url.startsWith(sourceRoot)&&url.endsWith('.tsx')){
      const {code}=transformSync(readFileSync(new URL(url),'utf8'),{loader:'tsx',jsx:'automatic'})
      return {format:'module',source:code,shortCircuit:true}
    }
    return next(url,context)
  }
})
const [{Settings},{Context},{I18nProvider}]=await Promise.all([
  import('../src/ui/Settings.tsx'),import('../src/ui/context.ts'),import('../src/i18n/index.ts')
]).finally(()=>hook.deregister())

// Supply React DOM with a tree and event targets. React still renders the real
// settings and handles the dispatched input and navigation events.
class Element extends EventTarget {
  constructor(name,document,type=1){
    super()
    this.localName=name
    this.tagName=this.nodeName=name.toUpperCase()
    this.nodeType=type
    this.ownerDocument=document
    this.namespaceURI='http://www.w3.org/1999/xhtml'
    this.childNodes=[]
    this.attributes=new Map()
    this.style={setProperty:(name,value)=>{this.style[name]=value}}
  }
  setAttribute(name,value){this.attributes.set(name,String(value))}
  setAttributeNS(_namespace,name,value){this.setAttribute(name,value)}
  removeAttribute(name){this.attributes.delete(name)}
  hasAttribute(name){return this.attributes.has(name)}
  getAttribute(name){return this.attributes.get(name)??null}
  appendChild(node){this.insertBefore(node,null)}
  insertBefore(node,before){
    node.parentNode?.removeChild(node)
    this.childNodes.splice(before?this.childNodes.indexOf(before):this.childNodes.length,0,node)
    node.parentNode=this
  }
  removeChild(node){this.childNodes.splice(this.childNodes.indexOf(node),1);node.parentNode=null}
  get firstChild(){return this.childNodes[0]??null}
  set textContent(text){
    for(const child of [...this.childNodes])this.removeChild(child)
    this.nodeValue=text
  }
  get textContent(){return this.childNodes.length?this.childNodes.map(node=>node.textContent).join(''):this.nodeValue??''}
  get disabled(){return this.hasAttribute('disabled')}
  get options(){return this.childNodes.filter(node=>node.localName==='option')}
  get value(){return this.changedValue??this.options.find(option=>option.selected)?.value??this.getAttribute('value')??''}
  set value(value){this.changedValue=value}
}

const toolNames=[
  'set_conversation_options','start_code_review','queue_turn','resume_turn','skip_turn','retry_turn','resolve_reply',
  'set_request_paused','set_request_delivery','queue_development','list_projects','link_projects',
  'open_request_form','open_task_changes','execute_task','edit_task','update_task_stage',
  'request_clarification','request_review_repairs','get_workflow','read_task','advance_node','write_plan','create_tasks','arrange_tasks','name_requirement'
]

test('空工作区的 Agent 工具清单完整且只读，切页保留设置草稿',async t=>{
  const document=new EventTarget()
  document.createElement=name=>new Element(name,document)
  document.createElementNS=(namespace,name)=>Object.assign(document.createElement(name),{namespaceURI:namespace})
  document.createTextNode=text=>Object.assign(new Element('#text',document,3),{nodeValue:text})
  const container=new Element('#fragment',document,11)
  const requests=[],saved=[]
  const desktop={HTMLIFrameElement:class {},__TAURI__:{core:{async invoke(command,args){
    requests.push(command)
    if(command==='storage_info')return ['C:/test','C:/test',null]
    if(command==='load_extensions')return {revision:0,config:{servers:[{
      name:'external_mcp_fixture',enabled:true,command:'',args:[],url:'https://example.invalid/mcp'
    }]}}
    if(command==='save')return saved.push(JSON.parse(args.data))
    assert.fail(`意外的桌面请求 ${command}`)
  }}}}
  const globals={window:desktop,document,IS_REACT_ACT_ENVIRONMENT:true}
  for(const [key,value] of Object.entries(globals)){
    const previous=Object.getOwnPropertyDescriptor(globalThis,key)
    Object.defineProperty(globalThis,key,{value,configurable:true,writable:true})
    t.after(()=>previous?Object.defineProperty(globalThis,key,previous):delete globalThis[key])
  }
  const root=createRoot(container),w=seed()
  function Host(){
    const [open,setOpen]=useState(true),[saving,setSaving]=useState(false)
    const controller={w,running:[],edit(change){change();persist(w,assert.fail);return true},modal(){setOpen(false)}}
    return open&&h(I18nProvider,{locale:'zh-CN'},h(Context.Provider,{value:controller},
      h(Settings,{initial:'settings',saving,setSaving,previewEditorTheme(){}})))
  }
  const open=id=>act(async()=>root.render(h(Host,{key:id})))
  function* visible(node){
    if(node.hasAttribute('hidden')||node.getAttribute('aria-hidden')==='true')return
    yield node
    for(const child of node.childNodes)yield* visible(child)
  }
  const nodes=()=>[...visible(container)]
  function button(label){
    const target=nodes().find(node=>node.localName==='button'&&node.textContent.trim()===label)
    assert.ok(target,`设置中应显示「${label}」按钮`)
    return target
  }
  const event=(type,target)=>act(async()=>{
    const event=new Event(type,{bubbles:true,cancelable:true})
    Object.defineProperty(event,'target',{value:target})
    container.dispatchEvent(event)
  })
  const click=label=>event('click',button(label))
  const toolPage=()=>click('Agent 工具')
  const limit=()=>{
    const select=nodes().find(node=>node.localName==='select'&&node.getAttribute('aria-label')==='最大并发数')
    assert.ok(select,'应能调整最大并发数')
    return select
  }
  const changeLimit=value=>{
    const select=limit()
    select.value=value
    return event('change',select)
  }
  function checkCatalog(){
    const panels=nodes().filter(node=>node.localName==='h2'&&node.textContent.trim()==='Agent 工具')
    assert.equal(panels.length,1,'应打开 Agent 工具设置页')
    const panel=panels[0].parentNode
    const names=panel.textContent.match(/\b[a-z][a-z0-9]*(?:_[a-z0-9]+)+\b/g)??[]
    assert.deepEqual(names.sort(),[...toolNames].sort(),'实际调用名应完整、唯一，且仅来自 Ply')
    assert.doesNotMatch(panel.textContent,/\b(?:Bash|Read|Write|Grep|Glob)\b/,'不应单独列出 CLI 自带工具')
    assert.deepEqual([...visible(panel)].filter(node=>['button','input','select','textarea','a'].includes(node.localName)||
      node.hasAttribute('contenteditable')||['button','switch','checkbox','link','textbox','combobox'].includes(node.getAttribute('role'))),[],
    '工具清单应没有操作或编辑控件')
  }
  try{
    await open(1)
    await click('MCP 管理')
    assert.ok(container.textContent.includes('external_mcp_fixture'),'夹具中的 MCP 服务应可在 MCP 管理页读到')
    const beforeBrowse=[...requests]
    await toolPage()
    checkCatalog()
    assert.equal(button('保存设置').disabled,true,'仅浏览清单不应产生待保存改动')
    await click('常规')
    assert.equal(button('保存设置').disabled,true,'离开清单不应产生待保存改动')
    assert.deepEqual(requests,beforeBrowse,'浏览清单不应发起 Agent 或其他桌面请求')
    assert.deepEqual(saved,[])

    for(const [index,action,value] of [[1,'取消','3'],[2,'保存设置','4']]){
      if(index===2){
        const project={name:'Fixture',root:'C:/test/project'}
        w.projects=[project]
        w.chats=[{...thread('Claude'),title:'Claude 会话',projects:[project]}]
        w.chat=0
        await open(index)
      }
      await click('Agent 与调度')
      assert.equal(limit().value,'6','打开设置时应显示已保存的值')
      await changeLimit(value)
      assert.equal(button('保存设置').disabled,false,'实际修改应允许保存')
      await toolPage()
      if(index===2)checkCatalog()
      await click('Agent 与调度')
      assert.equal(limit().value,value,'往返清单应保留尚未保存的草稿')
      if(action==='保存设置')await event('submit',nodes().find(node=>node.localName==='form'))
      else await click(action)
      await flush()
      assert.equal(w.limit,action==='取消'?6:4)
      assert.deepEqual(saved.map(snapshot=>snapshot.limit),action==='取消'?[]:[4])
      assert.equal(nodes().some(node=>node.localName==='form'),false,'完成操作后应退出设置')
    }
  }finally{
    await act(async()=>root.unmount())
  }
})
