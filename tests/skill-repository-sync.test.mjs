import assert from 'node:assert/strict'
import {existsSync,readFileSync} from 'node:fs'
import {registerHooks} from 'node:module'
import test from 'node:test'
import {transformSync} from 'esbuild'
import {act,createElement as h,useState} from 'react'
import {seed} from '../src/data/seed.ts'

const source=new URL('../src/',import.meta.url).href

// Provide DOM primitives and input events, not React components or handlers.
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
    this.style={}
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
  get textContent(){
    return this.childNodes.length?this.childNodes.map(node=>node.textContent).join(''):this.nodeValue??''
  }
  get options(){return this.childNodes.filter(node=>node.localName==='option')}
  get value(){return this.fieldValue??this.options.find(node=>node.selected)?.value??this.getAttribute('value')??''}
  set value(value){this.fieldValue=String(value)}
  get checked(){return this.fieldChecked??false}
  set checked(value){this.fieldChecked=Boolean(value)}
  get type(){return this.getAttribute('type')??({input:'text',button:'submit'}[this.localName]??'')}
  set type(value){this.setAttribute('type',value)}
  focus(){this.ownerDocument.activeElement=this}
  showModal(){this.setAttribute('open','')}
  close(){this.removeAttribute('open')}
  querySelector(selector){
    return [...walk(this)].find(node=>selector.split(',').includes(node.localName))??null
  }
}

function* walk(node){
  if(node.hasAttribute('hidden')||node.getAttribute('aria-hidden')==='true')return
  yield node
  for(const child of node.childNodes)yield* walk(child)
}
const text=node=>node.textContent.trim()

const address='https://example.invalid/team/skills.git'
const syncedSkill={name:'Team Notes',description:'Remember project decisions.',content:'---\nname: Team Notes\n---\nDocument the decision.',files:['references/notes.md']}
const customSkill={name:'release-checklist',description:'Check the release.',content:'---\nname: release-checklist\n---\nCheck artifacts.',files:['bin/check.mjs','references/checklist.md']}
const builtin=[
  {name:'architect',description:'Assess a proposed architecture.',files:[],content:'---\nname: architect\n---\nPlan across boundaries.'},
  {name:'ply-review-report',description:'Create a review report.',files:['bin/review-scope.mjs','references/deep-review.md'],content:'---\nname: ply-review-report\n---\nReview the current change.'}
]

