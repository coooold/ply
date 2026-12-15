import {useEffect,useState,type CSSProperties,type ReactNode} from 'react'
import {PanelsTopLeft,SlidersHorizontal,CodeXml,MessageSquare,List,BookOpen,Plug,Braces,NotebookText} from 'lucide-react'
import {Extensions,type RepositorySyncStatus} from './Extensions'
import {LanguageSettings} from './LanguageSettings'
import {extensionError,normalizeExtensions,type Extensions as Config,type ExtensionSnapshot} from '../domain/extensions'
import {loadExtensions,saveExtensions,syncSkillRepository,invoke,storageInfo,flush,saveWorkspaceSettings} from '../platform/persistence'
import {useApp} from './context'
import {type Settings as Options} from '../domain/workflow.ts'
import {EDITOR_THEMES,resolveEditorTheme,type EditorTheme} from '../domain/editorThemes.ts'
import {targets,visit,blocked} from '../domain/taskRuns.ts'
import {nodeConversation,targetTitle} from './statusLabel'
import {agents,models,defaultAgentOptions,type Agent} from '../domain/agents.ts'
import {flowToolNames} from '../domain/requestFlow.ts'
import {availableProjects} from '../domain/requirements.ts'
import {languagePacks,resolveLocale,useI18n} from '../i18n/index.ts'
import {conversationToolNames} from './conversationTools'

export function appearance(p:Pick<Options,'font'|'tabs'|'wrap'|'numbers'|'text'>){
  return {
    '--code-size':p.font+'px','--tab-width':p.tabs,'--wrap':p.wrap?'pre-wrap':'pre',
    '--line-number':p.numbers?'inline-block':'none',
    '--chat-size':p.text+'px'
  } as CSSProperties
}

