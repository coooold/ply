import {useLayoutEffect,useMemo,useRef,useState,type FormEvent,type KeyboardEvent} from 'react'
import {ChevronDown,ChevronRight,Files,FileCode2,FileDiff,FileJson,FilePlus,FileText,FolderOpen,FolderPlus,LocateFixed,Paperclip,RefreshCw,X} from 'lucide-react'
import {explorerPath,projectTree,type ExplorerNode,type ExplorerProject} from '../domain/explorer.ts'
import {sameDocument} from '../domain/documents.ts'
import {planDirectoryName} from '../domain/planFiles.ts'
import type {DocumentPath,EditorTab} from '../domain/workflow.ts'
import {createProjectEntry,type GitChange} from '../platform/projects'
import {useApp} from './context'
import {useChatAttachments} from './useChatAttachments'
import {useSidebarMenu} from './SidebarMenu'
import {isMarkdown} from './MarkdownEditor'
import './project-files.css'

function fileIcon(name:string){
  if(/\.jsonc?$/i.test(name))return <FileJson className="amber"/>
  if(/\.(tsx?|jsx?|mjs|rs|go|php|css|html|py|java|vue)$/i.test(name))return <FileCode2 className="blue"/>
  return <FileText/>
}

type CloseTab = (tab:EditorTab)=>void
type Location = {project:ExplorerProject,path:string}
type CreateDraft = Location & {directory:boolean,key:number,branch?:string}
type BeginCreation = (location:Location,directory:boolean)=>void
type FinishCreation = (draft:CreateDraft,path?:string)=>void

const creationLabel=(directory:boolean)=>directory?'新建文件夹':'新建文件'
const locationLabel=({project,path}:Location)=>path?project.name+' / '+path:project.name+' /'
const within=(project:ExplorerProject,doc:DocumentPath)=>project.root?project.root===doc.root:project.name===doc.name&&!doc.root
const openParents=(path:string)=>{
  const parts=path.split('/')
  return parts.slice(0,-1).map((_,index)=>parts.slice(0,index+1).join('/'))
}

const statusLabel:Record<string,string>={A:'新增',C:'复制',D:'删除',M:'修改',R:'重命名',T:'类型变更'}
const conflicts=new Set(['DD','AU','UD','UA','DU','AA','UU'])
function decoration(change:GitChange){
  const {index,worktree,originalPath}=change
  if(index==='?'&&worktree==='?')return {mark:'U',description:'Git 未跟踪',tone:'added'}
  if(conflicts.has(index+worktree))return {mark:'!',description:'Git 合并冲突，尚未解决',tone:'conflict'}
  const mark=['D','R','C','A','M','T'].find(code=>code===index||code===worktree)??'M'
  const stages=[statusLabel[index]&&'已暂存'+statusLabel[index],statusLabel[worktree]&&'未暂存'+statusLabel[worktree]]
  const description=['Git '+stages.filter(Boolean).join('，'),originalPath&&'原路径 '+originalPath].filter(Boolean).join(' · ')
  return {mark,description,tone:mark==='D'?'deleted':mark==='A'||mark==='C'?'added':'modified'}
}

function changeCount(changed:number){
  return changed?changed+' 个 Git 文件变更':undefined
}

function ChangedFiles({count}:{count:number}){
  return count>0&&<small className="git-file-count" aria-hidden="true">{count}</small>
}

function CreateEntry({draft,finish}:{draft:CreateDraft,finish:FinishCreation}){
  const [value,setValue]=useState('')
  const [error,setError]=useState('')
  const [busy,setBusy]=useState(false)
  const writing=useRef(false)
  const field=useRef<HTMLInputElement>(null)
  const action=creationLabel(draft.directory)
  const label=locationLabel(draft)
  useLayoutEffect(()=>{
    field.current?.scrollIntoView({block:'nearest'})
    field.current?.focus({preventScroll:true})
  },[])
  async function submit(event:FormEvent){
    event.preventDefault()
    if(writing.current)return
    const relative=value.replaceAll('\\','/')
    const name=draft.directory?relative.replace(/\/$/,''):relative
    if(!name.trim()||name.split('/').some(segment=>!segment||segment==='.'||segment==='..')||/^[A-Za-z]:/.test(name)){
      setError('请输入当前目录下的名称或相对路径。')
      return
    }
    const path=draft.path?draft.path+'/'+name:name
    writing.current=true
    setBusy(true)
    setError('')
    try{
      await createProjectEntry(draft.project.root!,path,draft.directory,draft.branch)
    }catch(error){
      setError(error instanceof Error?error.message:String(error))
      return
    }finally{
      writing.current=false
      setBusy(false)
    }
    finish(draft,path)
  }
  return <form className="ide-create-entry" aria-label={action+' · '+label} onSubmit={submit} onKeyDown={event=>{
    if(event.nativeEvent.isComposing)return
    if(event.key==='Escape'&&!writing.current){
      event.preventDefault()
      event.stopPropagation()
      finish(draft)
    }
  }}>
    <div className="ide-create-location" title={label}>{label}</div>
    <div className="ide-create-field">
      {draft.directory?<FolderPlus aria-hidden="true"/>:<FilePlus aria-hidden="true"/>}
      <input ref={field} aria-label={action+'名称'} aria-description={label} placeholder="名称或相对路径"
        autoComplete="off" spellCheck={false} readOnly={busy} aria-invalid={!!error} value={value}
        onChange={event=>{setValue(event.target.value);setError('')}}
        onKeyDown={event=>{if(event.key==='Enter'&&event.nativeEvent.isComposing)event.preventDefault()}}/>
    </div>
    {error&&<div className="ide-create-error" role="alert">{error}</div>}
  </form>
}