async function renderSettings(t,initialCustom=[]){
  let stored={revision:7,config:{
    servers:[{name:'team_mcp',enabled:true,command:'',args:[],url:'https://example.invalid/mcp'}],
    ...(initialCustom.length?{skillRepository:address}:{})
  }}
  let custom=initialCustom
  const requests=[],replies=[]
  const document=new EventTarget()
  document.oninput=null
  document.createElement=name=>new Element(name,document)
  document.createElementNS=(namespace,name)=>Object.assign(document.createElement(name),{namespaceURI:namespace})
  document.createTextNode=text=>Object.assign(new Element('#text',document,3),{nodeValue:text})
  document.documentElement=document.createElement('html')
  document.body=document.createElement('body')
  const container=document.createElement('div')
  document.body.appendChild(container)
  const window={document,HTMLIFrameElement:class {},__TAURI__:{core:{
    async invoke(command,args){
      requests.push({command,args})
      if(command==='storage_info')return ['/fixture','/fixture',null]
      if(command==='test_mcp_server')return args.server.name
      if(command==='load_extensions')return structuredClone(stored)
      if(command==='skill_catalog')return {custom,builtin}
      if(command==='sync_skill_repository'){
        // A Tauri peer acknowledges the saved address even when Git fails.
        // The test controls completion separately from persistence.
        assert.deepEqual(args,{expected:stored.revision,address})
        if(stored.config.skillRepository!==address)stored={
          revision:stored.revision+1,config:{...stored.config,skillRepository:address}
        }
        const reply=Promise.withResolvers()
        replies.push(reply)
        const outcome=await reply.promise
        if(outcome.status==='success')custom=[syncedSkill]
        return {snapshot:structuredClone(stored),outcome}
      }
      if(command==='save_extensions'){
        assert.equal(args.expected,stored.revision)
        stored={revision:stored.revision+1,config:structuredClone(args.config)}
        if(!stored.config.skillRepository){
          delete stored.config.skillRepository
          custom=[]
        }
        return stored.revision
      }
      assert.fail(`意外的桌面请求：${command}`)
    }
  }}}
  const restore=[]
  let dispose=async()=>{}
  t.after(async()=>{
    try{await dispose()}
    finally{for(const reset of restore)reset()}
  })
  for(const [key,value] of Object.entries({window,document,IS_REACT_ACT_ENVIRONMENT:true})){
    const previous=Object.getOwnPropertyDescriptor(globalThis,key)
    Object.defineProperty(globalThis,key,{value,configurable:true,writable:true})
    restore.push(()=>previous?Object.defineProperty(globalThis,key,previous):delete globalThis[key])
  }
  const hook=registerHooks({
    resolve(specifier,context,next){
      if(context.parentURL?.startsWith(source)&&specifier.startsWith('.')){
        for(const suffix of ['.ts','.tsx','/index.ts']){
          const target=new URL(specifier+suffix,context.parentURL)
          if(target.href.startsWith(source)&&existsSync(target))return next(target.href,context)
        }
      }
      return next(specifier,context)
    },
    load(url,context,next){
      if(url.startsWith(source)&&url.endsWith('.css'))return {format:'module',source:'',shortCircuit:true}
      if(url.startsWith(source)&&url.endsWith('.tsx'))return {
        format:'module',shortCircuit:true,
        source:transformSync(readFileSync(new URL(url),'utf8'),{loader:'tsx',jsx:'automatic'}).code
      }
      return next(url,context)
    }
  })
  const [{createRoot},{Dialogs},{Context},{I18nProvider}]=await Promise.all([
    import('react-dom/client'),import('../src/ui/Dialogs.tsx'),import('../src/ui/context.ts'),import('../src/i18n/index.ts')
  ]).finally(()=>hook.deregister())

  const w=seed(),root=createRoot(container)
  function Host(){
    const [open,setOpen]=useState(true)
    return open&&h(I18nProvider,{locale:'zh-CN'},h(Context.Provider,{value:{
      w,running:[],modal:value=>setOpen(value!==null)
    }},h(Dialogs,{kind:'skillPrefs',previewEditorTheme(){}})))
  }
  const open=key=>act(async()=>root.render(h(Host,{key})))
  const nodes=()=>[...walk(container)]
  const dialog=()=>nodes().find(node=>node.localName==='dialog'&&node.hasAttribute('open'))
  function button(label){
    const node=nodes().find(node=>node.localName==='button'&&
      (text(node)===label||node.getAttribute('aria-label')===label))
    assert.ok(node,`Skill 设置应显示「${label}」按钮`)
    return node
  }
  function addressInput(){
    const label=nodes().find(node=>node.localName==='label'&&text(node).includes('Skill 仓库地址'))
    const id=label?.getAttribute('for')
    const node=label?.querySelector('input')??nodes().find(node=>node.localName==='input'&&
      ((id&&node.getAttribute('id')===id)||node.getAttribute('aria-label')==='Skill 仓库地址'))
    assert.ok(node,'应显示仓库地址输入框')
    return node
  }
  const mcpToggle=()=>nodes().find(node=>node.getAttribute('aria-label')==='启用 team_mcp')
  function dispatch(target,type){
    const e=new Event(type,{bubbles:true,cancelable:true})
    Object.defineProperty(e,'target',{value:target})
    return container.dispatchEvent(e)
  }
  const event=(target,type)=>act(async()=>{dispatch(target,type)})
  const click=label=>act(async()=>{
    const target=button(label)
    if(target.hasAttribute('disabled'))return
    const submit=dispatch(target,'click')&&target.type==='submit'
    for(let parent=target.parentNode;submit&&parent;parent=parent.parentNode){
      if(parent.localName==='form'){dispatch(parent,'submit');break}
    }
  })
  async function inputAddress(value){
    const node=addressInput()
    // A native user edit changes the value before dispatching the input event.
    Object.getOwnPropertyDescriptor(Element.prototype,'value').set.call(node,value)
    await event(node,'input')
  }
  function feedback(pattern){
    const messages=nodes().map(text).filter(message=>message&&message.length<=100)
    assert.ok(messages.some(message=>pattern.test(message)),
      `应显示简短的同步状态 ${pattern}；当前页面：${text(dialog())}`)
  }
  const count=command=>requests.filter(request=>request.command===command).length

  dispose=()=>act(async()=>{
    replies.forEach(reply=>reply.resolve({status:'success'}))
    root.unmount()
  })
  return {open,nodes,dialog,button,requests,addressInput,mcpToggle,event,click,inputAddress,feedback,count,replies}
}