const pages={
  settings:['settings.general',PanelsTopLeft],
  projectMemory:['settings.projectMemory',NotebookText],
  schedule:['settings.scheduling',SlidersHorizontal],
  codePrefs:['settings.editor',CodeXml],
  chatPrefs:['settings.chat',MessageSquare],
  agentTools:['settings.agentTools',List],
  skillPrefs:['settings.skills',BookOpen],
  mcpPrefs:['settings.mcp',Plug],
  lspPrefs:['settings.lsp',Braces]
} as const
type SettingsPage=keyof typeof pages
const pageIds=Object.keys(pages) as SettingsPage[]
const extensionPages={skills:'skillPrefs',servers:'mcpPrefs'} as const
const extensionKinds=Object.keys(extensionPages) as (keyof typeof extensionPages)[]
const agentToolGroups=[
  ['settings.conversationTools',conversationToolNames],
  ['settings.flowTools',flowToolNames]
] as const
const sizes=(min:number)=>Array.from({length:19-min},(_,n)=>n+min)
export function Settings({initial,saving,setSaving,previewEditorTheme}: {
  initial:SettingsPage,saving:boolean,setSaving:(value:boolean)=>void,previewEditorTheme:(theme:EditorTheme)=>void
}){
  const {w,running,edit,modal,notify}=useApp()
  const {t}=useI18n()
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
  const projects=availableProjects(w)
  const [selectedProject,selectProject]=useState('')
  const memoryRoot=projects.find(project=>project.root===selectedProject)?.root??projects[0]?.root
  const [memoryEdits,setMemoryEdits]=useState<Record<string,string>>({})
  const memoryChanges=Object.entries(memoryEdits).filter(([root,text])=>
    text.trim()!==(w.knowledge?.[root]??''))
  const [error,fail]=useState('')
  const [snapshot,setSnapshot]=useState<ExtensionSnapshot>()
  const [draft,setDraft]=useState<Config>()
  const [catalogRefresh,refreshCatalog]=useState(0)
  const [repositorySync,setRepositorySync]=useState<{address:string,result:RepositorySyncStatus}>()
  const syncing=repositorySync?.result.status==='syncing'
  const repositoryAddress=draft?.skillRepository??''
  const repositoryStatus=syncing||repositorySync?.address===repositoryAddress?repositorySync?.result:undefined
  const [loadError,setLoadError]=useState('')
  const [attempt,retry]=useState(0)
  const extensionPage=page==='skillPrefs'||page==='mcpPrefs'
  const [requested,requestExtensions]=useState(extensionPage)
  const [requestedLanguages,requestLanguages]=useState(page==='lspPrefs')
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
      fail('')
    }
    return <label className="prefField"><div>{title}{hint&&<small>{hint}</small>}</div>
      {typeof value==='boolean'?<input aria-label={title} type="checkbox" role="switch" checked={value} onChange={e=>change(e.target.checked)}/>:
        <select aria-label={title} value={String(value)} onChange={e=>change(typeof value==='number'?Number(e.target.value):e.target.value)}>
          {choices?.map((v,i)=><option key={v} value={v}>{labels?.[i]??v+unit}</option>)}
        </select>}
    </label>
  }
  function changeRepositoryAddress(address:string){
    setDraft(current=>current&&({...current,skillRepository:address}))
    setRepositorySync(current=>current?.result.status==='syncing'?current:undefined)
    fail('')
  }
  async function syncRepository(){
    if(saving||syncing||!snapshot||!repositoryAddress.trim())return
    const address=repositoryAddress
    setRepositorySync({address,result:{status:'syncing'}})
    fail('')
    try{
      const {snapshot:saved,outcome}=await syncSkillRepository(snapshot.revision,address)
      // Even when fetching fails, the address write has already committed.
      setSnapshot(saved)
      const savedAddress=saved.config.skillRepository??''
      if(outcome.status!=='superseded'){
        setDraft(current=>current&&(current.skillRepository??'')===address
          ?{...current,skillRepository:savedAddress}:current)
      }
      setRepositorySync({address:outcome.status==='superseded'?address:savedAddress,result:outcome})
    }catch(e){
      setRepositorySync({address,result:{status:'saveFailed',message:String(e)}})
    }finally{refreshCatalog(n=>n+1)}
  }
  async function save(){
    if(saving||syncing)return
    const {limit,...prefs}=p
    setSaving(true)
    try{
      if(snapshot&&draft&&extensionsDirty){
        const config=normalizeExtensions(draft)
        const problem=extensionError(config)
        if(problem){setPage(extensionPages[problem.kind]);fail(problem.message);return}
        try{
          const revision=await saveExtensions(snapshot.revision,config)
          setSnapshot({revision,config});setDraft(config)
        }catch(e){fail(String(e));return}
      }
      if(storageDirty){
        try{
          await flush()
          const selected=await invoke<string>('configure_storage',{root})
          notify(t(selected===storage[0]?'settings.storageCancelled':'settings.storageSaved'))
        }catch(e){setPage('settings');fail(String(e));return}
      }
      if(memoryChanges.length||prefs.locale!==current.locale||prefs.editorTheme!==current.editorTheme){
        const knowledge=memoryChanges.length?{...w.knowledge}:undefined
        if(knowledge)for(const [root,text] of memoryChanges){
          if(text.trim())knowledge[root]=text.trim()
          else delete knowledge[root]
        }
        try{await saveWorkspaceSettings(w,prefs,limit,knowledge)}
        catch(e){fail(t('settings.workspaceSaveFailed',{error:String(e)}));return}
      }else if(dirty&&!edit(()=>{w.settings={...w.settings,...prefs};w.limit=limit}))return
      modal(null)
    }finally{setSaving(false)}
  }
  const panels:Partial<Record<SettingsPage,ReactNode>>={
    settings:<>
      <label className="prefField">
        <span>{t('settings.displayLanguage')}</span>
        <select aria-label={t('settings.displayLanguage')} value={p.locale} onChange={e=>{
          set({...p,locale:resolveLocale(e.target.value)})
          fail('')
        }}>
          {languagePacks.map(({locale,name})=><option key={locale} value={locale} lang={locale}>{name}</option>)}
        </select>
      </label>
      <h4><label htmlFor="storage-root">{t('settings.storageRoot')}</label></h4>
      {storage?<div className="storage-settings">
        <div className="row"><input className="input" id="storage-root" value={root} readOnly title={root}/>
          <button type="button" className="btn" onClick={chooseRoot}>{t('settings.chooseDirectory')}</button></div>
        {storage[0]!==root&&<div className="row"><small title={storage[0]}>{t('settings.currentDirectory',{path:storage[0]})}</small>
          <button className="blue" type="button" onClick={()=>{setRoot(storage[0]);fail('')}}>{t('settings.useCurrentDirectory')}</button></div>}
        <p className="note">{t('settings.storageHint')}</p>
        {storage[2]&&<p role="alert" className="amber">{t('settings.storageMigrationFailed',{error:storage[2]})}</p>}
      </div>:<small>{storageError?t('settings.storageReadFailed',{error:storageError}):t('settings.storageReading')}</small>}
    </>,
    projectMemory:<>
      <p className="note">{t('settings.projectMemoryHint')}</p>
      {memoryRoot?<><label className="prefField projectMemoryProject">
        <span>{t('settings.projectMemoryProject')}<small title={memoryRoot}>{memoryRoot}</small></span>
        <select value={memoryRoot} aria-label={t('settings.projectMemoryProject')} onChange={e=>selectProject(e.target.value)}>
          {projects.map(({name,root})=><option key={root} value={root}>{name}</option>)}
        </select>
      </label>
      <h4><label htmlFor="project-memory-text">{t('settings.projectMemoryContent')}</label></h4>
      <textarea id="project-memory-text" className="input projectMemoryText" rows={8}
        value={memoryEdits[memoryRoot]??w.knowledge?.[memoryRoot]??''} onChange={e=>{
          setMemoryEdits({...memoryEdits,[memoryRoot]:e.target.value})
          fail('')
        }}/></>:<p>{t('settings.projectMemoryEmpty')}</p>}
    </>,
    schedule:<>
      <h4>{t('settings.parallelRuns')}</h4>
      {field('limit',t('settings.runLimit'),t('settings.runLimitHint'),Array.from({length:16},(_,i)=>i+1))}
      <p className="note" aria-live="polite">
        {t('settings.activeRuns',{count:running.filter(job=>!job.testing).length})}
      </p>
      <h4>{t('sidebar.newRequirement')}</h4>
      {field('planner',t('settings.defaultAgent'),t('settings.plannerHint'),agents)}
      {field('plannerModel',t('settings.defaultModel'),'',
        ['',...plannerModels.map(model=>model.id)],'',[t('chat.cliDefault'),...plannerModels.map(model=>model.label)])}
    </>,
    codePrefs:<>
      <h4>代码显示</h4>
      <label className="prefField">
        <span>编辑器主题</span>
        <select aria-label="编辑器主题" value={p.editorTheme} onChange={e=>{
          const editorTheme=resolveEditorTheme(e.target.value)
          set({...p,editorTheme})
          previewEditorTheme(editorTheme)
          fail('')
        }}>
          {EDITOR_THEMES.map(({id,label})=><option key={id} value={id}>{label}</option>)}
        </select>
      </label>
      {field('font','字号','适用于代码、编辑区和差异视图',sizes(11),' px')}
      {field('tabs','制表符宽度','保留文件已有缩进',[2,4,8],' 个空格')}
      {field('wrap','自动换行','长行按编辑区宽度折行')}
      {field('numbers','显示行号','在文件编辑区显示')}
      <h4>预览</h4>
      <pre className="source sample" data-editor-theme={p.editorTheme} style={appearance(p)}>
        <div><i>1</i><span className="sample-keyword">function</span> <span className="sample-function">formatTitle</span>(task: <span className="sample-type">Task</span>) {'{'}</div>
        <div><i>2</i>{'\t'}<span className="sample-comment">// 显示任务和版本</span></div>
        <div><i>3</i>{'\t'}<span className="sample-keyword">return</span> task.name + <span className="sample-string">" · v"</span> + (task.rev ?? <span className="sample-number">1</span>)</div>
        <div><i>4</i>{'}'}</div>
      </pre>
    </>,
    chatPrefs:<>
      <h4>独立会话</h4>
      {field('chat','默认 Agent','只影响新会话',agents)}
      <h4>消息与输入</h4>
      {field('text','消息字号','适用于所有会话',sizes(13),' px')}
      {field('send','发送方式','应用于所有对话',['enter','mod'],'',['Enter 发送','⌘ / Ctrl + Enter 发送'])}
      <p className="note">{p.send==='enter'?'按 Enter 发送，按 Shift + Enter 换行。':'按 Enter 换行，按 ⌘ + Enter 或 Ctrl + Enter 发送。'}</p>
    </>,
    agentTools:<>
      <p className="note">{t('settings.agentToolsHint')}</p>
      {agentToolGroups.map(([label,names])=><section className="agentToolGroup" key={label}>
        <h3 id={label}>{t(label)}</h3>{'\n'}
        <ul className="agentToolList" aria-labelledby={label}>
          {names.map(name=><li key={name}><code>{name}</code>{'\n'}</li>)}
        </ul>
      </section>)}
    </>
  }
  const status=storageDirty?'settings.storagePending':page==='lspPrefs'?'settings.lspScope':
    page==='projectMemory'?'settings.projectMemoryScope':
    extensionsDirty||extensionPage?'settings.extensionsScope':'settings.globalScope'
  return <form onSubmit={e=>{e.preventDefault();void save()}}>
    <div className="settingsBody" inert={saving}><div className="prefMenu">{pageIds.map(id=>{
      const [label,Icon]=pages[id]
      return <button key={id} type="button" className={'line '+(page===id?'active':'')} aria-pressed={page===id} onClick={()=>{
        if(id==='lspPrefs')requestLanguages(true)
        else if(id==='skillPrefs'||id==='mcpPrefs')requestExtensions(true)
        setPage(id)
      }}><Icon aria-hidden="true"/>{t(label)}</button>
    })}</div>
    {panels[page]&&<div className="prefPage" key={page} tabIndex={page==='agentTools'?0:undefined}
      role={page==='agentTools'?'region':undefined} aria-labelledby={page==='agentTools'?'agent-tools-title':undefined}>
      <h2 id={page==='agentTools'?'agent-tools-title':undefined}>{t(pages[page][0])}</h2>{panels[page]}
    </div>}
    {requested&&extensionKinds.map(kind=><div className="prefPage" key={kind} hidden={page!==extensionPages[kind]}>
      <h2>{t(pages[extensionPages[kind]][0])}</h2>
      {draft?kind==='skills'?<Extensions kind="skills" address={repositoryAddress} active={page==='skillPrefs'} refresh={catalogRefresh}
        repository={{onChange:changeRepositoryAddress,onSync:syncRepository,status:repositoryStatus}}/>:
        <Extensions kind="servers" value={draft} onChange={next=>{
          setDraft(current=>current&&({...current,servers:next.servers}))
          fail('')
        }}/>:
        loadError?<><p role="alert" className="amber">{t('settings.extensionsReadFailed',{error:loadError})}</p>
          <button type="button" className="btn" onClick={()=>{setLoadError('');retry(n=>n+1)}}>{t('settings.retry')}</button></>:<p>{t('settings.extensionsReading')}</p>}
    </div>)}
    {requestedLanguages&&<div className="prefPage" hidden={page!=='lspPrefs'}>
      <h2>{t(pages.lspPrefs[0])}</h2><LanguageSettings/>
    </div>}</div>
    <div className="row prefActions"><small role="status" className={error?'amber':''}>{saving?t('settings.saving'):error||t(status)}</small>
      <button type="button" className="btn" onClick={()=>modal(null)} disabled={saving}>{t('common.cancel')}</button>
      <button className="primary" disabled={saving||syncing||(!dirty&&!extensionsDirty&&!storageDirty&&!memoryChanges.length)}>{t('settings.save')}</button>
    </div>
  </form>
}

