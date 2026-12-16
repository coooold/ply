import {useEffect,useRef,useState} from 'react'
import {FileCode2,Plug,Plus,Trash2} from 'lucide-react'
import {MAX_SERVERS,formatMcpJson,parseMcpJson,type Extensions as Options,type Server,type SkillEntry,type SkillRepositorySyncOutcome} from '../domain/extensions'
import {loadSkillCatalog,testMcpServer} from '../platform/persistence'
import {useI18n} from '../i18n/index.ts'
import '../extensions.css'

export type RepositorySyncStatus=SkillRepositorySyncOutcome|{status:'syncing'}|{status:'saveFailed',message:string}
type RepositoryControls={onChange:(address:string)=>void,onSync:()=>void,status?:RepositorySyncStatus}
type ServerSettings={kind:'servers',value:Options,onChange:(value:Options)=>void}
type SkillSettings={kind:'skills',address:string,repository:RepositoryControls,active:boolean,refresh:number}
const repositoryStatusLabel={
  syncing:'settings.skillRepositorySyncing',
  success:'settings.skillRepositorySynced',
  failed:'settings.skillRepositorySyncFailed',
  saveFailed:'settings.skillRepositorySaveFailed',
  superseded:'settings.skillRepositorySyncSuperseded'
} as const
function SkillBrowser({catalog,builtin}:{catalog:SkillEntry[],builtin:boolean}){
  const {t}=useI18n()
  const [selected,select]=useState('')
  const skill=catalog.find(entry=>entry.name===selected)??catalog[0]
  if(!skill)return <p className="extensionEmpty"><FileCode2/>{t(builtin?'settings.builtinSkillsEmpty':'settings.customSkillsEmpty')}</p>
  return <div className="skillBrowser">
    <ul className="extensionList" aria-label={t('settings.skillList')}>
      {catalog.map(entry=><li key={entry.name} className={entry===skill?'selected':''}>
        <button type="button" className="extensionRow" aria-current={entry===skill||undefined} onClick={()=>select(entry.name)}>
          <FileCode2 aria-hidden="true"/><span>{entry.name}</span>
        </button>
      </li>)}
    </ul>
    <div className="skillDetail" key={skill.name}>
      {!!skill.files.length&&<details className="skillFiles">
        <summary>{t('settings.skillFiles',{count:skill.files.length})}</summary>
        <ul tabIndex={0}>{skill.files.map(path=><li key={path}><code>{path}</code></li>)}</ul>
      </details>}
      <pre className="extensionInput extensionCode skillBody" aria-label={t('settings.skillBody',{name:skill.name})} tabIndex={0}>{skill.content}</pre>
    </div>
  </div>
}

function SkillExtensions({address,repository,active,refresh}:SkillSettings){
  const {t}=useI18n()
  const [builtin,setBuiltin]=useState(false)
  const [catalog,setCatalog]=useState<Awaited<ReturnType<typeof loadSkillCatalog>>>()
  const [error,setError]=useState('')
  useEffect(()=>{
    if(!active)return
    let current=true
    setError('')
    loadSkillCatalog().then(data=>{if(current)setCatalog(data)}).catch(e=>{if(current)setError(String(e))})
    return ()=>{current=false}
  },[active,refresh])
  return <>
    <div className="row skillSource" role="group" aria-label={t('settings.skillSource')}>
      <button type="button" className={!builtin?'active':''} aria-pressed={!builtin} onClick={()=>setBuiltin(false)}>{t('settings.customSkills')}</button>
      <button type="button" className={builtin?'active':''} aria-pressed={builtin} onClick={()=>setBuiltin(true)}>{t('settings.builtinSkills')}</button>
    </div>
    <section className="extensions" aria-label={t(builtin?'settings.builtinSkills':'settings.customSkills')}>
      {!builtin&&<SkillRepository address={address} {...repository}/>}
      {error?<p className="amber" role="alert">{t('settings.skillCatalogReadFailed',{error})}</p>:
        !catalog?<p role="status">{t('settings.skillCatalogReading')}</p>:
        <SkillBrowser key={builtin?'builtin':'custom'} catalog={builtin?catalog.builtin:catalog.custom} builtin={builtin}/>}
    </section>
  </>
}

export function Extensions(props:ServerSettings|SkillSettings){
  return props.kind==='servers'?<ServerExtensions value={props.value} onChange={props.onChange}/>:<SkillExtensions {...props}/>
}

function SkillRepository({address,onChange,onSync,status}:RepositoryControls&{address:string}){
  const {t}=useI18n()
  const detail=status&&'message' in status?status.message:undefined
  return <div className="extensionField">
    <label htmlFor="skill-repository-address">{t('settings.skillRepositoryAddress')}</label>
    <div className="skillRepositoryRow">
      <input id="skill-repository-address" className="extensionInput extensionCode" type="text" inputMode="url"
        aria-describedby="skill-repository-status" placeholder="git@github.com:org/skills.git"
        value={address} onChange={e=>onChange(e.target.value)} spellCheck={false}/>
      <button type="button" className="btn" disabled={!address.trim()||status?.status==='syncing'} onClick={onSync}>
        {t('settings.skillRepositorySync')}
      </button>
    </div>
    <small id="skill-repository-status" role="status" title={detail} className={detail?'amber':status?.status==='success'?'green':''}>
      {status&&t(repositoryStatusLabel[status.status])}
    </small>
  </div>
}

