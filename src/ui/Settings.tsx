import {useEffect,useState,type CSSProperties,type ReactNode} from 'react'
import {PanelsTopLeft,SlidersHorizontal,CodeXml,MessageSquare,BookOpen,Plug,Braces} from 'lucide-react'
import {Extensions} from './Extensions'
import {LanguageSettings} from './LanguageSettings'
import {extensionError,normalizeExtensions,type Extensions as Config,type ExtensionSnapshot} from '../domain/extensions'
import {loadExtensions,saveExtensions,invoke,storageInfo,flush} from '../platform/persistence'
import {useApp} from './context'
import {openTask,type EditorTheme,type Settings as Options} from '../domain/workflow.ts'
import {targets,visit,blocked} from '../domain/taskRuns.ts'
import {openTaskSession} from '../domain/sessionEditor.ts'
import {agents,models,defaultAgentOptions,type Agent} from '../domain/agents.ts'

export function appearance(p:Pick<Options,'font'|'tabs'|'wrap'|'numbers'|'text'>){
  return {
    '--code-size':p.font+'px','--tab-width':p.tabs,'--wrap':p.wrap?'pre-wrap':'pre',
    '--line-number':p.numbers?'inline-block':'none',
    '--chat-size':p.text+'px'
  } as CSSProperties
}