test('Skill 同步刷新技能列表、保留 MCP 草稿，失败后可用同一地址重试',async t=>{
  const {open,nodes,dialog,button,addressInput,mcpToggle,event,click,inputAddress,feedback,count,replies}=await renderSettings(t)
  const skillVisible=()=>nodes().some(node=>node.localName==='button'&&text(node)===syncedSkill.name)

  await open(1)
  assert.ok(dialog())
  assert.equal(addressInput().value,'')
  assert.equal(skillVisible(),false)
  assert.ok(button('保存设置').hasAttribute('disabled'))

  await inputAddress(address)
  assert.ok(!button('保存设置').hasAttribute('disabled'),'编辑地址应进入实际设置草稿')
  await click('MCP 管理')
  Object.getOwnPropertyDescriptor(Element.prototype,'checked').set.call(mcpToggle(),false)
  await event(mcpToggle(),'click')
  assert.equal(mcpToggle().checked,false,'先留下可取消的 MCP 草稿')
  await click('Skill 管理')

  await click('同步')
  assert.ok(dialog(),'拉取未结束时保留设置窗口')
  assert.equal(count('sync_skill_repository'),1)
  assert.equal(count('save_extensions'),0,'只同步地址，不提交其他扩展草稿')
  feedback(/正在同步/)

  await act(async()=>replies[0].resolve({status:'failed',message:'测试远端暂时不可达'}))
  assert.ok(dialog(),'拉取失败后仍可在设置中重试')
  assert.equal(addressInput().value,address)
  feedback(/同步失败/)
  assert.equal(skillVisible(),false)
  await click('MCP 管理')
  assert.equal(mcpToggle().checked,false,'拉取失败不重置 MCP 草稿')
  await click('Skill 管理')

  await click('同步')
  assert.equal(count('sync_skill_repository'),2,'不改地址也可以再发起一次同步')
  await act(async()=>replies[1].resolve({status:'success'}))
  assert.ok(dialog(),'同步成功不关闭设置')
  feedback(/同步成功/)
  assert.equal(skillVisible(),true,'无需重开设置就能看到新同步的 Skill')
  await click('MCP 管理')
  assert.equal(mcpToggle().checked,false,'同步成功不重置 MCP 草稿')
  assert.equal(count('save_extensions'),0)

  await click('取消')
  assert.equal(dialog(),undefined)
  await open(2)
  assert.equal(addressInput().value,address,'取消其他草稿不会撤销已保存的仓库地址')
  assert.equal(skillVisible(),true,'重新打开时显示已同步的 Skill')
  assert.ok(button('保存设置').hasAttribute('disabled'),'同步回执是已保存配置')
  await click('MCP 管理')
  assert.equal(mcpToggle().checked,true,'MCP 的未保存草稿被取消')
  await click('Skill 管理')

  await inputAddress('')
  await click('保存设置')
  assert.equal(dialog(),undefined,'仍能从保存设置关闭对话框并清空地址')
  await open(3)
  assert.equal(addressInput().value,'')
  assert.equal(skillVisible(),false)
})