function ServerExtensions({value,onChange}:Pick<ServerSettings,'value'|'onChange'>){
  const items=value.servers
  const [selected,select]=useState<number|null>(null)
  const count=items.filter(entry=>entry.enabled).length
  function replace(index:number,servers:Server[]){
    onChange({...value,servers:[...items.slice(0,index),...servers,...items.slice(index+1)]})
    select(null)
  }
  return <section className="extensions" aria-label="MCP 服务管理">
    <p className="extensionsDescription">Agent 可按需调用已启用的服务。保存设置后，下次请求生效。</p>
    <div className="extensionTools">
      <small>{items.length} / {MAX_SERVERS} 个 · {count} 个已启用</small>
      <button type="button" className="btn extensionAdd" disabled={items.length>=MAX_SERVERS} onClick={()=>select(items.length)}><Plus/>新增 MCP 服务</button>
    </div>
    {items.length>0?<ul className="extensionList mcpList" aria-label="MCP 服务列表">
      {items.map((entry,index)=>
        <li key={entry.name}>
          <button type="button" className="extensionRow" aria-label={`编辑 ${entry.name}`} onClick={()=>select(index)}>
            <Plug/><span title={entry.name}>{entry.name}</span>
            <small>{entry.url?'HTTP':'STDIO'}</small>
          </button>
          <label className="extensionStatus">
            <span className={entry.enabled?'green':''}>{entry.enabled?'已启用':'已停用'}</span>
            <input type="checkbox" role="switch" aria-label={`启用 ${entry.name}`} checked={entry.enabled} onChange={e=>replace(index,[{...entry,enabled:e.target.checked}])}/>
          </label>
          <button type="button" className="extensionRemove" aria-label={`删除 ${entry.name}`} title="删除" onClick={()=>replace(index,[])}><Trash2/></button>
        </li>)}
    </ul>:<p className="extensionEmpty"><Plug/>暂无 MCP 服务。粘贴 JSON 即可添加 STDIO 或 HTTP 服务。</p>}
    {selected!==null&&<McpDialog items={items} editing={items[selected]} apply={servers=>replace(selected,servers)} cancel={()=>select(null)}/>}
  </section>
}

const example=JSON.stringify({mcpServers:{docs:{url:'https://example.com/mcp'}}},null,2)
type ProbeResult={name:string,ok:boolean,message:string}

function McpDialog({items,editing,apply,cancel}:{
  items:Server[],editing?:Server,apply:(servers:Server[])=>void,cancel:()=>void
}){
  const dialog=useRef<HTMLDialogElement>(null)
  const [json,setJson]=useState(()=>editing?formatMcpJson(editing):'')
  const [error,setError]=useState('')
  const [results,setResults]=useState<ProbeResult[]>([])
  const [testing,setTesting]=useState(false)
  const generation=useRef(0)
  useEffect(()=>{
    const el=dialog.current!
    el.showModal()
    el.querySelector('textarea')?.focus()
    return ()=>el.close()
  },[])

  function parse(){
    try{return parseMcpJson(json,items,editing)}
    catch(e){setError(e instanceof Error?e.message:String(e))}
  }
  async function test(){
    const servers=parse()
    if(!servers)return
    const id=++generation.current
    setTesting(true)
    setResults([])
    const reports=await Promise.all(servers.map(async server=>{
      const name=server.name
      try{return {name,ok:true,message:await testMcpServer(server)}}
      catch(e){return {name,ok:false,message:String(e)}}
    }))
    if(generation.current===id){
      setTesting(false)
      setResults(reports)
    }
  }
  return <dialog className="mcpDialog" ref={dialog} aria-labelledby="mcp-title"
    onCancel={e=>{e.preventDefault();e.stopPropagation();cancel()}}>
    <h2 id="mcp-title">{editing?'编辑':'新增'} MCP 服务</h2>
    <p className="dim" id="mcp-format">粘贴 JSON，支持 mcpServers、servers、mcp_servers 或单个服务配置。{!editing&&'可一次添加多个服务。'}</p>
    <textarea className="extensionInput extensionCode" aria-label="MCP 配置 JSON" aria-describedby="mcp-format"
      aria-invalid={!!error} placeholder={example} spellCheck={false} value={json} onChange={e=>{
        generation.current++
        setJson(e.target.value)
        setError('')
        setResults([])
        setTesting(false)
      }}/>
    {error&&<p role="alert" className="amber">{error}</p>}
    <div role="status" className="mcpResults">
      {results.map(({name,ok,message})=><div key={name} className={ok?'green':'amber'}>{name} · {ok?'连接成功':'测试失败'}：{message}</div>)}
    </div>
    <div className="row mcpActions">
      <button type="button" className="btn" disabled={testing} onClick={test}><Plug/>{testing?'测试中…':'测试连接'}</button>
      <button type="button" className="btn" onClick={cancel}>取消</button>
      <button type="button" className="primary" onClick={()=>{const servers=parse();if(servers)apply(servers)}}>{editing?'应用更改':'添加'}</button>
    </div>
  </dialog>
}