const pages=['常规','Agent 与调度','编辑器','对话','Skill 管理','MCP 管理','LSP 语言支持']
const icons=[PanelsTopLeft,SlidersHorizontal,CodeXml,MessageSquare,BookOpen,Plug,Braces]
const extensionPages=['skills','servers'] as const
const languagePage=pages.length-1
const extensionStart=languagePage-extensionPages.length
const sizes=(min:number)=>Array.from({length:19-min},(_,n)=>n+min)
export function Settings({initial,saving,setSaving,previewEditorTheme}: {
  initial:number,saving:boolean,setSaving:(value:boolean)=>void,previewEditorTheme:(theme:EditorTheme)=>void
}){
  const {w,running,edit,modal,notify}=useApp()
  const [storage,setStorage]=useState<Awaited<ReturnType<typeof storageInfo>>>()
  const [root,setRoot]=useState('')
  const [storageError,setStorageError]=useState('')
  useEffect(()=>{
    storageInfo().then(info=>{setStorage(info);setRoot(info[1])}).catch(e=>setStorageError(String(e)))
  },[])
  const storageDirty=!!storage&&root!==storage[1]
  async function chooseRoot(){
    setSaving(true)
    try{
      const picked=await invoke<string|null>('choose_storage_root')
      if(picked){setRoot(picked);fail('')}
    }catch(e){fail(String(e))}
    finally{setSaving(false)}
  }
  const [page,setPage]=useState(initial)
  const {workspace,compact,...settings}=w.settings
  const current={...settings,limit:w.limit}
  const [p,set]=useState(current)
  const [error,fail]=useState('')
  const [snapshot,setSnapshot]=useState<ExtensionSnapshot>()
  const [draft,setDraft]=useState<Config>()
  const [loadError,setLoadError]=useState('')
  const [attempt,retry]=useState(0)
  const extensionPage=page>=extensionStart&&page<languagePage
  const [requested,requestExtensions]=useState(extensionPage)
  const [requestedLanguages,requestLanguages]=useState(page===languagePage)
  useEffect(()=>{
    if(!requested)return
    let active=true
    loadExtensions().then(data=>{
      if(active){setSnapshot(data);setDraft(data.config)}
    }).catch(e=>{if(active)setLoadError(String(e))})
    return ()=>{active=false}
  },[requested,attempt])
  const extensionsDirty=!!draft&&JSON.stringify(draft)!==JSON.stringify(snapshot?.config)
  const dirty=(Object.keys(p) as (keyof typeof p)[]).some(key=>p[key]!==current[key])
  const plannerModels=models[p.planner]
  function field(key:keyof typeof p,title:string,hint='',choices?:readonly (number|string)[],unit='',labels?:string[]){
    const value=p[key]
    const change=(next:unknown)=>{
      set({...p,[key]:next,...(key==='planner'&&next!==p.planner?{plannerModel:defaultAgentOptions(next as Agent).model}:{})})
      if(key==='editorTheme'&&(next==='dark'||next==='light'))previewEditorTheme(next)
      fail('')
    }
    return <label className="prefField"><div>{title}{hint&&<small>{hint}</small>}</div>
      {typeof value==='boolean'?<input aria-label={title} type="checkbox" role="switch" checked={value} onChange={e=>change(e.target.checked)}/>:
        <select aria-label={title} value={String(value)} onChange={e=>change(typeof value==='number'?Number(e.target.value):e.target.value)}>
          {choices?.map((v,i)=><option key={v} value={v}>{labels?.[i]??v+unit}</option>)}
        </select>}
    </label>
  }
  async function save(){
    if(saving)return
    const {limit,...prefs}=p
    if(snapshot&&draft&&extensionsDirty){
      const config=normalizeExtensions(draft)
      const problem=extensionError(config)
      if(problem){setPage(extensionStart+extensionPages.indexOf(problem.kind));fail(problem.message);return}
      setSaving(true)
      try{
        const revision=await saveExtensions(snapshot.revision,config)
        setSnapshot({revision,config});setDraft(config)
      }catch(e){fail(String(e));return}
      finally{setSaving(false)}
    }
    if(storageDirty){
      setSaving(true)
      try{
        await flush()
        const selected=await invoke<string>('configure_storage',{root})
        notify(selected===storage![0]?'已取消目录迁移。':'已保存主工作目录。重启 Ply2 后迁移数据并生效。')
      }catch(e){setPage(0);fail(String(e));return}
      finally{setSaving(false)}
    }
    if(!dirty||edit(()=>{w.settings={...w.settings,...prefs};w.limit=limit}))modal(null)
  }
  const panels:ReactNode[]=[
    <>
      <h4><label htmlFor="storage-root">主工作目录</label></h4>
      {storage?<div className="storage-settings">
        <div className="row"><input className="input" id="storage-root" value={root} readOnly title={root}/>
          <button type="button" className="btn" onClick={chooseRoot}>选择目录</button></div>
        {storage[0]!==root&&<div className="row"><small title={storage[0]}>当前目录 · {storage[0]}</small>
          <button className="blue" type="button" onClick={()=>{setRoot(storage[0]);fail('')}}>使用当前目录</button></div>}
        <p className="note">保存后重启 Ply2，工作区、方案、会话与设置将迁移到这里。新工作树放在 worktrees 子目录，已有工作树保留原路径。</p>
        {storage[2]&&<p role="alert" className="amber">迁移失败，仍使用原目录。{storage[2]}</p>}
      </div>:<small>{storageError?'无法读取主工作目录 · '+storageError:'正在读取目录…'}</small>}
    </>,
    <>
      <h4>并行执行</h4>
      {field('limit','最大并发数','同时运行的方案生成与会话请求数',Array.from({length:16},(_,i)=>i+1),' 个任务')}
      <p className="note" aria-live="polite">
        正在运行 {running.filter(job=>!job.readingLink&&!job.testing).length} 个请求。调整上限不会中断已有请求。
      </p>
      <h4>新需求</h4>
      {field('planner','默认 Agent','补充需求、产品方案与技术方案',agents)}
      {field('plannerModel','默认模型','用于新需求的方案生成',
        ['',...plannerModels.map(model=>model.id)],'',['CLI 默认',...plannerModels.map(model=>model.label)])}
    </>,
    <>
      <h4>代码显示</h4>
      {field('editorTheme','编辑器主题','',['dark','light'],'',['深色','浅色'])}
      {field('font','字号','适用于代码、编辑区和差异视图',sizes(11),' px')}
      {field('tabs','制表符宽度','保留文件已有缩进',[2,4,8],' 个空格')}
      {field('wrap','自动换行','长行按编辑区宽度折行')}
      {field('numbers','显示行号','在文件编辑区显示')}
      <h4>预览</h4>
      <pre className="source sample" data-editor-theme={p.editorTheme} style={appearance(p)}>
        <div><i>1</i><span className="purple">function</span> formatTitle(task) {'{'}</div>
        <div><i>2</i><span className="green">{'\t// 显示任务和版本'}</span></div>
        <div><i>3</i>{'\treturn task.name + " · v" + task.rev'}</div>
        <div><i>4</i>{'}'}</div>
      </pre>
    </>,
    <>
      <h4>独立会话</h4>
      {field('chat','默认 Agent','只影响新会话',agents)}
      <h4>消息与输入</h4>
      {field('text','消息字号','适用于所有会话',sizes(13),' px')}
      {field('send','发送方式','应用于所有对话',['enter','mod'],'',['Enter 发送','⌘ / Ctrl + Enter 发送'])}
      <p className="note">{p.send==='enter'?'按 Enter 发送，按 Shift + Enter 换行。':'按 Enter 换行，按 ⌘ + Enter 或 Ctrl + Enter 发送。'}</p>
    </>
  ]
  return <form onSubmit={e=>{e.preventDefault();void save()}}>
    <div className="settingsBody" inert={saving}><div className="prefMenu">{pages.map((name,i)=>{
      const Icon=icons[i]
      return <button key={name} type="button" className={'line '+(page===i?'active':'')} aria-pressed={page===i} onClick={()=>{
        if(i===languagePage)requestLanguages(true)
        else if(i>=extensionStart)requestExtensions(true)
        setPage(i)
      }}><Icon/>{name}</button>
    })}</div>
    {page<extensionStart&&<div className="prefPage" key={page}><h2>{pages[page]}</h2>{panels[page]}</div>}
    {requested&&extensionPages.map((kind,i)=><div className="prefPage" key={kind} hidden={page!==extensionStart+i}>
      <h2>{pages[extensionStart+i]}</h2>
      {draft?<Extensions kind={kind} value={draft} onChange={next=>{setDraft(next);fail('')}}/>:
        loadError?<><p role="alert" className="amber">无法读取全局配置 · {loadError}</p>
          <button type="button" className="btn" onClick={()=>{setLoadError('');retry(n=>n+1)}}>重试</button></>:<p>正在读取全局配置…</p>}
    </div>)}
    {requestedLanguages&&<div className="prefPage" hidden={page!==languagePage}>
      <h2>{pages[languagePage]}</h2><LanguageSettings/>
    </div>}</div>
    <div className="row prefActions"><small role="status" className={error?'amber':''}>{saving?'正在保存…':error||
      (storageDirty?'主工作目录将在重启后生效':page===languagePage?'语言服务器安装后可用于所有项目':extensionsDirty||extensionPage?'所有项目共享，保存后从下一次 Codex 或 Claude 请求生效':'全局设置，适用于所有需求和会话')}</small>
      <button type="button" className="btn" onClick={()=>modal(null)} disabled={saving}>取消</button><button className="primary" disabled={saving||(!dirty&&!extensionsDirty&&!storageDirty)}>保存设置</button>
    </div>
  </form>
}

