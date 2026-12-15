import {useEffect,useRef,useState} from 'react'
import {FileCode2,Plug,Plus,Trash2} from 'lucide-react'
import {MAX_SERVERS,MAX_SERVER_BYTES,type Extensions as Options,type Server,type SkillEntry,type SkillRepositorySyncOutcome} from '../domain/extensions'
import {loadSkillCatalog} from '../platform/persistence'
import {useI18n} from '../i18n/index.ts'
import '../extensions.css'

type Transport='stdio'|'http'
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
const encoder=new TextEncoder()

function availableName(items:{name:string}[],base:string,limit:number){
  const names=new Set(items.map(item=>item.name.trim().toLowerCase()))
  const characters=[...base]
  let name=characters.slice(0,limit).join(''),number=1
  while(names.has(name.toLowerCase())){
    const suffix=`-${++number}`
    name=characters.slice(0,limit-suffix.length).join('')+suffix
  }
  return name
}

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
  const full=items.length>=MAX_SERVERS
  const [selected,select]=useState<number|null>(null)
  const [emptyHttp,setEmptyHttp]=useState<number[]>([])
  const list=useRef<HTMLUListElement>(null)
  const newButton=useRef<HTMLButtonElement>(null)
  const restoreFocus=useRef(false)
  const nameInput=useRef<HTMLInputElement>(null)
  useEffect(()=>{
    if(selected!==null){
      list.current?.children[selected]?.scrollIntoView({block:'nearest'})
      nameInput.current?.focus()
    }
    if(restoreFocus.current){newButton.current?.focus();restoreFocus.current=false}
  },[selected])
  const server=selected===null?undefined:items[selected]
  const displayName=(name:string)=>name.trim()||'未命名 MCP 服务'
  const serverTransport=(entry:Server,index:number)=>entry.url||emptyHttp.includes(index)?'http':'stdio'
  const transport=server&&selected!==null?serverTransport(server,selected):'stdio'

  function editServer(change:Partial<Server>){
    onChange({...value,servers:items.map((entry,index)=>index===selected?{...entry,...change}:entry)})
  }

  function add(){
    if(full)return
    const name=availableName(items,'mcp-server',48)
    onChange({...value,servers:[...items,{name,enabled:false,command:'',args:[],url:''}]})
    select(items.length)
  }

  function toggle(index:number,enabled:boolean){
    onChange({...value,servers:items.map((entry,current)=>current===index?{...entry,enabled}:entry)})
  }

  function remove(){
    if(selected===null)return
    onChange({...value,servers:items.filter((_,index)=>index!==selected)})
    setEmptyHttp(indices=>indices.filter(index=>index!==selected).map(index=>index>selected?index-1:index))
    restoreFocus.current=true
    select(null)
  }

  function changeTransport(mode:Transport){
    if(mode==='http')editHttpAddress('')
    else{
      setEmptyHttp(indices=>indices.filter(index=>index!==selected))
      editServer({url:''})
    }
  }

  function editHttpAddress(url:string){
    if(selected===null)return
    setEmptyHttp(indices=>{
      const other=indices.filter(index=>index!==selected)
      return url?other:[...other,selected]
    })
    editServer({command:'',args:[],url})
  }

  const used=encoder.encode(JSON.stringify(items)).length
  const count=items.filter(entry=>entry.enabled).length
  return <section className="extensions" aria-label="MCP 服务管理">
    <p className="extensionsDescription">Agent 可按需调用已启用的服务。保存设置后，下次请求生效。</p>
    <div className="extensionTools">
      <small>{items.length} / {MAX_SERVERS} 个 · {count} 个已启用</small>
      <button type="button" className="btn extensionAdd" disabled={full} onClick={add} ref={newButton}><Plus/>新增 MCP 服务</button>
    </div>
    {items.length>0?<ul className="extensionList" aria-label="MCP 服务列表" ref={list}>
      {items.map((entry,index)=>
        <li className={selected===index?'selected':''} key={index}>
          <button type="button" className="extensionRow" aria-label={`编辑 ${displayName(entry.name)}`} aria-current={selected===index||undefined} onClick={()=>select(index)}>
            <Plug/><span title={displayName(entry.name)}>{displayName(entry.name)}</span>
            <small>{serverTransport(entry,index).toUpperCase()}</small>
          </button>
          <label className="extensionStatus">
            <span className={entry.enabled?'green':''}>{entry.enabled?'已启用':'已停用'}</span>
            <input type="checkbox" role="switch" aria-label={`启用 ${displayName(entry.name)}`} checked={entry.enabled} onChange={e=>toggle(index,e.target.checked)}/>
          </label>
        </li>)}
    </ul>:<p className="extensionEmpty"><Plug/>暂无 MCP 服务。添加后可配置 STDIO 或 HTTP 连接。</p>}
    {server&&<div className="extensionEditor" role="group" aria-label="MCP 服务配置">
      <div className="extensionEditorHeader">
        <h3>编辑 MCP 服务</h3>
        <button type="button" className="extensionRemove" aria-label={`删除 ${displayName(server.name)}`} title="删除" onClick={remove}><Trash2/>删除</button>
      </div>
      <div className="extensionFieldPair">
        <label className="extensionField">服务名称
          <input className="extensionInput" ref={nameInput} maxLength={48} value={server.name} onChange={e=>editServer({name:e.target.value})} spellCheck={false}/>
        </label>
        <label className="extensionField">传输方式
          <select value={transport} onChange={e=>changeTransport(e.target.value as Transport)}>
            <option value="stdio">STDIO</option>
            <option value="http">HTTP</option>
          </select>
        </label>
      </div>
      <small>名称支持英文字母、数字、下划线和短横线，最多 48 个字符。</small>
      {transport==='http'?<label className="extensionField">服务 URL
        <input className="extensionInput extensionCode" type="text" inputMode="url" placeholder="https://example.com/mcp" value={server.url} onChange={e=>editHttpAddress(e.target.value)} spellCheck={false}/>
      </label>:<>
        <label className="extensionField">启动命令
          <input className="extensionInput extensionCode" placeholder="可执行文件名或完整路径" value={server.command} onChange={e=>editServer({command:e.target.value})} spellCheck={false}/>
        </label>
        <label className="extensionField">启动参数（每行一个）
          <textarea className="extensionInput extensionCode" value={server.args.join('\n')} onChange={e=>editServer({args:e.target.value?e.target.value.split('\n'):[]})} spellCheck={false} rows={3}/>
        </label>
      </>}
      <small className={used>MAX_SERVER_BYTES?'amber':''}>配置合计 {(used/1024).toFixed(1)} / {MAX_SERVER_BYTES/1024} KiB</small>
    </div>}
  </section>
}
