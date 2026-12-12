import {useEffect,useRef,useState,type ChangeEvent} from 'react'
import {FileCode2,Plug,Plus,Trash2,Upload} from 'lucide-react'
import {MAX_SERVERS,MAX_SERVER_BYTES,MAX_SKILLS,MAX_SKILL_BYTES,type Extensions as Options,type Server,type Skill} from '../domain/extensions'
import {loadPstack,type PstackGuide} from '../platform/persistence'
import {MarkdownEditor,MarkdownMode} from './MarkdownEditor'
import '../extensions.css'

type Transport='stdio'|'http'
type Props={kind:'skills'|'servers',value:Options,onChange:(value:Options)=>void}
const encoder=new TextEncoder()
const skillBytes=(skills:Skill[])=>skills.reduce((total,skill)=>total+encoder.encode(skill.content).length,0)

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

function PstackReader(){
  const [catalog,setCatalog]=useState<PstackGuide[]>([])
  const [error,setError]=useState('')
  const [stage,setStage]=useState(0)
  const [skill,setSkill]=useState(0)
  useEffect(()=>{loadPstack().then(setCatalog).catch(e=>setError(String(e)))},[])
  const guide=catalog[stage]
  if(error)return <p className="amber" role="alert">{error}</p>
  if(!guide)return <p>正在读取内置技能…</p>
  return <>
    <div className="pstackSelectors">
      <label className="extensionField">流程节点
        <select value={stage} onChange={e=>{setStage(Number(e.target.value));setSkill(0)}}>
          {catalog.map((entry,i)=><option key={entry.title} value={i}>{entry.title}</option>)}
        </select>
      </label>
      <label className="extensionField">节点技能（{guide.skills.length}）
        <select value={skill} onChange={e=>setSkill(Number(e.target.value))}>
          {guide.skills.map((text,i)=><option key={i} value={i}>{text.match(/^name:\s*(.+)$/m)?.[1]??'Skill '+(i+1)}</option>)}
        </select>
      </label>
    </div>
    <p className="extensionsDescription">{guide.focus}</p>
    <pre key={stage+'-'+skill} className="extensionInput extensionCode pstackBody" aria-label="内置 Skill 全文" tabIndex={0}>{guide.skills[skill]}</pre>
    <small>执行该节点时，Agent 会收到此节点的全部技能正文。</small>
  </>
}

export function Extensions(props:Props){
  const [builtin,setBuiltin]=useState(false)
  if(props.kind==='servers')return <UserExtensions {...props}/>
  return <>
    <div className="row skillSource" role="group" aria-label="Skill 来源">
      <button type="button" className={!builtin?'active':''} aria-pressed={!builtin} onClick={()=>setBuiltin(false)}>自定义</button>
      <button type="button" className={builtin?'active':''} aria-pressed={builtin} onClick={()=>setBuiltin(true)}>内置 pstack</button>
    </div>
    <div hidden={builtin}><UserExtensions {...props}/></div>
    {builtin&&<section className="extensions" aria-label="内置 pstack"><PstackReader/></section>}
  </>
}

function SkillContent({text,onChange}:{text:string,onChange:(text:string)=>void}){
  const [source,setSource]=useState(false)
  const scope=useRef({})
  return <div className="skill-markdown">
    <div className="row"><span>Markdown 正文</span><MarkdownMode source={source} onChange={setSource}/></div>
    {source?<textarea aria-label="Markdown 正文" className="extensionInput extensionCode" value={text}
      onChange={e=>onChange(e.target.value)} spellCheck={false} rows={8}/>:
      <MarkdownEditor scope={scope.current} path="Markdown 正文" text={text} onChange={onChange} writable/>}
  </div>
}