export function Queue(){
  const {jobs,w,running,modal,edit,showNode}=useApp()
  const queued=targets(w).filter(item=>item.channel.queue?.length)
  return <>
    <div className="queue">
      {running.map(({channel,agent,readingLink,testing},i)=>{
        const row=jobs.rows.find(x=>x.t.talk===channel)
        const owner=w.requests.find(r=>Object.values(r.flow?.sessions??{}).some(session=>session===channel))
        const node=owner?.flow?.definition.nodes.find(n=>owner.flow!.sessions[n.id]===channel)
        const request=w.requests.findIndex(x=>x.talk===channel)
        const chat=w.chats.findIndex(x=>x===channel)
        const title=node?.title??(row?'T'+row.t.id+' '+row.t.name:request>=0?w.requests[request].title:w.chats[chat]?.title)
        return <button type="button" key={i} className="line" onClick={()=>{
          if(owner&&node)showNode(owner,node.id)
          else edit(()=>{
            if(row)openTaskSession(w,row.index,row.t)
            else if(request>=0)openTask(w,request,w.requests[request].tasks[0])
            else if(chat>=0)w.chat=chat
          })
          modal(null)
        }}><span>{title}<small>{owner?.title??row?.r.title??(request>=0?'生成方案':'独立会话')}</small></span><small>{testing?'本地':agent}</small><b className="blue">{testing?'自动测试':readingLink?'读取链接':'运行中'}</b></button>
      })}
      {queued.map((item,i)=><button key={'q'+i} type="button" className="line" onClick={()=>{
        edit(()=>visit(w,item));modal(null)
      }}><span>{item.title}<small>{item.request?.title||'独立会话'}</small></span>
        <small>排队 {item.channel.queue!.length}</small><b className="amber">{blocked(item)||'等待空位'}</b></button>)}
      {!queued.length&&!running.length&&<p className="dim">当前没有运行中的 Agent。</p>}
    </div>
    <div className="row prefActions"><small>并发上限 {w.limit}</small><button type="button" className="btn" onClick={()=>modal('schedule')}>调整调度设置</button></div>
  </>
}
