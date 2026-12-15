import assert from 'node:assert/strict'
import {existsSync,readFileSync} from 'node:fs'
import {registerHooks} from 'node:module'
import test from 'node:test'
import {transformSync} from 'esbuild'
import {act,createElement as h,useReducer,useState} from 'react'
import {seed} from '../src/data/seed.ts'
import {newTask,request,schedule,thread} from '../src/domain/workflow.ts'
import {selectNode} from '../src/domain/requestFlow.ts'
import {flush,load,persist,saveConversationOptions} from '../src/platform/persistence.ts'

const source=new URL('../src/',import.meta.url).href
const hook=registerHooks({
  resolve(specifier,context,next){
    if(context.parentURL?.startsWith(source)&&specifier.startsWith('.')){
      for(const suffix of ['.ts','.tsx']){
        const url=new URL(specifier+suffix,context.parentURL)
        if(existsSync(url))return next(url.href,context)
      }
    }
    return next(specifier,context)
  },
  load(url,context,next){
    if(url.startsWith(source)&&url.endsWith('.css'))return {format:'module',source:'',shortCircuit:true}
    if(url.startsWith(source)&&/\.tsx?$/.test(url)){
      const loader=url.endsWith('.tsx')?'tsx':'ts'
      const {code}=transformSync(readFileSync(new URL(url),'utf8'),{loader,jsx:'automatic'})
      return {format:'module',source:code,shortCircuit:true}
    }
    return next(url,context)
  }
})
const [{Chat},{Navigation},{SidebarMenus},{Context},{I18nProvider},{useSessionActions}]=await Promise.all([
  import('../src/ui/Chat.tsx'),import('../src/ui/Navigation.tsx'),import('../src/ui/SidebarMenu.tsx'),
  import('../src/ui/context.ts'),import('../src/i18n/index.ts'),import('../src/ui/sessionActions.ts')
]).finally(()=>hook.deregister())

// A minimal host for React DOM and its delegated events, as in agent-tools-settings.
class Element extends EventTarget{
  constructor(name,document,nodeType=1){
    super()
    this.localName=name
    this.tagName=this.nodeName=name.toUpperCase()
    this.nodeType=nodeType
    this.ownerDocument=document
    this.namespaceURI='http://www.w3.org/1999/xhtml'
    this.childNodes=[]
    this.attributes=new Map()
    this.style={setProperty(name,value){this[name]=value}}
  }
  setAttribute(name,value){this.attributes.set(name.toLowerCase(),String(value))}
  setAttributeNS(_ns,name,value){this.setAttribute(name,value)}
  hasAttribute(name){return this.attributes.has(name)}
  getAttribute(name){return this.attributes.get(name)??null}
  removeAttribute(name){this.attributes.delete(name)}
  appendChild(node){this.insertBefore(node,null)}
  insertBefore(node,before){
    node.parentNode?.removeChild(node)
    this.childNodes.splice(before?this.childNodes.indexOf(before):this.childNodes.length,0,node)
    node.parentNode=this
  }
  removeChild(node){this.childNodes.splice(this.childNodes.indexOf(node),1);node.parentNode=null}
  get firstChild(){return this.childNodes[0]??null}
  get parentElement(){return this.parentNode?.nodeType===1?this.parentNode:null}
  set textContent(value){
    for(const child of [...this.childNodes])this.removeChild(child)
    this.nodeValue=value
  }
  get textContent(){return this.childNodes.length?this.childNodes.map(node=>node.textContent).join(''):this.nodeValue??''}
  get disabled(){return this.hasAttribute('disabled')}
  get type(){return this.getAttribute('type')??''}
  set type(value){
    if(value==null)this.removeAttribute('type')
    else this.setAttribute('type',value)
  }
  get checked(){return this.selectedCheck??false}
  set checked(value){this.selectedCheck=Boolean(value)}
  get options(){return this.childNodes.filter(node=>node.localName==='option')}
  get selected(){return this.selectedOption??false}
  set selected(value){
    const select=this.parentElement
    if(value&&select?.localName==='select'&&!select.multiple){
      for(const option of select.options)option.selectedOption=false
    }
    this.selectedOption=Boolean(value)
  }
  get value(){return this.localName==='select'?(this.options.find(option=>option.selected)?.value??''):
    this.enteredValue??this.getAttribute('value')??''}
  set value(value){
    if(this.localName==='select'){
      for(const option of this.options)option.selected=option.value===value
    }else this.enteredValue=value
  }
  focus(){this.ownerDocument.activeElement=this}
  scrollIntoView(){}
  getBoundingClientRect(){return {top:0,bottom:30,left:0,right:200,width:200,height:30}}
  matches(selector){
    assert.equal(selector,':popover-open')
    return this.hasAttribute('popover')&&this.open===true
  }
  hidePopover(){this.open=false}
  showPopover(){this.open=true}
}