test('自定义和内置 Skill 均可从列表选中并查看正文与配套文件',async t=>{
  const custom=[syncedSkill,customSkill]
  const {open,nodes,button,addressInput,click}=await renderSettings(t,custom)
  const section=label=>nodes().find(node=>node.localName==='section'&&node.getAttribute('aria-label')===label)
  const controls=panel=>[...walk(panel)].filter(node=>['input','textarea','select'].includes(node.localName))
  async function checkBrowser(panel,catalog){
    const list=[...walk(panel)].find(node=>node.localName==='ul'&&node.getAttribute('aria-label')==='Skill 列表')
    assert.ok(list,'应以技能列表直接访问所有条目')
    assert.deepEqual([...walk(list)].filter(node=>node.localName==='button').map(text),catalog.map(skill=>skill.name))
    const skill=catalog[1]
    await click(skill.name)
    const pre=nodes().find(node=>node.localName==='pre')
    assert.ok(pre,'应显示可浏览的 SKILL.md 正文')
    assert.equal(pre.textContent,skill.content)
    const files=nodes().find(node=>node.localName==='details')
    assert.ok(files,'应显示包内的配套文件')
    assert.deepEqual([...walk(files)].filter(node=>node.localName==='li').map(text),skill.files)
  }

  await open(1)
  assert.deepEqual(controls(section('自定义')),[addressInput()], '自定义仅编辑 Git 地址，不导入或手工编辑')
  assert.deepEqual([...walk(section('自定义'))].filter(node=>node.localName==='button').map(text),['同步',...custom.map(skill=>skill.name)])
  await checkBrowser(section('自定义'),custom)

  await click('内置')
  assert.deepEqual(controls(section('内置')),[],'内置技能不配置同步或选择流程节点')
  await checkBrowser(section('内置'),builtin)
  assert.ok(button('保存设置').hasAttribute('disabled'),'查看 Skill 不修改设置')
})

test('MCP 弹窗测试当前 JSON，不提交草稿；取消编辑保留已添加的服务',async t=>{
  const {open,nodes,dialog,button,requests,event,click,count}=await renderSettings(t)
  const editor=()=>nodes().find(node=>node.getAttribute('aria-label')==='MCP 配置 JSON')
  async function paste(json){
    Object.getOwnPropertyDescriptor(Element.prototype,'value').set.call(editor(),json)
    await event(editor(),'input')
  }
  await open(1)
  await click('MCP 管理')
  await click('新增 MCP 服务')
  await paste('{')
  await click('测试连接')
  assert.equal(editor().getAttribute('aria-invalid'),'true')
  assert.equal(count('test_mcp_server'),0)
  await paste('{"servers":{"docs":{"url":"https://example.org/mcp"}}}')
  await click('测试连接')
  assert.equal(requests.find(r=>r.command==='test_mcp_server').args.server.url,'https://example.org/mcp')
  assert.match(dialog().textContent,/docs · 连接成功/)
  assert.ok(button('保存设置').hasAttribute('disabled'))
  await click('添加')
  await click('编辑 docs')
  assert.equal(JSON.parse(editor().defaultValue).mcpServers.docs.url,'https://example.org/mcp')
  await paste('{"command":"other"}')
  await click('取消')
  assert.equal(editor(),undefined)
  assert.equal(count('save_extensions'),0)
  await click('保存设置')
  assert.equal(requests.find(r=>r.command==='save_extensions').args.config.servers[1].url,'https://example.org/mcp')
})