function UserExtensions({kind,value,onChange}:Props){
  const skills=kind==='skills'
  const items=value[kind]
  const title=skills?'Skill':'MCP 服务'
  const limit=skills?MAX_SKILLS:MAX_SERVERS
  const full=items.length>=limit
  const Icon=skills?FileCode2:Plug
  const [selected,select]=useState<number|null>(null)
  const [emptyHttp,setEmptyHttp]=useState<number[]>([])
  const [importError,setImportError]=useState('')
  const [importing,setImporting]=useState(false)
  const importer=useRef<HTMLInputElement>(null)
  const list=useRef<HTMLUListElement>(null)
  const newButton=useRef<HTMLButtonElement>(null)
  const restoreFocus=useRef(false)
  const nameInput=useRef<HTMLInputElement>(null)
  const latest=useRef({value,onChange})
  useEffect(()=>{latest.current={value,onChange}},[value,onChange])
  useEffect(()=>{
    if(selected!==null){
      list.current?.children[selected]?.scrollIntoView({block:'nearest'})
      nameInput.current?.focus()
    }
    if(restoreFocus.current){newButton.current?.focus();restoreFocus.current=false}
  },[selected])
  const item=selected===null?undefined:items[selected]
  const skill=selected===null||!skills?undefined:value.skills[selected]
  const server=selected===null||skills?undefined:value.servers[selected]
  const displayName=(name:string)=>name.trim()||`未命名 ${title}`
  const serverTransport=(entry:Server,index:number)=>entry.url||emptyHttp.includes(index)?'http':'stdio'
  const transport=server&&selected!==null?serverTransport(server,selected):'stdio'

  function editSkill(change:Partial<Skill>){
    onChange({...value,skills:value.skills.map((entry,index)=>index===selected?{...entry,...change}:entry)})
  }

  function editServer(change:Partial<Server>){
    onChange({...value,servers:value.servers.map((entry,index)=>index===selected?{...entry,...change}:entry)})
  }

  function add(){
    if(full)return
    setImportError('')
    if(skills){
      const name=availableName(value.skills,'新建 Skill',64)
      onChange({...value,skills:[...value.skills,{name,content:'',enabled:true}]})
    }else{
      const name=availableName(value.servers,'mcp-server',48)
      onChange({...value,servers:[...value.servers,{name,enabled:false,command:'',args:[],url:''}]})
    }
    select(items.length)
  }

  async function importSkill(event:ChangeEvent<HTMLInputElement>){
    const file=event.target.files?.[0]
    event.target.value=''
    if(!file)return
    setImportError('')
    if(file.name.toLowerCase()!=='skill.md'){setImportError('请选择名为 SKILL.md 的文件');return}
    if(file.size>MAX_SKILL_BYTES){setImportError('SKILL.md 超过 64 KiB');return}
    setImporting(true)
    try{
      const content=await file.text()
      const current=latest.current
      if(current.value.skills.length>=MAX_SKILLS){setImportError(`最多可添加 ${MAX_SKILLS} 个 Skill`);return}
      if(!content.trim()){setImportError('SKILL.md 没有可导入的内容');return}
      if(skillBytes(current.value.skills)+encoder.encode(content).length>MAX_SKILL_BYTES){
        setImportError('所有 Skill 的正文合计不能超过 64 KiB')
        return
      }
      const header=content.match(/^---[ \t]*\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/)?.[1]
      const base=header?.match(/^name:[ \t]*(.+)$/m)?.[1].trim().replace(/^(['"])(.*)\1$/,'$2')||'导入的 Skill'
      const name=availableName(current.value.skills,base,64)
      current.onChange({...current.value,skills:[...current.value.skills,{name,content,enabled:true}]})
      select(current.value.skills.length)
    }catch{
      setImportError('无法读取所选的 SKILL.md')
    }finally{
      setImporting(false)
    }
  }

  function toggle(index:number,enabled:boolean){
    function update<T extends Skill|Server>(entry:T,current:number){
      return current===index?{...entry,enabled}:entry
    }
    if(skills)onChange({...value,skills:value.skills.map(update)})
    else onChange({...value,servers:value.servers.map(update)})
  }

  function remove(){
    if(selected===null)return
    if(skills)onChange({...value,skills:value.skills.filter((_,index)=>index!==selected)})
    else{
      onChange({...value,servers:value.servers.filter((_,index)=>index!==selected)})
      setEmptyHttp(indices=>indices.filter(index=>index!==selected).map(index=>index>selected?index-1:index))
    }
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

  const used=skills?skillBytes(value.skills):encoder.encode(JSON.stringify(value.servers)).length
  const count=items.filter(entry=>entry.enabled).length
  return <section className="extensions" aria-label={`${title}管理`}>
    <p className="extensionsDescription">{skills?'每次请求会把启用的 Skill 正文发给 Agent，供它按需使用。':'Agent 可按需调用已启用的服务。保存设置后，下次请求生效。'}</p>
    <div className="extensionTools">
      <small>{items.length} / {limit} 个 · {count} 个已启用</small>
      {skills&&<>
        <input hidden type="file" accept=".md,text/markdown" aria-label="选择 SKILL.md" ref={importer} onChange={importSkill}/>
        <button type="button" className="btn" disabled={full||importing} onClick={()=>importer.current?.click()}><Upload/>{importing?'正在导入':'导入 SKILL.md'}</button>
      </>}
      <button type="button" className="btn extensionAdd" disabled={full} onClick={add} ref={newButton}><Plus/>新增 {title}</button>
    </div>
    {importError&&<p className="amber" role="alert">{importError}</p>}
    {items.length>0?<ul className="extensionList" aria-label={`${title}列表`} ref={list}>
      {items.map((entry,index)=>
        <li className={selected===index?'selected':''} key={index}>
          <button type="button" className="extensionRow" aria-label={`编辑 ${displayName(entry.name)}`} aria-current={selected===index||undefined} onClick={()=>select(index)}>
            <Icon/><span title={displayName(entry.name)}>{displayName(entry.name)}</span>
            {'url' in entry&&<small>{serverTransport(entry,index).toUpperCase()}</small>}
          </button>
          <label className="extensionStatus">
            <span className={entry.enabled?'green':''}>{entry.enabled?'已启用':'已停用'}</span>
            <input type="checkbox" role="switch" aria-label={`启用 ${displayName(entry.name)}`} checked={entry.enabled} onChange={e=>toggle(index,e.target.checked)}/>
          </label>
        </li>)}
    </ul>:<p className="extensionEmpty"><Icon/>暂无 {title}{skills?'。可新建或导入 SKILL.md。':'。添加后可配置 STDIO 或 HTTP 连接。'}</p>}
    {item&&<div className="extensionEditor" role="group" aria-label={`${title}配置`}>
      <div className="extensionEditorHeader">
        <h3>编辑 {title}</h3>
        <button type="button" className="extensionRemove" aria-label={`删除 ${displayName(item.name)}`} title="删除" onClick={remove}><Trash2/>删除</button>
      </div>
      {skill&&<>
        <label className="extensionField">Skill 名称
          <input className="extensionInput" ref={nameInput} value={skill.name} onChange={e=>editSkill({name:e.target.value})}/>
        </label>
        <SkillContent key={selected} text={skill.content} onChange={content=>editSkill({content})}/>
        <small className={used>MAX_SKILL_BYTES?'amber':''}>正文合计 {(used/1024).toFixed(1)} / {MAX_SKILL_BYTES/1024} KiB · 导入时保存文件的文本快照</small>
      </>}
      {server&&<>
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
      </>}
    </div>}
  </section>
}