function* descendants(node){
  yield node
  for(const child of node.childNodes)yield* descendants(child)
}
function* ancestors(node){
  for(let parent=node.parentNode;parent;parent=parent.parentNode)yield parent
}
const isAvailable=node=>[node,...ancestors(node)].every(element=>
  !element.hasAttribute('hidden')&&(!element.hasAttribute('popover')||element.matches(':popover-open')))
function visibleText(node){
  if(node.hasAttribute('hidden')||node.getAttribute('aria-hidden')==='true'||node.hasAttribute('popover')&&!node.open)return ''
  return node.childNodes.length?node.childNodes.map(visibleText).join(''):node.textContent
}
const title=node=>node.getAttribute('aria-label')||node.textContent.trim()||node.getAttribute('title')||''
const north={name:'北区项目',root:'C:/fixtures/north'}
const south={name:'南区项目',root:'C:/fixtures/south'}
const draft='保留这段未发送的文字'
const projects=[north,south].map((project,index)=>({...project,branch:'branch-'+index,paths:[],head:'',truncated:false}))

async function withWorkspace(check){
  const w=seed()
  w.settings.locale='zh-CN'
  w.settings.send='enter'
  w.projects=[north,south]
  const r=request('项目范围验证',north.name,w.settings)
  Object.assign(r,{projects:[north.name,south.name],projectRoots:[north.root,south.root],primaryRoot:north.root})
  const task=newTask(r,'南区开发',south.name,[],[])
  Object.assign(task,{scopedProject:true,root:south.root})
  w.requests=[r]
  selectNode(w,r,'product')
  w.chats=[
    {...thread('Codex'),title:'会话甲',draft,messages:[{from:'我',text:'历史消息'}],
      attachments:[{kind:'file',id:'notes',name:'notes.txt',text:'附件验收内容'}]},
    {...thread('Claude'),model:'haiku',title:'会话乙',projects:[south]}
  ]
  w.chat=0
  const document=new EventTarget()
  document.createElement=name=>new Element(name,document)
  document.oninput=null
  document.createElementNS=(namespace,name)=>Object.assign(document.createElement(name),{namespaceURI:namespace})
  document.createTextNode=text=>Object.assign(new Element('#text',document,3),{nodeValue:text})
  const container=new Element('#fragment',document,11)
  const asks=[],cancellations=[]
  let saved={revision:0,data:JSON.stringify(w)}
  const desktop=Object.assign(new EventTarget(),{document,HTMLIFrameElement:class {},__TAURI__:{core:{
    Channel:class {},
    async invoke(command,args){
      switch(command){
        case 'load':return saved
        case 'save':
          assert.equal(args.expected,saved.revision)
          saved={revision:saved.revision+1,data:args.data}
          return saved.revision
        case 'ask':{
          const {promise,resolve}=Promise.withResolvers()
          const {events,...settings}=args
          asks.push({...settings,resolve})
          events.onmessage({type:'ready'})
          return promise
        }
        case 'cancel_ask':
          cancellations.push(args.runId)
          asks.findLast(ask=>ask.runId===args.runId)?.resolve('已停止')
          return
        default:assert.fail('意外的桌面命令 '+command)
      }
    }
  }}})
  const globals={document,window:desktop,IS_REACT_ACT_ENVIRONMENT:true,innerWidth:1280,innerHeight:800,
    Element,HTMLElement:Element,HTMLButtonElement:Element,ResizeObserver:class {observe(){} disconnect(){}}}
  const previous=Object.fromEntries(Object.keys(globals).map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]))
  for(const [key,value] of Object.entries(globals))Object.defineProperty(globalThis,key,{value,writable:true,configurable:true})
  const {createRoot}=await import('react-dom/client')
  const root=createRoot(container)
  function Host({workspace}){
    const [,redraw]=useReducer(n=>n+1,0)
    const [running,setRunning]=useState([])
    function edit(change){
      change()
      persist(workspace,assert.fail)
      redraw()
      return true
    }
    const integrations={w:workspace,edit,running,setRunning,locked:false,available:{Codex:true,Claude:true},
      loadProject:async()=>{},exclusive:async fn=>fn(),notify:assert.fail,showChanges(){},saveConversationOptions}
    const actions=useSessionActions(integrations)
    const active=workspace.requests[workspace.active]
    const controller={...integrations,...actions,projects,r:active,t:active.tasks.find(task=>task.id===active.selected),
      jobs:schedule(workspace)}
    return h(I18nProvider,{locale:'zh-CN'},h(Context.Provider,{value:controller},
      h(SidebarMenus,null,h(Navigation),h(Chat))))
  }
  const render=workspace=>act(async()=>{root.render(h(Host,{workspace}))})
  const matching=(within,match)=>[...descendants(within)].find(match)
  const button=(name,within=container)=>matching(within,node=>node.localName==='button'&&isAvailable(node)&&
    (name instanceof RegExp?name.test(title(node)):title(node)===name||node.getAttribute('title')===name))
  const event=(type,target,props={})=>act(async()=>{
    assert.ok(target,'操作目标应存在')
    assert.ok(isAvailable(target),'不可操作闭合弹窗内的控件')
    assert.ok(!target.disabled,'操作目标应可用')
    const event=new Event(type,{bubbles:true,cancelable:true})
    for(const [key,value] of Object.entries({target,...props}))Object.defineProperty(event,key,{value})
    container.dispatchEvent(event)
    const popoverId=type==='click'&&!event.defaultPrevented&&target.getAttribute('popovertarget')
    if(popoverId){
      const popup=matching(container,node=>node.getAttribute('id')===popoverId)
      if(target.getAttribute('popovertargetaction')==='hide')popup?.hidePopover()
      else if(popup?.matches(':popover-open')&&target.getAttribute('popovertargetaction')!=='show')popup.hidePopover()
      else popup?.showPopover()
    }
  })
  const click=(name,within)=>event('click',button(name,within))
  const chat=()=>matching(container,node=>node.getAttribute('id')==='workspace-chat')
  const status=()=>matching(container,node=>node.getAttribute('aria-label')==='工作区状态')
  const configuration=()=>button('会话配置',chat())
  const description=node=>matching(chat(),element=>element.getAttribute('id')===node.getAttribute('aria-describedby'))?.textContent
  const openConfiguration=()=>matching(chat(),node=>node.getAttribute('role')==='dialog'&&
    node.getAttribute('id')===configuration()?.getAttribute('popovertarget')&&isAvailable(node))
  const option=(value,within=chat())=>matching(within,node=>node.localName==='select'&&isAvailable(node)&&
    node.options.some(o=>o.value===value))
  const select=(value,within)=>{
    const target=option(value,within)
    assert.ok(target,'应提供选项 '+value)
    target.value=value
    return event('change',target)
  }
  const fast=()=>matching(chat(),node=>
    node.localName==='input'&&node.type==='checkbox'&&title(node)==='Fast'&&isAvailable(node))
  const checked=()=>fast().checked
  const toggleFast=()=>{
    const target=fast()
    Object.getOwnPropertyDescriptor(Element.prototype,'checked').set.call(target,!target.checked)
    return event('click',target)
  }
  const input=()=>matching(chat(),node=>node.getAttribute('aria-label')==='输入消息')
  function type(text){
    const target=input()
    Object.getOwnPropertyDescriptor(Element.prototype,'value').set.call(target,text)
    return event('input',target)
  }
  async function reload(){
    await flush()
    await render(await load())
  }
  try{
    await load()
    await render(w)
    const openProjects=()=>matching(container,node=>node.getAttribute('role')==='dialog'&&
      node.getAttribute('class')?.split(' ').includes('project-links')&&isAvailable(node))
    const linkedList=within=>within&&matching(within,node=>node.getAttribute('aria-label')==='已关联项目'&&isAvailable(node))
    await check({asks,cancellations,chat,status,input,click,option,select,fast,toggleFast,checked,event,reload,type,
      configuration,description,openConfiguration,linkedProjects:()=>linkedList(openProjects()),openProjects,
      composerProjects:()=>linkedList(chat())?.childNodes.map(node=>node.textContent)??[],
      addProject:()=>button('添加关联项目',chat())})
  }finally{
    try{
      await act(async()=>{
        for(const ask of asks)ask.resolve('测试结束')
      })
      await flush()
      await act(async()=>root.unmount())
    }finally{
      for(const [key,descriptor] of Object.entries(previous)){
        if(descriptor)Object.defineProperty(globalThis,key,descriptor)
        else delete globalThis[key]
      }
    }
  }
}