function ProjectRoot({item,close,open,toggle,reveal,draft,begin,finish,select}:{
  item:ExplorerProject,close:CloseTab,open:boolean,toggle:(open:boolean)=>void,reveal:number,draft?:CreateDraft,
  begin:BeginCreation,finish:FinishCreation,select:(location:Location)=>void
}){
  const {w,refresh,documentPath,openDocument,tabs,notify}=useApp()
  const {channel,attachFile}=useChatAttachments()
  const {menu,copy}=useSidebarMenu()
  const {name,root,project,children}=item
  const [expanded,setExpanded]=useState(new Set<string>())
  const container=useRef<HTMLElement>(null)
  const previousReveal=useRef(reveal)
  const created=useRef<{path:string,directory:boolean}>(null)
  const active=documentPath&&within(item,documentPath)?explorerPath(documentPath.path):undefined
  function expand(path:string){
    const parents=openParents(path)
    toggle(true)
    if(parents.length)setExpanded(previous=>new Set([...previous,...parents]))
  }
  useLayoutEffect(()=>{
    const focus=reveal!==previousReveal.current
    previousReveal.current=reveal
    if(!active)return
    expand(active)
    const frame=requestAnimationFrame(()=>{
      const row=container.current?.querySelector<HTMLElement>('[aria-current="page"]')
      row?.scrollIntoView({block:'nearest'})
      if(focus){
        if(row)row.focus({preventScroll:true})
        else notify('项目文件列表中没有当前文件。')
      }
    })
    return ()=>cancelAnimationFrame(frame)
  },[active,reveal])
  useLayoutEffect(()=>{
    if(draft)expand(draft.path?draft.path+'/entry':'')
  },[draft])
  useLayoutEffect(()=>{
    const entry=created.current
    if(!entry)return
    const row=container.current?.querySelector<HTMLElement>(entry.directory?
      '[data-directory-path="'+CSS.escape(entry.path)+'"]':'[aria-current="page"]')
    if(!row||(!entry.directory&&active!==entry.path))return
    created.current=null
    row.scrollIntoView({block:'nearest'})
    if(entry.directory)row.focus({preventScroll:true})
  },[project,active,expanded])

  function complete(draft:CreateDraft,path?:string){
    finish(draft,path)
    if(path){
      created.current={path,directory:draft.directory}
      if(draft.directory){
        select({project:item,path})
        expand(path)
      }
      return
    }
    requestAnimationFrame(()=>container.current?.querySelector<HTMLElement>(
      '[data-directory-path="'+CSS.escape(draft.path)+'"]')?.focus({preventScroll:true}))
  }

  function creation(path:string){
    const location={project:item,path}
    if(!root)return []
    return [
      {label:'新建文件',icon:FilePlus,run:()=>begin(location,false)},
      {label:'新建文件夹',icon:FolderPlus,run:()=>begin(location,true)}
    ]
  }

  function inlineCreation(path:string){
    if(draft?.path!==path)return
    return <CreateEntry key={draft.key} draft={draft} finish={complete}/>
  }

  function pathActions(node:ExplorerNode){
    const {name,path}=node
    const onDisk=node.kind==='file'?node.projectPath:project?.directories?.some(dir=>explorerPath(dir)===path)||
      project?.paths.some(file=>explorerPath(file).startsWith(path+'/'))
    const separator=root?.includes('\\')?'\\':'/'
    return [
      {...copy(node.kind==='file'?'复制文件名':'复制文件夹名称',name),separate:true},
      copy('复制相对路径',path),
      root&&onDisk?copy('复制绝对路径',root.replace(/[\\/]$/,'')+separator+path.replaceAll('/',separator)):undefined
    ]
  }

  function render(node:ExplorerNode){
    const {name,path}=node
    if(node.kind==='directory'){
      const visible=expanded.has(path)
      function toggleFolder(){
        select({project:item,path})
        const next=new Set(expanded)
        if(visible)next.delete(path)
        else next.add(path)
        setExpanded(next)
      }
      const description=changeCount(node.changed)
      const id=root&&planDirectoryName(path)
      const requirement=id&&w.requests.find(r=>r.id===id&&(r.primaryRoot??r.projectRoots?.[0])===root)
      const label=requirement?requirement.title+' · '+id.slice(0,8):name
      return <div key={'dir:'+path}>
        <button className="line ide-folder" data-directory-path={path} aria-expanded={visible} aria-description={description}
          title={[requirement&&requirement.title,path,description].filter(Boolean).join('\n')} onClick={toggleFolder}
          {...menu(path,()=>[
            {label:visible?'收起文件夹':'展开文件夹',icon:visible?ChevronRight:ChevronDown,run:toggleFolder},
            ...creation(path),
            ...pathActions(node)
          ])}>{visible?<ChevronDown/>:<ChevronRight/>}<span>{label}</span><ChangedFiles count={node.changed}/></button>
        {visible&&<div className="ide-children">{inlineCreation(path)}{node.children.map(render)}</div>}
      </div>
    }
    const selected=active===path
    const doc={name:item.name,root,path:node.projectPath??path}
    const git=node.change&&decoration(node.change)
    const deleted=!!root&&!!git&&!node.projectPath
    function openFile(){
      select({project:item,path:path.split('/').slice(0,-1).join('/')})
      openDocument(deleted?{...doc,diff:'git'}:doc)
    }
    const openDiff=()=>openDocument({...doc,diff:'git'})
    return <div key={'file:'+path}>
      <button className={'line ide-file'+(selected?' active':'')} aria-current={selected?'page':undefined}
        aria-description={git?.description} title={git?path+'\n'+git.description:path}
        onClick={openFile} {...menu(path,()=>{
          const tab=tabs.find(tab=>!tab.diff&&sameDocument(tab,doc))
          const diff=tabs.find(tab=>tab.diff&&sameDocument(tab,doc))
          return [
            !deleted&&{label:'打开文件',icon:FileText,run:openFile},
            !deleted&&channel&&{label:'将文件添加到对话',icon:Paperclip,run:()=>void attachFile(doc)},
            git&&root?{label:'查看 Git 差异',icon:FileDiff,run:openDiff}:undefined,
            tab&&{label:'关闭标签页',icon:X,run:()=>close(tab)},
            diff&&{label:'关闭差异标签页',icon:X,run:()=>close(diff)},
            ...pathActions(node)
          ]
        })}>{fileIcon(name)}<span>{name}</span>
        {git&&<small className="git-file-mark" data-tone={git.tone} aria-hidden="true">{git.mark}</small>}
      </button>
    </div>
  }
  const description=changeCount(item.changed)
  return <section className="ide-file-group" ref={container}>
    <div className="row project-root" {...menu(name,()=>[
      {label:open?'收起项目':'展开项目',icon:open?ChevronRight:ChevronDown,run:()=>toggle(!open)},
      ...creation(''),
      root?{label:'刷新文件与 Git 状态',icon:RefreshCw,run:()=>refresh(root)}:false,
      {...copy('复制项目名称',name),separate:true},
      root?copy('复制项目路径',root):false
    ])}>
      <button className="line" data-directory-path="" aria-expanded={open} aria-description={description}
        title={description?(root||name)+'\n'+description:root||name} onClick={()=>{select({project:item,path:''});toggle(!open)}}>
        {open?<ChevronDown/>:<ChevronRight/>}<span>{name}</span><ChangedFiles count={item.changed}/>
      </button>
      {root&&<button aria-label={'刷新 '+name} title="刷新文件与 Git 状态" onClick={()=>refresh(root)}><RefreshCw/></button>}
    </div>
    {open&&<div className="ide-children">
      {inlineCreation('')}
      {children.map(render)}
      {!children.length&&draft?.path!==''&&<p className="muted">{root&&!project?'未加载，可点击刷新':'暂无文件'}</p>}
      {project?.truncated&&<small className="amber">仅显示部分文件</small>}
    </div>}
  </section>
}