export function Queue(){
  const {w,running,modal,edit}=useApp()
  const {t}=useI18n()
  const sessions=targets(w)
  const queued=sessions.filter(item=>item.channel.queue?.length)
  function open(item:typeof sessions[number]){
    if(edit(()=>visit(w,item)))modal(null)
  }
  return <>
    <div className="queue">
      {running.map(({channel,agent,testing},i)=>{
        const item=sessions.find(item=>item.channel===channel)
        return <button type="button" key={i} className="line" disabled={!item} onClick={()=>item&&open(item)}>
          <span>{item?targetTitle(item,t):t('sidebar.queueConversation')}<small>{item?.request?.title??t('sidebar.queueConversation')}</small></span>
          <small>{testing?t('sidebar.queueLocal'):agent}</small>
          <b className="blue">{t(testing?'sidebar.queueTesting':'sidebar.state.running')}</b></button>
      })}
      {queued.map((item,i)=>{
        const node=item.request&&item.node?nodeConversation(item.request,item.node,running,t):undefined
        const reason=(node?.state==='paused'?node.label:node?.reason||blocked(item,t))||
          t(item.channel.active?'chat.afterCurrentTurn':'chat.waitingSlot')
        return <button key={'q'+i} type="button" className="line" onClick={()=>open(item)}>
          <span>{node?.title??targetTitle(item,t)}<small>{item.request?.title||t('sidebar.queueConversation')}</small></span>
          <small>{t('sidebar.queueCount',{count:item.channel.queue!.length})}</small>
          <b className="amber" title={reason}>{reason}</b></button>
      })}
      {!queued.length&&!running.length&&<p className="dim">{t('sidebar.queueEmpty')}</p>}
    </div>
    <div className="row prefActions"><small>{t('sidebar.queueLimit',{limit:w.limit})}</small><button type="button" className="btn" onClick={()=>modal('schedule')}>{t('sidebar.queueSettings')}</button></div>
  </>
}