test('独立会话改选后保留草稿和附件，发送及重载使用各会话的配置',()=>withWorkspace(async ui=>{
  const settings=({agent,model,effort,fast})=>({agent,model,effort,fast})
  const opus={agent:'Claude',model:'opus',effort:'high',fast:true}
  const graphic=svg=>[...descendants(svg)].map(node=>[node.getAttribute('d'),node.getAttribute('fill')])
  const fastGraphic=state=>{
    const trigger=ui.configuration()
    const control=ui.fast()
    assert.doesNotMatch(visibleText(trigger),/Fast/)
    assert.doesNotMatch(visibleText(control.parentElement),/Fast/)
    for(const node of [trigger,control]){
      assert.equal(ui.description(node),state)
      assert.ok((node.getAttribute('title')??node.parentElement.getAttribute('title')).includes(state))
    }
    const icon=control.parentElement.childNodes.find(node=>node.localName==='svg')
    assert.ok(icon,'Fast 复选框应显示图标')
    assert.equal(icon.getAttribute('aria-hidden'),'true')
    const shape=graphic(icon)
    assert.ok(trigger.childNodes.some(node=>node.localName==='svg'&&
      JSON.stringify(graphic(node))===JSON.stringify(shape)),'摘要应显示相同的 Fast 图标')
    return shape
  }
  assert.match(ui.configuration()?.textContent??'',/Codex.*GPT-6\.3 Astra/)
  assert.equal(ui.option('Claude'),undefined)
  assert.equal(ui.fast(),undefined)
  await ui.click('会话配置',ui.chat())
  assert.deepEqual(ui.option('Claude')?.options.map(option=>option.value).sort(),['Claude','Codex'],
    '输入区应提供 Codex 和 Claude 的选择')
  assert.equal(ui.option('gpt-6.3-astra').value,'gpt-6.3-astra')
  assert.equal(ui.option('medium').value,'medium')
  assert.equal(ui.checked(),false)
  await ui.select('Claude')
  assert.equal(ui.option('gpt-6.3-astra'),undefined)
  assert.ok(ui.option('ultracode'),'Claude 应显示其特有推理强度')
  await ui.select('opus')
  await ui.select('high')
  await ui.toggleFast()
  assert.equal(ui.checked(),true)
  const on=fastGraphic('Fast 开')
  await ui.toggleFast()
  assert.equal(ui.checked(),false)
  const off=fastGraphic('Fast 关')
  await ui.toggleFast()

  assert.match(ui.configuration().textContent,/Claude Opus.*高/)
  await ui.click('会话配置',ui.chat())
  assert.equal(ui.option('Claude'),undefined)
  assert.equal(ui.fast(),undefined)
  assert.equal(ui.input().value,draft)
  assert.match(ui.chat().textContent,/历史消息/)
  assert.match(ui.chat().textContent,/notes\.txt/)
  await ui.event('keydown',ui.input(),{key:'Enter',keyCode:13})
  const {prompt}=ui.asks[0]
  assert.deepEqual(settings(ui.asks[0]),opus)
  assert.match(prompt,/附件验收内容/)
  await ui.click('会话配置',ui.chat())
  await ui.select('sonnet')
  assert.equal(ui.checked(),false)
  assert.equal(ui.fast().disabled,true)
  const unavailable=fastGraphic('Fast 不可用')
  assert.equal(new Set([on,off,unavailable].map(shape=>JSON.stringify(shape))).size,3,'三个状态的图形应不同')
  await act(async()=>ui.asks[0].resolve(JSON.stringify({
    message:'',calls:[{name:'list_projects',arguments:{}}]
  })))
  const continuation=ui.asks[1]
  assert.match(continuation?.prompt??'',/北区项目/,'同一轮应带着项目工具结果继续')
  assert.deepEqual(settings(continuation),opus)
  await ui.click('停止生成',ui.chat())
  assert.deepEqual(ui.cancellations,[continuation.runId])
  await ui.click('会话乙')
  assert.equal(ui.openConfiguration(),undefined,'切换会话应关闭旧配置弹窗')
  await ui.click('会话配置',ui.chat())
  assert.equal(ui.option('haiku').value,'haiku')
  await ui.click('会话甲')
  await ui.reload()
  assert.equal(ui.openConfiguration(),undefined)
  await ui.click('会话配置',ui.chat())
  assert.equal(ui.option('sonnet').value,'sonnet')
  assert.equal(ui.option('high').value,'high')
  assert.equal(ui.checked(),false)
  await ui.click('会话配置',ui.chat())
  await ui.type('改选后的新消息')
  await ui.click('发送消息',ui.chat())
  const next=ui.asks[2]
  assert.deepEqual(settings(next),{agent:'Claude',model:'sonnet',effort:'high',fast:false})
  assert.match(next.prompt,/改选后的新消息/)
}))