function navigate(e:KeyboardEvent<HTMLElement>){
  const target=e.target as HTMLElement
  if(!target.matches('button.line')||!['ArrowDown','ArrowUp','ArrowLeft','ArrowRight'].includes(e.key))return
  e.preventDefault()
  const rows=Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('button.line'))
  const at=rows.indexOf(target as HTMLButtonElement)
  const expanded=target.getAttribute('aria-expanded')
  if(e.key==='ArrowLeft'){
    if(expanded==='true')target.click()
    else {
      const parent=target.closest('.ide-children')?.previousElementSibling
      const button=parent?.matches('button')?parent:parent?.querySelector('button.line')
      if(button instanceof HTMLElement)button.focus()
    }
  }else if(e.key==='ArrowRight'&&expanded!=='true'){
    if(expanded==='false')target.click()
  }else rows[at+(e.key==='ArrowUp'?-1:1)]?.focus()
}

export function FileTree({close,reveal=0}:{close:CloseTab,reveal?:number}){
  const {w,r,projects,connect,files,scope,documentPath,loadProject,openDocument,notify}=useApp()
  const {menu}=useSidebarMenu()
  const [collapsed,setCollapsed]=useState(new Set<string>())
  const [draft,setDraft]=useState<CreateDraft>()
  const [selected,select]=useState<Location>()
  const [buttonReveal,setButtonReveal]=useState(0)
  const draftKey=useRef(0)
  useLayoutEffect(()=>select(undefined),[documentPath,reveal,buttonReveal])
  function toggle(id:string,open:boolean){
    setCollapsed(previous=>{
      if(previous.has(id)!==open)return previous
      const next=new Set(previous)
      if(open)next.delete(id)
      else next.add(id)
      return next
    })
  }
  const signature=JSON.stringify([scope,files.map(d=>[d.name,d.root,d.path])])
  const roots=useMemo(()=>projectTree(scope,projects,files),[projects,signature])
  const current=roots.find(root=>documentPath&&within(root,documentPath))
  const context=roots.find(root=>root.id===selected?.project.id)
  const fallback=roots.find(root=>root.root)
  const location=context?.root?{project:context,path:selected!.path}:
    current?.root?{project:current,path:explorerPath(documentPath!.path).split('/').slice(0,-1).join('/')}:
    fallback?{project:fallback,path:''}:undefined
  function begin(location:Location,directory:boolean){
    select(location)
    const branch=w.chat<0?r?.gitFlow?.workspaces.find(p=>p.workspaceRoot===location.project.root)?.branch:undefined
    setDraft({...location,directory,key:++draftKey.current,branch:branch??location.project.project?.branch})
  }
  function finish(draft:CreateDraft,path?:string){
    setDraft(current=>current===draft?undefined:current)
    if(!path)return
    const {name,root}=draft.project
    if(!draft.directory)openDocument({name,root,path},isMarkdown(path)?undefined:1,0)
    void loadProject(root!,true).catch(error=>notify('已创建 '+path+'，刷新项目失败 · '+String(error)))
  }
  const solo=w.chats[w.chat]
  const home=!solo&&!w.requests[w.active]
  return <aside className="ide-file-tree" aria-label="项目文件" onKeyDown={navigate}>
    <div className="sectionTitle ide-file-heading" tabIndex={!home&&roots.length?0:undefined} {...menu('项目文件',()=>[
      home&&{label:'添加本地项目',icon:FolderOpen,run:()=>connect()},
      location&&{label:'新建文件',icon:FilePlus,run:()=>begin(location,false)},
      location&&{label:'新建文件夹',icon:FolderPlus,run:()=>begin(location,true)},
      current&&{label:'定位当前文件',icon:LocateFixed,run:()=>setButtonReveal(count=>count+1)},
      roots.some(item=>!collapsed.has(item.id))&&{label:'收起全部项目',icon:ChevronRight,run:()=>setCollapsed(new Set(roots.map(item=>item.id)))},
      roots.some(item=>collapsed.has(item.id))&&{label:'展开全部项目',icon:ChevronDown,run:()=>setCollapsed(new Set())}
    ])}><Files aria-hidden="true"/><span>项目文件</span>
      {location&&<>
        <button aria-label="新建文件" title={'新建文件 · '+locationLabel(location)} onClick={()=>begin(location,false)}><FilePlus/></button>
        <button aria-label="新建文件夹" title={'新建文件夹 · '+locationLabel(location)} onClick={()=>begin(location,true)}><FolderPlus/></button>
      </>}
      {roots.length>0&&<button aria-label="定位当前文件" title="定位当前文件" disabled={!current}
        onClick={()=>setButtonReveal(count=>count+1)}><LocateFixed/></button>}
      {home&&<button aria-label="添加本地项目" title="添加本地项目" onClick={()=>connect()}><FolderOpen/></button>}
    </div>
    {roots.map(item=><ProjectRoot item={item} key={item.id} close={close} open={!collapsed.has(item.id)} toggle={open=>toggle(item.id,open)}
      reveal={reveal+buttonReveal} draft={draft?.project.id===item.id?draft:undefined} begin={begin} finish={finish} select={select}/>)}
    {!roots.length&&<p className="muted">{home?'尚未添加项目':solo?'在左栏关联项目':'当前需求未关联项目'}</p>}
  </aside>
}