test('输入区仅显示当前会话项目，状态栏继续显示当前主项目',()=>withWorkspace(async ui=>{
  assert.deepEqual(ui.composerProjects(),[])
  assert.ok(ui.addProject(),'未绑定的独立会话也可添加关联')
  await ui.click('添加关联项目',ui.chat())
  assert.ok(ui.openProjects())
  await ui.click('产品方案设计')
  assert.equal(ui.openProjects(),undefined,'切换到需求节点应关闭独立会话弹层')
  assert.equal(ui.addProject(),undefined)
  assert.deepEqual(ui.composerProjects(),[north.name,south.name])
  assert.match(visibleText(ui.status()),/北区项目/)
  await ui.click(/南区开发/)
  assert.equal(ui.addProject(),undefined)
  assert.deepEqual(ui.composerProjects(),[south.name])
  assert.match(visibleText(ui.status()),/南区项目/,'指定第二个项目的任务应显示自己的项目')
  assert.doesNotMatch(visibleText(ui.status()),/北区项目/)
  await ui.click('会话乙')
  assert.deepEqual(ui.composerProjects(),[south.name])
  assert.ok(ui.addProject(),'已绑定的独立会话仍可添加关联')
}))

test('需求节点和任务各自保留输入区的模型选择',()=>withWorkspace(async ui=>{
  await ui.click(/南区开发/)
  await ui.click('会话配置',ui.chat())
  assert.ok(ui.option('Claude')&&ui.option('gpt-6.3-astra')&&ui.option('medium')&&ui.fast())
  await ui.select('gpt-6.2-sol')
  await ui.click('产品方案设计')
  assert.equal(ui.openConfiguration(),undefined)
  await ui.click('会话配置',ui.chat())
  assert.ok(ui.option('Claude')&&ui.fast())
  assert.equal(ui.option('gpt-6.3-astra').value,'gpt-6.3-astra')
  await ui.select('')
  assert.match(ui.configuration().textContent,/Codex · CLI 默认/)
  await ui.select('gpt-6.1-terra')
  await ui.click(/南区开发/)
  assert.equal(ui.openConfiguration(),undefined)
  await ui.click('会话配置',ui.chat())
  assert.equal(ui.option('gpt-6.2-sol').value,'gpt-6.2-sol')
}))

test('未绑定会话从状态栏管理项目，绑定后切换及重载仍显示当前项目',()=>withWorkspace(async ui=>{
  const statusTrigger=()=>[...descendants(ui.status())].find(node=>node.localName==='button'&&
    (node.hasAttribute('popovertarget')||node.getAttribute('aria-haspopup')==='dialog'||/关联|项目/.test(title(node))))
  const trigger=statusTrigger()
  assert.ok(trigger,'未绑定会话应提供状态栏项目管理入口')
  await ui.event('click',trigger)
  const management=ui.openProjects()
  assert.ok(management,'点击状态栏应打开项目管理')
  assert.ok(ui.option(north.root,management),'状态栏入口应提供已登记项目')
  await ui.select(north.root,management)
  assert.match(visibleText(ui.status()),/北区项目/)
  await ui.select(south.root,ui.openProjects())
  await ui.click('关闭',ui.openProjects())
  assert.deepEqual(ui.composerProjects(),[north.name,south.name])
  assert.match(visibleText(ui.status()),/北区项目/)
  assert.doesNotMatch(visibleText(ui.status()),/南区项目/)
  await ui.click('管理关联项目 会话甲')
  assert.match(ui.linkedProjects()?.textContent??'',/北区项目/,'会话行应看到状态栏写入的绑定')
  assert.match(ui.linkedProjects()?.textContent??'',/南区项目/,'追加项目应保留两项绑定')
  await ui.click('关闭',ui.openProjects())
  await ui.event('click',statusTrigger())
  assert.ok(ui.openProjects(),'切换会话前状态栏项目弹层应打开')
  await ui.click('会话乙')
  assert.equal(ui.openProjects(),undefined,'切换会话应关闭旧的状态栏项目弹层')
  assert.match(visibleText(ui.status()),/南区项目/)
  await ui.click('会话甲')
  await ui.reload()
  assert.match(visibleText(ui.status()),/北区项目/)
  await ui.click('发送消息',ui.chat())
  assert.deepEqual(ui.asks[0]?.directories,{cwd:north.root,related:[south.root]})
}))
